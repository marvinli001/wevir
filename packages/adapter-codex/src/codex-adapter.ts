import { realpath } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import {
  type ModelGateway,
  type ModelGatewayOptions,
  type RequestObservation,
  testProvider,
  toolSearchMode,
  VertexTokenCache,
  validateProvider,
} from '@wevir/model-gateway';
import {
  type AccountKind,
  AdapterError,
  type AgentEvent,
  type AgentInput,
  type AgentRuntimeAdapter,
  APP_TOOLS_MORE_SERVER,
  APP_TOOLS_SERVER,
  type ApprovalCancelledEvent,
  type ApprovalDecision,
  type ApprovalOption,
  type AppToolsEndpoint,
  type CancelOptions,
  type ContextPart,
  contextPart,
  type EngineAccounts,
  type EngineExitedEvent,
  type EngineGoal,
  type EnginePluginSource,
  type EngineRuleFiles,
  type EngineSession,
  type EngineToolEnforcement,
  elicitationQuestions,
  elicitationResult,
  elicitationUrl,
  elicitationUrlDisplay,
  type ForkOptions,
  type GatewayPrivacySource,
  type GoalStartRequest,
  instructionParts,
  isAdapterError,
  MCP_URL_ELICITATION_TOOL,
  measureContext,
  type PendingApproval,
  type PermissionMode,
  type ProviderConfig,
  type ProviderIssue,
  type ProviderModelConfig,
  type ProviderTestResult,
  projectInstructionFiles,
  type ReviewRequest,
  redactDiagnostics,
  type SessionConfig,
  type TitleRequest,
  type TurnFailedEvent,
  trimSessionCache,
  URL_ELICITATION_OPTIONS,
  type UsageUpdatedEvent,
  type UserQuestion,
} from '@wevir/runtime-adapter';
import {
  type HistoryToolServer,
  writeHistoryToolScript,
} from '@wevir/runtime-adapter/history-tool';
import {
  WEB_TOOL_TOKEN_ENV,
  type WebToolServer,
  writeWebToolScript,
} from '@wevir/runtime-adapter/web-tool';
import { ChatgptAccount, CODEX_FAST_TIER } from './account.js';
import { asyncAnswerText } from './async-questions.js';
import {
  type CodexExit,
  type CodexLauncher,
  CodexProcess,
  CodexRpcError,
  type CodexServerRequest,
  type CodexSpawnSpec,
  type DisposeTimeouts,
  METHOD_NOT_FOUND,
  NO_REPLY,
  type RestartPolicy,
  settledWithin,
} from './codex-process.js';
import {
  appToolsConfig,
  autoCompactLimit,
  basePromptVars,
  type ChatgptEndpoints,
  chatgptEndpointEnv,
  chatgptThreadConfig,
  codexProviderId,
  contextWindowOf,
  fromCodexEffort,
  proactiveSubagentsConfig,
  renderChatgptConfigToml,
  renderModelCatalog,
  sessionEnvConfig,
  threadConfig,
  toCodexEffort,
  tomlString,
  webToolThreadConfig,
  writeCodexConfig,
} from './config.js';
import {
  codexMcpParts,
  codexSkillParts,
  codexTools,
  gatewayDeferred,
  subscriptionToolSearch,
} from './context-supply.js';
import { buildCodexEnv } from './env.js';
import { GatewayHome } from './gateway-home.js';
import { engineGoal, goalNotification } from './goals.js';
import { hooksThreadConfig } from './hooks.js';
import {
  CodexEventMapper,
  type CodexEventMapperOptions,
  IGNORED_NOTIFICATIONS,
  isRecord,
} from './mapping.js';
import { modelProviderFailure } from './model-provider-error.js';
import { descendants, killOrphans, type ProcEntry, readLinuxProcesses } from './orphans.js';
import { OutputHub } from './output-hub.js';
import {
  CODEX_VERSION,
  type CodexFlavor,
  type CodexPaths,
  checkCodexVersion,
  codexPathDir,
  codexPaths,
  prepareCodexHome,
  resolveCodexBinary,
} from './paths.js';
import { managedPermissionFailure } from './permission-error.js';
import { CodexPlugins, pluginsToml, threadConnectorsConfig } from './plugins.js';
import { BasePrompt, defaultPromptsDir } from './prompts.js';
import {
  APPROVAL_REQUESTS,
  type ApprovalDecisionValue,
  type ApprovalRequestMethod,
  type ApprovalResponse,
  type CollabAgentToolCallItem,
  type CollaborationMode,
  type CommandExecutionRequestApprovalParams,
  type FileChangeRequestApprovalParams,
  MCP_ELICITATION_REQUEST,
  MCP_TOOL_APPROVAL_KIND,
  type McpServerElicitationRequestParams,
  type McpServerElicitationResponse,
  REQUEST_USER_INPUT,
  type RequestId,
  type ReviewStartParams,
  type ReviewStartResponse,
  type ThreadBackgroundTerminalsListParams,
  type ThreadBackgroundTerminalsListResponse,
  type ThreadBackgroundTerminalsTerminateParams,
  type ThreadCompactStartParams,
  type ThreadDeleteParams,
  type ThreadDeleteResponse,
  type ThreadForkParams,
  type ThreadForkResponse,
  type ThreadGoal,
  type ThreadGoalClearParams,
  type ThreadGoalClearResponse,
  type ThreadGoalSetParams,
  type ThreadGoalSetResponse,
  type ThreadInjectItemsParams,
  type ThreadReadParams,
  type ThreadReadResponse,
  type ThreadResumeParams,
  type ThreadResumeResponse,
  type ThreadRevertParams,
  type ThreadStartParams,
  type ThreadStartResponse,
  type ThreadTurnsListParams,
  type ThreadTurnsListResponse,
  type ThreadUnsubscribeResponse,
  type ToolRequestUserInputParams,
  type ToolRequestUserInputResponse,
  type TurnInterruptParams,
  type TurnStartParams,
  type TurnStartResponse,
  type TurnSteerParams,
  type TurnSteerResponse,
  type UserInput,
} from './protocol.js';
import { classifyResumeError } from './resume-error.js';
import { SIDE_BOUNDARY_NOTE } from './side.js';
import {
  collabReceivers,
  isCollabItem,
  nonEmpty,
  subagentTitle,
  userMessageInput,
} from './subagents.js';
import { writeSuggestTasksServer } from './suggest-tasks.js';
import { lowestEffort, TITLE_THREAD_CONFIG, TitleCollector, titleViaGateway } from './title.js';

/**
 * `cancel` 等回合结算的时限。Spike 实测 `turn/interrupt` 之后 4–7 ms 结算（codex-notes §7.1）；Host 自己的取消时限是
 * 5 s，适配器先于它报 `cancel_unconfirmed`，并重启进程（与 adapter-acp 相同）。
 */
export const CANCEL_TIMEOUT_MS = 4000;

/**
 * 模型满载时自动续跑（同 T3 Code）：回合以 `serverOverloaded`（或 `policyCapacityUnavailable`：受策略限制的线路容量
 * 不足，rust-v0.166.0 才有，Codex 对两者的重试规则相同）失败、Codex 不再重试时，等 `baseDelayMs · 2^(n-1)`（不超过
 * `maxDelayMs`）后以空输入 `turn/start` 接着 thread 上已有的历史做，不重发用户的消息；最多 `maxAttempts` 次。
 */
export interface OverloadRetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/** 按满载续跑的 `codexErrorInfo`。 */
const OVERLOADED_ERRORS: ReadonlySet<string> = new Set([
  'serverOverloaded',
  'policyCapacityUnavailable',
]);

export const OVERLOAD_RETRY: OverloadRetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 2000,
  maxDelayMs: 30_000,
};

/**
 * `thread/resume` 遇到 thread 正在卸载（关闭后没有订阅者、空闲满 `thread_unload_delay_secs`，`thread … is closing`）
 * 时的重试：每次间隔 `RESUME_RETRY_DELAY_MS`，最多 `RESUME_RETRIES` 次。
 */
export const RESUME_RETRIES = 10;
export const RESUME_RETRY_DELAY_MS = 200;

/**
 * 子 agent 的 `thread/read` 遇到内部错误（-32603）时的重试：spawn 刚报出来时子 thread 的 rollout 文件可能还没写下
 * 会话元数据（`rollout at … is empty`，机器忙时才会碰上），稍后再读就有。每次间隔 `THREAD_READ_RETRY_DELAY_MS`，最多
 * `THREAD_READ_RETRIES` 次；别的错误（如不支持 thread/read）不重试。
 */
export const THREAD_READ_RETRIES = 10;
export const THREAD_READ_RETRY_DELAY_MS = 200;

/**
 * 还没认出来的 thread 的通知先存着（R4）：子 thread 的第一批通知可能早于父会话里报出它的 collabAgentToolCall。每个
 * thread 最多存这么多条，存了这么久还没认出来就丢掉（codex-event-mapping.md §6.5）。
 */
export const UNKNOWN_THREAD_BUFFER_LIMIT = 1000;
export const UNKNOWN_THREAD_TTL_MS = 30_000;

/** 按回合认出子 thread 时，父会话里正在进行的这几种 collab 工具调用就是派出（或又用到）它的那个。 */
const CHILD_STARTING_TOOLS = new Set(['spawnAgent', 'resumeAgent', 'sendInput']);

/** 告警与日志出口；Host 的 Logger 满足这个接口（`info` 给网关的请求日志，`addSecret` 登记网关令牌）。 */
export interface CodexAdapterLogger {
  warn(message: string, fields?: Record<string, unknown>): void;
  info?(message: string, fields?: Record<string, unknown>): void;
  /** 登记要从日志里抹掉的值（网关令牌在 Host 本次运行中共用）。 */
  addSecret?(value: string): void;
}

export interface CodexAdapterOptions {
  /** Wevir 数据目录（绝对路径）；Codex 用其中的 `engines/codex`（ChatGPT 进程是 `engines/codex-chatgpt`）。 */
  home: string;
  /**
   * 进程的种类（ADR-0005 补记 10）：`gateway`（默认）承载经网关的 Provider；`chatgpt` 承载 ChatGPT 登录——Codex 内置的
   * openai Provider 与它自己的模型目录，没有网关，`accounts` 可用。Host 用的 `CodexRuntime` 按网关服务商建适配器，ChatGPT 账号保持独立。
   */
  mode?: CodexFlavor;
  /** CodexRuntime 的网关进程共享同一个家目录管理器。 */
  gatewayHome?: GatewayHome;
  /** 网关进程的固定服务商；独立适配器省略。 */
  providerId?: string;
  /**
   * 0.63.0：添加的 ChatGPT 账号（`mode: 'chatgpt'`）：它自己的 `CODEX_HOME`（凭据、rollout 与配置都在里面，与首个账号的进程
   * 互不相通）与它的 Provider ID（就是账号 ID）。省略时是首个账号：`engines/codex-chatgpt` 与 `chatgpt`。
   */
  account?: { codexHome: string; providerId: string };
  /** 测试用：ChatGPT 进程的登录服务与后端指向本机 mock（`ChatgptEndpoints`）。 */
  chatgptEndpoints?: ChatgptEndpoints;
  /** codex-app-server 可执行文件，默认 `resolveCodexBinary()`（`WEVIR_CODEX_BIN` → 开发缓存）。 */
  binary?: string;
  /**
   * 放在 app-server 自己的参数之前的参数。测试用：`binary` 是 node，这里是假的 app-server 脚本
   * （test-fixtures/fake-app-server.mjs）。
   */
  binaryArgs?: readonly string[];
  /** `initialize` 的 `clientInfo`：`name` 默认 `wevir`，`version` 写 Host 版本。 */
  clientInfo?: { name: string; version: string };
  logger?: CodexAdapterLogger;
  /** 启动前就已知的 Provider，等同构造后立即 `configureProviders`。 */
  providers?: readonly ProviderConfig[];
  /** Wevir 提示词目录，默认仓库的 `prompts/`（`defaultPromptsDir()`）。 */
  promptsDir?: string;
  /** 环境变量的继承来源，默认 `process.env`。 */
  parentEnv?: NodeJS.ProcessEnv;
  /** 网关的选项（测试把 DeepSeek 的地址指向 mock）；日志用 `logger`。 */
  gateway?: Omit<ModelGatewayOptions, 'logger'>;
  /** `testProvider` 的选项（测试注入 fetch、缩短时限）。 */
  providerTest?: Parameters<typeof testProvider>[2];
  /** 每个 `[model_providers.*]` 额外的键（测试把 `request_max_retries` 等设成 0，不让重试拖慢失败用例）。 */
  providerExtra?: Readonly<Record<string, unknown>>;
  /** 子进程的 `RUST_LOG`，默认 `warn`。 */
  rustLog?: string;
  /** 运行建议后续任务的 MCP 服务的 Node（U23，suggest-tasks.ts），默认 `process.execPath`。 */
  mcpNode?: string;
  /**
   * 读历史的本机 MCP 服务（0.25.0，接力）：Host 写好的脚本与历史目录，登记进两种进程的 config.toml。省略时不登记，也不声明
   * `historyTool`。
   */
  historyTool?: HistoryToolServer;
  /**
   * 联网工具（0.34.0，docs/architecture/web-tools.md）：Host 的联网服务。每次启动进程时按它的端点登记 `wevir_web`（网关进程两个
   * 工具，ChatGPT 进程只有抓取），每个会话开始时按它的设置收窄。省略时不登记。
   */
  webTool?: WebToolServer;
  /** 旁听 app-server 的每一条原始通知（在映射之前，按到达顺序同步调用）；录制测试样本用。 */
  onRawNotification?: (method: string, params: unknown) => void;
  /** 旁听 app-server 的每一个服务端请求（到达时、处理之前同步调用）；录制测试样本用。 */
  onRawServerRequest?: (request: CodexServerRequest) => void;
  /**
   * `generateTitle` 走哪条路（codex-event-mapping.md §4.4）：`gateway` 经网关直接请求（经网关的会话），`thread` 用
   * Codex 的临时 thread（不经网关的会话，ChatGPT 登录在 R6）。R6 之前所有会话都经网关，默认 `gateway`；测试用
   * `thread` 覆盖另一条路。
   */
  titleVia?: 'gateway' | 'thread';
  cancelTimeoutMs?: number;
  /** 测试用：模型满载时自动续跑的次数与退避，默认 `OVERLOAD_RETRY`。 */
  overloadRetry?: Partial<OverloadRetryPolicy>;
  initializeTimeoutMs?: number;
  restart?: Partial<RestartPolicy>;
  disposeTimeouts?: Partial<DisposeTimeouts>;
}

interface Turn {
  openedAt?: number;
  usage?: UsageUpdatedEvent;
  agentRequest?: RequestObservation;
  compactedAt?: number;

  /**
   * `turn/start`（`review/start`）的结果到了才有；`thread/compact/start` 不给回合 ID，等 app-server 的 `turn/started`
   * （0.24.0）。
   */
  turnId?: string;
  /** 命令开的回合（0.24.0，§4.9）：`compact` 的 `contextCompaction` 记为 `manual`。 */
  readonly kind?: 'compact' | 'review';
  /**
   * 引擎开始的回合（0.35.0，§6.13）：Codex 为进行中的目标自己开的，或 `updateGoal` 继续目标时适配器开的；流里先报 `turn.started`。
   * Host 在这时交来的消息照样 `turn/start`，Codex 把它并进这个回合。
   */
  readonly engine?: true;
  /** `startGoal` 的回合（0.35.0）：`turn/start` 之后才把目标设为 `active`；此前取消的不再设。 */
  goalActivation?: boolean;
  /** 回合的协作模式（0.36.0）：满载后续跑的 `turn/start` 照用。 */
  mode?: 'default' | 'plan';
  /** 这个回合里 Codex 报的最后一个不再重试的 `error`（`willRetry: false`）的 `codexErrorInfo`。 */
  lastErrorInfo?: unknown;
  /** 模型满载后自动续跑：已经续了几次；`timer` 是等着续跑的计时器（这时回合没有 Codex 的回合 ID）。 */
  overload?: { attempts: number; timer?: NodeJS.Timeout };
  /** 子会话的回合：派出它的父回合（`turn/started` 的 `rootTurnId`）。 */
  rootTurnId?: string;
  cancelRequested: boolean;
  /** 交给 `turn/steer`、还没进回合的插话（R11）：`clientUserMessageId`，见到同一 `clientId` 的 userMessage 完成就报出。 */
  readonly steers: Set<string>;
  /** 回合结算（终结事件已发出，或会话脱开）时兑现，永不 reject。 */
  done: Promise<void>;
  settle: () => void;
}

/** 一个未决审批：上报给 Host 的信息，与回复 app-server 的那个服务端请求。 */
interface PendingCodexApproval {
  readonly info: PendingApproval;
  /** app-server 的请求 id（`serverRequest/resolved` 带它）。 */
  readonly rpcId: RequestId;
  /** 兑现服务端请求的处理结果：`{decision}` 写回 app-server，`NO_REPLY` 不回。 */
  readonly reply: (result: unknown) => void;
  /** 选项 → 回复（0.30.0，MCP 批准回 `{action}`）；没有时回 `{decision: optionId}`。 */
  readonly respond?: (optionId: string) => unknown;
}

interface CodexSession {
  files?: Array<{ name: string; text: string }>;
  contextMcp?: Promise<ContextPart[]>;
  contextSkills?: Promise<ContextPart[]>;
  instructionSupply?: ContextPart[];
  catalog?: ContextPart[];
  skills?: ContextPart[];
  modelSupply?: { id: string; value: boolean };
  lastMeasuredTurn?: Turn;

  readonly id: string;
  readonly cwd: string;
  readonly providerId: string;
  /** `configureSession`（0.9.0）可以换。 */
  model: ProviderModelConfig;
  /** 根会话恢复时重建其工具、规则与环境；窗口覆盖只在回合之间应用。 */
  resumeConfig?: SessionConfig;
  appliedContextWindow?: number;
  /**
   * 会话中换过模型或推理档位（0.9.0）：之后每个 `turn/start` 都带上（Codex 对这个回合及之后生效，进程重启、resume 后
   * 照样要带）。
   */
  override?: { model: string; effort: string | null };
  /** 会话当前的推理强度（Codex 的值；null 是模型的默认档位）：协作模式（0.36.0）的 `settings` 要带上。 */
  effort: string | null;
  /** 快速模式（0.148.0）：模型 `supportsFast` 时每个 `turn/start` 按它带 `serviceTier`，`configureSession` 可以换。 */
  fast: boolean;
  /** 权限模式（0.11.0）：每个 `turn/start` 按它带审批策略、审查方与沙箱，`configureSession` 可以换。 */
  permission: PermissionMode;
  /** 环境会话的额外目录（0.15.0）：沙箱的 writableRoots。 */
  readonly roots: readonly string[];
  /** 角色关掉了改文件（roles.ts）：沙箱只读，改文件的审批直接拒绝。 */
  readonly readOnly: boolean;
  /** 只挂在这个 thread 上的项目连接器（0.74.0）里启用的名字：它们的 MCP 确认按用户连接器处理。 */
  readonly connectors: ReadonlySet<string>;
  /** 子会话（子 agent 的 thread）的父会话（R4）。 */
  readonly parentId?: string;
  /** open：挂在当前进程上；closed：已 close；detached：进程退出或重启后脱开（`resumeSession` 接回）。 */
  status: 'open' | 'closed' | 'detached';
  readonly hub: OutputHub;
  readonly mapper: CodexEventMapper;
  turn?: Turn;
  /** Wevir 的 requestId → 未决审批。 */
  readonly approvals: Map<string, PendingCodexApproval>;
  /** Wevir 的 requestId → 未答的提问（0.10.0）。 */
  readonly questions: Map<
    string,
    {
      rpcId: RequestId;
      reply: (result: unknown) => void;
      /** 回答 → 回复（MCP 的表单 elicitation 回 `{action, content}`）；没有时回 `{answers}`。 */
      respond?: (answers: Record<string, string[]>) => unknown;
    }
  >;
  /** 进行中的 collabAgentToolCall（item ID → item），按 rootTurnId 认出子 thread 时用。 */
  readonly collab: Map<string, CollabAgentToolCallItem>;
  /** 子会话：回合已开始（`turn/started`），`turn.started` 等它的 userMessage 带上输入再发。 */
  pendingTurnStart?: boolean;
  /** 最近一个结束的回合（Codex 的 turn ID）：回合进行中分支时只分到这里（0.17.0，§6.9）。 */
  lastTurnId?: string;
  /** 根会话里没有正常完成（取消、失败）的回合：它们派出的子 agent 跑完不叫醒父会话（`#wakeParent`）。 */
  stoppedTurns?: Set<string>;
  /** 子会话这个回合里最后一条回答：跑完时交给父会话（`#wakeParent`）。 */
  lastAnswer?: string;
  /** 最近知道的目标（0.35.0）：`null` 没有，`undefined` 还不知道（恢复后 Codex 报一次）。 */
  goal?: EngineGoal | null;
  /**
   * 这个进程里已经有 `turn/start` 把会话当前的模型与权限设置交给了 thread（0.35.0）：Codex 自己开的目标回合沿用 thread 上最近一次
   * 的设置。恢复与 `configureSession` 之后为 false，这时继续目标先由适配器 `turn/start` 一个回合。
   */
  settingsSynced?: boolean;
}

/** 旧版 Codex 没有报告可选决定时采用的命令审批选项。 */
export const COMMAND_APPROVAL_OPTIONS: readonly ApprovalOption[] = Object.freeze([
  { optionId: 'accept', label: '允许', kind: 'allow_accept' },
  {
    optionId: 'acceptForSession',
    label: '允许，本会话不再询问此命令',
    kind: 'allow_accept_for_session',
  },
  { optionId: 'decline', label: '拒绝并继续', kind: 'reject_decline' },
  // 中断回合：用户接着说该怎么做。
  { optionId: 'cancel', label: '拒绝并停止', kind: 'reject_cancel' },
]);

/** 保留引擎给出的顺序及对象形式的决定，只把不透明的选项 ID 交给客户端。 */
export function commandApprovalChoices(available: unknown) {
  const choices = new Map<string, { option: ApprovalOption; decision: unknown }>();
  const decisions = available ?? COMMAND_APPROVAL_OPTIONS.map((option) => option.optionId);
  if (!Array.isArray(decisions)) return choices;
  for (const [index, decision] of decisions.entries()) {
    let option: ApprovalOption | undefined;
    if (typeof decision === 'string') {
      option = COMMAND_APPROVAL_OPTIONS.find((candidate) => candidate.optionId === decision);
    } else if (isRecord(decision)) {
      const prefix = isRecord(decision.acceptWithExecpolicyAmendment)
        ? decision.acceptWithExecpolicyAmendment.execpolicy_amendment
        : undefined;
      const network = isRecord(decision.applyNetworkPolicyAmendment)
        ? decision.applyNetworkPolicyAmendment.network_policy_amendment
        : undefined;
      if (
        Array.isArray(prefix) &&
        prefix.length &&
        prefix.every((token) => typeof token === 'string')
      ) {
        const policyTarget = redactDiagnostics(JSON.stringify(prefix));
        option = {
          optionId: `codex-policy-${index}`,
          kind: 'allow_exec_policy',
          policyTarget,
          label: `始终允许 ${policyTarget}`,
        };
      } else if (
        isRecord(network) &&
        typeof network.host === 'string' &&
        network.host.length > 0 &&
        (network.action === 'allow' || network.action === 'deny')
      ) {
        const allow = network.action === 'allow';
        option = {
          optionId: `codex-policy-${index}`,
          kind: allow ? 'allow_network_policy' : 'reject_always_network',
          policyTarget: network.host,
          label: `${allow ? '始终允许' : '始终拒绝'} ${network.host}`,
        };
      }
    }
    if (option) choices.set(option.optionId, { option: { ...option }, decision });
  }
  return choices;
}

/** 应用级工具的批准（0.30.0）：Codex 的 MCP 批准只有接受、拒绝。 */
export const MCP_TOOL_APPROVAL_OPTIONS: readonly ApprovalOption[] = Object.freeze([
  { optionId: 'accept', label: '允许', kind: 'allow_accept' },
  { optionId: 'decline', label: '拒绝', kind: 'reject_decline' },
]);

export const FILE_CHANGE_APPROVAL_OPTIONS: readonly ApprovalOption[] = Object.freeze([
  { optionId: 'accept', label: '允许', kind: 'allow_accept' },
  {
    optionId: 'acceptForSession',
    label: '允许，本会话不再询问这些文件',
    kind: 'allow_accept_for_session',
  },
  { optionId: 'cancel', label: '拒绝并停止', kind: 'reject_cancel' },
]);

/**
 * 网关启动器向 GatewayHome 取得共享配置和环境，再固定进程的服务商；ChatGPT 独立准备目录与配置。
 */
class Launcher implements CodexLauncher {
  readonly home: GatewayHome | undefined;
  plugins: EnginePluginSource | undefined;
  readonly paths: CodexPaths;
  readonly #options: CodexAdapterOptions;
  readonly #logger: CodexAdapterLogger;
  readonly vertexAuth: VertexTokenCache;
  /** 当前进程启动时用的模型目录（判断目录是否过期）。 */
  launchedCatalog: string | undefined;
  /** 当前进程的 config.toml 登记了 `wevir_web`（0.34.0）：会话的 `thread/start` 才能覆盖它的设置。 */
  webRegistered = false;
  #binary: string | undefined;
  #versionChecked = false;

  constructor(options: CodexAdapterOptions, logger: CodexAdapterLogger) {
    this.paths = codexPaths(options.home, options.mode, options.account?.codexHome);
    this.#options = options;
    this.home = this.chatgpt
      ? undefined
      : (options.gatewayHome ?? new GatewayHome(options, logger));
    this.vertexAuth =
      this.home?.vertexAuth ??
      new VertexTokenCache({
        fetch: options.gateway?.fetch ?? options.providerTest?.fetch,
      });
    this.#logger = logger;
  }

  get chatgpt(): boolean {
    return this.#options.mode === 'chatgpt';
  }

  /** 模型目录；ChatGPT 进程没有（用 Codex 自己的）。 */
  catalog(): string | undefined {
    return this.home?.catalog();
  }

  get gateway(): ModelGateway | undefined {
    return this.home?.gateway;
  }

  startProcess(process: CodexProcess): ReturnType<CodexProcess['start']> {
    return this.home?.startProcess(process) ?? process.start();
  }

  async prepare(): Promise<CodexSpawnSpec> {
    if (this.home !== undefined) {
      const { spec, catalog, webRegistered } = await this.home.prepare();
      this.launchedCatalog = catalog;
      this.webRegistered = webRegistered;
      if (this.#options.providerId !== undefined)
        spec.args.push(
          '-c',
          `model_provider=${tomlString(codexProviderId(this.#options.providerId))}`,
        );
      return spec;
    }
    const plugins = await this.plugins?.read();
    for (const value of plugins?.secrets ?? []) this.#logger.addSecret?.(value);
    for (const item of plugins?.connectors ?? []) {
      for (const value of Object.values(
        item.config.transport === 'stdio' ? (item.config.env ?? {}) : (item.config.headers ?? {}),
      ))
        this.#logger.addSecret?.(value);
    }
    prepareCodexHome(this.paths);
    const parent = this.#options.parentEnv;
    this.#binary ??= this.#options.binary ?? resolveCodexBinary({ env: parent });
    const binary = this.#binary;
    const binaryArgs = this.#options.binaryArgs ?? [];
    const endpoints = this.#options.chatgptEndpoints;
    // 联网工具（0.34.0）：Host 的端点此时已在监听；令牌只进 app-server 的环境，由 `env_vars` 转给桥脚本。
    const webServer = this.#options.webTool;
    const webEndpoint = webServer?.endpoint();
    const webTool =
      webServer === undefined || webEndpoint === undefined
        ? undefined
        : { server: webServer, endpoint: webEndpoint };
    const baseEnv = {
      codexHome: this.paths.codexHome,
      packagePathDir: codexPathDir(binary),
      parent,
      rustLog: this.#options.rustLog,
      extra: {
        ...(this.chatgpt && endpoints !== undefined && chatgptEndpointEnv(endpoints)),
        ...(webTool !== undefined && { [WEB_TOOL_TOKEN_ENV]: webTool.endpoint.token }),
      },
    };
    if (!this.#versionChecked) {
      await checkCodexVersion(binary, buildCodexEnv(baseEnv), binaryArgs);
      this.#versionChecked = true;
    }
    const suggestTasks = writeSuggestTasksServer(this.paths.codexHome, this.#options.mcpNode);
    if (this.#options.historyTool !== undefined) writeHistoryToolScript(this.#options.historyTool);
    if (webTool !== undefined) writeWebToolScript(webTool.server);
    this.webRegistered = webTool !== undefined;
    if (this.chatgpt) {
      // ChatGPT 进程：没有网关与令牌，没有 Wevir 的 Provider 与模型目录。
      writeCodexConfig(
        this.paths,
        pluginsToml(
          renderChatgptConfigToml(endpoints, suggestTasks, this.#options.historyTool, webTool),
          plugins,
        ),
        undefined,
      );
      this.launchedCatalog = undefined;
      return this.#spawnSpec(binary, binaryArgs, buildCodexEnv(baseEnv));
    }
    throw new Error('ChatGPT 启动器模式无效');
  }

  #spawnSpec(
    binary: string,
    binaryArgs: readonly string[],
    env: NodeJS.ProcessEnv,
  ): CodexSpawnSpec {
    const windows = process.platform === 'win32';
    return {
      command: binary,
      // --strict-config：配置里有不认识的键就启动失败（codex-notes §2.1），加固项写错不会悄悄失效。
      args: [...binaryArgs, '--strict-config'],
      options: {
        // cwd 是 CODEX_HOME，不是用户工作区（决策 5）。
        cwd: this.paths.codexHome,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        // POSIX 上自成进程组：终端的 Ctrl-C 只到 Host；回收时信号发给整个组。Windows 上不分离（会开新控制台）。
        detached: !windows,
        windowsHide: true,
      },
    };
  }

  async closeGateway(): Promise<void> {
    if (this.#options.gatewayHome === undefined) {
      await this.home?.dispose();
      if (this.home === undefined) this.vertexAuth.close();
    }
  }
}

/**
 * Codex 的 `AgentRuntimeAdapter`（ADR-0005 决策 1.1，docs/architecture/codex-event-mapping.md）：一个
 * codex-app-server 进程承载同一服务商的会话，一个 Wevir 会话对应一个 thread，`threadId` 即 `engineSessionId`。
 *
 * - **审批**（§6.6）：命令与补丁的审批请求 → `approval.requested`（选项固定，详情取同一 item 的工具），回复
 *   `{decision}`；app-server 自己结束的请求（`serverRequest/resolved`）、回合结束时仍未决的、取消与引擎退出时的
 *   都以 `approval.cancelled` 结束，不再回复。子 thread（子会话）的审批同样上报，按子会话的 ID 回复。
 * - **取消**（§4.1）：`turn/interrupt`，时限内回合没有结算就重启进程，挂着的会话以 `engine.exited`
 *   （`cancel_unconfirmed`）脱开，之后 `thread/resume` 到新进程上。
 * - **恢复**（§4.2）：`thread/resume`，失败按 `resume-error.ts` 归类（`session_lost` / `session_unavailable`）。
 * - **插话**（§4.5，R11）：`turn/steer` 带 `expectedTurnId` 与 `clientUserMessageId`；带同一 `clientId` 的 userMessage
 *   完成时报 `turn.steered`。被拒（没有进行中的回合、回合不能插话）报 `steer_rejected`，Host 改为排队。
 * - **标题**（§4.4）：`generateTitle` 经网关（或临时 thread）用会话的模型发一次不带工具的请求。
 * - **子会话**（§6.5，R4）：子 agent 的 thread 从父会话 `collabAgentToolCall` 的 `receiverThreadIds`（或子 thread
 *   `turn/started` 的 `rootTurnId`）认出，在父会话的流里报 `subagent.started`，之后它的通知按子会话上报，回合由引擎
 *   开始（`turn.started`）。认出之前的通知先存着。`close_agent` 报 `subagent.updated`（`closed`）。
 *
 * Provider（§5）：网关实例、令牌和配置由 GatewayHome 持有，进程重启不重建网关。`configureProviders` 立即更新网关，
 * 上游地址、Key、协议的变化不重启 Codex；新增服务商由 CodexRuntime 懒建独立进程。
 * 只有模型目录变了（新增模型、上下文大小或推理档位变了）才要重启，因为 Codex 只在启动时读一次目录：空闲时立即重启，
 * 有回合时等最后一个回合结束，挂着的会话以 `engine.exited`（`config_changed`）脱开。
 */
export class CodexAdapter implements AgentRuntimeAdapter {
  async canResumeExternalSession(
    origin: { app: 'claude' | 'codex'; externalId: string; path: string },
    _config: SessionConfig,
  ): Promise<boolean> {
    if (origin.app !== 'codex' || !basename(origin.path).endsWith(`-${origin.externalId}.jsonl`))
      return false;
    try {
      const [source, sessions] = await Promise.all([
        realpath(origin.path),
        realpath(join(this.paths.codexHome, 'sessions')),
      ]);
      return source.startsWith(`${sessions}${sep}`);
    } catch {
      return false;
    }
  }
  readonly mcpServers = true;
  readonly skills = true;
  readonly #plugins: CodexPlugins;
  /** 三种权限模式都支持（0.11.0，codex-event-mapping.md §4.7）。 */
  readonly permissionModes: readonly PermissionMode[] = PERMISSION_MODES;
  /** 环境会话的额外目录（0.15.0，codex-event-mapping.md §4.8）：沙箱的 writableRoots 加 developer instructions。 */
  readonly additionalRoots = true;
  /** 建议后续任务（0.16.0，codex-event-mapping.md §6.8）：Wevir 的本机 MCP 工具 `wevir_tasks.suggest_tasks`。 */
  readonly suggestedTasks = true;
  /**
   * 应用级工具（0.30.0，codex-event-mapping.md §6.11）：每个 thread 的 `config` 覆盖里挂 Host 的 `wevir` MCP 服务
   * （Streamable HTTP，带这个会话的令牌）；要批准的工具经 `mcpServer/elicitation/request` 上报为审批。
   */
  readonly appTools = true;
  /** 角色关掉的引擎工具（§4.11）：shell 与联网按 thread 关掉，改文件用只读沙箱（命令也写不了）；读关不掉。 */
  readonly engineToolEnforcement: EngineToolEnforcement = CODEX_TOOL_ENFORCEMENT;

  /** 0.68.0：Codex 读哪些规则文件（`CODEX_RULE_FILES`）。 */
  ruleFiles(): EngineRuleFiles {
    return CODEX_RULE_FILES;
  }

  /** 护栏（0.86.0，codex-event-mapping.md §6.17）：会话的 hooks 挂在 thread 的 SessionFlags 层。 */
  hookDialect(): 'codex' {
    return 'codex';
  }

  /**
   * 计划模式（0.36.0，codex-event-mapping.md §4.10）：Codex 的协作模式，每个 `turn/start` 带 `collaborationMode`；计划是
   * `plan` item。
   */
  readonly planMode = true;
  /** 分支到新会话（0.38.0，codex-event-mapping.md §6.15）：`thread/fork` 带 `lastTurnId`，不临时、不加边界说明。 */
  readonly branches = true;
  /** 换目录（0.81.0）：`thread/resume` 带新的 `cwd`，thread 之后在那里跑。 */
  readonly relocatable = true;
  /** 读历史的工具（0.25.0，codex-event-mapping.md §6.10）：给了 `historyTool` 时登记。 */
  get historyTool(): boolean {
    return this.#options.historyTool !== undefined;
  }
  get googleVertex(): boolean {
    return !this.#chatgpt;
  }

  /**
   * 图片（0.28.0，codex-event-mapping.md §4.2）：模型声明了 `supportsImages` 才收——目录里它的 `input_modalities` 才有 image，
   * 否则 Codex 把图片换成占位文字。ChatGPT 的模型列表可能过期，不在列表里的交给 Codex 判断。
   */
  acceptsImages(config: { providerId: string; modelId: string }): boolean {
    const provider = this.#providers.get(config.providerId);
    if (provider === undefined) return false;
    const model = provider.models.find((candidate) => candidate.id === config.modelId);
    if (model === undefined) return this.#chatgpt;
    return model.supportsImages === true;
  }
  readonly process: CodexProcess;
  readonly paths: CodexPaths;
  /** ChatGPT 进程的账号（`mode: 'chatgpt'` 时才有）。 */
  readonly accounts?: EngineAccounts;
  readonly #account: ChatgptAccount | undefined;
  readonly #launcher: Launcher;
  readonly #unobserve: () => void;
  readonly #prompt: BasePrompt;
  readonly #options: CodexAdapterOptions;
  readonly #logger: CodexAdapterLogger;
  readonly #warned = new Set<string>();
  readonly #cancelTimeoutMs: number;
  readonly #overloadRetry: OverloadRetryPolicy;
  readonly #sessions = new Map<string, CodexSession>();
  /** 还没认出来的 thread 的通知（子 thread 早于父会话里报出它的 collabAgentToolCall 到达时）。 */
  readonly #pendingUsage = new Map<string, RequestObservation[]>();
  readonly #unknownThreads = new Map<
    string,
    { readonly since: number; readonly notifications: Array<{ method: string; params: unknown }> }
  >();
  /** app-server 的请求 id → 未决审批所在的会话与 Wevir 的 requestId（当前进程的；进程退出时清空）。 */
  readonly #approvalsByRpc = new Map<RequestId, { session: CodexSession; requestId: string }>();
  /** 未答提问的 app-server 请求 id（0.10.0），`serverRequest/resolved` 用。 */
  readonly #questionsByRpc = new Map<RequestId, { session: CodexSession; requestId: string }>();
  #nextQuestion = 0;
  /** 生成标题的临时 thread → 收它的通知。 */
  readonly #titleThreads = new Map<string, TitleCollector>();
  #providers = new Map<string, ProviderConfig>();
  #nextApproval = 0;
  #disposed: Promise<void> | undefined;
  #restart: Promise<void> | undefined;
  /** 进行中的 `createSession` / `resumeSession` / 临时 thread 数：有计划的重启要等它们完成。 */
  #activating = 0;

  constructor(options: CodexAdapterOptions) {
    this.#options = options;
    this.#logger = options.logger ?? stderrLogger();
    this.#cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS;
    this.#overloadRetry = { ...OVERLOAD_RETRY, ...options.overloadRetry };
    this.#prompt = new BasePrompt(options.promptsDir ?? defaultPromptsDir());
    this.#launcher = new Launcher(options, this.#logger);
    this.#unobserve =
      this.#launcher.home?.observe(
        options.providerId,
        (observation) => this.#gatewayUsage(observation),
        (id) => this.#sessions.get(id)?.files,
      ) ?? (() => {});
    this.paths = this.#launcher.paths;
    this.process = new CodexProcess({
      launcher: this.#launcher,
      clientInfo: options.clientInfo ?? { name: 'wevir', version: '0.0.0' },
      onNotification: (method, params) => this.#onNotification(method, params),
      onServerRequest: (request) => this.#onServerRequest(request),
      initializeTimeoutMs: options.initializeTimeoutMs,
      restart: options.restart,
      disposeTimeouts: options.disposeTimeouts,
    });
    this.#plugins = new CodexPlugins(
      this.process,
      () =>
        [...this.#sessions.values()]
          .filter((session) => session.status === 'open')
          .map(({ id, cwd, connectors }) => ({ id, cwd, connectors })),
      (value) => this.#logger.addSecret?.(value),
      this.#launcher.home?.pluginsState,
    );
    this.process.on('exit', (exit) => this.#onExit(exit));
    this.process.on('restarting', ({ attempt, maxRestarts, delayMs }) =>
      this.#logger.warn(
        `codex-app-server 将在 ${delayMs} ms 后重启（第 ${attempt}/${maxRestarts} 次）`,
      ),
    );
    this.process.on('failed', ({ restarts }) =>
      this.#logger.warn(`codex-app-server 连续重启 ${restarts} 次仍失败，停止重启`),
    );
    if (options.mode === 'chatgpt') {
      const account = new ChatgptAccount({
        codexHome: this.#launcher.paths.codexHome,
        rpc: async () => {
          this.#assertUsable();
          await this.process.start();
          return this.process;
        },
        warn: (message, fields) => this.#logger.warn(message, fields),
      });
      this.#account = account;
      this.accounts = chatgptAccounts(account);
    }
    if (options.providers !== undefined) this.#setProviders(options.providers);
  }

  /** ChatGPT 进程（`mode: 'chatgpt'`）。 */
  get #chatgpt(): boolean {
    return this.#account !== undefined;
  }

  /** 适配器是否认识这个引擎会话（含子会话与已关闭、脱开的）；`CodexRuntime` 按它把调用交给对应的进程。 */
  hasSession(engineSessionId: string): boolean {
    return this.#sessions.has(engineSessionId);
  }

  /** 没有未关闭会话、激活操作或进行中的 RPC。 */
  get idle(): boolean {
    // ready 先于重启 Promise 的清理；回收只看实际的进程与请求状态。
    return (
      !this.#busy &&
      this.process.state !== 'starting' &&
      this.process.state !== 'restarting' &&
      this.#titleThreads.size === 0 &&
      this.process.pendingCount === 0 &&
      ![...this.#sessions.values()].some(
        (session) =>
          session.status === 'open' &&
          (session.parentId === undefined || session.goal?.status === 'active'),
      )
    );
  }

  /** 当前 Host 的共享网关。 */
  get gateway(): ModelGateway | undefined {
    return this.#launcher.gateway;
  }

  /** 适配器记得的会话数（含已关闭、已脱开的）。 */
  get sessionCount(): number {
    return this.#sessions.size;
  }

  // ── 会话与回合 ─────────────────────────────────────────────────────────────────────────

  bindGatewayPrivacy(source: GatewayPrivacySource): void {
    if (this.#launcher.home !== undefined) this.#launcher.home.privacySource = source;
  }
  bindGatewayAuth(source: import('@wevir/runtime-adapter').GatewayAuthSource): void {
    if (this.#launcher.home !== undefined) this.#launcher.home.authSource = source;
  }

  bindPlugins(source: EnginePluginSource): void {
    this.#launcher.plugins = source;
    if (this.#launcher.home !== undefined) this.#launcher.home.plugins = source;
    this.#plugins.source = source;
  }

  reloadPlugins(): Promise<void> {
    return this.#plugins.sync();
  }
  listConnectorStatus(includeGlobal = true) {
    return this.#plugins.status(includeGlobal);
  }

  async createSession(config: SessionConfig): Promise<EngineSession> {
    this.#assertUsable();
    if (!config.cwd) throw new AdapterError('invalid_input', 'cwd 不能为空');
    const { provider, model } = this.#route(config);
    await this.#launcher.startProcess(this.process);
    await this.#applyConfigIfIdle();
    await this.#plugins.sync(config.cwd);
    // ChatGPT 会话：没登录时不建 thread（Codex 会拿着空的凭据去连 api.openai.com）。
    await this.#account?.assertSignedIn();
    this.#assertUsable();
    this.#activating += 1;
    try {
      const params: ThreadStartParams = {
        cwd: config.cwd,
        ...this.#threadSettings(
          provider,
          model,
          config.reasoningEffort,
          config.appTools,
          config.connectors,
          config.hooks,
          config.disabledHooks,
          config.env,
          config.engineTools,
          config.proactiveSubagents,
        ),
        ...threadDeveloperInstructions(config, this.#prompt),
      };
      let response: ThreadStartResponse;
      try {
        response = await this.process.request<ThreadStartResponse>('thread/start', params);
      } catch (error) {
        throw engineError(error, 'thread/start', this.#logger);
      }
      const id = response.thread.id;
      await this.#register(
        id,
        config.cwd,
        provider,
        model,
        config.reasoningEffort,
        config.permissionMode,
        config.additionalRoots,
        config.connectors,
        config.engineTools,
        config.fast,
        config,
      );
      return engineSession(id, response);
    } finally {
      this.#activating -= 1;
    }
  }

  /**
   * 把已关闭、或进程退出 / 重启后脱开的会话重新挂上：`thread/resume`（codex-event-mapping.md §4.2）。适配器不认识的
   * ID 也照样问 Codex（Host 重启后就是这样，会话只在 CODEX_HOME 的 rollout 里）。Provider、模型与推理强度按 `config`
   * 重新带上，与建会话相同；Codex 不回放历史给 Wevir（`excludeTurns`），模型的上下文由 rollout 恢复。已挂上时直接成功。
   * thread 正在卸载时稍后重试；其余失败按 `classifyResumeError` 归类。
   */
  async resumeSession(engineSessionId: string, config: SessionConfig): Promise<EngineSession> {
    this.#assertUsable();
    if (!config.cwd) throw new AdapterError('invalid_input', 'cwd 不能为空');
    if (this.#sessions.get(engineSessionId)?.status === 'open') {
      return { engineSessionId, engineVersion: CODEX_VERSION };
    }
    const { provider, model } = this.#route(config);
    await this.#launcher.startProcess(this.process);
    await this.#applyConfigIfIdle();
    await this.#plugins.sync(config.cwd);
    await this.#account?.assertSignedIn();
    this.#assertUsable();
    this.#activating += 1;
    try {
      const params: ThreadResumeParams = {
        threadId: engineSessionId,
        cwd: config.cwd,
        ...this.#threadSettings(
          provider,
          model,
          config.reasoningEffort,
          config.appTools,
          config.connectors,
          config.hooks,
          config.disabledHooks,
          config.env,
          config.engineTools,
          config.proactiveSubagents,
        ),
        ...threadDeveloperInstructions(config, this.#prompt),
        excludeTurns: true,
      };
      const response = await this.#resumeThread(params);
      await this.#register(
        engineSessionId,
        config.cwd,
        provider,
        model,
        config.reasoningEffort,
        config.permissionMode,
        config.additionalRoots,
        config.connectors,
        config.engineTools,
        config.fast,
        config,
      );
      // 0.35.0：记下 thread 的目标（停止回合时要知道它是不是进行中）；Codex 恢复时的那次通知可能早于登记。
      const session = this.#sessions.get(engineSessionId);
      if (session !== undefined) {
        await this.#readGoal(session).catch((error: unknown) =>
          this.#logger.warn('恢复会话后读目标失败', {
            engineSessionId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      return engineSession(engineSessionId, response);
    } finally {
      this.#activating -= 1;
    }
  }

  async #resumeThread(params: ThreadResumeParams): Promise<ThreadResumeResponse> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.process.request<ThreadResumeResponse>('thread/resume', params);
      } catch (error) {
        if (isAdapterError(error)) throw error;
        const rejection =
          modelProviderFailure(error, this.#logger) ?? managedPermissionFailure(error);
        if (rejection !== undefined) throw rejection;
        const classified = classifyResumeError(error);
        const { failure } = classified;
        if (failure.kind === 'closing' && attempt < RESUME_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, RESUME_RETRY_DELAY_MS));
          continue;
        }
        const message = `thread/resume 失败：${classified.message}`;
        switch (failure.kind) {
          case 'lost':
            throw new AdapterError('session_lost', `${message}（${failure.explanation}）`, {
              cause: error,
              lostReason: failure.reason,
            });
          case 'closing':
          case 'rejected':
            throw new AdapterError('session_unavailable', message, { cause: error });
          case 'unknown':
            throw new AdapterError('engine_unavailable', message, { cause: error });
        }
      }
    }
  }

  subscribe(engineSessionId: string): AsyncIterable<AgentEvent> {
    this.#assertUsable();
    return this.#openSession(engineSessionId).hub.subscribe();
  }

  async send(engineSessionId: string, input: AgentInput): Promise<void> {
    const check = () => {
      if (input.content.length === 0) throw new AdapterError('invalid_input', 'content 不能为空');
    };
    // 0.35.0：Host 开回合的同时 Codex 开了目标回合，或适配器叫醒了父会话（Host 还没看到它的 turn.started）。turn/start 遇到
    // 进行中的回合时并进它，之后的事件归 Host 的回合。引擎回合也可能在 `#turnSession` 等插件同步与登录检查时才开始：那时同样
    // 并进去，不报 session_busy（Host 会把它当成引擎故障，连同引擎回合一起停掉）。
    const joinable = () => {
      const turn = this.#sessions.get(engineSessionId)?.turn;
      return turn?.engine === true && !turn.cancelRequested ? turn : undefined;
    };
    const join = async (turn: Turn) => {
      const session = this.#openSession(engineSessionId);
      check();
      await this.#turnStart(session, turn, userInput(input), input.collaborationMode);
    };
    const early = joinable();
    if (early !== undefined) return join(early);
    let session: CodexSession;
    try {
      session = await this.#turnSession(engineSessionId, check);
    } catch (error) {
      const late = isAdapterError(error, 'session_busy') ? joinable() : undefined;
      if (late === undefined) throw error;
      return join(late);
    }
    const turn = this.#beginTurn(session);
    await this.#turnStart(session, turn, userInput(input), input.collaborationMode);
  }

  /**
   * `turn/start`，带会话当前的模型与权限设置；app-server 接受即返回（codex-notes §2.2），正好是 send 的语义。没接受时丢掉这个回合
   * （引擎开始的回合以 `turn.failed` 结束，流里已经报过它的 `turn.started`）。
   */
  async #turnStart(
    session: CodexSession,
    turn: Turn,
    input: UserInput[],
    mode: 'default' | 'plan' = 'default',
  ): Promise<void> {
    turn.mode = mode;
    const params = this.#turnStartParams(session, input, mode);
    let response: TurnStartResponse;
    try {
      response = await this.process.request<TurnStartResponse>('turn/start', params);
    } catch (error) {
      if (turn.engine === true && turn.turnId === undefined && session.turn === turn) {
        session.hub.emit({
          type: 'turn.failed',
          engineSessionId: session.id,
          category: 'unknown',
          message:
            managedPermissionFailure(error)?.message ??
            (error instanceof Error ? error.message : String(error)),
        });
      }
      if (turn.turnId === undefined) this.#dropTurn(session, turn);
      throw engineError(error, 'turn/start', this.#logger);
    }
    session.settingsSynced = true;
    this.#learnTurnId(session, turn, response.turn.id);
  }

  #turnStartParams(
    session: CodexSession,
    input: UserInput[],
    mode: 'default' | 'plan',
  ): TurnStartParams {
    return {
      threadId: session.id,
      input,
      ...(session.override && { model: session.override.model, effort: session.override.effort }),
      ...this.#serviceTier(session),
      ...permissionSettings(session.permission, session.roots, session.readOnly),
      collaborationMode: this.#collaborationMode(session, mode),
    };
  }

  /**
   * 快速模式（0.148.0，照 T3 Code 的 `getCodexServiceTierOptionValue`）：ChatGPT 订阅里目录列了快速档的模型，每个回合明确带上档位，关着时
   * 是 `default`（不落到目录的默认档，有的模型默认就是快速档）。别的模型不带，沿用 thread 的设置。
   */
  #serviceTier(session: CodexSession): Pick<TurnStartParams, 'serviceTier'> {
    if (!this.#chatgpt || session.model.supportsFast !== true) return {};
    return { serviceTier: session.fast ? CODEX_FAST_TIER : 'default' };
  }

  /**
   * 回合以 `serverOverloaded`（模型满载）或 `policyCapacityUnavailable` 失败、Codex 不再重试（T3 Code #25611）：不报
   * `turn.failed`，报 `turn.retrying`，等一会儿以空输入 `turn/start` 续跑（`#continueOverloaded`）。Wevir 的回合不变，接着收
   * 新的 Codex 回合的事件。只管根会话的普通回合（子 agent 由父 agent 驱动，压缩与审查回合不能这样续），取消中的、次数用完的
   * 照常失败。等待时 Codex 自己开了回合（进行中的目标）就并进那个回合（`#deliverMapped`）。
   */
  #retryOverloaded(
    session: CodexSession,
    turn: Turn,
    params: unknown,
    failed: TurnFailedEvent,
  ): boolean {
    const completed = isRecord(params) && isRecord(params.turn) ? params.turn : undefined;
    const error = isRecord(completed?.error) ? completed.error : undefined;
    const info = error?.codexErrorInfo ?? turn.lastErrorInfo;
    const policy = this.#overloadRetry;
    const attempt = (turn.overload?.attempts ?? 0) + 1;
    if (
      typeof info !== 'string' ||
      !OVERLOADED_ERRORS.has(info) ||
      session.parentId !== undefined ||
      turn.kind !== undefined ||
      turn.cancelRequested ||
      attempt > policy.maxAttempts
    ) {
      return false;
    }
    const delayMs = Math.min(policy.baseDelayMs * 2 ** (attempt - 1), policy.maxDelayMs);
    this.#endApprovals(session, 'turn_ended');
    this.#endQuestions(session, 'turn_ended');
    // 失败的那个 Codex 回合迟到的通知不再归这个回合。
    const failedTurnId = notificationTurnId(params) ?? turn.turnId;
    if (failedTurnId !== undefined) session.lastTurnId = failedTurnId;
    turn.turnId = undefined;
    turn.lastErrorInfo = undefined;
    turn.overload = {
      attempts: attempt,
      timer: setTimeout(() => void this.#continueOverloaded(session, turn, failed), delayMs),
    };
    session.hub.emit({
      type: 'turn.retrying',
      engineSessionId: session.id,
      attempt,
      maxAttempts: policy.maxAttempts,
      reason: failed.message,
    });
    return true;
  }

  /** 满载后续跑：空输入 turn/start；服务商配置错误单独报告，其余失败保留原容量错误。 */
  async #continueOverloaded(
    session: CodexSession,
    turn: Turn,
    failed: TurnFailedEvent,
  ): Promise<void> {
    if (turn.overload !== undefined) turn.overload.timer = undefined;
    if (session.turn !== turn || session.status !== 'open' || turn.turnId !== undefined) return;
    if (turn.cancelRequested) return;
    try {
      const response = await this.process.request<TurnStartResponse>(
        'turn/start',
        this.#turnStartParams(session, [], turn.mode ?? 'default'),
      );
      session.settingsSynced = true;
      // 结果到之前这个回合可能已经结束，或又失败了在等下一次续跑。
      if (session.turn === turn && turn.overload?.timer === undefined) {
        this.#learnTurnId(session, turn, response.turn.id);
      }
    } catch (error) {
      const providerFailure = modelProviderFailure(error, this.#logger);
      this.#logger.warn('模型满载后续跑的 turn/start 失败', {
        engineSessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
      if (session.turn === turn && turn.turnId === undefined) {
        this.#finishTurn(
          session,
          turn,
          providerFailure === undefined
            ? failed
            : {
                type: 'turn.failed',
                engineSessionId: session.id,
                category: providerFailure.code === 'engine_unavailable' ? 'unknown' : 'provider',
                message: providerFailure.message,
              },
        );
      }
    }
  }

  /** 回合结束：报终结事件，结算回合。 */
  #finishTurn(session: CodexSession, turn: Turn, terminal: AgentEvent): void {
    this.#flushPendingUsage(session.id);
    session.lastMeasuredTurn = turn;
    this.#publishContext(session, turn);
    session.hub.emit(terminal);
    session.turn = undefined;
    if (turn.turnId !== undefined) session.lastTurnId = turn.turnId;
    const completed = terminal.type === 'turn.settled' && terminal.outcome === 'completed';
    if (session.parentId === undefined && !completed && turn.turnId !== undefined) {
      session.stoppedTurns ??= new Set();
      session.stoppedTurns.add(turn.turnId);
    }
    turn.settle();
    if (session.parentId !== undefined) this.#wakeParent(session, turn, terminal);
    this.#afterTurn();
  }

  /**
   * 父回合已经结束、子 agent 之后才跑完（T3 Code #23840）：Codex 只把子 agent 的结局记进父 thread（`<subagent_notification>`，
   * 不开回合），结果没人读。父会话空闲时由适配器开一个引擎回合叫醒它，输入是子 agent 的结局与最后的回答（Codex 的那条记录
   * 可能比这里晚到）。只管根会话的直接子 agent（孙 agent 回报给自己的父 agent）；被取消的子回合、派出它的父回合没有正常完成
   * （用户停了它、失败）、父会话在跑（Codex 自己交给进行中的回合）时不叫醒。
   */
  #wakeParent(child: CodexSession, turn: Turn, terminal: AgentEvent): void {
    const outcome =
      terminal.type === 'turn.failed'
        ? 'failed'
        : terminal.type === 'turn.settled' && terminal.outcome === 'completed'
          ? 'completed'
          : undefined;
    const parent = child.parentId === undefined ? undefined : this.#sessions.get(child.parentId);
    if (
      outcome === undefined ||
      parent === undefined ||
      parent.parentId !== undefined ||
      parent.status !== 'open' ||
      parent.turn !== undefined ||
      this.#disposed !== undefined ||
      (turn.rootTurnId !== undefined && parent.stoppedTurns?.has(turn.rootTurnId) === true)
    ) {
      return;
    }
    const text = subagentFinishedNote(
      child.id,
      outcome,
      outcome === 'failed' && terminal.type === 'turn.failed' ? terminal.message : child.lastAnswer,
    );
    const wake = this.#beginTurn(parent, undefined, true);
    parent.hub.emit({ type: 'turn.started', engineSessionId: parent.id });
    this.#turnStart(parent, wake, [{ type: 'text', text, text_elements: [] }]).catch(
      (error: unknown) =>
        this.#logger.warn('子 agent 跑完后叫醒父会话失败', {
          engineSessionId: parent.id,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  }

  /**
   * 设会话目标（0.35.0，codex-event-mapping.md §6.13，照 T3 Code 的 runGoalCommand）：有目标时先 `thread/goal/clear`（新目标连同
   * 用量一起换掉，同 Codex 终端界面），以 `paused` 写入新目标，用会话当前的设置 `turn/start` 第一个回合（输入是目标），再设为
   * `active`。先暂停是为了不让 Codex 抢先用 thread 上旧的设置开回合；回合在这之前被取消就不再设。之后 Codex 在 thread 空闲时
   * 自己开回合接着做（`#deliverMapped` 认出，报 `turn.started`）。
   */
  async startGoal(engineSessionId: string, request: GoalStartRequest): Promise<void> {
    const session = await this.#turnSession(engineSessionId, () => {
      if (request.input.content.length === 0) {
        throw new AdapterError('invalid_input', 'content 不能为空');
      }
    });
    const turn = this.#beginTurn(session);
    turn.goalActivation = true;
    try {
      const current = session.goal ?? (await this.#readGoal(session));
      if (current !== null) await this.#clearThreadGoal(session);
      await this.#setThreadGoal(session, {
        objective: request.objective,
        status: 'paused',
        ...(request.tokenBudget !== undefined && { tokenBudget: request.tokenBudget }),
      });
    } catch (error) {
      this.#dropTurn(session, turn);
      throw engineError(error, 'thread/goal/set', this.#logger);
    }
    try {
      await this.#turnStart(
        session,
        turn,
        userInput(goalKickoffInput(request.input, request.objective)),
      );
    } finally {
      turn.goalActivation = false;
    }
    if (turn.cancelRequested) return;
    try {
      await this.#setThreadGoal(session, { status: 'active' });
    } catch (error) {
      this.#logger.warn('目标设为 active 失败，这个回合照常进行、之后不续跑', {
        engineSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 暂停或继续目标（0.35.0，§6.13）：`thread/goal/set`。继续时 thread 空闲则 Codex 随即开回合；这个进程里还没有 `turn/start` 交过
   * 会话当前的设置（恢复、换模型或权限之后）时，先由适配器以空输入 `turn/start` 一个回合（同 T3），再设为 `active`。
   */
  async updateGoal(engineSessionId: string, status: 'active' | 'paused'): Promise<EngineGoal> {
    this.#assertUsable();
    const session = this.#openSession(engineSessionId);
    if (session.parentId !== undefined) throw new AdapterError('invalid_input', '子会话没有目标');
    if (status === 'active' && session.turn === undefined && session.settingsSynced !== true) {
      await this.#account?.assertSignedIn();
      if (session.turn === undefined) {
        const turn = this.#beginTurn(session, undefined, true);
        session.hub.emit({ type: 'turn.started', engineSessionId, trigger: 'goal' });
        await this.#turnStart(session, turn, []);
      }
    }
    try {
      return await this.#setThreadGoal(session, { status });
    } catch (error) {
      throw engineError(error, 'thread/goal/set', this.#logger);
    }
  }

  /** 清除目标（0.35.0，§6.13）：`thread/goal/clear`；本来就没有时 `false`。 */
  async clearGoal(engineSessionId: string): Promise<boolean> {
    this.#assertUsable();
    const session = this.#openSession(engineSessionId);
    if (session.parentId !== undefined) throw new AdapterError('invalid_input', '子会话没有目标');
    try {
      return await this.#clearThreadGoal(session);
    } catch (error) {
      throw engineError(error, 'thread/goal/clear', this.#logger);
    }
  }

  /** `thread/goal/set`（`origin: 'user'`：Codex 把这次改动作为用户的话记进模型的上下文）；返回并记下改后的目标。 */
  async #setThreadGoal(
    session: CodexSession,
    update: Pick<ThreadGoalSetParams, 'objective' | 'status' | 'tokenBudget'>,
  ): Promise<EngineGoal> {
    const params: ThreadGoalSetParams = { threadId: session.id, origin: 'user', ...update };
    const response = await this.process.request<ThreadGoalSetResponse>('thread/goal/set', params);
    const goal = engineGoal(response.goal);
    if (goal === null)
      throw new AdapterError('engine_unavailable', 'thread/goal/set 返回的目标不完整');
    session.goal = goal;
    return goal;
  }

  async #clearThreadGoal(session: CodexSession): Promise<boolean> {
    const params: ThreadGoalClearParams = { threadId: session.id, origin: 'user' };
    const response = await this.process.request<ThreadGoalClearResponse>(
      'thread/goal/clear',
      params,
    );
    session.goal = null;
    return response.cleared;
  }

  /** `thread/goal/get`：还不知道有没有目标时（恢复后 Codex 的那次通知还没到）。 */
  async #readGoal(session: CodexSession): Promise<EngineGoal | null> {
    const response = await this.process.request<{ goal: ThreadGoal | null }>('thread/goal/get', {
      threadId: session.id,
    });
    const goal = response.goal === null ? null : engineGoal(response.goal);
    session.goal = goal;
    return goal;
  }

  /**
   * 压缩上下文（0.24.0，codex-event-mapping.md §4.9）：`thread/compact/start`，app-server 接受即返回（空结果）。回合由它开始：
   * 回合 ID 等 `turn/started` 带来（`#deliverMapped`），此前就要取消的等它到了再发 `turn/interrupt`。回合里的
   * `contextCompaction` item 映射成 `context.compacting` / `context.compacted`（`manual`）。
   */
  async compact(engineSessionId: string): Promise<void> {
    const session = await this.#turnSession(engineSessionId);
    const turn = this.#beginTurn(session, 'compact');
    const params: ThreadCompactStartParams = { threadId: engineSessionId };
    try {
      await this.process.request('thread/compact/start', params);
    } catch (error) {
      this.#dropTurn(session, turn);
      throw engineError(error, 'thread/compact/start', this.#logger);
    }
  }

  async authorizeDenied(engineSessionId: string, reviewId: string): Promise<string> {
    const session = this.#openSession(engineSessionId);
    const denial = session.mapper.denials.get(reviewId);
    if (!denial || session.parentId !== undefined || session.permission !== 'auto_review') {
      throw new AdapterError(
        'approval_not_found',
        'This auto-review denial is no longer available.',
      );
    }
    // The RPC records permission in the thread. Repeated clicks share that one admission.
    denial.authorization ??= this.process
      .request('thread/approveGuardianDeniedAction', {
        threadId: session.id,
        event: denial.event,
      })
      .then(
        () => denial.detail.action,
        (error: unknown) => {
          if (error instanceof CodexRpcError) delete denial.authorization;
          throw engineError(error, 'thread/approveGuardianDeniedAction', this.#logger);
        },
      );
    return denial.authorization;
  }

  /**
   * 代码审查（0.24.0，§4.9）：`review/start`，`delivery: 'inline'`（在会话自己的 thread 上，结果回到它的上下文里）。审查的子 agent
   * 不请求审批（Codex 固定 `never`），它的工具调用照常上报；`enteredReviewMode` / `exitedReviewMode` 不出事件，结果是随后的
   * agentMessage。
   */
  async review(engineSessionId: string, request: ReviewRequest): Promise<void> {
    const session = await this.#turnSession(engineSessionId);
    const turn = this.#beginTurn(session, 'review');
    const params: ReviewStartParams = {
      threadId: engineSessionId,
      target:
        request.target === 'branch'
          ? { type: 'baseBranch', branch: request.baseBranch }
          : request.target === 'commit'
            ? { type: 'commit', sha: request.sha, title: null }
            : request.target === 'custom'
              ? { type: 'custom', instructions: request.instructions }
              : { type: 'uncommittedChanges' },
      delivery: 'inline',
    };
    let response: ReviewStartResponse;
    try {
      response = await this.process.request<ReviewStartResponse>('review/start', params);
    } catch (error) {
      this.#dropTurn(session, turn);
      throw engineError(error, 'review/start', this.#logger);
    }
    this.#learnTurnId(session, turn, response.turn.id);
  }

  /**
   * `turn/start` 的协作模式（0.36.0，codex-event-mapping.md §4.10，照 T3 Code 的 `buildCodexTurnStartParams`）：每个回合都带，
   * 默认模式也带——它是 thread 的设置、对之后的回合一直有效，计划回合之后不带就留在计划模式。`settings` 的模型与档位优先于
   * `model` / `effort`，所以用会话当前的。说明：默认模式用 Codex 内置的（null）；计划模式经网关的第三方模型用 Wevir 的
   * `plan-mode.md`，ChatGPT 登录的 OpenAI 模型用 Codex 内置的（模型目录自带模式说明时 Codex 也会用自己的）。这条说明是单独
   * 一条 `<collaboration_mode>` 开发者消息，不替换 thread 的 `developerInstructions`（额外目录的说明）。
   */
  #collaborationMode(session: CodexSession, mode: 'default' | 'plan'): CollaborationMode {
    return {
      mode,
      settings: {
        model: session.model.id,
        reasoning_effort: session.effort,
        developer_instructions: mode === 'plan' && !this.#chatgpt ? this.#prompt.planMode() : null,
      },
    };
  }

  /** 开回合之前（`send`、`compact`、`review`）：会话挂着、不是子会话、没有进行中的回合、已登录。 */
  async #turnSession(engineSessionId: string, check?: () => void): Promise<CodexSession> {
    this.#assertUsable();
    const session = this.#openSession(engineSessionId);
    if (session.parentId !== undefined) {
      throw new AdapterError('invalid_input', '子会话由父 agent 驱动，不能直接发送');
    }
    if (session.turn !== undefined) throw new AdapterError('session_busy', '会话有进行中的回合');
    check?.();
    await this.#plugins.sync(session.cwd);
    await this.#account?.assertSignedIn();
    if (session.turn !== undefined) throw new AdapterError('session_busy', '会话有进行中的回合');
    if (this.#chatgpt && session.resumeConfig !== undefined) {
      const config = session.resumeConfig;
      const { provider, model } = this.#route({ ...config, modelId: session.model.id });
      const window = model.contextWindow ?? 500_000;
      if (window !== session.appliedContextWindow) {
        // Codex 对仍有订阅者的 thread 忽略 config 覆盖；先退订再恢复，只重载这一条空闲会话。
        await this.process.request('thread/unsubscribe', { threadId: session.id });
        await this.#resumeThread({
          threadId: session.id,
          cwd: session.cwd,
          ...this.#threadSettings(
            provider,
            model,
            session.effort === null ? undefined : fromCodexEffort(session.effort),
            config.appTools,
            config.connectors,
            config.hooks,
            config.disabledHooks,
            config.env,
            config.engineTools,
            config.proactiveSubagents,
          ),
          ...threadDeveloperInstructions(config, this.#prompt),
          excludeTurns: true,
        });
        session.appliedContextWindow = window;
      }
      session.model = model;
    }
    // 上下文构成只在回合结束时用（#publishContext）：在后台取，不挡回合开始。列 MCP 工具要等 MCP 服务起来，等它会让每个新会话的
    // 第一条消息晚 1.5 秒交给引擎。
    void this.#warmContext(session).catch(() => undefined);
    if (session.turn) throw new AdapterError('session_busy', '会话有进行中的回合');
    return session;
  }

  async #warmContext(session: CodexSession): Promise<void> {
    const provider = this.#providers.get(session.providerId);
    if (!this.#chatgpt && (!provider || toolSearchMode(provider) === 'off')) return;
    session.contextMcp ??= codexMcpParts(this.process, session.id).catch(() => []);
    if (this.#chatgpt)
      session.contextSkills ??= codexSkillParts(this.process, session.cwd).catch(() => []);
    const mcp = session.contextMcp;
    const skills = session.contextSkills;
    const modelId = session.model.id;
    const [catalog, list, model] = await Promise.all([
      mcp,
      skills,
      this.#chatgpt && session.modelSupply?.id !== modelId
        ? subscriptionToolSearch(this.paths.codexHome, modelId)
        : undefined,
    ]);
    if (session.contextMcp === mcp) session.catalog = catalog;
    if (session.contextSkills === skills) session.skills = list;
    if (model !== undefined && session.model.id === modelId)
      session.modelSupply = { id: modelId, value: model };
  }

  #beginTurn(session: CodexSession, kind?: Turn['kind'], engine?: true): Turn {
    let settle!: () => void;
    const turn: Turn = {
      ...(kind !== undefined && { kind }),
      ...(engine && { engine }),
      openedAt: performance.now(),
      cancelRequested: false,
      steers: new Set(),
      done: new Promise<void>((resolve) => {
        settle = resolve;
      }),
      settle: () => settle(),
    };
    session.lastMeasuredTurn = undefined;
    if (engine && !session.parentId) void this.#warmContext(session);
    session.turn = turn;
    session.mapper.reset(kind === 'compact' ? 'manual' : 'auto');
    return turn;
  }

  /** app-server 没有接受这个回合。 */
  #dropTurn(session: CodexSession, turn: Turn): void {
    if (session.turn === turn) {
      session.turn = undefined;
      turn.settle();
    }
  }

  /** 知道了回合 ID：之前就要取消的，这时才发 `turn/interrupt`。 */
  #learnTurnId(session: CodexSession, turn: Turn, turnId: string): void {
    // `turn/start` 的结果可能晚于这个 Codex 回合的通知处理完：回合已经失败并在等满载续跑（`#retryOverloaded` 清掉了
    // turnId、记成 lastTurnId）时，再记回去会让续跑以为已经开了回合而放弃，新回合的通知也被当成别的回合丢掉。
    if (turn.turnId !== undefined || turnId === session.lastTurnId) return;
    turn.turnId = turnId;
    session.hub.emit({ type: 'turn.bound', engineSessionId: session.id, engineTurnId: turnId });
    if (turn.cancelRequested && session.turn === turn) this.#interrupt(session, turn);
  }

  /**
   * 换模型、推理档位（0.9.0，codex-event-mapping.md §4.6）或快速模式（0.148.0）：记在会话上，之后每个 `turn/start` 带 `model` 与 `effort`
   * （Codex 的这两个字段对这个回合及之后都生效）。基础提示词是 `thread/start` 时按原来的模型渲染的，不重渲染。没给档位时
   * `effort` 是 null（不覆盖，沿用 thread 的设置）。权限模式（0.11.0，§4.7）同样记下，下一个 `turn/start` 起按它带。
   */
  async configureSession(
    engineSessionId: string,
    config: {
      modelId: string;
      reasoningEffort?: string;
      fast?: boolean;
      permissionMode?: PermissionMode;
    },
  ): Promise<void> {
    this.#assertUsable();
    const session = this.#session(engineSessionId);
    if (session.parentId !== undefined) {
      throw new AdapterError('invalid_input', '子会话由父 agent 驱动，不能换模型');
    }
    const { model } = this.#route({
      cwd: session.cwd,
      providerId: session.providerId,
      modelId: config.modelId,
    });
    session.model = model;
    session.effort =
      config.reasoningEffort === undefined ? null : toCodexEffort(config.reasoningEffort);
    session.override = { model: model.id, effort: session.effort };
    session.fast = config.fast === true;
    session.permission = config.permissionMode ?? 'on_request';
    // 新的设置要等下一个 turn/start 才交给 thread（0.35.0：Codex 自己开的目标回合沿用 thread 上的）。
    session.settingsSynced = false;
  }

  /**
   * 插话（codex-event-mapping.md §4.5）：`turn/steer`，app-server 接受即返回。插话的 ID 先记下再发请求：它进回合的
   * userMessage 可能早于响应到达。`turn/start` 的结果还没到（没有回合 ID）、取消已开始时不发请求，直接拒绝。
   */
  /**
   * 分出支线（0.17.0，§6.9）：`thread/fork` 创建可恢复的 thread，设置同 `thread/start`（继承的历史里已有主线的说明与额外目录）；
   * 回合进行中时带 `lastTurnId` 只分到最近一个结束的回合。新 thread 登记成会话，再注入边界消息；注入失败时关掉它。
   * 分支（0.38.0，§6.15）：持久化的 thread，不注入边界消息；`lastTurnId` 是从后往前数、跳过进行中的回合之后的第 `dropTurns`
   * 个回合（`thread/turns/list`）；没有要去掉的回合、也没有进行中的回合时不带，分到最后。
   */
  async fork(
    engineSessionId: string,
    config: SessionConfig,
    options: ForkOptions = { kind: 'side' },
  ): Promise<EngineSession> {
    this.#assertUsable();
    const source = this.#openSession(engineSessionId);
    await this.#plugins.sync(config.cwd);
    if (source.parentId !== undefined) throw new AdapterError('invalid_input', '子会话不能分支');
    const running = source.turn !== undefined;
    const side = options.kind === 'side';
    if (side && running && source.lastTurnId === undefined) {
      throw new AdapterError('invalid_input', '还没有结束的回合可以分');
    }
    const { provider, model } = this.#route(config);
    await this.#account?.assertSignedIn();
    this.#assertUsable();
    this.#activating += 1;
    try {
      const lastTurnId = side
        ? running
          ? source.lastTurnId
          : undefined
        : options.dropTurns > 0 || running
          ? await this.#finishedTurnId(engineSessionId, options.dropTurns)
          : undefined;
      const params: ThreadForkParams = {
        threadId: engineSessionId,
        ...(lastTurnId !== undefined && { lastTurnId }),
        cwd: config.cwd,
        ...this.#threadSettings(
          provider,
          model,
          config.reasoningEffort,
          config.appTools,
          config.connectors,
          config.hooks,
          config.disabledHooks,
          config.env,
          config.engineTools,
          config.proactiveSubagents,
        ),
        ephemeral: false,
        excludeTurns: true,
      };
      let response: ThreadForkResponse;
      try {
        response = await this.process.request<ThreadForkResponse>('thread/fork', params);
      } catch (error) {
        throw engineError(error, 'thread/fork', this.#logger);
      }
      const id = response.thread.id;
      await this.#register(
        id,
        config.cwd,
        provider,
        model,
        config.reasoningEffort,
        config.permissionMode,
        config.additionalRoots,
        config.connectors,
        config.engineTools,
        config.fast,
        config,
      );
      if (!side) return engineSession(id, response);
      const inject: ThreadInjectItemsParams = {
        threadId: id,
        items: [
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: SIDE_BOUNDARY_NOTE }],
          },
        ],
      };
      try {
        await this.process.request('thread/inject_items', inject);
      } catch (error) {
        await this.close(id).catch(() => {});
        throw engineError(error, 'thread/inject_items', this.#logger);
      }
      return engineSession(id, response);
    } finally {
      this.#activating -= 1;
    }
  }

  /**
   * 先用 `thread/turns/list` 核对撤回的起点，再通过一次 `thread/revert` 移除整个后缀。
   * Codex 在 app-server 里重载 thread，订阅不变；之后的 `turn/start` 重新带上会话的设置。
   */
  async rewind(
    engineSessionId: string,
    count = 1,
    expectedFirstEngineTurnId?: string,
  ): Promise<void> {
    this.#assertUsable();
    const session = this.#openSession(engineSessionId);
    if (session.parentId !== undefined) throw new AdapterError('invalid_input', '子会话不能撤回');
    if (session.turn !== undefined) throw new AdapterError('session_busy', '回合进行中，不能撤回');
    if (!Number.isSafeInteger(count) || count < 1) {
      throw new AdapterError('invalid_input', 'invalid number of turns to rewind');
    }
    const removed = new Set<string>();
    const beforeTurnId = await this.#finishedTurnId(engineSessionId, count - 1, removed);
    if (expectedFirstEngineTurnId !== undefined && beforeTurnId !== expectedFirstEngineTurnId) {
      throw new AdapterError('invalid_input', 'the native turn history has changed');
    }
    const params: ThreadRevertParams = { threadId: engineSessionId, beforeTurnId };
    try {
      await this.process.request('thread/revert', params);
    } catch (error) {
      throw engineError(error, 'thread/revert', this.#logger);
    }
    for (const [reviewId, denial] of session.mapper.denials) {
      if (typeof denial.event.turn_id === 'string' && removed.has(denial.event.turn_id))
        session.mapper.denials.delete(reviewId);
    }
    session.lastTurnId = undefined;
    session.settingsSynced = false;
  }

  /**
   * thread 里从后往前数的第 `skip` 个结束的回合（0 是最后一个），跳过进行中的。按页翻 `thread/turns/list`（不带 item）；没有这么多
   * 回合时报 `invalid_input`。
   */
  async #finishedTurnId(threadId: string, skip: number, visited?: Set<string>): Promise<string> {
    let remaining = skip;
    let cursor: string | undefined;
    for (;;) {
      const params: ThreadTurnsListParams = {
        threadId,
        sortDirection: 'desc',
        itemsView: 'notLoaded',
        limit: Math.min(skip + 2, 50),
        ...(cursor !== undefined && { cursor }),
      };
      let page: ThreadTurnsListResponse;
      try {
        page = await this.process.request<ThreadTurnsListResponse>('thread/turns/list', params);
      } catch (error) {
        throw engineError(error, 'thread/turns/list', this.#logger);
      }
      for (const turn of page.data) {
        if (turn.status === 'inProgress') continue;
        visited?.add(turn.id);
        if (remaining === 0) return turn.id;
        remaining -= 1;
      }
      if (!page.nextCursor || page.data.length === 0) {
        throw new AdapterError('invalid_input', `thread 里没有第 ${skip + 1} 个结束的回合`);
      }
      cursor = page.nextCursor;
    }
  }

  /** 补一条说明进 thread（0.16.0，§6.8）：`thread/inject_items` 的一条 user 消息，不开回合。 */
  async injectNote(engineSessionId: string, text: string): Promise<void> {
    this.#assertUsable();
    this.#openSession(engineSessionId);
    const params: ThreadInjectItemsParams = {
      threadId: engineSessionId,
      items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
    };
    try {
      await this.process.request('thread/inject_items', params);
    } catch (error) {
      throw new AdapterError(
        'engine_unavailable',
        `thread/inject_items 失败：${error instanceof Error ? error.message : String(error)}`,
        {
          cause: error,
        },
      );
    }
  }

  async steer(engineSessionId: string, steerId: string, input: AgentInput): Promise<void> {
    this.#assertUsable();
    const session = this.#openSession(engineSessionId);
    if (session.parentId !== undefined) {
      throw new AdapterError('invalid_input', '子会话由父 agent 驱动，不能插话');
    }
    if (input.content.length === 0) throw new AdapterError('invalid_input', 'content 不能为空');
    const turn = session.turn;
    if (turn?.turnId === undefined || turn.cancelRequested) {
      throw new AdapterError('steer_rejected', '没有能插话的回合');
    }
    const params: TurnSteerParams = {
      threadId: engineSessionId,
      input: userInput(input),
      expectedTurnId: turn.turnId,
      clientUserMessageId: steerId,
    };
    turn.steers.add(steerId);
    try {
      await this.process.request<TurnSteerResponse>('turn/steer', params);
    } catch (error) {
      turn.steers.delete(steerId);
      const providerFailure = modelProviderFailure(error, this.#logger);
      if (providerFailure !== undefined) throw providerFailure;
      // app-server 的拒绝（没有进行中的回合、回合 ID 不符、review / compact 回合不能插话、输入过大）：Host 改为排队。
      if (error instanceof CodexRpcError) {
        throw new AdapterError('steer_rejected', `turn/steer 被拒：${error.message}`, {
          cause: error,
        });
      }
      throw engineError(error, 'turn/steer', this.#logger);
    }
  }

  /**
   * 回复一个未决审批：`{decision}`，决定就是所选选项的 `optionId`。先移出未决表再回复，同一请求只回复一次。
   * app-server 随后发 `serverRequest/resolved`（已经不在未决表里，忽略）。
   */
  async respondToApproval(
    engineSessionId: string,
    requestId: string,
    decision: ApprovalDecision,
  ): Promise<void> {
    this.#assertUsable();
    const session = this.#session(engineSessionId);
    const pending = session.approvals.get(requestId);
    if (pending === undefined) {
      throw new AdapterError(
        'approval_not_found',
        `引擎会话 ${engineSessionId} 没有未决审批 ${requestId}`,
      );
    }
    const option = pending.info.options.find(
      (candidate) => candidate.optionId === decision.optionId,
    );
    if (option === undefined) {
      throw new AdapterError(
        'invalid_option',
        `审批 ${requestId} 没有选项 ${decision.optionId}（可选：${pending.info.options
          .map((candidate) => candidate.optionId)
          .join('、')}）`,
      );
    }
    session.approvals.delete(requestId);
    this.#approvalsByRpc.delete(pending.rpcId);
    pending.reply(
      pending.respond?.(option.optionId) ??
        ({ decision: option.optionId as ApprovalDecisionValue } satisfies ApprovalResponse),
    );
  }

  async listPendingApprovals(engineSessionId?: string): Promise<PendingApproval[]> {
    this.#assertUsable();
    const sessions =
      engineSessionId === undefined
        ? [...this.#sessions.values()]
        : [this.#sessions.get(engineSessionId)].filter((session) => session !== undefined);
    return sessions.flatMap((session) =>
      [...session.approvals.values()].map(({ info }) => copyApproval(info)),
    );
  }

  /**
   * 发 `turn/interrupt`，等回合结算（Spike 实测 4–7 ms）。未决审批先以 `approval.cancelled`（`turn_cancelled`）结束、
   * 不再回复：app-server 中断回合时自己收回它们（`serverRequest/resolved`，在 `turn/completed` 之后才到）。幂等：
   * 没有回合、会话已关闭或不认识都直接成功。时限内等不到结算时重启进程（卡住的回合随旧进程结束，挂着的会话都以
   * `engine.exited`（`cancel_unconfirmed`）脱开，之后 resume 到新进程上），并报 `cancel_unconfirmed`。
   */
  async cancel(engineSessionId: string, options?: CancelOptions): Promise<void> {
    const session = this.#sessions.get(engineSessionId);
    const turn = session?.turn;
    if (session === undefined || turn === undefined) return;
    let processes: string[] = [];
    if (options?.notifyParent && session.parentId !== undefined) {
      // 0.14.0：用户单独停掉子 agent。Codex 把客户端中断的子 agent 记为 Interrupted、不算结束，父 agent 不会自己知道
      // （codex-event-mapping.md §6.5），子回合结算后往父 thread 补一条说明。
      void turn.done.then(() => this.#tellParentStopped(session));
    }
    if (!turn.cancelRequested) {
      turn.cancelRequested = true;
      this.#endApprovals(session, 'turn_cancelled');
      this.#endQuestions(session, 'turn_cancelled');
      this.#endQuestions(session, 'turn_cancelled');
      // 0.35.0：先暂停进行中的目标，免得 Codex 在回合停下后又开回合接着做（同 Codex 终端界面与 T3 的停止）。
      if (
        session.parentId === undefined &&
        (session.goal?.status === 'active' || turn.goalActivation)
      ) {
        await this.#setThreadGoal(session, { status: 'paused' }).catch((error: unknown) =>
          this.#logger.warn('停止回合时暂停目标失败', {
            engineSessionId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      // 停止时还在跑的命令：中断之后 Codex 留着它们接着跑，回合结算后再结束（#terminateProcesses）。
      processes = session.mapper.runningProcesses();
      // turn/start 的结果还没到时，等它到了再发（send 里）。
      if (turn.turnId !== undefined && session.turn === turn) this.#interrupt(session, turn);
      // 模型满载后等着续跑：不再续跑，回合就此取消。
      if (turn.overload?.timer !== undefined && session.turn === turn) {
        clearTimeout(turn.overload.timer);
        turn.overload.timer = undefined;
        this.#finishTurn(session, turn, {
          type: 'turn.settled',
          engineSessionId: session.id,
          outcome: 'cancelled',
          stopReason: 'interrupted',
        });
      }
    }
    if (!(await settledWithin(turn.done, this.#cancelTimeoutMs))) {
      if (session.turn === turn && this.#disposed === undefined) {
        this.#restartEngine('cancel_unconfirmed').catch((error: unknown) =>
          this.#logger.warn('取消得不到确认，重启 codex-app-server 失败', {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      throw new AdapterError(
        'cancel_unconfirmed',
        `发出 turn/interrupt 后 ${this.#cancelTimeoutMs} ms 内回合没有结算`,
      );
    }
    await this.#terminateProcesses(session, processes);
  }

  /**
   * 结束停止回合时还在跑的命令（`thread/backgroundTerminals/terminate`，实验 API）：Codex 中断回合时不结束 unified exec
   * 进程，不结束的话命令在“已停止”之后照样跑完。只结束这个回合里没跑完的命令，更早的回合留下的后台进程不动。失败只记日志：
   * 进程可能已经自己退出了。Linux 上 Codex 结束得不彻底，结束之后再收拾被过继出去的进程（orphans.ts）。
   */
  async #terminateProcesses(session: CodexSession, processes: readonly string[]): Promise<void> {
    if (processes.length === 0 || this.process.state !== 'ready') return;
    const root = process.platform === 'linux' ? this.process.pid : undefined;
    const before = root === undefined ? undefined : this.#processTree(root);
    await Promise.all(
      processes.map((processId) => {
        const params: ThreadBackgroundTerminalsTerminateParams = {
          threadId: session.id,
          processId,
        };
        return this.process
          .request('thread/backgroundTerminals/terminate', params)
          .catch((error: unknown) =>
            this.#logger.warn('停止回合时结束命令进程失败', {
              engineSessionId: session.id,
              processId,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      }),
    );
    if (root === undefined || before === undefined || before.size === 0) return;
    try {
      const killed = await killOrphans(root, before);
      if (killed.length > 0) {
        this.#logger.info?.('停止回合时结束了 Codex 漏掉的命令进程', {
          engineSessionId: session.id,
          pids: killed,
        });
      }
    } catch (error) {
      this.#logger.warn('停止回合时收拾命令进程失败', {
        engineSessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  #processTree(root: number): Map<number, ProcEntry> | undefined {
    try {
      return descendants(readLinuxProcesses(), root);
    } catch (error) {
      this.#logger.warn('读不到 codex-app-server 的进程树', {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * 关闭会话：有回合时先取消，再 `thread/unsubscribe`。app-server 的语义（thread_processor.rs
   * `thread_unsubscribe_response_inner`）：本连接不再收这个 thread 的通知；thread 没有订阅者且空闲满
   * `thread_unload_delay_secs`（config.ts 写死 1800 s，见那里的说明）后才卸载，磁盘上的 rollout 保留，
   * 之后可以 `thread/resume`。
   */
  async close(engineSessionId: string): Promise<void> {
    this.#assertUsable();
    const session = this.#session(engineSessionId);
    if (session.status === 'closed') return;
    await this.cancel(engineSessionId);
    if (session.status === 'open' && this.process.state === 'ready') {
      try {
        await this.process.request<ThreadUnsubscribeResponse>('thread/unsubscribe', {
          threadId: engineSessionId,
        });
      } catch (error) {
        if (isAdapterError(error, 'disposed')) throw error;
        // 引擎侧已经没有这个 thread 等：不阻止关闭（domain-model.md §4.1 #13）。
        this.#logger.warn('thread/unsubscribe 失败，按已关闭处理', {
          engineSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.#flushPendingUsage(engineSessionId);
    session.status = 'closed';
    this.#endApprovals(session, 'turn_cancelled');
    this.#endQuestions(session, 'turn_cancelled');
    session.turn?.settle();
    session.turn = undefined;
    session.hub.end();
    session.mapper.reset();
    session.collab.clear();
    session.stoppedTurns?.clear();
    this.#sessions.delete(engineSessionId);
    this.#sessions.set(engineSessionId, session);
    this.#trimClosedSessions();
  }

  /**
   * 空闲释放前（Host 的 `holdsIdleWork`）：thread 里还有 unified exec 后台进程（`thread/backgroundTerminals/list`，实验 API）时
   * 不关。关掉的 thread 没有订阅者，空闲满 `thread_unload_delay_secs` 后 app-server 卸载它，后台进程跟着结束。查询失败按没有算。
   */
  async holdsIdleWork(engineSessionId: string): Promise<boolean> {
    const session = this.#sessions.get(engineSessionId);
    if (session?.status !== 'open' || this.process.state !== 'ready') return false;
    try {
      const response = await this.process.request<ThreadBackgroundTerminalsListResponse>(
        'thread/backgroundTerminals/list',
        { threadId: engineSessionId, limit: 1 } satisfies ThreadBackgroundTerminalsListParams,
      );
      return Array.isArray(response?.data) && response.data.length > 0;
    } catch (error) {
      this.#logger.warn('查后台进程失败，按没有处理', {
        engineSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  #trimClosedSessions(): void {
    trimSessionCache(
      this.#sessions,
      (held) =>
        held.status !== 'open' &&
        !held.hub.awaitingFirstSubscriber &&
        ![...this.#sessions.values()].some(
          (child) =>
            child.parentId === held.id &&
            (child.turn !== undefined || child.hub.awaitingFirstSubscriber),
        ),
    );
  }

  #flushPendingUsage(parentId?: string): void {
    const pending = new Map(this.#pendingUsage);
    for (const [thread, observations] of pending) {
      const remaining: RequestObservation[] = [];
      for (const observation of observations) {
        const seen = new Set([thread]);
        let owner = observation.parentThreadId;
        let emitted = false;
        while (owner !== undefined && !seen.has(owner)) {
          seen.add(owner);
          const session = this.#sessions.get(owner);
          if (session?.status === 'open') {
            if (parentId === undefined || owner === parentId) {
              this.#emitGatewayUsage(
                session,
                { ...observation, kind: 'subagent' },
                session.turn?.turnId,
              );
              emitted = true;
              break;
            }
            break;
          }
          owner = session?.parentId ?? pending.get(owner)?.[0]?.parentThreadId;
        }
        if (parentId !== undefined && !emitted) remaining.push(observation);
      }
      if (remaining.length === 0) this.#pendingUsage.delete(thread);
      else this.#pendingUsage.set(thread, remaining);
    }
  }

  /**
   * 删掉 thread（0.43.0，`session.delete`，codex-event-mapping.md §6.16）：`thread/delete` 删掉 rollout 与状态库里的记录，连同它
   * 派出的子 thread。挂着时先关闭；Codex 没有这个 thread（`thread not found`、`no rollout found`）时算成功。
   */
  async deleteSession(engineSessionId: string): Promise<void> {
    this.#assertUsable();
    if (this.#sessions.get(engineSessionId)?.status === 'open') await this.close(engineSessionId);
    await this.#launcher.startProcess(this.process);
    this.#assertUsable();
    const params: ThreadDeleteParams = { threadId: engineSessionId };
    try {
      await this.process.request<ThreadDeleteResponse>('thread/delete', params);
    } catch (error) {
      if (!(error instanceof CodexRpcError && THREAD_GONE.test(error.rpcMessage))) {
        throw engineError(error, 'thread/delete', this.#logger);
      }
    }
    const family = new Set([engineSessionId]);
    for (const parent of family) {
      for (const [id, session] of this.#sessions) {
        if (session.parentId === parent) family.add(id);
      }
      this.#flushPendingUsage(parent);
      this.#sessions.delete(parent);
      this.#launcher.gateway?.forgetThread(parent);
    }
  }

  dispose(): Promise<void> {
    this.#disposed ??= (async () => {
      this.#flushPendingUsage();
      for (const session of this.#sessions.values()) {
        if (session.status === 'open') {
          this.#endApprovals(session, 'disposed');
          this.#endQuestions(session, 'disposed');
        }
        clearTimeout(session.turn?.overload?.timer);
        session.turn?.settle();
        session.turn = undefined;
        session.hub.end();
      }
      this.#sessions.clear();
      this.#unknownThreads.clear();
      this.#approvalsByRpc.clear();
      this.#questionsByRpc.clear();
      for (const collector of this.#titleThreads.values()) {
        collector.fail(new AdapterError('disposed', 'Codex 适配器已释放'));
      }
      this.#titleThreads.clear();
      await this.process.dispose();
      await this.#launcher.closeGateway();
      this.#unobserve();
    })();
    return this.#disposed;
  }

  // ── 会话标题 ───────────────────────────────────────────────────────────────────────────

  /**
   * 用会话的 Provider 与模型生成标题（codex-event-mapping.md §4.4），推理档位取最低。经网关的会话直接经网关请求；
   * `titleVia: 'thread'` 时用 Codex 的临时 thread（不经网关的会话用，R6）。
   */
  async generateTitle(engineSessionId: string, request: TitleRequest): Promise<string> {
    this.#assertUsable();
    const session = this.#openSession(engineSessionId);
    if (this.#options.titleVia === 'thread' || this.#chatgpt) {
      return this.#titleViaThread(session, request);
    }
    const gateway = this.#launcher.gateway;
    if (gateway === undefined) throw new AdapterError('engine_unavailable', '网关没有启动');
    return titleViaGateway(gateway, session.providerId, session.model, request, session.id);
  }

  /** 临时 thread：只读沙箱、审批 `never`、工具关掉，`turn/start` 带 `outputSchema`，取最终的助手消息。 */
  async #titleViaThread(session: CodexSession, request: TitleRequest): Promise<string> {
    const provider = this.#providers.get(session.providerId);
    const gateway = this.#launcher.gateway;
    if (provider === undefined || (gateway === undefined && !this.#chatgpt)) {
      throw new AdapterError(
        'engine_unavailable',
        `生成标题：Provider ${session.providerId} 不可用`,
      );
    }
    this.#activating += 1;
    try {
      const mcpOff = await this.#mcpServersOff(session.cwd);
      let started: ThreadStartResponse;
      try {
        started = await this.process.request<ThreadStartResponse>('thread/start', {
          cwd: session.cwd,
          model: session.model.id,
          modelProvider: this.#chatgpt ? OPENAI_PROVIDER : codexProviderId(provider.id),
          approvalPolicy: 'never',
          sandbox: 'read-only',
          baseInstructions: request.instructions,
          ephemeral: true,
          config: {
            ...(gateway === undefined
              ? {}
              : threadConfig(
                  provider,
                  session.model,
                  gateway.baseURL(provider.id),
                  undefined,
                  this.#options.providerExtra,
                )),
            ...TITLE_THREAD_CONFIG,
            ...mcpOff,
          },
        } satisfies ThreadStartParams);
      } catch (error) {
        throw engineError(error, 'thread/start（生成标题）', this.#logger);
      }
      const threadId = started.thread.id;
      const collector = new TitleCollector(request.onUsage, session.model.id);
      this.#titleThreads.set(threadId, collector);
      const abort = () => collector.fail(new AdapterError('engine_unavailable', '生成标题已取消'));
      request.signal?.addEventListener('abort', abort, { once: true });
      try {
        const effort = lowestEffort(session.model);
        await this.process.request<TurnStartResponse>('turn/start', {
          threadId,
          input: [{ type: 'text', text: request.input, text_elements: [] }],
          outputSchema: request.outputSchema,
          ...(effort !== undefined && { effort }),
        } satisfies TurnStartParams);
        return await collector.done;
      } catch (error) {
        throw engineError(error, 'turn/start（生成标题）', this.#logger);
      } finally {
        request.signal?.removeEventListener('abort', abort);
        this.#titleThreads.delete(threadId);
        await this.process
          .request<ThreadUnsubscribeResponse>('thread/unsubscribe', { threadId })
          .catch(() => {});
      }
    } finally {
      this.#activating -= 1;
    }
  }

  /**
   * 临时 thread 不起 MCP 服务：`config/read` 按 cwd 读出生效的 `mcp_servers`（Wevir 写的、插件的，加上受信任项目自己的
   * `.codex/config.toml`），逐个 `enabled = false`。不关的话每生成一次标题、摘要就起一整套 MCP 进程，退订后还要等
   * `thread_unload_delay_secs` 才随 thread 卸载（rust-v0.165.0 实测）。读不到时照常起，只记日志。
   *
   * 覆盖整张表而不只写 `enabled`：临时 thread 退订后还挂着，之后用户删掉一个全局连接器，`config/mcpServer/reload` 会按
   * 每个已加载 thread 的覆盖重算配置，只剩 `enabled = false` 的残表没有 command/url，整个重载报 `invalid transport`。
   * `config/read` 把没设的字段写成 `null`，原样传回去 Codex 当空字符串解析（`tool_timeout_sec` 报类型错），去掉。
   */
  async #mcpServersOff(cwd: string): Promise<Record<string, unknown>> {
    try {
      const response = await this.process.request<{ config?: { mcp_servers?: unknown } }>(
        'config/read',
        { cwd },
      );
      const servers = response?.config?.mcp_servers;
      if (!isRecord(servers)) return {};
      const off: Record<string, unknown> = {};
      for (const [name, server] of Object.entries(servers)) {
        if (/^[A-Za-z0-9_-]+$/.test(name) && isRecord(server))
          off[`mcp_servers.${name}`] = { ...withoutNulls(server), enabled: false };
      }
      return off;
    } catch (error) {
      this.#logger.warn('读 MCP 服务列表失败，临时 thread 照常起 MCP', {
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }

  // ── Provider ──────────────────────────────────────────────────────────────────────────

  /**
   * 网关处理不了的配置（协议、地址、compat 开关）；模型列表不能为空。ChatGPT 进程只接受 `chatgpt` 这一个 Provider（模型来自
   * Codex，可以为空）。
   */
  validateProvider(provider: ProviderConfig): ProviderIssue[] {
    if (this.#chatgpt) {
      if (provider.kind !== 'chatgpt') {
        return [{ path: ['kind'], message: 'ChatGPT 进程只承载 chatgpt 类的 Provider' }];
      }
      const id = this.#options.account?.providerId ?? CHATGPT_PROVIDER_ID;
      return provider.id === id
        ? []
        : [{ path: ['id'], message: `这个 ChatGPT 进程的 Provider 的 ID 只能是 ${id}` }];
    }
    const issues = validateProvider(provider);
    if (provider.models.length === 0)
      issues.push({ path: ['models'], message: '至少要有一个模型' });
    return issues;
  }

  /**
   * 换上整套 Provider：交给运行中的网关（立即生效，进行中的请求用开始时的配置），记下来供之后的 `thread/start`
   * 与启动用。模型目录变了而进程在运行时，空闲就重启（返回时新进程已就绪），有回合就等最后一个回合结束。
   * 不合法的 Provider 抛 `invalid_input`（Host 应先 `validateProvider`），此时什么都不改。
   */
  async configureProviders(providers: readonly ProviderConfig[]): Promise<void> {
    this.#assertUsable();
    this.#setProviders(providers);
    if (this.#options.gatewayHome === undefined)
      await this.#launcher.home?.configureProviders(providers);
    await this.#applyConfigIfIdle();
  }

  /**
   * provider.test：网关的 `testProvider`，与正式请求同样的处理方式（决策 2.5）。ChatGPT 进程不发模型请求，只看账号有没有
   * 登录。
   */
  async testProvider(provider: ProviderConfig, modelId: string): Promise<ProviderTestResult> {
    if (this.#account !== undefined) {
      const startedAt = performance.now();
      const state = await this.#account.read().catch(() => this.#account?.state);
      if (state?.status === 'signed_in') {
        return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
      }
      return {
        ok: false,
        reason: 'auth',
        error: { category: 'missing_credentials', message: '没有登录 ChatGPT' },
      };
    }
    return testProvider(provider, modelId, {
      ...(this.#options.gateway?.deepseekBaseURL !== undefined && {
        deepseekBaseURL: this.#options.gateway.deepseekBaseURL,
      }),
      ...this.#options.providerTest,
      vertexAuth: this.#launcher.vertexAuth,
    });
  }

  #setProviders(providers: readonly ProviderConfig[]): void {
    for (const provider of providers) {
      const issues = this.validateProvider(provider);
      if (issues.length > 0) {
        throw new AdapterError(
          'invalid_input',
          `Provider ${provider.id}：${issues.map((i) => `${i.path.join('.')}：${i.message}`).join('；')}`,
        );
      }
    }
    // 先渲染一次目录：base.md 渲染失败（变量缺失等）在这里就报出来。
    const next = [...providers];
    if (!this.#chatgpt) renderModelCatalog(next, (vars) => this.#prompt.render(vars));
    this.#providers = new Map(next.map((provider) => [provider.id, provider]));
    this.#launcher.vertexAuth.retain(next);
    this.#launcher.gateway?.setProviders(next);
  }

  /** 运行中的进程用的模型目录过期了：启动之后 Provider 的模型变了。 */
  get #catalogStale(): boolean {
    return (
      this.process.state === 'ready' && this.#launcher.launchedCatalog !== this.#launcher.catalog()
    );
  }

  /** 模型目录过期且空闲（没有回合、没有进行中的 createSession）时重启；有进行中的重启时等它。 */
  async #applyConfigIfIdle(): Promise<void> {
    if (this.#restart !== undefined) return this.#restart;
    if (!this.#catalogStale) return;
    if (this.#busy) return;
    return this.#restartEngine('config_changed');
  }

  get #busy(): boolean {
    return (
      this.#activating > 0 ||
      [...this.#sessions.values()].some((session) => session.turn !== undefined)
    );
  }

  /** 有计划地重启：挂着的会话先全部脱开（发 `engine.exited`），再回收旧进程、启动新进程。 */
  #restartEngine(reason: NonNullable<EngineExitedEvent['reason']>): Promise<void> {
    if (this.#restart !== undefined) return this.#restart;
    this.#detachAll({ exitCode: null, signal: null, reason });
    this.#restart = this.process
      .restart()
      .then(() => {})
      .finally(() => {
        this.#restart = undefined;
      });
    return this.#restart;
  }

  // ── 通知与服务端请求 ───────────────────────────────────────────────────────────────────

  #onNotification(method: string, params: unknown): void {
    this.#plugins.notification(method);
    if (
      method === 'skills/changed' ||
      method === 'mcpServer/startupStatus/updated' ||
      (method === 'mcpServer/event/stream/notification' &&
        isRecord(params) &&
        isRecord(params.notification) &&
        params.notification.method === 'notifications/tools/list_changed')
    ) {
      for (const session of this.#sessions.values()) {
        if (method === 'skills/changed') session.contextSkills = undefined;
        else if (!isRecord(params) || !params.threadId || params.threadId === session.id)
          session.contextMcp = undefined;
      }
    }
    this.#options.onRawNotification?.(method, params);
    const threadId =
      isRecord(params) && typeof params.threadId === 'string' ? params.threadId : undefined;
    if (threadId === undefined) {
      this.#onGlobalNotification(method, params);
      return;
    }
    if (method === 'serverRequest/resolved') {
      this.#onRequestResolved((params as Record<string, unknown>).requestId);
      return;
    }
    const title = this.#titleThreads.get(threadId);
    if (title !== undefined) {
      title.onNotification(method, params);
      return;
    }
    const session = this.#sessions.get(threadId);
    if (session?.status === 'open') {
      this.#deliver(session, method, params);
      return;
    }
    // 没认出来的 thread（多半是还没报出来的子 agent），以及脱开了的子会话（引擎重启后父 agent 可能又用到它）：先存着。
    if (session === undefined || session.parentId !== undefined) {
      this.#holdUnknown(threadId, method, params);
      return;
    }
    if (method !== 'thread/started' && method !== 'thread/status/changed') {
      this.#warnOnce(
        `unknown_thread:${method}`,
        'codex-app-server 的通知属于没有挂着的 thread，丢弃',
        {
          method,
          threadId,
        },
      );
    }
  }

  /** 不属于任何 thread 的通知：告警类写日志，其余（账号、限额、远程控制等）忽略（codex-notes §6.4）。 */
  #onGlobalNotification(method: string, params: unknown): void {
    if (this.#account?.onNotification(method, params)) return;
    if (method === 'warning' || method === 'configWarning' || method === 'deprecationNotice') {
      const text = isRecord(params) && typeof params.message === 'string' ? params.message : '';
      this.#warnOnce(`${method}:${text}`, `codex-app-server ${method}`, {
        params: JSON.stringify(params)?.slice(0, 1000),
      });
    }
  }

  /**
   * 一个服务端请求结束了。Wevir 回复过的（以及回合结束、取消时已经结掉的）不在表里，忽略；仍未决的是 app-server
   * 自己收回的，以 `approval.cancelled`（`turn_ended`）结束、不再回复。
   */
  #onRequestResolved(rpcId: unknown): void {
    if (typeof rpcId !== 'string' && typeof rpcId !== 'number') return;
    const question = this.#questionsByRpc.get(rpcId);
    if (question !== undefined) {
      this.#endQuestion(question.session, question.requestId, 'turn_ended');
      return;
    }
    const entry = this.#approvalsByRpc.get(rpcId);
    if (entry === undefined) return;
    this.#endApproval(entry.session, entry.requestId, 'turn_ended');
  }

  #deliver(session: CodexSession, method: string, params: unknown): void {
    // 子会话的识别与关闭先记下，在这条通知自己的事件之后再报（subagent.* 跟在派出它的工具调用之后）。
    const after = this.#trackCollab(session, method, params);
    this.#deliverMapped(session, method, params);
    for (const run of after) run();
  }

  #deliverMapped(session: CodexSession, method: string, params: unknown): void {
    if (session.parentId !== undefined && this.#childNotification(session, method, params)) return;
    // 会话目标（0.35.0，§6.13）：不属于某个回合。子会话没有目标。
    const goal = goalNotification(method, params);
    if (goal !== undefined) {
      if (session.parentId === undefined) {
        session.goal = goal.goal;
        session.hub.emit({ type: 'goal.updated', engineSessionId: session.id, goal: goal.goal });
      }
      return;
    }
    if (method === 'turn/started' && session.parentId === undefined && session.turn === undefined) {
      this.#engineTurnStarted(session, params);
    }
    const turn = session.turn;
    if (method === 'turn/started' && turn !== undefined) {
      const engineTurnId = notificationTurnId(params);
      if (engineTurnId !== undefined) this.#learnTurnId(session, turn, engineTurnId);
    }
    // 不属于进行中回合的通知（上一个回合迟到的、或根本没有回合）：只保留 engine.raw 与用量（events.ts 的顺序约定）。
    const turnId = notificationTurnId(params);
    // 压缩（0.24.0）的回合 ID 由 app-server 的 `turn/started` 带来；在那之前上一个回合迟到的通知不算它的。
    if (turn?.kind === 'compact' && turn.turnId === undefined && turnId !== undefined) {
      if (method === 'turn/started') this.#learnTurnId(session, turn, turnId);
    }
    const stale =
      turn === undefined ||
      (turnId !== undefined &&
        (turn.turnId !== undefined ? turnId !== turn.turnId : turnId === session.lastTurnId));
    if (stale) {
      // 用量（只更新累计）与 MCP 服务的启动状态（不出事件）交给映射；按设计忽略的（thread 状态等）照样忽略；其余一律原样保留。
      const events =
        method === 'thread/tokenUsage/updated' ||
        method === 'mcpServer/startupStatus/updated' ||
        method === 'warning' ||
        method === 'guardianWarning'
          ? session.mapper.map(method, params, { stale: true })
          : (IGNORED_NOTIFICATIONS as readonly string[]).includes(method)
            ? []
            : [session.mapper.raw(method, params)];
      for (const event of events) session.hub.emit(event);
      return;
    }
    // 插话进了回合：带我们给的 clientId 的 userMessage 完成（codex-event-mapping.md §4.5）。
    const steerId = steeredId(method, params);
    if (steerId !== undefined && turn.steers.delete(steerId)) {
      session.hub.emit({ type: 'turn.steered', engineSessionId: session.id, steerId });
    }
    // 模型满载后等着续跑时 Codex 自己开了回合（进行中的目标）：不再续跑，并进这个回合。
    if (method === 'turn/started' && turn.overload?.timer !== undefined && turnId !== undefined) {
      clearTimeout(turn.overload.timer);
      turn.overload.timer = undefined;
      this.#learnTurnId(session, turn, turnId);
    }
    if (method === 'error' && isRecord(params) && params.willRetry === false) {
      turn.lastErrorInfo = isRecord(params.error) ? params.error.codexErrorInfo : undefined;
    }
    const mapped = session.mapper.map(method, params);
    const requestUsage = !this.#chatgpt || mapped.some((event) => event.type === 'usage.recorded');
    for (const event of mapped) {
      if (event.type === 'turn.failed' && this.#retryOverloaded(session, turn, params, event)) {
        continue;
      }
      if (event.type === 'turn.settled' || event.type === 'turn.failed') {
        // 回合结束时仍未决的审批：app-server 之后才发 serverRequest/resolved，先在终结事件之前结掉。
        this.#endApprovals(session, 'turn_ended');
        this.#endQuestions(session, 'turn_ended');
        this.#finishTurn(session, turn, event);
      } else {
        if (event.type === 'usage.updated' && requestUsage) turn.usage = event;
        if (event.type === 'context.compacted') {
          turn.agentRequest = undefined;
          turn.usage = undefined;
          turn.compactedAt = performance.now();
        }
        if (event.type === 'assistant.message' && session.parentId !== undefined) {
          session.lastAnswer = event.text;
        }
        session.hub.emit(event);
      }
    }
  }

  /**
   * 没有进行中的回合时 Codex 开了回合（0.35.0，§6.13）：目标进行中、thread 空闲时它自己接着做。登记成引擎开始的回合，报
   * `turn.started`（目标进行中时带 `trigger: 'goal'`）；之后的通知照常归它。
   */
  #engineTurnStarted(session: CodexSession, params: unknown): void {
    const turnId = notificationTurnId(params);
    if (turnId === undefined || turnId === session.lastTurnId) return;
    const turn = this.#beginTurn(session, undefined, true);
    turn.turnId = turnId;
    const goal = session.goal?.status === 'active' || session.goal?.status === 'budget_limited';
    session.hub.emit({
      type: 'turn.started',
      engineSessionId: session.id,
      ...(goal && { trigger: 'goal' as const }),
    });
    session.hub.emit({ type: 'turn.bound', engineSessionId: session.id, engineTurnId: turnId });
  }

  /**
   * 会话里的 collabAgentToolCall（codex-notes §2.4，codex-event-mapping.md §6.5）：`receiverThreadIds` 里没认出来的
   * thread 是这个会话的子 agent（`reportsChild`：`agentsStates` 报 notFound 的跳过），`close_agent` 完成时子 agent 被
   * 关掉了。返回要在这条通知自己的事件之后执行的动作。进行中的 item 记下来，按 rootTurnId 认出子 thread 时用。
   */
  #trackCollab(session: CodexSession, method: string, params: unknown): Array<() => void> {
    if (method !== 'item/started' && method !== 'item/completed') return [];
    const item = isRecord(params) ? params.item : undefined;
    if (!isCollabItem(item)) return [];
    if (method === 'item/started' && item.status === 'inProgress')
      session.collab.set(item.id, item);
    else session.collab.delete(item.id);
    const after: Array<() => void> = [];
    for (const childId of collabReceivers(item)) {
      const known = this.#sessions.get(childId);
      if (
        (known === undefined || (known.parentId !== undefined && known.status !== 'open')) &&
        reportsChild(method, item, childId)
      ) {
        after.push(() => this.#adoptChild(session, childId, item));
      } else if (
        method === 'item/completed' &&
        item.tool === 'closeAgent' &&
        item.status === 'completed' &&
        known?.parentId === session.id
      ) {
        after.push(() =>
          session.hub.emit({
            type: 'subagent.updated',
            engineSessionId: session.id,
            childEngineSessionId: childId,
            closed: true,
          }),
        );
      }
    }
    return after;
  }

  /**
   * 认出一个子 agent：登记为子会话（Provider 与父会话相同，模型取 collab item 里的，选不上就用父会话的），在父会话的流里
   * 报 `subagent.started`，把认出之前存下的通知按子会话处理，再去读它的昵称等（`thread/read`，稳定面）。脱开了的子会话
   * 又被用到时同样重新登记。
   */
  #adoptChild(parent: CodexSession, childId: string, item: CollabAgentToolCallItem): void {
    if (parent.status !== 'open' || this.#sessions.get(childId)?.status === 'open') return;
    const provider = this.#providers.get(parent.providerId);
    const requested = nonEmpty(item.model);
    const model =
      (requested === undefined
        ? undefined
        : provider?.models.find((candidate) => candidate.id === requested)) ?? parent.model;
    this.#sessions.set(childId, {
      id: childId,
      cwd: parent.cwd,
      providerId: parent.providerId,
      model,
      // 子 thread 由 Codex 驱动，不经 turn/start；记下父会话的模式与档位只为完整。
      effort: parent.effort,
      fast: parent.fast,
      permission: parent.permission,
      roots: parent.roots,
      readOnly: parent.readOnly,
      connectors: parent.connectors,
      parentId: parent.id,
      status: 'open',
      // Host 收到 subagent.started 才订阅：之前的事件先存着。
      hub: new OutputHub({ bufferUntilSubscribed: true }),
      mapper: new CodexEventMapper(
        childId,
        this.#usageOptions(() => model),
      ),
      approvals: new Map(),
      questions: new Map(),
      collab: new Map(),
    });
    const prompt = item.tool === 'spawnAgent' ? nonEmpty(item.prompt) : undefined;
    const effort = nonEmpty(item.reasoningEffort);
    parent.hub.emit({
      type: 'subagent.started',
      engineSessionId: parent.id,
      childEngineSessionId: childId,
      parentToolCallId: item.id,
      title: subagentTitle({ prompt }),
      ...(prompt !== undefined && { prompt }),
      modelId: requested ?? parent.model.id,
      ...(effort !== undefined && { reasoningEffort: fromCodexEffort(effort) }),
    });
    const held = this.#unknownThreads.get(childId);
    this.#unknownThreads.delete(childId);
    for (const notification of held?.notifications ?? []) {
      this.#onNotification(notification.method, notification.params);
    }
    void this.#describeChild(parent, childId, prompt);
    for (const observation of this.#pendingUsage.get(childId) ?? [])
      this.#gatewayUsage(observation);
    this.#pendingUsage.delete(childId);
  }

  /** 子 agent 晚到的信息：`thread/read`（稳定面）的昵称、角色与 thread 名称 → 父会话流里的 `subagent.updated`。 */
  async #describeChild(
    parent: CodexSession,
    childId: string,
    prompt: string | undefined,
  ): Promise<void> {
    const open = () => this.#sessions.get(parent.id) === parent && parent.status === 'open';
    let read: ThreadReadResponse;
    for (let attempt = 0; ; attempt += 1) {
      try {
        read = await this.process.request<ThreadReadResponse>('thread/read', {
          threadId: childId,
        } satisfies ThreadReadParams);
        break;
      } catch (error) {
        if (
          error instanceof CodexRpcError &&
          error.code === -32603 &&
          attempt < THREAD_READ_RETRIES &&
          open()
        ) {
          await new Promise((resolve) => setTimeout(resolve, THREAD_READ_RETRY_DELAY_MS));
          if (!open()) return;
          continue;
        }
        this.#warnOnce('thread_read', '读子 agent 的 thread 信息失败，昵称与名称从缺', {
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }
    if (!open()) return;
    const nickname = nonEmpty(read.thread.agentNickname);
    const role = nonEmpty(read.thread.agentRole);
    const name = nonEmpty(read.thread.name);
    // 兜底标题的顺序：名称 → 任务描述首行 → 昵称（subagentTitle）。有任务描述时昵称不改标题。
    const title = name ?? (prompt === undefined ? nickname : undefined);
    if (nickname === undefined && role === undefined && title === undefined) return;
    parent.hub.emit({
      type: 'subagent.updated',
      engineSessionId: parent.id,
      childEngineSessionId: childId,
      ...(title !== undefined && { title }),
      ...(nickname !== undefined && { nickname }),
      ...(role !== undefined && { role }),
    });
  }

  /**
   * 子会话自己的几种通知（R4）：`turn/started` 开始一个由引擎发起的回合；回合的第一条通知到来时发 `turn.started`（是
   * userMessage 就把它当输入）；`thread/name/updated` 是新的兜底标题。处理了返回 true。
   */
  #childNotification(session: CodexSession, method: string, params: unknown): boolean {
    if (method === 'turn/started') {
      const turnId = notificationTurnId(params);
      if (turnId === undefined || session.turn !== undefined) {
        session.hub.emit(session.mapper.raw(method, params));
        return true;
      }
      let settle!: () => void;
      const turn = isRecord(params) ? params.turn : undefined;
      const rootTurnId = isRecord(turn) ? nonEmpty(turn.rootTurnId) : undefined;
      session.lastAnswer = undefined;
      session.turn = {
        turnId,
        ...(rootTurnId !== undefined && { rootTurnId }),
        cancelRequested: false,
        steers: new Set(),
        done: new Promise<void>((resolve) => {
          settle = resolve;
        }),
        settle: () => settle(),
      };
      session.mapper.reset();
      session.pendingTurnStart = true;
      return true;
    }
    if (method === 'thread/name/updated') {
      const parent =
        session.parentId === undefined ? undefined : this.#sessions.get(session.parentId);
      const title = isRecord(params) ? nonEmpty(params.threadName) : undefined;
      if (parent?.status === 'open' && title !== undefined) {
        parent.hub.emit({
          type: 'subagent.updated',
          engineSessionId: parent.id,
          childEngineSessionId: session.id,
          title,
        });
      }
      return true;
    }
    if (session.pendingTurnStart) {
      session.pendingTurnStart = false;
      const input =
        method === 'item/started' && isRecord(params) ? userMessageInput(params.item) : undefined;
      session.hub.emit({
        type: 'turn.started',
        engineSessionId: session.id,
        ...(input !== undefined && { input }),
      });
      if (session.turn?.turnId !== undefined)
        session.hub.emit({
          type: 'turn.bound',
          engineSessionId: session.id,
          engineTurnId: session.turn.turnId,
        });
      if (input !== undefined) return true;
    }
    return false;
  }

  /**
   * 还没认出来的 thread 的通知：存着，等父会话里的 collabAgentToolCall 报出它（`#adoptChild` 时补上）。子 thread 的
   * `turn/started` 带 `rootTurnId`：指向某个会话进行中的回合、而那个会话正好有一个进行中的派出类工具调用时，当场认出。
   * 存满或过期就丢掉。
   */
  #holdUnknown(threadId: string, method: string, params: unknown): void {
    const now = Date.now();
    for (const [id, held] of this.#unknownThreads) {
      if (now - held.since <= UNKNOWN_THREAD_TTL_MS) continue;
      this.#unknownThreads.delete(id);
      const methods = [...new Set(held.notifications.map((n) => n.method))].filter(
        (m) => m !== 'thread/started' && m !== 'thread/status/changed',
      );
      if (methods.length > 0) {
        this.#warnOnce('unknown_thread', 'codex-app-server 的通知属于没有认出来的 thread，丢弃', {
          threadId: id,
          methods,
        });
      }
    }
    let held = this.#unknownThreads.get(threadId);
    if (held === undefined) {
      held = { since: now, notifications: [] };
      this.#unknownThreads.set(threadId, held);
    }
    if (held.notifications.length < UNKNOWN_THREAD_BUFFER_LIMIT) {
      held.notifications.push({ method, params });
    } else {
      this.#warnOnce(`unknown_thread_overflow:${threadId}`, '没有认出来的 thread 通知太多，丢弃', {
        threadId,
      });
    }
    if (method === 'turn/started') this.#adoptByRootTurn(threadId, params);
  }

  #adoptByRootTurn(threadId: string, params: unknown): void {
    const turn = isRecord(params) ? params.turn : undefined;
    const rootTurnId = isRecord(turn) ? nonEmpty(turn.rootTurnId) : undefined;
    if (rootTurnId === undefined) return;
    for (const session of this.#sessions.values()) {
      if (session.status !== 'open' || session.turn?.turnId !== rootTurnId) continue;
      const starting = [...session.collab.values()].filter((item) =>
        CHILD_STARTING_TOOLS.has(item.tool),
      );
      const [item] = starting;
      if (starting.length === 1 && item !== undefined) this.#adoptChild(session, threadId, item);
      return;
    }
  }

  /**
   * 服务端请求（codex-event-mapping.md §6.6）。命令与补丁的审批属于进行中的回合时上报为 `approval.requested`，
   * 等 `respondToApproval`；回合已开始取消时随即结掉。子会话的审批同样处理。没有挂着的 thread、不属于进行中回合的
   * 审批回复 `decline`；`request_user_input`（U11）另见 `#onUserInputRequest`；其余请求（MCP 等）回复“不支持”。
   */
  #onServerRequest(request: CodexServerRequest): Promise<unknown> {
    this.#options.onRawServerRequest?.(request);
    if (request.method === REQUEST_USER_INPUT) return this.#onUserInputRequest(request);
    if (request.method === MCP_ELICITATION_REQUEST) return this.#onMcpApproval(request);
    if (!(APPROVAL_REQUESTS as readonly string[]).includes(request.method)) {
      return Promise.reject(
        Object.assign(new Error(`Wevir 不支持 ${request.method}`), { code: METHOD_NOT_FOUND }),
      );
    }
    const method = request.method as ApprovalRequestMethod;
    const params = request.params as
      | CommandExecutionRequestApprovalParams
      | FileChangeRequestApprovalParams;
    const command =
      isRecord(params) && method === 'item/commandExecution/requestApproval'
        ? (params as CommandExecutionRequestApprovalParams)
        : undefined;
    const choices = command && commandApprovalChoices(command.availableDecisions);
    const decline = () => {
      if (!choices || choices.has('decline')) return Promise.resolve({ decision: 'decline' });
      if (choices.has('cancel')) return Promise.resolve({ decision: 'cancel' });
      return Promise.reject(new Error('Codex offered no supported rejection'));
    };
    if (
      !isRecord(params) ||
      typeof params.threadId !== 'string' ||
      typeof params.itemId !== 'string'
    ) {
      this.#warnOnce(`approval_shape:${method}`, 'Codex 的审批请求缺少字段，拒绝', { method });
      return decline();
    }
    // 子会话（子 agent 的 thread）的审批与普通会话一样上报，属于子会话（R4，domain-model §5 第 8 条）。
    const session = this.#sessions.get(params.threadId);
    if (session?.status !== 'open') {
      this.#warnOnce(`unknown_approval:${method}`, '审批请求属于没有挂着的 thread，拒绝', {
        method,
        threadId: params.threadId,
      });
      return decline();
    }
    if (method === 'item/fileChange/requestApproval' && session.readOnly) {
      this.#warnOnce('role_read_only', '角色不许改文件，拒绝改文件的审批', {
        engineSessionId: session.id,
      });
      return decline();
    }
    const turn = session.turn;
    if (turn === undefined || (turn.turnId !== undefined && params.turnId !== turn.turnId)) {
      this.#logger.warn('审批请求不属于进行中的回合，拒绝', {
        engineSessionId: session.id,
        turnId: params.turnId,
      });
      return decline();
    }
    if (choices?.size === 0)
      return Promise.reject(new Error('Codex offered no supported approval decision'));
    for (const event of session.mapper.approvalPrelude(method, params)) session.hub.emit(event);
    this.#nextApproval += 1;
    const info: PendingApproval = {
      engineSessionId: session.id,
      requestId: `codex-${this.#nextApproval}`,
      toolCallId: params.itemId,
      options: choices
        ? [...choices.values()].map(({ option }) => option)
        : FILE_CHANGE_APPROVAL_OPTIONS.map((option) => ({ ...option })),
      // 沙箱重试与初次审批共用 itemId。带独立回调 ID 的命令不能沿用 Host 的自动批准或前缀规则。
      ...((command?.kind === 'humanCommand' ||
        (command?.kind === 'command' && command.approvalId != null)) && { humanOnly: true }),
    };
    const amendment = (params as CommandExecutionRequestApprovalParams).proposedExecpolicyAmendment;
    if (
      method === 'item/commandExecution/requestApproval' &&
      Array.isArray(amendment) &&
      amendment.length > 0 &&
      amendment.every((token) => typeof token === 'string')
    ) {
      info.proposedPrefix = [...amendment];
    }
    return new Promise<unknown>((reply) => {
      session.approvals.set(info.requestId, {
        info,
        rpcId: request.id,
        reply,
        ...(choices && { respond: (id: string) => ({ decision: choices.get(id)?.decision }) }),
      });
      this.#approvalsByRpc.set(request.id, { session, requestId: info.requestId });
      session.hub.emit({ type: 'approval.requested', ...copyApproval(info) });
      // 取消开始之后才到的请求：照常上报，随即结掉；app-server 中断回合时自己收回它。
      if (turn.cancelRequested) this.#endApproval(session, info.requestId, 'turn_cancelled');
    });
  }

  /** 这个 thread（子 agent 的看它的父会话）挂着这个项目连接器（0.74.0）。 */
  #threadConnector(threadId: string, name: string): boolean {
    const session = this.#sessions.get(threadId);
    if (session === undefined) return false;
    if (session.connectors.has(name)) return true;
    return session.parentId !== undefined && this.#threadConnector(session.parentId, name);
  }

  /**
   * 批准一次应用级工具的调用（0.30.0，codex-event-mapping.md §6.11）：`mcpServer/elicitation/request` 里 `wevir` 服务的
   * `mcp_tool_call` 批准，0.41.0 起也包括 Host 启用的用户连接器。属于挂着的会话进行中的回合时上报为 `approval.requested`，
   * 选项只有允许与拒绝。表单与链接类的 elicitation 见 `#onElicitation`，别的一律 `decline`。
   */
  #onMcpApproval(request: CodexServerRequest): Promise<unknown> {
    const params = request.params as McpServerElicitationRequestParams;
    const decline = Promise.resolve({ action: 'decline' } satisfies McpServerElicitationResponse);
    const meta = isRecord(params) && isRecord(params._meta) ? params._meta : undefined;
    if (
      isRecord(params) &&
      meta?.codex_approval_kind !== MCP_TOOL_APPROVAL_KIND &&
      (params.mode === 'form' || params.mode === 'url')
    ) {
      return this.#onElicitation(request);
    }
    if (
      !isRecord(params) ||
      typeof params.threadId !== 'string' ||
      typeof params.serverName !== 'string' ||
      (params.serverName !== APP_TOOLS_SERVER &&
        params.serverName !== APP_TOOLS_MORE_SERVER &&
        !this.#plugins.hasConnector(params.serverName) &&
        !this.#threadConnector(params.threadId, params.serverName)) ||
      meta?.codex_approval_kind !== MCP_TOOL_APPROVAL_KIND
    ) {
      this.#warnOnce('mcp_elicitation', 'Codex 的 MCP 确认不是应用级工具的批准，拒绝', {
        serverName: isRecord(params) ? params.serverName : undefined,
      });
      return decline;
    }
    const session = this.#sessions.get(params.threadId);
    const turn = session?.status === 'open' ? session.turn : undefined;
    if (
      session === undefined ||
      turn === undefined ||
      (turn.turnId !== undefined &&
        typeof params.turnId === 'string' &&
        params.turnId !== turn.turnId)
    ) {
      this.#logger.warn('应用级工具的批准不属于进行中的回合，拒绝', { threadId: params.threadId });
      return decline;
    }
    this.#nextApproval += 1;
    const info: PendingApproval = {
      engineSessionId: session.id,
      requestId: `codex-${this.#nextApproval}`,
      toolCallId:
        session.mapper.openMcpCall(params.serverName) ?? `mcp-approval-${this.#nextApproval}`,
      options: MCP_TOOL_APPROVAL_OPTIONS.map((option) => ({ ...option })),
    };
    return new Promise<unknown>((reply) => {
      session.approvals.set(info.requestId, {
        info,
        rpcId: request.id,
        reply,
        respond: (optionId) =>
          optionId === 'accept'
            ? ({ action: 'accept', content: {} } satisfies McpServerElicitationResponse)
            : ({ action: 'decline' } satisfies McpServerElicitationResponse),
      });
      this.#approvalsByRpc.set(request.id, { session, requestId: info.requestId });
      session.hub.emit({ type: 'approval.requested', ...copyApproval(info) });
      if (turn.cancelRequested) this.#endApproval(session, info.requestId, 'turn_cancelled');
    });
  }

  /**
   * MCP 服务向用户要输入（codex-event-mapping.md §6.20）：不是工具批准的 `mcpServer/elicitation/request`，来自用户接入的连接器
   * （Host 代理的远程连接器也一样，代理只转发）。属于挂着的会话进行中的回合时，表单换成 `question.requested`，链接换成一次
   * “打开链接”的审批（先报一个 `MCP_URL_ELICITATION_TOOL` 的工具调用，`@wevir/runtime-adapter` 的 mcp-elicitation.ts）；否则、
   * 表单字段认不出或地址不是 http(s) 时回 `decline`。
   */
  #onElicitation(request: CodexServerRequest): Promise<unknown> {
    const params = request.params as McpServerElicitationRequestParams;
    const decline = Promise.resolve({ action: 'decline' } satisfies McpServerElicitationResponse);
    const session = this.#sessions.get(params.threadId);
    const turn = session?.status === 'open' ? session.turn : undefined;
    if (
      session === undefined ||
      turn === undefined ||
      turn.cancelRequested ||
      typeof params.serverName !== 'string' ||
      (turn.turnId !== undefined &&
        typeof params.turnId === 'string' &&
        params.turnId !== turn.turnId)
    ) {
      this.#logger.warn('MCP 的 elicitation 不属于进行中的回合，拒绝', {
        threadId: params.threadId,
      });
      return decline;
    }
    const message = typeof params.message === 'string' ? params.message : '';
    if (params.mode === 'form') {
      const questions = elicitationQuestions(message, params.requestedSchema);
      if (questions === undefined) {
        this.#warnOnce('elicitation_form', 'MCP 的表单字段认不出，拒绝', {
          serverName: params.serverName,
        });
        return decline;
      }
      this.#nextQuestion += 1;
      const requestId = `codex-q-${this.#nextQuestion}`;
      const toolCallId = session.mapper.openMcpCall(params.serverName);
      return new Promise<unknown>((reply) => {
        session.questions.set(requestId, {
          rpcId: request.id,
          reply,
          respond: (answers) =>
            ({
              content: null,
              ...elicitationResult(message, params.requestedSchema, answers),
            }) satisfies McpServerElicitationResponse,
        });
        this.#questionsByRpc.set(request.id, { session, requestId });
        session.hub.emit({
          type: 'question.requested',
          engineSessionId: session.id,
          requestId,
          ...(toolCallId !== undefined && { toolCallId }),
          questions,
        });
      });
    }
    const url = elicitationUrl(params.url);
    if (url === undefined) {
      this.#warnOnce('elicitation_url', 'MCP 要打开的不是 http(s) 地址，拒绝', {
        serverName: params.serverName,
      });
      return decline;
    }
    this.#nextApproval += 1;
    const toolCallId = `mcp-elicitation-${this.#nextApproval}`;
    session.hub.emit({
      type: 'tool.started',
      engineSessionId: session.id,
      toolCallId,
      toolName: MCP_URL_ELICITATION_TOOL,
      display: elicitationUrlDisplay(params.serverName, url),
      input: { server: params.serverName, message, url },
    });
    const info: PendingApproval = {
      engineSessionId: session.id,
      requestId: `codex-${this.#nextApproval}`,
      toolCallId,
      options: URL_ELICITATION_OPTIONS.map((option) => ({ ...option })),
    };
    return new Promise<unknown>((reply) => {
      session.approvals.set(info.requestId, {
        info,
        rpcId: request.id,
        reply,
        respond: (optionId) => {
          const accepted = optionId === 'accept';
          session.hub.emit({
            type: 'tool.finished',
            engineSessionId: session.id,
            toolCallId,
            status: accepted ? 'completed' : 'failed',
          });
          return {
            action: accepted ? 'accept' : 'decline',
            content: null,
          } satisfies McpServerElicitationResponse;
        },
      });
      this.#approvalsByRpc.set(request.id, { session, requestId: info.requestId });
      session.hub.emit({ type: 'approval.requested', ...copyApproval(info) });
    });
  }

  /**
   * 模型用 `request_user_input` 向用户提问（0.10.0，codex-event-mapping.md §6.6）：属于挂着的会话进行中的回合时上报为
   * `question.requested`，等 `respondToQuestion`；否则回复空的回答（Codex 当作没有回答，模型自己往下做）。
   */
  #onUserInputRequest(request: CodexServerRequest): Promise<unknown> {
    const params = request.params as ToolRequestUserInputParams;
    const empty = Promise.resolve({ answers: {} } satisfies ToolRequestUserInputResponse);
    if (
      !isRecord(params) ||
      typeof params.threadId !== 'string' ||
      !Array.isArray(params.questions)
    ) {
      this.#warnOnce('question_shape', 'Codex 的提问缺少字段，回空回答', {});
      return empty;
    }
    const session = this.#sessions.get(params.threadId);
    const turn = session?.turn;
    if (session?.status !== 'open' || turn === undefined || turn.cancelRequested) {
      this.#logger.warn('提问不属于进行中的回合，回空回答', { threadId: params.threadId });
      return empty;
    }
    this.#nextQuestion += 1;
    const requestId = `codex-q-${this.#nextQuestion}`;
    return new Promise<unknown>((reply) => {
      session.questions.set(requestId, { rpcId: request.id, reply });
      this.#questionsByRpc.set(request.id, { session, requestId });
      session.hub.emit({
        type: 'question.requested',
        engineSessionId: session.id,
        requestId,
        ...(typeof params.itemId === 'string' && { toolCallId: params.itemId }),
        questions: params.questions.map((question) => ({
          id: question.id,
          ...(question.header && { header: question.header }),
          question: question.question,
          options: (question.options ?? []).map((option) => ({
            label: option.label,
            ...(option.description && { description: option.description }),
          })),
          ...(question.isOther && { allowOther: true }),
          ...(question.isSecret && { secret: true }),
        })),
      });
    });
  }

  /** 不挂起回合的提问的回答（0.156.0）：写成 Codex 的回复信封，Host 作为用户消息发出。 */
  formatAsyncAnswer(
    _engineSessionId: string,
    questions: UserQuestion[],
    answers: Record<string, string[]>,
  ): string {
    return asyncAnswerText(questions, answers);
  }

  /** 回答一组提问（0.10.0）：回 app-server `{answers}`，回合接着做。 */
  async respondToQuestion(
    engineSessionId: string,
    requestId: string,
    answers: Record<string, string[]>,
  ): Promise<void> {
    this.#assertUsable();
    const session = this.#session(engineSessionId);
    const pending = session.questions.get(requestId);
    if (pending === undefined) {
      throw new AdapterError('question_not_found', `没有未答的提问 ${requestId}`);
    }
    session.questions.delete(requestId);
    this.#questionsByRpc.delete(pending.rpcId);
    pending.reply(
      pending.respond?.(answers) ??
        ({
          answers: Object.fromEntries(
            Object.entries(answers).map(([id, list]) => [id, { answers: list }]),
          ),
        } satisfies ToolRequestUserInputResponse),
    );
  }

  /** 结掉一个未答的提问：不再回复 app-server，发 `question.cancelled`。 */
  #endQuestion(
    session: CodexSession,
    requestId: string,
    reason: ApprovalCancelledEvent['reason'],
  ): void {
    const pending = session.questions.get(requestId);
    if (pending === undefined) return;
    session.questions.delete(requestId);
    this.#questionsByRpc.delete(pending.rpcId);
    pending.reply(NO_REPLY);
    session.hub.emit({
      type: 'question.cancelled',
      engineSessionId: session.id,
      requestId,
      reason,
    });
  }

  #endQuestions(session: CodexSession, reason: ApprovalCancelledEvent['reason']): void {
    for (const requestId of [...session.questions.keys()]) {
      this.#endQuestion(session, requestId, reason);
    }
  }

  /** 结掉一个未决审批：不再回复 app-server（它已收回，或回合已中断、进程已退出），发 `approval.cancelled`。 */
  #endApproval(
    session: CodexSession,
    requestId: string,
    reason: ApprovalCancelledEvent['reason'],
  ): void {
    const pending = session.approvals.get(requestId);
    if (pending === undefined) return;
    session.approvals.delete(requestId);
    this.#approvalsByRpc.delete(pending.rpcId);
    pending.reply(NO_REPLY);
    session.hub.emit({
      type: 'approval.cancelled',
      engineSessionId: session.id,
      requestId,
      reason,
    });
  }

  #endApprovals(session: CodexSession, reason: ApprovalCancelledEvent['reason']): void {
    for (const requestId of [...session.approvals.keys()]) {
      this.#endApproval(session, requestId, reason);
    }
  }

  #tellParentStopped(child: CodexSession): void {
    const parent = child.parentId === undefined ? undefined : this.#sessions.get(child.parentId);
    if (parent === undefined || parent.status !== 'open' || this.#disposed !== undefined) return;
    const params: ThreadInjectItemsParams = {
      threadId: parent.id,
      items: [
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: subagentStoppedNote(child.id) }],
        },
      ],
    };
    this.process.request('thread/inject_items', params).catch((error: unknown) =>
      this.#logger.warn('thread/inject_items 失败（告诉父 agent 子 agent 被停止）', {
        engineSessionId: parent.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  #interrupt(session: CodexSession, turn: Turn): void {
    if (turn.turnId === undefined) return;
    const params: TurnInterruptParams = { threadId: session.id, turnId: turn.turnId };
    this.process.request('turn/interrupt', params).catch((error: unknown) =>
      this.#logger.warn('turn/interrupt 失败', {
        engineSessionId: session.id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  /** 回合结算之后：等回合结束的配置重启（configureProviders 时有回合在跑）。 */
  #afterTurn(): void {
    if (!this.#catalogStale || this.#busy) return;
    this.#applyConfigIfIdle().catch((error: unknown) =>
      this.#logger.warn('为应用新的 Provider 配置重启 codex-app-server 失败', {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  #onExit(exit: CodexExit): void {
    this.#account?.onExit();
    this.#detachAll({
      exitCode: exit.exitCode,
      signal: exit.signal,
      ...(exit.stderrTail !== '' && { stderrTail: exit.stderrTail.slice(-4000) }),
    });
  }

  /**
   * 挂着的会话全部脱开：未决审批以 `approval.cancelled`（`engine_exited`）结束，丢下进行中的回合，发
   * `engine.exited`（该会话订阅的最后一个事件）。生成标题的临时 thread 随进程一起没了。
   */
  #detachAll(exit: Omit<EngineExitedEvent, 'type' | 'engineSessionId'>): void {
    this.#flushPendingUsage();
    for (const session of this.#sessions.values()) {
      if (session.status !== 'open') continue;
      this.#endApprovals(session, 'engine_exited');
      this.#endQuestions(session, 'engine_exited');
      session.status = 'detached';
      clearTimeout(session.turn?.overload?.timer);
      session.turn?.settle();
      session.turn = undefined;
      session.hub.emit({ type: 'engine.exited', engineSessionId: session.id, ...exit });
      session.hub.end();
    }
    this.#unknownThreads.clear();
    this.#approvalsByRpc.clear();
    this.#questionsByRpc.clear();
    for (const collector of this.#titleThreads.values()) {
      collector.fail(new AdapterError('engine_unavailable', 'codex-app-server 已退出或正在重启'));
    }
    this.#titleThreads.clear();
    this.#trimClosedSessions();
  }

  // ── 内部 ─────────────────────────────────────────────────────────────────────────────

  /** 会话的 Provider 与模型；选不上报 `invalid_input`（与 dsh 选不上路由时相同）。 */
  #route(config: SessionConfig): { provider: ProviderConfig; model: ProviderModelConfig } {
    const provider = this.#providers.get(config.providerId);
    if (provider === undefined) {
      throw new AdapterError(
        'invalid_input',
        `Codex 没有 Provider ${config.providerId}（Provider 配置里有没有它？）`,
      );
    }
    const model =
      provider.models.find((candidate) => candidate.id === config.modelId) ??
      // ChatGPT 的模型列表随账号变化，Host 存的可能过期：不在列表里的照样交给 Codex，由它判断。
      (this.#chatgpt ? { id: config.modelId } : undefined);
    if (model === undefined) {
      throw new AdapterError(
        'invalid_input',
        `Provider ${config.providerId} 没有模型 ${config.modelId}`,
      );
    }
    return { provider, model };
  }

  /**
   * `thread/start`、`thread/resume` 与 `thread/fork` 共用的设置：模型、Provider、审批与沙箱、基础提示词、配置覆盖（含这个会话的
   * 应用级工具，0.30.0）。
   */
  #threadSettings(
    provider: ProviderConfig,
    model: ProviderModelConfig,
    reasoningEffort: string | undefined,
    appTools: AppToolsEndpoint | undefined,
    connectors: SessionConfig['connectors'],
    hooks: SessionConfig['hooks'],
    disabledHooks: SessionConfig['disabledHooks'],
    env: SessionConfig['env'],
    engineTools: SessionConfig['engineTools'],
    proactiveSubagents?: boolean,
  ): Omit<ThreadStartParams, 'cwd'> {
    // 角色关掉的引擎工具（roles.ts）：命令关 shell，改文件用只读沙箱（`turn/start` 每回合也带，见 `permissionSettings`），联网关
    // Codex 的搜索与 Wevir 的联网工具。读文件关不掉（shell 能读），靠说明。
    const denied = new Set(engineTools?.denied ?? []);
    const sandbox = denied.has('edit') ? 'read-only' : 'workspace-write';
    // 项目的连接器（0.74.0）只挂在这个 thread 上（`mcp_servers.<名字>` 的覆盖），全局的在 config.toml 里。
    const projectTools =
      connectors === undefined || connectors.length === 0
        ? {}
        : threadConnectorsConfig(connectors, (value) => this.#logger.addSecret?.(value));
    const tools = {
      ...projectTools,
      ...(appTools === undefined ? {} : appToolsConfig(appTools)),
      // 护栏（codex-event-mapping.md §6.17）：Host 给的 hooks 连同信任散列挂在这个 thread 的 SessionFlags 层。
      ...hooksThreadConfig(hooks ?? [], disabledHooks),
      // 环境的变量（0.130.0）：只给这个 thread 里模型跑的命令。
      ...sessionEnvConfig(env, (value) => this.#logger.addSecret?.(value)),
      ...(denied.has('shell') && {
        'features.shell_tool': false,
        'features.unified_exec': false,
      }),
      ...(denied.has('web') && { web_search: 'disabled' }),
      // 主动派子智能体：换掉 spawn_agent 说明里“用户明确要求才派”的限制（做法见开发者说明）。
      ...(proactiveSubagents === true && proactiveSubagentsConfig()),
    };
    if (this.#chatgpt) {
      // ChatGPT 登录的 OpenAI 模型用 Codex 内置的、按模型调好的提示词（补记 2），不覆盖 baseInstructions。
      return {
        model: model.id,
        modelProvider: OPENAI_PROVIDER,
        approvalPolicy: 'on-request',
        sandbox,
        config: {
          ...chatgptThreadConfig(
            reasoningEffort,
            this.#options.webTool?.state(),
            this.#launcher.webRegistered,
            model.contextWindow ?? 500_000,
          ),
          ...tools,
        },
      };
    }
    const gateway = this.#launcher.gateway;
    if (gateway === undefined) throw new AdapterError('engine_unavailable', '网关没有启动');
    return {
      model: model.id,
      modelProvider: codexProviderId(provider.id),
      approvalPolicy: 'on-request',
      sandbox,
      // 经网关的第三方模型用 Wevir 的 base.md（补记 2），按会话的 Provider 与模型渲染；模型目录里同名模型只有一条，
      // 这里覆盖保证显示名是这个 Provider 的。ChatGPT 登录的 OpenAI 模型（R6）不覆盖。
      baseInstructions: this.#prompt.render(basePromptVars(provider, model)),
      config: {
        ...threadConfig(
          provider,
          model,
          gateway.baseURL(provider.id),
          reasoningEffort,
          this.#options.providerExtra,
          this.#prompt.compact(),
        ),
        ...tools,
        // 联网工具（0.34.0）：按这一刻的设置登记（关着不起，没配搜索的 Key 只有抓取）。
        ...(this.#launcher.webRegistered &&
          this.#options.webTool !== undefined &&
          (denied.has('web')
            ? webToolThreadConfig({ ...this.#options.webTool.state(), enabled: false })
            : webToolThreadConfig(this.#options.webTool.state()))),
      },
    };
  }

  async #register(
    id: string,
    cwd: string,
    provider: ProviderConfig,
    model: ProviderModelConfig,
    reasoningEffort: string | undefined,
    permission: PermissionMode = 'on_request',
    roots: readonly string[] = [],
    connectors: SessionConfig['connectors'] = [],
    engineTools?: SessionConfig['engineTools'],
    fast?: boolean,
    resumeConfig?: SessionConfig,
  ): Promise<void> {
    // thread/start 结果到达之前这个 thread 的通知（状态变化）没人认领，不需要补。
    this.#unknownThreads.delete(id);
    const files = await projectInstructionFiles(cwd, 'codex');
    const developer =
      resumeConfig && threadDeveloperInstructions(resumeConfig, this.#prompt).developerInstructions;
    this.#sessions.set(id, {
      id,
      cwd,
      connectors: new Set(connectors.filter((item) => item.enabled).map((item) => item.name)),
      providerId: provider.id,
      model,
      resumeConfig,
      files,
      ...(this.#chatgpt && {
        instructionSupply: [
          ...instructionParts(developer ?? '', 'System prompt'),
          ...files.map((file) => contextPart('Memory files', file.text, file.name)),
        ],
      }),
      ...(this.#chatgpt && { appliedContextWindow: model.contextWindow ?? 500_000 }),
      effort: reasoningEffort === undefined ? null : toCodexEffort(reasoningEffort),
      fast: fast === true,
      permission,
      roots,
      readOnly: engineTools?.denied.includes('edit') === true,
      status: 'open',
      hub: new OutputHub(),
      // 换了模型（0.9.0）后用新模型的上下文大小。
      mapper: new CodexEventMapper(
        id,
        this.#usageOptions(() => this.#sessions.get(id)?.model ?? model),
      ),
      approvals: new Map(),
      questions: new Map(),
      collab: new Map(),
    });
  }

  /**
   * 用量的上下文大小与自动压缩阈值（0.29.0）：经网关的模型照交给 Codex 的（`contextWindowOf`，没填按默认值）；ChatGPT
   * 登录的模型在 Codex 自己的目录里，大小取 Codex 报的，阈值不报。
   */
  #gatewayUsage(observation: RequestObservation): void {
    if (this.#disposed !== undefined) return;
    const threadId = observation.threadId;
    if (threadId === undefined) {
      this.#logger.warn('gateway usage has no session');
      return;
    }
    const session = this.#sessions.get(threadId);
    if (session === undefined) {
      if (observation.kind !== 'subagent' && observation.parentThreadId === undefined) {
        this.#logger.warn('gateway usage has no matching session');
        return;
      }
      const held = this.#pendingUsage.get(threadId) ?? [];
      held.push(observation);
      this.#pendingUsage.set(threadId, held);
      return;
    }
    const turn = session.turn ?? session.lastMeasuredTurn;
    if (
      turn &&
      session.parentId === undefined &&
      observation.kind === 'agent' &&
      observation.contextParts &&
      observation.turnId &&
      (!turn.turnId || turn.turnId === observation.turnId) &&
      (observation.startedAt ?? 0) >=
        Math.max(
          turn.compactedAt ?? 0,
          turn.agentRequest?.startedAt ?? 0,
          turn.turnId ? 0 : (turn.openedAt ?? 0),
        )
    ) {
      turn.agentRequest = observation;
      if (turn === session.lastMeasuredTurn) this.#publishContext(session, turn);
    }
    this.#emitGatewayUsage(session, observation, observation.turnId);
  }

  #publishContext(session: CodexSession, turn: Turn): void {
    const last = turn.usage;
    if (session.parentId || !last || turn.kind === 'compact') return;
    const request = turn.agentRequest;
    if (!this.#chatgpt && (!request?.usage || !request.contextParts)) return;
    const config = session.resumeConfig;
    const search = request?.toolSearch === true;
    const model = session.modelSupply?.value;
    const catalog = session.catalog ?? [];
    const skills = session.skills ?? [];
    const supplied = codexTools(config, catalog, request ? search : model === true);
    if (request?.contextParts && request.usage) {
      const u = request.usage;
      const usage = {
        ...last,
        contextUsed: u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens,
      };
      const parts = search
        ? [...request.contextParts, ...gatewayDeferred(request.contextParts, supplied)]
        : request.contextParts;
      session.hub.emit({ ...usage, breakdown: measureContext(parts, usage, 'exact-split') });
    } else if (this.#chatgpt) {
      const parts = [...supplied, ...skills, ...(session.instructionSupply ?? [])];
      session.hub.emit({ ...last, breakdown: measureContext(parts, last, 'estimate') });
    }
  }

  #emitGatewayUsage(
    session: CodexSession,
    observation: RequestObservation,
    engineTurnId: string | undefined,
  ): void {
    session.hub.emit({
      type: 'usage.recorded',
      engineSessionId: session.id,
      requestId: observation.requestId,
      providerId: observation.providerId,
      model: observation.model,
      kind: observation.kind,
      origin: 'gateway',
      granularity: 'request',
      engineTurnId: observation.kind === 'auxiliary' ? null : (engineTurnId ?? null),
      usageReported: observation.usage !== undefined,
      outcome: observation.outcome,
      supply: observation.supply,
      inputTokens: 0,
      outputTokens: 0,
      ...observation.usage,
      durationMs: observation.durationMs,
      ...(observation.firstTokenMs !== undefined && { firstTokenMs: observation.firstTokenMs }),
    });
  }

  #usageOptions(model: () => ProviderModelConfig): CodexEventMapperOptions {
    // 每次请求的用量记会话当前的模型（0.62.0）。
    if (this.#chatgpt) {
      const timeZone = (this.#options.parentEnv ?? process.env).TZ;
      return {
        model: () => model().id,
        subscription: true,
        ...(timeZone !== undefined && { timeZone }),
      };
    }
    return {
      gatewayUsage: true,
      contextSize: () => contextWindowOf(model()),
      autoCompactAt: () => autoCompactLimit(model()),
      model: () => model().id,
    };
  }

  #session(engineSessionId: string): CodexSession {
    const session = this.#sessions.get(engineSessionId);
    if (session === undefined) {
      throw new AdapterError('session_not_found', `不认识的引擎会话 ${engineSessionId}`);
    }
    return session;
  }

  #openSession(engineSessionId: string): CodexSession {
    const session = this.#session(engineSessionId);
    if (session.status !== 'open') {
      throw new AdapterError(
        'session_closed',
        `引擎会话 ${engineSessionId} 没有挂着（${session.status}）`,
      );
    }
    return session;
  }

  #assertUsable(): void {
    if (this.#disposed !== undefined) throw new AdapterError('disposed', 'Codex 适配器已释放');
  }

  #warnOnce(key: string, message: string, fields?: Record<string, unknown>): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.#logger.warn(message, fields);
  }
}

/** ChatGPT 会话用的 Codex Provider：内置的 openai（config.ts 的 `CHATGPT_TOP`）。 */
const OPENAI_PROVIDER = 'openai';

/** `chatgpt` 类 Provider 的固定 ID（protocol 的 `provider.upsert`）。 */
export const CHATGPT_PROVIDER_ID = 'chatgpt';

/** `EngineAccounts` 的实现：只有 `chatgpt` 一种，交给 ChatGPT 进程的 `ChatgptAccount`。 */
function chatgptAccounts(account: ChatgptAccount): EngineAccounts {
  const check = (kind: AccountKind) => {
    if (kind !== 'chatgpt') throw new AdapterError('invalid_input', `不支持的账号种类：${kind}`);
  };
  return {
    kinds: ['chatgpt'],
    read: async (kind) => {
      check(kind);
      return account.read();
    },
    login: async (kind, method) => {
      check(kind);
      return account.login(method);
    },
    cancelLogin: async (kind, loginId) => {
      check(kind);
      return account.cancelLogin(loginId);
    },
    logout: async (kind) => {
      check(kind);
      return account.logout();
    },
    models: async (kind) => {
      check(kind);
      return account.models();
    },
    refreshUsage: async (kind) => {
      check(kind);
      await account.refreshUsage();
    },
    consumeResetCredit: async (kind, request) => {
      check(kind);
      return account.consumeResetCredit(request);
    },
    onChange: (listener) => account.onChange(listener),
  };
}

/** `thread/start` / `thread/resume` 的结果 → EngineSession。 */
/** CodexAdapter 与 CodexRuntime 能保证做到的角色限制（§4.11）。 */
export const CODEX_TOOL_ENFORCEMENT: EngineToolEnforcement = {
  classes: ['edit', 'shell', 'web'],
  readOnlyCommands: true,
};

/** CodexAdapter 与 CodexRuntime 声明的权限模式。 */
export const PERMISSION_MODES: readonly PermissionMode[] = [
  'on_request',
  'auto_review',
  'full_access',
];

/**
 * 权限模式 → `turn/start` 的审批策略、审查方与沙箱（codex-event-mapping.md §4.7，对照 Codex 内置的三档 approval preset：
 * Default 是 on-request + workspace-write，Full Access 是 never + 不用沙箱）。每个回合都带全，换回 `on_request` 时把之前的
 * 覆盖改回来。`auto_review` 的审查子 agent 用 Codex 偏好的审查模型；模型目录里没有它时（经网关的 Provider 都没有）回落到
 * 会话自己的模型。
 */
export function permissionSettings(
  mode: PermissionMode,
  /** 环境会话的额外目录（0.15.0）：沙箱里同 cwd 一样可写。 */
  roots: readonly string[] = [],
  /** 角色关掉了改文件：哪种模式都是只读沙箱（完全访问时不问、写不了，别的模式越界照常问，改文件的审批由适配器拒绝）。 */
  readOnly = false,
): Pick<TurnStartParams, 'approvalPolicy' | 'approvalsReviewer' | 'sandboxPolicy'> {
  const workspaceWrite = readOnly
    ? { type: 'readOnly' as const, networkAccess: mode === 'full_access' }
    : {
        type: 'workspaceWrite' as const,
        ...(roots.length > 0 && { writableRoots: [...roots] }),
      };
  switch (mode) {
    case 'full_access':
      return {
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandboxPolicy: readOnly ? workspaceWrite : { type: 'dangerFullAccess' },
      };
    case 'auto_review':
      return {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'auto_review',
        sandboxPolicy: workspaceWrite,
      };
    case 'on_request':
      return {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: workspaceWrite,
      };
  }
}

/**
 * `thread/start` 与 `thread/resume` 的 `developerInstructions`：额外目录的说明，加上 Host 补给的规则文件（0.68.0，Codex 自己只读
 * 项目里的 AGENTS.md；`CODEX_HOME` 是 Wevir 的私有目录，用户的 `~/.codex/AGENTS.md` 它也读不到）。两样都没有时不带。
 */
export function threadDeveloperInstructions(
  config: SessionConfig,
  prompts?: Pick<BasePrompt, 'proactiveSubagents'>,
): {
  developerInstructions?: string;
} {
  const parts = [
    extraRootsInstructions(config.additionalRoots).developerInstructions,
    config.ruleInstructions,
    // 主动派子智能体（Host 设置）：接在最后。
    config.proactiveSubagents === true ? prompts?.proactiveSubagents() : undefined,
  ].filter((part): part is string => part !== undefined && part !== '');
  return parts.length === 0 ? {} : { developerInstructions: parts.join('\n\n') };
}

/** Codex 自己读哪些规则文件（0.68.0）：项目里从仓库根到 cwd 的 AGENTS.md；补给的放进 `developerInstructions`。 */
export const CODEX_RULE_FILES: EngineRuleFiles = {
  user: [],
  project: ['agents'],
  imports: false,
  instructions: true,
};

/** 环境会话（0.15.0）：告诉模型 cwd 之外这个会话还能读写哪些文件夹（thread/start 与 thread/resume）。 */
export function extraRootsInstructions(roots: readonly string[] | undefined): {
  developerInstructions?: string;
} {
  if (roots === undefined || roots.length === 0) return {};
  return {
    developerInstructions: [
      'Besides the working directory, this session also works with these folders; you can read and write them:',
      ...roots.map((root) => `- ${root}`),
    ].join('\n'),
  };
}

/** `turn/start` 与 `turn/steer` 的输入：文本照旧，图片是 Host 存下的文件（`localImage`，0.28.0）。 */
/**
 * 设目标的第一个回合交给模型的开头（照 T3 Code #33260）：只交目标本身，模型会把它当成一句陈述复述一遍；写成“开始做这个目标”，
 * 模型又会调 `create_goal`，而目标已经设好，Codex 拒绝。消息记录里仍是用户写的目标。
 */
export const GOAL_KICKOFF =
  "This thread's goal is already set. Do not call create_goal. Start working on it now: ";

/**
 * 在目标前面接上 `GOAL_KICKOFF`。Host 交来的第一段文字以目标结尾（前面可能有接力摘要、规则等，`User message:` 之后才是目标），
 * 就插在目标紧前面；对不上时原样交。
 */
export function goalKickoffInput(input: AgentInput, objective: string): AgentInput {
  const index = input.content.findIndex((part) => part.type === 'text');
  const first = input.content[index];
  if (first?.type !== 'text' || objective === '' || !first.text.endsWith(objective)) return input;
  const content = [...input.content];
  content[index] = {
    ...first,
    text: `${first.text.slice(0, first.text.length - objective.length)}${GOAL_KICKOFF}${objective}`,
  };
  return { ...input, content };
}

function userInput(input: AgentInput): UserInput[] {
  return input.content.map((part) =>
    part.type === 'image'
      ? { type: 'localImage', path: part.path }
      : { type: 'text', text: part.text, text_elements: [] },
  );
}

function engineSession(id: string, response: ThreadStartResponse): EngineSession {
  return {
    engineSessionId: id,
    modelId: response.model,
    ...(response.reasoningEffort !== null &&
      response.reasoningEffort !== undefined && {
        reasoningEffort: fromCodexEffort(response.reasoningEffort),
      }),
    engineVersion: CODEX_VERSION,
  };
}

/**
 * collab item 里的一个 receiver 能不能当作子 agent 认领：`spawn_agent` 报的就是新派出的；其余工具（wait、close、
 * send_input、resume_agent）可能指向不存在的 ID，`item/started` 时还没有状态，要等 `item/completed` 的 `agentsStates`
 * 报出它的状态（不是 notFound，`collabReceivers` 已去掉）才算。
 */
function reportsChild(method: string, item: CollabAgentToolCallItem, childId: string): boolean {
  if (item.tool === 'spawnAgent') return true;
  return method === 'item/completed' && isRecord(item.agentsStates?.[childId]);
}

function copyApproval(info: PendingApproval): PendingApproval {
  return {
    ...info,
    options: info.options.map((option) => ({ ...option })),
    ...(info.proposedPrefix !== undefined && { proposedPrefix: [...info.proposedPrefix] }),
  };
}

/** 通知所属的回合：多数通知带 `turnId`，`turn/*` 带 `turn.id`。 */
function notificationTurnId(params: unknown): string | undefined {
  if (!isRecord(params)) return undefined;
  if (typeof params.turnId === 'string') return params.turnId;
  const turn = params.turn;
  return isRecord(turn) && typeof turn.id === 'string' ? turn.id : undefined;
}

/** 请求失败 → AdapterError：参数错误（-32602、-32600）是 `invalid_input`，其余是 `engine_unavailable`。 */
/** `thread/delete` 找不到 thread（0.43.0）：从没写过 rollout，或已经删了（codex-rs thread_delete.rs 与 thread store）。 */
const THREAD_GONE = /^(?:thread not found: |no rollout found for (?:thread|conversation) id )/;

function engineError(error: unknown, method: string, logger: CodexAdapterLogger): AdapterError {
  if (isAdapterError(error)) return error;
  const rejection = modelProviderFailure(error, logger) ?? managedPermissionFailure(error);
  if (rejection !== undefined) return rejection;
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof CodexRpcError ? error.code : undefined;
  return new AdapterError(
    code === -32602 || code === -32600 ? 'invalid_input' : 'engine_unavailable',
    `${method} 失败：${message}`,
    { cause: error },
  );
}

/** 默认的告警出口：写 stderr。 */
function stderrLogger(): CodexAdapterLogger {
  return {
    warn: (message, fields) =>
      process.stderr.write(
        `[adapter-codex] ${message}${fields === undefined ? '' : ` ${JSON.stringify(fields)}`}\n`,
      ),
  };
}

/** `item/completed` 的 userMessage 带的 `clientId`（插话的 ID，R11）。 */
function steeredId(method: string, params: unknown): string | undefined {
  if (method !== 'item/completed' || !isRecord(params)) return undefined;
  const item = params.item;
  if (!isRecord(item) || item.type !== 'userMessage') return undefined;
  return typeof item.clientId === 'string' ? item.clientId : undefined;
}

/** 父回合结束之后跑完的子 agent：叫醒父会话的那个回合的输入（`#wakeParent`）。 */
export function subagentFinishedNote(
  childThreadId: string,
  outcome: 'completed' | 'failed',
  result: string | undefined,
): string {
  const head = `The sub-agent running in thread ${childThreadId} ${outcome === 'completed' ? 'finished' : 'failed'} after your previous turn ended.`;
  const body =
    result === undefined || result.trim() === ''
      ? ''
      : `\n\n${outcome === 'completed' ? 'Its final message' : 'Its error'}:\n${result}`;
  return `${head}${body}\n\nContinue the task with this result.`;
}

/** 告诉父 agent 用户停止了一个子 agent（0.14.0）：补进父 thread 的一条 user 消息，模型下一次请求时看得到。 */
export function subagentStoppedNote(childThreadId: string): string {
  return `The user stopped the sub-agent running in thread ${childThreadId}. Do not wait for it or expect a result from it; continue without it, or ask the user how to proceed.`;
}

/** 去掉表里（含嵌套表）值为 `null` 的键；数组原样保留。 */
function withoutNulls(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null) continue;
    result[key] = isRecord(item) ? withoutNulls(item) : item;
  }
  return result;
}
