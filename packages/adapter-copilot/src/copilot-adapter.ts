// SPDX-License-Identifier: MIT
// 复用 Wevir adapter-grok 的 ACP 构造与历史 MCP 接法。其来源：pingdotgg/t3code
// packages/provider-grok/src/server/adapter.ts，提交 ec1313c8f8333292506f05a355bb72d308a455d8。
// 回合以 `assistant.idle` 结束参考 pingdotgg/t3code packages/provider-acp-registry/src/server/copilotAcp.ts 与
// packages/provider-acp/src/server/adapter.ts（`reportForegroundWork`），提交 7903b487badeba1e53ba0cc5dc8be76a6c3ae0f4。
// MCP 调用与 glob/grep 的身份照 73e62fcecc5e07de840e2b03a8efd9c45cbe52cf（copilotAcp.ts）。
// Copyright (c) 2026 T3 Tools Inc.
// 修改：经 Wevir 的 Devin 适配器改写；Copilot 的完全访问由 Wevir 自动批准它的权限请求，恢复用 session/load 并丢掉它回放的
// 历史，额度来自它的原始会话事件。

import {
  AcpAdapter,
  AcpProcess,
  type AcpProcessOptions,
  type AcpSessionSetup,
  type AdapterLogger,
} from '@wevir/adapter-acp';
import type {
  McpServer,
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@wevir/adapter-acp/sdk';
import {
  AdapterError,
  type AgentInput,
  type EngineRuleFiles,
  type EngineSession,
  type PermissionMode,
  type SessionConfig,
} from '@wevir/runtime-adapter';
import type { AppToolsBridge } from '@wevir/runtime-adapter/app-tools-bridge';
import {
  HISTORY_TOOL_SERVER,
  type HistoryToolServer,
  historyToolCommand,
  writeHistoryToolScript,
} from '@wevir/runtime-adapter/history-tool';
import { COPILOT_SIGN_IN_HINT, CopilotAccounts, type CopilotAccountsOptions } from './accounts.js';
import { COPILOT_ENGINE, COPILOT_SESSION_EVENT, isCopilotAuthRequired } from './engine.js';
import { type CopilotAccountDirs, CopilotLauncher } from './launch.js';
import { record } from './models.js';
import { rateLimitsOfEvent } from './usage.js';

/** 恢复期间仍要看的更新（模型与模式），其余是 `session/load` 回放的历史。 */
const LIVE_DURING_LOAD = new Set(['config_option_update', 'current_mode_update']);

/** 完全访问时替用户选的批准项：先选只批这一次的（Copilot 不接受工作流权限的“总是允许”）。 */
const AUTO_APPROVE_KINDS = ['allow_once', 'allow_always'];

/** Copilot 的 `tool_call` 把 MCP 调用与 glob/grep 都报成 `read`，真正的身份在 `tool.execution_start` 里。 */
type CopilotToolIdentity = { kind: 'mcp'; server: string; tool: string } | { kind: 'search' };

const COPILOT_SEARCH_TOOLS = new Set(['glob', 'grep']);

function copilotToolIdentity(data: Record<string, unknown>): CopilotToolIdentity | undefined {
  const server = typeof data.mcpServerName === 'string' ? data.mcpServerName.trim() : '';
  const tool = typeof data.mcpToolName === 'string' ? data.mcpToolName.trim() : '';
  if (server.length > 0 && tool.length > 0) return { kind: 'mcp', server, tool };
  return typeof data.toolName === 'string' && COPILOT_SEARCH_TOOLS.has(data.toolName)
    ? { kind: 'search' }
    : undefined;
}

function toolIdentityKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}\u0000${toolCallId}`;
}

/** 按 `tool.execution_start` 记下的身份改写 `tool_call` / `tool_call_update`；没有身份时返回 undefined。 */
function withCopilotToolIdentity(
  sessionId: string,
  update: Record<string, unknown>,
  identities: Map<string, CopilotToolIdentity>,
): Record<string, unknown> | undefined {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
    return undefined;
  }
  if (typeof update.toolCallId !== 'string') return undefined;
  const key = toolIdentityKey(sessionId, update.toolCallId);
  const identity = identities.get(key);
  if (identity === undefined) return undefined;
  if (update.status === 'completed' || update.status === 'failed') identities.delete(key);
  return identity.kind === 'search'
    ? { ...update, kind: 'search' }
    : {
        ...update,
        _meta: {
          ...(record(update._meta) ?? {}),
          serverId: identity.server,
          toolName: identity.tool,
        },
      };
}

export interface CopilotAdapterOptions {
  home: string;
  env?: NodeJS.ProcessEnv;
  logger?: AdapterLogger;
  cancelTimeoutMs?: number;
  /**
   * 添加的账号（0.63.0）：Copilot 的配置目录、空的 GitHub CLI 配置目录与引擎工作目录都在账号自己的目录里；首个账号省略，用
   * `<数据目录>/engines/copilot` 与用户本机的登录。
   */
  account?: CopilotAccountDirs & { workDir: string };
  accounts?: Pick<
    CopilotAccountsOptions,
    'findExecutable' | 'probeSession' | 'installer' | 'startLogin' | 'home' | 'now'
  >;
  process?: Partial<Pick<AcpProcessOptions, 'initializeTimeoutMs' | 'restart' | 'disposeTimeouts'>>;
  historyTool?: HistoryToolServer;
  appToolsBridge?: AppToolsBridge;
}

interface Settings {
  config: SessionConfig;
  pending?: { modelId: string; reasoningEffort?: string; permissionMode?: PermissionMode };
  sending?: boolean;
}

export class CopilotAdapter extends AcpAdapter {
  /** 报了开始、还没结束的压缩，按引擎会话（`session.compaction_complete` 没带 `compactionAttemptId` 时用）。 */
  readonly #compacting = new Map<string, string>();
  #compactions = 0;
  /** 本回合报过 `assistant.turn_start` 的会话：只有它们的 `assistant.idle` 结束回合（上一个回合迟到的 idle 不算）。 */
  readonly #foreground = new Set<string>();
  readonly #toolIdentities: Map<string, CopilotToolIdentity>;
  readonly accounts: CopilotAccounts;
  readonly historyTool: boolean;
  /** 请求批准：Copilot 问的每一项都交给用户；完全访问：Wevir 替用户批准（同 CLI 的 `--allow-all`）。 */
  readonly permissionModes: readonly PermissionMode[] = ['on_request', 'full_access'];
  readonly #settings: Map<string, Settings>;
  readonly #loading: Set<string>;
  readonly #processVersion: () => string | undefined;

  /**
   * 0.68.0：Copilot CLI 自己读 AGENTS.md、.github/copilot-instructions.md、CLAUDE.md 与 `~/.copilot` 下的说明（`copilot instruction`
   * 能列出来），具体读哪些随版本和用户配置变，没有逐项核对，当作都不读（宁可多补一份，不让规则丢掉）。ACP 没有放说明的地方，
   * 随下一条消息交。
   */
  ruleFiles(): EngineRuleFiles {
    return { user: [], project: [], imports: false, instructions: false };
  }

  constructor(options: CopilotAdapterOptions) {
    const workDir = options.account?.workDir ?? `${options.home}/engines/copilot`;
    const accounts = new CopilotAccounts({
      workDir,
      ...(options.env !== undefined && { env: options.env }),
      ...(options.account !== undefined && {
        runtimeDir: `${options.home}/engines/copilot/runtime`,
        account: {
          copilotHome: options.account.copilotHome,
          ghConfigDir: options.account.ghConfigDir,
        },
      }),
      ...options.accounts,
    });
    const settings = new Map<string, Settings>();
    const loading = new Set<string>();
    const toolIdentities = new Map<string, CopilotToolIdentity>();
    let processVersion: string | undefined;
    const engine = {
      ...COPILOT_ENGINE,
      classifyTurnError: (error: unknown) => {
        const classified = COPILOT_ENGINE.classifyTurnError(error);
        if (classified.category === 'missing_credentials') accounts.markSignedOut();
        return classified;
      },
    };
    super({
      engine,
      ...(options.logger !== undefined && { logger: options.logger }),
      ...(options.cancelTimeoutMs !== undefined && { cancelTimeoutMs: options.cancelTimeoutMs }),
      ...(options.historyTool !== undefined && {
        mcpServers: [historyServer(options.historyTool)],
      }),
      ...(options.appToolsBridge !== undefined && { appToolsBridge: options.appToolsBridge }),
      createProcess: (hooks) => {
        const process = new AcpProcess({
          ...options.process,
          engine,
          launcher: new CopilotLauncher(workDir, () => {
            if (options.historyTool !== undefined) writeHistoryToolScript(options.historyTool);
            return accounts.executable();
          }),
          onSessionUpdate: (params) => {
            const fields = record(params);
            const update = record(fields?.update);
            const sessionId = typeof fields?.sessionId === 'string' ? fields.sessionId : undefined;
            if (update?.sessionUpdate === 'config_option_update') {
              accounts.noteSessionModels(update.configOptions);
            }
            // session/load 回放的历史已经在 Wevir 的事件里了，不再交给会话。
            if (
              sessionId !== undefined &&
              loading.has(sessionId) &&
              !LIVE_DURING_LOAD.has(String(update?.sessionUpdate))
            ) {
              return;
            }
            const normalized =
              sessionId !== undefined && update !== undefined
                ? withCopilotToolIdentity(sessionId, update, toolIdentities)
                : undefined;
            hooks.onSessionUpdate(
              normalized === undefined || fields === undefined
                ? params
                : { ...fields, update: normalized },
            );
          },
          onRequestPermission: hooks.onRequestPermission,
          onElicitation: hooks.onElicitation,
          onExtRequest: hooks.onExtRequest,
          onExtNotification: hooks.onExtNotification,
        });
        process.on('ready', ({ initialize }) => {
          processVersion = initialize.agentInfo?.version ?? accounts.version;
        });
        return process;
      },
    });
    this.accounts = accounts;
    this.#toolIdentities = toolIdentities;
    this.watchRuntime(accounts);
    this.#settings = settings;
    this.#loading = loading;
    this.#processVersion = () => processVersion;
    this.historyTool = options.historyTool !== undefined;
  }

  override async createSession(config: SessionConfig): Promise<EngineSession> {
    return this.#versioned(await super.createSession(withoutEffort(config)));
  }

  override async resumeSession(id: string, config: SessionConfig): Promise<EngineSession> {
    this.#loading.add(id);
    try {
      return this.#versioned(await super.resumeSession(id, withoutEffort(config)));
    } finally {
      this.#loading.delete(id);
    }
  }

  async configureSession(id: string, config: NonNullable<Settings['pending']>): Promise<void> {
    this.assertUsable();
    this.assertOpenSession(id);
    const settings = this.#settings.get(id);
    if (settings !== undefined) settings.pending = { ...config };
  }

  /** MCP 服务的表单（ACP `elicitation/create`）换成的提问由用户回答（adapter-acp 的 `#onElicitation`）。 */
  async respondToQuestion(
    id: string,
    requestId: string,
    answers: Record<string, string[]>,
  ): Promise<void> {
    this.assertUsable();
    this.answerQuestion(id, requestId, answers);
  }

  override async send(id: string, input: AgentInput): Promise<void> {
    this.assertUsable();
    this.assertOpenSession(id);
    const settings = this.#settings.get(id);
    if (this.inTurn(id) || settings?.sending)
      throw new AdapterError('session_busy', 'Session is busy');
    this.#foreground.delete(id);
    if (settings === undefined) return super.send(id, input);
    settings.sending = true;
    try {
      const pending = settings.pending;
      if (pending !== undefined) {
        const config = withoutEffort({ ...settings.config, ...pending });
        await this.applyRoute(id, config);
        settings.config = config;
        if (settings.pending === pending) settings.pending = undefined;
      }
      await super.send(id, input);
    } finally {
      settings.sending = false;
    }
  }

  override async dispose(): Promise<void> {
    await this.accounts.dispose();
    await super.dispose();
    this.#settings.clear();
  }

  /** 进程已在运行时（启动器不再检查）先看账号，没登录不建会话。 */
  protected override async beforeActivation(): Promise<void> {
    const state = await this.accounts.read('copilot');
    if (state.status !== 'signed_in') {
      throw new AdapterError('missing_credentials', state.lastError ?? COPILOT_SIGN_IN_HINT);
    }
  }

  protected override refreshUsage(): Promise<void> {
    return this.accounts.refreshQuota();
  }

  protected override async authenticateAfter(error: unknown): Promise<boolean> {
    if (!isCopilotAuthRequired(error)) return false;
    this.accounts.markSignedOut();
    // Copilot 的 ACP 只给终端登录；设置里的“登录”起设备码登录，这里给指引。
    throw new AdapterError('missing_credentials', COPILOT_SIGN_IN_HINT);
  }

  protected override async afterActivation(
    id: string,
    config: SessionConfig,
    setup: AcpSessionSetup,
  ): Promise<unknown> {
    this.#settings.set(id, { config });
    this.accounts.noteSessionModels(setup.configOptions);
    return setup.configOptions;
  }

  /** 完全访问的会话：Copilot 的权限请求由 Wevir 直接批准，不打扰用户。 */
  protected override interceptPermission(
    params: RequestPermissionRequest,
    _signal: AbortSignal,
  ): Promise<RequestPermissionResponse> | undefined {
    const settings = this.#settings.get(params.sessionId);
    if (settings?.config.permissionMode !== 'full_access') return undefined;
    for (const kind of AUTO_APPROVE_KINDS) {
      const option = params.options.find((candidate) => candidate.kind === kind);
      if (option !== undefined) {
        return Promise.resolve({ outcome: { outcome: 'selected', optionId: option.optionId } });
      }
    }
    return undefined;
  }

  /**
   * 原始会话事件：`assistant.usage` 里的额度；压缩上下文（`session.compaction_start` → `context.compacting`，成功的
   * `session.compaction_complete` → `context.compacted`）与截掉旧消息的 `session.truncation`（截掉了消息时当作一次完成的压缩：
   * 截掉的可能正是带规则的第一条）。Host 据 `context.compacted` 在下一回合重新补随消息交的规则。没有真实账号核对过。
   *
   * 前台工作：本回合 `assistant.turn_start` 之后的 `assistant.idle` 结束回合（`end_turn`）。Copilot 在后台 shell 退出前不回
   * `session/prompt`（github/copilot-cli#5293），迟到的结果（成功或失败）不再上报，也不碰下一个回合。子 agent 的（带 `agentId`）与
   * 取消时的（`aborted`）不算，取消照常由 `session/prompt` 的结果结算。
   */
  protected override extNotification(method: string, params: unknown): void {
    if (method !== COPILOT_SESSION_EVENT && method !== `_${COPILOT_SESSION_EVENT}`) return;
    const rateLimits = rateLimitsOfEvent(params);
    if (rateLimits !== undefined) this.accounts.setRateLimits(rateLimits);
    const event = record(params);
    const sessionId = event?.sessionId;
    if (event === undefined || typeof sessionId !== 'string') return;
    const data = record(event.data) ?? {};
    const attempt =
      typeof data.compactionAttemptId === 'string' && data.compactionAttemptId !== ''
        ? data.compactionAttemptId
        : undefined;
    switch (event.type) {
      case 'session.compaction_start': {
        const id = attempt ?? `copilot-compaction-${++this.#compactions}`;
        if (this.reportCompaction(sessionId, id, 'compacting')) this.#compacting.set(sessionId, id);
        return;
      }
      case 'session.compaction_complete': {
        const id =
          attempt ?? this.#compacting.get(sessionId) ?? `copilot-compaction-${++this.#compactions}`;
        this.#compacting.delete(sessionId);
        if (data.success === true) this.reportCompaction(sessionId, id, 'compacted');
        return;
      }
      case 'assistant.turn_start':
      case 'assistant.idle': {
        if (event.agentId !== undefined || data.aborted === true || !this.inTurn(sessionId)) return;
        if (event.type === 'assistant.turn_start') this.#foreground.add(sessionId);
        else if (this.#foreground.delete(sessionId)) {
          this.completeTurn(sessionId, { stopReason: 'end_turn' });
        }
        return;
      }
      case 'session.truncation': {
        const removed = data.messagesRemovedDuringTruncation;
        if (typeof removed === 'number' && removed > 0) {
          this.reportCompaction(
            sessionId,
            `copilot-truncation-${++this.#compactions}`,
            'compacted',
          );
        }
        return;
      }
      case 'tool.execution_start': {
        const identity = copilotToolIdentity(data);
        if (identity !== undefined && typeof data.toolCallId === 'string') {
          this.#toolIdentities.set(toolIdentityKey(sessionId, data.toolCallId), identity);
        }
        return;
      }
    }
  }

  #versioned(session: EngineSession): EngineSession {
    return { ...session, engineVersion: this.#processVersion() ?? session.engineVersion };
  }
}

/** 推理档位要按模型选 Copilot 的 `thought_level`，各模型的档位没有核对过：不交给 ACP，用 Copilot 的默认档位。 */
function withoutEffort(config: SessionConfig): SessionConfig {
  const { reasoningEffort: _effort, ...rest } = config;
  return rest;
}

function historyServer(server: HistoryToolServer): McpServer {
  const { command, args, env } = historyToolCommand(server);
  return {
    name: HISTORY_TOOL_SERVER,
    command,
    args,
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  };
}
