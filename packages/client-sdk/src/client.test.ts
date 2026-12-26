// WevirClient 对着可编程的假 Host（test-utils.ts 的 FakeHost）：握手、类型化的请求与错误、三种超时、
// 心跳、重连与订阅的边界情况。对着真实 Host 的验收在 client.integration.test.ts。

import {
  CLIENT_CAPABILITIES,
  ErrorCode,
  PROTOCOL_VERSION,
  RelayCloseCode,
  type SessionId,
} from '@wevir/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CLIENT_CAPABILITIES } from './capabilities.js';
import { type ConnectionState, WevirClient, type WevirClientOptions } from './client.js';
import {
  ClientClosedError,
  ConnectionLostError,
  ConnectTimeoutError,
  FeatureUnavailableError,
  isRpcError,
  ProtocolError,
  type RemoteRelayFailure,
  RemoteUnreachableError,
  RequestTimeoutError,
  WevirRpcError,
} from './errors.js';
import type { SubscriptionItem } from './subscription.js';
import { event, FakeHost, HELLO, identity, type Reply, SES } from './test-utils.js';

const ENDPOINT = { url: 'ws://127.0.0.1:43123/', token: 'secret-token' };
const clients: WevirClient[] = [];

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

async function connect(host: FakeHost, options: Partial<WevirClientOptions> = {}) {
  const states: ConnectionState[] = [];
  const warnings: string[] = [];
  const client = await WevirClient.connect({
    endpoint: ENDPOINT,
    transport: host.transport,
    identity,
    timeouts: { requestMs: 1000, connectMs: 300 },
    reconnect: { initialDelayMs: 5, maxDelayMs: 20, authInitialDelayMs: 40, authMaxDelayMs: 80 },
    onStateChange: (state) => states.push(state),
    onWarning: (message) => warnings.push(message),
    ...options,
  });
  clients.push(client);
  const statuses = () =>
    states.map((s) => (s.status === 'reconnecting' ? `reconnecting:${s.reason}` : s.status));
  return { client, states, statuses, warnings };
}

/** 迭代订阅，收集到 `count` 项为止。 */
async function take(
  iterator: AsyncIterator<SubscriptionItem>,
  count: number,
): Promise<SubscriptionItem[]> {
  const items: SubscriptionItem[] = [];
  while (items.length < count) {
    const next = await iterator.next();
    if (next.done) break;
    items.push(next.value);
  }
  return items;
}

function seqs(items: SubscriptionItem[]): Array<number | string> {
  return items.map((item) =>
    item.type === 'event'
      ? item.event.seq
      : item.type === 'caught_up'
        ? `caught_up@${item.seq}`
        : 'reset',
  );
}

/** 等假 Host 用 setTimeout(0) 发出的回复到达。 */
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

/** 按顺序分配 subscriptionId、`replayedThroughSeq` 取 `through()` 的订阅处理函数。 */
function subscribeHandler(host: FakeHost, through: () => number) {
  let next = 1;
  host.on('events.subscribe', () => ({
    result: { subscriptionId: `sub_${next++}`, replayedThroughSeq: through() },
  }));
  host.on('events.unsubscribe', () => ({ result: {} }));
}

describe('连接与握手', () => {
  it('照用端点的 url，hello 带令牌、协议版本、身份与默认能力表；状态 connecting → connected', async () => {
    const host = new FakeHost();
    const { client, statuses } = await connect(host);
    expect(host.last.url).toBe(ENDPOINT.url);
    expect(host.last.requests('host.hello')[0]?.params).toEqual({
      token: ENDPOINT.token,
      protocolVersion: PROTOCOL_VERSION,
      ...identity,
      capabilities: DEFAULT_CLIENT_CAPABILITIES,
    });
    expect(client.hello).toEqual(HELLO);
    expect(client.state).toEqual({ status: 'connected', hello: HELLO });
    expect(statuses()).toEqual(['connecting', 'connected']);
  });

  it('默认能力表穷举 protocol 的全部能力位', () => {
    expect(Object.keys(DEFAULT_CLIENT_CAPABILITIES).sort()).toEqual(
      Object.values(CLIENT_CAPABILITIES).sort(),
    );
  });

  it('功能只在一处判断：Host 声明了才算支持，requireFeature 不支持时报 FeatureUnavailableError', async () => {
    const host = new FakeHost().on('host.hello', () => ({
      result: { ...HELLO, features: { 'session.fork': true, 'session.share': false } },
    }));
    const { client } = await connect(host);
    // v0 的 HostFeature 是空集，这里用将来的功能名演示。
    expect(client.supports('session.fork' as never)).toBe(true);
    expect(client.supports('session.share' as never)).toBe(false);
    expect(() => client.requireFeature('session.share' as never)).toThrow(FeatureUnavailableError);
  });

  it('can 按 hello 结果的 permissions 判断', async () => {
    const host = new FakeHost().on('host.hello', () => ({
      result: { ...HELLO, permissions: ['session.read', 'session.write', 'device.future'] },
    }));
    const { client } = await connect(host);
    expect(client.can('session.read')).toBe(true);
    expect(client.can('policy.write')).toBe(false);
    expect(client.can('terminal.write')).toBe(false);
  });

  it('DEVICE_FORBIDDEN 收窄出缺少的权限', async () => {
    const host = new FakeHost().on('approvalRule.add', () => ({
      error: {
        code: ErrorCode.DEVICE_FORBIDDEN,
        message: 'forbidden: requires policy.write',
        data: { missing: ['policy.write'] },
      },
    }));
    const { client } = await connect(host);
    const error = await client
      .request('approvalRule.add', { prefix: ['git', 'status'] })
      .catch((e: unknown) => e);
    if (!isRpcError(error, 'DEVICE_FORBIDDEN')) throw new Error('expected DEVICE_FORBIDDEN');
    expect(error.code).toBe(-32005);
    expect(error.data?.missing).toEqual(['policy.write']);
  });

  it('首次连接失败直接 reject：连不上、连接超时、令牌错误、协议不兼容、hello 结果不合 schema', async () => {
    const refused = new FakeHost();
    refused.autoOpen = false;
    const refusing = WevirClient.connect({
      endpoint: ENDPOINT,
      transport: refused.transport,
      identity,
    });
    await vi.waitFor(() => expect(refused.sockets).toHaveLength(1));
    refused.last.drop(1006);
    await expect(refusing).rejects.toBeInstanceOf(ConnectionLostError);

    const silent = new FakeHost();
    silent.autoOpen = false;
    await expect(connect(silent, { timeouts: { connectMs: 30 } })).rejects.toBeInstanceOf(
      ConnectTimeoutError,
    );
    expect(silent.last.closedByClient).toBeDefined();

    const unauthorized = new FakeHost().on('host.hello', () => ({
      error: { code: ErrorCode.UNAUTHORIZED, message: 'unauthorized' },
    }));
    const error = await connect(unauthorized).catch((e: unknown) => e);
    expect(isRpcError(error, 'UNAUTHORIZED')).toBe(true);

    const incompatible = new FakeHost().on('host.hello', () => ({
      error: {
        code: ErrorCode.INCOMPATIBLE_PROTOCOL,
        message: 'incompatible protocol version',
        data: { hostVersion: '9.0.0', protocolVersion: '9.0.0', minProtocolVersion: '9.0.0' },
      },
    }));
    const rejected = await connect(incompatible).catch((e: unknown) => e);
    expect(isRpcError(rejected, 'INCOMPATIBLE_PROTOCOL')).toBe(true);
    expect((rejected as WevirRpcError).data).toEqual({
      hostVersion: '9.0.0',
      protocolVersion: '9.0.0',
      minProtocolVersion: '9.0.0',
    });

    const malformed = new FakeHost().on('host.hello', () => ({ result: { hostId: 'nope' } }));
    await expect(connect(malformed)).rejects.toBeInstanceOf(ProtocolError);
  });

  it('传输层在构造期间同步报告连不上：首次连接以 ConnectionLostError 失败', async () => {
    const error = await WevirClient.connect({
      endpoint: ENDPOINT,
      identity,
      transport: (_url, handlers) => {
        handlers.onClose({ code: 1006, reason: 'refused' });
        return { send: () => {}, close: () => {} };
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionLostError);
    expect(error).toMatchObject({ closeCode: 1006 });
  });

  it('端点解析函数在每次连接尝试前调用（Host 重启换了端口和令牌也能连上）', async () => {
    const host = new FakeHost();
    let n = 0;
    const endpoint = vi.fn(() => ({ url: `ws://127.0.0.1:${4000 + ++n}/`, token: `t${n}` }));
    await connect(host, { endpoint });
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('host.hello')).toHaveLength(1));
    expect(endpoint).toHaveBeenCalledTimes(2);
    expect(host.last.url).toBe('ws://127.0.0.1:4002/');
    expect(host.last.requests('host.hello')[0]?.params.token).toBe('t2');
  });
});

describe('请求', () => {
  it('结果按 schema 解析（剥离未知字段）；没有必填参数的方法可以省略 params', async () => {
    const host = new FakeHost().on('workspace.list', () => ({
      result: { workspaces: [], addedInAFutureVersion: true },
    }));
    const { client } = await connect(host);
    expect(await client.request('workspace.list')).toEqual({ workspaces: [] });
    expect(host.last.requests('workspace.list')[0]?.params).toEqual({});
  });

  it('Host 回的错误映射为 WevirRpcError：按错误码名收窄并解析 data；不认识的错误码与不合 schema 的 data 原样保留', async () => {
    const busy = {
      code: ErrorCode.SESSION_BUSY,
      message: 'session is busy',
      data: {
        state: 'running',
        activeTurn: { turnId: 'trn_1', startedAt: '2026-10-13T00:00:00.000Z' },
      },
    };
    const host = new FakeHost()
      .on('session.send', () => ({ error: busy }))
      .on('session.cancel', () => ({
        error: { code: -32099, message: 'from the future', data: 1 },
      }))
      .on('session.close', () => ({
        error: { code: ErrorCode.SESSION_BUSY, message: 'busy', data: { state: 'dancing' } },
      }));
    const { client } = await connect(host);
    const error = await client
      .request('session.send', { sessionId: SES, content: [{ type: 'text', text: 'hi' }] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WevirRpcError);
    if (!isRpcError(error, 'SESSION_BUSY')) throw new Error('expected SESSION_BUSY');
    expect(error).toMatchObject({
      method: 'session.send',
      code: -32021,
      message: 'session is busy',
    });
    expect(error.data?.state).toBe('running');
    expect(error.data?.activeTurn?.turnId).toBe('trn_1');
    expect(error.is('ALREADY_DECIDED')).toBe(false);

    const unknown = (await client
      .request('session.cancel', { sessionId: SES })
      .catch((e) => e)) as WevirRpcError;
    expect(unknown).toMatchObject({
      code: -32099,
      codeName: undefined,
      data: undefined,
      rawData: 1,
    });

    const odd = (await client
      .request('session.close', { sessionId: SES })
      .catch((e) => e)) as WevirRpcError;
    expect(odd).toMatchObject({
      codeName: 'SESSION_BUSY',
      data: undefined,
      rawData: { state: 'dancing' },
    });
  });

  it('结果不合 schema 报 ProtocolError', async () => {
    const host = new FakeHost().on('workspace.list', () => ({ result: { workspaces: 'nope' } }));
    const { client } = await connect(host);
    await expect(client.request('workspace.list')).rejects.toBeInstanceOf(ProtocolError);
  });

  it('请求超时报 RequestTimeoutError（sent: true），迟到的响应被忽略', async () => {
    const host = new FakeHost().on('workspace.list', () => 'no-reply');
    const { client } = await connect(host);
    const error = await client.request('workspace.list', {}, { timeoutMs: 20 }).catch((e) => e);
    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect(error).toMatchObject({ method: 'workspace.list', timeoutMs: 20, sent: true });
    const id = host.last.requests('workspace.list')[0]?.id as number;
    host.last.reply(id, { result: { workspaces: [] } });
    expect(await client.request('host.ping')).toEqual({});
  });

  it('已发出的请求遇到断线报 ConnectionLostError，不重发；断线期间的请求排队，重连后发出', async () => {
    const host = new FakeHost().on('workspace.list', () => 'no-reply');
    const { client } = await connect(host, { reconnect: { initialDelayMs: 50 } });
    const first = host.last;
    const inflight = client.request('workspace.list');
    await vi.waitFor(() => expect(first.requests('workspace.list')).toHaveLength(1));
    first.drop(1001, 'host is shutting down');
    const lost = await inflight.catch((e: unknown) => e);
    expect(lost).toBeInstanceOf(ConnectionLostError);
    expect(lost).toMatchObject({ method: 'workspace.list', closeCode: 1001 });

    expect(client.state.status).toBe('reconnecting');
    host.on('workspace.list', () => ({ result: { workspaces: [] } }));
    const queued = client.request('workspace.list');
    expect(await queued).toEqual({ workspaces: [] });
    expect(host.sockets).toHaveLength(2);
    expect(first.requests('workspace.list')).toHaveLength(1);
  });

  it('排队等连接超过请求时限报 RequestTimeoutError（sent: false）', async () => {
    const host = new FakeHost();
    const { client } = await connect(host, { reconnect: { initialDelayMs: 10_000 } });
    host.last.drop();
    const error = await client.request('host.ping', {}, { timeoutMs: 20 }).catch((e) => e);
    expect(error).toBeInstanceOf(RequestTimeoutError);
    expect(error).toMatchObject({ sent: false, timeoutMs: 20 });
  });
  it('execution requests with queue disabled stay unsent after reconnection', async () => {
    const host = new FakeHost();
    const { client } = await connect(host, { reconnect: { initialDelayMs: 10000 } });
    host.last.drop();
    await expect(
      client.request(
        'session.send',
        { sessionId: SES, content: [{ type: 'text', text: 'synthetic offline draft' }] },
        { queue: false },
      ),
    ).rejects.toBeInstanceOf(ConnectionLostError);
    client.reconnectNow();
    await vi.waitFor(() => expect(client.state.status).toBe('connected'));
    expect(host.sockets.flatMap((socket) => socket.requests('session.send'))).toHaveLength(0);
  });

  it('close()：在途与排队的请求报 ClientClosedError，之后的请求立即失败；以 1000 关闭连接', async () => {
    const host = new FakeHost().on('workspace.list', () => 'no-reply');
    const { client, statuses } = await connect(host);
    const inflight = client.request('workspace.list');
    await vi.waitFor(() => expect(host.last.requests('workspace.list')).toHaveLength(1));
    client.close();
    await expect(inflight).rejects.toBeInstanceOf(ClientClosedError);
    await expect(client.request('host.ping')).rejects.toBeInstanceOf(ClientClosedError);
    expect(host.last.closedByClient?.code).toBe(1000);
    expect(statuses()).toEqual(['connecting', 'connected', 'closed']);
    client.close();
  });
});

describe('连接健康与重连', () => {
  it('每隔 pingIntervalMs 发一次 host.ping', async () => {
    const host = new FakeHost();
    await connect(host, { timeouts: { pingIntervalMs: 20, heartbeatMs: 1000 } });
    await vi.waitFor(() =>
      expect(host.last.requests('host.ping').length).toBeGreaterThanOrEqual(3),
    );
  });

  it('心跳超时（ping 没有回音、也没有任何帧）：放弃连接，以 heartbeat_timeout 重连', async () => {
    const host = new FakeHost();
    const { client, statuses } = await connect(host, {
      timeouts: { pingIntervalMs: 20, heartbeatMs: 70 },
    });
    const dead = host.last;
    host.on('host.ping', () => 'no-reply');
    await vi.waitFor(() => expect(statuses()).toContain('reconnecting:heartbeat_timeout'));
    expect(dead.closedByClient).toBeDefined();
    host.on('host.ping', () => ({ result: {} }));
    await vi.waitFor(() => expect(client.state.status).toBe('connected'));
    expect(host.sockets).toHaveLength(2);
  });

  it('只要有帧到达就不算静默：ping 不回但事件不断时连接保持', async () => {
    const host = new FakeHost().on('host.ping', () => 'no-reply');
    const { client } = await connect(host, { timeouts: { pingIntervalMs: 10, heartbeatMs: 60 } });
    const timer = setInterval(
      () => host.last.notify('events.event', { subscriptionId: 'sub_x', event: event(1) }),
      15,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    clearInterval(timer);
    expect(client.state.status).toBe('connected');
    expect(host.sockets).toHaveLength(1);
  });

  it('令牌被拒：端点固定时不再重试（closed）；给了解析函数则按慢速退避重试', async () => {
    const reject = () => ({ error: { code: ErrorCode.UNAUTHORIZED, message: 'unauthorized' } });

    const fixed = new FakeHost();
    const a = await connect(fixed);
    fixed.on('host.hello', reject);
    fixed.last.drop();
    await vi.waitFor(() => expect(a.client.state.status).toBe('closed'));
    expect(isRpcError((a.client.state as { error?: unknown }).error, 'UNAUTHORIZED')).toBe(true);

    const resolved = new FakeHost();
    const b = await connect(resolved, { endpoint: () => ENDPOINT });
    resolved.on('host.hello', reject);
    resolved.last.drop();
    const delays = () => b.states.flatMap((s) => (s.status === 'reconnecting' ? [s.delayMs] : []));
    await vi.waitFor(() => expect(delays().length).toBeGreaterThanOrEqual(3));
    expect(delays().slice(0, 3)).toEqual([5, 40, 80]);
    expect(b.statuses().slice(-1)).toEqual(['reconnecting:unauthorized']);
    resolved.on('host.hello', () => ({ result: HELLO }));
    b.client.reconnectNow();
    await vi.waitFor(() => expect(b.client.state.status).toBe('connected'));
  });

  it('经中继（0.110.0）：4104 与中继说客户端不合规时不再重连；4103、4105、电脑不在中继上、限速时慢速重试；4100 与中继满了照常重试', async () => {
    const outcome = (client: WevirClient) => {
      const state = client.state;
      return state.status === 'reconnecting' ? state.delayMs : state.status;
    };
    /** 连上之后中继以 `code` 断开：下一次尝试前的延迟，不再重连时是 `closed`。 */
    const after = async (code: number) => {
      const host = new FakeHost();
      const { client } = await connect(host);
      host.last.drop(code);
      await vi.waitFor(() => expect(client.state.status).not.toBe('connected'));
      return outcome(client);
    };
    /** 断线后的那次尝试以 `cause` 失败（哪条路都没走通）：再下一次尝试前的延迟（普通退避此时已翻倍成 10），或 `closed`。 */
    const attempt = async (cause: Error) => {
      const host = new FakeHost();
      const { client } = await connect(host);
      host.autoOpen = false;
      host.last.drop(1006);
      await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
      host.last.drop(1006, '', cause);
      await vi.waitFor(() => {
        const state = client.state;
        expect(
          state.status === 'closed' || (state.status === 'reconnecting' && state.attempt === 2),
        ).toBe(true);
      });
      return outcome(client);
    };
    const unreachable = (relay: RemoteRelayFailure) =>
      attempt(new RemoteUnreachableError(['relay.example.com'], relay));
    expect(await after(RelayCloseCode.PROTOCOL_ERROR)).toBe('closed');
    expect(await after(RelayCloseCode.LIMIT_EXCEEDED)).toBe(40);
    expect(await after(RelayCloseCode.HOST_REJECTED)).toBe(40);
    expect(await after(RelayCloseCode.HOST_UNAVAILABLE)).toBe(5);
    expect(await unreachable('protocol_error')).toBe('closed');
    expect(await unreachable('offline')).toBe(40);
    expect(await unreachable('rate_limited')).toBe(40);
    expect(await unreachable('limit_exceeded')).toBe(40);
    expect(await unreachable('host_rejected')).toBe(40);
    expect(await unreachable('busy')).toBe(10);
    expect(await unreachable('host_unavailable')).toBe(10);
    expect(await attempt(new RemoteUnreachableError(['192.168.1.5:47830']))).toBe(10);
  });

  it('重连时协议不兼容：closed，订阅的迭代以该错误结束', async () => {
    const host = new FakeHost();
    subscribeHandler(host, () => 0);
    const { client } = await connect(host);
    const subscription = client.subscribe(SES);
    await take(subscription, 1);
    host.on('host.hello', () => ({
      error: { code: ErrorCode.INCOMPATIBLE_PROTOCOL, message: 'incompatible protocol version' },
    }));
    host.last.drop();
    await expect(subscription.next()).rejects.toSatisfy((e) =>
      isRpcError(e, 'INCOMPATIBLE_PROTOCOL'),
    );
    expect(client.state.status).toBe('closed');
    expect(await subscription.next()).toEqual({ done: true, value: undefined });
  });

  it('状态监听器抛错只告警，不影响连接', async () => {
    const host = new FakeHost();
    const { client, warnings } = await connect(host);
    client.onStateChange(() => {
      throw new Error('listener bug');
    });
    host.last.drop();
    await vi.waitFor(() => expect(client.state.status).toBe('connected'));
    expect(warnings).toContain('a connection state listener threw');
  });
});

describe('订阅', () => {
  it('订阅结果与紧随其后的事件在同一轮里到达：路由已同步登记，不误判缺口', async () => {
    const host = new FakeHost().on('events.subscribe', (_params, socket) => {
      queueMicrotask(() => {
        const id = socket.requests('events.subscribe')[0]?.id as number;
        socket.reply(id, { result: { subscriptionId: 'sub_1', replayedThroughSeq: 2 } });
        socket.notify('events.event', { subscriptionId: 'sub_1', event: event(1) });
        socket.notify('events.event', { subscriptionId: 'sub_1', event: event(2) });
      });
      return 'no-reply';
    });
    const { client } = await connect(host);
    const subscription = client.subscribe(SES);
    expect(seqs(await take(subscription, 3))).toEqual([1, 2, 'caught_up@2']);
    expect(host.last.requests('events.subscribe')).toHaveLength(1);
    expect(subscription.caughtUp).toBe(true);
  });

  it('同一会话多播同一个已校验事件，最后一个消费者关闭才退订', async () => {
    const host = new FakeHost();
    subscribeHandler(host, () => 0);
    const { client } = await connect(host);
    const a = client.subscribe(SES);
    const b = client.subscribe(SES);
    await take(a, 1);
    await take(b, 1);
    expect(host.last.requests('events.subscribe')).toHaveLength(1);
    host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(1) });
    const [left, right] = await Promise.all([a.next(), b.next()]);
    if (left.value?.type !== 'event' || right.value?.type !== 'event')
      throw new Error('missing event');
    expect(left.value.event).toBe(right.value.event);
    a.close();
    expect(host.last.requests('events.unsubscribe')).toHaveLength(0);
    b.close();
    expect(host.last.requests('events.unsubscribe')[0]?.params).toEqual({
      subscriptionId: 'sub_1',
    });
  });

  it('晚加入的历史消费者从较早位置补发，现有消费者不重放、不重复追平', async () => {
    const host = new FakeHost();
    subscribeHandler(host, () => 2);
    const { client } = await connect(host);
    const sidebar = client.subscribe(SES, { sinceSeq: 2, elideSuperseded: true });
    expect(seqs(await take(sidebar, 1))).toEqual(['caught_up@2']);
    const transcript = client.subscribe(SES, { elideSuperseded: true });
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(2));
    expect(host.last.requests('events.subscribe')[1]?.params).toEqual({
      sessionId: SES,
      sinceSeq: 0,
      elideSuperseded: true,
    });
    await tick();
    for (const seq of [1, 2, 3])
      host.last.notify('events.event', { subscriptionId: 'sub_2', event: event(seq) });
    expect(seqs(await take(transcript, 4))).toEqual([1, 2, 'caught_up@2', 3]);
    expect(seqs(await take(sidebar, 1))).toEqual([3]);
    expect(sidebar.lastSeq).toBe(3);
  });

  it('完整回放需求优先；消费者退出后重连恢复精简回放', async () => {
    const host = new FakeHost();
    subscribeHandler(host, () => 0);
    const { client } = await connect(host);
    const projected = client.subscribe(SES, { elideSuperseded: true });
    await take(projected, 1);
    const full = client.subscribe(SES);
    await take(full, 1);
    expect(
      host.last.requests('events.subscribe').map((request) => request.params.elideSuperseded),
    ).toEqual([true, undefined]);
    full.close();
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(1));
    expect(host.last.requests('events.subscribe')[0]?.params.elideSuperseded).toBe(true);
  });

  it('缺口：退订旧订阅、以 sinceSeq = lastSeq 重新订阅；旧订阅后来的事件被丢弃', async () => {
    const host = new FakeHost();
    let through = 0;
    subscribeHandler(host, () => through);
    const { client } = await connect(host);
    const subscription = client.subscribe(SES);
    await take(subscription, 1);
    const socket = host.last;
    through = 3;
    socket.notify('events.event', { subscriptionId: 'sub_1', event: event(1) });
    socket.notify('events.event', { subscriptionId: 'sub_1', event: event(3) });
    socket.notify('events.event', { subscriptionId: 'sub_1', event: event(4) });
    await vi.waitFor(() => expect(socket.requests('events.subscribe')).toHaveLength(2));
    expect(socket.requests('events.unsubscribe')[0]?.params).toEqual({ subscriptionId: 'sub_1' });
    expect(socket.requests('events.subscribe')[1]?.params).toEqual({ sessionId: SES, sinceSeq: 1 });
    await tick();
    for (const seq of [2, 3])
      socket.notify('events.event', { subscriptionId: 'sub_2', event: event(seq) });
    expect(seqs(await take(subscription, 3))).toEqual([1, 2, 3]);
    expect(subscription.lastSeq).toBe(3);
  });

  it('断线重连后自动以最大 seq 续订（新的 subscriptionId），对上层透明', async () => {
    const host = new FakeHost();
    let through = 2;
    subscribeHandler(host, () => through);
    const { client } = await connect(host);
    const subscription = client.subscribe(SES);
    await tick();
    host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(1) });
    host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(2) });
    expect(seqs(await take(subscription, 3))).toEqual([1, 2, 'caught_up@2']);
    through = 4;
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(1));
    expect(host.last.requests('events.subscribe')[0]?.params).toEqual({
      sessionId: SES,
      sinceSeq: 2,
    });
    await tick();
    for (const seq of [3, 4, 5])
      host.last.notify('events.event', { subscriptionId: 'sub_2', event: event(seq) });
    expect(seqs(await take(subscription, 3))).toEqual([3, 4, 5]);
  });

  it('elideSuperseded（0.127.0）：首次订阅与断线后的续订都带上；不要求时不带', async () => {
    const OTHER = 'ses_01JA2B3C4D5E6F7G8H9JKMNPR0' as SessionId;
    const host = new FakeHost();
    subscribeHandler(host, () => 2);
    const { client } = await connect(host);
    const subscription = client.subscribe(SES, { elideSuperseded: true });
    client.subscribe(OTHER);
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(2));
    expect(host.last.requests('events.subscribe').map((r) => r.params)).toEqual([
      { sessionId: SES, sinceSeq: 0, elideSuperseded: true },
      { sessionId: OTHER, sinceSeq: 0 },
    ]);
    await tick();
    for (const seq of [1, 2])
      host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(seq) });
    await take(subscription, 3);
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(2));
    expect(host.last.requests('events.subscribe')[0]?.params).toEqual({
      sessionId: SES,
      sinceSeq: 2,
      elideSuperseded: true,
    });
  });

  it('本地 lastSeq 比 Host 新：产出 reset，从 0 重新订阅', async () => {
    const host = new FakeHost();
    subscribeHandler(host, () => 2);
    const { client } = await connect(host);
    const subscription = client.subscribe(SES, { sinceSeq: 9 });
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(2));
    expect(host.last.requests('events.subscribe').map((r) => r.params.sinceSeq)).toEqual([9, 0]);
    expect(host.last.requests('events.unsubscribe')[0]?.params).toEqual({
      subscriptionId: 'sub_1',
    });
    await tick();
    for (const seq of [1, 2])
      host.last.notify('events.event', { subscriptionId: 'sub_2', event: event(seq) });
    expect(seqs(await take(subscription, 4))).toEqual(['reset', 1, 2, 'caught_up@2']);
  });

  it('重新订阅时 Host 正在退出（HOST_SHUTTING_DOWN）：订阅不结束，重连后续订', async () => {
    const host = new FakeHost();
    let through = 0;
    subscribeHandler(host, () => through);
    const { client } = await connect(host);
    const subscription = client.subscribe(SES);
    await take(subscription, 1);
    through = 2;
    host.on('events.subscribe', () => ({
      error: { code: ErrorCode.HOST_SHUTTING_DOWN, message: 'host is shutting down' },
    }));
    // 制造缺口，触发重新订阅。
    host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(2) });
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(2));
    await tick();
    subscribeHandler(host, () => through);
    host.last.drop(1001, 'host is shutting down');
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('events.subscribe')).toHaveLength(1));
    await tick();
    for (const seq of [1, 2])
      host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(seq) });
    expect(seqs(await take(subscription, 2))).toEqual([1, 2]);
  });

  it('订阅请求超时：放弃这条连接，重连后续订', async () => {
    const host = new FakeHost().on('events.subscribe', () => 'no-reply');
    const { client, statuses } = await connect(host, { timeouts: { requestMs: 30 } });
    const subscription = client.subscribe(SES);
    await vi.waitFor(() => expect(statuses()).toContain('reconnecting:connection_lost'));
    expect(host.sockets[0]?.closedByClient?.reason).toBe('events.subscribe timed out');
    subscribeHandler(host, () => 0);
    expect(seqs(await take(subscription, 1))).toEqual(['caught_up@0']);
  });

  it('Host 每次都在同一位置发不合协议的事件：重新订阅几次没有进展后，迭代以 ProtocolError 结束', async () => {
    const host = new FakeHost();
    let next = 1;
    host.on('events.subscribe', (_params, socket) => {
      const subscriptionId = `sub_${next++}`;
      setTimeout(() => {
        socket.notify('events.event', { subscriptionId, event: event(1) });
        socket.notify('events.event', { subscriptionId, event: { seq: 2, broken: true } });
      }, 5);
      return { result: { subscriptionId, replayedThroughSeq: 3 } };
    });
    host.on('events.unsubscribe', () => ({ result: {} }));
    const { client } = await connect(host);
    const subscription = client.subscribe(SES);
    const items: SubscriptionItem[] = [];
    const error = await (async () => {
      for await (const item of subscription) items.push(item);
    })().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProtocolError);
    expect(seqs(items)).toEqual([1]);
    // 首次订阅 + 3 次重新订阅。
    expect(host.last.requests('events.subscribe')).toHaveLength(4);
  });

  it('会话不存在：迭代以 SESSION_NOT_FOUND 结束', async () => {
    const host = new FakeHost().on('events.subscribe', () => ({
      error: { code: ErrorCode.SESSION_NOT_FOUND, message: 'session not found' },
    }));
    const { client } = await connect(host);
    await expect(client.subscribe(SES).next()).rejects.toSatisfy((e) =>
      isRpcError(e, 'SESSION_NOT_FOUND'),
    );
  });

  it('close() 只移除自己的消费者；client.close() 让其他迭代正常结束', async () => {
    const host = new FakeHost();
    subscribeHandler(host, () => 0);
    const { client } = await connect(host);
    const a = client.subscribe(SES);
    const b = client.subscribe(SES);
    await take(a, 1);
    await take(b, 1);
    a.close();
    expect(host.last.requests('events.unsubscribe')).toHaveLength(0);
    host.last.notify('events.event', { subscriptionId: 'sub_1', event: event(1) });
    expect(await a.next()).toEqual({ done: true, value: undefined });
    expect(seqs(await take(b, 1))).toEqual([1]);
    client.close();
    expect(await b.next()).toEqual({ done: true, value: undefined });
    await expect(client.subscribe(SES).next()).rejects.toBeInstanceOf(ClientClosedError);
  });
});

describe('账号（R6）', () => {
  const signedOut = { kind: 'chatgpt', status: 'signed_out' };
  const signedIn = { kind: 'chatgpt', status: 'signed_in', email: 'me@example.com', plan: 'plus' };

  it('watchAccount：先 account.get，之后的 account.updated 照收；重连后再 account.get；Host 没有功能时不调', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { chatgpt_account: true } } }));
    let current: unknown = signedOut;
    host.on('account.get', () => ({ result: { account: current } }));
    const { client, warnings } = await connect(host);
    const seen: unknown[] = [];
    const stop = client.watchAccount('chatgpt', (account) => seen.push(account));
    await vi.waitFor(() => expect(seen).toEqual([signedOut]));
    host.last.notify('account.updated', { account: signedIn });
    host.last.notify('account.updated', { account: { kind: 'chatgpt', status: 'gone' } });
    expect(seen).toEqual([signedOut, signedIn]);
    expect(warnings).toContain('ignored a malformed account.updated notification');
    current = signedIn;
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(seen).toEqual([signedOut, signedIn, signedIn]));
    expect(host.last.requests('account.get')).toHaveLength(1);
    stop();
    host.last.notify('account.updated', { account: signedOut });
    expect(seen).toHaveLength(3);

    const plain = new FakeHost();
    const { client: old } = await connect(plain);
    old.watchAccount('chatgpt', (account) => seen.push(account));
    await tick();
    expect(plain.last.requests('account.get')).toEqual([]);
  });
});

describe('全部账号（0.19.0）', () => {
  const claudeIn = { kind: 'claude', status: 'signed_in', signIn: 'command' };
  const claudeOut = { kind: 'claude', status: 'signed_out', signIn: 'command' };
  const cursorOut = { kind: 'cursor', status: 'signed_out', signIn: 'in_app' };

  it('watchAccounts：有 subscription_sources 时读 account.list，通知按种类替换；重连后再读；只有 ChatGPT 时读 account.get；都没有时给空表', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({
      result: { ...HELLO, features: { subscription_sources: true } },
    }));
    let accounts: unknown[] = [claudeIn, cursorOut];
    host.on('account.list', () => ({ result: { accounts } }));
    const { client } = await connect(host);
    const seen: unknown[][] = [];
    const stop = client.watchAccounts((list) => seen.push(list));
    await vi.waitFor(() => expect(seen).toEqual([[claudeIn, cursorOut]]));
    host.last.notify('account.updated', { account: claudeOut });
    host.last.notify('account.updated', { account: { kind: 'grok', status: 'signed_in' } });
    expect(seen.at(-1)).toEqual([claudeOut, cursorOut, { kind: 'grok', status: 'signed_in' }]);
    accounts = [claudeOut];
    host.last.drop();
    await vi.waitFor(() => expect(seen.at(-1)).toEqual([claudeOut]));
    stop();

    const chatgptOnly = new FakeHost();
    chatgptOnly.on('host.hello', () => ({
      result: { ...HELLO, features: { chatgpt_account: true } },
    }));
    chatgptOnly.on('account.get', () => ({
      result: { account: { kind: 'chatgpt', status: 'signed_out' } },
    }));
    const { client: second } = await connect(chatgptOnly);
    const lists: unknown[][] = [];
    second.watchAccounts((list) => lists.push(list));
    await vi.waitFor(() => expect(lists).toEqual([[{ kind: 'chatgpt', status: 'signed_out' }]]));

    const plain = new FakeHost();
    const { client: old } = await connect(plain);
    const empty: unknown[][] = [];
    old.watchAccounts((list) => empty.push(list));
    await vi.waitFor(() => expect(empty).toEqual([[]]));
    expect(plain.last.requests('account.list')).toEqual([]);
  });

  const added = { kind: 'claude', id: 'claude-5704', status: 'signed_in', signIn: 'command' };
  const subscriptionHost = () =>
    new FakeHost().on('host.hello', () => ({
      result: { ...HELLO, features: { subscription_sources: true } },
    }));

  it('account.remove 成功后从表里去掉这个账号，之后别的账号的通知不会把它带回来；失败时不动', async () => {
    const host = subscriptionHost();
    host.on('account.list', () => ({ result: { accounts: [claudeIn, added] } }));
    host.on('account.remove', ({ id }) =>
      id === added.id
        ? { result: {} }
        : { error: { code: ErrorCode.INVALID_PARAMS, message: `no account ${id}` } },
    );
    const { client } = await connect(host);
    const seen: unknown[][] = [];
    client.watchAccounts((list) => seen.push(list));
    await vi.waitFor(() => expect(seen).toEqual([[claudeIn, added]]));
    await client.request('account.remove', { id: added.id });
    expect(seen.at(-1)).toEqual([claudeIn]);
    host.last.notify('account.updated', { account: claudeOut });
    expect(seen.at(-1)).toEqual([claudeOut]);
    await expect(client.request('account.remove', { id: 'claude-gone' })).rejects.toSatisfy((e) =>
      isRpcError(e, 'INVALID_PARAMS'),
    );
    expect(seen).toHaveLength(3);
  });

  it('读全部时到达的通知叠在新读到的表上，不丢掉新表；Host 已不再有的账号随之消失', async () => {
    const host = subscriptionHost();
    let reply = true;
    let accounts: unknown[] = [claudeIn, added];
    host.on('account.list', () => (reply ? { result: { accounts } } : 'no-reply'));
    const { client } = await connect(host);
    const seen: unknown[][] = [];
    client.watchAccounts((list) => seen.push(list));
    await vi.waitFor(() => expect(seen).toEqual([[claudeIn, added]]));
    // Host 重启后不再有添加的账号；重连后的读还在途时，首个账号先来了一条通知。
    reply = false;
    accounts = [claudeIn, cursorOut];
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('account.list')).toHaveLength(1));
    host.last.notify('account.updated', { account: claudeOut });
    const read = host.last.requests('account.list')[0];
    if (read === undefined) throw new Error('no account.list');
    host.last.reply(read.id, { result: { accounts } });
    await vi.waitFor(() => expect(seen.at(-1)).toEqual([claudeOut, cursorOut]));
  });

  it('refreshAccounts：再读一次全部交给每个监听器，失败时 reject 而不交给 onError', async () => {
    const host = subscriptionHost();
    let result: Reply = { result: { accounts: [claudeIn, added] } };
    host.on('account.list', () => result);
    const { client } = await connect(host);
    const seen: unknown[][] = [];
    const errors: unknown[] = [];
    client.watchAccounts(
      (list) => seen.push(list),
      (error) => errors.push(error),
    );
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    // 别的设备删掉了添加的账号：Host 不发通知，回到前台时重读才知道。
    result = { result: { accounts: [claudeIn] } };
    await client.refreshAccounts();
    expect(seen.at(-1)).toEqual([claudeIn]);
    result = { error: { code: ErrorCode.INTERNAL_ERROR, message: 'boom' } };
    await expect(client.refreshAccounts()).rejects.toBeDefined();
    expect(errors).toEqual([]);
    expect(seen).toHaveLength(2);
  });
});

describe('Host 设置（R11）', () => {
  it('watchSettings：先 settings.get，之后的 settings.updated 照收；重连后再 settings.get；Host 没有功能时不调', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { host_settings: true } } }));
    let current = { sendWhileBusy: 'steer' };
    host.on('settings.get', () => ({ result: { settings: current } }));
    const { client, warnings } = await connect(host);
    const seen: unknown[] = [];
    const stop = client.watchSettings((settings) => seen.push(settings));
    await vi.waitFor(() => expect(seen).toEqual([{ sendWhileBusy: 'steer' }]));
    host.last.notify('settings.updated', { settings: { sendWhileBusy: 'queue' } });
    host.last.notify('settings.updated', { settings: { sendWhileBusy: 'later' } });
    expect(seen).toEqual([{ sendWhileBusy: 'steer' }, { sendWhileBusy: 'queue' }]);
    expect(warnings).toContain('ignored a malformed settings.updated notification');
    current = { sendWhileBusy: 'queue' };
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(seen).toHaveLength(3));
    expect(seen[2]).toEqual({ sendWhileBusy: 'queue' });
    stop();
    host.last.notify('settings.updated', { settings: { sendWhileBusy: 'steer' } });
    expect(seen).toHaveLength(3);

    const plain = new FakeHost();
    const { client: old } = await connect(plain);
    old.watchSettings((settings) => seen.push(settings));
    await tick();
    expect(plain.last.requests('settings.get')).toEqual([]);
  });
});

describe('全局插件（0.41.0）', () => {
  it('watchPlugins：首次 / 变化 / 重连重读，旧响应不覆盖新列表，退订与旧 Host 不再读取', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { plugins: true } } }));
    const current = { connectors: [], skills: [] };
    host.on('plugins.list', () => ({ result: current }));
    const { client } = await connect(host);
    const seen: unknown[] = [];
    const stop = client.watchPlugins((value) => seen.push(value));
    await vi.waitFor(() => expect(seen).toEqual([{ connectors: [], skills: [] }]));
    host.last.notify('plugins.changed', {});
    await vi.waitFor(() => expect(host.last.requests('plugins.list')).toHaveLength(2));
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    host.on('plugins.list', () => 'no-reply');
    host.last.notify('plugins.changed', {});
    host.last.notify('plugins.changed', {});
    await vi.waitFor(() => expect(host.last.requests('plugins.list')).toHaveLength(4));
    const requests = host.last.requests('plugins.list');
    host.last.reply(requests[3]?.id as number, {
      result: {
        connectors: [],
        skills: [
          {
            id: 'skl_1',
            name: 'new',
            description: 'new',
            source: 'wevir',
            path: '/tmp/new/SKILL.md',
            enabled: true,
          },
        ],
      },
    });
    host.last.reply(requests[2]?.id as number, { result: current });
    await tick();
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)).toMatchObject({ skills: [{ name: 'new' }] });
    host.on('plugins.list', () => ({ result: current }));
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(seen).toHaveLength(4));
    stop();
    host.last.notify('plugins.changed', {});
    await tick();
    expect(seen).toHaveLength(4);
    const plain = new FakeHost();
    const { client: old } = await connect(plain);
    old.watchPlugins((value) => seen.push(value));
    await tick();
    expect(plain.last.requests('plugins.list')).toEqual([]);
  });
});

describe('跨会话记忆（0.57.0）', () => {
  it('watchMemory：首次与重连读一次；全局的与这个项目的 memory.changed 重读，别的项目的不读；退订与旧 Host 不再读取', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { memory: true } } }));
    const workspaceId = 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR';
    host.on('memory.list', () => ({ result: { notes: [], unreadable: [] } }));
    const { client, warnings } = await connect(host);
    const seen: unknown[] = [];
    const stop = client.watchMemory(workspaceId, (value) => seen.push(value));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(host.last.requests('memory.list')[0]?.params).toEqual({ workspaceId });
    host.last.notify('memory.changed', { scope: 'project', workspaceId, name: 'a' });
    host.last.notify('memory.changed', { scope: 'global', name: 'b' });
    host.last.notify('memory.changed', {
      scope: 'project',
      workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQS',
      name: 'c',
    });
    host.last.notify('memory.changed', { scope: 'team' });
    await vi.waitFor(() => expect(host.last.requests('memory.list')).toHaveLength(3));
    await tick();
    expect(host.last.requests('memory.list')).toHaveLength(3);
    expect(warnings).toContain('ignored a malformed memory.changed notification');
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('memory.list')).toHaveLength(1));
    stop();
    host.last.notify('memory.changed', { scope: 'global' });
    await tick();
    expect(host.last.requests('memory.list')).toHaveLength(1);

    const plain = new FakeHost();
    const { client: old } = await connect(plain);
    old.watchMemory(undefined, (value) => seen.push(value));
    await tick();
    expect(plain.last.requests('memory.list')).toEqual([]);
  });
});

describe('用量统计（0.62.0）', () => {
  it('onUsageChanged：usage.changed 与重连后都通知；退订后不再通知', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { usage_stats: true } } }));
    const { client } = await connect(host);
    let calls = 0;
    const stop = client.onUsageChanged(() => {
      calls += 1;
    });
    host.last.notify('usage.changed', {});
    await vi.waitFor(() => expect(calls).toBe(1));
    host.last.drop();
    await vi.waitFor(() => expect(calls).toBe(2));
    stop();
    host.last.notify('usage.changed', {});
    await tick();
    expect(calls).toBe(2);
  });
});

describe('自动化（0.66.0）', () => {
  it('onAutomationsChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { automations: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onAutomationsChanged((change) => changes.push(change));
    host.last.notify('automation.changed', { automationId: 'aut_1', deleted: true });
    await vi.waitFor(() => expect(changes).toEqual([{ automationId: 'aut_1', deleted: true }]));
    host.last.notify('automation.changed', { automationId: 'nope' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed automation.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
    host.last.notify('automation.changed', { automationId: 'aut_1' });
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('调优的档案（0.85.0）', () => {
  it('onTuningChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { tuning: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onTuningChanged((change) => changes.push(change));
    host.last.notify('tuning.changed', { workspaceId: 'ws_1' });
    await vi.waitFor(() => expect(changes).toEqual([{ workspaceId: 'ws_1' }]));
    host.last.notify('tuning.changed', { workspaceId: 'nope' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed tuning.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
    host.last.notify('tuning.changed', {});
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('听写（0.92.0）', () => {
  it('onSpeechChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { speech: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onSpeechChanged((change) => changes.push(change));
    const status = {
      local: { state: 'ready', modelName: 'SenseVoice Small', downloadBytes: 1, installedBytes: 2 },
    };
    host.last.notify('speech.changed', { status });
    await vi.waitFor(() => expect(changes).toEqual([{ status }]));
    host.last.notify('speech.changed', { status: { local: { state: 'ready' } } });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed speech.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
  });
});

describe('办公文档预览（0.138.0）', () => {
  it('onOfficeChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { office_preview: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onOfficeChanged((change) => changes.push(change));
    const status = {
      state: 'ready',
      engineName: 'LibreOffice',
      version: '0.2.0',
      backend: 'wasm',
      downloadBytes: 1,
      installedBytes: 2,
    };
    host.last.notify('office.changed', { status });
    await vi.waitFor(() => expect(changes).toEqual([{ status }]));
    host.last.notify('office.changed', { status: { state: 'ready' } });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed office.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
  });
});

describe('会话列表推送（0.101.0）', () => {
  it('工作组摘要只转交有效通知，支持退订', async () => {
    const host = new FakeHost();
    const { client } = await connect(host);
    const listener = vi.fn();
    const stop = client.onWorkGroupSummaryUpdated(listener);
    const update = {
      sessionId: 'ses_01JA2B3C4D5E6F7G8H9JKMNPQR',
      segmentKey: '0eab8a0a3380abf4',
      summary: '排查登录令牌过期问题',
    };
    host.last.notify('session.workGroupSummaryUpdated', { ...update, summary: '' });
    host.last.notify('session.workGroupSummaryUpdated', update);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledWith(update));
    stop();
    host.last.notify('session.workGroupSummaryUpdated', update);
    await tick();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('onSessionsChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { session_list_push: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onSessionsChanged((change) => changes.push(change));
    const change = { listVersion: 8, upserted: [], removed: ['ses_01JA2B3C4D5E6F7G8H9JKMNPQR'] };
    host.last.notify('sessions.changed', change);
    await vi.waitFor(() => expect(changes).toEqual([change]));
    host.last.notify('sessions.changed', { listVersion: 9, upserted: [] });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed sessions.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
    host.last.notify('sessions.changed', change);
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('助理（0.120.0）', () => {
  const CHN = 'chn_01JA2B3C4D5E6F7G8H9JKMNPQR';
  const post = (seq: number) => ({
    id: `cpo_0${seq}JA2B3C4D5E6F7G8H9JKMNPQR`,
    channelId: CHN,
    seq,
    author: { kind: 'host' },
    content: [{ type: 'text', text: `post ${seq}` }],
    createdAt: '2026-10-23T08:00:00.000Z',
  });

  it('watchChannel：响应前到的补发帖子不丢，重连后从最后一条接着补，取消时退订', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { channels: true } } }));
    let next = 1;
    host.on('channel.subscribe', (params, socket) => {
      const subscriptionId = `sub_${next++}`;
      const frame = socket.sent.at(-1);
      setTimeout(() => {
        // 同一批帧：响应后紧跟补发，客户端还没处理完响应。
        socket.reply(frame?.id ?? 0, { result: { subscriptionId, lastSeq: 3 } });
        for (let seq = (params.afterSeq ?? 0) + 1; seq <= 3; seq++) {
          socket.notify('channel.posted', { subscriptionId, post: post(seq) });
        }
      }, 0);
      return 'no-reply';
    });
    host.on('channel.unsubscribe', () => ({ result: {} }));
    const { client } = await connect(host);
    const seen: number[] = [];
    const updates: unknown[] = [];
    const stop = client.watchChannel(CHN as never, {
      onPost: (item) => seen.push(item.seq),
      onUpdate: (update) => updates.push(update),
    });
    await vi.waitFor(() => expect(seen).toEqual([1, 2, 3]));
    expect(host.last.requests('channel.subscribe')[0]?.params).toEqual({
      channelId: CHN,
      afterSeq: 0,
    });
    host.last.notify('channel.updated', { subscriptionId: 'sub_1', threads: [] });
    await vi.waitFor(() => expect(updates).toEqual([{ threads: [] }]));
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() =>
      expect(host.last.requests('channel.subscribe')[0]?.params).toEqual({
        channelId: CHN,
        afterSeq: 3,
      }),
    );
    await tick();
    expect(seen).toEqual([1, 2, 3]);
    stop();
    await vi.waitFor(() =>
      expect(host.last.requests('channel.unsubscribe')[0]?.params).toEqual({
        subscriptionId: 'sub_2',
      }),
    );
  });

  it('onChannelsChanged：带上通知的内容，重连后以 undefined 通知', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { channels: true } } }));
    const { client } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onChannelsChanged((change) => changes.push(change));
    const change = { listVersion: 2, upserted: [], removed: [CHN] };
    host.last.notify('channels.changed', change);
    await vi.waitFor(() => expect(changes).toEqual([change]));
    host.last.drop();
    await vi.waitFor(() => expect(changes).toEqual([change, undefined]));
    stop();
  });
});

describe('防休眠（0.102.0）', () => {
  it('onPowerChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { prevent_sleep: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onPowerChanged((change) => changes.push(change));
    host.last.notify('power.changed', { keepAwake: true });
    await vi.waitFor(() => expect(changes).toEqual([{ keepAwake: true }]));
    host.last.notify('power.changed', { keepAwake: 'yes' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed power.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
  });
});

describe('推送（0.112.0）', () => {
  it('onPushChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { remote_push: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onPushChanged((change) => changes.push(change));
    const state = {
      enabled: true,
      registered: false,
      gatewayUrl: 'https://push.wevir.si',
      routeId: 'A'.repeat(43),
    };
    host.last.notify('push.changed', state);
    await vi.waitFor(() => expect(changes).toEqual([state]));
    host.last.notify('push.changed', { ...state, registered: 'yes' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed push.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
  });
});

describe('设备与配对（0.107.0）', () => {
  it('onRemoteDevicesChanged：三种通知各自带上内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { remote_devices: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onRemoteDevicesChanged((change) => changes.push(change));
    const pairingId = 'prg_01JA2B3C4D5E6F7G8H9JKMNPQR';
    const request = {
      pairingId,
      requestId: 'prq_01JA2B3C4D5E6F7G8H9JKMNPQR',
      name: 'iPhone',
      platform: 'ios',
      requestedAt: '2026-10-22T08:00:00.000Z',
    };
    host.last.notify('devices.changed', { devices: [] });
    host.last.notify('pairing.request', request);
    host.last.notify('pairing.ended', { pairingId, reason: 'denied' });
    const status = {
      listening: false,
      port: 47_830,
      interfaces: [],
      advertising: false,
      connections: 0,
    };
    host.last.notify('remote.changed', status);
    await vi.waitFor(() =>
      expect(changes).toEqual([
        { kind: 'devices', devices: [] },
        { kind: 'pairing_request', request },
        { kind: 'pairing_ended', ended: { pairingId, reason: 'denied' } },
        { kind: 'listener', status },
      ]),
    );
    host.last.notify('pairing.ended', { pairingId, reason: 'later' });
    host.last.notify('remote.changed', { listening: true });
    await tick();
    expect(changes).toHaveLength(4);
    expect(warnings.join('\n')).toMatch(/malformed pairing.ended/);
    expect(warnings.join('\n')).toMatch(/malformed remote.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(5));
    expect(changes[4]).toBeUndefined();
    stop();
  });
});

describe('收件箱（0.105.0）', () => {
  it('onInboxChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { inbox: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onInboxChanged((change) => changes.push(change));
    const change = { inboxVersion: 8, upserted: [], removed: ['turn_failed:trn_1'] };
    host.last.notify('inbox.changed', change);
    await vi.waitFor(() => expect(changes).toEqual([change]));
    host.last.notify('inbox.changed', { inboxVersion: 9, upserted: [] });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed inbox.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
  });
});

describe('通知意图与在场（0.106.0）', () => {
  const intent = {
    id: 'approval:apr_1',
    kind: 'approval',
    sessionId: 'ses_01JA2B3C4D5E6F7G8H9JKMNPQR',
    title: '修登录页',
    body: 'rm -rf dist',
    createdAt: '2026-10-22T08:00:00.000Z',
    collapseKey: 'session:ses_01JA2B3C4D5E6F7G8H9JKMNPQR',
  };

  it('watchNotifications：订阅一次，重连后再订；意图交给监听者，格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({
      result: { ...HELLO, features: { notification_intents: true } },
    }));
    host.on('notification.subscribe', () => ({ result: {} }));
    const { client, warnings } = await connect(host);
    const received: unknown[] = [];
    const stop = client.watchNotifications((item) => received.push(item));
    const other = client.watchNotifications(() => {});
    await vi.waitFor(() => expect(host.last.requests('notification.subscribe')).toHaveLength(1));
    host.last.notify('notification.intent', intent);
    await vi.waitFor(() => expect(received).toEqual([intent]));
    host.last.notify('notification.intent', { ...intent, kind: 'note' });
    await tick();
    expect(received).toHaveLength(1);
    expect(warnings).toContain('ignored a malformed notification.intent notification');
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('notification.subscribe')).toHaveLength(1));
    stop();
    other();
  });

  it('setPresence：值变了才发，重连后重报；Host 没有功能时只记下', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({
      result: { ...HELLO, features: { notification_intents: true } },
    }));
    host.on('presence.update', () => ({ result: {} }));
    const { client } = await connect(host);
    client.setPresence(true);
    client.setPresence(true);
    client.setPresence(false);
    await vi.waitFor(() =>
      expect(host.last.requests('presence.update').map((frame) => frame.params)).toEqual([
        { active: true },
        { active: false },
      ]),
    );
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() =>
      expect(host.last.requests('presence.update').map((frame) => frame.params)).toEqual([
        { active: false },
      ]),
    );

    const old = new FakeHost();
    const { client: legacy } = await connect(old);
    legacy.setPresence(true);
    legacy.watchNotifications(() => {});
    await tick();
    expect(old.last.requests('presence.update')).toEqual([]);
    expect(old.last.requests('notification.subscribe')).toEqual([]);
  });
});

describe('进程输出（0.69.0）', () => {
  it('onProcessesChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { process_output: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onProcessesChanged((change) => changes.push(change));
    const removed = { removed: { id: 'p1', startedAt: '2026-10-20T08:00:00.000Z' } };
    host.last.notify('process.changed', removed);
    await vi.waitFor(() => expect(changes).toEqual([removed]));
    host.last.notify('process.changed', { removed: { id: 'nope' } });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed process.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
    host.last.notify('process.changed', removed);
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('themes.updated', () => {
  it('validates updates, releases listeners, and receives updates after reconnecting', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { themes: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onThemesUpdated((change) => changes.push(change));
    const update = { activeId: 'lagoon', revisions: { lagoon: '1' } };
    host.last.notify('themes.updated', update);
    await vi.waitFor(() => expect(changes).toEqual([update]));
    host.last.notify('themes.updated', { activeId: '../invalid' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed themes.updated/);
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets.length).toBe(2));
    await vi.waitFor(() => expect(client.state.status).toBe('connected'));
    const inactive = { activeId: null, revisions: { lagoon: '2' } };
    host.last.notify('themes.updated', inactive);
    await vi.waitFor(() => expect(changes).toEqual([update, inactive]));
    stop();
    host.last.notify('themes.updated', update);
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('项目环境就绪（0.70.0）', () => {
  it('onReadinessChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({
      result: { ...HELLO, features: { workspace_readiness: true } },
    }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onReadinessChanged((change) => changes.push(change));
    const change = { workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR', root: '/p' };
    host.last.notify('readiness.changed', change);
    await vi.waitFor(() => expect(changes).toEqual([change]));
    host.last.notify('readiness.changed', { root: '/p' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed readiness.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
    host.last.notify('readiness.changed', change);
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('护栏（0.86.0）', () => {
  it('onGuardrailsChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({
      result: { ...HELLO, features: { tuning_guardrails: true } },
    }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onGuardrailsChanged((change) => changes.push(change));
    const change = { workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR' };
    host.last.notify('guardrail.changed', change);
    host.last.notify('guardrail.changed', {});
    await vi.waitFor(() => expect(changes).toEqual([change, {}]));
    host.last.notify('guardrail.changed', { workspaceId: 'nope' });
    await tick();
    expect(changes).toHaveLength(2);
    expect(warnings.join('\n')).toMatch(/malformed guardrail.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(3));
    expect(changes[2]).toBeUndefined();
    stop();
    host.last.notify('guardrail.changed', change);
    await tick();
    expect(changes).toHaveLength(3);
  });
});

describe('调优的建议（0.87.0）', () => {
  it('onTuningProposalsChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({
      result: { ...HELLO, features: { tuning_proposals: true } },
    }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onTuningProposalsChanged((change) => changes.push(change));
    const change = { workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR' };
    host.last.notify('tuning.proposal.changed', change);
    host.last.notify('tuning.proposal.changed', {});
    await vi.waitFor(() => expect(changes).toEqual([change, {}]));
    host.last.notify('tuning.proposal.changed', { workspaceId: 'nope' });
    await tick();
    expect(changes).toHaveLength(2);
    expect(warnings.join('\n')).toMatch(/malformed tuning.proposal.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(3));
    expect(changes[2]).toBeUndefined();
    stop();
    host.last.notify('tuning.proposal.changed', change);
    await tick();
    expect(changes).toHaveLength(3);
  });
});

describe('语言服务器（0.71.0）', () => {
  it('onLspChanged：带上通知的内容，重连后以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { lsp_status: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const stop = client.onLspChanged((change) => changes.push(change));
    const change = { serverId: 'typescript', root: '/x' };
    host.last.notify('lsp.changed', change);
    await vi.waitFor(() => expect(changes).toEqual([change]));
    host.last.notify('lsp.changed', { serverId: '' });
    await tick();
    expect(changes).toHaveLength(1);
    expect(warnings.join('\n')).toMatch(/malformed lsp.changed/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stop();
    host.last.notify('lsp.changed', change);
    await tick();
    expect(changes).toHaveLength(2);
  });
});

describe('用户终端（0.69.0）', () => {
  it('onTerminalOutput / onTerminalsChanged：带上通知的内容，重连后 changed 以 undefined 通知；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { user_terminal: true } } }));
    const { client, warnings } = await connect(host);
    const outputs: unknown[] = [];
    const changes: unknown[] = [];
    const stopOutput = client.onTerminalOutput((output) => outputs.push(output));
    const stopChanges = client.onTerminalsChanged((change) => changes.push(change));
    const id = 'trm_01JA2B3C4D5E6F7G8H9JKMNPQR';
    host.last.notify('terminal.output', { terminalId: id, offset: 0, data: '$ ' });
    host.last.notify('terminal.output', { terminalId: id, data: 'no offset' });
    host.last.notify('terminal.changed', { removed: { id } });
    await vi.waitFor(() => expect(changes).toEqual([{ removed: { id } }]));
    expect(outputs).toEqual([{ terminalId: id, offset: 0, data: '$ ' }]);
    expect(warnings.join('\n')).toMatch(/malformed terminal.output/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    stopOutput();
    stopChanges();
  });

  it('iOS 模拟器的通知：changed 重连后以 undefined 通知，orientation 与 show 带上内容；格式不对的忽略', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { ios_simulator: true } } }));
    const { client, warnings } = await connect(host);
    const changes: unknown[] = [];
    const orientations: unknown[] = [];
    const shows: unknown[] = [];
    const stops = [
      client.onSimulatorsChanged((change) => changes.push(change)),
      client.onSimulatorOrientation((change) => orientations.push(change)),
      client.onSimulatorShow((show) => shows.push(show)),
    ];
    const udid = '8A4F2C1E-3B5D-4E6F-9A7B-1C2D3E4F5A6B';
    host.last.notify('simulator.orientation', { udid, orientation: 'landscapeLeft' });
    host.last.notify('simulator.show', { udid });
    host.last.notify('simulator.show', { udid, sessionId: SES });
    host.last.notify('simulator.changed', { devices: [] });
    await vi.waitFor(() => expect(changes).toEqual([{ devices: [] }]));
    expect(orientations).toEqual([{ udid, orientation: 'landscapeLeft' }]);
    expect(shows).toEqual([{ udid, sessionId: SES }]);
    expect(warnings.join('\n')).toMatch(/malformed simulator.show/);
    host.last.drop();
    await vi.waitFor(() => expect(changes).toHaveLength(2));
    expect(changes[1]).toBeUndefined();
    for (const stop of stops) stop();
  });
});

describe('浏览器提供方（0.33.0）', () => {
  const request = {
    requestId: 'brq_01JA2B3C4D5E6F7G8H9JKMNPQR',
    sessionId: SES,
    cwd: '/work',
    command: { command: 'reload', args: { browserId: 'tab_1' } },
  };

  it('provideBrowser：连上时登记、重连后再登记；请求交给处理函数、回答带上 requestId；抛错回 browser_unknown_error', async () => {
    const host = new FakeHost();
    host.on('host.hello', () => ({ result: { ...HELLO, features: { browser_tools: true } } }));
    host.on('browser.register', () => ({ result: {} }));
    host.on('browser.unregister', () => ({ result: {} }));
    host.on('browser.respond', () => ({ result: { accepted: true } }));
    const { client, warnings } = await connect(host);
    let fail = false;
    const stop = client.provideBrowser(['reload'], async (incoming) => {
      if (fail) throw new Error('tab is gone');
      return {
        ok: true,
        result: {
          command: 'reload',
          browserId: (incoming.command.args as { browserId: string }).browserId,
        },
      };
    });
    await vi.waitFor(() =>
      expect(host.last.requests('browser.register').map((frame) => frame.params)).toEqual([
        { commands: ['reload'] },
      ]),
    );
    host.last.notify('browser.request', request);
    await vi.waitFor(() =>
      expect(host.last.requests('browser.respond').map((frame) => frame.params)).toEqual([
        {
          requestId: request.requestId,
          ok: true,
          result: { command: 'reload', browserId: 'tab_1' },
        },
      ]),
    );
    fail = true;
    host.last.notify('browser.request', request);
    await vi.waitFor(() =>
      expect(host.last.requests('browser.respond').at(-1)?.params).toEqual({
        requestId: request.requestId,
        ok: false,
        error: { code: 'browser_unknown_error', message: 'tab is gone' },
      }),
    );
    host.last.notify('browser.request', { ...request, command: { command: 'evaluate', args: {} } });
    expect(warnings).toContain('ignored a malformed browser.request notification');
    host.last.drop();
    await vi.waitFor(() => expect(host.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(host.last.requests('browser.register')).toHaveLength(1));
    stop();
    await vi.waitFor(() => expect(host.last.requests('browser.unregister')).toHaveLength(1));
  });

  it('Host 没有 browser_tools 时不登记', async () => {
    const host = new FakeHost();
    const { client } = await connect(host);
    client.provideBrowser(['reload'], async () => ({
      ok: false,
      error: { code: 'browser_denied', message: 'no' },
    }));
    await tick();
    expect(host.last.requests('browser.register')).toEqual([]);
  });
});
