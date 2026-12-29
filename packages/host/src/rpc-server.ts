import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
  STATUS_CODES,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  type AccountState,
  type ClientIdentity,
  COMPUTER_LIVE_PATH,
  CONNECTION_LEASE_MS,
  type EngineFeatures,
  HELLO_TIMEOUT_MS,
  type HostFeatures,
  type HostId,
  type HostSettings,
  SEND_BUFFER_LIMIT_BYTES,
  SIMULATOR_STREAM_PATH,
} from '@wevir/protocol';
import type { Storage } from '@wevir/storage';
import { WebSocketServer } from 'ws';
import type { BrowserBroker } from './browser-broker.js';
import type { ChannelService } from './channels/service.js';
import type { ComputerBroker } from './computer-broker.js';
import type { ComputerLive } from './computer-live/service.js';
import type { EpisodeChange } from './episodes/service.js';
import type { EventStore } from './event-store.js';
import type { HostMethods } from './host-methods.js';
import type { InboxService } from './inbox.js';
import type { MemoryChange } from './memory.js';
import type { NotificationService } from './notifications.js';
import type { TestConnectionGrant } from './permissions.js';
import type { Presence } from './presence.js';
import {
  type ConnectionHost,
  type ConnectionLimits,
  type RemoteOrigin,
  RpcConnection,
  type RpcSocket,
  tokenDigest,
} from './rpc-connection.js';
import type { SessionListFeed } from './session-list.js';
import type { SimulatorService } from './simulator/service.js';

/** Host 只监听 loopback（ADR-0002 §1）。 */
export const RPC_LISTEN_HOST = '127.0.0.1';

/** `close()` 等在途请求结束的默认上限。 */
export const SHUTDOWN_DRAIN_TIMEOUT_MS = 5000;

/** 主动关闭连接后等对方回关闭帧的时限。 */
export const CLOSE_HANDSHAKE_TIMEOUT_MS = 2000;

/** 补发时每批读取的事件数。 */
export const REPLAY_BATCH_SIZE = 256;

export interface HostRpcServerOptions {
  /** 本次启动的令牌（ADR-0002 §2）。只在内存里比较摘要，不写日志。 */
  token: string;
  hostId: HostId;
  /** Host 软件版本，写进 hello 结果与 `METHOD_NOT_FOUND` / `INCOMPATIBLE_PROTOCOL` 的 `data`。 */
  hostVersion: string;
  storage: Storage;
  events: EventStore;
  /** 业务方法的实现，通常由 `createHostMethods` 构造。 */
  methods: HostMethods;
  /** `host.hello` 结果里的功能（host-api.md §10），默认没有。 */
  features?: HostFeatures;
  /** `host.hello` 结果里每种 Provider 的引擎能做什么（0.25.0），默认没有。 */
  engineFeatures?: Readonly<Record<string, EngineFeatures>>;
  /** 引擎的账号（R6）：调过 `account.*` 的连接经它收 `account.updated`。 */
  accounts?: { watch(listener: (state: AccountState) => void): () => void };
  /** Host 设置（R11）：调过 `settings.*` 的连接经它收 `settings.updated`。 */
  settings?: { watch(listener: (settings: HostSettings) => void): () => void };
  themes?: ConnectionHost['themes'];
  plugins?: { watch(listener: () => void): () => void };
  /** 跨会话记忆（0.57.0）：调过 `memory.*` 的连接经它收 `memory.changed`。 */
  memory?: { watch(listener: (change: MemoryChange) => void): () => void };
  episodes?: { watch(listener: (change: EpisodeChange) => void): () => void };
  /** 会话列表推送（0.101.0）：调过 `session.list` 的连接经它收 `sessions.changed`。 */
  sessionList?: Pick<SessionListFeed, 'version' | 'watch'>;
  workGroupSummaries?: ConnectionHost['workGroupSummaries'];
  /** 收件箱（0.105.0）：调过 `inbox.*` 的连接收 `inbox.changed`。 */
  inbox?: Pick<InboxService, 'watch'>;
  /** 频道（0.120.0）：`channels.changed`、`channel.subscribe`。 */
  channels?: Pick<ChannelService, 'watch' | 'subscribe' | 'posts'>;
  /** 远程设备与配对（0.107.0）：调过 `device.*` 或 `pairing.*` 的连接收设备与配对的通知。 */
  remote?: ConnectionHost['remote'];
  /** 通知意图（0.106.0）：调过 `notification.subscribe` 的连接收 `notification.intent`。 */
  notifications?: Pick<NotificationService, 'watch'>;
  /** 在场（0.106.0）：各连接的 `presence.update`。 */
  presence?: Pick<Presence, 'update' | 'remove'>;
  /** 用量统计（0.62.0）：调过 `usage.*` 的连接经它收 `usage.changed`。 */
  usage?: { watch(listener: () => void): () => void };
  /** 自动化（0.66.0）：调过 `automation.*` 的连接经它收 `automation.changed`。 */
  automations?: ConnectionHost['automations'];
  /** 进程输出（0.69.0）：调过 `process.*` 的连接经它收 `process.changed`。 */
  processes?: ConnectionHost['processes'];
  /** 项目环境就绪（0.70.0）：调过 `readiness.*` 的连接经它收 `readiness.changed`。 */
  readiness?: ConnectionHost['readiness'];
  /** 开发服务器预览（0.84.0）：调过 `preview.*` 的连接经它收 `preview.changed`。 */
  previews?: ConnectionHost['previews'];
  /** 听写（0.92.0）：调过 `speech.*` 的连接经它收 `speech.changed`。 */
  speech?: ConnectionHost['speech'];
  /** 办公文档预览引擎（0.138.0）：调过 `office.*` 的连接经它收 `office.changed`。 */
  office?: ConnectionHost['office'];
  /** 插件市场（0.99.0）：调过 `market.*` 的连接经它收 `market.installProgress`。 */
  market?: ConnectionHost['market'];
  /** 防休眠（0.102.0）：调过 `power.*` 的连接经它收 `power.changed`。 */
  power?: ConnectionHost['power'];
  /** 语言服务器（0.71.0）：调过 `lsp.*` 的连接经它收 `lsp.changed`。 */
  lsp?: ConnectionHost['lsp'];
  /** 调优的档案（0.85.0）：调过 `tuning.*` 的连接经它收 `tuning.changed`。 */
  tuning?: ConnectionHost['tuning'];
  /** 护栏（0.86.0）：调过 `guardrail.*` 或 `repoHook.*` 的连接经它收 `guardrail.changed`。 */
  guardrails?: ConnectionHost['guardrails'];
  /** 调优的建议（0.87.0）：调过 `tuning.*` 的连接经它收 `tuning.proposal.changed`。 */
  proposals?: ConnectionHost['proposals'];
  /** 用户的交互终端（0.69.0）：`terminal.attach` 登记连接，调过 `terminal.*` 的连接收 `terminal.changed`。 */
  terminals?: ConnectionHost['terminals'];
  /** 内置浏览器（0.33.0）：连接用 `browser.register` 登记为浏览器提供方。 */
  browsers?: BrowserBroker;
  /** 电脑操作（0.114.0）：连接用 `computer.register` 登记为电脑操作的提供方。 */
  computerLive?: ComputerLive;
  computers?: ComputerBroker;
  /** iOS 模拟器（0.122.0）：`simulator.attach` / `detach` 与通知，`GET /simulator/stream?token=…` 的画面。 */
  simulators?: Pick<
    SimulatorService,
    'attach' | 'detach' | 'detachOwner' | 'watch' | 'watchShow' | 'acceptStream'
  >;
  /** 只给测试（0.98.0，permissions.ts）：hello 后让某条连接以受限的身份与权限工作；不给时连接都是本机身份、全部权限。 */
  testConnectionGrant?: TestConnectionGrant;
  /** 默认 0：由系统分配，`listen()` 之后从 `url` / `port` 读取。 */
  port?: number;
  /**
   * 普通 HTTP 请求（不是 WebSocket 升级）先交给它（0.30.0，应用级工具的 `/mcp`，app-mcp.ts）；返回 `false` 的照旧回 426。
   */
  httpHandler?: (req: IncomingMessage, res: ServerResponse) => boolean;
  /**
   * 带 `Origin` 头的升级请求只放行这些 origin（精确匹配）；不带 `Origin` 的（CLI、测试）一律放行。
   * 默认为空；`startHost` 传入桌面渲染进程的 `DESKTOP_RENDERER_ORIGINS`（host-api.md §1）。
   */
  allowedOrigins?: readonly string[];
  /**
   * 方法返回值不合注册表时：`strict` 改回 `INTERNAL_ERROR`，`warn` 照发原值；两者都交给 `onError`。
   * 默认 `NODE_ENV === 'production'` 时 `warn`，否则 `strict`。
   */
  resultValidation?: 'strict' | 'warn';
  /** 默认 `HELLO_TIMEOUT_MS`。 */
  helloTimeoutMs?: number;
  /** 默认 `CONNECTION_LEASE_MS`。 */
  leaseMs?: number;
  /** 默认 `SEND_BUFFER_LIMIT_BYTES`。 */
  sendBufferLimitBytes?: number;
  /** 默认 `CLOSE_HANDSHAKE_TIMEOUT_MS`。 */
  closeTimeoutMs?: number;
  /** 默认 `REPLAY_BATCH_SIZE`。 */
  replayBatchSize?: number;
  /**
   * 收到 `host.shutdown` 并已回 `{}` 之后调用，由进程入口按 ADR-0002 §6 的顺序优雅退出（T2.5）。
   * 不给时只关闭本服务（`close()`）。
   */
  onShutdownRequest?: (client: ClientIdentity, resumeActiveTurns?: boolean) => void;
  /** Host 自己的错误：方法抛出的非 `HostError`、返回值不合 schema 等。默认打到 stderr。 */
  onError?: (error: unknown) => void;
}

/**
 * Host 的 WebSocket JSON-RPC 服务（ADR-0002 §1–§5，host-api.md）。
 *
 * - 只监听 `127.0.0.1`，端口默认由系统分配。
 * - WebSocket 升级前校验 `Host` 头（只允许 `127.0.0.1:<port>` 与 `localhost:<port>`，缺失也拒绝）与
 *   `Origin` 白名单，不通过一律 403，不会走到 JSON-RPC 层。非升级的 HTTP 请求回 426。
 * - 每条连接的协议细节见 `RpcConnection`。
 * - `stopAccepting()`：停止接受新连接，新请求回 `HOST_SHUTTING_DOWN`，等在途请求结束（有上限）；
 *   `close()` 在此之后以 `GOING_AWAY` 关闭所有连接。进程入口在两者之间按 ADR-0002 §6 取消回合、
 *   回收引擎、刷写 SQLite。
 */
export class HostRpcServer {
  readonly #options: HostRpcServerOptions;
  readonly #allowedOrigins: ReadonlySet<string>;
  readonly #connectionHost: ConnectionHost;
  readonly #wss: WebSocketServer;
  readonly #connections = new Set<RpcConnection>();
  #http: Server | undefined;
  #port: number | undefined;
  #shuttingDown = false;
  /** HTTP 服务停止监听、现有 TCP 连接都结束时完成。 */
  #stopped: Promise<void> | undefined;
  #stopping: Promise<void> | undefined;
  #closing: Promise<void> | undefined;

  constructor(options: HostRpcServerOptions) {
    if (options.token === '') throw new Error('token 不能为空');
    this.#options = options;
    this.#allowedOrigins = new Set(options.allowedOrigins ?? []);
    const onError =
      options.onError ?? ((error: unknown) => console.error('[wevir-host] rpc:', error));
    const limits: ConnectionLimits = {
      helloTimeoutMs: options.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
      leaseMs: options.leaseMs ?? CONNECTION_LEASE_MS,
      sendBufferLimitBytes: options.sendBufferLimitBytes ?? SEND_BUFFER_LIMIT_BYTES,
      closeTimeoutMs: options.closeTimeoutMs ?? CLOSE_HANDSHAKE_TIMEOUT_MS,
      replayBatchSize: options.replayBatchSize ?? REPLAY_BATCH_SIZE,
    };
    const server = this;
    this.#connectionHost = {
      hostId: options.hostId,
      hostVersion: options.hostVersion,
      tokenDigest: tokenDigest(options.token),
      storage: options.storage,
      events: options.events,
      methods: options.methods,
      features: options.features ?? {},
      ...(options.engineFeatures !== undefined && { engineFeatures: options.engineFeatures }),
      ...(options.accounts !== undefined && { accounts: options.accounts }),
      ...(options.settings !== undefined && { settings: options.settings }),
      ...(options.themes !== undefined && { themes: options.themes }),
      ...(options.plugins !== undefined && { plugins: options.plugins }),
      ...(options.memory !== undefined && { memory: options.memory }),
      ...(options.episodes !== undefined && { episodes: options.episodes }),
      ...(options.sessionList !== undefined && { sessionList: options.sessionList }),
      workGroupSummaries: options.workGroupSummaries,
      ...(options.inbox !== undefined && { inbox: options.inbox }),
      ...(options.channels !== undefined && { channels: options.channels }),
      ...(options.remote !== undefined && { remote: options.remote }),
      ...(options.notifications !== undefined && { notifications: options.notifications }),
      ...(options.presence !== undefined && { presence: options.presence }),
      ...(options.usage !== undefined && { usage: options.usage }),
      ...(options.automations !== undefined && { automations: options.automations }),
      ...(options.processes !== undefined && { processes: options.processes }),
      ...(options.readiness !== undefined && { readiness: options.readiness }),
      ...(options.previews !== undefined && { previews: options.previews }),
      ...(options.speech !== undefined && { speech: options.speech }),
      ...(options.office !== undefined && { office: options.office }),
      ...(options.market !== undefined && { market: options.market }),
      ...(options.power !== undefined && { power: options.power }),
      ...(options.lsp !== undefined && { lsp: options.lsp }),
      ...(options.tuning !== undefined && { tuning: options.tuning }),
      ...(options.guardrails !== undefined && { guardrails: options.guardrails }),
      ...(options.proposals !== undefined && { proposals: options.proposals }),
      ...(options.terminals !== undefined && { terminals: options.terminals }),
      ...(options.browsers !== undefined && { browsers: options.browsers }),
      ...(options.computerLive && { computerLive: options.computerLive }),
      ...(options.computers !== undefined && { computers: options.computers }),
      ...(options.simulators !== undefined && { simulators: options.simulators }),
      ...(options.testConnectionGrant !== undefined && {
        testConnectionGrant: options.testConnectionGrant,
      }),
      limits,
      resultValidation:
        options.resultValidation ?? (process.env.NODE_ENV === 'production' ? 'warn' : 'strict'),
      get shuttingDown() {
        return server.#shuttingDown;
      },
      requestShutdown: (client, resumeActiveTurns) => {
        if (options.onShutdownRequest) options.onShutdownRequest(client, resumeActiveTurns);
        else void this.close();
      },
      onError,
    };
    this.#wss = new WebSocketServer({
      noServer: true,
      clientTracking: false,
      // 保持 ws 既有上限：文本请求没有协议长度上限，图片最多约 13.34 MiB base64。
      maxPayload: 100 * 1024 * 1024,
    });
  }

  /** 开始监听，返回端点 URL。 */
  async listen(): Promise<string> {
    if (this.#http) throw new Error('已经在监听');
    const http = createServer();
    http.on('request', (req, res) => {
      if (this.#options.httpHandler?.(req, res) === true) return;
      res.writeHead(426, { Connection: 'close', 'Content-Type': 'text/plain' });
      res.end(STATUS_CODES[426]);
    });
    http.on('upgrade', (req, socket, head) => this.#upgrade(req, socket, head));
    http.on('clientError', (_error, socket) => socket.destroy());
    this.#http = http;
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen({ host: RPC_LISTEN_HOST, port: this.#options.port ?? 0 }, () => {
        http.off('error', reject);
        resolve();
      });
    });
    this.#port = (http.address() as AddressInfo).port;
    return this.url;
  }

  /** 完整端点 URL，写进 `run/host.json`（T2.5），客户端照用。 */
  get url(): string {
    return `ws://${RPC_LISTEN_HOST}:${this.port}/`;
  }

  get port(): number {
    if (this.#port === undefined) throw new Error('尚未监听');
    return this.#port;
  }

  /**
   * 接进一条握手完成的远程连接（0.109.0，remote/listener.ts）：解密后的帧交给与本机连接相同的 `RpcConnection`，身份是那台设备。
   * 退出时与本机连接一起关闭。正在退出时直接断开，返回 undefined。
   */
  attach(socket: RpcSocket, remote: RemoteOrigin): RpcConnection | undefined {
    if (this.#shuttingDown) {
      socket.terminate();
      return undefined;
    }
    const connection = new RpcConnection(socket, this.#connectionHost, remote);
    this.#connections.add(connection);
    void connection.closed.then(() => this.#connections.delete(connection));
    return connection;
  }

  /** 当前打开的连接数（含尚未 hello 的）。 */
  get connectionCount(): number {
    return this.#connections.size;
  }

  get hasUiClients(): boolean {
    return [...this.#connections].some((connection) => connection.client?.clientKind === 'desktop');
  }

  /** 所有连接上的订阅数之和。 */
  get subscriptionCount(): number {
    let count = 0;
    for (const connection of this.#connections) count += connection.subscriptionCount;
    return count;
  }

  /**
   * 优雅退出的第一步（ADR-0002 §6）：停止接受新连接（升级回 503），之后到达的请求回
   * `HOST_SHUTTING_DOWN`，尚未 hello 的连接立即关闭，再等在途请求结束（最多 `drainTimeoutMs`）。
   * 已完成 hello 的连接保持打开，退出期间写入的事件（取消回合、审批结为 `cancelled`）照常推送给
   * 订阅者，最后由 `close()` 关闭。可重复调用，返回同一个 Promise。
   */
  stopAccepting(options: { drainTimeoutMs?: number } = {}): Promise<void> {
    this.#stopping ??= this.#stopAccepting(options.drainTimeoutMs ?? SHUTDOWN_DRAIN_TIMEOUT_MS);
    return this.#stopping;
  }

  /**
   * 优雅关闭：先 `stopAccepting()`，再以 `GOING_AWAY` 关闭所有连接，对方迟迟不回关闭帧的直接断开。
   * 可重复调用，返回同一个 Promise。
   */
  close(options: { drainTimeoutMs?: number } = {}): Promise<void> {
    this.#closing ??= this.#close(options.drainTimeoutMs);
    return this.#closing;
  }

  async #stopAccepting(drainTimeoutMs: number): Promise<void> {
    this.#shuttingDown = true;
    const http = this.#http;
    this.#stopped = new Promise<void>((resolve) => {
      if (!http?.listening) resolve();
      else http.close(() => resolve());
    });
    for (const connection of this.#connections) if (!connection.client) connection.goAway();
    await withTimeout(
      Promise.all([...this.#connections].map((connection) => connection.settle())),
      drainTimeoutMs,
    );
  }

  async #close(drainTimeoutMs: number | undefined): Promise<void> {
    await this.stopAccepting(drainTimeoutMs === undefined ? {} : { drainTimeoutMs });
    for (const connection of this.#connections) connection.goAway();
    const closeTimeout = this.#connectionHost.limits.closeTimeoutMs;
    await withTimeout(
      Promise.all([...this.#connections].map((connection) => connection.closed)),
      closeTimeout,
    );
    for (const connection of this.#connections) connection.terminate();
    await Promise.all([...this.#connections].map((connection) => connection.closed));
    // 还没发出升级请求的 TCP 连接也不等它超时。
    this.#http?.closeAllConnections();
    await this.#stopped;
  }

  #upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => {});
    if (this.#shuttingDown) {
      rejectUpgrade(socket, 503);
      return;
    }
    if (!this.#isAllowedHost(req.headers.host)) {
      rejectUpgrade(socket, 403);
      return;
    }
    const origin = req.headers.origin ?? req.headers['sec-websocket-origin'];
    if (origin !== undefined && !this.#allowedOrigins.has(String(origin))) {
      rejectUpgrade(socket, 403);
      return;
    }
    if (requestPath(req.url) === COMPUTER_LIVE_PATH) {
      const service = this.#options.computerLive;
      if (!service || req.url !== COMPUTER_LIVE_PATH || origin !== undefined) {
        rejectUpgrade(socket, 403);
        return;
      }
      service.upgrade(req, socket, head);
      return;
    }
    if (requestPath(req.url) === SIMULATOR_STREAM_PATH) {
      this.#upgradeSimulatorStream(req, socket, head);
      return;
    }
    this.#wss.handleUpgrade(req, socket, head, (ws) => {
      if (this.#shuttingDown) {
        ws.terminate();
        return;
      }
      const connection = new RpcConnection(ws, this.#connectionHost);
      this.#connections.add(connection);
      void connection.closed.then(() => this.#connections.delete(connection));
    });
  }

  /**
   * iOS 模拟器的画面（0.122.0）：令牌来自 `simulator.attach`，只连一次、只对那台设备；没有或无效时 403。连上之后只发二进制帧，
   * 不收任何消息（收到的忽略）。
   */
  #upgradeSimulatorStream(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const token = new URL(req.url ?? '/', 'http://localhost').searchParams.get('token') ?? '';
    const accept = token === '' ? undefined : this.#options.simulators?.acceptStream(token);
    if (accept === undefined) {
      rejectUpgrade(socket, 403);
      return;
    }
    this.#wss.handleUpgrade(req, socket, head, (ws) => {
      if (this.#shuttingDown) {
        ws.terminate();
        return;
      }
      ws.on('error', () => {});
      accept(ws);
    });
  }

  /** 只允许 `127.0.0.1:<port>` 与 `localhost:<port>`（主机名不分大小写）；缺失也拒绝。 */
  #isAllowedHost(host: string | undefined): boolean {
    if (host === undefined) return false;
    const value = host.toLowerCase();
    return value === `${RPC_LISTEN_HOST}:${this.#port}` || value === `localhost:${this.#port}`;
  }
}

/** 请求行里的路径（去掉查询串）。 */
function requestPath(url: string | undefined): string {
  const path = url ?? '/';
  const query = path.indexOf('?');
  return query < 0 ? path : path.slice(0, query);
}

/** 在升级前拒绝：写一个最小的 HTTP 响应并关闭套接字。 */
function rejectUpgrade(socket: Duplex, status: 403 | 503): void {
  const body = STATUS_CODES[status] ?? '';
  socket.once('finish', () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${status} ${body}\r\nConnection: close\r\nContent-Type: text/plain\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

async function withTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
