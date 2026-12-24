// T5.1：桌面主进程的 Host 生命周期，对着真实的 wevir-host 子进程（dist/main.js，EchoAdapter），要先
// pnpm build。HostLifecycle 不依赖 Electron，这里用 Node 子进程拉起（nodeHostSpawner）；Host 在 Electron 的 utility
// process 里能跑、能经 parentPort 退出，由一个用例拿本机的 Electron 跑 test-fixtures/utility-host-main.mjs 核对。
// T5.5：拥有的 Host 意外退出后重新拉起、附着的 Host 不在了等它回来，以及客户端照渲染进程的做法重连后按 seq 补齐。

import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  type SubscriptionItem,
  TranscriptProjection,
  WevirClient,
  webSocketTransport,
} from '@wevir/client-sdk';
import { isProcessAlive, PARENT_SHUTDOWN_MESSAGE } from '@wevir/host/runtime';
import {
  type ClientIdentity,
  PROTOCOL_VERSION,
  type SessionId,
  type WevirEvent,
} from '@wevir/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HostLifecycle,
  type HostLifecycleOptions,
  type HostProcessStatus,
  HostStartError,
  hostEnvironment,
  nodeHostSpawner,
  nodeOverride,
  packagedHostEntry,
  resolveHostEntry,
  resolveIosSimulatorBinary,
} from './host-lifecycle.js';

vi.mock('node:timers/promises', { spy: true });

const identity: ClientIdentity = {
  clientKind: 'desktop',
  deviceId: 'dev-test',
  clientId: 'desktop-test',
};
const hostEntry = resolveHostEntry();
const stubbornHost = fileURLToPath(new URL('./test-fixtures/stubborn-host.mjs', import.meta.url));
const flakyHost = fileURLToPath(new URL('./test-fixtures/flaky-host.mjs', import.meta.url));
const utilityHostMain = fileURLToPath(
  new URL('./test-fixtures/utility-host-main.mjs', import.meta.url),
);

/**
 * 本机已下载的 Electron 二进制（`install-electron`，`pnpm dev` 会先做）。没下载时跳过用它的用例：不经
 * `require('electron')`，那样会触发下载。
 */
const electronBinary = ((): string | undefined => {
  try {
    const dir = dirname(createRequire(import.meta.url).resolve('electron/package.json'));
    const binary = join(dir, 'dist', readFileSync(join(dir, 'path.txt'), 'utf8').trim());
    return existsSync(binary) ? binary : undefined;
  } catch {
    return undefined;
  }
})();

let tempDir: string;
const lifecycles: HostLifecycle[] = [];
const clients: WevirClient[] = [];
const pids: number[] = [];

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'wevir-desktop-'));
});
// Host 退出允许等待 5s + 12s，Windows 清理钩子的预算须包含退出及句柄释放。
afterEach(
  async () => {
    for (const client of clients.splice(0)) client.close();
    for (const lifecycle of lifecycles.splice(0)) await lifecycle.stop();
    // 用例中途失败时也不留下 Host 进程。等它们真正退出再删目录：Windows 上进程还开着日志与数据库时删不掉
    // （EPERM），刚退出时句柄也可能稍晚才释放，所以删除另带重试。
    for (const pid of pids.splice(0)) {
      if (!isProcessAlive(pid)) continue;
      process.kill(pid, 'SIGKILL');
      await exited(pid);
    }
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  },
  process.platform === 'win32' ? 60_000 : 10_000,
);

function runtimeFile(home: string): string {
  return join(home, 'run', 'host.json');
}

function readRuntime(home: string): {
  pid: number;
  startedAt: string;
  url?: string;
  token?: string;
} {
  return JSON.parse(readFileSync(runtimeFile(home), 'utf8'));
}

function lifecycle(home: string, options: Partial<HostLifecycleOptions> = {}) {
  const logs: Array<{ level: string; message: string; detail?: Record<string, unknown> }> = [];
  const result = new HostLifecycle({
    home,
    identity,
    spawner: nodeHostSpawner(process.execPath),
    hostEntry,
    hostArgs: ['--adapter', 'echo'],
    log: (level, message, detail) => logs.push({ level, message, ...(detail && { detail }) }),
    ...options,
  });
  lifecycles.push(result);
  const statuses: HostProcessStatus[] = [];
  result.onStatus((status) => {
    statuses.push(status);
    // 拉起或附着过的 Host 都记下，用例中途失败时 afterEach 照样清掉（退出码 3 的用例借本进程当占位）。
    if (status.phase === 'running' && status.ownership.pid !== process.pid) {
      pids.push(status.ownership.pid);
    }
  });
  return { lifecycle: result, logs, statuses };
}

/** 像 `wevir host start` 那样分离启动一个不带归属管道的 Host，等它写出地址。 */
async function startDetachedHost(home: string): Promise<number> {
  const child = spawn(process.execPath, [hostEntry, '--home', home, '--adapter', 'echo'], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, WEVIR_HOME: home },
  });
  child.unref();
  const pid = child.pid as number;
  pids.push(pid);
  // 等的是这个进程写出的地址：数据目录里可能还留着被杀掉的 Host 的陈旧 host.json。Host 先排他创建
  // host.json 再写入（runtime-file.ts），轮询时会读到空文件，没读到完整的 JSON 就当还没写好。
  await until(() => {
    try {
      const runtime = readRuntime(home);
      return runtime.pid === pid && runtime.url !== undefined;
    } catch {
      return false;
    }
  });
  return pid;
}

/**
 * 让 Host 优雅退出（删除 host.json），与 `wevir host stop` 一样走 `host.shutdown`。不用 SIGTERM：Windows 上
 * 那是 TerminateProcess，Host 来不及清理（ADR-0002 §6）。
 */
async function shutdownHost(home: string, pid: number): Promise<void> {
  const { url, token } = readRuntime(home);
  if (url === undefined || token === undefined) throw new Error(`${home} 的 Host 还没有就绪`);
  const client = await WevirClient.connect({
    endpoint: { url, token },
    transport: webSocketTransport(WebSocket),
    identity,
  });
  // Host 先回响应再断开所有连接，断开先到时请求以连接断开失败，同样等它退出即可。
  await client.request('host.shutdown', {}).catch(() => {});
  client.close();
  await exited(pid);
}

async function until(check: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await sleep(25);
  }
}

async function exited(pid: number, timeoutMs = 15_000): Promise<void> {
  await until(() => !isProcessAlive(pid), timeoutMs);
}

describe('HostLifecycle', () => {
  it.each([false, true])('Host 编译缓存写入数据目录，允许显式覆盖（%s）', async (override) => {
    const home = join(tempDir, 'home');
    const cache = join(override ? tempDir : home, 'node-compile-cache');
    const env = hostEnvironment(process.env);
    delete env.NODE_COMPILE_CACHE;
    if (override) env.NODE_COMPILE_CACHE = cache;
    const spawner = nodeHostSpawner(process.execPath);
    let spawnedEnv: NodeJS.ProcessEnv | undefined;
    const { lifecycle: host } = lifecycle(home, {
      env,
      spawner: {
        ...spawner,
        spawn(entry, args, childEnv) {
          spawnedEnv = childEnv;
          return spawner.spawn(entry, args, childEnv);
        },
      },
    });
    await host.start();
    expect(spawnedEnv?.NODE_COMPILE_CACHE).toBe(cache);
    await host.stop();
    expect(existsSync(cache)).toBe(true);
  });

  it('没有 Host：拉起并拥有它；stop 关闭归属管道，Host 自己优雅退出并删除 host.json', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host, logs } = lifecycle(home, {
      // Windows CI 高负载时，Host 关闭句柄并退出可能超过 5 秒。
      ...(process.platform === 'win32' && { timeouts: { pipeCloseMs: 12_000 } }),
    });

    const ready = await host.start();
    expect(ready.ownership.kind).toBe('owned');
    const runtime = readRuntime(home);
    expect(ready.ownership).toEqual({
      kind: 'owned',
      pid: runtime.pid,
      startedAt: runtime.startedAt,
    });
    expect(ready.hello.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(await host.start()).toBe(ready);
    const endpoint = await host.endpoint();
    expect(endpoint.url).toBe(runtime.url);
    expect(endpoint.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    pids.push(runtime.pid);

    await host.stop();
    expect(isProcessAlive(runtime.pid)).toBe(false);
    expect(existsSync(runtimeFile(home))).toBe(false);
    // 关管道就够了，没有走到 host.shutdown。
    expect(logs.map((l) => l.message)).not.toContain(
      'host did not exit when asked; requesting host.shutdown',
    );
  });

  // Linux 上 Electron 的主进程要有显示服务（CI 里没有 xvfb）。
  it.skipIf(electronBinary === undefined || (process.platform === 'linux' && !process.env.DISPLAY))(
    'Electron 的 utility process 里跑 Host（桌面端的默认做法，ADR-0007 补记 10）：就绪，退出码传得回来，parentPort 的消息让它优雅退出',
    async () => {
      const home = join(tempDir, 'home');
      const env: NodeJS.ProcessEnv = {
        ...hostEnvironment(process.env),
        WEVIR_TEST_HOST_ENTRY: hostEntry,
        WEVIR_TEST_HOST_HOME: home,
        WEVIR_TEST_SHUTDOWN: JSON.stringify(PARENT_SHUTDOWN_MESSAGE),
      };
      const output = execFileSync(electronBinary as string, [utilityHostMain], {
        env,
        encoding: 'utf8',
        timeout: 60_000,
      });
      const steps = output
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const [ready, second, shutdown] = steps as [
        { step: string; ready: { event: string; pid: number }; utilityPid: number },
        { step: string; code: number },
        { step: string; code: number },
      ];
      expect(ready.step).toBe('ready');
      expect(ready.ready.event).toBe('ready');
      expect(ready.ready.pid).toBe(ready.utilityPid);
      // 同一数据目录的第二个 Host 以退出码 3 结束（HostLifecycle 据此改为附着）。
      expect(second).toEqual({ step: 'second', code: 3 });
      expect(shutdown).toEqual({ step: 'shutdown', code: 0 });
      expect(existsSync(runtimeFile(home))).toBe(false);
      const trigger = readFileSync(join(home, 'logs', 'host.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { msg: string; trigger?: unknown })
        .filter((line) => line.msg === 'shutting down')
        .at(-1)?.trigger;
      expect(trigger).toEqual({ kind: 'parent_port' });
    },
  );

  it('拉起方被强制杀掉：归属管道由操作系统关闭，Host 读到 EOF 自行退出', async () => {
    const home = join(tempDir, 'home');
    // 中间进程照 HostLifecycle 的方式拉起 Host（stdin 是管道、带 --exit-on-stdin-eof），然后被 SIGKILL。
    const launcher = `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, process.argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.on('data', (chunk) => process.stdout.write(chunk));
    `;
    const parent: ChildProcess = spawn(
      process.execPath,
      ['-e', launcher, hostEntry, '--home', home, '--adapter', 'echo', '--exit-on-stdin-eof'],
      { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, WEVIR_HOME: home } },
    );
    pids.push(parent.pid as number);
    let output = '';
    parent.stdout?.on('data', (chunk) => {
      output += String(chunk);
    });
    await until(() => output.includes('"event":"ready"'));
    const hostPid = readRuntime(home).pid;
    pids.push(hostPid);
    expect(hostPid).not.toBe(parent.pid);

    parent.kill('SIGKILL');
    await exited(hostPid);
    if (process.platform === 'win32') {
      // Windows：libuv 把非 detached 的子进程放进“句柄关闭即结束”的 job object，拉起方一死 Host 就被系统
      // 直接结束，来不及删 host.json。留下的文件是陈旧的（pid 已不在），下一次启动按陈旧处理。
      expect(readRuntime(home).pid).toBe(hostPid);
    } else {
      expect(existsSync(runtimeFile(home))).toBe(false);
    }
  });

  it('已有 Host（分离启动、没有归属管道）：附着；stop 不停它', async () => {
    const home = join(tempDir, 'home');
    const existing = await startDetachedHost(home);
    const { lifecycle: host } = lifecycle(home);

    const ready = await host.start();
    expect(ready.ownership).toMatchObject({ kind: 'attached', pid: existing });
    await host.stop();
    expect(isProcessAlive(existing)).toBe(true);
    expect(readRuntime(home).pid).toBe(existing);

    await shutdownHost(home, existing);
  });

  it('上次的 Host 没有正常退出、留下 host.json：不探活，立即拉起，不等身份文件', async () => {
    const home = join(tempDir, 'home');
    const gone = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => gone.once('exit', resolve));
    mkdirSync(join(home, 'run'), { recursive: true });
    writeFileSync(
      runtimeFile(home),
      JSON.stringify({
        pid: gone.pid,
        startedAt: new Date().toISOString(),
        protocolVersion: PROTOCOL_VERSION,
        hostVersion: '0.0.0',
        url: 'ws://127.0.0.1:9/',
        token: 'stale',
      }),
    );
    let resolveIdentity!: (value: ClientIdentity) => void;
    const { lifecycle: host, logs } = lifecycle(home, {
      identity: new Promise((resolve) => {
        resolveIdentity = resolve;
      }),
    });

    const ready = host.start();
    // 读 host.json 与拉起都不经过一次 I/O：下一轮事件循环之前子进程已经在启动。
    await new Promise((resolve) => setImmediate(resolve));
    expect(logs.map((l) => l.message)).toEqual([
      'host.json is left over from a host that has exited; launching one',
      'launching host',
    ]);
    resolveIdentity(identity);
    expect((await ready).ownership.kind).toBe('owned');
    expect(readRuntime(home).pid).not.toBe(gone.pid);
  });

  it('拉起的 Host 以退出码 3 结束（别的 Host 先占住了数据目录）：等它就绪后附着', {
    timeout: process.platform === 'win32' ? 45_000 : 15_000,
  }, async () => {
    const home = join(tempDir, 'home');
    // 占位：一个活着的进程（本测试进程）正在启动 Host，还没有地址。
    const placeholder = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      protocolVersion: PROTOCOL_VERSION,
      hostVersion: '0.0.0',
    };
    const otherHome = join(tempDir, 'other');
    await startDetachedHost(otherHome);
    mkdirSync(join(home, 'run'), { recursive: true });
    writeFileSync(runtimeFile(home), JSON.stringify(placeholder));

    // 退出码 3 触发附着时才补全地址。直接等 start，保留启动错误，避免轮询先超时。
    const { url, token } = readRuntime(otherHome);
    const { lifecycle: host } = lifecycle(home, {
      log: (_, message) => {
        if (message === 'another host owns the data directory; waiting to attach') {
          writeFileSync(runtimeFile(home), JSON.stringify({ ...placeholder, url, token }));
        }
      },
    });
    expect((await host.start()).ownership).toEqual({
      kind: 'attached',
      pid: process.pid,
      startedAt: placeholder.startedAt,
    });
    await host.stop();
    expect(existsSync(runtimeFile(home))).toBe(true);
  });

  it('拉起的 Host 启动失败：带上它的 stderr', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host } = lifecycle(home, { hostArgs: ['--adapter', 'bogus'] });
    const error = await host.start().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HostStartError);
    const failure = (error as HostStartError).failure;
    expect(failure).toEqual({
      code: 'startFailed',
      exit: { exitCode: 2 },
      detail: expect.stringMatching(/^wevir-host: --adapter/),
    });
    expect((error as Error).message).toMatch(
      /^the host exited before it was ready \(exit code 2\): wevir-host: --adapter/,
    );
    // 只尝试一次。
    expect(await host.start().catch((e: unknown) => e)).toBe(error);
    await expect(host.endpoint()).rejects.toThrow((error as Error).message);
    expect(host.status).toEqual({
      phase: 'failed',
      error: failure,
      logPath: join(home, 'logs', 'host.log'),
    });
  });

  it('Node 可执行文件不存在：报出路径', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host } = lifecycle(home, {
      spawner: nodeHostSpawner(join(tempDir, 'no-such-node')),
    });
    const error = await host.start().catch((e: unknown) => e);
    expect((error as HostStartError).failure).toEqual({
      code: 'spawnFailed',
      path: join(tempDir, 'no-such-node'),
      detail: expect.stringContaining('ENOENT'),
    });
  });

  it('关闭归属管道后 Host 不退出：确认 host.json 仍是它，再发 host.shutdown', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host, logs } = lifecycle(home, {
      hostEntry: stubbornHost,
      hostArgs: [],
      timeouts: { pipeCloseMs: 300, shutdownMs: 10_000 },
    });
    const ready = await host.start();
    expect(ready.ownership.kind).toBe('owned');
    pids.push(ready.ownership.pid);

    await host.stop();
    expect(logs.map((l) => l.message)).toContain(
      'host did not exit when asked; requesting host.shutdown',
    );
    expect(isProcessAlive(ready.ownership.pid)).toBe(false);
    expect(existsSync(runtimeFile(home))).toBe(false);
  });

  it('host.shutdown 之后仍不退出：强制结束', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host, logs } = lifecycle(home, {
      hostEntry: stubbornHost,
      hostArgs: ['--ignore-shutdown'],
      timeouts: { pipeCloseMs: 200, shutdownMs: 300 },
    });
    const ready = await host.start();
    pids.push(ready.ownership.pid);

    await host.stop();
    expect(logs.map((l) => l.message)).toContain(
      'host did not exit after host.shutdown; killing it',
    );
    expect(isProcessAlive(ready.ownership.pid)).toBe(false);
  });

  it('Host 的环境里 WEVIR_HOME 就是数据目录：继承来的 WEVIR_HOME 不会让它用到别的目录', async () => {
    const home = join(tempDir, 'home');
    const elsewhere = join(tempDir, 'elsewhere');
    const { lifecycle: host } = lifecycle(home, {
      env: { ...hostEnvironment(process.env), WEVIR_HOME: elsewhere },
    });
    const ready = await host.start();
    pids.push(ready.ownership.pid);
    expect(readRuntime(home).pid).toBe(ready.ownership.pid);
    expect(existsSync(elsewhere)).toBe(false);
  });
});

describe('hostEnvironment', () => {
  it('去掉 Electron 与 electron-vite 的变量，其余照传', () => {
    expect(
      hostEnvironment({
        PATH: '/bin',
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_RENDERER_URL: 'http://localhost:5199',
        NODE_ENV_ELECTRON_VITE: 'development',
        WEVIR_HOME: '/data',
      }),
    ).toEqual({ PATH: '/bin', WEVIR_HOME: '/data' });
  });

  it('打包后把资源目录交给 Host；环境里已有 WEVIR_RESOURCES_DIR 时不覆盖', () => {
    expect(hostEnvironment({ PATH: '/bin' }, '/App/Resources')).toEqual({
      PATH: '/bin',
      WEVIR_RESOURCES_DIR: '/App/Resources',
    });
    expect(hostEnvironment({ WEVIR_RESOURCES_DIR: '/other' }, '/App/Resources')).toEqual({
      WEVIR_RESOURCES_DIR: '/other',
    });
    expect(hostEnvironment({ PATH: '/bin' })).toEqual({ PATH: '/bin' });
  });

  it('给了 iOS 模拟器 helper 时设 WEVIR_IOS_SIMULATOR_BIN；环境里已有时不覆盖', () => {
    expect(hostEnvironment({ PATH: '/bin' }, undefined, '/App/sim')).toEqual({
      PATH: '/bin',
      WEVIR_IOS_SIMULATOR_BIN: '/App/sim',
    });
    expect(hostEnvironment({ WEVIR_IOS_SIMULATOR_BIN: '/dev/sim' }, undefined, '/App/sim')).toEqual(
      {
        WEVIR_IOS_SIMULATOR_BIN: '/dev/sim',
      },
    );
  });
});

describe('resolveIosSimulatorBinary', () => {
  it('打包后取资源目录的 ios-simulator/wevir-ios-simulator，不在时 undefined', () => {
    const resources = mkdtempSync(join(tmpdir(), 'wevir-sim-'));
    try {
      const options = { packaged: true, resourcesPath: resources, platform: 'darwin' as const };
      expect(resolveIosSimulatorBinary(options)).toBeUndefined();
      mkdirSync(join(resources, 'ios-simulator'));
      writeFileSync(join(resources, 'ios-simulator', 'wevir-ios-simulator'), '');
      expect(resolveIosSimulatorBinary(options)).toBe(
        join(resources, 'ios-simulator', 'wevir-ios-simulator'),
      );
      expect(resolveIosSimulatorBinary({ ...options, platform: 'linux' })).toBeUndefined();
    } finally {
      rmSync(resources, { recursive: true, force: true });
    }
  });
});

describe('nodeOverride', () => {
  it('WEVIR_NODE 指定 Node 时改以它的子进程跑 Host，否则用 utility process', () => {
    expect(nodeOverride({ PATH: '' })).toBeUndefined();
    expect(nodeOverride({ WEVIR_NODE: '/opt/node/bin/node' })).toBe('/opt/node/bin/node');
    expect(nodeOverride({ WEVIR_NODE: '' })).toBeUndefined();
  });
});

describe('packagedHostEntry', () => {
  it('安装包里是资源目录的 host/dist/main.js，不在时报 entryMissing', () => {
    const resources = mkdtempSync(join(tmpdir(), 'wevir-resources-'));
    try {
      expect(() => packagedHostEntry(resources)).toThrow(HostStartError);
      const entry = join(resources, 'host', 'dist', 'main.js');
      mkdirSync(dirname(entry), { recursive: true });
      writeFileSync(entry, '');
      expect(packagedHostEntry(resources)).toBe(entry);
    } finally {
      rmSync(resources, { recursive: true, force: true });
    }
  });
});

/** 照渲染进程的做法连 Host：每次连接尝试前向生命周期要端点，Host 进程回到 running 时立即重连。 */
async function connect(host: HostLifecycle): Promise<WevirClient> {
  const client = await WevirClient.connect({
    endpoint: () => host.endpoint(),
    transport: webSocketTransport(WebSocket),
    identity,
    reconnect: { initialDelayMs: 50, maxDelayMs: 500 },
  });
  clients.push(client);
  host.onStatus((status) => {
    if (status.phase === 'running') client.reconnectNow();
  });
  return client;
}

async function createSession(client: WevirClient): Promise<SessionId> {
  const rootPath = join(tempDir, 'workspace');
  mkdirSync(rootPath, { recursive: true });
  const { workspace } = await client.request('workspace.add', { rootPath });
  await client.request('provider.upsert', {
    id: 'deepseek-official',
    kind: 'deepseek-official',
    displayName: 'DeepSeek',
    models: [],
    defaultModelId: 'deepseek-chat',
  });
  const { session } = await client.request('session.create', {
    workspaceId: workspace.id,
    providerId: 'deepseek-official',
  });
  return session.id;
}

/** 从头回放一个会话，直到追平，得到它的投影。 */
async function replay(client: WevirClient, sessionId: SessionId) {
  const projection = new TranscriptProjection();
  const subscription = client.subscribe(sessionId);
  for await (const item of subscription) {
    if (item.type === 'event') projection.apply(item.event);
    if (item.type === 'caught_up') break;
  }
  return projection.snapshot();
}

function phases(statuses: readonly HostProcessStatus[]): string[] {
  return statuses.map((s) => (s.phase === 'restarting' ? `restarting:${s.attempt}` : s.phase));
}

describe('HostLifecycle：意外退出与重新拉起（T5.5）', () => {
  it('未打开的活动会话计入退出确认，只有拥有的 Host 在确认后记录重启续作', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: owner } = lifecycle(home);
    const first = await owner.start();
    expect(first.ownership.kind).toBe('owned');
    expect(await owner.quitActivity()).toBe('idle');

    const sender = await connect(owner);
    const sessionId = await createSession(sender);
    const { turnId } = await sender.request('session.send', {
      sessionId,
      content: [{ type: 'text', text: `slow ${'background task '.repeat(160)}` }],
    });
    sender.close();
    expect(await owner.quitActivity()).toBe('resumable');

    const { lifecycle: attached } = lifecycle(home);
    expect((await attached.start()).ownership).toMatchObject({
      kind: 'attached',
      pid: first.ownership.pid,
    });
    expect(await attached.quitActivity()).toBe('idle');
    await attached.stop(true);
    expect(isProcessAlive(first.ownership.pid)).toBe(true);
    expect(await owner.quitActivity()).toBe('resumable');

    await owner.stop(true);
    expect(isProcessAlive(first.ownership.pid)).toBe(false);
    const { lifecycle: reopened } = lifecycle(home);
    expect((await reopened.start()).ownership.kind).toBe('owned');
    const observer = await connect(reopened);
    const events: WevirEvent[] = [];
    for await (const item of observer.subscribe(sessionId)) {
      if (item.type !== 'event') continue;
      events.push(item.event);
      // 新进程的 Echo 没有旧引擎会话。Host 主动尝试续作后记录 session_lost。
      if (item.event.type === 'session.read_only') break;
    }
    expect(
      events.find((event) => event.type === 'turn.finished' && event.payload.turnId === turnId),
    ).toMatchObject({ payload: { outcome: 'cancelled', continuation: 'on_restart' } });
    expect(events.at(-1)).toMatchObject({
      type: 'session.read_only',
      payload: { reason: 'engine_session_not_found' },
    });
  }, 30_000);

  it('拥有的 Host 在流式输出中途被 SIGKILL：确认旧进程已退出后重新拉起；客户端重连后按 seq 补齐，投影与从头回放一致', async () => {
    const home = join(tempDir, 'home');
    const {
      lifecycle: host,
      logs,
      statuses,
    } = lifecycle(home, {
      hostEntry: flakyHost,
      hostArgs: ['--step-ms', '15'],
      timeouts: { restartDelaysMs: [100, 100, 100] },
    });
    const first = await host.start();
    const client = await connect(host);
    const sessionId = await createSession(client);

    // 像桌面的消息流一样：一条从 seq 0 开始的订阅，事件交给投影。
    const live = new TranscriptProjection();
    const items: SubscriptionItem[] = [];
    const subscription = client.subscribe(sessionId);
    void (async () => {
      for await (const item of subscription) {
        items.push(item);
        if (item.type === 'event') live.apply(item.event);
        else if (item.type === 'reset') live.reset();
      }
    })();
    const events = () =>
      items.flatMap((item) => (item.type === 'event' ? [item.event] : ([] as WevirEvent[])));

    await client.request('session.send', {
      sessionId,
      content: [{ type: 'text', text: '断线测试 '.repeat(60) }],
    });
    await until(() => events().filter((e) => e.type === 'assistant.delta').length >= 5);
    const before = live.snapshot();
    expect(before.state).toBe('running');

    process.kill(first.ownership.pid, 'SIGKILL');
    await until(
      () => host.status.phase === 'running' && host.ownership?.pid !== first.ownership.pid,
    );
    const second = host.ownership;
    expect(second).toMatchObject({ kind: 'owned' });
    expect(isProcessAlive(first.ownership.pid)).toBe(false);
    expect(readRuntime(home)).toMatchObject({ pid: second?.pid, startedAt: second?.startedAt });
    expect(phases(statuses)).toEqual(['running', 'restarting:1', 'running']);
    expect(statuses[1]).toMatchObject({
      maxAttempts: 3,
      reason: { code: 'crashed' },
    });
    // host.json 还记着旧进程：确认它已退出才拉起。
    expect(logs).toContainEqual(
      expect.objectContaining({
        message: 'the previous host has exited; launching a new one',
        detail: { pid: first.ownership.pid },
      }),
    );

    // 新 Host 启动对账把被打断的回合结掉（#15：interrupted，回到 idle），客户端续订后收到。
    await until(() => live.snapshot().state === 'idle');
    expect(live.snapshot().messages.at(-1)).toMatchObject({
      role: 'assistant',
      finished: { outcome: 'interrupted' },
    });
    // 续订之后的实时事件也照常到达：EchoAdapter 的引擎会话只在内存里，新 Host 恢复不了它，追问时会话转只读。
    await expect(
      client.request('session.send', { sessionId, content: [{ type: 'text', text: '重启之后' }] }),
    ).rejects.toThrow();
    await until(() => live.snapshot().readOnly !== undefined);

    const seqs = events().map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(items.filter((item) => item.type === 'caught_up')).toHaveLength(1);
    expect(items.some((item) => item.type === 'reset')).toBe(false);
    const fresh = await replay(client, sessionId);
    const current = live.snapshot();
    expect(current.lastSeq).toBe(fresh.lastSeq);
    expect(current.messages).toEqual(fresh.messages);
  }, 30_000);

  it('重新拉起 3 次都失败：进入 failed，带原因与日志路径；排除问题后手动重试', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host, statuses } = lifecycle(home, {
      hostEntry: flakyHost,
      hostArgs: [],
      timeouts: { restartDelaysMs: [50, 50, 50] },
    });
    const first = await host.start();
    const marker = join(home, 'crash-on-start');
    writeFileSync(marker, '');

    process.kill(first.ownership.pid, 'SIGKILL');
    await until(() => host.status.phase === 'failed');
    expect(phases(statuses)).toEqual([
      'running',
      'restarting:1',
      'restarting:2',
      'restarting:3',
      'failed',
    ]);
    expect(host.status).toEqual({
      phase: 'failed',
      error: {
        code: 'restartsFailed',
        attempts: 3,
        first: { code: 'crashed', exit: expect.anything() },
        last: { code: 'startFailed', exit: { exitCode: 1 }, detail: 'simulated startup crash' },
      },
      logPath: join(home, 'logs', 'host.log'),
    });
    await expect(host.endpoint()).rejects.toThrow(/; 3 restarts failed: /);

    rmSync(marker);
    await host.retry();
    expect(phases(statuses).slice(-2)).toEqual(['starting', 'running']);
    expect(host.ownership).toMatchObject({ kind: 'owned' });
    expect(host.ownership?.pid).not.toBe(first.ownership.pid);
    expect((await host.endpoint()).url).toBe(readRuntime(home).url);
  }, 30_000);

  it('等待重新拉起期间别人启动了 Host：附着它，不再拉起', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host, logs } = lifecycle(home, {
      timeouts: { restartDelaysMs: [3000, 3000, 3000] },
    });
    const first = await host.start();
    const { setTimeout: realSleep } =
      await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises');
    let resumeRestart!: () => void;
    const restartAllowed = new Promise<void>((resolve) => {
      resumeRestart = resolve;
    });
    let resolveRestarting!: () => void;
    let resolveRunning!: () => void;
    const restarting = new Promise<void>((resolve) => {
      resolveRestarting = resolve;
    });
    const running = new Promise<void>((resolve) => {
      resolveRunning = resolve;
    });
    const unsubscribe = host.onStatus((status) => {
      if (status.phase === 'restarting') resolveRestarting();
      if (status.phase === 'running') resolveRunning();
    });

    // 等真实的外部 Host 就绪后再结束退避，避免 Windows 启动耗时超过退避窗口。
    vi.mocked(sleep).mockImplementationOnce(async (delay, value, options) => {
      expect(delay).toBe(3000);
      await restartAllowed;
      return realSleep(0, value, options);
    });
    let other!: number;
    try {
      process.kill(first.ownership.pid, 'SIGKILL');
      await restarting;

      other = await startDetachedHost(home);
      expect(host.status.phase).toBe('restarting');
      resumeRestart();
      await running;
      expect(host.ownership).toMatchObject({ kind: 'attached', pid: other });
      expect(logs.filter((l) => l.message === 'launching host')).toHaveLength(1);
    } finally {
      unsubscribe();
      resumeRestart();
      vi.mocked(sleep).mockRestore();
      await host.stop();
    }
    expect(isProcessAlive(other)).toBe(true);
  });

  it('附着的 Host 退出：只显示等待、不替它拉起；新的 Host 写出 host.json 后附着它', async () => {
    const home = join(tempDir, 'home');
    const existing = await startDetachedHost(home);
    const { lifecycle: host, logs, statuses } = lifecycle(home, { timeouts: { watchMs: 50 } });
    expect((await host.start()).ownership).toMatchObject({ kind: 'attached', pid: existing });

    await shutdownHost(home, existing);
    await until(() => host.status.phase === 'waiting');
    expect(host.status).toEqual({ phase: 'waiting', pid: existing });
    await sleep(300);
    expect(host.status.phase).toBe('waiting');
    expect(existsSync(runtimeFile(home))).toBe(false);
    await expect(host.endpoint()).rejects.toThrow();

    const next = await startDetachedHost(home);
    await until(() => host.status.phase === 'running');
    expect(host.ownership).toMatchObject({ kind: 'attached', pid: next });
    expect(phases(statuses)).toEqual(['running', 'waiting', 'running']);
    expect((await host.endpoint()).url).toBe(readRuntime(home).url);
    expect(logs.map((l) => l.message)).not.toContain('launching host');

    await host.stop();
    expect(isProcessAlive(next)).toBe(true);
  });

  it('等待重新拉起时退出：stop 立即返回，不再拉起', async () => {
    const home = join(tempDir, 'home');
    const { lifecycle: host, logs } = lifecycle(home, {
      timeouts: { restartDelaysMs: [10_000, 10_000, 10_000] },
    });
    const first = await host.start();
    process.kill(first.ownership.pid, 'SIGKILL');
    await until(() => host.status.phase === 'restarting');

    const started = performance.now();
    await host.stop();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(logs.map((l) => l.message)).not.toContain('restarting host');
    expect(existsSync(runtimeFile(home)) && isProcessAlive(readRuntime(home).pid)).toBe(false);
  });
});
