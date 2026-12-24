import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CursorSdkInstaller, cursorSdkDirectory } from '@wevir/adapter-cursor';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { fakeKiroEnv } from '../../adapter-kiro/src/test-fixtures/harness.js';
import { EngineRouter } from './engine-router.js';
import { subscriptionAccountEngines, subscriptionEngines } from './engines.js';
import { createLogger } from './logger.js';

const home = mkdtempSync(join(tmpdir(), 'wevir-engines-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('subscriptionEngines', () => {
  it('开发环境装了两个 SDK：九种订阅引擎都挂上', () => {
    const lines: string[] = [];
    const routes = subscriptionEngines({
      home,
      logger: createLogger({ mirror: (line) => lines.push(line) }),
      env: {},
    });
    expect(routes.map((route) => route.name)).toEqual([
      'claude',
      'cursor',
      'opencode',
      'grok',
      'antigravity',
      'workbuddy',
      'devin',
      'copilot',
      'kiro',
    ]);
    expect(lines.join('\n')).not.toContain('engine sdk not installed');
  });

  it('没有 Claude 的 SDK、Cursor 的 SDK 没有本平台的构建：不挂这两个引擎并各记一条日志', () => {
    const lines: string[] = [];
    const routes = subscriptionEngines(
      { home, logger: createLogger({ mirror: (line) => lines.push(line) }), env: {} },
      { claude: false, cursor: false },
    );
    expect(routes.map((route) => route.name)).toEqual([
      'opencode',
      'grok',
      'antigravity',
      'workbuddy',
      'devin',
      'copilot',
      'kiro',
    ]);
    expect(lines.filter((line) => line.includes('engine sdk not installed'))).toHaveLength(2);
  });

  it('安装包里 Cursor 的 SDK 要下载：照样挂上，账号报未安装、能装；添加的账号共用同一个安装器', async () => {
    const lines: string[] = [];
    const context = { home, logger: createLogger({ mirror: (line) => lines.push(line) }), env: {} };
    const installer = new CursorSdkInstaller({
      directory: cursorSdkDirectory(home),
      registries: ['http://127.0.0.1:9'],
    });
    const sdks = { claude: true, cursor: installer };
    const routes = subscriptionEngines(context, sdks);
    expect(routes.map((route) => route.name)).toContain('cursor');
    expect(lines.join('\n')).toContain('engine sdk installs on demand');
    const cursor = routes.find((route) => route.name === 'cursor')?.adapter;
    const expected = {
      kind: 'cursor',
      status: 'signed_out',
      installed: false,
      ...(installer.supported && { canInstall: true }),
    };
    expect(await cursor?.accounts?.read('cursor')).toMatchObject(expected);
    const factory = subscriptionAccountEngines(context, sdks);
    expect(factory.kinds).toContain('cursor');
    const added = factory.create('cursor', {
      id: 'cursor-0001',
      root: join(home, 'accounts', 'cursor-0001'),
    });
    expect(await added.accounts?.read('cursor')).toMatchObject(expected);
    await added.dispose();
    for (const route of routes) await route.adapter.dispose();
  });
});

describe('subscriptionAccountEngines（0.63.0）', () => {
  it('Kiro 本机和新增账号分别启动，重开账号后仍可恢复自己的历史，登出不影响本机', async () => {
    const id = 'kiro-1001';
    const root = join(home, 'accounts', id);
    const context = {
      home,
      logger: createLogger({ mirror: () => {} }),
      env: fakeKiroEnv({
        KIRO_API_KEY: 'local-only',
        FAKE_KIRO_VERSION: '3.14.0',
        FAKE_KIRO_PROVIDER: 'Google',
        FAKE_KIRO_ACCOUNT: id,
        FAKE_KIRO_STORE: join(home, 'sessions'),
      }),
    };
    const sdks = { claude: false, cursor: false } as const;
    const router = new EngineRouter(subscriptionEngines(context, sdks), {
      accountEngines: subscriptionAccountEngines(context, sdks),
    });
    const pool = router.accountPool;
    if (!pool) throw new Error('Expected account pool');
    const config = { providerId: id, cwd: home, modelId: 'kiro-default' };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            verificationUriComplete: 'https://app.kiro.dev/device',
            userCode: 'FAKE-CODE',
            deviceCode: 'private-code',
            intervalInMilliseconds: 5,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            status: 'authorized',
            profileArn: 'profile',
            accessToken: `fixture-${id}`,
            refreshToken: 'refresh',
          }),
        ),
    );
    try {
      const added = pool.open('kiro', { id, root });
      expect((await router.accounts?.read('kiro'))?.status).toBe('signed_in');
      expect((await added.read('kiro')).status).toBe('signed_out');
      await added.login('kiro', 'device_code', { option: 'google' });
      await vi.waitFor(async () => expect((await added.read('kiro')).status).toBe('signed_in'));
      if (process.platform !== 'win32') {
        expect(statSync(join(root, 'kiro', 'secrets.json')).mode & 0o777).toBe(0o600);
      }
      await router.configureProviders([
        {
          id: 'kiro',
          kind: 'kiro',
          displayName: 'Kiro',
          models: [{ id: 'auto' }],
          defaultModelId: 'auto',
        },
        {
          id,
          kind: 'kiro',
          displayName: 'Kiro 2',
          models: [{ id: 'kiro-default' }],
          defaultModelId: 'kiro-default',
        },
      ]);
      const [local, other] = await Promise.all([
        router.createSession({ ...config, providerId: 'kiro', modelId: 'auto' }),
        router.createSession(config),
      ]);
      expect(local.engineSessionId).toMatch(/^kiro-v3:/);
      expect(other.engineSessionId).toMatch(/^kiro-account:kiro-1001:/);
      await pool.close(id);
      await expect(router.resumeSession(other.engineSessionId, config)).rejects.toThrow();
      const reopened = pool.open('kiro', { id, root });
      expect((await reopened.read('kiro')).status).toBe('signed_in');
      expect((await router.resumeSession(other.engineSessionId, config)).engineSessionId).toBe(
        other.engineSessionId,
      );
      await reopened.logout('kiro');
      expect((await reopened.read('kiro')).status).toBe('signed_out');
      expect((await router.accounts?.read('kiro', { refresh: true }))?.status).toBe('signed_in');
    } finally {
      vi.unstubAllGlobals();
      await router.dispose();
    }
  });

  it('能添加的账号包括 Kiro，缺 SDK 的不能添加；各引擎只有一种账号，构造时不起进程', async () => {
    const context = { home, logger: createLogger({ mirror: () => {} }), env: {} };
    expect(subscriptionAccountEngines(context).kinds).toEqual([
      'claude',
      'cursor',
      'grok',
      'opencode',
      'antigravity',
      'copilot',
      'kiro',
    ]);
    expect(subscriptionAccountEngines(context, { claude: false, cursor: false }).kinds).toEqual([
      'grok',
      'opencode',
      'antigravity',
      'copilot',
      'kiro',
    ]);
    const factory = subscriptionAccountEngines(context);
    for (const kind of factory.kinds) {
      const adapter = factory.create(kind, {
        id: `${kind}-0001`,
        root: join(home, 'accounts', kind),
      });
      expect(adapter.accounts?.kinds).toEqual([kind]);
      await adapter.dispose();
    }
    expect(() => factory.create('workbuddy', { id: 'workbuddy-0001', root: home })).toThrow();
  });
});
