import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { KiroClientAuth, type KiroSecretStore } from './client-auth.js';
import type { KiroAdapter } from './kiro-adapter.js';
import {
  EventCollector,
  fakeKiroAdapter,
  fakeKiroEnv,
  readLog,
  tempRoot,
  text,
} from './test-fixtures/harness.js';

const temp = tempRoot('client-auth');
const adapters: KiroAdapter[] = [];
const start = Date.now();
let now = start;

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()));
  vi.unstubAllGlobals();
  vi.useRealTimers();
  now = start;
});
afterAll(() => temp.remove());

function delayedResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function store(initial?: object) {
  let value: string | undefined = JSON.stringify(initial);
  return {
    get: async () => value,
    set: async (_key, next) => {
      value = next;
    },
    delete: async () => {
      const had = !!value;
      value = undefined;
      return had;
    },
  } satisfies KiroSecretStore;
}

function saved(name: string) {
  return {
    provider: 'Google',
    profileArn: 'test-profile',
    accessToken: `fixture-${name}`,
    refreshToken: `refresh-${name}`,
    expiresAt: start + 3600_000,
  };
}

function setup(id: string, secrets: KiroSecretStore, extra: Record<string, string> = {}) {
  const home = temp.dir(id);
  const argv = join(home, 'argv.ndjson');
  const env = fakeKiroEnv({
    FAKE_KIRO_VERSION: '3.14.0',
    FAKE_KIRO_ARGV_LOG: argv,
    FAKE_KIRO_STORE: temp.dir('shared'),
    FAKE_KIRO_ACCOUNT: id,
    FAKE_KIRO_PROVIDER: 'Google',
    KIRO_API_KEY: 'local-only',
    ...extra,
  });
  const adapter = fakeKiroAdapter(home, env, [], {
    account: { id, workDir: join(home, 'work'), secrets },
    accounts: { now: () => now },
  });
  adapters.push(adapter);
  return {
    adapter,
    argv,
    config: { cwd: temp.dir('workspace'), providerId: id, modelId: 'kiro-default' },
  };
}

const device = {
  verificationUriComplete: 'https://app.kiro.dev/device',
  userCode: 'USER-CODE',
  deviceCode: 'private-code',
  intervalInMilliseconds: 5,
  interval: 0.005,
};
const json = (value: object, status = 200) => Response.json(value, { status });

describe('Kiro V3 客户端认证', () => {
  it('同时运行两个账号，初始化和回合内都只给所属账号的访问令牌，登出只停自己的进程', async () => {
    const a = setup('kiro-0001', store(saved('kiro-0001')));
    const b = setup('kiro-0002', store(saved('kiro-0002')));
    const [first, second] = await Promise.all([
      a.adapter.createSession(a.config),
      b.adapter.createSession(b.config),
    ]);
    expect(a.adapter.process.pid).not.toBe(b.adapter.process.pid);
    expect(first.engineSessionId).toMatch(/^kiro-account:kiro-0001:kiro-v3:/);
    expect(second.engineSessionId).toMatch(/^kiro-account:kiro-0002:kiro-v3:/);
    await expect(b.adapter.resumeSession(first.engineSessionId, b.config)).rejects.toMatchObject({
      code: 'session_not_found',
    });
    await expect(
      a.adapter.fork(first.engineSessionId, b.config, {
        kind: 'branch',
        atHead: true,
        dropTurns: 0,
      }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    const one = new EventCollector(a.adapter.subscribe(first.engineSessionId));
    const two = new EventCollector(b.adapter.subscribe(second.engineSessionId));
    await Promise.all([
      a.adapter.send(first.engineSessionId, text('first')),
      b.adapter.send(second.engineSessionId, text('second')),
    ]);
    expect((await one.turn()).at(-1)).toMatchObject({
      type: 'turn.settled',
      engineSessionId: first.engineSessionId,
    });
    expect((await two.turn()).at(-1)).toMatchObject({
      type: 'turn.settled',
      engineSessionId: second.engineSessionId,
    });
    expect((await a.adapter.accounts.logout('kiro')).status).toBe('signed_out');
    expect(a.adapter.process.pid).toBeUndefined();
    await expect(a.adapter.createSession(a.config)).rejects.toThrow();
    const from = two.events.length;
    await b.adapter.send(second.engineSessionId, text('still active'));
    expect((await two.turn(from)).at(-1)?.type).toBe('turn.settled');
    for (const { argv } of [a, b]) {
      const lines = readLog(argv) as Array<{ args: string[]; apiKey: string | null }>;
      expect(
        lines.every(
          (line) => line.apiKey === null && ['--version', 'acp'].includes(line.args[0] ?? ''),
        ),
      ).toBe(true);
      expect(lines.find((line) => line.args[0] === 'acp')?.args).toEqual([
        'acp',
        '--agent-engine=v3',
        '--auth-method=client',
      ]);
    }
  });

  it('无凭据或 V3 不可用时不会改用本机 CLI 登录，不能恢复 V2 历史', async () => {
    for (const [id, secrets, extra] of [
      ['kiro-0101', store(), {}],
      ['kiro-0102', store(saved('kiro-0102')), { FAKE_KIRO_VERSION: '2.36.0' }],
      ['kiro-0103', store(saved('kiro-0103')), { FAKE_KIRO_V3_UNSUPPORTED: '1' }],
      ['kiro-0104', store(saved('kiro-0104')), { FAKE_KIRO_IGNORE_CLIENT: '1' }],
    ] as const) {
      const { adapter, config, argv } = setup(id, secrets, extra);
      await expect(adapter.resumeSession('legacy', config)).rejects.toThrow();
      await expect(adapter.createSession(config)).rejects.toThrow();
      const launches = (readLog(argv) as Array<{ args: string[] }>).filter(
        (row) => row.args[0] === 'acp',
      );
      expect(launches).toHaveLength(
        'FAKE_KIRO_V3_UNSUPPORTED' in extra || 'FAKE_KIRO_IGNORE_CLIENT' in extra ? 1 : 0,
      );
      expect(launches.every((row) => row.args.includes('--auth-method=client'))).toBe(true);
    }
  });

  it.each(['builder-id', 'github', 'google'] as const)(
    '设备码 %s 登录、重启恢复、合并并发刷新并保存轮转令牌',
    async (option) => {
      const builder = option === 'builder-id';
      const provider = builder ? 'BuilderId' : option === 'github' ? 'Github' : 'Google';
      const secrets = store();
      let polls = 0;
      let refreshes = 0;
      const calls: string[] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        const body = JSON.parse(String(init.body));
        calls.push(path);
        if (path === '/client/register') return json({ clientId: 'id', clientSecret: 'secret' });
        if (path === '/device_authorization' || path === '/oauth/device/authorization') {
          if (!builder && body.loginProvider !== provider) return json({}, 400);
          return json(
            builder
              ? { ...device, verificationUriComplete: 'https://view.awsapps.com/start' }
              : device,
          );
        }
        if (body.refreshToken) {
          if (builder && (body.clientSecret !== 'secret' || body.grantType !== 'refresh_token'))
            return json({}, 401);
          refreshes++;
          return json({ accessToken: 'renewed', refreshToken: 'rotated', expiresIn: 3600 });
        }
        if (!polls++)
          return builder
            ? json({ error: 'authorization_pending' }, 400)
            : json({ status: 'authorization_pending' });
        return json({
          status: 'authorized',
          accessToken: 'issued',
          refreshToken: 'original',
          profileArn: 'profile',
          expiresIn: 3600,
        });
      });
      const { adapter } = setup(`kiro-${option}`, secrets);
      const state = await adapter.accounts.login('kiro', 'device_code', { option });
      expect(state).toMatchObject({
        status: 'signing_in',
        login: {
          userCode: device.userCode,
          verificationUrl: builder
            ? 'https://view.awsapps.com/start'
            : device.verificationUriComplete,
        },
      });
      expect(state.loginCommand).toBeUndefined();
      expect(JSON.stringify(state)).not.toContain(device.deviceCode);
      await vi.waitFor(async () =>
        expect((await adapter.accounts.read('kiro')).status).toBe('signed_in'),
      );
      await adapter.dispose();
      adapters.pop();
      now += 3500_000;
      const { adapter: reopened } = setup(`kiro-${option}`, secrets);
      const auth = reopened.accounts.clientAuth as KiroClientAuth;
      const [first, second] = await Promise.all([auth.accessToken(), auth.accessToken()]);
      expect(first).toEqual(second);
      expect(first).toEqual({
        provider,
        accessToken: 'renewed',
        expiresAt: new Date(now + 3600_000).toISOString(),
        profileArn: builder ? expect.stringContaining('arn:aws:codewhisperer:') : 'profile',
      });
      expect(refreshes).toBe(1);
      expect(calls.at(-1)).toBe(builder ? '/token' : '/refreshToken');
      expect(JSON.parse((await secrets.get()) ?? '{}').refreshToken).toBe('rotated');
      expect(JSON.stringify(await reopened.accounts.read('kiro'))).not.toMatch(
        /renewed|rotated|secret/,
      );
    },
  );

  it('到期前主动续期，临时失败保留授权，授权被拒后停止重试', async () => {
    vi.useFakeTimers({ now: start });
    const expire = vi.fn(() => {
      void auth.logout();
    });
    const secrets = store(saved('timer'));
    const auth = new KiroClientAuth(secrets, Date.now, expire);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ accessToken: 'next', expiresIn: 3600 }))
      .mockResolvedValueOnce(json({ error: 'invalid_grant' }, 400));
    vi.stubGlobal('fetch', fetch);
    try {
      expect(await auth.signedIn()).toBe(true);
      await vi.advanceTimersByTimeAsync(56 * 60_000);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(expire).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await auth.accessToken()).accessToken).toBe('next');
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(expire).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(await secrets.get()).toBeUndefined();
    } finally {
      await auth.dispose();
    }
  });

  it('刷新授权被撤销后清除凭据，回收仍持有访问令牌的进程，不泄漏服务响应', async () => {
    const secrets = store(saved('kiro-0201'));
    const { adapter, config } = setup('kiro-0201', secrets);
    const session = await adapter.createSession(config);
    const events = new EventCollector(adapter.subscribe(session.engineSessionId));
    const states: unknown[] = [];
    adapter.accounts.onChange((state) => states.push(state));
    vi.stubGlobal('fetch', async () =>
      json({ error: 'invalid_grant', message: 'private-response' }, 400),
    );
    now += 3500_000;
    await expect(adapter.accounts.clientAuth?.accessToken()).rejects.toMatchObject({
      code: 'missing_credentials',
    });
    await events.waitFor((event) => event.type === 'engine.exited');
    await vi.waitFor(() => expect(adapter.process.pid).toBeUndefined());
    expect(await secrets.get()).toBeUndefined();
    expect((await adapter.accounts.read('kiro', { refresh: true })).status).toBe('signed_out');
    expect(JSON.stringify([states, events.events])).not.toMatch(
      /private-response|fixture-kiro-0201|refresh-kiro-0201/,
    );
  });

  it('取消或登出后，迟到的登录和续期结果不能重新写回', async () => {
    const secrets = store();
    const { adapter } = setup('kiro-0105', secrets);
    const result = delayedResponse();
    const fetch = vi.fn().mockResolvedValueOnce(json(device)).mockReturnValue(result.promise);
    vi.stubGlobal('fetch', fetch);
    const state = await adapter.accounts.login('kiro', 'device_code', { option: 'google' });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await adapter.accounts.cancelLogin('kiro', state.login?.loginId);
    result.resolve(json({ ...saved('late'), status: 'authorized' }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(await secrets.get()).toBeUndefined();

    const delayed = delayedResponse();
    fetch.mockReturnValue(delayed.promise);
    now += 3500_000;
    await secrets.set('kiro:credentials', JSON.stringify(saved('old')));
    const refresh = adapter.accounts.clientAuth?.accessToken();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    await adapter.accounts.logout('kiro');
    delayed.resolve(json({ accessToken: 'late', expiresIn: 3600 }));
    await expect(refresh).rejects.toThrow();
    expect(await secrets.get()).toBeUndefined();
  });
});
