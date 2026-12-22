// wevir remote 与 --remote 对着另一个数据目录里的真实 Host（startHost + EchoAdapter，远程监听把 127.0.0.1 当作局域网网卡）：CLI 的
// 数据目录里没有 Host，扮演另一台电脑上的 CLI。配对链接与短码配对、记录文件的权限、经远程列会话、发消息、看收件箱、回答审批，
// 只能本机跑的命令拒绝 --remote，电脑上移除设备后被拒，forget。

import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pairRemoteHost, type WevirClient, webSocketTransport } from '@wevir/client-sdk';
import { connectLocalHost } from '@wevir/client-sdk/node';
import { createLogger, type RunningHost, startHost } from '@wevir/host';
import { generateKeyPair } from '@wevir/noise';
import {
  DEFAULT_REMOTE_SETTINGS,
  type InboxItem,
  parsePairingUri,
  type SessionId,
} from '@wevir/protocol';
import { RelayServer } from '@wevir/relay';
import { EchoAdapter } from '@wevir/runtime-adapter/echo';
import { afterEach, describe, expect, it } from 'vitest';
import { cliRelayRoute } from './remote/connect.js';
import type { DiscoveredHost } from './remote/mdns.js';
import { REMOTE_HOSTS_DIR } from './remote/store.js';
import { run, runFake, useTempDir } from './test-utils.js';

const tempDir = useTempDir();
const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Announcement {
  name: string;
  port: number;
  txt: Readonly<Record<string, string>>;
  restrictedAddresses: readonly string[];
}

async function waitUntil(check: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function freePort(): Promise<number> {
  const { createServer } = await import('node:net');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * “另一台电脑”：自己的数据目录与 Host，远程访问打开、在 127.0.0.1 上监听；`desktop` 是那台电脑上的桌面端。给了 `relayUrl` 时
 * 不勾局域网、只开中继，等它在中继上注册好。
 */
async function otherComputer(options: { relayUrl?: string } = {}) {
  const home = join(tempDir(), 'other-computer');
  const announcements: (Announcement | undefined)[] = [];
  const host: RunningHost = await startHost({
    home,
    adapter: new EchoAdapter({ stepDelayMs: 1 }),
    engine: 'echo',
    logger: createLogger({ level: 'error', mirror: () => {} }),
    remoteListener: {
      networkInterfaces: () => ({
        lo0: [
          {
            address: '127.0.0.1',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: true,
            cidr: '127.0.0.1/8',
          },
        ],
      }),
      classifyAddress: (address) => (address === '127.0.0.1' ? 'lan' : null),
      lookupMagicDnsName: async () => undefined,
      advertiser: { update: (a) => announcements.push(a), shutdown: async () => {} },
      pollMs: 50,
      relay: { backoffMs: 50, maxBackoffMs: 200 },
    },
  });
  cleanups.push(() => host.shutdown());
  const desktop: WevirClient = await connectLocalHost({
    home,
    identity: { clientKind: 'desktop', deviceId: 'mac', clientId: 'desktop' },
    transport: webSocketTransport(globalThis.WebSocket),
  });
  cleanups.push(() => desktop.close());
  const port = await freePort();
  const relayUrl = options.relayUrl;
  const listening = new Promise<void>((resolve) => {
    const stop = desktop.onRemoteDevicesChanged((change) => {
      if (change?.kind !== 'listener') return;
      if (
        relayUrl === undefined
          ? change.status.listening
          : change.status.relay?.state === 'connected'
      ) {
        stop();
        resolve();
      }
    });
  });
  await desktop.request('remote.status');
  await desktop.request('settings.update', {
    settings: {
      remote: {
        ...DEFAULT_REMOTE_SETTINGS,
        enabled: true,
        interfaces: { lan: relayUrl === undefined, tailscale: false },
        port,
        ...(relayUrl !== undefined && { relay: { enabled: true, url: relayUrl } }),
      },
    },
  });
  await listening;
  /** 对下一个配对请求作答。 */
  const respond = (allow: boolean) =>
    new Promise<string>((resolve) => {
      const stop = desktop.onRemoteDevicesChanged((change) => {
        if (change?.kind !== 'pairing_request') return;
        stop();
        void desktop
          .request('pairing.respond', { requestId: change.request.requestId, allow })
          .then(() => resolve(change.request.name));
      });
    });
  /** 这台电脑在局域网里的 mDNS 广播，交给 CLI 的“发现”。 */
  const discovered = (): DiscoveredHost => {
    const last = announcements.at(-1) as Announcement;
    return {
      routeId: last.txt.rid ?? '',
      hostPublicKey: last.txt.pk ?? '',
      port: last.port,
      addresses: last.restrictedAddresses,
    };
  };
  return { home, host, desktop, port, respond, discovered };
}

async function createSession(desktop: WevirClient): Promise<SessionId> {
  const dir = join(tempDir(), 'project');
  mkdirSync(dir, { recursive: true });
  const { workspace } = await desktop.request('workspace.add', { rootPath: dir });
  await desktop.request('provider.upsert', {
    id: 'deepseek-official',
    kind: 'deepseek-official',
    displayName: 'DeepSeek',
    models: [],
    defaultModelId: 'deepseek-chat',
  });
  const { session } = await desktop.request('session.create', {
    workspaceId: workspace.id,
    providerId: 'deepseek-official',
  });
  return session.id;
}

/** 用配对链接配对，名称 `office`。 */
async function pairByLink(other: Awaited<ReturnType<typeof otherComputer>>, cliHome: string) {
  const offer = await other.desktop.request('pairing.start');
  const allowed = other.respond(true);
  const paired = await run(
    ['remote', 'pair', offer.uri, '--name', 'office', '--device-name', 'Laptop'],
    { home: cliHome },
  );
  expect(paired.code, paired.err).toBe(0);
  expect(await allowed).toBe('Laptop');
  return { offer, paired };
}

describe('wevir remote', () => {
  it('host remote、浏览器配对批准与拒绝、设备权限变更和撤销', async () => {
    const relay = new RelayServer();
    const relayPort = await relay.listen(0, '127.0.0.1');
    cleanups.push(() => relay.close());
    const relayUrl = `ws://127.0.0.1:${relayPort}`;
    const other = await otherComputer();
    const enabled = await run(
      ['host', 'remote', 'enable', '--relay', relayUrl, '--web-url', 'https://web.example.test'],
      { home: other.home },
    );
    expect(enabled.code, enabled.err).toBe(0);
    await waitUntil(
      async () => (await other.desktop.request('remote.status')).relay?.state === 'connected',
    );
    const status = await run(['host', 'remote', 'status', '--json'], { home: other.home });
    expect(status.code, status.err).toBe(0);
    expect(JSON.parse(status.out)).toMatchObject({
      enabled: true,
      webUrl: 'https://web.example.test',
    });

    const pair = async (qr: boolean) => {
      const terminal = runFake(['host', 'pair', '--web', ...(qr ? ['--qr'] : [])], {
        home: other.home,
        tty: true,
      });
      cleanups.push(() => {
        terminal.interrupt();
        return terminal.exit;
      });
      // waitFor 超时会把整屏（含一次性链接与二维码）写进错误报告。
      await waitUntil(async () => terminal.out().includes('https://web.example.test/pair#'));
      expect(terminal.out().includes('█')).toBe(qr);
      const payload = parsePairingUri(terminal.out().match(/https:\/\/\S+/)?.[0] ?? '');
      if (!payload?.relayUrl) throw new Error('web pairing link has no relay');
      const browser = pairRemoteHost({
        host: { hostPublicKey: payload.hostPublicKey, routeId: payload.routeId },
        device: generateKeyPair(),
        secret: { kind: 'uri', secret: payload.secret },
        routes: [cliRelayRoute(payload.relayUrl, payload.routeId)],
        name: 'Browser\nDevice',
        platform: 'web',
        identity: { clientKind: 'mobile', deviceId: 'dev-webtest', clientId: 'cli-webtest' },
      });
      return { terminal, browser };
    };
    const { terminal: approve, browser } = await pair(true);
    await waitUntil(async () => approve.out().includes('可操作会话'));
    expect(approve.out().includes('Browser Device')).toBe(true);
    approve.stdin.write('yes\r');
    const paired = await browser;
    expect(paired.hello.permissions).not.toContain('provider.read');
    expect(await approve.exit).toBe(0);
    const { devices } = await other.desktop.request('device.list');
    const device = devices.at(0);
    if (!device) throw new Error('paired device was not stored');
    const id = device.id;

    const updated = await run(
      ['host', 'devices', 'update', id, '--name', 'Family Web', '--grant', 'provider.read'],
      { home: other.home },
    );
    expect(updated.code, updated.err).toBe(0);
    expect(updated.out).toContain('provider.read');
    const listed = await run(['host', 'devices', 'list', '--json'], { home: other.home });
    expect(JSON.parse(listed.out)).toMatchObject([
      { id, name: 'Family Web', permissions: expect.arrayContaining(['provider.read']) },
    ]);

    const removed = await run(['host', 'devices', 'update', id, '--remove', 'provider.read'], {
      home: other.home,
    });
    expect(removed.code, removed.err).toBe(0);
    expect(removed.out).not.toContain('provider.read');
    expect(removed.out).toContain('session.write');
    const { terminal: deny, browser: deniedBrowser } = await pair(false);
    const denial = expect(deniedBrowser).rejects.toThrow();
    await waitUntil(async () => deny.out().includes('可操作会话'));
    deny.stdin.write('\r');
    await denial;
    expect(await deny.exit).toBe(1);

    const revoked = await run(['host', 'devices', 'revoke', id], { home: other.home });
    expect(revoked.code, revoked.err).toBe(0);
    expect(
      JSON.parse((await run(['host', 'devices', 'list', '--json'], { home: other.home })).out),
    ).toMatchObject([{ id, status: 'revoked' }]);

    const disabled = await run(['host', 'remote', 'disable'], { home: other.home });
    expect(disabled.code, disabled.err).toBe(0);
    const disabledStatus = await run(['host', 'remote', 'status', '--json'], { home: other.home });
    expect(JSON.parse(disabledStatus.out)).toMatchObject({ enabled: false });
    const offline = await run(['host', 'pair', '--web'], { home: other.home, tty: true });
    expect(offline.code).toBe(1);
    expect(offline.out).toBe('');
  }, 30_000);

  it('非终端不生成配对链接，终端中断关闭配对窗口', async () => {
    const relay = new RelayServer();
    const port = await relay.listen(0, '127.0.0.1');
    cleanups.push(() => relay.close());
    const { home, host } = await otherComputer({ relayUrl: `ws://127.0.0.1:${port}` });
    const args = ['host', 'pair', '--web'];
    const piped = await run(args, { home });
    expect(piped.code).toBe(1);
    expect(piped.out).toBe('');
    expect(host.remote.pairing.pairingId).toBeUndefined();
    const terminal = runFake(args, { home, tty: true });
    await waitUntil(async () => terminal.out().includes('等待浏览器配对'));
    terminal.interrupt();
    expect(await terminal.exit).toBe(130);
    expect(host.remote.pairing.pairingId).toBeUndefined();
    expect(terminal.err().includes('/pair#')).toBe(false);
  });

  it('配对链接配对 → --remote 列会话、发消息、看收件箱、回答审批；只能本机跑的命令拒绝 --remote', async () => {
    const other = await otherComputer();
    const cliHome = join(tempDir(), 'laptop');
    const { offer, paired } = await pairByLink(other, cliHome);
    expect(paired.out).toContain('等待');
    expect(paired.out).toContain('已与');
    expect(paired.out).toContain('名称 office');
    expect(paired.out).toContain('wevir --remote office session list');

    // 记录文件：目录 0700、文件 0600（Windows 没有 POSIX 权限位），--json 不含私钥。
    const dir = join(cliHome, REMOTE_HOSTS_DIR);
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, 'office.json')).mode & 0o777).toBe(0o600);
    }
    const listed = await run(['remote', 'list', '--json'], { home: cliHome });
    expect(listed.code, listed.err).toBe(0);
    const records = JSON.parse(listed.out) as Record<string, unknown>[];
    expect(records).toMatchObject([
      {
        name: 'office',
        hostPublicKey: offer.hostPublicKey,
        routeId: offer.routeId,
        candidates: [{ kind: 'lan', host: '127.0.0.1', port: other.port }],
        lastAddress: { host: '127.0.0.1', port: other.port },
      },
    ]);
    expect(records[0]).not.toHaveProperty('deviceSecretKey');
    const table = await run(['remote', 'list'], { home: cliHome, lang: 'en' });
    expect(table.out).toMatch(/Name\s+Computer\s+Address/);
    expect(table.out).toContain(`office  `);

    const sessionId = await createSession(other.desktop);
    const sessions = await run(['--remote', 'office', 'session', 'list'], { home: cliHome });
    expect(sessions.code, sessions.err).toBe(0);
    expect(sessions.out).toContain(sessionId);

    const sent = await run(['session', 'send', '--remote', 'office', sessionId, 'please approve'], {
      home: cliHome,
    });
    expect(sent.code, sent.err).toBe(0);
    expect(sent.out).toContain('已发送');

    let items: InboxItem[] = [];
    const deadline = Date.now() + 10_000;
    while (items.length === 0 && Date.now() < deadline) {
      const inbox = await run(['--remote', 'office', 'inbox', '--json'], { home: cliHome });
      expect(inbox.code, inbox.err).toBe(0);
      items = JSON.parse(inbox.out) as InboxItem[];
      if (items.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const [item] = items;
    expect(item?.kind).toBe('approval');
    const bad = await run(['--remote', 'office', 'inbox', 'respond', item?.id ?? '', 'maybe'], {
      home: cliHome,
    });
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('认不出的回答');
    const answered = await run(
      ['--remote', 'office', 'inbox', 'respond', (item?.id ?? '').replace(/^approval:/, ''), 'y'],
      { home: cliHome },
    );
    expect(answered.code, answered.err).toBe(0);
    expect(answered.out).toContain(`已回答 ${item?.id}`);
    // 审批由引擎接受回复之后才离开收件箱。
    let left: InboxItem[] = items;
    const until = Date.now() + 10_000;
    while (left.some((i) => i.id === item?.id) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const inbox = await run(['--remote', 'office', 'inbox', '--json'], { home: cliHome });
      left = JSON.parse(inbox.out) as InboxItem[];
    }
    expect(left.map((i) => i.id)).not.toContain(item?.id);

    // 默认权限里没有 provider.read：报缺的权限与去哪里加。
    const providers = await run(['--remote', 'office', 'provider', 'list'], { home: cliHome });
    expect(providers.code).toBe(1);
    expect(providers.err).toContain('没有权限：provider.read');
    // 远程电脑上的路径必须是绝对路径。
    const relative = await run(
      ['--remote', 'office', 'session', 'new', '-w', 'project', '--detach', 'hi'],
      { home: cliHome },
    );
    expect(relative.code).toBe(2);
    expect(relative.err).toContain('绝对路径');
    const local = await run(['--remote', 'office', 'host', 'status'], { home: cliHome });
    expect(local.code).toBe(2);
    expect(local.err).toContain('只能在本机执行');
    const unknown = await run(['--remote', 'home', 'session', 'list'], { home: cliHome });
    expect(unknown.code).toBe(1);
    expect(unknown.err).toContain('没有配对过名为 home 的电脑');
  }, 30_000);

  it('短码配对靠 mDNS 发现的 rid 与 pk；电脑上移除设备后被拒；forget 删掉记录', async () => {
    const other = await otherComputer();
    const cliHome = join(tempDir(), 'laptop');
    const offer = await other.desktop.request('pairing.start');
    const browseMdns = async () => [other.discovered()];

    // 错码：握手报短码不对，窗口结束。
    const wrongCode = offer.shortCode === '00000000' ? '1111-1111' : '0000-0000';
    const wrong = await run(['remote', 'pair', wrongCode], { home: cliHome, browseMdns });
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain('短码或配对链接不对');

    const again = await other.desktop.request('pairing.start');
    const allowed = other.respond(true);
    const fake = runFake(['remote', 'pair', again.shortCode.toLowerCase()], {
      home: cliHome,
      browseMdns,
    });
    fake.stdin.end();
    expect(await fake.exit, fake.err()).toBe(0);
    await allowed;
    // 名称取自电脑名称；没有时是 computer。
    const listed = JSON.parse((await run(['remote', 'list', '--json'], { home: cliHome })).out);
    const name = listed[0].name as string;
    expect(name).toMatch(/^[a-z0-9-]+$/);
    expect(listed[0].routeId).toBe(parsePairingUri(again.uri)?.routeId);
    const ok = await run(['--remote', name, 'session', 'list'], { home: cliHome });
    expect(ok.code, ok.err).toBe(0);

    const { devices } = await other.desktop.request('device.list');
    await other.desktop.request('device.revoke', {
      id: (devices[0] as (typeof devices)[number]).id,
    });
    const rejected = await run(['--remote', name, 'session', 'list'], { home: cliHome });
    expect(rejected.code).toBe(1);
    expect(rejected.err).toContain('那台电脑拒绝了本设备');
    expect(rejected.err).toContain('wevir remote pair');

    const forgot = await run(['remote', 'forget', name], { home: cliHome });
    expect(forgot.code, forgot.err).toBe(0);
    expect((await run(['remote', 'list'], { home: cliHome })).out).toContain('暂无配对过的电脑');
  }, 30_000);

  it('经中继：配对链接里的中继地址配对、--remote 经中继连上并说明，list 标出经中继；那台电脑关掉中继后说明连不上', async () => {
    const relay = new RelayServer();
    const relayPort = await relay.listen(0, '127.0.0.1');
    cleanups.push(() => relay.close());
    const relayUrl = `ws://127.0.0.1:${relayPort}`;
    const other = await otherComputer({ relayUrl });
    const cliHome = join(tempDir(), 'laptop');
    const { offer } = await pairByLink(other, cliHome);
    expect(parsePairingUri(offer.uri)?.relayUrl).toBe(relayUrl);

    const listed = JSON.parse((await run(['remote', 'list', '--json'], { home: cliHome })).out);
    expect(listed).toMatchObject([{ name: 'office', relayUrl, lastRoute: 'relay' }]);
    const table = await run(['remote', 'list'], { home: cliHome, lang: 'en' });
    expect(table.out).toMatch(/Address\s+Route/);
    expect(table.out).toContain('Via relay');
    expect((await run(['remote', 'list'], { home: cliHome })).out).toContain('经中继');

    const sessionId = await createSession(other.desktop);
    const sessions = await run(['--remote', 'office', 'session', 'list'], { home: cliHome });
    expect(sessions.code, sessions.err).toBe(0);
    expect(sessions.out).toContain(sessionId);
    expect(sessions.err).toContain('已通过中继连上 office');
    const en = await run(['--remote', 'office', 'session', 'list'], { home: cliHome, lang: 'en' });
    expect(en.err).toContain('Connected to office via the relay');

    // 那台电脑关掉中继：中继上没有它了（404），说明直连与中继都连不上；记下的中继地址留着。
    await other.desktop.request('settings.update', {
      settings: {
        remote: {
          ...DEFAULT_REMOTE_SETTINGS,
          enabled: true,
          interfaces: { lan: false, tailscale: false },
          port: other.port,
          relay: { enabled: false, url: relayUrl },
        },
      },
    });
    await waitUntil(async () => relay.stats().routes === 0);
    const offline = await run(['--remote', 'office', 'session', 'list'], { home: cliHome });
    expect(offline.code).toBe(1);
    expect(offline.err).toContain('直连与经中继都连不上那台电脑');
    expect(offline.err).toContain('中继');
    const after = JSON.parse((await run(['remote', 'list', '--json'], { home: cliHome })).out);
    expect(after).toMatchObject([{ relayUrl }]);
  }, 30_000);

  it('网页配对链接（0.117.0）也能配对，经里面的中继', async () => {
    const relay = new RelayServer();
    const relayPort = await relay.listen(0, '127.0.0.1');
    cleanups.push(() => relay.close());
    const relayUrl = `ws://127.0.0.1:${relayPort}`;
    const other = await otherComputer({ relayUrl });
    const cliHome = join(tempDir(), 'laptop');
    const offer = await other.desktop.request('pairing.start', { web: true });
    expect(offer.uri.startsWith('https://web.wevir.si/pair#')).toBe(true);
    const allowed = other.respond(true);
    const paired = await run(['remote', 'pair', offer.uri, '--name', 'web-link'], {
      home: cliHome,
    });
    expect(paired.code, paired.err).toBe(0);
    expect(await allowed).toBeDefined();
    const listed = JSON.parse((await run(['remote', 'list', '--json'], { home: cliHome })).out);
    expect(listed).toMatchObject([{ name: 'web-link', relayUrl }]);
    const broken = await run(['remote', 'pair', 'https://web.wevir.si/pair#v=1'], {
      home: cliHome,
    });
    expect(broken.code).toBe(1);
  }, 30_000);

  it('短码时局域网里找不到电脑：说明原因，经中继要用二维码里的配对链接', async () => {
    const cliHome = join(tempDir(), 'laptop');
    const result = await run(['remote', 'pair', 'ABCD-EFGH'], { home: cliHome });
    expect(result.code).toBe(1);
    expect(result.err).toContain('局域网里没有找到');
    expect(result.err).toContain('短码只能在同一网络里用');
    expect(result.err).toContain('打开中继，用二维码里的配对链接配对');
    const en = await run(['remote', 'pair', 'ABCD-EFGH'], { home: cliHome, lang: 'en' });
    expect(en.err).toContain('pair with the link from the QR code, with the relay turned on there');
    const bad = await run(['remote', 'pair', 'hello'], { home: cliHome });
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('既不是配对链接也不是短码');
  });
});
