import { readdirSync } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ContextPackPreview, ContextPackReceipt, Episode } from '@wevir/protocol';
import {
  type AccountState,
  type ApprovalDetail,
  type ApprovalId,
  type ApprovalOption,
  type ApprovalRequest,
  type ApprovalResolution,
  type ApprovalRuleId,
  type ApprovalRuleScope,
  type ClientIdentity,
  DEFAULT_PERMISSION_MODE,
  type EngineErrorCategory,
  type EngineErrorInfo,
  type EngineFeatures,
  type EnvironmentId,
  type FilesRestore,
  GUARDRAIL_EVENT_TEXT_MAX_LENGTH,
  GuardrailBlockedSchema,
  type HandoffBinding,
  type HandoffMaterialRequest,
  type HandoffNoteRef,
  type HookOutcome,
  HookOutcomeSchema,
  MESSAGE_TEXT_MAX_LENGTH,
  type MessageFrom,
  type MethodParams,
  type MethodResult,
  messageContentIssue,
  type PendingDelivery,
  type PendingMessage,
  type PendingMessageId,
  type PermissionMode,
  PROMPT_SUGGESTION_VOIDING_EVENTS,
  type ProfileVersionRef,
  type ProviderId,
  type ProviderModel,
  type QuestionId,
  type QuestionRequest,
  type QuestionResolution,
  REVIEW_COMMENT_BODY_MAX_LENGTH,
  REVIEW_FINDING_TITLE_MAX_LENGTH,
  REVIEW_FINDINGS_MAX,
  REVIEW_SUMMARY_MAX_LENGTH,
  type ResolvedApprovalStatus,
  type ReviewFinding,
  type RoutingDecision,
  type RoutingSettings,
  SESSION_RECAP_MIN_AWAY_MS,
  type Session,
  type SessionAutomation,
  type SessionChannel,
  type SessionGoal,
  type SessionId,
  type SessionMove,
  type SessionOpinionOf,
  type SessionReadOnlyReason,
  type SessionRecap,
  type SessionSnapshot,
  type SessionState,
  type SessionWorktree,
  type SessionWorktreeArchive,
  type SharedFile,
  type StateChangeReason,
  type StreamBlockRef,
  type StreamId,
  type SubagentSummary,
  type SuggestedTask,
  type TaskId,
  TOOL_IMAGES_MAX,
  type ToolDisplay,
  type TurnCommand,
  type TurnId,
  type TurnOutcome,
  type UiShowTarget,
  type UsageLimit,
  type UserContentPart,
  type UserImagePart,
  type UserQuestion,
  type WevirEvent,
  type WevirEventPayload,
  type WevirEventType,
  type WorkspaceId,
  type WrapUpAction,
} from '@wevir/protocol';
import {
  type AgentEvent,
  type AgentInput,
  type AgentRuntimeAdapter,
  type AgentToolImage,
  type ApprovalCancelledEvent,
  type ApprovalRequestedEvent,
  type AppToolsEndpoint,
  type DeltaBlockRef,
  type EngineGoal,
  type EngineSession,
  type EngineToolClass,
  type EngineToolLimits,
  type GuardrailBlockedEvent,
  isAdapterError,
  type QuestionCancelledEvent,
  type QuestionRequestedEvent,
  type ReviewRequest,
  type ApprovalOption as RuntimeApprovalOption,
  type SessionCommandMethod,
  type SessionConfig,
  type SessionLostReason,
  type SubagentStartedEvent,
  type SubagentUpdatedEvent,
  type TitleRequest,
  type TurnFailedEvent,
  type TurnStartedEvent,
  type TurnSteeredEvent,
  type UsageRecordedEvent,
  type UsageUpdatedEvent,
} from '@wevir/runtime-adapter';
import type { GuardrailMarker } from '@wevir/runtime-adapter/guardrail';
import { writeHistoryFile } from '@wevir/runtime-adapter/history-tool';
import {
  type ApprovalRecord,
  requestFingerprint,
  type SessionRecord,
  type Storage,
  type WorkspaceRecord,
} from '@wevir/storage';
import { approvalRisk } from './approval-rules/risk.js';
import { type ApprovalRuleService, approvalCommand } from './approval-rules/service.js';
import {
  AUTO_CONTINUE_PROMPT,
  AutoContinueTimers,
  completeUsageLimit,
  resumeAtFor,
  SWITCH_CONTINUE_PROMPT,
  USAGE_REFRESH_TIMEOUT_MS,
} from './auto-continue.js';
import type { ChatFolders } from './chats.js';
import type { TurnCheckpoints } from './checkpoints.js';
import { type CustomPlan, styledSession } from './custom-instructions.js';
import { episodeMarkdown } from './episodes/build.js';
import type { EpisodeService } from './episodes/service.js';
import { HostError, isHostError } from './errors.js';
import type { AppendInput, EventStore } from './event-store.js';
import { resolveReviewCommit, reviewRepo } from './git-diff.js';
import {
  type CreatedWorktree,
  createWorktree,
  removeWorktree,
  restoreSnapshot,
  WorktreeError,
} from './git-worktree.js';
import type { GuardrailService } from './guardrails/service.js';
import {
  assembleHandoff,
  DELTA_SINCE_TARGET_LAST_SEEN,
  FORK_SUMMARY,
  FULL_THREAD_SUMMARY,
  HANDOFF_BUDGET_BYTES,
  type HandoffAssembly,
  type HandoffNote,
  HISTORY_EVENT_TYPES,
  historyItems,
  isNativeSlashCommand,
  withHandoffContext,
} from './handoff.js';
import type { HookDispatcher, HookSessionInfo } from './hooks/dispatcher.js';
import { idleCompactionWindow } from './idle-compaction.js';
import { newId } from './ids.js';
import type { ImageStore } from './images.js';
import {
  INSIGHT_EVENT_WINDOW,
  INSIGHT_OUTPUT_SCHEMA,
  INSIGHT_TIMEOUT_MS,
  type InsightCheck,
  insightHistory,
  insightInput,
  insightItems,
  outcomeOf,
  parseInsight,
  shouldCheck,
} from './insight.js';
import { MemoryError, type MemoryStore } from './memory.js';
import {
  parseSuggestion,
  SUGGESTION_EVENT_WINDOW,
  SUGGESTION_OUTPUT_SCHEMA,
  SUGGESTION_TIMEOUT_MS,
  suggestionInput,
  suggestionItems,
} from './prompt-suggestion.js';
import {
  analyzeSession,
  parseRecap,
  RECAP_EVENT_TYPES,
  RECAP_MIN_TURNS,
  RECAP_OUTPUT_SCHEMA,
  RECAP_TIMEOUT_MS,
  RecapCache,
  recapInput,
} from './recap.js';
import { pastedContent, relayContent } from './relay.js';
import {
  RETRY_BUDGET_MS,
  RETRY_RECOVERY_EVENTS,
  rateLimitExhausted,
  retryExpiredMessage,
  retryRateLimited,
} from './retry-budget.js';
import type { FindingInput } from './review/service.js';
import { roleBriefTask } from './roles.js';
import { decideRouting } from './routing.js';
import {
  type FoundRuleFile,
  planRules,
  type RulePlan,
  sameRules,
  withCustomInstructions,
} from './rule-files.js';
import { REDACTED, redactSecrets } from './secret-patterns.js';
import type { SessionContexts } from './session-context.js';
import { deleteSessionData, measureUsage, worktreeRoots } from './session-delete.js';
import { MoveError, type PreparedMove, prepareToLocal, prepareToWorktree } from './session-move.js';
import { TERMINAL_PENDING_STATUSES } from './snapshot.js';
import { type StartupSummary, type StartupTiming, StartupTimings } from './startup-timing.js';
import {
  type LinkPreview,
  opaqueLinks,
  parseGeneratedTitle,
  TITLE_LINK_TIMEOUT_MS,
  TITLE_OUTPUT_SCHEMA,
  TITLE_TIMEOUT_MS,
  titleInput,
} from './title.js';
import { normalizeToolPreset, type ToolPreset } from './tool-presets.js';
import { unattended } from './unattended.js';
import { WorkGroupSummaries } from './work-group-summary.js';
import { archiveWorktrees, restoreWorktrees } from './worktree-archive.js';

/**
 * 取消后等回合结算的时限（domain-model §4.1 #9）。T0.3 实测 ACP 引擎 3–64 ms 结算；超过它仍没有终结
 * 事件，就当作无法确认已停止。
 */
export const CANCEL_TIMEOUT_MS = 5000;

/**
 * 无人值守的会话（自动化开的、子会话、另一个会话里的 agent 开的）里，提问等多久没人回答就按推荐的选项回答（0.72.0）。
 */
export const QUESTION_TIMEOUT_MS = 5 * 60_000;

/**
 * 空闲释放：挂着的顶层会话空闲（没有回合、命令、审批、提问、进行中的目标与子会话）满这么久，Host 关掉它的引擎会话，下次发消息时
 * 自动恢复，同 Host 重启后。引擎为每个挂着的会话留着进程与 MCP 服务（Codex 每个 thread 一套 MCP 进程，有订阅者就不卸载），不释放
 * 的话长时间不重启时它们只增不减。
 */
export const SESSION_IDLE_RELEASE_MS = 20 * 60_000;
/** 空闲释放多久查一次。 */
const IDLE_RELEASE_SWEEP_MS = 60_000;

/**
 * 连续几次自动压缩之后用量仍不低于压缩线，Host 就停下回合（`#checkAutoCompaction`）：这时再压缩也降不下来，引擎却会在每个
 * 请求之后接着压缩，一直花额度。
 */
export const FRUITLESS_AUTO_COMPACTIONS = 2;

/** 标题取首条用户消息的前多少个字符（按码点计，空白折叠成一个空格）。 */
export const TITLE_MAX_LENGTH = 50;

export interface SessionManagerOptions {
  storage: Storage;
  /** 与 `storage` 同一个数据库上的事件库；会话事件都经它写入。 */
  events: EventStore;
  /** 由 Host 独占的引擎适配器。SessionManager 不 `dispose` 它。 */
  adapter: AgentRuntimeAdapter;
  /** `sessions.engine` 列的值（`codex`、`echo`），默认 `echo`（测试沿用）。 */
  engine?: string;
  /** 默认 `CANCEL_TIMEOUT_MS`。 */
  cancelTimeoutMs?: number;
  /** 回合停在引擎重试里最多多久（retry-budget.ts），默认 `RETRY_BUDGET_MS`。 */
  retryBudgetMs?: number;
  /** 空闲释放（`SESSION_IDLE_RELEASE_MS`）的时长，毫秒；0 表示不释放。 */
  idleReleaseMs?: number;
  /** 无人值守的会话里提问的超时（0.72.0）；默认 `QUESTION_TIMEOUT_MS`，0 表示一直等。 */
  questionTimeoutMs?: number;
  /**
   * 无人值守的会话里审批的超时（0.105.0，Host 设置 `unattendedApprovalTimeoutMinutes`，domain-model §5 第 10 条），毫秒；每次记下审批时
   * 问一次，0 表示一直等。没给时一直等。
   */
  approvalTimeoutMs?: () => number;
  /** 后台错误：处理引擎事件失败、丢弃的引擎事件等。默认打到 stderr。 */
  onError?: (error: unknown) => void;
  /**
   * 生成会话标题用的说明（prompts/thread-title.md，`loadTitleInstructions`）。给了、并且适配器实现了
   * `generateTitle` 时，第一个回合开始后用会话的模型生成标题；否则只有首条消息截断的标题。
   */
  titleInstructions?: string;
  /**
   * 起标题之前查清链接（title.ts 的 `opaqueLinks`）：请求几乎只是链接时，用它读链接指的页面，标题与开头一段交给起标题的模型。
   * 返回 `undefined` 表示查不了（联网关着、地址不收、失败）。没给时只按请求的原文起标题。
   */
  lookupLink?: (url: string, signal: AbortSignal) => Promise<LinkPreview | undefined>;
  /**
   * 输入建议（0.53.0，domain-model §3.23）：给了、并且适配器实现了 `generateTitle` 时，会话的回合正常结束后用会话的模型预测
   * 用户接着会发的一句话（prompts/prompt-suggestion.md，`loadSuggestionInstructions`）。`enabled` 每次回合结束时问一次（Host
   * 设置 `promptSuggestions`），关着就不发请求。没给时没有输入建议。
   */
  suggestion?: { instructions: string; enabled: () => boolean };
  idleCompaction?: {
    enabled(providerId: string): boolean;
    hasBackgroundWork?(sessionId: SessionId): boolean;
  };
  /**
   * 离开后摘要用的说明（prompts/session-recap.md，`loadRecapInstructions`）。给了、并且适配器实现了 `generateTitle` 时，
   * `session.recap` 才会生成；否则回 `reason: 'unsupported'`。
   */
  recapInstructions?: string;
  /** 设置里的“离开后摘要”开着没有（0.54.0，`HostSettings.sessionRecap`）；每次请求时读，不给就当开着。 */
  recapEnabled?: () => boolean;
  workGroupInstructions?: string;
  workGroupEnabled?: () => boolean;
  /**
   * 你应该知道（0.79.0，domain-model §3.33）：给了、并且适配器实现了 `generateTitle` 时，回合结束后按频率限制用会话的模型在后台看一遍
   * 会话（prompts/session-insight.md，`loadInsightInstructions`）。`enabled` 每次回合结束时问一次（Host 设置 `sessionInsights`，默认关），
   * 关着就不发请求。`now` 只给测试用。
   */
  insight?: { instructions: string; enabled: () => boolean; now?: () => number };
  /** 不影响状态的告警（生成标题失败等）。默认打到 stderr。 */
  onWarning?: (message: string, fields?: Record<string, unknown>) => void;
  /** 新会话拿到第一个 token 时交出各阶段的耗时与最近的 p50 / p90（startup-timing.ts）。没给时不记。 */
  onStartupTiming?: (timing: StartupTiming, summary: StartupSummary) => void;
  /**
   * 环境会话新开的 worktree 放在这里（0.15.0，`<数据目录>/worktrees`，每个会话一个子目录）。没给时环境里要新开 worktree 的
   * 文件夹建不了会话（`INVALID_PARAMS`）。
   */
  worktreesDir?: string;
  /**
   * 不在项目里的会话（0.39.0，chats.ts）：`session.create` 不带 `workspaceId` 时建在这里的“对话”工作区，每个会话一个新建的文件夹。
   * 没给时 `workspaceId` 必填（`INVALID_PARAMS`）。
   */
  chats?: ChatFolders;
  /**
   * 回合快照（0.20.0，checkpoints.ts）：顶层、不是支线的会话在回合开始交给引擎之前打“前”快照，回合结束后打“后”快照，
   * 会话关闭时删掉它的快照。没给时不打。
   */
  checkpoints?: TurnCheckpoints;
  /**
   * 每种 Provider 的会话由哪个引擎跑、能做什么（0.25.0，接力，`host.hello` 的 `engineFeatures`）。接力时按它决定沿用的权限模式、
   * 有额外目录的会话能不能交过去、摘要里提不提读历史的工具。没给时只看适配器自己声明的。
   */
  engineFeatures?: Readonly<Record<string, EngineFeatures>>;
  /**
   * 读历史的工具读的目录（0.25.0，`<数据目录>/history`）：接力到挂了这个工具的引擎时，把会话到那时为止的完整历史写进
   * `<会话 ID>.json`。没给时不写，摘要里也不提这个工具。
   */
  historyDir?: string;
  /** 接力时用户选入的记忆笔记从这里读（0.59.0）。没给时不能选笔记。 */
  memory?: Pick<MemoryStore, 'read'>;
  episodes?: Pick<EpisodeService, 'beforeClose' | 'catchUp' | 'refresh' | 'afterDelete'>;
  contexts?: {
    prepare(
      sessionId: SessionId,
      target: Parameters<SessionContexts['prepare']>[1],
    ): Promise<ContextPackPreview | undefined>;
    bind(sessionId: SessionId, engineSessionId: string): ContextPackReceipt | undefined;
    forget(ids: readonly SessionId[]): void;
  };
  /** Host 设置的 `autoMemory`（0.57.0）：返回 false 时接力不能选笔记。省略当作开着。 */
  memoryEnabled?: () => boolean;
  /**
   * 跨引擎的规则文件（0.68.0，rule-files.ts）：建立、恢复、分支与接力引擎会话时找出会话目录的规则文件，引擎自己不读的补给它，
   * 并写 `session.rules`。没给时不找、不写。
   */
  ruleFiles?: {
    discover(cwd: string): Promise<FoundRuleFile[]>;
    /** Host 设置的 `ruleFiles`：返回 false 时只记引擎自己读的、不补。省略当作开着。 */
    enabled?: () => boolean;
  };
  /**
   * 用户的说明与输出风格（0.78.0，custom-instructions.ts）：按会话是不是用户直接对话的算出要交的那一段，与补给的规则文件一起交给
   * 引擎（要有 `ruleFiles`）；`reminder` 给出风格的每回合提醒。没给时不交。引擎没有自带写代码的做法时，这一段还带 Wevir 的编码
   * 纪律（`CustomPlanTarget.codingDiscipline`）。
   */
  customInstructions?: {
    plan(target: CustomPlanTarget): CustomPlan | undefined | Promise<CustomPlan | undefined>;
    reminder(outputStyle: string | undefined): string | undefined;
  };
  /** 大输出与后台进程的日志（tool-output.ts，`<数据目录>/tool-output`）：删除会话时随会话删，存储页算进会话的文件。 */
  toolOutputDir?: string;
  /**
   * 会话的角色对引擎自带工具的限制（roles.ts 的 `roleEngineTools`）：建立、恢复、分出与接力会话时现算，交给适配器的
   * `SessionConfig.engineTools`。没给、没有角色或角色不限时不带。
   */
  engineTools?: (sessionId: SessionId) => Promise<EngineToolLimits | undefined>;
  /**
   * Host 设置的“主动派子智能体”（`proactiveSubagents`）：建立、恢复、分出与接力会话时现读，开着时给适配器的
   * `SessionConfig.proactiveSubagents`。
   */
  proactiveSubagents?: () => boolean;
  /**
   * 消息里的图片（0.28.0，images.ts）。没给时、或适配器没有 `acceptsImages` 时，带图片的消息回 `INVALID_PARAMS`。
   */
  images?: ImageStore;
  /**
   * 应用级工具（0.30.0，app-tools.ts）：适配器声明了 `appTools` 时，建会话、恢复、分支与接力都给引擎会话这个会话的端点与令牌。
   * 没给时（或还没监听）引擎会话不挂。
   */
  appTools?: {
    grant(sessionId: SessionId): AppToolsEndpoint | undefined;
    supply?(
      sessionId: SessionId,
      view: 'layered' | 'dispatch',
    ): ReturnType<NonNullable<SessionConfig['contextSupply']>>;
    /** P3：插件工具事件落库前固定安装内容并脱敏，审批沿用同一详情。 */
    prepareEvent?(sessionId: SessionId, event: AgentEvent): Promise<AgentEvent>;
    resolved?(sessionId: SessionId, toolCallId: string, approvedByUser: boolean): void;
    /**
     * 引擎为这个工具调用要批准时，Host 替用户答应、不问（只看参数就知道不用批准的调用，例如全是只读步骤的 browser_batch，
     * browser-batch.ts）。回复引擎失败时照常结算。
     */
    autoAllow?(sessionId: SessionId, tool: { toolName: string; input?: unknown }): boolean;
    /**
     * 会话上下文（记忆索引、自动化与频道须知），给 `appToolsContextInPrompt` 的引擎放进系统说明（`SessionConfig.appToolsContext`）。
     * 没有时返回 `undefined`。
     */
    context?(sessionId: SessionId): Promise<string | undefined>;
    /** 删除会话：结束这一家会话的后台进程（processes.ts）。 */
    forget?(sessionIds: readonly SessionId[]): void;
    dispose?(): void;
  };
  /**
   * 只给某个项目的连接器（0.74.0，plugins.ts 的 `projectConnectors`）：建立或恢复引擎会话时按会话所在的工作区取，随
   * `SessionConfig.connectors` 交给适配器。没给时不交。
   */
  projectConnectors?: (workspaceId: string) => NonNullable<SessionConfig['connectors']>;
  prepareWorkspaceHandoff?: (
    sessionId: SessionId,
    options: Omit<MethodParams<'session.createFromHistory'>, 'sessionId'>,
  ) => Promise<{
    cwd: string;
    codeState: string;
    origin: NonNullable<
      Extract<NonNullable<Session['origin']>, { kind: 'history' }>['workspaceSnapshot']
    >;
  }>;
  /**
   * 环境的变量（0.130.0，environment-variables.ts）：建立、恢复与分出环境的会话时按会话的 `environmentId` 现读，随 `SessionConfig.env`
   * 交给适配器。没给时不交。
   */
  environmentVariables?: (environmentId: string) => Promise<Record<string, string>>;
  /**
   * 护栏（0.86.0，guardrails/service.ts）：建立或恢复引擎会话时，hook 方言是 `codex` 的来源按会话所在的工作区与目录挂上 hooks；
   * 引擎报的拦截写成 `guardrail.blocked` 并记命中。没给时不挂。
   */
  guardrails?: Pick<GuardrailService, 'sessionHooks' | 'recordHit'>;
  /**
   * 生命周期钩子（0.137.0，hooks/dispatcher.ts，ADR-0023）：建立或恢复引擎会话时挂接点（Codex 的转发命令 hook、Claude 的进程内回调）；
   * 每个回合交给引擎之前跑 SessionStart（引擎会话的第一回合）与 UserPromptSubmit；引擎来要审批时先跑 PermissionRequest。没给时
   * 都不跑。
   */
  hooks?: Pick<
    HookDispatcher,
    | 'codexHooks'
    | 'claudeTap'
    | 'sessionStart'
    | 'restarted'
    | 'userPromptSubmit'
    | 'permissionRequest'
    | 'has'
  >;
  /** 一个回合结束（`turn.finished` 写入之后，异步调用）：应用级工具据此把结果回报给请它做事的会话。 */
  onTurnFinished?: (info: { sessionId: SessionId; turnId: TurnId; outcome: TurnOutcome }) => void;
  execution?: {
    prepare(sessionId: SessionId, turnId: TurnId): Promise<void>;
    finish(sessionId: SessionId, turnId: TurnId): void;
    continuation(sessionId: SessionId): import('@wevir/protocol').SyncContinuation | undefined;
  };
  /**
   * 审查发现（0.83.0，review/service.ts 的 `recordFindings`）：引擎的审查结果（`review.findings`）与 `wevir_report_findings`
   * 报出的发现，存成批注后写 `review.findings` 事件。没给时发现只有文字。
   */
  reviewFindings?: (
    sessionId: SessionId,
    input: {
      findings: readonly FindingInput[];
      source: 'uncommitted' | 'branch';
      turnId?: TurnId;
    },
  ) => Promise<ReviewFinding[]>;
  /**
   * 引擎报了一次模型请求的用量（0.62.0 的用量统计，`usage.recorded`）：不写事件流，交给它记到用量表。给出会话此刻的 Provider 与
   * 模型，引擎没报模型时用会话的。
   */
  onUsage?: (
    context: { sessionId: SessionId; providerId: string; modelId: string; turnId?: TurnId },
    event: UsageRecordedEvent,
  ) => void;
  /**
   * 助理的规矩（0.132.0，channels/assistant-policy.ts）：引擎要批准时先问它。`allow` 用只允许这一次的选项回复引擎，`reject` 用拒绝
   * 这一次的选项回复（没有时取消回合），都不写审批；`ask` 或 `undefined`（不是助理的会话）照常走审批。Host 补问的插件写工具
   * （`requestAppToolApproval`）不经它。
   */
  approvalPolicy?: (
    sessionId: SessionId,
    tool: { toolName: string; display: ToolDisplay; input?: unknown } | undefined,
  ) => 'allow' | 'reject' | 'ask' | undefined;
  /**
   * 审批规则（0.80.0，approval-rules/service.ts）：引擎发来命令审批时按规则替用户允许，没匹配上时提议“总是允许”的前缀；
   * `approval.respond` 带 `remember` 时加规则。没给时都没有。
   */
  approvalRules?: Pick<ApprovalRuleService, 'match' | 'propose' | 'remember' | 'recordUse'>;
  /**
   * 调优的档案（0.85.0，tuning/service.ts）：建会话与分出会话时按工作区取档案版本（指纹变了就开新版本），记进会话；恢复、接力与换目录
   * 时重取，随 `session.rules` 的 `profileVersion` 写下。取不到时不记，不让建会话失败。没给时都不记。
   */
  profile?: { ensure(workspaceId: string): Promise<ProfileVersionRef | undefined> };
  /**
   * 额度恢复后自动继续（0.119.0，auto-continue.ts）：`account` 给出账号最近的状态（账号 ID 就是 Provider ID；回合因用量上限失败而
   * 引擎没报重置时刻时从这里补），`identity` 是 Host 替用户发继续消息的身份。没给时不补，继续消息用 `wevir-auto-continue` 身份。
   */
  autoContinue?: {
    account?: (providerId: string) => AccountState | undefined;
    /**
     * 重读这个账号的用量（`EngineAccounts.refreshUsage`）：回合因用量上限失败、哪里都找不到重置时刻时先读一次再记下（最多等
     * `USAGE_REFRESH_TIMEOUT_MS`）。没给时不读。
     */
    refreshUsage?: (providerId: string) => Promise<void>;
    identity?: ClientIdentity;
    /** 测试用：时钟与重置之后再等多久（默认 `AUTO_CONTINUE_DELAY_MS`）。 */
    now?: () => number;
    delayMs?: number;
  };
  routing?: () => RoutingSettings | undefined;
}

/** `session.send` 之外的发送参数（0.30.0）。 */
export interface SendOptions {
  /** 别的会话发来的（应用级工具）：记进 `user.message` / 待发消息的 `from`。 */
  from?: MessageFrom;
  /** 在消息或待发消息写入的同一事务确认回报，重启后不再重复投递。 */
  acceptReports?: () => void;
}

/** `#decide` 的结果：`approval.respond` 的结果、`approval.resolved` 的 `seq`，以及引擎收不下、要另发的拒绝附言（0.144.0）。 */
interface DecideOutcome {
  result: MethodResult<'approval.respond'>;
  seq: number;
  relay?: string;
}

/** `recover()` 的结果：启动对账修正了什么。 */
export interface RecoveryReport {
  /** 结为 `expired` 的审批数。 */
  expiredApprovals: number;
  /** 由活动状态修正为 `idle` 的会话（#15）。 */
  interruptedSessions: SessionId[];
  /** 标为结果未知的发送回执数。 */
  unknownSends: number;
}

/** 正在建、还没写进存储的会话（`SessionManager.creating`）：以后会写进它的记录的这几项。 */
export type CreatingSession = Pick<
  SessionRecord,
  'workspaceId' | 'providerId' | 'origin' | 'toolPreset' | 'environmentId' | 'cwd'
>;

/** 算用户说明的会话（0.78.0）：是不是用户直接对话的会话（给不给风格）。 */
export interface CustomTarget {
  styled: boolean;
}

/**
 * `customInstructions.plan` 的参数：会话加上承载这个来源的引擎。`codingDiscipline`：引擎没有自带写代码的做法（适配器的
 * `EngineRuleFiles.codingGuidance`），要补 Wevir 的编码纪律（prompts/coding-discipline.md）。
 */
export interface CustomPlanTarget extends CustomTarget {
  codingDiscipline: boolean;
}

function customTarget(record: Pick<SessionRecord, 'origin' | 'parentSessionId'>): CustomTarget {
  return { styled: styledSession(record) };
}

interface ToolInfo {
  toolName: string;
  display: ToolDisplay;
  input?: unknown;
}

function subagentActivity(turn: TurnRuntime | undefined): SubagentSummary['currentActivity'] {
  const last = turn && Array.from(turn.openTools).at(-1);
  const tool = last !== undefined ? turn?.tools.get(last) : undefined;
  if (!tool) return { kind: turn?.phase ?? 'thinking' };
  const { display, toolName } = tool;
  const short = (text: string) =>
    redactSecrets(text).text.replace(/\s+/g, ' ').trim().slice(0, 160);
  const target = short(
    display.command || display.query || display.url || display.paths?.[0] || display.summary || '',
  );
  return { kind: display.kind, toolName: short(toolName), ...(target && { target }) };
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

interface FinishedSessionTurn {
  turnId: TurnId;
  seq: number;
  outcome: TurnOutcome;
  engineRef?: NonNullable<WevirEventPayload<'turn.finished'>['engineRef']>;
}

/** 进行中的回合在 Host 内存里的部分：引擎 ID 到 Host ID 的映射、未收尾的工具。 */
interface TurnRuntime {
  phase?: 'thinking' | 'writing';
  readonly turnId: TurnId;
  readonly reportTo?: SessionId;
  /** 引擎的 attemptId → StreamId。 */
  readonly streams: Map<string, StreamId>;
  /** 已开始、未结束的工具调用，回合结束时补 `unknown`（domain-model §6.4）。 */
  readonly openTools: Set<string>;
  /** 本回合 `tool.started` 的内容，审批详情从这里取（domain-model §5 第 1 条）。 */
  readonly tools: Map<string, ToolInfo>;
  /** `turn.finished` 写入时完成。 */
  readonly finished: Deferred;
  forkPoint?: string;
  continuation?: 'manual' | 'on_restart';
  /**
   * 回合在 `cancelling` 时加入的待发消息（R11，domain-model §4.6）：用户按了停止之后又发的，取消结算后不暂停、照常发出。
   * 只在内存里：Host 重启后一律暂停。
   */
  readonly addedWhileCancelling: Set<PendingMessageId>;
  /** 由命令开始的回合（0.24.0，domain-model §4.7）：不能插话，插话一律排队。 */
  readonly command?: TurnCommand;
  /**
   * 自动修复的回合（0.65.0，ADR-0008）：不能插话；用户这时发来消息，Host 停下这个回合，消息在停止后照常发出。
   */
  readonly repair?: true;
  /**
   * 这个回合里的自动压缩（`#checkAutoCompaction`）：`pending` 是刚压缩完、还没看到之后的第一次用量；`fruitless` 是连续几次
   * 自动压缩之后的第一次用量仍不低于压缩线。
   */
  autoCompaction?: { pending: boolean; fruitless: number };
  compacted?: true;
  /**
   * 用户的回合已经写下、消息还没交给引擎（`#startTurn` 打快照、跑钩子的那段时间）。这时引擎自己开的回合（目标续跑、子 agent
   * 跑完叫醒父会话）的事件并进这个回合（`#engineMainTurnStarted`），它的结束事件不结束这个回合：用户的消息还没交出去。
   */
  beforeSend?: true;
  /**
   * 引擎在重试（`turn.retrying`，retry-budget.ts）：第一条重试时排上的时限计时器、最后一次重试的原因。模型重新有输出时清掉，
   * 之后的重试另算一个时限。
   */
  retry?: { timer: ReturnType<typeof setTimeout>; reason: string | undefined };
  /** 重试超过时限、Host 停下的回合：结算时记为失败，带这个错误（引擎自己报了失败时用引擎的）。 */
  retryExpired?: EngineErrorInfo & { usageLimit?: UsageLimit };
}

/** 一次对引擎事件流的订阅。 */
interface Attachment {
  readonly iterator: AsyncIterator<AgentEvent>;
  readonly releaseProjection: () => void;
  /** Host 主动断开（关闭、引擎异常、dispose）。之后到达的事件丢弃，流结束也不算中断。 */
  detached: boolean;
}

interface SessionRuntime {
  readonly id: SessionId;
  /** 当前的引擎会话；接力（0.25.0）时换成新来源的。 */
  engineSessionId: string;
  /** 子会话的父会话（R4，domain-model §3.3.1）。 */
  readonly parentId?: SessionId;
  /** 命令串行：每个命令排在上一个之后（ADR-0002 §4）。永不 reject。 */
  tail: Promise<unknown>;
  commands: number;
  /** 没有时引擎会话尚未挂上：Host 重启后、关闭后、引擎异常后、空闲释放后。 */
  attachment?: Attachment;
  /** 最近一次命令或引擎事件的时刻（`Date.now()`），空闲释放按它算。 */
  lastActiveAt: number;
  /** 引擎会话是空闲释放放下的（还没重新挂上）：离开后摘要先把它挂回去。 */
  released?: true;
  turn?: TurnRuntime;
  /** 大于 0 时引擎事件先缓冲，等审批结算写入后再处理（domain-model §5 第 4 条）。 */
  holds: number;
  readonly held: Array<() => void>;
  /** 引擎的审批 requestId ↔ Host 的 ApprovalId，只保留未决的。 */
  readonly approvalIds: Map<string, ApprovalId>;
  readonly requestIds: Map<ApprovalId, string>;
  /** 未决审批上 Host 提议的规则前缀（0.80.0）：`approval.respond` 的 `remember` 按它加规则。 */
  readonly proposedRules: Map<ApprovalId, string[][]>;
  /** 未决审批里引擎收得下拒绝附言的选项（0.144.0，适配器标的 `acceptsMessage`）。 */
  readonly messageOptions: Map<ApprovalId, ReadonlySet<string>>;
  /** 引擎的提问 requestId ↔ Host 的 QuestionId（0.10.0），只保留未结束的。 */
  readonly questionIds: Map<string, QuestionId>;
  readonly questionRequests: Map<QuestionId, string>;
  /** 正在为这个回合生成输入建议（0.53.0）；用户有了新消息、回合重新开始或回合被撤回时中止并清掉。 */
  suggestion?: { readonly turnId: TurnId; readonly abort: AbortController };
  idleCompaction?: { providerId: string; modelId: string; expiresAt: number };
  /** 第一次生成标题没成（超时、引擎失败、解析不出来）时的首条消息：下一个回合正常结束后再试一次。 */
  titleRetry?: readonly UserContentPart[];
}

const ACTIVE_STATES: readonly SessionState[] = ['running', 'awaiting_approval', 'cancelling'];

/** 用户为一次接力选的材料（0.59.0）：必须携带的约束与读好的笔记。 */
interface HandoffExtras {
  constraints: readonly string[];
  notes: readonly HandoffNote[];
  episode?: Episode;
}

/** 一次接力的材料与怎么算出来的（0.59.0，`#handoffPlan`）。 */
interface HandoffPlan {
  /** 按接着用这个来源以前的引擎会话算的。 */
  resumed: boolean;
  strategy: typeof FULL_THREAD_SUMMARY | typeof DELTA_SINCE_TARGET_LAST_SEEN;
  /** 材料算到的事件（会话此刻的 `lastSeq`）。 */
  toSeq: number;
  historyTool: boolean;
  /** 历史条目覆盖的事件；没有历史条目时省略。 */
  covered?: { fromSeq: number; toSeq: number };
  extras: HandoffExtras;
  assembly: HandoffAssembly;
}

/** 接力的前提（0.25.0）：支线不能换来源，回合进行中要等它结束。 */
function assertHandoffAllowed(record: SessionRecord, session: Session): void {
  if (record.side) {
    throw new HostError('INVALID_STATE', 'a side session cannot switch to another provider', {
      state: session.state,
    });
  }
  if (ACTIVE_STATES.includes(session.state)) {
    throw new HostError('SESSION_BUSY', 'wait for the turn to finish before switching models', {
      state: session.state,
      ...(session.activeTurn !== undefined && { activeTurn: session.activeTurn }),
    });
  }
}

/** 选入的笔记各是哪一版（0.59.0）。 */
function noteRefs(notes: readonly HandoffNote[]): HandoffNoteRef[] {
  return notes.map(({ scope, name, revision }) => ({ scope, name, revision }));
}

/**
 * 预览的绑定和此刻重算的材料比（0.60.0）：目标来源、事件上界、方式、笔记的版本，都一样时再比散列（约束改了一类）。不符时
 * `HANDOFF_STALE`，带上不同的是哪几项。
 */
function assertBinding(binding: HandoffBinding, plan: HandoffPlan, providerId: string): void {
  const reasons: string[] = [];
  if (binding.providerId !== providerId) reasons.push('target');
  if (binding.throughSeq !== plan.toSeq) reasons.push('events');
  if (binding.strategy !== plan.strategy) reasons.push('strategy');
  if (!isDeepStrictEqual(binding.notes, noteRefs(plan.extras.notes))) reasons.push('notes');
  const hash = plan.assembly.kind === 'material' ? plan.assembly.hash : undefined;
  if (reasons.length === 0 && binding.hash !== hash) reasons.push('material');
  if (reasons.length === 0) return;
  throw new HostError(
    'HANDOFF_STALE',
    `the handoff changed since it was previewed (${reasons.join(', ')}); preview it again`,
    { reasons },
  );
}

/** 预览的结果（0.60.0）：材料、递交记录里会有的各项，与正式切换时带回的绑定（超出预算时没有）。 */
function handoffPreviewOf(
  providerId: string,
  plan: HandoffPlan,
): MethodResult<'session.handoffPreview'> {
  const { assembly, extras } = plan;
  const notes = noteRefs(extras.notes);
  const preview = {
    providerId,
    strategy: plan.strategy,
    resumed: plan.resumed,
    historyTool: plan.historyTool,
    ...(plan.covered !== undefined && { covered: plan.covered }),
    budgetBytes: assembly.kind === 'empty' ? HANDOFF_BUDGET_BYTES : assembly.budgetBytes,
    constraints: extras.constraints.length,
    notes,
    ...(extras.episode !== undefined && {
      episode: { id: extras.episode.id, revision: extras.episode.revision },
    }),
  };
  if (assembly.kind === 'over_budget') {
    return {
      preview: {
        ...preview,
        items: 0,
        omittedItems: 0,
        omitted: [],
        overBudget: { bytes: assembly.bytes },
      },
    };
  }
  const binding = { providerId, throughSeq: plan.toSeq, strategy: plan.strategy, notes };
  if (assembly.kind === 'empty') {
    return { preview: { ...preview, items: 0, omittedItems: 0, omitted: [] }, binding };
  }
  return {
    preview: {
      ...preview,
      items: assembly.items,
      omittedItems: assembly.omittedItems,
      omitted: assembly.omitted,
      context: assembly.context,
      bytes: assembly.bytes,
      hash: assembly.hash,
    },
    binding: { ...binding, hash: assembly.hash },
  };
}

/** 材料（必须项、笔记与开头说明）放不下（0.59.0）：要用户缩减，不截短、不省掉。 */
function handoffOverBudget(assembly: { bytes: number; budgetBytes: number }): HostError {
  const message = `the handoff material is ${assembly.bytes} bytes, over the budget of ${assembly.budgetBytes} bytes; shorten the constraints or select fewer notes`;
  return new HostError('INVALID_PARAMS', message, { issues: [{ path: ['handoff'], message }] });
}

/** `session.handoff` 里材料的部分：摘要正文、条目数与递交记录（0.59.0）。没有材料时只有两个 0。 */
function handoffReceipt(plan: HandoffPlan) {
  const { assembly, extras } = plan;
  if (assembly.kind !== 'material') return { items: 0, omittedItems: 0 };
  return {
    ...(plan.covered !== undefined && { covered: plan.covered }),
    context: assembly.context,
    items: assembly.items,
    omittedItems: assembly.omittedItems,
    bytes: assembly.bytes,
    budgetBytes: assembly.budgetBytes,
    hash: assembly.hash,
    ...(assembly.omitted.length > 0 && { omitted: assembly.omitted }),
    historyTool: plan.historyTool,
    ...(extras.constraints.length > 0 && { constraints: extras.constraints.length }),
    ...(extras.notes.length > 0 && { notes: noteRefs(extras.notes) }),
    ...(extras.episode !== undefined && {
      episode: { id: extras.episode.id, revision: extras.episode.revision },
    }),
  };
}

/** 命令开的回合（0.24.0）里的插话改为排队时记下的原因。 */
/**
 * 分支到新会话时抄过去的事件（0.38.0，`#branchHistory`）：消息记录里的。子会话、建议的任务与它们的结局照抄，指向原会话派出的会话。
 */
const BRANCH_HISTORY_EVENTS: ReadonlySet<string> = new Set<WevirEventType>([
  'user.message',
  'user.steered',
  'turn.started',
  'turn.finished',
  'turn.rewound',
  'turn.undone',
  'turn.redone',
  'assistant.delta',
  'assistant.stream_ended',
  'assistant.message',
  'assistant.thought',
  'tool.started',
  'tool.updated',
  'tool.finished',
  'todo.updated',
  'plan.delta',
  'plan.proposed',
  'usage.updated',
  'context.compacting',
  'context.compacted',
  'subagent.started',
  'subagent.updated',
  'tasks.suggested',
  'task.started',
  'task.reported',
  'ui.rendered',
  'file.shared',
  'chapter.marked',
]);

const COMMAND_TURN_NOT_STEERABLE = 'a compact or review turn cannot be steered';
const REPAIR_TURN_NOT_STEERABLE = 'an automatic repair turn stops for your message instead';

/** 引擎会话恢复不了的原因（适配器的 `session_lost`）→ 会话只读的原因。 */
const READ_ONLY_REASONS = {
  not_found: 'engine_session_not_found',
  incompatible: 'engine_session_incompatible',
  corrupted: 'engine_session_corrupted',
} as const satisfies Record<SessionLostReason, SessionReadOnlyReason>;

/**
 * 从只读顶层历史创建可写会话；同登录目录的外部日志优先原生恢复，否则递交整段摘要。
 * 来源会话保留，新会话的创建事件记录来源与待交付材料。
 */
export interface SessionFromHistory {
  createFromHistory(
    sourceSessionId: SessionId,
    options?: Omit<MethodParams<'session.createFromHistory'>, 'sessionId'>,
  ): Promise<Session>;
}

interface HistoryContinuation {
  origin: {
    kind: 'history';
    sessionId: SessionId;
    via: 'native' | 'handoff';
    role?: string;
    externalSessionId?: string;
    workspaceSnapshot?: Extract<
      NonNullable<Session['origin']>,
      { kind: 'history' }
    >['workspaceSnapshot'];
    syncContinuation?: import('@wevir/protocol').SyncContinuation;
  };
  directory?: string;
  engineSessionId?: string;
  context?: string;
}

/** 适配器结掉审批的原因 → Host 的审批结算原因。 */
const ENGINE_CANCEL_REASONS = {
  turn_cancelled: 'turn_cancelled',
  turn_ended: 'turn_cancelled',
  engine_exited: 'engine_exited',
  disposed: 'host_shutdown',
} as const satisfies Record<ApprovalCancelledEvent['reason'], ApprovalResolution['reason']>;

/**
 * 会话管理器（T2.3）：把 `AgentRuntimeAdapter` 与事件库连起来，落地会话状态机（domain-model §4）与
 * 审批生命周期（§5）。
 *
 * - **映射。** Wevir 会话与引擎会话一一对应，映射存在 `sessions` 表；适配器的事件按会话订阅，
 *   Host 配上 `turnId`、`StreamId`、`ApprovalId` 写成 WevirEvent。
 * - **命令串行。** 每个会话的 `send`、`cancel`、`respondToApproval`、`close`、`resume` 排队执行。
 *   引擎事件不排队，随到随写；两者都是同步写库，不会交错出半个状态转换。
 * - **状态机。** 每次转换的全部事件在一个事务里写入，事件库按 §4.1 的表校验。命令在不允许的状态下
 *   返回 `SESSION_BUSY` / `INVALID_STATE` / `ALREADY_DECIDED`（§4.2）。
 * - **引擎异常。** 进程退出、适配器调用失败、事件流中断都当作引擎不可用：未决审批结为 `cancelled`、
 *   回合以 `interrupted` 结束、写 `engine.error`（`fatal: true`），会话转 `error`（#10），历史保留，
 *   `resume` 可恢复。
 * - **启动对账。** `recover()` 在服务客户端之前调用一次（#15、§5 第 6 条、ADR-0002 §4）。
 * - **恢复（T3.5）。** 引擎会话由 `resume` 或 send 前的自动 resume 重新挂上，成功写 `session.resumed`（带引擎
 *   版本）。引擎不回放历史，界面历史、会话列表与标题都来自事件库。引擎报 `session_lost`（会话日志没了、格式
 *   不兼容或损坏）时写 `session.read_only`：之后 send 返回 `INVALID_STATE` 并带上原因，resume 仍会重试引擎。
 * - **子会话（R4，domain-model §3.3.1、§4.5）。** 适配器在父会话的流里报 `subagent.started` 时建子会话（写它自己的
 *   事件流与父会话的 `subagent.started`）并订阅它；它的回合由引擎开始（`turn.started`）；它的标题、状态、未决审批
 *   每变一次，在父会话的流里写 `subagent.updated`。客户端对子会话的 send、cancel、close、resume 一律
 *   `INVALID_STATE`；父会话被取消、关闭时级联取消它活动中的子会话（Codex 自己不级联）。
 */
export class SessionManager {
  readonly #storage: Storage;
  readonly #prepareWorkspaceHandoff: SessionManagerOptions['prepareWorkspaceHandoff'];
  readonly #events: EventStore;
  readonly #adapter: AgentRuntimeAdapter;
  readonly #engine: string;
  readonly #cancelTimeoutMs: number;
  readonly #retryBudgetMs: number;
  readonly #questionTimeoutMs: number;
  readonly #approvalTimeoutMs: () => number;
  readonly #onError: (error: unknown) => void;
  readonly #onWarning: (message: string, fields?: Record<string, unknown>) => void;
  readonly #startup: StartupTimings | undefined;
  readonly #titleInstructions: string | undefined;
  readonly #lookupLink: SessionManagerOptions['lookupLink'];
  readonly #suggestion: SessionManagerOptions['suggestion'];
  readonly #recapInstructions: string | undefined;
  readonly #recapEnabled: (() => boolean) | undefined;
  /** 离开后摘要的缓存（0.54.0）：只在内存里，不写事件库。 */
  readonly #recaps = new RecapCache();
  readonly workGroupSummaries: WorkGroupSummaries;
  readonly #insight: SessionManagerOptions['insight'];
  /** 你应该知道（0.79.0）：每个会话上次检查的时刻与位置（频率限制），只在内存里。 */
  readonly #insightChecks = new Map<SessionId, InsightCheck>();
  /** 正在检查的会话；会话删掉、Host 关闭时中止。 */
  readonly #insightRuns = new Map<SessionId, AbortController>();
  readonly #worktreesDir: string | undefined;
  readonly #toolOutputDir: string | undefined;
  readonly #chats: ChatFolders | undefined;
  readonly #checkpoints: TurnCheckpoints | undefined;
  readonly #engineFeatures: Readonly<Record<string, EngineFeatures>> | undefined;
  readonly #historyDir: string | undefined;
  readonly #memory: SessionManagerOptions['memory'];
  readonly #episodes: SessionManagerOptions['episodes'];
  readonly #contexts: SessionManagerOptions['contexts'];
  readonly #memoryEnabled: () => boolean;
  readonly #ruleFiles: SessionManagerOptions['ruleFiles'];
  readonly #customInstructions: SessionManagerOptions['customInstructions'];
  readonly #images: ImageStore | undefined;
  readonly #appTools: SessionManagerOptions['appTools'];
  readonly #engineTools: SessionManagerOptions['engineTools'];
  readonly #proactiveSubagents: SessionManagerOptions['proactiveSubagents'];
  /** 角色对引擎工具的限制，按会话（最近一次建立或恢复时算的）：审批请求按它拒绝（`#roleRefused`）。 */
  readonly #roleLimits = new Map<SessionId, EngineToolLimits>();
  /**
   * 应用级工具的会话上下文交给引擎系统说明的会话（适配器的 `appToolsContextInPrompt`）：它们的 MCP 说明只剩工具说明。建立与恢复
   * 引擎会话时按 Provider 记下。
   */
  readonly #contextInPrompt = new Set<SessionId>();
  readonly #approvalRules: SessionManagerOptions['approvalRules'];
  readonly #approvalPolicy: SessionManagerOptions['approvalPolicy'];
  readonly #profile: SessionManagerOptions['profile'];
  readonly #projectConnectors: SessionManagerOptions['projectConnectors'];
  readonly #environmentVariables: SessionManagerOptions['environmentVariables'];
  readonly #guardrails: SessionManagerOptions['guardrails'];
  readonly #hooks: SessionManagerOptions['hooks'];
  /** 引擎未询问时由 Host 补问的应用工具审批，沿用 approval.respond。 */
  readonly #appApprovals = new Map<string, (approved: boolean) => void>();
  readonly #onTurnFinished: SessionManagerOptions['onTurnFinished'];
  readonly #execution: SessionManagerOptions['execution'];
  readonly #reviewFindings: SessionManagerOptions['reviewFindings'];
  readonly #boundTurns = new Map<string, Map<string, TurnId>>();
  readonly #onUsage: SessionManagerOptions['onUsage'];
  readonly #runtimes = new Map<SessionId, SessionRuntime>();
  /** 提过的问题属于哪个会话（0.10.0）：`question.respond` 只给 QuestionId。Host 重启后未答的问题都已取消，不必恢复。 */
  readonly #questionSessions = new Map<QuestionId, SessionId>();
  /** 到时按推荐回答的提问（0.72.0，`autoAnswerAt`）；问题结束时清掉。只在内存里：Host 重启后未答的问题都已取消。 */
  readonly #questionTimers = new Map<QuestionId, ReturnType<typeof setTimeout>>();
  /** 到时按拒绝结掉的审批（0.105.0，`expiresAt`）：计时器与到期时刻，审批结算时清掉。同样只在内存里。 */
  readonly #approvalTimers = new Map<ApprovalId, ReturnType<typeof setTimeout>>();
  readonly #approvalDeadlines = new Map<ApprovalId, number>();
  /** 额度恢复后自动继续（0.119.0）：每个排上的会话一个按墙上时钟的计时器，只在内存里，Host 启动时按快照重新排。 */
  readonly #autoContinueTimers: AutoContinueTimers;
  readonly #autoContinue: SessionManagerOptions['autoContinue'];
  readonly #routing: SessionManagerOptions['routing'];
  readonly #routingRecovery = new Set<SessionId>();
  readonly #restartContinuations = new Map<SessionId, TurnId>();
  readonly #idleCompaction: SessionManagerOptions['idleCompaction'];
  readonly #idleCompactionTimers: AutoContinueTimers;
  /** 正在开成会话的建议（0.16.0）：同一项建议同时只能开一次。 */
  readonly #startingTasks = new Set<TaskId>();
  /**
   * 正在建的会话（新建、分支与支线）所在的工作区与来历（`origin`，Agent 开的会话的预设角色在里面）：引擎会话建好之后才写进
   * 存储，而引擎在建的时候就会连应用级工具（Codex 起 thread 时连 MCP、取说明，也可能列工具），那时要靠它认出会话属于哪个项目
   * （`workspaceOf`）、受哪个角色限制（`creating`）、用哪个工具预设（`toolPresetOf`）。
   */
  readonly #creating = new Map<SessionId, CreatingSession>();
  /** Agent 分出自己时还没随第一条消息交出去的接力材料（`agentFork`）。 */
  readonly #forkContext = new Map<SessionId, string>();
  /** 接力时恢复失败过的引擎会话（0.59.0）：之后的接力与预览直接按新建算，不再试。只在内存里，Host 重启后重新试。 */
  readonly #unresumable = new Set<string>();
  /** `dispose` 时完成，让还在等引擎的命令（取消）不再等下去。 */
  readonly #whenDisposed = deferred();
  /** `shutdown()` 开始后为 true：新命令一律 `HOST_SHUTTING_DOWN`，已排队的照常执行。 */
  #shuttingDown = false;
  #shutdown: Promise<void> | undefined;
  #disposed = false;
  readonly #idleReleaseMs: number;
  #idleReleaseTimer: ReturnType<typeof setInterval> | undefined;

  constructor(options: SessionManagerOptions) {
    this.#storage = options.storage;
    this.#prepareWorkspaceHandoff = options.prepareWorkspaceHandoff;
    this.#events = options.events;
    this.#adapter = options.adapter;
    this.#engine = options.engine ?? 'echo';
    this.#cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS;
    this.#retryBudgetMs = options.retryBudgetMs ?? RETRY_BUDGET_MS;
    this.#idleReleaseMs = options.idleReleaseMs ?? SESSION_IDLE_RELEASE_MS;
    if (this.#idleReleaseMs > 0) {
      this.#idleReleaseTimer = setInterval(
        () => this.#sweepIdle(),
        Math.min(IDLE_RELEASE_SWEEP_MS, this.#idleReleaseMs),
      );
      this.#idleReleaseTimer.unref?.();
    }
    this.#questionTimeoutMs = options.questionTimeoutMs ?? QUESTION_TIMEOUT_MS;
    this.#approvalTimeoutMs = options.approvalTimeoutMs ?? (() => 0);
    this.#onError =
      options.onError ?? ((error) => console.error('[wevir-host] session manager:', error));
    this.#onWarning =
      options.onWarning ??
      ((message, fields) => console.warn('[wevir-host] session manager:', message, fields ?? ''));
    const onStartupTiming = options.onStartupTiming;
    this.#startup =
      onStartupTiming === undefined ? undefined : new StartupTimings({ onDone: onStartupTiming });
    this.#titleInstructions = options.titleInstructions;
    this.#lookupLink = options.lookupLink;
    this.#suggestion = options.suggestion;
    this.#recapInstructions = options.recapInstructions;
    this.#recapEnabled = options.recapEnabled;
    this.workGroupSummaries = new WorkGroupSummaries(
      options.storage,
      options.events,
      options.workGroupInstructions,
      options.workGroupEnabled,
    );
    this.#insight = options.insight;
    this.#worktreesDir = options.worktreesDir;
    this.#toolOutputDir = options.toolOutputDir;
    this.#chats = options.chats;
    this.#checkpoints = options.checkpoints;
    this.#engineFeatures = options.engineFeatures;
    this.#historyDir = options.historyDir;
    this.#memory = options.memory;
    this.#episodes = options.episodes;
    this.#contexts = options.contexts;
    this.#memoryEnabled = options.memoryEnabled ?? (() => true);
    this.#ruleFiles = options.ruleFiles;
    this.#customInstructions = options.customInstructions;
    this.#images = options.images;
    this.#appTools = options.appTools;
    this.#engineTools = options.engineTools;
    this.#proactiveSubagents = options.proactiveSubagents;
    this.#approvalPolicy = options.approvalPolicy;
    this.#projectConnectors = options.projectConnectors;
    this.#environmentVariables = options.environmentVariables;
    this.#guardrails = options.guardrails;
    this.#hooks = options.hooks;
    this.#onTurnFinished = options.onTurnFinished;
    this.#execution = options.execution;
    this.#autoContinue = options.autoContinue;
    this.#routing = options.routing;
    this.#idleCompaction = options.idleCompaction;
    this.#idleCompactionTimers = new AutoContinueTimers((sessionId) => {
      const runtime = this.#runtimes.get(sessionId);
      const candidate = runtime?.idleCompaction;
      if (runtime === undefined || candidate === undefined) return;
      void this.#serial(runtime, async () => {
        if (runtime.idleCompaction !== candidate) return;
        runtime.idleCompaction = undefined;
        const window = this.#idleWindow(runtime);
        const { session } = this.#snapshot(runtime);
        if (
          window === undefined ||
          window.end !== candidate.expiresAt ||
          session.providerId !== candidate.providerId ||
          session.modelId !== candidate.modelId
        )
          return;
        await this.#startCommandTurn(runtime, { kind: 'compact' });
      }).catch(this.#onError);
    });
    this.#autoContinueTimers = new AutoContinueTimers(
      (sessionId) => this.#autoContinueDue(sessionId),
      options.autoContinue?.now,
    );
    this.#reviewFindings = options.reviewFindings;
    this.#onUsage = options.onUsage;
    this.#approvalRules = options.approvalRules;
    this.#profile = options.profile;
  }

  /** 引擎会话的配置：存下的配置加上这个会话的应用级工具（适配器能挂时）。 */
  async #engineConfig(
    sessionId: SessionId,
    config: SessionConfig,
    rules?: RulePlan | undefined,
    engineSessionId?: string,
  ): Promise<SessionConfig> {
    const existing = engineSessionId === undefined ? undefined : this.#runtimes.get(sessionId);
    const resumeEngineVersion =
      existing !== undefined && existing.engineSessionId === engineSessionId
        ? this.#events.engineVersion(sessionId)
        : undefined;
    const withVersion =
      resumeEngineVersion === undefined ? config : { ...config, resumeEngineVersion };
    // 规则文件（0.68.0）：进引擎说明的那种随配置交过去，每次建立或恢复都按当时的文件。
    const withRules =
      rules?.text !== undefined && rules.rules.channel === 'instructions'
        ? { ...withVersion, ruleInstructions: rules.text }
        : withVersion;
    // 项目的连接器（0.74.0）：按会话所在的工作区，不按 cwd（worktree 里的会话 cwd 不在项目根下）。
    const workspaceId = this.workspaceOf(sessionId);
    const connectors =
      workspaceId === undefined ? undefined : this.#projectConnectors?.(workspaceId);
    const withConnectors =
      connectors === undefined || connectors.length === 0
        ? withRules
        : { ...withRules, connectors };
    // 角色对引擎工具的限制：按会话的角色（分支、子会话沿用），每次建立或恢复都按当时的角色文件。
    const engineTools = await this.#engineTools?.(sessionId);
    if (engineTools === undefined) this.#roleLimits.delete(sessionId);
    else this.#roleLimits.set(sessionId, engineTools);
    const withRole =
      engineTools === undefined ? withConnectors : { ...withConnectors, engineTools };
    // 环境变量（0.130.0）：按会话的环境，每次建立或恢复都按当时存的值。
    const environmentId =
      this.#storage.sessions.get(sessionId)?.environmentId ??
      this.#creating.get(sessionId)?.environmentId;
    const env =
      environmentId === undefined ? undefined : await this.#environmentVariables?.(environmentId);
    const withEnv =
      env === undefined || Object.keys(env).length === 0 ? withRole : { ...withRole, env };
    // 护栏（0.86.0）：只有认 Codex hooks 的来源挂；别的引擎不受影响。
    const guardrails =
      this.#guardrails !== undefined && this.#adapter.hookDialect?.(config.providerId) === 'codex'
        ? this.#guardrails.sessionHooks(workspaceId as WorkspaceId | undefined, config.cwd)
        : undefined;
    // 生命周期钩子（0.137.0）：Codex 挂转发命令 hook（与护栏的并在一起），Claude 给进程内接点。
    const hookInfo = {
      providerId: config.providerId,
      cwd: config.cwd,
      ...(workspaceId !== undefined && { workspaceId: workspaceId as WorkspaceId }),
    };
    const taps =
      this.#hooks !== undefined && this.#adapter.hookDialect?.(config.providerId) === 'codex'
        ? await this.#hooks.codexHooks(sessionId, hookInfo)
        : [];
    const engineHooks = [...(guardrails?.hooks ?? []), ...taps];
    const disabledHooks = guardrails?.disabledHooks ?? [];
    const withHooks =
      engineHooks.length === 0 && disabledHooks.length === 0
        ? withEnv
        : { ...withEnv, hooks: engineHooks, disabledHooks };
    const withTap =
      this.#hooks !== undefined && this.#adapter.hookCallbacks?.(config.providerId) === true
        ? { ...withHooks, hookTap: this.#hooks.claudeTap(sessionId) }
        : withHooks;
    // 主动派子智能体：每次建立或恢复都按当时的设置。
    const withGuardrails =
      this.#proactiveSubagents?.() === true ? { ...withTap, proactiveSubagents: true } : withTap;
    if (this.#adapter.appTools !== true) return withGuardrails;
    const frozenContext =
      workspaceId === undefined
        ? undefined
        : await this.#contexts?.prepare(sessionId, {
            providerId: config.providerId,
            workspaceId,
            cwd: config.cwd,
            ...(engineSessionId !== undefined && { engineSessionId }),
          });
    const appTools = this.#appTools?.grant(sessionId);
    if (appTools === undefined) return withGuardrails;
    const supply = this.#appTools?.supply;
    const withTools = {
      ...withGuardrails,
      appTools,
      ...(supply && { contextSupply: (view: 'layered' | 'dispatch') => supply(sessionId, view) }),
    };
    if (
      frozenContext?.receipt.channel !== 'instructions' &&
      (frozenContext !== undefined ||
        this.#adapter.appToolsContextInPrompt?.(config.providerId) !== true)
    ) {
      this.#contextInPrompt.delete(sessionId);
      return withTools;
    }
    this.#contextInPrompt.add(sessionId);
    const context = await this.#appTools?.context?.(sessionId);
    return {
      ...withTools,
      ...(context !== undefined && { appToolsContext: context }),
    };
  }

  /** 这个会话的应用级工具上下文在引擎的系统说明里（`appToolsContextInPrompt`），MCP 说明不再带它。 */
  appToolsContextInPrompt(sessionId: SessionId): boolean {
    return this.#contextInPrompt.has(sessionId);
  }

  /**
   * 这个目录交给这个来源时的规则文件（0.68.0）。没接上规则文件、或承载这个来源的引擎没声明读哪些时 `undefined`；找文件出错只记
   * 告警，不让建立或恢复会话失败。
   */
  async #rulePlan(
    cwd: string,
    providerId: string,
    target: CustomTarget,
    profile?: () => Promise<ProfileVersionRef | undefined>,
  ): Promise<RulePlan | undefined> {
    const options = this.#ruleFiles;
    if (options === undefined || this.#adapter.ruleFiles === undefined) return undefined;
    let engine: Awaited<ReturnType<NonNullable<AgentRuntimeAdapter['ruleFiles']>>>;
    try {
      // 只有声明了读哪些规则文件的引擎参与（echo 等测试引擎不声明）。
      engine = await this.#adapter.ruleFiles(providerId);
      if (engine === undefined) return undefined;
    } catch (error) {
      this.#onWarning('failed to read rule files', { cwd, providerId, error: errorText(error) });
      return undefined;
    }
    // 用户的说明（0.78.0）与编码纪律：找规则文件出错时照样交。
    let custom: CustomPlan | undefined;
    try {
      custom = await this.#customInstructions?.plan({
        ...target,
        codingDiscipline: engine.codingGuidance !== true,
      });
    } catch (error) {
      this.#onWarning('failed to compose custom instructions', { error: errorText(error) });
    }
    let found: FoundRuleFile[] = [];
    try {
      found = await options.discover(cwd);
    } catch (error) {
      this.#onWarning('failed to read rule files', { cwd, providerId, error: errorText(error) });
      if (custom === undefined) return undefined;
    }
    const plan = withCustomInstructions(
      planRules(found, { providerId, engine, enabled: options.enabled?.() !== false }),
      custom,
      engine,
    );
    // 档案版本（0.85.0）：随这份规则记下。
    return withProfileVersion(plan, await profile?.());
  }

  /** 这个工作区现在的档案版本（0.85.0）；没有档案服务或取不到时 `undefined`（告警）。 */
  async #profileVersion(workspaceId: string): Promise<ProfileVersionRef | undefined> {
    if (this.#profile === undefined) return undefined;
    try {
      return await this.#profile.ensure(workspaceId);
    } catch (error) {
      this.#onWarning('failed to record the tuning profile', {
        workspaceId,
        error: errorText(error),
      });
      return undefined;
    }
  }

  /**
   * 建立或恢复引擎会话之后要写的 `session.rules`（0.68.0）；不用写时 `undefined`。`fresh`：新建的引擎会话（建会话、接力新建、
   * 分支），一定写。随消息补的：给过这个引擎会话的不再带正文（它的历史里有），没给过的带上，等下一条消息交出去；分出来的会话
   * （`inherited`）沿用被分会话的引擎历史，也不带。列表与要交的正文都没变时不写。
   */
  #rulesInput(
    sessionId: SessionId,
    plan: RulePlan | undefined,
    engineSessionId: string,
    {
      fresh,
      inherited = false,
      redeliver = false,
    }: {
      fresh: boolean;
      inherited?: boolean;
      /** 引擎压缩过上下文（`RulesState.compacted`）：给过的也再带正文，照样写。 */
      redeliver?: boolean;
    },
  ): AppendInput | undefined {
    const receipt = this.#contexts?.bind(sessionId, engineSessionId);
    if (receipt !== undefined)
      this.#events.append(sessionId, { type: 'session.context', source: 'host', payload: receipt });
    if (plan === undefined) return undefined;
    const state = this.#events.rulesState(sessionId);
    // 一个规则文件都没有、之前也没记过：不写。
    if (
      plan.rules.files.length === 0 &&
      plan.rules.custom === undefined &&
      state?.rules === undefined
    ) {
      return undefined;
    }
    const delivered = !fresh && !redeliver && state?.sentTo.includes(engineSessionId) === true;
    const context =
      plan.rules.channel === 'message' && !inherited && !delivered ? plan.text : undefined;
    const pending = state?.pending;
    const samePending =
      context === undefined
        ? pending === undefined
        : pending?.engineSessionId === engineSessionId && pending.context === context;
    if (!fresh && !redeliver && samePending && sameRules(state?.rules, plan.rules))
      return undefined;
    return {
      type: 'session.rules',
      source: 'host',
      payload: {
        ...plan.rules,
        engineSessionId,
        ...(context !== undefined && { context }),
      },
    };
  }

  /**
   * 引擎压缩上下文之后重新补规则正文（`RulesState.compacted`）：按现在的规则文件写一条带正文的 `session.rules`，随这一回合的消息
   * 交出去。现在不随消息交了（规则文件都关了、换了能放进说明的引擎）就不写，标记留到下一次带正文的 `session.rules`。
   */
  async #redeliverRules(runtime: SessionRuntime): Promise<void> {
    const record = this.#record(runtime);
    const plan = await this.#rulePlan(record.cwd, record.providerId, customTarget(record), () =>
      this.#profileVersion(record.workspaceId),
    );
    if (plan?.rules.channel !== 'message') return;
    const input = this.#rulesInput(runtime.id, plan, runtime.engineSessionId, {
      fresh: false,
      redeliver: true,
    });
    if (input !== undefined) this.#write(runtime, [input]);
  }

  /**
   * Host 启动对账，在接受任何命令之前调用一次。上次 Host 非正常退出时：残留的未决审批结为
   * `expired`（`host_restarted`）；停在活动状态的会话补齐未收尾的工具、以 `interrupted` 结束回合并
   * 回到 `idle`（#15）；“已接受、未确认引擎收到”的发送回执标为 `unknown`，不自动重发。引擎会话都
   * 没有挂上，下一次 `send` 前自动 resume。
   */
  recover(): RecoveryReport {
    this.#assertOpen();
    const report: RecoveryReport = {
      expiredApprovals: 0,
      interruptedSessions: [],
      unknownSends: 0,
    };
    for (const snapshot of this.#events.recoverySnapshots()) {
      const { id: sessionId, parentSessionId } = snapshot.session;
      const { state, activeTurn, subagent } = snapshot.session;
      const active = ACTIVE_STATES.includes(state);
      if (
        state === 'idle' &&
        snapshot.session.interruptedTurn?.auto &&
        snapshot.session.readOnly === undefined &&
        snapshot.session.archivedAt === undefined
      ) {
        this.#restartContinuations.set(sessionId, snapshot.session.interruptedTurn.turnId);
      }
      if (!active && state === 'idle' && subagent?.status === 'running') {
        // 子会话还没开始过回合就随 Host 退出了：引擎侧的子 agent 不在了，免得一直显示“运行中”（domain-model §4.5）。
        this.#events.appendMany(sessionId, [
          engineError(
            {
              category: 'engine_exited',
              message: 'host restarted before the sub-agent session started a turn',
            },
            true,
          ),
          stateChanged('idle', 'error', 'engine_exited'),
        ]);
        this.#mirror(sessionId, parentSessionId as SessionId);
        continue;
      }
      // 额度恢复后自动继续（0.119.0）：计时器只在内存里，按快照重新排；早已过了时刻的随即发出。
      const autoContinue = snapshot.session.autoContinue;
      if (!active && this.#events.routingState(sessionId)?.pending !== undefined) {
        this.#routingRecovery.add(sessionId);
      }
      if (autoContinue !== undefined && !active) {
        this.#autoContinueTimers.set(sessionId, autoContinue.resumeAt);
      }
      // 等待中的待发消息（含回合刚完成、下一条还没来得及发出的）一律暂停，等用户继续（domain-model §4.6）。
      const holds = settlePendings(snapshot, () => 'held');
      if (
        !active &&
        snapshot.pendingApprovals.length === 0 &&
        (snapshot.pendingQuestions ?? []).length === 0
      ) {
        if (holds.length > 0) this.#events.appendMany(sessionId, holds);
        continue;
      }

      const inputs = [
        ...resolveAll(snapshot.pendingApprovals, 'expired', { reason: 'host_restarted' }),
        ...cancelQuestions(snapshot, 'host_restarted'),
      ];
      if (active) {
        if (activeTurn) {
          inputs.push(
            ...finishTurn(
              activeTurn.turnId,
              this.#openToolsFromEvents(sessionId, activeTurn.turnId),
              'interrupted',
              durationSince(activeTurn.startedAt),
              undefined,
              (state !== 'cancelling' ||
                snapshot.session.interruptedTurn?.turnId === activeTurn.turnId) &&
                canContinueInterrupted(snapshot.session)
                ? 'manual'
                : undefined,
            ),
          );
        }
        inputs.push(stateChanged(state, 'idle', 'host_restarted'));
        report.interruptedSessions.push(sessionId);
      }
      inputs.push(...holds);
      this.#events.appendMany(sessionId, inputs);
      report.expiredApprovals += snapshot.pendingApprovals.length;
      if (parentSessionId !== undefined) {
        this.#mirror(sessionId, parentSessionId);
      }
    }
    report.unknownSends = this.#storage.sendReceipts.markAcceptedAsUnknown(isoNow());
    return report;
  }

  async composerCatalog(
    sessionId: SessionId,
    enabledSkills: (cwd: string) => Promise<Array<{ name: string; description: string }>>,
  ): Promise<MethodResult<'session.composerCatalog'>> {
    const record = this.#storage.sessions.get(sessionId);
    if (!record) throw new HostError('SESSION_NOT_FOUND', `session ${sessionId} not found`);
    const runtime = this.#runtimes.get(sessionId);
    const provider = this.#storage.providers.get(record.providerId);
    const hasSkills = provider && (this.#featuresOf(provider.kind)?.skills ?? this.#adapter.skills);
    const [skills, commands] = await Promise.all([
      hasSkills ? enabledSkills(record.cwd) : [],
      runtime?.attachment ? this.#adapter.listCommands?.(runtime.engineSessionId) : [],
    ]);
    return {
      skills: skills.map(({ name, description }) => ({ name, description })),
      commands: commands ?? [],
    };
  }

  /** 会话所在的工作区：存储里的，或正在建、还没写进存储的；都不是时 `undefined`。 */
  workspaceOf(sessionId: SessionId): string | undefined {
    return (
      this.#storage.sessions.get(sessionId)?.workspaceId ??
      this.#creating.get(sessionId)?.workspaceId
    );
  }

  /** 生命周期钩子（0.137.0）用的会话信息；会话不存在时 `undefined`。 */
  hookInfo(sessionId: SessionId): HookSessionInfo | undefined {
    const record = this.#storage.sessions.get(sessionId);
    const session = this.#events.snapshot(sessionId)?.session;
    if (record === undefined || session === undefined) return undefined;
    return {
      providerId: session.providerId,
      cwd: session.cwd,
      workspaceId: record.workspaceId as WorkspaceId,
      ...(session.activeTurn !== undefined && { turnId: session.activeTurn.turnId }),
      ...(session.permissionMode !== undefined && { permissionMode: session.permissionMode }),
      ...(record.parentSessionId !== undefined && { child: true }),
    };
  }

  /** 一条 hook 起了作用（0.137.0）：写 `hook.outcome`。会话不在或已关闭时丢掉。 */
  hookOutcome(sessionId: SessionId, outcome: HookOutcome): void {
    if (this.#disposed) return;
    const runtime = this.#runtimes.get(sessionId);
    if (runtime === undefined) return;
    const parsed = HookOutcomeSchema.safeParse(outcome);
    if (!parsed.success) {
      this.#onWarning('dropped a malformed hook outcome', { sessionId });
      return;
    }
    this.#write(runtime, [{ type: 'hook.outcome', source: 'host', payload: parsed.data }]);
  }

  /** Host 执行的护栏检查程序拦下一步（0.137.0，Claude 会话）：同引擎报的 `guardrail.blocked`。 */
  hookGuardrail(sessionId: SessionId, marker: GuardrailMarker): void {
    if (this.#disposed) return;
    const runtime = this.#runtimes.get(sessionId);
    if (runtime === undefined) return;
    this.#guardrailBlocked(runtime, {
      type: 'guardrail.blocked',
      engineSessionId: runtime.engineSessionId,
      ...marker,
    });
  }

  /**
   * Host 兜底的 Stop 要求 Agent 接着做（0.137.0）：以一条 `from.hook` 的消息开后续回合，条件同修复回合（会话空闲、用户没有新的
   * 消息或操作）。
   */
  continueAfterHook(
    sessionId: SessionId,
    text: string,
    hookId: string,
    sentBy: ClientIdentity,
  ): Promise<{ turnId: TurnId } | { skipped: string }> {
    return this.startRepairTurn(sessionId, {
      content: [{ type: 'text', text }],
      sentBy,
      from: { sessionId, kind: 'report', hook: { event: 'Stop', hookId } },
    });
  }

  /** 正在建、还没写进存储的会话的工作区与来历；不是正在建的会话时 `undefined`。 */
  creating(sessionId: SessionId): CreatingSession | undefined {
    return this.#creating.get(sessionId);
  }

  /**
   * 会话的工具预设：自己记录里的（或正在建的会话将要写进去的），子会话（引擎派出的子 agent）沿用父会话的。没有选过（以前建的会话、
   * 调用方不明）时 `undefined`，等同 `full`。
   */
  toolPresetOf(sessionId: SessionId): ToolPreset | undefined {
    let record: Pick<SessionRecord, 'parentSessionId' | 'toolPreset'> | undefined =
      this.#storage.sessions.get(sessionId) ?? this.#creating.get(sessionId);
    for (let depth = 0; depth < 8 && record?.parentSessionId !== undefined; depth += 1) {
      record = this.#storage.sessions.get(record.parentSessionId);
    }
    return record?.toolPreset as ToolPreset | undefined;
  }

  /**
   * `session.create`：先建引擎会话，成功后才写 `session.created`（#1）。返回的会话是 `idle`、
   * `lastSeq` 为 1。
   */
  async create(
    params: MethodParams<'session.create'>,
    options: {
      openedBy?: SessionId;
      role?: string;
      toolPreset?: ToolPreset;
      /** 自动化运行开的会话（0.66.0）：记进 `origin`，`Session.automation` 由它来。 */
      automation?: SessionAutomation;
      /** 第二意见的会话（0.75.0）：记进 `origin`，`Session.opinionOf` 由它来；目录是按 `snapshot` 新开的 worktree。 */
      opinion?: OpinionSessionOptions;
      /** 频道的协调者或线程（0.120.0）：记进 `origin`，`Session.channel` 由它来。 */
      channel?: SessionChannel;
      /** 用这个会话的目录、额外目录与环境（Agent 分出自己时的接力材料方式，`agentFork`），不新开 worktree。 */
      sameDirectoryAs?: SessionId;
      history?: HistoryContinuation;
      creation?: { owner: string; params: string };
    } = {},
  ): Promise<Session> {
    this.#assertOpen();
    const startedAt = this.#startup?.now();
    const provider = this.#storage.providers.get(params.providerId);
    if (!provider) {
      throw new HostError('PROVIDER_NOT_FOUND', `provider ${params.providerId} not found`);
    }
    const workspace = await this.#createWorkspace(params);
    const chat = this.#chats?.isChats(workspace) === true;
    await assertDirectory(workspace.rootPath);
    await this.#episodes?.catchUp(workspace.id);
    const permissionMode = this.#permissionMode(params.permissionMode);
    // 工具预设（0.61.0）：明说的，或 Agent 开的会话沿用开它的会话的；都没有时不记（等同 full）。
    const chosen = params.toolPreset ?? options.toolPreset;
    const toolPreset =
      chosen !== undefined
        ? normalizeToolPreset(chosen)
        : options.openedBy === undefined
          ? undefined
          : this.toolPresetOf(options.openedBy);
    const origin = this.#claimTask(params, workspace.id);
    try {
      return await this.#create(
        params,
        workspace,
        chat,
        provider,
        permissionMode,
        origin,
        options.openedBy,
        options.role,
        toolPreset,
        options.automation,
        options.opinion,
        options.channel,
        options.sameDirectoryAs,
        startedAt,
        options.history,
        options.creation,
      );
    } finally {
      if (origin) this.#startingTasks.delete(origin.taskId);
    }
  }

  /**
   * 新会话所在的工作区。不带 `workspaceId`（0.39.0）时是“对话”工作区（没有就建）；对话里的会话不能带环境或新开 worktree。
   */
  async #createWorkspace(params: MethodParams<'session.create'>): Promise<WorkspaceRecord> {
    const invalid = (path: string, message: string) =>
      new HostError('INVALID_PARAMS', message, { issues: [{ path: [path], message }] });
    let workspace: WorkspaceRecord | undefined;
    if (params.workspaceId === undefined) {
      if (this.#chats === undefined) {
        throw invalid('workspaceId', 'this host needs a workspaceId (no chat sessions)');
      }
      workspace = await this.#chats.workspace(this.#storage, isoNow());
    } else {
      workspace = this.#storage.workspaces.get(params.workspaceId);
      if (!workspace || workspace.removedAt !== undefined) {
        throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${params.workspaceId} not found`);
      }
    }
    if (this.#chats?.isChats(workspace) === true) {
      if (params.environmentId !== undefined) {
        throw invalid('environmentId', 'a chat session has no environment');
      }
      if (params.worktree === 'new')
        throw invalid('worktree', 'a chat session has no git worktree');
    }
    return workspace;
  }

  /**
   * `session.create` 的 `origin`（0.16.0，domain-model §3.11）：提出建议的会话要在、与新会话同一个工作区，这项建议要在、还是
   * `suggested`，而且没有别的 `session.create` 正在开它；否则 `INVALID_PARAMS`。通过后占住它，直到建完或失败。
   */
  #claimTask(
    params: MethodParams<'session.create'>,
    workspaceId: string,
  ): MethodParams<'session.create'>['origin'] {
    const origin = params.origin;
    if (origin === undefined) return undefined;
    const fail = (message: string) =>
      new HostError('INVALID_PARAMS', message, { issues: [{ path: ['origin'], message }] });
    if (!this.#adapter.suggestedTasks) throw fail('this host engine does not suggest tasks');
    const parent = this.#storage.sessions.get(origin.sessionId);
    if (!parent || parent.workspaceId !== workspaceId) {
      throw fail(`session ${origin.sessionId} is not in workspace ${workspaceId}`);
    }
    const task = this.#events.suggestedTask(origin.sessionId, origin.taskId);
    if (task?.status !== 'suggested' || this.#startingTasks.has(origin.taskId)) {
      throw fail(`task ${origin.taskId} is not waiting to be started`);
    }
    this.#startingTasks.add(origin.taskId);
    return origin;
  }

  async #create(
    params: MethodParams<'session.create'>,
    workspace: { id: string; rootPath: string },
    chat: boolean,
    provider: { id: string; defaultModelId: string },
    permissionMode: PermissionMode | undefined,
    origin: MethodParams<'session.create'>['origin'],
    openedBy: SessionId | undefined,
    role: string | undefined,
    toolPreset: ToolPreset | undefined,
    automation?: SessionAutomation,
    opinion?: OpinionSessionOptions,
    channel?: SessionChannel,
    sameDirectoryAs?: SessionId,
    /** `session.create` 到达的时刻（startup-timing.ts）。 */
    startedAt?: number,
    history?: HistoryContinuation,
    creation?: { owner: string; params: string },
  ): Promise<Session> {
    const sessionId = params.sessionId ?? newId('ses');
    const shared =
      sameDirectoryAs === undefined ? undefined : this.#storage.sessions.get(sameDirectoryAs);
    // 环境会话（0.15.0，domain-model §3.10）：先准备目录（worktree），失败时什么都不留。对话（0.39.0）是新建的空文件夹。第二意见
    // （0.75.0）是原会话目录的快照。
    const prepared: PreparedEnvironment =
      history?.directory !== undefined
        ? { cwd: history.directory, extraRoots: [], worktrees: [], undo: async () => {} }
        : chat
          ? await this.#chatDirectory(sessionId)
          : opinion !== undefined
            ? await this.#prepareSnapshot(sessionId, workspace.id, opinion.snapshot)
            : shared !== undefined
              ? sharedDirectory(shared)
              : await this.#prepareEnvironment(params, sessionId, workspace, provider.id, channel);
    if (startedAt !== undefined) this.#startup?.begin(sessionId, startedAt);
    this.#startup?.mark(sessionId, 'prepared');
    const config: SessionConfig = {
      cwd: prepared.cwd,
      providerId: provider.id,
      modelId: params.modelId ?? provider.defaultModelId,
    };
    if (params.reasoningEffort !== undefined) config.reasoningEffort = params.reasoningEffort;
    if (this.#fastFor(provider.id, config.modelId, params.fast)) config.fast = true;
    if (permissionMode !== undefined) config.permissionMode = permissionMode;
    if (prepared.extraRoots.length > 0) config.additionalRoots = prepared.extraRoots;
    const recordOrigin: SessionRecord['origin'] =
      history?.origin ??
      origin ??
      (opinion !== undefined
        ? {
            kind: 'second_opinion',
            sessionId: opinion.of.sessionId,
            opinionId: opinion.of.opinionId,
            ...(role !== undefined && { role }),
          }
        : automation !== undefined
          ? { kind: 'automation', ...automation }
          : channel !== undefined
            ? { kind: 'channel', channelId: channel.channelId, channelRole: channel.role }
            : openedBy === undefined
              ? undefined
              : { kind: 'agent', sessionId: openedBy, ...(role !== undefined && { role }) });
    let engineSession: Awaited<ReturnType<AgentRuntimeAdapter['createSession']>>;
    this.#creating.set(sessionId, {
      cwd: config.cwd,
      workspaceId: workspace.id,
      providerId: provider.id,
      ...(recordOrigin !== undefined && { origin: recordOrigin }),
      ...(toolPreset !== undefined && { toolPreset }),
      ...(prepared.environmentId !== undefined && { environmentId: prepared.environmentId }),
    });
    // 档案版本（0.85.0）：不论引擎读不读规则文件都记进会话。引擎用不到它，和建引擎会话同时取，建好之后再记进规则。
    const profile = this.#profileVersion(workspace.id);
    let rules = await this.#rulePlan(
      config.cwd,
      provider.id,
      customTarget({ origin: recordOrigin }),
    );
    this.#startup?.mark(sessionId, 'rules');
    let profileVersion: ProfileVersionRef | undefined;
    try {
      if (history?.engineSessionId !== undefined) {
        try {
          engineSession = await this.#adapter.resumeSession(
            history.engineSessionId,
            await this.#engineConfig(sessionId, config, rules, history.engineSessionId),
          );
          history.origin.via = 'native';
          history.origin.externalSessionId = engineSession.engineSessionId;
        } catch {
          history.origin.via = 'handoff';
          engineSession = await this.#adapter.createSession(
            await this.#engineConfig(sessionId, config, rules),
          );
        }
      } else
        engineSession = await this.#adapter.createSession(
          await this.#engineConfig(sessionId, config, rules),
        );
      this.#startup?.mark(sessionId, 'engine');
      profileVersion = await profile;
      rules = withProfileVersion(rules, profileVersion);
    } catch (error) {
      this.#startup?.drop(sessionId);
      this.#creating.delete(sessionId);
      this.#contexts?.forget([sessionId]);
      await prepared.undo();
      const info = engineErrorInfo(error);
      throw new HostError('ENGINE_ERROR', info.message, info);
    }

    const now = isoNow();
    const modelId = engineSession.modelId ?? config.modelId;
    const reasoningEffort = engineSession.reasoningEffort ?? config.reasoningEffort;
    try {
      const record: SessionRecord = {
        id: sessionId,
        workspaceId: workspace.id,
        cwd: config.cwd,
        engine: this.#engine,
        engineSessionId: engineSession.engineSessionId,
        providerId: provider.id,
        modelId,
        title: '',
        titleSource: 'first_prompt',
        state: 'idle',
        lastSeq: 0,
        createdAt: now,
        updatedAt: now,
      };
      if (reasoningEffort !== undefined) record.reasoningEffort = reasoningEffort;
      if (config.fast === true) record.fast = true;
      if (permissionMode !== undefined) record.permissionMode = permissionMode;
      if (prepared.environmentId !== undefined) record.environmentId = prepared.environmentId;
      if (prepared.extraRoots.length > 0) record.extraRoots = prepared.extraRoots;
      if (prepared.worktrees.length > 0) record.worktrees = prepared.worktrees;
      if (recordOrigin !== undefined) record.origin = recordOrigin;
      if (toolPreset !== undefined) record.toolPreset = toolPreset;
      if (profileVersion !== undefined) record.profileVersionId = profileVersion.id;
      this.#storage.transaction(() => {
        this.#storage.sessions.insert(record);
        if (creation)
          this.#storage.db
            .prepare('INSERT INTO session_create_requests (session_id,owner,params) VALUES (?,?,?)')
            .run(sessionId, creation.owner, creation.params);
      });
      this.#events.append(sessionId, {
        type: 'session.created',
        source: 'host',
        payload: {
          workspaceId: workspace.id as WorkspaceId,
          cwd: config.cwd,
          providerId: provider.id,
          modelId,
          ...(history !== undefined && {
            origin: {
              kind: 'history' as const,
              sessionId: history.origin.sessionId,
              via: history.origin.via,
              ...(history.origin.workspaceSnapshot && {
                workspaceSnapshot: history.origin.workspaceSnapshot,
              }),
              syncContinuation: history.origin.syncContinuation,
            },
            ...(history.origin.via === 'handoff' &&
              history.context !== undefined && { historyContext: history.context }),
          }),
          ...(reasoningEffort !== undefined && { reasoningEffort }),
          ...(config.fast === true && { fast: true }),
          ...(permissionMode !== undefined && { permissionMode }),
          ...(prepared.environmentId !== undefined && { environmentId: prepared.environmentId }),
          ...(prepared.extraRoots.length > 0 && { extraRoots: prepared.extraRoots }),
          ...(prepared.worktrees.length > 0 && { worktrees: prepared.worktrees }),
          ...(engineSession.engineVersion !== undefined && {
            engineVersion: engineSession.engineVersion,
          }),
          ...(openedBy !== undefined && {
            openedBy: { sessionId: openedBy, ...(role !== undefined && { role }) },
          }),
          ...(opinion !== undefined && { opinionOf: opinion.of }),
          ...(toolPreset !== undefined && { toolPreset }),
        },
      });
      const rulesInput = this.#rulesInput(sessionId, rules, engineSession.engineSessionId, {
        fresh: true,
      });
      if (rulesInput !== undefined) this.#events.append(sessionId, rulesInput);
    } catch (error) {
      // 会话没建成，尽力回收引擎会话与 worktree。
      this.#startup?.drop(sessionId);
      await this.#adapter.close(engineSession.engineSessionId).catch(this.#onError);
      await prepared.undo();
      throw error;
    } finally {
      this.#creating.delete(sessionId);
    }

    if (origin !== undefined) {
      this.#events.append(origin.sessionId, {
        type: 'task.started',
        source: 'host',
        payload: { taskId: origin.taskId, sessionId },
      });
    }
    const runtime = this.#runtime(sessionId);
    try {
      this.#attach(runtime);
    } catch (error) {
      this.#engineFailed(runtime, engineErrorInfo(error));
    }
    this.#startup?.mark(sessionId, 'created');
    return this.#snapshot(runtime).session;
  }

  /**
   * 第二意见的目录（0.75.0，domain-model §3.30）：在 `<worktreesDir>/<会话 ID>/` 下从原会话目录的 `head` 新开 worktree，再把文件换成
   * 快照（`tree`）。失败时什么都不留，抛 `WorktreeError`（说明是 git 的原文）。
   */
  async #prepareSnapshot(
    sessionId: SessionId,
    workspaceId: string,
    snapshot: OpinionSessionOptions['snapshot'],
  ): Promise<PreparedEnvironment> {
    if (this.#worktreesDir === undefined)
      throw new WorktreeError('this host has no place for worktrees');
    const dir = join(this.#worktreesDir, sessionId);
    let created: CreatedWorktree | undefined;
    const undo = async () => {
      if (created !== undefined) await removeWorktree(created, dir).catch(this.#onError);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      created = await createWorktree({
        workspaceRoot: snapshot.from,
        dir,
        index: 1,
        branch: `wevir/opinion-${sessionId.slice(-8).toLowerCase()}`,
        commit: snapshot.head,
      });
      await restoreSnapshot(created.root, snapshot.tree);
      return {
        cwd: created.path,
        extraRoots: [],
        worktrees: [
          { workspaceId: workspaceId as WorkspaceId, path: created.path, branch: created.branch },
        ],
        undo,
      };
    } catch (error) {
      await undo();
      throw error;
    }
  }

  /** 对话的文件夹（0.39.0）：`<对话工作区>/<会话 ID>`，新建、空的。 */
  async #chatDirectory(sessionId: SessionId): Promise<PreparedEnvironment> {
    const chats = this.#chats;
    if (chats === undefined) throw new Error('chat sessions are not configured');
    const dir = await chats.createSessionDir(sessionId);
    return { cwd: dir.path, extraRoots: [], worktrees: [], undo: dir.undo };
  }

  /**
   * 按环境准备会话的目录（0.15.0，domain-model §3.10）。不带环境、也不要 worktree 时就是工作区目录。带环境时 `workspaceId`
   * 要是主文件夹；`worktree: 'new'`（0.18.0）等于只有这个工作区一个文件夹、要新开 worktree 的环境，只是不记 `environmentId`。
   * 不带环境时，项目的其他源文件夹（0.64.0，`Workspace.extraFolders`）原样跟在后面作为额外的可写目录（不开 worktree），引擎
   * 不支持 `additionalRoots` 时不给；带环境时只用环境的文件夹，只有助理的会话（`channel`）用它自己的环境时也带上助理授权的文件夹。
   * 依次处理每个文件夹，要新开 worktree 的在 `<worktreesDir>/<会话 ID>/` 下开。任何一步失败都撤回已建的 worktree 并回
   * `INVALID_PARAMS`（工作区不在时 `WORKSPACE_NOT_FOUND`）。
   */
  async #prepareEnvironment(
    params: MethodParams<'session.create'>,
    sessionId: SessionId,
    workspace: { id: string; rootPath: string },
    providerId: string,
    channel?: SessionChannel,
  ): Promise<PreparedEnvironment> {
    const rootPath = workspace.rootPath;
    const kind = this.#storage.providers.get(providerId)?.kind;
    const projectFolders =
      (params.environmentId === undefined || channel !== undefined) &&
      kind !== undefined &&
      this.#featuresOf(kind)?.additionalRoots === true
        ? (this.#storage.workspaces.get(workspace.id)?.extraFolders ?? [])
        : [];
    for (const folder of projectFolders) await assertDirectory(folder);
    const plain: PreparedEnvironment = {
      cwd: rootPath,
      extraRoots: [...projectFolders],
      worktrees: [],
      undo: async () => {},
    };
    const invalid = (path: string, message: string) =>
      new HostError('INVALID_PARAMS', message, { issues: [{ path: [path], message }] });
    // 出错时指向请求里的哪个字段。
    let field: 'environmentId' | 'worktree';
    let folders: readonly { workspaceId: string; worktree: string }[];
    let environmentId: EnvironmentId | undefined;
    if (params.environmentId !== undefined) {
      if (params.worktree === 'new') {
        throw invalid('worktree', 'worktree cannot be combined with environmentId');
      }
      const environment = this.#storage.environments.get(params.environmentId);
      if (!environment) {
        throw new HostError(
          'ENVIRONMENT_NOT_FOUND',
          `environment ${params.environmentId} not found`,
        );
      }
      if (environment.folders[0]?.workspaceId !== workspace.id) {
        throw invalid('workspaceId', "workspaceId must be the environment's first folder");
      }
      if (environment.folders.length > 1 && !this.#adapter.additionalRoots) {
        throw invalid(
          'environmentId',
          'this host engine cannot give a session more than one folder',
        );
      }
      field = 'environmentId';
      folders = environment.folders;
      environmentId = environment.id as EnvironmentId;
    } else if (params.worktree === 'new') {
      field = 'worktree';
      folders = [{ workspaceId: workspace.id, worktree: 'new' }];
    } else {
      return plain;
    }
    const created: CreatedWorktree[] = [];
    const dir = this.#worktreesDir === undefined ? undefined : join(this.#worktreesDir, sessionId);
    const undo = async () => {
      for (const worktree of created.reverse()) {
        if (dir !== undefined) await removeWorktree(worktree, dir).catch(this.#onError);
      }
      if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      const paths: string[] = [];
      const worktrees: SessionWorktree[] = [];
      for (const [index, folder] of folders.entries()) {
        const workspace = this.#storage.workspaces.get(folder.workspaceId);
        if (!workspace || workspace.removedAt !== undefined) {
          throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${folder.workspaceId} not found`);
        }
        await assertDirectory(workspace.rootPath);
        if (folder.worktree !== 'new') {
          paths.push(workspace.rootPath);
          continue;
        }
        if (dir === undefined) throw invalid(field, 'this host has no place for worktrees');
        const suffix = worktrees.length === 0 ? '' : `-${worktrees.length + 1}`;
        try {
          const worktree = await createWorktree({
            workspaceRoot: workspace.rootPath,
            dir,
            index: index + 1,
            branch: `wevir/${sessionId.slice(-8).toLowerCase()}${suffix}`,
          });
          created.push(worktree);
          paths.push(worktree.path);
          worktrees.push({
            workspaceId: workspace.id as WorkspaceId,
            path: worktree.path,
            branch: worktree.branch,
          });
        } catch (error) {
          if (!(error instanceof WorktreeError)) throw error;
          throw invalid(
            field,
            `cannot create a worktree for ${workspace.displayName}: ${error.message}`,
          );
        }
      }
      return {
        ...(environmentId !== undefined && { environmentId }),
        cwd: paths[0] ?? rootPath,
        extraRoots: [...paths.slice(1), ...projectFolders],
        worktrees,
        undo,
      };
    } catch (error) {
      await undo();
      throw error;
    }
  }

  /**
   * `session.send`。`clientMessageId` 的幂等检查排在状态检查之前（domain-model §4.2）：同一 ID、同样
   * 的内容返回原结果，不再发给引擎；内容不同返回 `CLIENT_MESSAGE_CONFLICT`。会话活动中时，带 `delivery` 的成为待发消息
   * （R11，domain-model §4.6，不排进命令队列），不带的返回 `SESSION_BUSY`；`error` / `closed` 返回 `INVALID_STATE`。
   *
   * 接受后先写 `user.message`、`turn.started`、（首个回合的）`session.title_changed` 和
   * idle→running，同一事务里记回执 `accepted`，再交给引擎；引擎确认收到后回执改为 `confirmed`。
   * 引擎拒收时会话转 `error`（#10），本次仍返回已接受的 `turnId` 与 `seq`，与重发时的“原结果”一致。
   */
  async send(
    params: MethodParams<'session.send'>,
    sentBy: ClientIdentity,
    options: SendOptions = {},
  ): Promise<MethodResult<'session.send'>> {
    const { from } = options;
    this.#assertOpen();
    this.#startup?.mark(params.sessionId, 'send');
    const runtime = this.#runtime(params.sessionId);
    const { clientMessageId } = params;
    // 计划模式的消息（0.36.0）连同模式一起算指纹；默认模式的照旧只算内容，旧回执照样对得上。
    const fingerprint = requestFingerprint(
      params.collaborationMode === 'plan'
        ? { content: params.content, collaborationMode: 'plan' }
        : params.content,
    );
    // 到达时先查一遍：会话忙就立即返回，不排在进行中的命令（例如等结算的取消）后面。回执只增不删，
    // 在命令队列外读也安全；进入队列后再查一遍。
    const replayed = this.#replay(runtime, clientMessageId, fingerprint);
    if (replayed) return replayed;
    this.#assertNotChild(runtime);
    // 计划模式（0.36.0）：只记 `plan`，`default` 与省略一样。
    const collaborationMode = params.collaborationMode === 'plan' ? 'plan' : undefined;
    if (collaborationMode !== undefined) this.#assertPlanMode(runtime);
    // 图片（0.28.0）：换成 Host 记下的、挪出暂存区。回执的指纹仍按客户端发来的内容算，重发时照样认得出。
    const content = await this.#acceptContent(
      runtime,
      params.content,
      ['content'],
      from?.channel === undefined,
    );
    const accepted = { ...params, content };
    // 审批改道（0.144.0）：只给用户自己发的消息，别的会话、自动化与频道发来的照常排队。
    if (params.declineApproval === true && from === undefined) {
      const redirected = await this.#redirect(runtime, accepted, sentBy, fingerprint);
      if (redirected !== undefined) return redirected;
    }
    const snapshot = this.#snapshot(runtime);
    if (params.delivery !== undefined && ACTIVE_STATES.includes(snapshot.session.state)) {
      return this.#addPending(runtime, accepted, sentBy, fingerprint, options);
    }
    assertSendable(snapshot);
    return this.#serial(runtime, async () => {
      const replayed = this.#replay(runtime, clientMessageId, fingerprint);
      if (replayed) return replayed;
      const snapshot = this.#snapshot(runtime);
      if (params.delivery !== undefined && ACTIVE_STATES.includes(snapshot.session.state)) {
        return this.#addPending(runtime, accepted, sentBy, fingerprint, options);
      }
      assertSendable(snapshot);
      return this.#startTurn(runtime, {
        content,
        sentBy,
        ...(clientMessageId !== undefined && { clientMessageId, fingerprint }),
        ...options,
        ...(collaborationMode !== undefined && { collaborationMode }),
      });
    });
  }

  /**
   * 自动修复的回合（0.65.0，ADR-0008 决策 12）：Host 把检查失败的材料作为一条 `from.repair` 的消息交给 Agent。只在会话空闲、
   * 没有待审批 / 待回答 / 待发消息、目标没在进行时开始（用户的操作优先），否则不开始并返回原因：`user_message`（用户有了新的
   * 消息或操作）、`goal_active`、`session_unavailable`（会话出错、关闭、只读或恢复不了）、`not_repairable`（子会话）。排进命令队列。
   */
  async startRepairTurn(
    sessionId: SessionId,
    input: { content: UserContentPart[]; from: MessageFrom; sentBy: ClientIdentity },
  ): Promise<{ turnId: TurnId } | { skipped: string }> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    if (runtime.parentId !== undefined) return { skipped: 'not_repairable' };
    const blocked = (): string | undefined => {
      const snapshot = this.#snapshot(runtime);
      const { session } = snapshot;
      if (
        session.readOnly !== undefined ||
        session.state === 'error' ||
        session.state === 'closed'
      ) {
        return 'session_unavailable';
      }
      if (
        session.state !== 'idle' ||
        (snapshot.pendingMessages ?? []).length > 0 ||
        snapshot.pendingApprovals.length > 0 ||
        (snapshot.pendingQuestions?.length ?? 0) > 0
      ) {
        return 'user_message';
      }
      if (session.goal?.status === 'active') return 'goal_active';
      return undefined;
    };
    return this.#serial(runtime, async () => {
      if (this.#shuttingDown || this.#disposed) return { skipped: 'session_unavailable' };
      const before = blocked();
      if (before !== undefined) return { skipped: before };
      try {
        if (!runtime.attachment) await this.#autoResume(runtime);
      } catch (error) {
        if (isHostError(error)) return { skipped: 'session_unavailable' };
        throw error;
      }
      const after = blocked();
      if (after !== undefined) return { skipped: after };
      const { turnId } = await this.#startTurn(runtime, {
        content: input.content,
        sentBy: input.sentBy,
        from: input.from,
      });
      return { turnId };
    });
  }

  /**
   * `session.compact`（0.24.0，domain-model §4.7）：开始一个由命令开始的回合，引擎压缩会话的上下文。前提同 `send`（没有排队）。
   */
  compact(sessionId: SessionId): Promise<MethodResult<'session.compact'>> {
    return this.#command(sessionId, 'compact', async () => ({ kind: 'compact' }));
  }

  /**
   * `session.review`：按工作树、分支、提交或自定义说明审查。Git 目标要能在仓库中解析，否则 `INVALID_PARAMS`。
   */
  review(params: MethodParams<'session.review'>): Promise<MethodResult<'session.review'>> {
    const { sessionId, target } = params;
    return this.#command(sessionId, 'review', async (runtime) => {
      if (params.target === 'custom')
        return { kind: 'review', target: 'custom', instructions: params.instructions };
      if (params.target === 'commit') {
        const sha = await resolveReviewCommit(this.#record(runtime).cwd, params.sha);
        if (!sha) throw invalidContent(['sha'], 'unknown or ambiguous commit');
        return { kind: 'review', target: 'commit', sha };
      }
      const repo = await reviewRepo(this.#record(runtime).cwd);
      if (repo === undefined) {
        throw new HostError('INVALID_PARAMS', 'the session directory is not a git repository', {
          issues: [{ path: ['sessionId'], message: 'not a git repository' }],
        });
      }
      if (target === 'uncommitted') return { kind: 'review', target };
      if (repo.baseBranch === undefined) {
        throw new HostError('INVALID_PARAMS', 'no base branch to compare against', {
          issues: [{ path: ['target'], message: 'no base branch' }],
        });
      }
      return { kind: 'review', target: 'branch', baseBranch: repo.baseBranch };
    });
  }

  /**
   * `session.setGoal`（0.35.0，domain-model §3.16）：替换会话的目标，以目标为用户消息开始第一个回合（`turn.started` 的 `trigger` 为
   * `goal`）；之后目标进行中、会话空闲时引擎自己开回合接着做（`#engineTurnStarted`）。前提同 `session.compact`；会话所在的引擎没有
   * 目标时 `INVALID_STATE`，不写事件。
   */
  async setGoal(
    params: MethodParams<'session.setGoal'>,
    sentBy: ClientIdentity,
  ): Promise<MethodResult<'session.setGoal'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    assertSendable(this.#snapshot(runtime));
    const objective = params.objective.trim();
    return this.#serial(runtime, async () => {
      assertSendable(this.#snapshot(runtime));
      await this.#goalEngine(runtime);
      assertSendable(this.#snapshot(runtime));
      return this.#startTurn(runtime, {
        content: [{ type: 'text', text: objective }],
        sentBy,
        goal: {
          objective,
          ...(params.tokenBudget !== undefined && { tokenBudget: params.tokenBudget }),
        },
      });
    });
  }

  /**
   * `session.updateGoal`（0.35.0）：暂停或继续会话的目标。继续时会话空闲则引擎随即开回合（`#engineTurnStarted`）；暂停不打断进行中
   * 的回合。会话没有目标、只读、出错或已关闭时 `INVALID_STATE`；引擎会话没挂上时先自动恢复。目标的变化随引擎的通知写成
   * `session.goal_changed`。
   */
  updateGoal(
    sessionId: SessionId,
    status: 'active' | 'paused',
  ): Promise<MethodResult<'session.updateGoal'>> {
    return this.#goalCommand(sessionId, async (runtime, goals) => {
      if (this.#snapshot(runtime).session.goal === undefined) {
        throw new HostError('INVALID_STATE', 'the session has no goal', {
          state: this.#snapshot(runtime).session.state,
        });
      }
      return { goal: toSessionGoal(await goals.update(runtime.engineSessionId, status)) };
    });
  }

  /** `session.clearGoal`（0.35.0）：清除会话的目标；进行中的回合不受影响。前提同 `session.updateGoal`（不要求有目标）。 */
  clearGoal(sessionId: SessionId): Promise<MethodResult<'session.clearGoal'>> {
    return this.#goalCommand(sessionId, async (runtime, goals) => ({
      cleared: await goals.clear(runtime.engineSessionId),
    }));
  }

  /** 目标的暂停、继续与清除：排在会话的命令队列里，引擎会话挂好、引擎有目标之后执行；引擎的错误转成 `ENGINE_ERROR`。 */
  async #goalCommand<T>(
    sessionId: SessionId,
    run: (
      runtime: SessionRuntime,
      goals: {
        update: (id: string, status: 'active' | 'paused') => Promise<EngineGoal>;
        clear: (id: string) => Promise<boolean>;
      },
    ) => Promise<T>,
  ): Promise<T> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const { session } = this.#snapshot(runtime);
      if (session.readOnly !== undefined) {
        throw new HostError('INVALID_STATE', 'session is read-only', {
          state: session.state,
          readOnly: session.readOnly,
        });
      }
      if (session.state === 'error' || session.state === 'closed') {
        throw new HostError('INVALID_STATE', `session is ${session.state}; resume it first`, {
          state: session.state,
        });
      }
      await this.#goalEngine(runtime);
      const { updateGoal, clearGoal } = this.#adapter;
      if (updateGoal === undefined || clearGoal === undefined) {
        throw new Error('adapter has startGoal but no updateGoal / clearGoal');
      }
      try {
        return await run(runtime, {
          update: (id, status) => updateGoal.call(this.#adapter, id, status),
          clear: (id) => clearGoal.call(this.#adapter, id),
        });
      } catch (error) {
        if (isHostError(error)) throw error;
        const info = engineErrorInfo(error);
        throw new HostError('ENGINE_ERROR', info.message, info);
      }
    });
  }

  /** 目标的方法之前：引擎会话没挂上时先自动恢复（路由要它才知道会话在哪个引擎上），会话所在的引擎没有目标时 `INVALID_STATE`。 */
  async #goalEngine(runtime: SessionRuntime): Promise<void> {
    if (!runtime.attachment) await this.#autoResume(runtime);
    const supported =
      this.#adapter.supports?.(runtime.engineSessionId, 'startGoal') ??
      this.#adapter.startGoal !== undefined;
    if (!supported) {
      throw new HostError('INVALID_STATE', "the session's engine has no goals", {
        state: this.#snapshot(runtime).session.state,
      });
    }
  }

  /**
   * 命令回合的共同部分：会话空闲（否则 `SESSION_BUSY`）、可以发送（`assertSendable`）；引擎会话没挂着时先自动恢复（多引擎的路由
   * 要它才知道会话在哪个引擎上）；会话所在的引擎没有这个方法时 `INVALID_STATE`，不写事件。
   */
  async #command(
    sessionId: SessionId,
    method: SessionCommandMethod,
    prepare: (runtime: SessionRuntime) => Promise<TurnCommand>,
  ): Promise<{ turnId: TurnId; seq: number }> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    assertSendable(this.#snapshot(runtime));
    return this.#serial(runtime, async () => {
      assertSendable(this.#snapshot(runtime));
      if (!runtime.attachment) {
        await this.#autoResume(runtime);
        assertSendable(this.#snapshot(runtime));
      }
      const supported =
        this.#adapter.supports?.(runtime.engineSessionId, method) ??
        this.#adapter[method] !== undefined;
      if (!supported) {
        throw new HostError(
          'INVALID_STATE',
          method === 'compact'
            ? "the session's engine cannot compact its context"
            : "the session's engine cannot review code",
          { state: this.#snapshot(runtime).session.state },
        );
      }
      const command = await prepare(runtime);
      // 准备期间（读 git）引擎可能已经报了退出。
      assertSendable(this.#snapshot(runtime));
      return this.#startCommandTurn(runtime, command);
    });
  }

  /**
   * 由命令开始的回合（0.24.0，domain-model §4.7）：同 `#startTurn`，但没有 `user.message`、不起标题，`turn.started` 带
   * `command`，交给引擎的是 `compact` 或 `review`。引擎拒收时会话转 `error`（#10）。
   */
  async #startCommandTurn(
    runtime: SessionRuntime,
    command: TurnCommand,
  ): Promise<{ turnId: TurnId; seq: number }> {
    const turnId = newId('trn');
    const [started] = this.#write(runtime, [
      { type: 'turn.started', source: 'host', payload: { turnId, command } },
      stateChanged('idle', 'running', 'turn_started'),
    ]);
    if (!started) throw new Error('turn.started 未写入');
    runtime.turn = {
      turnId,
      streams: new Map(),
      openTools: new Set(),
      tools: new Map(),
      finished: deferred(),
      addedWhileCancelling: new Set(),
      command,
    };
    const checkpointCwd = this.#checkpointCwd(runtime);
    if (checkpointCwd !== undefined) {
      await this.#checkpoints?.beforeTurn(runtime.id, checkpointCwd, turnId);
    }
    try {
      await this.#execution?.prepare(runtime.id, turnId);
      if (runtime.turn?.turnId !== turnId) return { turnId, seq: started.seq };
      await this.#runCommand(runtime.engineSessionId, command);
    } catch (error) {
      if (runtime.turn?.turnId === turnId) this.#engineFailed(runtime, engineErrorInfo(error));
    }
    return { turnId, seq: started.seq };
  }

  #runCommand(engineSessionId: string, command: TurnCommand): Promise<void> {
    if (command.kind === 'compact') {
      if (this.#adapter.compact === undefined) throw new Error('adapter has no compact');
      return this.#adapter.compact(engineSessionId);
    }
    if (this.#adapter.review === undefined) throw new Error('adapter has no review');
    let request: ReviewRequest;
    switch (command.target) {
      case 'commit':
        request = { target: 'commit', sha: command.sha };
        break;
      case 'custom':
        request = { target: 'custom', instructions: command.instructions };
        break;
      case 'branch':
        if (!command.baseBranch) throw new Error('review command is missing the base branch');
        request = { target: 'branch', baseBranch: command.baseBranch };
        break;
      case 'uncommitted':
        request = { target: 'uncommitted' };
        break;
    }
    return this.#adapter.review(engineSessionId, request);
  }

  /**
   * 开始一个回合（#2）：普通的 `send`，或发出一条排队的待发消息（R11，`pending`）。必要时先自动 resume（#11）；写
   * `user.message`、`turn.started`、（首个回合的）标题与 idle→running，普通发送在同一事务里记回执，发出待发消息时同一
   * 事务里把它标为 `sent`；再交给引擎。引擎拒收时会话转 `error`（#10），仍返回已接受的 `turnId` 与 `seq`。
   */
  async #startTurn(
    runtime: SessionRuntime,
    input: {
      content: UserContentPart[];
      sentBy: ClientIdentity;
      clientMessageId?: string;
      /** 普通发送带 `clientMessageId` 时记回执用。 */
      fingerprint?: string;
      pending?: PendingMessage;
      authorization?: Extract<AppendInput, { type: 'engine.notice' }>;
      from?: MessageFrom;
      acceptReports?: () => void;
      /** `session.setGoal`（0.35.0）：这条消息是新的目标，交给引擎的 `startGoal`。 */
      goal?: { objective: string; tokenBudget?: number };
      /** 计划模式（0.36.0）。 */
      collaborationMode?: 'plan';
    },
  ): Promise<{ turnId: TurnId; seq: number }> {
    const { content, sentBy, clientMessageId, fingerprint, pending, goal, collaborationMode } =
      input;
    const from = input.from ?? pending?.from;
    this.#startup?.mark(runtime.id, 'send');
    if (!runtime.attachment) {
      await this.#autoResume(runtime);
      // 等待期间引擎可能已经报了退出。
      assertSendable(this.#snapshot(runtime));
    }

    // 图片换成磁盘上的路径；找不到时在写事件之前报错。转来的消息与粘贴的段落交给引擎时包起来（relay.ts），事件里存原文。
    const engineContent = relayContent(from, pastedContent(content));
    const nativeSlashCommand = goal === undefined && isNativeSlashCommand(engineContent);
    const agentInput = await this.#agentInput(engineContent);
    const snapshot = this.#snapshot(runtime);
    if (pending && !isDeepStrictEqual(this.#events.pending(runtime.id, pending.id), pending)) {
      // 读附件期间用户取消或编辑了这条消息，重新取队首。
      void this.#scheduleDispatch(runtime);
      throw new HostError('INVALID_STATE', 'queued message changed before delivery', {
        state: snapshot.session.state,
      });
    }
    const turnId = newId('trn');
    const inputs: AppendInput[] = [
      {
        type: 'user.message',
        source: 'host',
        payload: {
          turnId,
          content,
          sentBy,
          ...(clientMessageId !== undefined && { clientMessageId }),
          ...(pending !== undefined && { pendingId: pending.id }),
          ...(from !== undefined && { from }),
          ...(collaborationMode !== undefined && { collaborationMode }),
        },
      },
      {
        type: 'turn.started',
        source: 'host',
        payload: { turnId, ...(goal !== undefined && { trigger: 'goal' as const }) },
      },
    ];
    if (input.authorization) inputs.push(input.authorization);
    if (pending !== undefined) {
      inputs.push(pendingUpdated({ ...pending, status: 'sent', turnId, updatedAt: isoNow() }));
    }
    const titleContent = withoutRoleBrief(content);
    const title = makeTitle(titleContent);
    const firstTitle =
      title !== '' &&
      snapshot.session.title === '' &&
      snapshot.session.titleSource === 'first_prompt';
    if (firstTitle) {
      inputs.push({
        type: 'session.title_changed',
        source: 'host',
        payload: { title, source: 'first_prompt' },
      });
    }
    inputs.push(stateChanged('idle', 'running', 'turn_started'));
    const receipt =
      pending === undefined && fingerprint !== undefined ? clientMessageId : undefined;
    const origin = snapshot.session.origin;
    const reportTo =
      from?.kind === 'message' && from.reportBack
        ? from.sessionId
        : origin?.kind === 'suggested_task' &&
            !this.#events.readTypes(runtime.id, ['user.message']).length
          ? origin.sessionId
          : undefined;
    const [message] = this.#write(runtime, inputs, {
      inTransaction: (events) => {
        input.acceptReports?.();
        const event = events[0];
        if (receipt === undefined || fingerprint === undefined || !event) return;
        this.#storage.sendReceipts.insert({
          sessionId: runtime.id,
          clientMessageId: receipt,
          fingerprint,
          status: 'accepted',
          turnId,
          seq: event.seq,
          createdAt: event.ts,
          updatedAt: event.ts,
        });
      },
    });
    if (!message) throw new Error('user.message 未写入');
    runtime.turn = {
      turnId,
      streams: new Map(),
      openTools: new Set(),
      tools: new Map(),
      finished: deferred(),
      addedWhileCancelling: new Set(),
      ...(reportTo !== undefined && { reportTo }),
      ...(from?.repair !== undefined && { repair: true as const }),
      beforeSend: true,
    };

    // 回合前的快照（0.20.0）：打完再交给引擎，免得快照里混进这个回合的改动。不会抛错。
    const checkpointCwd = this.#checkpointCwd(runtime);
    if (checkpointCwd !== undefined) {
      await this.#checkpoints?.beforeTurn(runtime.id, checkpointCwd, turnId);
    }

    // 随消息交的规则正文之后引擎压缩过上下文：这一回合重新补（T3 Code #21053）。
    if (this.#events.rulesState(runtime.id)?.compacted === true) {
      await this.#redeliverRules(runtime);
    }
    // 接力（0.25.0）：还没交出去的历史摘要放在这条消息的开头交给新引擎；消息记录里只有用户写的。规则文件（0.68.0）要随消息补的
    // 也放在开头，在摘要之前。
    const pendingRules = this.#events.rulesState(runtime.id)?.pending;
    const rules =
      pendingRules?.engineSessionId === runtime.engineSessionId ? pendingRules.context : undefined;
    // Agent 分出自己（`agentFork`）的接力材料同接力摘要，随第一条消息交出去。
    const forkContext = this.#forkContext.get(runtime.id);
    const handoff = this.#events.handoffState(runtime.id)?.context ?? forkContext;
    // 生命周期钩子（0.137.0）：引擎会话的第一回合前跑 SessionStart，用户的消息交给引擎前跑 UserPromptSubmit（别的会话转来的与
    // Host 开的后续回合不跑）。拦下时这个回合以 `cancelled` 结束，理由在 `hook.outcome`。附加的上下文接在消息开头。
    let hookContext: string | undefined;
    if (this.#hooks !== undefined && goal === undefined) {
      const started = await this.#hooks.sessionStart(
        runtime.id,
        snapshot.session.title === '' ? 'startup' : 'resume',
      );
      let submitted: { blocked?: string; context?: string } = {};
      if (from === undefined && this.#hooks.has(runtime.id, 'UserPromptSubmit')) {
        submitted = await this.#hooks.userPromptSubmit(runtime.id, plainTextOf(content));
      }
      if (submitted.blocked !== undefined) {
        if (runtime.turn?.turnId === turnId) {
          this.#turnEnded(runtime, runtime.turn, 'cancelled', 'hook_blocked');
        }
        return { turnId, seq: message.seq };
      }
      const parts = [started, submitted.context].filter((part) => part !== undefined);
      if (parts.length > 0) hookContext = parts.join('\n\n');
    }
    const prefix = [rules, handoff, hookContext].filter((part) => part !== undefined).join('\n\n');
    // 输出风格的每回合提醒（0.78.0）：按这个会话交给引擎的风格，接在消息末尾；消息记录里没有。
    const reminder = this.#customInstructions?.reminder(
      this.#events.rulesState(runtime.id)?.rules?.custom?.outputStyle,
    );
    // 等待期间回合已经以别的方式结束（引擎退出、会话关闭）：不再交给引擎。
    if (runtime.turn?.turnId !== turnId) return { turnId, seq: message.seq };
    delete runtime.turn.beforeSend;
    try {
      const withPrefix =
        prefix === '' || nativeSlashCommand
          ? agentInput
          : await this.#agentInput(withHandoffContext(prefix, engineContent));
      const engineInput =
        reminder === undefined || nativeSlashCommand
          ? withPrefix
          : {
              ...withPrefix,
              content: [...withPrefix.content, { type: 'text' as const, text: reminder }],
            };
      await this.#execution?.prepare(runtime.id, turnId);
      if (runtime.turn?.turnId !== turnId) return { turnId, seq: message.seq };
      if (goal === undefined) {
        await this.#adapter.send(
          runtime.engineSessionId,
          collaborationMode === undefined ? engineInput : { ...engineInput, collaborationMode },
        );
      } else {
        if (this.#adapter.startGoal === undefined) throw new Error('adapter has no startGoal');
        await this.#adapter.startGoal(runtime.engineSessionId, { ...goal, input: engineInput });
      }
    } catch (error) {
      // 引擎没有接受这个回合。等待期间回合可能已经以别的方式结束（例如引擎退出）。
      if (runtime.turn?.turnId === turnId) this.#engineFailed(runtime, engineErrorInfo(error));
      return { turnId, seq: message.seq };
    }
    if (forkContext !== undefined && !nativeSlashCommand) this.#forkContext.delete(runtime.id);
    this.#startup?.mark(runtime.id, 'handed');
    if (receipt !== undefined) {
      this.#storage.sendReceipts.setStatus(runtime.id, receipt, 'confirmed', isoNow());
    }
    // 截断的标题已经写下；引擎接受了第一个回合，再用会话的模型生成标题（不等它）。
    if (firstTitle) this.#generateTitle(runtime, titleContent);
    return { turnId, seq: message.seq };
  }

  /**
   * 消息里的图片（0.28.0）：最多 `IMAGE_MAX_PER_MESSAGE` 张；会话的引擎与模型要收图片（适配器的 `acceptsImages`），否则
   * `INVALID_PARAMS`；每张换成 Host 记下的、挪出暂存区，没有这张图片时 `IMAGE_NOT_FOUND`。没有图片时原样返回。
   */
  async #acceptContent(
    runtime: SessionRuntime,
    content: UserContentPart[],
    path: Array<string | number>,
    checkText = true,
  ): Promise<UserContentPart[]> {
    const issue = messageContentIssue(content, checkText);
    if (issue) throw invalidContent(path, issue);
    if (content.every((part) => part.type === 'text')) return content;
    const images = this.#images;
    if (!images) throw invalidContent(path, 'this host cannot store attachments');
    if (content.some((part) => part.type === 'image') && !this.#acceptsImages(runtime)) {
      const { providerId, modelId } = this.#snapshot(runtime).session;
      throw invalidContent(
        path,
        `model ${modelId} of provider ${providerId} does not accept images`,
      );
    }
    return images.keep(content);
  }

  /** 会话的模型收不收图片（同发送时的检查）；频道用它把图片换成说明（0.135.0）。 */
  acceptsImages(sessionId: SessionId): boolean {
    return this.#images !== undefined && this.#acceptsImages(this.#runtime(sessionId));
  }

  #acceptsImages(runtime: SessionRuntime): boolean {
    const { providerId, modelId } = this.#snapshot(runtime).session;
    // Provider 的模型列表标了不收图片的，不必再问引擎（OpenCode 等的模型目录带这一项）。
    const listed = (this.#storage.providers.get(providerId)?.models ?? []) as {
      id: string;
      supportsImages?: boolean;
    }[];
    if (listed.find((model) => model.id === modelId)?.supportsImages === false) return false;
    return this.#adapter.acceptsImages?.({ providerId, modelId }) === true;
  }

  /** 交给引擎的输入：图片换成数据目录里的文件。 */
  async #agentInput(content: readonly UserContentPart[]): Promise<AgentInput> {
    const parts: AgentInput['content'] = [];
    let fileTextRemaining = MESSAGE_TEXT_MAX_LENGTH;
    for (const part of content) {
      if (part.type === 'text') {
        parts.push({ type: 'text', text: part.text });
        continue;
      }
      if (part.type === 'file') {
        if (!this.#images) throw invalidContent(['content'], 'this host cannot store attachments');
        const input = await this.#images.engineFile(part.fileId, fileTextRemaining);
        parts.push(input);
        fileTextRemaining = Math.max(0, fileTextRemaining - input.text.length);
        continue;
      }
      const path = await this.#images?.path(part.imageId);
      if (path === undefined) {
        throw new HostError('IMAGE_NOT_FOUND', `image ${part.imageId} not found`);
      }
      parts.push({
        type: 'image',
        path,
        mimeType: part.mimeType,
        ...(part.name !== undefined && { name: part.name }),
      });
    }
    return { content: parts };
  }

  // ── 待发消息（R11，domain-model §3.3.2、§4.6） ──────────────────────────────────

  /**
   * 回合进行中带 `delivery` 的 `send`：写 `pending.added`（同一事务里记回执，回执的 `turnId` 列放待发消息 ID），插话且
   * 引擎能插话时再交给引擎。引擎不能插话、或回合正在取消时直接以排队加入并记下原因。不排进命令队列。
   */
  async #addPending(
    runtime: SessionRuntime,
    params: MethodParams<'session.send'>,
    sentBy: ClientIdentity,
    fingerprint: string,
    { from, acceptReports }: SendOptions = {},
  ): Promise<MethodResult<'session.send'>> {
    const { state } = this.#snapshot(runtime).session;
    const wantsSteer = params.delivery === 'steer';
    // 命令开的回合（0.24.0）不能插话：Codex 的 review、compact 回合拒绝 `turn/steer`，Claude 的 `/compact` 是本地命令。
    const commandTurn = runtime.turn?.command !== undefined;
    // 自动修复的回合（0.65.0）也不插话：用户的消息让它停下，停止后再发。
    const repairTurn = runtime.turn?.repair === true;
    const steerable =
      wantsSteer &&
      state !== 'cancelling' &&
      !commandTurn &&
      !repairTurn &&
      this.#adapter.steer !== undefined;
    const now = isoNow();
    const pending: PendingMessage = {
      id: newId('pnd'),
      content: params.content,
      delivery: steerable ? 'steer' : 'queue',
      status: 'waiting',
      sentBy,
      createdAt: now,
      updatedAt: now,
    };
    if (params.clientMessageId !== undefined) pending.clientMessageId = params.clientMessageId;
    if (from !== undefined) pending.from = from;
    if (params.collaborationMode === 'plan') pending.collaborationMode = 'plan';
    if (wantsSteer && !steerable) {
      pending.fallback =
        state === 'cancelling'
          ? { reason: 'turn_ended' }
          : commandTurn
            ? { reason: 'rejected', message: COMMAND_TURN_NOT_STEERABLE }
            : repairTurn
              ? { reason: 'rejected', message: REPAIR_TURN_NOT_STEERABLE }
              : { reason: 'unsupported' };
    }
    const { clientMessageId } = params;
    const [event] = this.#write(
      runtime,
      [{ type: 'pending.added', source: 'host', payload: { pending } }],
      {
        inTransaction: (events) => {
          acceptReports?.();
          const added = events[0];
          if (clientMessageId === undefined || !added) return;
          this.#storage.sendReceipts.insert({
            sessionId: runtime.id,
            clientMessageId,
            fingerprint,
            status: 'confirmed',
            turnId: pending.id,
            seq: added.seq,
            createdAt: added.ts,
            updatedAt: added.ts,
          });
        },
      },
    );
    if (!event) throw new Error('pending.added 未写入');
    if (state === 'cancelling') runtime.turn?.addedWhileCancelling.add(pending.id);
    if (steerable) await this.#handOver(runtime, pending);
    // 用户在自动修复的回合里发了消息（0.65.0）：让位给用户，停下这个回合，这条消息在停止后照常发出（不暂停）。
    if (repairTurn && from === undefined && state !== 'cancelling') {
      runtime.turn?.addedWhileCancelling.add(pending.id);
      void this.cancel(runtime.id).catch((error: unknown) => {
        if (!isHostError(error)) this.#onError(error);
      });
    }
    return { pendingId: pending.id, seq: event.seq };
  }

  /**
   * 把插话交给引擎（`steer`）。引擎拒绝（或调用失败）时，它若仍是等待中的插话，就改为排队并记下原因；等待期间回合
   * 可能已经结束、它已被改为排队或已插入，那时什么都不做。
   */
  async #handOver(runtime: SessionRuntime, pending: PendingMessage): Promise<void> {
    const steer = this.#adapter.steer?.bind(this.#adapter);
    if (steer === undefined) return;
    try {
      const input = await this.#agentInput(
        relayContent(pending.from, pastedContent(pending.content)),
      );
      await steer(runtime.engineSessionId, pending.id, {
        ...input,
        ...(pending.collaborationMode !== undefined && {
          collaborationMode: pending.collaborationMode,
        }),
      });
    } catch (error) {
      if (this.#disposed) return;
      const current = this.#events.pending(runtime.id, pending.id);
      if (current?.status !== 'waiting' || current.delivery !== 'steer') return;
      this.#write(runtime, [
        pendingUpdated({
          ...current,
          delivery: 'queue',
          fallback: { reason: 'rejected', message: errorText(error) },
          updatedAt: isoNow(),
        }),
      ]);
    }
  }

  /**
   * 审批改道（0.144.0）：拒绝会话与它的子会话里最早的、能拒绝的未决审批，消息作为拒绝附言。引擎收不下附言、或消息带图片时，拒绝后
   * 整条消息作为插话发出（`#relayDeclineMessage`）。没有能拒绝的审批，或审批在这期间被别处结算了，返回 undefined，调用方照常发送。
   */
  async #redirect(
    runtime: SessionRuntime,
    params: MethodParams<'session.send'>,
    sentBy: ClientIdentity,
    fingerprint: string,
  ): Promise<MethodResult<'session.send'> | undefined> {
    const target = this.#declinable(runtime);
    if (target === undefined) return undefined;
    const text = params.content.every((part) => part.type === 'text')
      ? params.content
          .map((part) => part.text)
          .join('\n')
          .trim()
      : '';
    const { clientMessageId } = params;
    let settled: DecideOutcome;
    try {
      settled = await this.#decide(
        target.runtime,
        target.approvalId,
        target.optionId,
        { reason: 'user', optionId: target.optionId, decidedBy: sentBy },
        {
          ...(text !== '' && { message: text }),
          ...(clientMessageId !== undefined &&
            target.native &&
            text !== '' && { receipt: { clientMessageId, fingerprint } }),
        },
      );
    } catch (error) {
      // 另一端抢先结算了：这条消息照常发送。
      if (isHostError(error, 'ALREADY_DECIDED')) return undefined;
      throw error;
    }
    const approvalId = settled.result.approvalId;
    if (settled.relay === undefined && text !== '') return { approvalId, seq: settled.seq };
    const relayed = await this.#relayDeclineMessage(runtime, params.content, sentBy, {
      clientMessageId,
      fingerprint,
    });
    return { ...relayed, approvalId };
  }

  /** 会话与它的子会话里最早的未决审批，及拒绝它用的选项（先挑引擎收得下附言的，不挑“拒绝并停止”与“总是拒绝”，除非只有它们）。 */
  #declinable(
    runtime: SessionRuntime,
  ):
    | { runtime: SessionRuntime; approvalId: ApprovalId; optionId: string; native: boolean }
    | undefined {
    const snapshot = this.#snapshot(runtime);
    const pending = [
      ...snapshot.pendingApprovals,
      ...(snapshot.subagents ?? []).flatMap((subagent) => subagent.pendingApprovals),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const approval of pending) {
      const owner = this.#runtimes.get(approval.sessionId as SessionId);
      if (owner === undefined || !owner.requestIds.has(approval.id)) continue;
      const rejects = (approval.options as ApprovalOption[]).filter(
        (o) => o.category === 'reject' && o.policyTarget === undefined,
      );
      const carries = owner.messageOptions.get(approval.id);
      const option =
        rejects.find((o) => carries?.has(o.optionId) === true) ??
        rejects.find((o) => o.kind === 'reject_once' || o.kind === 'reject_decline') ??
        rejects.find((o) => o.kind !== 'reject_cancel' && o.kind !== 'reject_always') ??
        rejects[0];
      if (option !== undefined) {
        const requestId = owner.requestIds.get(approval.id) as string;
        const native = carries?.has(option.optionId) === true && !this.#appApprovals.has(requestId);
        return { runtime: owner, approvalId: approval.id, optionId: option.optionId, native };
      }
    }
    return undefined;
  }

  /**
   * 引擎收不下的拒绝附言（0.144.0）：拒绝之后作为用户的插话发给顶层会话（子会话不收消息），引擎不能插话时排成待发消息，回合结束后
   * 发出；回合已经结束时直接开新回合。
   */
  async #relayDeclineMessage(
    runtime: SessionRuntime,
    content: UserContentPart[],
    sentBy: ClientIdentity,
    receipt: { clientMessageId?: string | undefined; fingerprint?: string } = {},
  ): Promise<MethodResult<'session.send'>> {
    const top = this.#topLevel(runtime);
    const delivery: PendingDelivery = this.#canSteer(top) ? 'steer' : 'queue';
    const fingerprint = receipt.fingerprint ?? requestFingerprint(content);
    const params: MethodParams<'session.send'> = {
      sessionId: top.id,
      content,
      delivery,
      ...(receipt.clientMessageId !== undefined && { clientMessageId: receipt.clientMessageId }),
    };
    if (ACTIVE_STATES.includes(this.#snapshot(top).session.state)) {
      return this.#addPending(top, params, sentBy, fingerprint);
    }
    return this.send(params, sentBy);
  }

  /** 顶层会话：子会话一路找到父会话。 */
  #topLevel(runtime: SessionRuntime): SessionRuntime {
    let current = runtime;
    while (current.parentId !== undefined) {
      const parent = this.#runtimes.get(current.parentId);
      if (parent === undefined) break;
      current = parent;
    }
    return current;
  }

  /** 会话当前的引擎能不能插话：按 Provider 的种类查 `engineFeatures`；没给时看适配器。 */
  #canSteer(runtime: SessionRuntime): boolean {
    if (this.#adapter.steer === undefined) return false;
    if (this.#engineFeatures === undefined) return true;
    const kind = this.#storage.providers.get(this.#snapshot(runtime).session.providerId)?.kind;
    return kind !== undefined && this.#engineFeatures[kind]?.steer === true;
  }

  /** `pending.update`：改内容或方式（domain-model §4.6 的表）。 */
  async updatePending(params: MethodParams<'pending.update'>): Promise<PendingMessage> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    const pending = this.#requirePending(runtime, params.pendingId);
    if (isTerminalPending(pending)) throw notEditable(pending);
    const handedOver = pending.status === 'waiting' && pending.delivery === 'steer';
    if (handedOver) {
      // 插话已交给引擎，没有撤回的办法；只有“改成插话”是无操作。
      if (params.content !== undefined || params.delivery === 'queue') throw notEditable(pending);
      return pending;
    }
    const next: PendingMessage = { ...pending };
    let changed = false;
    const content =
      params.content === undefined
        ? undefined
        : await this.#acceptContent(runtime, params.content, ['content']);
    if (content !== undefined && !isDeepStrictEqual(content, pending.content)) {
      next.content = content;
      changed = true;
    }
    let handOver = false;
    if (params.delivery === 'steer') {
      if (pending.status === 'held') throw notEditable(pending);
      const { state } = this.#snapshot(runtime).session;
      if (state === 'running' || state === 'awaiting_approval') {
        if (runtime.turn?.command !== undefined) {
          // 命令开的回合不能插话（0.24.0），同 `#addPending`。
          next.fallback = { reason: 'rejected', message: COMMAND_TURN_NOT_STEERABLE };
        } else if (this.#adapter.steer !== undefined) {
          next.delivery = 'steer';
          delete next.fallback;
          handOver = true;
        } else {
          next.fallback = { reason: 'unsupported' };
        }
      } else {
        next.fallback = { reason: 'turn_ended' };
      }
      changed ||= !isDeepStrictEqual(next, pending);
    }
    if (!changed) return pending;
    next.updatedAt = isoNow();
    this.#write(runtime, [pendingUpdated(next)]);
    if (handOver) await this.#handOver(runtime, next);
    return this.#events.pending(runtime.id, next.id) ?? next;
  }

  /** `pending.cancel`：删掉排队的或暂停的；已取消的无操作，交出去的插话与已到终态的不行。 */
  cancelPending(params: MethodParams<'pending.cancel'>): PendingMessage {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    const pending = this.#requirePending(runtime, params.pendingId);
    if (pending.status === 'cancelled') return pending;
    if (
      isTerminalPending(pending) ||
      (pending.status === 'waiting' && pending.delivery === 'steer')
    ) {
      throw notEditable(pending);
    }
    const cancelled: PendingMessage = { ...pending, status: 'cancelled', updatedAt: isoNow() };
    this.#write(runtime, [pendingUpdated(cancelled)]);
    return cancelled;
  }

  /**
   * `pending.resume`：暂停的全部转为等待；会话空闲时随后发出第一条（排进命令队列，等它开始再返回），活动中时等回合
   * 结束。`error` / `closed` 回 `INVALID_STATE`。返回未到终态的待发消息。
   */
  async resumePending(sessionId: SessionId): Promise<PendingMessage[]> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    const snapshot = this.#snapshot(runtime);
    const { state } = snapshot.session;
    if (state === 'error' || state === 'closed') {
      throw new HostError('INVALID_STATE', `session is ${state}; resume it first`, { state });
    }
    const now = isoNow();
    const held = (snapshot.pendingMessages ?? []).filter((pending) => pending.status === 'held');
    if (held.length > 0) {
      this.#write(
        runtime,
        held.map((pending) => pendingUpdated({ ...pending, status: 'waiting', updatedAt: now })),
      );
      // 停止过程中让它们继续的：与停止过程中发的一样，取消结算后照常发出。
      if (state === 'cancelling') {
        for (const pending of held) runtime.turn?.addedWhileCancelling.add(pending.id);
      }
    }
    if (state === 'idle') await this.#scheduleDispatch(runtime);
    return this.#snapshot(runtime).pendingMessages ?? [];
  }

  /** 排进命令队列：会话空闲、有等待中的排队消息时发出第一条。失败经事件体现，这里只记下。 */
  #scheduleDispatch(runtime: SessionRuntime): Promise<void> {
    return this.#serial(runtime, () => this.#dispatchNext(runtime)).catch((error: unknown) => {
      if (!isHostError(error)) this.#onError(error);
    });
  }

  async #dispatchNext(runtime: SessionRuntime): Promise<void> {
    if (this.#shuttingDown || this.#disposed) return;
    const before = this.#snapshot(runtime);
    if (before.session.state !== 'idle') return;
    if (!before.pendingMessages?.some((pending) => pending.status === 'waiting')) return;
    // 先把引擎会话挂上（失败时 #11 会把等待中的暂停），之后到写事件之间没有等待，取的就是此刻的第一条。
    if (!runtime.attachment) await this.#autoResume(runtime);
    const snapshot = this.#snapshot(runtime);
    if (snapshot.session.state !== 'idle') return;
    const next = snapshot.pendingMessages?.find((pending) => pending.status === 'waiting');
    if (next === undefined) return;
    // 持久队列可能来自旧版本，模型也可能在等待期间改变。
    let content: UserContentPart[];
    try {
      content = await this.#acceptContent(
        runtime,
        next.content,
        ['content'],
        next.from?.channel === undefined,
      );
    } catch (error) {
      if (!isHostError(error)) throw error;
      if (isDeepStrictEqual(this.#events.pending(runtime.id, next.id), next)) {
        this.#write(runtime, [
          pendingUpdated({
            ...next,
            status: 'held',
            fallback: { reason: 'rejected', message: error.message },
            updatedAt: isoNow(),
          }),
        ]);
      }
      return;
    }
    await this.#startTurn(runtime, {
      content,
      sentBy: next.sentBy,
      ...(next.clientMessageId !== undefined && { clientMessageId: next.clientMessageId }),
      pending: next,
      ...(next.collaborationMode === 'plan' && { collaborationMode: 'plan' as const }),
    });
  }

  /** 插话进了回合（适配器的 `turn.steered`）：写 `user.steered` 并把它标为已插入。 */
  #steered(runtime: SessionRuntime, turn: TurnRuntime, event: TurnSteeredEvent): void {
    const pending = this.#events.pending(runtime.id, event.steerId as PendingMessageId);
    if (pending === undefined || isTerminalPending(pending)) {
      this.#onWarning('引擎报告插话进了回合，但没有对应的待发消息', {
        sessionId: runtime.id,
        steerId: event.steerId,
      });
      return;
    }
    const { fallback: _fallback, ...rest } = pending;
    this.#write(runtime, [
      {
        type: 'user.steered',
        source: 'host',
        payload: {
          turnId: turn.turnId,
          pendingId: pending.id,
          content: pending.content,
          sentBy: pending.sentBy,
          ...(pending.clientMessageId !== undefined && {
            clientMessageId: pending.clientMessageId,
          }),
          ...(pending.from !== undefined && { from: pending.from }),
        },
      },
      pendingUpdated({
        ...rest,
        delivery: 'steer',
        status: 'inserted',
        turnId: turn.turnId,
        updatedAt: isoNow(),
      }),
    ]);
  }

  #requirePending(runtime: SessionRuntime, pendingId: PendingMessageId): PendingMessage {
    const pending = this.#events.pending(runtime.id, pendingId);
    if (pending === undefined) {
      throw new HostError('PENDING_NOT_FOUND', `pending message ${pendingId} not found`);
    }
    return pending;
  }

  /**
   * `session.cancel`。活动中：未决审批结为 `cancelled`（`turn_cancelled`），会话转 `cancelling`，
   * 再让引擎取消（#5）；等到回合结算（#8）才返回，超过 `cancelTimeoutMs` 或引擎报
   * `cancel_unconfirmed` 时转 `error`（#9）。其他状态成功、无操作。
   */
  async cancel(sessionId: SessionId): Promise<void> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    // 0.14.0（U21，domain-model §4.5 C6）：子会话也能单独停，父会话不受影响，引擎能告诉父 agent 时告诉它。
    const notifyParent = runtime.parentId !== undefined;
    await Promise.all([
      this.#serial(runtime, () => this.#cancelTurn(runtime, 'turn_cancelled', notifyParent)),
      this.#cancelChildren(runtime, 'turn_cancelled'),
    ]);
  }

  /**
   * `session.configure`（0.9.0）：换模型或推理档位（0.11.0 起还有权限模式），从下一个回合起生效，进行中的回合不受影响。
   * `modelId` 要在会话所用 Provider 的模型列表里（Provider 列了模型时）；`reasoningEffort` 为 null、或换了模型而没给时
   * 清掉；引擎不支持权限模式时 `permissionMode` 只能是 `on_request`。值变了时先把全部当前值交给引擎（引擎会话没挂着时
   * 不交，之后 resume 的配置里就是新的值），再写 `session.configured`。子会话与只读会话回 `INVALID_STATE`；引擎不支持
   * 时回 `ENGINE_ERROR`。
   */
  async configure(params: MethodParams<'session.configure'>): Promise<Session> {
    return this.#configure(params);
  }

  async #configure(
    params: MethodParams<'session.configure'>,
    routing?: RoutingDecision,
  ): Promise<Session> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    if (['imported', 'synced'].includes(this.#record(runtime).origin?.kind ?? '')) {
      throw new HostError('INVALID_STATE', 'imported sessions are read-only', {
        state: this.#snapshot(runtime).session.state,
      });
    }
    if (
      params.providerId !== undefined &&
      params.providerId !== this.#snapshot(runtime).session.providerId
    ) {
      return this.#handoff(runtime, params, params.providerId, routing);
    }
    const configureSession = this.#adapter.configureSession?.bind(this.#adapter);
    if (configureSession === undefined) {
      const message =
        'this host engine cannot change the model of a session (use the Codex engine)';
      throw new HostError('ENGINE_ERROR', message, { category: 'unknown', message });
    }
    return this.#serial(runtime, async () => {
      if (routing !== undefined) this.#assertRouting(runtime, routing);
      const { session } = this.#snapshot(runtime);
      if (session.readOnly !== undefined) {
        throw new HostError('INVALID_STATE', 'session is read-only', {
          state: session.state,
          readOnly: session.readOnly,
        });
      }
      const modelId = params.modelId ?? session.modelId;
      const models = (this.#storage.providers.get(session.providerId)?.models ?? []) as {
        id: string;
      }[];
      if (models.length > 0 && !models.some((model) => model.id === modelId)) {
        throw new HostError('INVALID_PARAMS', `provider has no model ${modelId}`, {
          issues: [
            {
              path: ['modelId'],
              message: `provider ${session.providerId} has no model ${modelId}`,
            },
          ],
        });
      }
      const reasoningEffort =
        params.reasoningEffort === null
          ? undefined
          : (params.reasoningEffort ??
            (modelId === session.modelId ? session.reasoningEffort : undefined));
      // 换了模型而没给：原来是快速的照旧，标准速度的取新模型的默认。
      const fast = this.#fastFor(
        session.providerId,
        modelId,
        params.fast ??
          (session.fast === true || modelId !== session.modelId ? session.fast : false),
      );
      const permissionMode = this.#permissionMode(params.permissionMode ?? session.permissionMode);
      if (
        modelId === session.modelId &&
        reasoningEffort === session.reasoningEffort &&
        fast === (session.fast === true) &&
        (permissionMode ?? DEFAULT_PERMISSION_MODE) ===
          (session.permissionMode ?? DEFAULT_PERMISSION_MODE)
      ) {
        return session;
      }
      if (runtime.attachment) {
        try {
          await configureSession(runtime.engineSessionId, {
            modelId,
            ...(reasoningEffort !== undefined && { reasoningEffort }),
            ...(fast && { fast }),
            ...(permissionMode !== undefined && { permissionMode }),
          });
        } catch (error) {
          if (isAdapterError(error, 'invalid_input')) {
            throw new HostError('INVALID_PARAMS', errorText(error), {
              issues: [{ path: ['modelId'], message: errorText(error) }],
            });
          }
          const info = engineErrorInfo(error, 'unknown');
          throw new HostError('ENGINE_ERROR', info.message, info);
        }
      }
      this.#write(runtime, [
        {
          type: 'session.configured',
          source: 'host',
          payload: {
            ...(routing !== undefined && {
              reason: 'usage_limit' as const,
              failover: { attempt: routing.attempt, originTurnId: routing.originTurnId },
            }),
            modelId,
            ...(reasoningEffort !== undefined && { reasoningEffort }),
            ...(fast && { fast }),
            ...(permissionMode !== undefined && { permissionMode }),
          },
        },
      ]);
      return this.#snapshot(runtime).session;
    });
  }

  /**
   * 接力（0.25.0，`session.configure` 带别的 `providerId`，domain-model §3.14，照 T3 Code 的 `create_with_handoff`）：会话要是
   * `idle`、`error` 或 `closed`，不是支线。先取消活动中的子会话，再断开并关闭当前的引擎会话，为新 Provider 挂上引擎会话（以前用过
   * 这个来源时恢复它以前的，恢复不了就新建），从事件库整理它没看到的那段历史的摘要，写 `session.handoff`（原来是 `error` /
   * `closed` 时接着转 `idle`），最后订阅新的引擎会话。新引擎挂不上时回 `ENGINE_ERROR`、不写事件：会话还是原来的 Provider，原来
   * 的引擎会话下次发消息时自动恢复。
   */
  async #handoff(
    runtime: SessionRuntime,
    params: MethodParams<'session.configure'>,
    providerId: ProviderId,
    routing?: RoutingDecision,
  ): Promise<Session> {
    const target = this.#storage.providers.get(providerId);
    if (!target) throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
    return this.#serial(runtime, async () => {
      if (routing !== undefined) this.#assertRouting(runtime, routing);
      const record = this.#record(runtime);
      const { session } = this.#snapshot(runtime);
      if (session.providerId === target.id) return session;
      assertHandoffAllowed(record, session);
      await this.#episodes?.beforeClose(runtime.id);
      const invalid = (path: string, message: string) =>
        new HostError('INVALID_PARAMS', message, { issues: [{ path: [path], message }] });
      const modelId = params.modelId ?? target.defaultModelId;
      const models = target.models as { id: string }[];
      if (models.length > 0 && !models.some((model) => model.id === modelId)) {
        throw invalid('modelId', `provider ${target.id} has no model ${modelId}`);
      }
      const features = this.#featuresOf(target.kind);
      const reasoningEffort = params.reasoningEffort ?? undefined;
      const fast = this.#fastFor(target.id, modelId, params.fast ?? session.fast);
      const permissionMode = this.#handoffPermissionMode(
        params.permissionMode,
        session.permissionMode,
        features,
      );
      if ((record.extraRoots?.length ?? 0) > 0 && features?.additionalRoots !== true) {
        throw invalid('providerId', `the engine of ${target.id} has no additional folders`);
      }
      await this.#readyDirectory(record);
      // 用户为这次接力选的材料（0.59.0）：先读好笔记，材料放不下时在动原来的引擎会话之前就拒绝。
      const extras = await this.#handoffExtras(runtime, params.handoff);
      // 当前的引擎会话先放下：之后换回这个来源时再恢复它。
      const from = {
        providerId: session.providerId,
        modelId: session.modelId,
        engineSessionId: runtime.engineSessionId,
      };
      const previous = this.#previousEngine(runtime, target.id);
      const plan = () => this.#handoffPlan(runtime, from, previous, features, extras);
      // 预览的绑定（0.60.0）：和此刻重算的不符就不切换，先查一次，什么都还没动。
      const binding = params.handoff?.binding;
      if (binding !== undefined) assertBinding(binding, plan(), target.id);
      // 子会话跟着原来的引擎：还在跑的先停下（父会话空闲时一般没有）。停下时写的事件也让绑定过期。
      await this.#cancelChildren(runtime, 'turn_cancelled');
      const planned = plan();
      if (binding !== undefined) assertBinding(binding, planned, target.id);
      if (planned.assembly.kind === 'over_budget') throw handoffOverBudget(planned.assembly);

      const config: SessionConfig = { cwd: record.cwd, providerId: target.id, modelId };
      if (reasoningEffort !== undefined) config.reasoningEffort = reasoningEffort;
      if (fast) config.fast = true;
      if (permissionMode !== undefined) config.permissionMode = permissionMode;
      if (record.extraRoots !== undefined) config.additionalRoots = record.extraRoots;

      // 规则文件（0.68.0）：新来源自己不读的，在它的说明里或随下一条消息补给它。
      const rules = await this.#rulePlan(record.cwd, target.id, customTarget(record), () =>
        this.#profileVersion(record.workspaceId),
      );

      const attachment = runtime.attachment;
      if (attachment) {
        attachment.detached = true;
        await this.#adapter.close(runtime.engineSessionId).catch((error: unknown) => {
          this.#onWarning('接力时关闭原来的引擎会话失败', {
            sessionId: runtime.id,
            error: errorText(error),
          });
        });
        this.#detach(runtime);
      }

      let engine: EngineSession | undefined;
      if (previous !== undefined) {
        try {
          engine = await this.#adapter.resumeSession(
            previous.engineSessionId,
            await this.#engineConfig(runtime.id, config, rules, previous.engineSessionId),
          );
        } catch (error) {
          this.#unresumable.add(previous.engineSessionId);
          this.#onWarning('接力时恢复以前的引擎会话失败，改为新建', {
            sessionId: runtime.id,
            providerId: target.id,
            error: errorText(error),
          });
          // 用户预览的是只补错过的那段：不新建、不交没看过的整段，回去重新预览（再预览就按新建算）。原来的引擎会话已经放下，
          // 下次发消息时自动恢复，同新引擎挂不上时。
          if (binding !== undefined) {
            throw new HostError(
              'HANDOFF_STALE',
              `the earlier engine session of ${target.id} could not be resumed; preview the handoff again`,
              { reasons: ['resume_failed'] },
            );
          }
          // 以前的引擎会话恢复不了：新建一个，交给它整段对话。
        }
      }
      const resumed = engine !== undefined;
      if (engine === undefined) {
        try {
          engine = await this.#adapter.createSession(
            await this.#engineConfig(runtime.id, config, rules),
          );
        } catch (error) {
          if (isAdapterError(error, 'invalid_input')) throw invalid('providerId', errorText(error));
          const info = engineErrorInfo(error);
          throw new HostError('ENGINE_ERROR', info.message, info);
        }
      }

      // 材料：新引擎没看到的那段（第一次用这个来源、或以前的恢复不了时是整段对话），加上用户选的。
      const final =
        resumed === planned.resumed
          ? planned
          : this.#handoffPlan(runtime, from, undefined, features, extras);
      if (final.assembly.kind === 'over_budget') {
        await this.#adapter.close(engine.engineSessionId).catch(() => {});
        throw handoffOverBudget(final.assembly);
      }
      const material = final.assembly.kind === 'material' ? final.assembly : undefined;
      const describe = (provider: string, model: string) => this.#describeModel(provider, model);
      if (final.historyTool && material !== undefined) {
        this.#writeHistory(runtime.id, final.toSeq, describe);
      }

      runtime.engineSessionId = engine.engineSessionId;
      const inputs: AppendInput[] = [
        {
          type: 'session.handoff',
          source: 'host',
          payload: {
            ...(routing !== undefined && {
              reason: 'usage_limit' as const,
              failover: { attempt: routing.attempt, originTurnId: routing.originTurnId },
            }),
            from,
            to: {
              providerId: target.id,
              modelId: engine.modelId ?? modelId,
              engineSessionId: engine.engineSessionId,
            },
            ...((engine.reasoningEffort ?? reasoningEffort) !== undefined && {
              reasoningEffort: engine.reasoningEffort ?? reasoningEffort,
            }),
            ...(fast && { fast }),
            ...(permissionMode !== undefined && { permissionMode }),
            resumed,
            strategy: final.strategy,
            ...handoffReceipt(final),
            ...(engine.engineVersion !== undefined && { engineVersion: engine.engineVersion }),
          },
        },
      ];
      const { state: sessionState, autoContinue } = this.#snapshot(runtime).session;
      if (sessionState !== 'idle') inputs.push(stateChanged(sessionState, 'idle', 'resumed'));
      // 排着的额度恢复后自动继续等的是原来那个账号的重置：换了来源就取消，免得到时用新来源替用户发继续消息。
      if (autoContinue !== undefined) inputs.push(autoContinueEvent(autoContinue.turnId, null));
      this.#write(runtime, inputs);
      const rulesInput = this.#rulesInput(runtime.id, rules, engine.engineSessionId, {
        fresh: !resumed,
      });
      if (rulesInput !== undefined) this.#write(runtime, [rulesInput]);
      try {
        this.#attach(runtime);
      } catch (error) {
        this.#engineFailed(runtime, engineErrorInfo(error));
      }
      return this.#snapshot(runtime).session;
    });
  }

  /**
   * 接力预览（0.60.0，`session.handoffPreview`，只读）：会话换到 `providerId` 时会交出的材料与绑定，算法、事件与笔记都和正式切换
   * 相同，所以同样的情况下预览与递交的材料逐字节一致。前提同接力：同一个 Provider、回合进行中、支线、子会话、额外目录与笔记的限制照样
   * 报错。排在会话的命令队列里，看到的是前面的命令做完之后的状态。
   */
  async handoffPreview(
    params: MethodParams<'session.handoffPreview'>,
  ): Promise<MethodResult<'session.handoffPreview'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    const target = this.#storage.providers.get(params.providerId);
    if (!target) {
      throw new HostError('PROVIDER_NOT_FOUND', `provider ${params.providerId} not found`);
    }
    return this.#serial(runtime, async () => {
      const record = this.#record(runtime);
      const { session } = this.#snapshot(runtime);
      const invalid = (message: string) =>
        new HostError('INVALID_PARAMS', message, { issues: [{ path: ['providerId'], message }] });
      if (session.providerId === target.id) {
        throw invalid(`the session already uses provider ${target.id}`);
      }
      assertHandoffAllowed(record, session);
      const features = this.#featuresOf(target.kind);
      if ((record.extraRoots?.length ?? 0) > 0 && features?.additionalRoots !== true) {
        throw invalid(`the engine of ${target.id} has no additional folders`);
      }
      const extras = await this.#handoffExtras(runtime, params.handoff);
      const from = { providerId: session.providerId, modelId: session.modelId };
      const previous = this.#previousEngine(runtime, target.id);
      const plan = this.#handoffPlan(runtime, from, previous, features, extras);
      const result = handoffPreviewOf(target.id, plan);
      // 规则文件（0.68.0）：新来源会加载的，不进材料的预算与散列。
      const rules = await this.#rulePlan(record.cwd, target.id, customTarget(record));
      return rules === undefined
        ? result
        : { ...result, preview: { ...result.preview, rules: rules.rules } };
    });
  }

  /** 接力时要接着用的这个来源以前的引擎会话；没用过、或恢复过一次失败（`#unresumable`）时没有，新建。 */
  #previousEngine(
    runtime: SessionRuntime,
    providerId: string,
  ): { engineSessionId: string; seenSeq: number } | undefined {
    const previous = this.#events
      .handoffState(runtime.id)
      ?.engines?.find((engine) => engine.providerId === providerId);
    return previous === undefined || this.#unresumable.has(previous.engineSessionId)
      ? undefined
      : previous;
  }

  /**
   * 接力的材料（0.59.0，预览与正式递交共用）：`previous` 是要接着用的这个来源以前的引擎会话（没有时新建，交整段对话），历史从它
   * 看到的地方之后读到此刻，再加上用户选的约束与笔记，交给 `assembleHandoff`。同样的输入得到逐字节相同的材料。
   */
  #handoffPlan(
    runtime: SessionRuntime,
    from: { providerId: string; modelId: string },
    previous: { seenSeq: number } | undefined,
    features: EngineFeatures | undefined,
    extras: HandoffExtras,
  ): HandoffPlan {
    const seen = previous?.seenSeq ?? 0;
    const toSeq = this.#snapshot(runtime).session.lastSeq;
    const describe = (provider: string, model: string) => this.#describeModel(provider, model);
    const items = historyItems(
      this.#events.readTypes(runtime.id, HISTORY_EVENT_TYPES, {
        afterSeq: seen,
        omitToolOutput: true,
      }),
      describe,
    );
    const historyTool = features?.historyTool === true && this.#historyDir !== undefined;
    const strategy = seen === 0 ? FULL_THREAD_SUMMARY : DELTA_SINCE_TARGET_LAST_SEEN;
    const covered = { fromSeq: seen + 1, toSeq };
    return {
      resumed: previous !== undefined,
      strategy,
      toSeq,
      historyTool,
      ...(items.length > 0 && { covered }),
      extras,
      assembly: assembleHandoff({
        sessionId: runtime.id,
        strategy,
        fromModel: describe(from.providerId, from.modelId),
        covered,
        items,
        historyTool,
        constraints: extras.constraints,
        notes: extras.notes,
        ...(extras.episode !== undefined && {
          episode: {
            text: episodeMarkdown(extras.episode),
            source: {
              kind: 'episode' as const,
              id: extras.episode.id,
              revision: extras.episode.revision,
              throughSeq: extras.episode.throughSeq,
            },
          },
        }),
      }),
    };
  }

  /**
   * 用户为这次接力选的材料（0.59.0）：约束原样；笔记从记忆里读（`project` 是会话所在项目的），要是启用的。自动记忆关着时不能选笔记，
   * 同一条选两次、找不到、停用的都拒绝。
   */
  async #handoffExtras(
    runtime: SessionRuntime,
    request: HandoffMaterialRequest | undefined,
  ): Promise<HandoffExtras> {
    const constraints = request?.constraints ?? [];
    const wanted = request?.notes ?? [];
    const episode =
      request?.episode === true ? await this.#episodes?.refresh(runtime.id) : undefined;
    if (request?.episode === true && episode === undefined)
      throw new HostError('INVALID_PARAMS', 'session record is unavailable', {
        issues: [{ path: ['handoff', 'episode'], message: 'session record is unavailable' }],
      });
    if (wanted.length === 0)
      return { constraints, notes: [], ...(episode !== undefined && { episode }) };
    const refuse = (path: (string | number)[], message: string) =>
      new HostError('INVALID_PARAMS', message, { issues: [{ path, message }] });
    const memory = this.#memory;
    if (memory === undefined || !this.#memoryEnabled()) {
      throw refuse(
        ['handoff', 'notes'],
        'automatic memory is off; notes cannot be added to a handoff',
      );
    }
    const { workspaceId } = this.#record(runtime);
    const notes: HandoffNote[] = [];
    for (const [index, ref] of wanted.entries()) {
      const label = `${ref.scope} note ${ref.name}`;
      if (notes.some((note) => note.scope === ref.scope && note.name === ref.name)) {
        throw refuse(['handoff', 'notes', index], `${label} is selected twice`);
      }
      const note = await memory
        .read(ref.scope, ref.scope === 'project' ? workspaceId : undefined, ref.name, {
          includeDisabled: true,
        })
        .catch((error: unknown) => {
          if (!(error instanceof MemoryError)) throw error;
          if (error.code === 'not_found') throw new HostError('MEMORY_NOT_FOUND', error.message);
          throw refuse(['handoff', 'notes', index], error.message);
        });
      if (!note.enabled) throw refuse(['handoff', 'notes', index], `${label} is turned off`);
      notes.push({
        scope: note.scope,
        name: note.name,
        revision: note.revision,
        description: note.description,
        content: note.content,
      });
    }
    return { constraints, notes, ...(episode !== undefined && { episode }) };
  }

  /** 一种 Provider 的引擎能做什么（0.25.0）；没给 `engineFeatures` 时只看适配器自己的。 */
  #featuresOf(kind: string): EngineFeatures | undefined {
    if (this.#engineFeatures !== undefined) return this.#engineFeatures[kind];
    return {
      engine: this.#engine,
      ...(this.#adapter.permissionModes !== undefined && {
        permissionModes: [...this.#adapter.permissionModes],
      }),
      ...(this.#adapter.additionalRoots === true && { additionalRoots: true }),
      ...(this.#adapter.historyTool === true && { historyTool: true }),
      ...(this.#adapter.planMode === true && { planMode: true }),
      ...(this.#adapter.relocatable === true && { relocate: true }),
    };
  }

  /**
   * 计划模式（0.36.0）：会话当前的 Provider 交给的引擎要有它（`engineFeatures` 的 `planMode`），否则 `INVALID_PARAMS`，不写事件。
   * 按 Provider 的种类判断，不必先把引擎会话挂上。
   */
  #assertPlanMode(runtime: SessionRuntime): void {
    const { providerId } = this.#snapshot(runtime).session;
    const kind = this.#storage.providers.get(providerId)?.kind;
    const features = kind === undefined ? undefined : this.#featuresOf(kind);
    if (features?.planMode === true) return;
    const message = `the engine of provider ${providerId} has no plan mode`;
    throw new HostError('INVALID_PARAMS', message, {
      issues: [{ path: ['collaborationMode'], message }],
    });
  }

  /**
   * 接力后的权限模式：请求里给了就要新引擎支持（否则 `INVALID_PARAMS`）；沿用会话原来的，新引擎不支持时退回 `on_request`
   * （最严的那个）。新引擎不认权限模式时返回 undefined。
   */
  #handoffPermissionMode(
    requested: PermissionMode | undefined,
    current: PermissionMode | undefined,
    features: EngineFeatures | undefined,
  ): PermissionMode | undefined {
    const supported = features?.permissionModes;
    if (requested !== undefined) {
      if (
        supported?.includes(requested) ||
        (supported === undefined && requested === DEFAULT_PERMISSION_MODE)
      ) {
        return supported === undefined ? undefined : requested;
      }
      const message = `the target engine does not support permission mode ${requested}`;
      throw new HostError('INVALID_PARAMS', message, {
        issues: [{ path: ['permissionMode'], message }],
      });
    }
    if (supported === undefined) return undefined;
    const mode = current ?? DEFAULT_PERMISSION_MODE;
    return supported.includes(mode) ? mode : DEFAULT_PERMISSION_MODE;
  }

  /** 给模型看的“服务 · 模型”名字（接力的摘要与之前的换模型记录）。 */
  #describeModel(providerId: string, modelId: string): string {
    const provider = this.#storage.providers.get(providerId);
    const model = (provider?.models as { id: string; displayName?: string }[] | undefined)?.find(
      (candidate) => candidate.id === modelId,
    );
    return `${provider?.displayName ?? providerId} · ${model?.displayName ?? modelId}`;
  }

  /** 读历史的工具读的文件（0.25.0）：会话到 `throughSeq` 为止的完整历史。写不了只记告警。 */
  #writeHistory(
    sessionId: SessionId,
    throughSeq: number,
    describe: (providerId: string, modelId: string) => string,
  ): void {
    const dir = this.#historyDir;
    if (dir === undefined) return;
    try {
      const items = historyItems(
        this.#events.readTypes(sessionId, HISTORY_EVENT_TYPES, { omitToolOutput: true }),
        describe,
      );
      writeHistoryFile(dir, {
        sessionId,
        throughSeq,
        writtenAt: isoNow(),
        items: items.map((item, index) => ({ position: index + 1, ...item })),
      });
    } catch (error) {
      this.#onWarning('写读历史工具的历史文件失败', { sessionId, error: errorText(error) });
    }
  }

  /**
   * `session.close`。活动中先按 #5 取消（审批原因 `session_closed`）并等结算（#8 / #9），然后关闭引擎
   * 会话、转 `closed`（#13、#14）。引擎关闭失败不阻止关闭，记一条 `engine.error`。已关闭时成功、
   * 无操作。
   */
  async close(sessionId: SessionId): Promise<void> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    // 活动中的子会话一并取消，但不关闭（domain-model §4.5）。
    await this.#cancelChildren(runtime, 'turn_cancelled');
    await this.#serial(runtime, async () => {
      let { state } = this.#snapshot(runtime).session;
      if (state === 'closed') return;
      if (ACTIVE_STATES.includes(state)) {
        await this.#cancelTurn(runtime, 'session_closed');
        state = this.#snapshot(runtime).session.state;
      }
      if (state !== 'idle' && state !== 'error') {
        throw new Error(`会话 ${runtime.id} 取消后仍是 ${state}`);
      }

      await this.#episodes?.beforeClose(runtime.id);
      const inputs: AppendInput[] = [];
      const attachment = runtime.attachment;
      if (attachment) {
        // 关闭会结束事件流，这是预期的。
        attachment.detached = true;
        try {
          await this.#adapter.close(runtime.engineSessionId);
        } catch (error) {
          inputs.push(engineError(engineErrorInfo(error, 'session_unavailable'), false));
        }
        this.#detach(runtime);
      }
      inputs.push(
        // 不挂起回合的提问（0.156.0）在空闲时也可能还没答。
        ...cancelQuestions(this.#snapshot(runtime), 'session_closed'),
        stateChanged(state, 'closed', 'closed'),
        ...settlePendings(this.#snapshot(runtime), () => 'held'),
      );
      this.#write(runtime, inputs);
      // 关闭的会话不留回合快照（0.20.0，domain-model §3.13）。
      const checkpointCwd = this.#checkpointCwd(runtime);
      if (checkpointCwd !== undefined) this.#checkpoints?.dropSession(runtime.id, checkpointCwd);
    });
  }

  /**
   * `session.delete`（0.43.0，domain-model §3.20）：永久删掉一个已归档的顶层会话的一家。先照 `session.close` 再关一次，然后排在它的命令
   * 队列里重新检查（期间可能被恢复、取消归档）再删；之后排着的命令回 `SESSION_NOT_FOUND`。
   */
  async delete(
    sessionId: SessionId,
    options: { force?: boolean } = {},
  ): Promise<MethodResult<'session.delete'>> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertDeletable(sessionId);
    await this.close(sessionId);
    await Promise.all(
      this.#storage.sessions
        .family(sessionId)
        .filter((member) => member.side)
        .map((member) => this.close(member.id as SessionId)),
    );
    return this.#serial(runtime, async () => {
      const record = this.#assertDeletable(sessionId);
      const result = await deleteSessionData(
        {
          storage: this.#storage,
          events: this.#events,
          adapter: this.#adapter,
          images: this.#images,
          chats: this.#chats,
          historyDir: this.#historyDir,
          worktreesDir: this.#worktreesDir,
          toolOutputDir: this.#toolOutputDir,
          onWarning: this.#onWarning,
          detach: (ids) => {
            this.#forget(ids);
            for (const id of ids) this.#contextInPrompt.delete(id);
            this.#appTools?.forget?.(ids);
          },
        },
        record,
        options.force === true,
      );
      this.#episodes?.afterDelete(record.workspaceId as WorkspaceId);
      return result;
    });
  }

  /** `session.usage`（0.43.0）：范围同 `session.list` 的顶层会话。 */
  usage(archived: boolean): Promise<MethodResult<'session.usage'>['sessions']> {
    this.#assertOpen();
    const records = this.#storage.sessions.list(archived ? { archived: 'only' } : {});
    return measureUsage(
      {
        storage: this.#storage,
        images: this.#images,
        chats: this.#chats,
        historyDir: this.#historyDir,
        worktreesDir: this.#worktreesDir,
        toolOutputDir: this.#toolOutputDir,
      },
      records,
    );
  }

  /**
   * 归档或取消归档一个顶层会话（0.23.0；worktree 快照 0.81.0，domain-model §3.36）。归档：照 `session.close` 关闭，记下归档时刻（已归档时
   * 不改），然后排在它的命令队列里给它的一家开的 worktree 打快照、删目录（期间被恢复了就不动）。取消归档：去掉归档时刻，重开归档时删掉的
   * worktree。返回每个 worktree 怎么样了。
   */
  async archive(sessionId: SessionId, archived: boolean): Promise<SessionWorktreeArchive[]> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    if (!archived) {
      this.#storage.sessions.setArchived(sessionId, undefined);
      this.#events.touch([sessionId]);
      return this.#serial(runtime, () => this.#restoreArchived(this.#record(runtime)));
    }
    await this.close(sessionId);
    if (this.#storage.sessions.get(sessionId)?.archivedAt === undefined) {
      this.#storage.sessions.setArchived(sessionId, new Date().toISOString());
      this.#events.touch([sessionId]);
    }
    return this.#serial(runtime, async () => {
      const worktreesDir = this.#worktreesDir;
      const record = this.#record(runtime);
      if (worktreesDir === undefined || record.archivedAt === undefined) return [];
      if (this.#snapshot(runtime).session.state !== 'closed') return [];
      const roots = worktreeRoots(this.#storage.sessions.family(record.id), worktreesDir);
      if (roots.length === 0) return [];
      return archiveWorktrees(worktreesDir, roots, new Date().toISOString());
    });
  }

  /**
   * `session.move`（0.81.0，domain-model §3.36，照 Codex 的 handoff_thread）：顶层会话在项目目录（本地 checkout）与 Host 开的 worktree
   * 之间换目录，没提交的改动跟着走。会话要是 `idle`、`error` 或 `closed`，不是支线、没归档、不是环境会话。先停下活动中的子会话、在
   * 原处打快照、搬好 git（session-move.ts），再放下当前的引擎会话：引擎能换目录（`relocate`）时在新目录恢复同一个引擎会话，否则在那里
   * 新开一个、交整段对话的摘要（同接力）。引擎挂不上时撤回 git 的改动、回 `ENGINE_ERROR`，会话还在原处（引擎会话下次发消息时自动
   * 恢复）。成功后改会话的目录，写 `session.moved`（不能换目录的引擎接着写同一来源的 `session.handoff`），引擎收得了说明时补一条。
   */
  async move(params: MethodParams<'session.move'>): Promise<MethodResult<'session.move'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const record = this.#record(runtime);
      const { session } = this.#snapshot(runtime);
      const refuse = (message: string) =>
        new HostError('INVALID_STATE', message, { state: session.state });
      const invalid = (message: string) =>
        new HostError('INVALID_PARAMS', message, { issues: [{ path: ['to'], message }] });
      if (record.side) throw refuse('a side session cannot move');
      if (record.archivedAt !== undefined) throw refuse('unarchive the session before moving it');
      if (ACTIVE_STATES.includes(session.state)) {
        throw new HostError(
          'SESSION_BUSY',
          'wait for the turn to finish before moving the session',
          {
            state: session.state,
            ...(session.activeTurn !== undefined && { activeTurn: session.activeTurn }),
          },
        );
      }
      if (record.environmentId !== undefined) {
        throw invalid('a session started from an environment cannot move');
      }
      const worktreesDir = this.#worktreesDir;
      if (worktreesDir === undefined) throw invalid('this host has no place for worktrees');
      const workspace = this.#storage.workspaces.get(record.workspaceId);
      if (!workspace || workspace.removedAt !== undefined) {
        throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${record.workspaceId} not found`);
      }
      if (this.#chats?.isChats(workspace) === true) throw invalid('a chat is not in a project');
      await this.#readyDirectory(record);
      const provider = this.#storage.providers.get(record.providerId);
      if (!provider) {
        throw new HostError('PROVIDER_NOT_FOUND', `provider ${record.providerId} not found`);
      }
      // 子会话跟着原来的目录与引擎：还在跑的先停下（父会话空闲时一般没有）。
      await this.#cancelChildren(runtime, 'turn_cancelled');

      const refId = newId('mov').slice('mov_'.length);
      let prepared: PreparedMove;
      try {
        if (params.to === 'worktree') {
          if ((record.worktrees?.length ?? 0) > 0) {
            throw new MoveError('state', 'the session is already in a worktree');
          }
          if (record.cwd !== workspace.rootPath) {
            throw new MoveError('params', "the session's folder is not the project folder");
          }
          const dir = join(worktreesDir, record.id);
          const roundTrip = this.#lastMovedToLocal(runtime);
          prepared = await prepareToWorktree({
            sessionId: record.id,
            cwd: record.cwd,
            dir,
            index: nextWorktreeIndex(dir),
            branch: `wevir/${record.id.slice(-8).toLowerCase()}`,
            ...(roundTrip !== undefined && { roundTrip }),
            refId,
          });
        } else {
          const roots = worktreeRoots([record], worktreesDir);
          const [root] = roots;
          if (root === undefined || roots.length !== 1 || record.worktrees?.length !== 1) {
            throw new MoveError('state', 'the session is not in a worktree Wevir opened');
          }
          prepared = await prepareToLocal({
            sessionId: record.id,
            cwd: record.cwd,
            root: root.root,
            localDir: workspace.rootPath,
            refId,
          });
        }
      } catch (error) {
        if (!(error instanceof MoveError)) throw error;
        throw error.kind === 'state' ? refuse(error.message) : invalid(error.message);
      }

      // 引擎：当前的引擎会话先放下，再在新目录挂上。
      const features = this.#featuresOf(provider.kind);
      const relocate = features?.relocate === true;
      const config: SessionConfig = { ...sessionConfig(record), cwd: prepared.cwd };
      const rules = await this.#rulePlan(
        prepared.cwd,
        record.providerId,
        customTarget(record),
        () => this.#profileVersion(record.workspaceId),
      );
      const from = {
        providerId: session.providerId,
        modelId: session.modelId,
        engineSessionId: runtime.engineSessionId,
      };
      const attachment = runtime.attachment;
      if (attachment) {
        attachment.detached = true;
        await this.#adapter.close(runtime.engineSessionId).catch((error: unknown) => {
          this.#onWarning('移动会话时关闭原来的引擎会话失败', {
            sessionId: runtime.id,
            error: errorText(error),
          });
        });
        this.#detach(runtime);
      }
      let engine: EngineSession;
      try {
        engine = relocate
          ? await this.#adapter.resumeSession(
              runtime.engineSessionId,
              await this.#engineConfig(runtime.id, config, rules, runtime.engineSessionId),
            )
          : await this.#adapter.createSession(await this.#engineConfig(runtime.id, config, rules));
      } catch (error) {
        await prepared.rollback();
        const info = engineErrorInfo(error, 'session_unavailable');
        throw new HostError('ENGINE_ERROR', info.message, info);
      }

      const moved: SessionMove = {
        to: params.to,
        from: record.cwd,
        cwd: prepared.cwd,
        ...(prepared.branch !== undefined && { branch: prepared.branch }),
        ...(prepared.previousBranch !== undefined && { previousBranch: prepared.previousBranch }),
        ref: prepared.ref,
        engine: relocate ? 'resumed' : 'handoff',
      };
      // 换不了目录的引擎：新的引擎会话没看过之前的对话，交给它整段对话的摘要（同接力的 full_thread_summary）。
      const plan = relocate
        ? undefined
        : this.#handoffPlan(runtime, from, undefined, features, { constraints: [], notes: [] });
      this.#storage.sessions.setLocation(record.id, {
        cwd: prepared.cwd,
        worktrees:
          params.to === 'worktree' && prepared.branch !== undefined
            ? [
                {
                  workspaceId: record.workspaceId,
                  path: prepared.cwd,
                  branch: prepared.branch,
                },
              ]
            : [],
      });
      const inputs: AppendInput[] = [{ type: 'session.moved', source: 'host', payload: moved }];
      if (plan === undefined) {
        inputs.push(resumedEvent(engine));
      } else {
        runtime.engineSessionId = engine.engineSessionId;
        const describe = (providerId: string, modelId: string) =>
          this.#describeModel(providerId, modelId);
        if (plan.historyTool && plan.assembly.kind === 'material') {
          this.#writeHistory(runtime.id, plan.toSeq, describe);
        }
        inputs.push({
          type: 'session.handoff',
          source: 'host',
          payload: {
            from,
            to: {
              providerId: record.providerId,
              modelId: engine.modelId ?? session.modelId,
              engineSessionId: engine.engineSessionId,
            },
            ...((engine.reasoningEffort ?? session.reasoningEffort) !== undefined && {
              reasoningEffort: engine.reasoningEffort ?? session.reasoningEffort,
            }),
            ...(config.fast === true && { fast: true }),
            ...(session.permissionMode !== undefined && { permissionMode: session.permissionMode }),
            resumed: false,
            strategy: plan.strategy,
            ...(plan.assembly.kind === 'material'
              ? handoffReceipt(plan)
              : { items: 0, omittedItems: 0 }),
            ...(engine.engineVersion !== undefined && { engineVersion: engine.engineVersion }),
          },
        });
      }
      const { state: sessionState, autoContinue } = this.#snapshot(runtime).session;
      if (sessionState !== 'idle') inputs.push(stateChanged(sessionState, 'idle', 'resumed'));
      // 排着的额度恢复后自动继续等的是原来那个账号的重置：换了来源就取消，免得到时用新来源替用户发继续消息。
      if (autoContinue !== undefined) inputs.push(autoContinueEvent(autoContinue.turnId, null));
      this.#write(runtime, inputs);
      const rulesInput = this.#rulesInput(runtime.id, rules, runtime.engineSessionId, {
        fresh: !relocate,
      });
      if (rulesInput !== undefined) this.#write(runtime, [rulesInput]);
      try {
        this.#attach(runtime);
      } catch (error) {
        this.#engineFailed(runtime, engineErrorInfo(error));
      }
      if (
        this.#adapter.injectNote !== undefined &&
        this.#adapter.supports?.(runtime.engineSessionId, 'injectNote') !== false
      ) {
        await this.#adapter.injectNote(runtime.engineSessionId, moveNote(moved)).catch((error) =>
          this.#onWarning('移动会话的说明没能补进引擎的上下文', {
            sessionId: runtime.id,
            error: errorText(error),
          }),
        );
      }
      return { session: this.#snapshot(runtime).session, moved };
    });
  }

  /** 上一次移动是移回本地、本地换到了 worktree 的分支（再移进 worktree 时重开那个分支、本地换回之前的分支）。 */
  #lastMovedToLocal(
    runtime: SessionRuntime,
  ): { branch: string; previousBranch: string } | undefined {
    let last: SessionMove | undefined;
    for (const event of this.#events.readTypes(runtime.id, ['session.moved'])) {
      if (event.type === 'session.moved') last = event.payload;
    }
    return last?.to === 'local' && last.branch !== undefined && last.previousBranch !== undefined
      ? { branch: last.branch, previousBranch: last.previousBranch }
      : undefined;
  }

  /** 重开一家会话归档时删掉的 worktree（0.81.0）；在会话的命令队列里调用。 */
  async #restoreArchived(record: SessionRecord): Promise<SessionWorktreeArchive[]> {
    if (this.#worktreesDir === undefined) return [];
    const ids = this.#storage.sessions.family(record.id).map((member) => member.id);
    const results = await restoreWorktrees(this.#worktreesDir, ids);
    for (const result of results) {
      if (result.status === 'failed') {
        this.#onWarning('恢复归档的 worktree 失败', {
          sessionId: record.id,
          path: result.path,
          reason: result.reason,
          message: result.message,
        });
      }
    }
    return results;
  }

  /** 会话的目录要在：归档时删掉的 worktree 先重开（0.81.0），之后不在时回 `WORKSPACE_PATH_INVALID`。 */
  async #readyDirectory(record: SessionRecord): Promise<void> {
    const top = record.parentSessionId === undefined ? record : this.#topRecord(record);
    if (top !== undefined) await this.#restoreArchived(top);
    await assertDirectory(record.cwd);
  }

  #topRecord(record: SessionRecord): SessionRecord | undefined {
    let current: SessionRecord | undefined = record;
    while (current?.parentSessionId !== undefined) {
      current = this.#storage.sessions.get(current.parentSessionId);
    }
    return current;
  }

  #assertDeletable(sessionId: SessionId): SessionRecord {
    const invalid = (path: string, message: string) =>
      new HostError('INVALID_PARAMS', message, { issues: [{ path: [path], message }] });
    const record = this.#storage.sessions.get(sessionId);
    if (!record) throw new HostError('SESSION_NOT_FOUND', `session ${sessionId} not found`);
    if (record.parentSessionId !== undefined || record.side) {
      throw invalid('sessionId', 'only top-level sessions can be deleted');
    }
    if (record.archivedAt === undefined) {
      throw invalid('sessionId', 'only archived sessions can be deleted');
    }
    return record;
  }

  /** 会话删掉了（0.43.0）：断开还挂着的引擎会话，忘掉运行时与它们的提问。 */
  #forget(sessionIds: readonly SessionId[]): void {
    const ids = new Set<SessionId>(sessionIds);
    for (const id of ids) {
      const runtime = this.#runtimes.get(id);
      if (runtime === undefined) continue;
      this.#detach(runtime);
      this.#runtimes.delete(id);
      this.#recaps.forget(id);
      this.workGroupSummaries.forget(id);
      this.#insightRuns.get(id)?.abort();
      this.#insightRuns.delete(id);
      this.#insightChecks.delete(id);
    }
    for (const [questionId, sessionId] of this.#questionSessions) {
      if (!ids.has(sessionId)) continue;
      this.#questionSessions.delete(questionId);
      this.#clearQuestionTimer(questionId);
    }
  }

  /**
   * `session.rename`（0.23.0）：用户改名，写 `session.title_changed`（`user`），之后模型生成的标题不再覆盖它（生成标题只在
   * 来源是 `first_prompt` 时写）。标题与来源都没变时不写。子会话由父 agent 驱动，不能改名。已关闭、只读的会话可以。
   */
  /**
   * 应用级工具的 `wevir_show`（0.30.0）：在会话的流里写 `ui.show`，正在看这个会话的客户端打开对应的窗格。会话有进行中的回合时
   * 带上它。
   */
  showInUi(sessionId: SessionId, target: UiShowTarget): void {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const turnId = runtime.turn?.turnId;
    this.#write(runtime, [
      {
        type: 'ui.show',
        source: 'host',
        payload: { target, ...(turnId !== undefined && { turnId }) },
      },
    ]);
  }

  renderUi(sessionId: SessionId, title: string, html: string): boolean {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const turnId = runtime.turn?.turnId;
    if (turnId === undefined) return false;
    this.#write(runtime, [
      { type: 'ui.rendered', source: 'host', payload: { turnId, title, html } },
    ]);
    return true;
  }

  /**
   * 应用级工具的 `wevir_share_file`（0.40.0）：在会话的流里写 `file.shared`，消息流在当时的位置出现文件卡片。会话有进行中的回合时
   * 带上它。
   */
  async shareFiles(sessionId: SessionId, files: readonly SharedFile[]): Promise<void> {
    this.#assertOpen();
    const prepared = await this.#events.prepareSharedFiles(sessionId, files);
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const turnId = runtime.turn?.turnId;
    this.#write(
      runtime,
      [
        {
          type: 'file.shared',
          source: 'host',
          payload: { files: [...files], ...(turnId !== undefined && { turnId }) },
        },
      ],
      {
        inTransaction: (events) => {
          const event = events.find((event) => event.type === 'file.shared');
          if (event) prepared?.(event);
        },
      },
    );
  }

  /**
   * 应用级工具的 `wevir_mark_chapter`（0.82.0）：在会话的流里写 `chapter.marked`，消息流在当时的位置出现章节分隔线。会话有进行中的回合时
   * 带上它。
   */
  markChapter(sessionId: SessionId, title: string, summary?: string): void {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const turnId = runtime.turn?.turnId;
    this.#write(runtime, [
      {
        type: 'chapter.marked',
        source: 'host',
        payload: {
          title,
          ...(summary !== undefined && { summary }),
          ...(turnId !== undefined && { turnId }),
        },
      },
    ]);
  }

  /**
   * 应用级工具的 `wevir_wrap_up`（0.128.0）：在进行中的回合上写 `turn.wrap_up`，同一回合再调就再写一条（后一条为准）。没有进行中的
   * 回合时不写，返回 `false`。
   */
  wrapUp(
    sessionId: SessionId,
    wrapUp: { recap: string; ask?: string; actions?: WrapUpAction[]; blocked?: true },
  ): boolean {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const turnId = runtime.turn?.turnId;
    if (turnId === undefined) return false;
    this.#write(runtime, [
      { type: 'turn.wrap_up', source: 'host', payload: { turnId, ...wrapUp } },
    ]);
    return true;
  }

  /**
   * 应用级工具的 `wevir_report_findings`（0.83.0）：发现存成批注（针对未提交的改动），在会话的流里写 `review.findings`，消息流在
   * 当时的位置出现发现卡片。返回事件里的发现。
   */
  async reportFindings(
    sessionId: SessionId,
    input: { findings: readonly FindingInput[]; summary?: string },
  ): Promise<ReviewFinding[]> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const findings = await this.#recordFindings(
      sessionId,
      input.findings,
      'uncommitted',
      runtime.turn?.turnId,
    );
    this.#writeFindings(runtime, 'tool', findings, input.summary);
    return findings;
  }

  async #recordFindings(
    sessionId: SessionId,
    findings: readonly FindingInput[],
    source: 'uncommitted' | 'branch' | 'custom' | 'commit',
    turnId: TurnId | undefined,
  ): Promise<ReviewFinding[]> {
    if (this.#reviewFindings !== undefined && (source === 'uncommitted' || source === 'branch')) {
      const input = { findings, source, ...(turnId !== undefined && { turnId }) };
      try {
        return await this.#reviewFindings(sessionId, input);
      } catch (error) {
        this.#onWarning('failed to store review findings as comments', {
          sessionId,
          error: errorText(error),
        });
      }
    }
    return findings.slice(0, REVIEW_FINDINGS_MAX).map((finding) => ({
      title: finding.title.slice(0, REVIEW_FINDING_TITLE_MAX_LENGTH) || '—',
      body: finding.body.slice(0, REVIEW_COMMENT_BODY_MAX_LENGTH),
      ...(finding.priority !== undefined && { priority: finding.priority }),
      ...(finding.confidence !== undefined && { confidence: finding.confidence }),
      location: `${finding.path}:${finding.startLine}-${finding.endLine}`,
    }));
  }

  #writeFindings(
    runtime: SessionRuntime,
    origin: 'review' | 'tool',
    findings: ReviewFinding[],
    summary: string | undefined,
  ): void {
    const turnId = runtime.turn?.turnId;
    const text = summary?.trim().slice(0, REVIEW_SUMMARY_MAX_LENGTH);
    this.#write(runtime, [
      {
        type: 'review.findings',
        source: 'host',
        payload: {
          origin,
          ...(text !== undefined && text !== '' && { summary: text }),
          findings,
          ...(turnId !== undefined && { turnId }),
        },
      },
    ]);
  }

  async rename(sessionId: SessionId, title: string): Promise<Session> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const { session } = this.#snapshot(runtime);
      if (session.title !== title || session.titleSource !== 'user') {
        this.#write(runtime, [
          { type: 'session.title_changed', source: 'host', payload: { title, source: 'user' } },
        ]);
      }
      return this.#snapshot(runtime).session;
    });
  }

  /** 打回合快照的会话（0.20.0）：顶层、不是支线的会话，返回它的目录。子会话的改动算在父会话的回合里。 */
  #checkpointCwd(runtime: SessionRuntime): string | undefined {
    if (this.#checkpoints === undefined || runtime.parentId !== undefined) return undefined;
    const record = this.#storage.sessions.get(runtime.id);
    return record && !record.side ? record.cwd : undefined;
  }

  /** Create a writable session from a read-only history. */
  async createFromHistory(
    sourceSessionId: SessionId,
    options: Omit<MethodParams<'session.createFromHistory'>, 'sessionId'> = {},
  ): Promise<Session> {
    this.#assertOpen();
    const runtime = this.#runtime(sourceSessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const record = this.#record(runtime);
      const source = this.#snapshot(runtime).session;
      if (source.readOnly === undefined || record.side === true) {
        throw new HostError('INVALID_STATE', 'a read-only top-level session is required', {
          state: source.state,
        });
      }
      const providerId = options.providerId ?? source.providerId;
      const provider = this.#storage.providers.get(providerId);
      if (provider === undefined)
        throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
      const sameProvider = providerId === source.providerId;
      const modelId =
        options.modelId ??
        (sameProvider && source.modelId !== 'unknown' ? source.modelId : provider.defaultModelId);
      const reasoningEffort =
        options.reasoningEffort ?? (sameProvider ? source.reasoningEffort : undefined);
      const sourceEvents = this.#events.readSince(sourceSessionId, 0, source.lastSeq);
      if (
        record.origin?.kind === 'imported' &&
        !sourceEvents.some(
          (event) => event.type === 'session.read_only' && event.payload.reason === 'imported',
        )
      ) {
        throw new HostError('INVALID_STATE', 'session import is still in progress', {
          state: source.state,
        });
      }
      const { turns, hidden } = this.#finishedTurns(sourceSessionId);
      const visible = new Set(
        turns.filter((turn) => !hidden.has(turn.turnId)).map((turn) => turn.turnId),
      );
      const describe = (p: string, m: string) => this.#describeModel(p, m);
      const features = this.#featuresOf(provider.kind);
      const historyTool = features?.historyTool === true && this.#historyDir !== undefined;
      const extras = await this.#handoffExtras(runtime, options.handoff);
      const workspace = options.workspaceSnapshot
        ? await this.#prepareWorkspaceHandoff?.(sourceSessionId, options)
        : undefined;
      if (options.workspaceSnapshot && !workspace)
        throw new HostError('INVALID_STATE', 'workspace handoff is unavailable', {
          state: source.state,
        });
      const assembly = assembleHandoff({
        sessionId: sourceSessionId,
        strategy: FULL_THREAD_SUMMARY,
        fromModel: describe(source.providerId, source.modelId),
        covered: { fromSeq: 1, toSeq: source.lastSeq },
        items: historyItems(
          sourceEvents.filter((event) => {
            const turnId = (event.payload as { turnId?: TurnId }).turnId;
            return turnId === undefined || visible.has(turnId);
          }),
          describe,
        ),
        historyTool,
        constraints: [...extras.constraints, ...(workspace ? [workspace.codeState] : [])],
        notes: extras.notes,
        ...(extras.episode && {
          episode: {
            text: episodeMarkdown(extras.episode),
            source: {
              kind: 'episode' as const,
              id: extras.episode.id,
              revision: extras.episode.revision,
              throughSeq: extras.episode.throughSeq,
            },
          },
        }),
      });
      if (assembly.kind === 'over_budget') throw handoffOverBudget(assembly);
      const imported = record.origin?.kind === 'imported' ? record.origin : undefined;
      const native =
        !workspace &&
        imported !== undefined &&
        provider.kind === (imported.app === 'claude' ? 'claude' : 'chatgpt') &&
        imported.nativeCompatible !== false &&
        this.#storage.sessions.getByEngineSessionId(this.#engine, imported.externalId) ===
          undefined &&
        (await this.#adapter.canResumeExternalSession?.(imported, {
          cwd: record.cwd,
          providerId,
          modelId,
          ...(reasoningEffort !== undefined && { reasoningEffort }),
        })) === true;
      if (historyTool) this.#writeHistory(sourceSessionId, source.lastSeq, describe);
      const created = await this.create(
        {
          workspaceId: source.workspaceId,
          providerId,
          modelId,
          ...(reasoningEffort !== undefined && { reasoningEffort }),
          ...(source.permissionMode !== undefined && { permissionMode: source.permissionMode }),
        },
        {
          sameDirectoryAs: sourceSessionId,
          ...(record.toolPreset !== undefined && { toolPreset: record.toolPreset as ToolPreset }),
          history: {
            origin: {
              kind: 'history',
              sessionId: sourceSessionId,
              via: 'handoff',
              syncContinuation: this.#execution?.continuation(sourceSessionId),
              ...(record.origin?.role !== undefined && { role: record.origin.role }),
              ...(workspace && { workspaceSnapshot: workspace.origin }),
            },
            ...(workspace && { directory: workspace.cwd }),
            ...(native && imported !== undefined && { engineSessionId: imported.externalId }),
            ...(assembly.kind === 'material' && { context: assembly.context }),
          },
        },
      );
      if (source.title !== '')
        this.#events.append(created.id, {
          type: 'session.title_changed',
          source: 'host',
          payload: { title: source.title, source: 'first_prompt' },
        });
      return this.#snapshot(this.#runtime(created.id)).session;
    });
  }

  /**
   * `session.resume`：`error` / `closed` 时把引擎会话重新挂上（创建时的 cwd），成功后写 `session.resumed` 并转
   * `idle`（#12）；其他状态成功、无操作。工作区目录不在了返回 `WORKSPACE_PATH_INVALID`，不写事件。引擎拒绝时
   * 追加一条 `engine.error`（`session_unavailable`）、状态不变，返回 `ENGINE_ERROR`；引擎会话恢复不了
   * （`session_lost`）时另写 `session.read_only`。只读的会话照样重试引擎（引擎数据可能已经找回），成功即解除。
   */
  async resume(sessionId: SessionId): Promise<Session> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const snapshot = this.#snapshot(runtime);
      const { session } = snapshot;
      if (session.state !== 'error' && session.state !== 'closed') return session;
      const record = this.#record(runtime);
      if (record.origin?.kind === 'imported' || record.origin?.kind === 'synced') {
        throw new HostError('INVALID_STATE', 'imported sessions are read-only', {
          state: session.state,
        });
      }
      if (!this.#storage.providers.get(record.providerId)) {
        throw new HostError('PROVIDER_NOT_FOUND', `provider ${record.providerId} not found`);
      }
      await this.#readyDirectory(record);
      let engine: EngineSession;
      const rules = await this.#rulePlan(record.cwd, record.providerId, customTarget(record), () =>
        this.#profileVersion(record.workspaceId),
      );
      try {
        engine = await this.#adapter.resumeSession(
          runtime.engineSessionId,
          await this.#engineConfig(
            runtime.id,
            sessionConfig(record),
            rules,
            runtime.engineSessionId,
          ),
        );
        if (!runtime.attachment) this.#attach(runtime);
      } catch (error) {
        const info = engineErrorInfo(error, 'session_unavailable');
        this.#write(runtime, [engineError(info, false), ...readOnlyInputs(snapshot, error)]);
        throw new HostError('ENGINE_ERROR', info.message, info);
      }
      const rulesInput = this.#rulesInput(runtime.id, rules, runtime.engineSessionId, {
        fresh: false,
      });
      this.#write(runtime, [
        resumedEvent(engine),
        ...(rulesInput === undefined ? [] : [rulesInput]),
        stateChanged(session.state, 'idle', 'resumed'),
      ]);
      return this.#snapshot(runtime).session;
    });
  }

  /**
   * `session.fork`：从顶层会话分出一个新会话。被分的会话不能是子会话、支线、只读、出错或已关闭，要有完成的回合；引擎会话没挂上时
   * 先自动恢复。排在被分会话的命令队列里；它的回合进行中也可以（只分到完成的回合）。新会话沿用它的项目、目录、Provider、模型、推理
   * 档位、权限模式与环境字段（不含 worktree），事件流从 `session.created`（带 `forkedFrom`）开始。被分的会话是用预设角色开的时，
   * 新会话的记录带 `origin: { kind: 'fork', role }`，受同一个角色的工具限制；工具预设也抄过去（对话里用过的工具还在）。
   *
   * - 支线（`side: true`，0.17.0，domain-model §3.12）：到最近一个完成的回合，带 `side`，不进 `session.list`。
   * - 分支（不带 `side`，0.38.0，§3.18）：到 `turnId`（省略时最近一个完成的回合），普通的顶层会话，标题同被分的会话；
   *   `session.created` 之后抄来被分会话到那个回合为止的消息记录（`#branchHistory`）。引擎去掉那个回合之后的回合
   *   （`dropTurns`）。接力（0.25.0）之前的回合不在现在的引擎里，分不了。
   *
   * `options`（Agent 分出自己，`wevir_session_create` 的 `context: "fork"`）：`openedBy` 记成 Agent 开的会话（`origin` 是 `agent`，
   * 带被分会话的角色），`worktree` 在新开的 worktree 里（不带被分会话的环境），`permissionMode` 换掉抄来的权限模式。只用于分支。
   */
  async fork(
    params: MethodParams<'session.fork'>,
    options: AgentForkOptions = {},
  ): Promise<Session> {
    this.#assertOpen();
    const side = params.side === true;
    if (side && params.turnId !== undefined) {
      throw invalidContent(['turnId'], 'a side session forks at the latest finished turn');
    }
    const source = this.#runtime(params.sessionId);
    this.#assertNotChild(source);
    const fork = this.#adapter.fork?.bind(this.#adapter);
    return this.#serial(source, async () => {
      const record = this.#record(source);
      const { session } = this.#snapshot(source);
      const refuse = (message: string) =>
        new HostError('INVALID_STATE', message, { state: session.state });
      if (fork === undefined || (!side && this.#adapter.branches !== true)) {
        throw refuse('this host engine cannot fork sessions');
      }
      if (record.side) throw refuse('a side session cannot be forked again');
      if (session.readOnly !== undefined) throw refuse('session is read-only');
      if (session.state === 'error' || session.state === 'closed') {
        throw refuse(`session is ${session.state}; resume it first`);
      }
      const { turns, handoffSeq, hidden } = this.#finishedTurns(source.id);
      const visibleTurns = turns.filter((turn) => !hidden.has(turn.turnId));
      if (visibleTurns.length === 0) throw refuse('session has no finished turn to fork from');
      const target =
        params.turnId === undefined
          ? visibleTurns.at(-1)
          : visibleTurns.find((turn) => turn.turnId === params.turnId);
      if (target === undefined) {
        throw invalidContent(['turnId'], 'turnId is not a finished turn of the session');
      }
      const index = turns.indexOf(target);
      // 刚接力（0.25.0）、新引擎还没跑过回合时，它的会话里没有可分的内容；接力之前的回合不在新引擎里。
      if (this.#events.handoffState(source.id)?.context !== undefined) {
        throw refuse('the session just switched models; send a message before forking');
      }
      if (target.seq < handoffSeq) {
        throw refuse('the turn is from before the session switched models');
      }
      const nativeTurnId =
        target.engineRef?.engineSessionId === source.engineSessionId
          ? target.engineRef.messageId
          : undefined;
      const atHead = session.state === 'idle' && index === turns.length - 1;
      const following = turns.slice(index + 1);
      const dropTurns = side
        ? 0
        : nativeTurnId === undefined
          ? this.#nativeSuffix(source, target, following).afterCount
          : following.length;
      if (!source.attachment) await this.#autoResume(source);
      if (!side && this.#adapter.supports?.(source.engineSessionId, 'branch') === false) {
        throw refuse("the session's engine cannot branch");
      }
      const sessionId = newId('ses');
      // Agent 分出自己时可以在新开的 worktree 里（同 `session.create` 的 `worktree: 'new'`），不带被分会话的环境。
      const prepared =
        options.worktree === true && !side
          ? await this.#prepareEnvironment(
              {
                workspaceId: record.workspaceId as WorkspaceId,
                providerId: record.providerId as ProviderId,
                worktree: 'new',
              },
              sessionId,
              await this.#createWorkspace({
                workspaceId: record.workspaceId as WorkspaceId,
                providerId: record.providerId as ProviderId,
                worktree: 'new',
              }),
              record.providerId,
            )
          : undefined;
      const config = sessionConfig(record);
      const permissionMode = options.permissionMode ?? record.permissionMode;
      if (permissionMode !== undefined) config.permissionMode = permissionMode as PermissionMode;
      const environmentId = prepared === undefined ? record.environmentId : undefined;
      const extraRoots = prepared === undefined ? record.extraRoots : prepared.extraRoots;
      if (prepared !== undefined) {
        config.cwd = prepared.cwd;
        if (prepared.extraRoots.length > 0) config.additionalRoots = prepared.extraRoots;
        else delete config.additionalRoots;
      }
      // 角色会话分出来的会话带着同一个角色（工具限制跟着走）；记在自己的记录里，被分的会话之后删了也不丢。
      const role = record.origin?.role;
      const openedBy = side ? undefined : options.openedBy;
      const origin: SessionRecord['origin'] =
        openedBy !== undefined
          ? { kind: 'agent', sessionId: openedBy, ...(role !== undefined && { role }) }
          : role === undefined
            ? undefined
            : { kind: 'fork', sessionId: source.id, role };
      let engineSession: EngineSession;
      this.#creating.set(sessionId, {
        cwd: config.cwd,
        workspaceId: record.workspaceId,
        providerId: record.providerId,
        ...(origin !== undefined && { origin }),
        ...(record.toolPreset !== undefined && { toolPreset: record.toolPreset }),
        ...(environmentId !== undefined && { environmentId }),
      });
      const profile = this.#profileVersion(record.workspaceId);
      const rules = await this.#rulePlan(
        config.cwd,
        record.providerId,
        customTarget({ origin }),
        () => profile,
      );
      const profileVersion = await profile;
      try {
        engineSession = await fork(
          source.engineSessionId,
          await this.#engineConfig(sessionId, config, rules),
          side
            ? { kind: 'side' }
            : {
                kind: 'branch',
                dropTurns,
                ...(nativeTurnId !== undefined && { nativeTurnId }),
                atHead,
              },
        );
      } catch (error) {
        this.#creating.delete(sessionId);
        await prepared?.undo();
        const info = engineErrorInfo(error);
        throw new HostError('ENGINE_ERROR', info.message, info);
      }

      const now = isoNow();
      const modelId = engineSession.modelId ?? config.modelId;
      const reasoningEffort = engineSession.reasoningEffort ?? config.reasoningEffort;
      const forkedFrom = { sessionId: source.id, turnId: target.turnId };
      try {
        const forked: SessionRecord = {
          id: sessionId,
          workspaceId: record.workspaceId,
          cwd: config.cwd,
          engine: this.#engine,
          engineSessionId: engineSession.engineSessionId,
          providerId: record.providerId,
          modelId,
          forkedFrom,
          ...(side && { side: true as const }),
          title: '',
          titleSource: 'first_prompt',
          state: 'idle',
          lastSeq: 0,
          createdAt: now,
          updatedAt: now,
        };
        if (reasoningEffort !== undefined) forked.reasoningEffort = reasoningEffort;
        if (config.fast === true) forked.fast = true;
        if (permissionMode !== undefined) forked.permissionMode = permissionMode;
        if (environmentId !== undefined) forked.environmentId = environmentId;
        if (extraRoots !== undefined && extraRoots.length > 0) forked.extraRoots = extraRoots;
        if (prepared !== undefined && prepared.worktrees.length > 0) {
          forked.worktrees = prepared.worktrees;
        }
        if (origin !== undefined) forked.origin = origin;
        if (record.toolPreset !== undefined) forked.toolPreset = record.toolPreset;
        if (profileVersion !== undefined) forked.profileVersionId = profileVersion.id;
        this.#storage.sessions.insert(forked);
        this.#events.append(sessionId, {
          type: 'session.created',
          source: 'host',
          payload: {
            workspaceId: record.workspaceId as WorkspaceId,
            cwd: config.cwd,
            providerId: record.providerId,
            modelId,
            ...(reasoningEffort !== undefined && { reasoningEffort }),
            ...(config.fast === true && { fast: true }),
            ...(permissionMode !== undefined && {
              permissionMode: permissionMode as PermissionMode,
            }),
            ...(environmentId !== undefined && {
              environmentId: environmentId as EnvironmentId,
            }),
            ...(extraRoots !== undefined && extraRoots.length > 0 && { extraRoots }),
            ...(prepared !== undefined &&
              prepared.worktrees.length > 0 && { worktrees: prepared.worktrees }),
            ...(openedBy !== undefined && {
              openedBy: { sessionId: openedBy, ...(role !== undefined && { role }) },
            }),
            forkedFrom,
            ...(side && { side: true as const }),
            ...(engineSession.engineVersion !== undefined && {
              engineVersion: engineSession.engineVersion,
            }),
            ...(record.toolPreset !== undefined && {
              toolPreset: record.toolPreset as ToolPreset,
            }),
          },
        });
        if (!side) {
          this.#events.appendHistory(sessionId, this.#branchHistory(source.id, target.seq));
          if (session.title !== '') {
            this.#events.append(sessionId, {
              type: 'session.title_changed',
              source: 'host',
              payload: { title: session.title, source: session.titleSource },
            });
          }
        }
        // 规则文件（0.68.0）：分出来的引擎会话带着被分会话的上下文，随消息补过的不再补。
        const rulesInput = this.#rulesInput(sessionId, rules, engineSession.engineSessionId, {
          fresh: true,
          inherited: true,
        });
        if (rulesInput !== undefined) this.#events.append(sessionId, rulesInput);
      } catch (error) {
        await this.#adapter.close(engineSession.engineSessionId).catch(this.#onError);
        await prepared?.undo();
        throw error;
      } finally {
        this.#creating.delete(sessionId);
      }
      const runtime = this.#runtime(sessionId);
      try {
        this.#attach(runtime);
      } catch (error) {
        this.#engineFailed(runtime, engineErrorInfo(error));
      }
      return this.#snapshot(runtime).session;
    });
  }

  /**
   * Agent 分出自己（`wevir_session_create` 的 `context: "fork"`）：分到最近一个完成的回合，进行中的回合（调工具的这个）不带。
   * 引擎能分支、那个回合也在现在的引擎里时原生分支（`fork`，带 `openedBy`）；否则（引擎不能分支、刚接力过）新建同一来源、模型、
   * 档位与目录的会话，被分会话到那个回合为止的历史整理成接力材料（`assembleHandoff`，同一份预算），随第一条消息交给新引擎，
   * 消息记录里只有简报。`via` 说是哪一种。
   */
  async agentFork(
    sourceId: SessionId,
    options: Omit<AgentForkOptions, 'openedBy'> = {},
  ): Promise<{ session: Session; via: 'native' | 'handoff' }> {
    this.#assertOpen();
    const source = this.#runtime(sourceId);
    this.#assertNotChild(source);
    const record = this.#record(source);
    const { session } = this.#snapshot(source);
    const refuse = (message: string) =>
      new HostError('INVALID_STATE', message, { state: session.state });
    if (record.side) throw refuse('a side session cannot be forked again');
    if (session.readOnly !== undefined) throw refuse('session is read-only');
    const { turns, handoffSeq, hidden } = this.#finishedTurns(source.id);
    const target = turns.filter((turn) => !hidden.has(turn.turnId)).at(-1);
    if (target === undefined) throw refuse('session has no finished turn to fork from');
    if (this.#branchable(source) && target.seq >= handoffSeq) {
      const forked = await this.fork({ sessionId: sourceId }, { ...options, openedBy: sourceId });
      return { session: forked, via: 'native' };
    }
    const role = record.origin?.role;
    const permissionMode = options.permissionMode ?? record.permissionMode;
    const created = await this.create(
      {
        workspaceId: record.workspaceId as WorkspaceId,
        providerId: record.providerId as ProviderId,
        modelId: record.modelId,
        ...(record.reasoningEffort !== undefined && { reasoningEffort: record.reasoningEffort }),
        ...(permissionMode !== undefined && { permissionMode: permissionMode as PermissionMode }),
        ...(options.worktree === true && { worktree: 'new' as const }),
      },
      {
        openedBy: sourceId,
        ...(role !== undefined && { role }),
        ...(options.worktree !== true && { sameDirectoryAs: sourceId }),
      },
    );
    const describe = (provider: string, model: string) => this.#describeModel(provider, model);
    const events = this.#events.readSince(source.id, 0, target.seq).filter((event) => {
      if (event.seq > target.seq) return false;
      const turnId = (event.payload as { turnId?: TurnId }).turnId;
      return turnId === undefined || !hidden.has(turnId);
    });
    const items = historyItems(events, describe);
    const kind = this.#storage.providers.get(record.providerId)?.kind;
    const features = kind === undefined ? undefined : this.#featuresOf(kind);
    const historyTool = features?.historyTool === true && this.#historyDir !== undefined;
    const assembly = assembleHandoff({
      sessionId: source.id,
      strategy: FORK_SUMMARY,
      fromModel: describe(record.providerId, record.modelId),
      covered: { fromSeq: 1, toSeq: target.seq },
      items,
      historyTool,
    });
    if (assembly.kind === 'material') {
      if (historyTool) this.#writeHistory(source.id, target.seq, describe);
      this.#forkContext.set(created.id, assembly.context);
    }
    return { session: created, via: 'handoff' };
  }

  /** 会话现在的引擎能不能分支（0.38.0）：适配器能，引擎会话也没说不能；刚接力、新引擎还没跑过回合时不能。 */
  #branchable(runtime: SessionRuntime): boolean {
    if (this.#adapter.fork === undefined || this.#adapter.branches !== true) return false;
    if (this.#events.handoffState(runtime.id)?.context !== undefined) return false;
    try {
      return this.#adapter.supports?.(runtime.engineSessionId, 'branch') !== false;
    } catch {
      return false;
    }
  }

  /**
   * 撤回最新回合，或在核对最新可见回合后撤到指定回合之前。引擎只能撤自己的历史，不能跨接力段。
   */
  async rewind(params: MethodParams<'session.rewind'>): Promise<{ seq: number }> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    const rewind = this.#adapter.rewind?.bind(this.#adapter);
    return this.#serial(runtime, async () => {
      const record = this.#record(runtime);
      const { session } = this.#snapshot(runtime);
      const refuse = (message: string) =>
        new HostError('INVALID_STATE', message, { state: session.state });
      if (rewind === undefined) throw refuse('this host engine cannot rewind turns');
      if (record.side) throw refuse('a side session cannot be rewound');
      if (session.readOnly !== undefined) throw refuse('session is read-only');
      if (session.state === 'error' || session.state === 'closed') {
        throw refuse(`session is ${session.state}; resume it first`);
      }
      if (session.state !== 'idle') {
        throw new HostError('SESSION_BUSY', 'a turn is running', { state: session.state });
      }
      const { turns, handoffSeq, hidden } = this.#finishedTurns(runtime.id);
      const last = turns.filter((turn) => !hidden.has(turn.turnId)).at(-1);
      const target = turns.find(
        (turn) => turn.turnId === params.turnId && !hidden.has(turn.turnId),
      );
      if (
        !last ||
        !target ||
        (params.through
          ? last.turnId !== params.expectedLatestTurnId
          : last.turnId !== params.turnId)
      ) {
        throw refuse('the visible turn history has changed');
      }
      if (this.#events.handoffState(runtime.id)?.context !== undefined || target.seq < handoffSeq) {
        throw refuse('the turn is from before the session switched models');
      }
      const following = turns.slice(turns.indexOf(target) + 1);
      const { count, firstEngineTurnId } = this.#nativeSuffix(runtime, target, following);
      if (!runtime.attachment) await this.#autoResume(runtime);
      if (this.#adapter.supports?.(runtime.engineSessionId, 'rewind') === false) {
        throw refuse("the session's engine cannot rewind turns");
      }
      try {
        await rewind(runtime.engineSessionId, count, firstEngineTurnId);
      } catch (error) {
        const info = engineErrorInfo(error);
        throw new HostError('ENGINE_ERROR', info.message, info);
      }
      const rewound = this.#events.appendMany(
        runtime.id,
        [...following.reverse(), target].map((turn) => ({
          type: 'turn.rewound',
          source: 'host',
          payload: { turnId: turn.turnId },
        })),
      );
      return { seq: (rewound.at(-1) as WevirEvent).seq };
    });
  }

  /**
   * `session.undo`（0.51.0，domain-model §3.22）：撤销会话最后一个看得见的回合——目录里的文件还原到这个回合开始前（回合快照，
   * §3.13），消息记录隐藏它，引擎的上下文里补一条说明。引擎自己的历史不动，所以不要求引擎能撤回；会话要空闲、不是支线或只读、
   * 引擎收得了说明（`injectNote`）。文件不能还原（不在 git 仓库、没有快照、HEAD 动过）时对话照样撤销，结果的 `files` 说明；还原
   * 中途出错回 `INVALID_STATE`，目录已放回原样、不写事件。
   */
  async undo(params: MethodParams<'session.undo'>): Promise<MethodResult<'session.undo'>> {
    return this.#undoRedo(params, 'undo');
  }

  /** `session.redo`：重做最近撤销的回合；撤销之后会话开始过新回合就没有可重做的了。其余同 `session.undo`。 */
  async redo(params: MethodParams<'session.redo'>): Promise<MethodResult<'session.redo'>> {
    return this.#undoRedo(params, 'redo');
  }

  async #undoRedo(
    params: { sessionId: SessionId; turnId?: TurnId | undefined },
    kind: 'undo' | 'redo',
  ): Promise<{ seq: number; turnId: TurnId; files: FilesRestore }> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const record = this.#record(runtime);
      const { session } = this.#snapshot(runtime);
      const refuse = (message: string) =>
        new HostError('INVALID_STATE', message, { state: session.state });
      if (this.#adapter.injectNote === undefined) {
        throw refuse(`this host engine cannot ${kind} turns`);
      }
      if (record.side) throw refuse(`a side session cannot ${kind} turns`);
      if (session.readOnly !== undefined) throw refuse('session is read-only');
      if (session.state === 'error' || session.state === 'closed') {
        throw refuse(`session is ${session.state}; resume it first`);
      }
      if (session.state !== 'idle') {
        throw new HostError('SESSION_BUSY', 'a turn is running', { state: session.state });
      }
      const { turns, hidden, redo } = this.#finishedTurns(runtime.id);
      const targetId =
        kind === 'undo'
          ? turns.filter((turn) => !hidden.has(turn.turnId)).at(-1)?.turnId
          : redo.at(-1);
      if (targetId === undefined) {
        throw refuse(kind === 'undo' ? 'there is no turn to undo' : 'there is no turn to redo');
      }
      if (params.turnId !== undefined && params.turnId !== targetId) {
        throw refuse(
          kind === 'undo'
            ? 'only the last turn can be undone'
            : 'only the most recently undone turn can be redone',
        );
      }
      if (!runtime.attachment) await this.#autoResume(runtime);
      if (this.#adapter.supports?.(runtime.engineSessionId, 'injectNote') === false) {
        throw refuse(`the session's engine cannot ${kind} turns`);
      }

      const cwd = this.#checkpointCwd(runtime);
      let files: FilesRestore = { status: 'unavailable', reason: 'no_checkpoint' };
      if (cwd !== undefined && this.#checkpoints !== undefined) {
        try {
          files = await (kind === 'undo' ? this.#checkpoints.undo : this.#checkpoints.redo).call(
            this.#checkpoints,
            runtime.id,
            cwd,
            targetId,
          );
        } catch (error) {
          throw refuse(`could not ${kind} the files of the turn: ${errorText(error)}`);
        }
      }
      const event = this.#events.append(runtime.id, {
        type: kind === 'undo' ? 'turn.undone' : 'turn.redone',
        source: 'host',
        payload: { turnId: targetId, files },
      });
      const note = undoRedoNote(kind, this.#turnPrompt(runtime.id, targetId), files);
      this.#adapter.injectNote(runtime.engineSessionId, note).catch((error) =>
        this.#onWarning('撤销或重做的说明没能补进引擎的上下文', {
          sessionId: runtime.id,
          error: errorText(error),
        }),
      );
      return { seq: event.seq, turnId: targetId, files };
    });
  }

  /** 一个回合的用户消息文字（前 `UNDO_NOTE_PROMPT_MAX_LENGTH` 字，折叠空白）；命令或目标回合没有，是 `undefined`。 */
  #turnPrompt(sessionId: SessionId, turnId: TurnId): string | undefined {
    for (const event of this.#events.readTypes(sessionId, ['user.message'], { turnId })) {
      if (event.type !== 'user.message' || event.payload.turnId !== turnId) continue;
      const text = event.payload.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text === '') return undefined;
      return text.length > UNDO_NOTE_PROMPT_MAX_LENGTH
        ? `${text.slice(0, UNDO_NOTE_PROMPT_MAX_LENGTH)}…`
        : text;
    }
    return undefined;
  }

  #nativeSuffix(
    runtime: SessionRuntime,
    target: FinishedSessionTurn,
    following: readonly FinishedSessionTurn[],
  ) {
    const boundCounts = new Map<TurnId, number>();
    let firstEngineTurnId: string | undefined;
    for (const [nativeId, turnId] of this.#boundTurns.get(runtime.engineSessionId) ?? []) {
      boundCounts.set(turnId, (boundCounts.get(turnId) ?? 0) + 1);
      if (turnId === target.turnId) firstEngineTurnId ??= nativeId;
    }
    const countOf = (turn: FinishedSessionTurn) => {
      const bound = boundCounts.get(turn.turnId);
      // Host 可能已记下中断、引擎却没接收回合。把它计入数量会选错原生历史。
      if (bound === undefined && turn.outcome === 'interrupted') {
        throw new HostError(
          'INVALID_STATE',
          'the engine did not confirm the history of an interrupted turn',
          {
            state: this.#snapshot(runtime).session.state,
          },
        );
      }
      return bound ?? 1;
    };
    const afterCount = following.reduce((sum, turn) => sum + countOf(turn), 0);
    return { afterCount, count: countOf(target) + afterCount, firstEngineTurnId };
  }

  /**
   * Host 已结束、没被撤回的回合，按先后。中断的回合可能没被引擎接收。`handoffSeq` 是最近一次接力
   * （`session.handoff`）的 `seq`，没有时 0。
   *
   * 撤销（0.51.0，§3.22）不改引擎的历史，只让回合在消息记录里隐藏：`hidden` 是现在被撤销的回合，`redo` 是还能重做的（撤销的先后，
   * 最后一个先重做；会话一开始新回合，栈就清空，那些回合从此只是隐藏）。看得见的回合是 `turns` 去掉 `hidden`。
   */
  #finishedTurns(sessionId: SessionId): {
    turns: FinishedSessionTurn[];
    handoffSeq: number;
    hidden: Set<TurnId>;
    redo: TurnId[];
  } {
    const turns: FinishedSessionTurn[] = [];
    const hidden = new Set<TurnId>();
    let redo: TurnId[] = [];
    let handoffSeq = 0;
    for (const event of this.#events.readTypes(sessionId, [
      'turn.finished',
      'turn.rewound',
      'turn.undone',
      'turn.redone',
      'turn.started',
      'session.handoff',
    ])) {
      if (event.type === 'turn.finished')
        turns.push({
          turnId: event.payload.turnId,
          seq: event.seq,
          outcome: event.payload.outcome,
          ...(event.payload.engineRef !== undefined && { engineRef: event.payload.engineRef }),
        });
      else if (event.type === 'turn.rewound') {
        const index = turns.findIndex((turn) => turn.turnId === event.payload.turnId);
        if (index >= 0) turns.splice(index, 1);
        hidden.delete(event.payload.turnId);
        redo = redo.filter((turnId) => turnId !== event.payload.turnId);
      } else if (event.type === 'turn.undone') {
        hidden.add(event.payload.turnId);
        redo.push(event.payload.turnId);
      } else if (event.type === 'turn.redone') {
        hidden.delete(event.payload.turnId);
        redo = redo.filter((turnId) => turnId !== event.payload.turnId);
      } else if (event.type === 'turn.started') redo = [];
      else if (event.type === 'session.handoff') handoffSeq = event.seq;
    }
    return { turns, handoffSeq, hidden, redo };
  }

  /**
   * 分支要抄的消息记录（0.38.0，domain-model §3.18）：被分会话 `seq` 不超过 `untilSeq` 的事件里属于消息记录的那些。会话自己的事实
   * （`session.*`）、审批与提问（结算过的，属于原会话）、待发消息、原始帧与界面请求不抄。
   */
  #branchHistory(sessionId: SessionId, untilSeq: number): WevirEvent[] {
    return this.#events
      .readSince(sessionId, 0, untilSeq)
      .filter((event) => event.seq <= untilSeq && BRANCH_HISTORY_EVENTS.has(event.type));
  }

  async authorizeDenied(
    sessionId: SessionId,
    reviewId: string,
    sentBy: ClientIdentity,
  ): Promise<void> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    this.#assertNotChild(runtime);
    await this.#serial(runtime, async () => {
      const record = this.#events
        .readTypes(sessionId, ['engine.notice'])
        .findLast(
          (event) =>
            event.type === 'engine.notice' &&
            event.payload.detail.kind === 'approval_review' &&
            event.payload.detail.reviewId === reviewId,
        );
      if (record?.type !== 'engine.notice' || record.payload.detail.kind !== 'approval_review') {
        throw invalidContent(['reviewId'], 'unknown review');
      }
      const { detail, turnId } = record.payload;
      if (detail.status === 'userApproved') return;
      const { session } = this.#snapshot(runtime);
      const { turns, hidden, handoffSeq } = this.#finishedTurns(sessionId);
      if (
        detail.status !== 'denied' ||
        !turnId ||
        record.seq < handoffSeq ||
        hidden.has(turnId) ||
        (runtime.turn?.turnId !== turnId && !turns.some((turn) => turn.turnId === turnId)) ||
        session.readOnly ||
        session.side ||
        session.permissionMode !== 'auto_review' ||
        !['idle', 'running', 'awaiting_approval'].includes(session.state) ||
        !runtime.attachment ||
        !this.#adapter.authorizeDenied
      ) {
        throw new HostError('INVALID_STATE', 'the original review session is unavailable', {
          state: session.state,
        });
      }
      let action: string;
      try {
        action = await this.#adapter.authorizeDenied(runtime.engineSessionId, reviewId);
      } catch (error) {
        const info = engineErrorInfo(error);
        throw new HostError('ENGINE_ERROR', info.message, info);
      }
      const authorization: AppendInput = {
        type: 'engine.notice',
        source: 'host',
        payload: {
          turnId,
          detail: { ...detail, status: 'userApproved', action },
          decidedBy: sentBy,
        },
      };
      if (this.#snapshot(runtime).session.state !== 'idle') {
        this.#write(runtime, [authorization]);
        return;
      }
      const text = `Retry only the action authorized for this review, once, through the normal approval process. If already retried, report its outcome.
${JSON.stringify({ reviewId, action })}`;
      const original = this.#events.readTypes(sessionId, ['user.message'], { turnId })[0];
      await this.#startTurn(runtime, {
        content: [{ type: 'text', text }],
        sentBy,
        authorization,
        ...(original?.type === 'user.message' &&
          original.payload.collaborationMode === 'plan' && { collaborationMode: 'plan' }),
      });
    });
  }

  /**
   * `approval.respond`，按会话串行，首个决定生效（domain-model §5）。提交到引擎期间暂扣该会话的引擎
   * 事件，引擎确认后先写 `approval.resolved`（带 `decidedBy`）、必要时 awaiting_approval→running，
   * 再处理暂扣的事件。审批已结算时返回 `ALREADY_DECIDED` 与既有决定；`optionId` 不在选项里返回
   * `INVALID_PARAMS`，审批不变。引擎回复失败当作引擎异常（#10），审批随之结为 `cancelled`，本次
   * 同样返回 `ALREADY_DECIDED`。
   */
  async respondToApproval(
    params: MethodParams<'approval.respond'>,
    decidedBy: ClientIdentity,
  ): Promise<MethodResult<'approval.respond'>> {
    this.#assertOpen();
    const { approvalId, optionId, remember, message } = params;
    const found = this.#storage.approvals.get(approvalId);
    if (!found) throw new HostError('APPROVAL_NOT_FOUND', `approval ${approvalId} not found`);
    const runtime = this.#runtime(found.sessionId as SessionId, 'APPROVAL_NOT_FOUND');
    const settled = await this.#decide(
      runtime,
      approvalId,
      optionId,
      { reason: 'user', optionId, decidedBy },
      { remember, message },
    );
    if (settled.relay !== undefined) {
      await this.#relayDeclineMessage(runtime, [{ type: 'text', text: settled.relay }], decidedBy);
    }
    return settled.result;
  }

  /**
   * 结算一个未决审批（`approval.respond` 与按规则自动允许共用）：按会话串行，回复引擎成功后写 `approval.resolved`。`remember`
   * （0.80.0）在回复成功后按审批提议的前缀加规则，规则 ID 记进结果。`message`（0.144.0）是拒绝附言：所选选项引擎收得下时随回复交给
   * 引擎、记进结果的 `resolution.message`，收不下时原样放在返回的 `relay` 里，由调用方拒绝后另发。`receipt` 是审批改道的发送回执，与
   * `approval.resolved` 写在同一事务里。
   */
  #decide(
    runtime: SessionRuntime,
    approvalId: ApprovalId,
    optionId: string,
    base: ApprovalResolution,
    extra: {
      remember?: ApprovalRuleScope | undefined;
      message?: string | undefined;
      receipt?: { clientMessageId: string; fingerprint: string } | undefined;
    } = {},
  ): Promise<DecideOutcome> {
    const { remember, message, receipt } = extra;
    return this.#serial(runtime, async () => {
      // 过了 `expiresAt`、计时器还没轮到：先按过期结掉（0.105.0），用户的回复不再生效。
      if (base.reason === 'user' && this.#expired(approvalId))
        await this.#expireNow(runtime, approvalId);
      const approval = this.#approvalRecord(approvalId);
      if (approval.status !== 'pending') throw settled(approval);
      const option = (approval.options as ApprovalOption[]).find((o) => o.optionId === optionId);
      if (!option) throw invalidOption(approvalId, optionId);
      const requestId = runtime.requestIds.get(approvalId);
      if (requestId === undefined) throw new Error(`审批 ${approvalId} 没有对应的引擎请求`);
      const proposed = runtime.proposedRules.get(approvalId);
      if (
        remember !== undefined &&
        (this.#approvalRules === undefined || proposed === undefined || option.category !== 'allow')
      ) {
        const message = `approval ${approvalId} has no rule to remember`;
        throw new HostError('INVALID_PARAMS', message, {
          issues: [{ path: ['remember'], message }],
        });
      }

      if (message !== undefined && option.category !== 'reject') {
        const text = `option ${optionId} of approval ${approvalId} is not a reject option`;
        throw new HostError('INVALID_PARAMS', text, {
          issues: [{ path: ['message'], message: text }],
        });
      }
      // 拒绝附言（0.144.0）：引擎在这个选项上收得下才交给它；Host 补问的插件写工具审批没有引擎。
      const delivered =
        message !== undefined &&
        !this.#appApprovals.has(requestId) &&
        runtime.messageOptions.get(approvalId)?.has(optionId) === true;

      const status: ResolvedApprovalStatus = option.category === 'allow' ? 'approved' : 'denied';
      let resolution: ApprovalResolution = delivered ? { ...base, message } : base;
      let failure: { error: unknown } | undefined;
      let seq = 0;
      runtime.holds += 1;
      try {
        try {
          if (!this.#appApprovals.has(requestId))
            await this.#adapter.respondToApproval(
              runtime.engineSessionId,
              requestId,
              delivered ? { optionId, message } : { optionId },
            );
        } catch (error) {
          failure = { error };
        }
        if (!failure) {
          if (
            remember !== undefined &&
            proposed !== undefined &&
            this.#approvalRules !== undefined
          ) {
            try {
              const ruleIds = this.#approvalRules.remember(
                proposed,
                remember,
                this.workspaceOf(runtime.id),
                {
                  sessionId: runtime.id,
                  approvalId,
                },
              );
              resolution = { ...resolution, ruleIds };
            } catch (error) {
              // 引擎已经按允许执行了：规则没加上只告警，审批照常结算。
              this.#onWarning('审批规则没有加上', { approvalId, error: String(error) });
            }
          }
          const snapshot = this.#snapshot(runtime);
          const inputs: AppendInput[] = [resolved(approvalId, status, resolution)];
          if (
            snapshot.session.state === 'awaiting_approval' &&
            snapshot.pendingApprovals.every((pending) => pending.id === approvalId)
          ) {
            inputs.push(stateChanged('awaiting_approval', 'running', 'approvals_settled'));
          }
          const [written] = this.#write(runtime, inputs, {
            inTransaction: (events) => {
              const event = events[0];
              if (receipt === undefined || !event) return;
              // 审批改道的回执（0.144.0）：`turnId` 列放审批 ID，重发时 `#replay` 认得出。
              this.#storage.sendReceipts.insert({
                sessionId: this.#topLevel(runtime).id,
                clientMessageId: receipt.clientMessageId,
                fingerprint: receipt.fingerprint,
                status: 'confirmed',
                turnId: approvalId,
                seq: event.seq,
                createdAt: event.ts,
                updatedAt: event.ts,
              });
            },
          });
          seq = written?.seq ?? 0;
        } else if (
          // approval_not_found：引擎侧已经结束了这个审批，它的 approval.cancelled 在暂扣的事件里。
          !isAdapterError(failure.error, 'invalid_option') &&
          !isAdapterError(failure.error, 'approval_not_found')
        ) {
          this.#engineFailed(runtime, engineErrorInfo(failure.error));
        }
      } finally {
        this.#release(runtime);
      }

      if (!failure) {
        return {
          result: { approvalId, status, resolution },
          seq,
          ...(message !== undefined && !delivered && { relay: message }),
        };
      }
      if (isAdapterError(failure.error, 'invalid_option'))
        throw invalidOption(approvalId, optionId);
      const after = this.#approvalRecord(approvalId);
      if (after.status !== 'pending') throw settled(after);
      throw new Error(`引擎报告审批 ${approvalId} 已不在未决状态，但没有上报结束事件`);
    });
  }

  /** 审批过了 `expiresAt` 没有（0.105.0）。 */
  #expired(approvalId: ApprovalId): boolean {
    const deadline = this.#approvalDeadlines.get(approvalId);
    return deadline !== undefined && Date.now() >= deadline;
  }

  /** 到了 `expiresAt`（0.105.0）：排在会话的命令队列里结掉；在这之前已经结算了就什么都不做。 */
  async #expireApproval(runtime: SessionRuntime, approvalId: ApprovalId): Promise<void> {
    if (this.#shuttingDown || this.#disposed) return;
    await this.#serial(runtime, () => this.#expireNow(runtime, approvalId));
  }

  /**
   * 按过期结掉一个未决审批（domain-model §5 第 10 条），要在会话的命令队列里调用：替用户选拒绝类选项（先 `reject_once`，再任意
   * `reject` 类）回复引擎，成功后写 `approval.resolved`（`expired`，`timeout`）。没有拒绝类选项时只写过期，再取消回合。引擎回复失败
   * 同 `#decide`：引擎侧已经结束的不算错，别的当作引擎异常。
   */
  async #expireNow(runtime: SessionRuntime, approvalId: ApprovalId): Promise<void> {
    this.#clearApprovalTimer(approvalId);
    const approval = this.#approvalRecord(approvalId);
    const requestId = runtime.requestIds.get(approvalId);
    if (approval.status !== 'pending' || requestId === undefined) return;
    const options = approval.options as ApprovalOption[];
    const option =
      options.find((candidate) => candidate.kind === 'reject_once') ??
      options.find(
        (candidate) => candidate.category === 'reject' && candidate.policyTarget === undefined,
      );
    const settle = (resolution: ApprovalResolution, release: boolean): void => {
      const snapshot = this.#snapshot(runtime);
      const inputs: AppendInput[] = [resolved(approvalId, 'expired', resolution)];
      if (
        release &&
        snapshot.session.state === 'awaiting_approval' &&
        snapshot.pendingApprovals.every((pending) => pending.id === approvalId)
      ) {
        inputs.push(stateChanged('awaiting_approval', 'running', 'approvals_settled'));
      }
      this.#write(runtime, inputs);
    };
    if (option === undefined) {
      settle({ reason: 'timeout' }, false);
      // 排在这个命令之后：回合在 awaiting_approval 里取消，引擎侧由适配器的取消一并回复。
      this.cancel(runtime.id).catch(this.#onError);
      return;
    }
    let failure: { error: unknown } | undefined;
    runtime.holds += 1;
    try {
      try {
        if (!this.#appApprovals.has(requestId))
          await this.#adapter.respondToApproval(runtime.engineSessionId, requestId, {
            optionId: option.optionId,
          });
      } catch (error) {
        failure = { error };
      }
      if (!failure) {
        settle({ reason: 'timeout', optionId: option.optionId }, true);
      } else if (
        !isAdapterError(failure.error, 'invalid_option') &&
        !isAdapterError(failure.error, 'approval_not_found')
      ) {
        this.#engineFailed(runtime, engineErrorInfo(failure.error));
      }
    } finally {
      this.#release(runtime);
    }
  }

  #clearApprovalTimer(approvalId: ApprovalId): void {
    clearTimeout(this.#approvalTimers.get(approvalId));
    this.#approvalTimers.delete(approvalId);
    this.#approvalDeadlines.delete(approvalId);
  }

  /** 插件写工具必须由用户批准；引擎没问时补问，不让 full_access / 自动审查绕过全局配置确认。 */
  requestAppToolApproval(
    sessionId: SessionId,
    toolCallId: string,
    detail: ApprovalDetail,
    signal: AbortSignal,
  ): Promise<boolean> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const turn = runtime.turn;
    const state = this.#snapshot(runtime).session.state;
    if (!turn || !['running', 'awaiting_approval'].includes(state) || signal.aborted)
      return Promise.resolve(false);
    const requestId = `app-${newId('apr')}`;
    turn.tools.set(toolCallId, {
      toolName: detail.toolName,
      display: detail.display,
      input: detail.input,
    });
    return new Promise<boolean>((resolve) => {
      const abort = () =>
        this.#dispatch(runtime, () =>
          this.#approvalCancelled(runtime, {
            type: 'approval.cancelled',
            engineSessionId: runtime.engineSessionId,
            requestId,
            reason: 'turn_cancelled',
          }),
        );
      this.#appApprovals.set(requestId, (approved) => {
        signal.removeEventListener('abort', abort);
        resolve(approved);
      });
      this.#approvalRequested(
        runtime,
        turn,
        {
          type: 'approval.requested',
          engineSessionId: runtime.engineSessionId,
          requestId,
          toolCallId,
          options: [
            { optionId: 'allow', label: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', label: 'Deny', kind: 'reject_once' },
          ],
        },
        'host',
      );
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }

  /**
   * Host 优雅退出的“取消运行中的回合”一步（ADR-0002 §6）：之后到达的命令返回
   * `HOST_SHUTTING_DOWN`；每个会话排在已有命令之后，活动中的按 #5 取消，未决审批结为 `cancelled`
   * （`host_shutdown`，domain-model §5 第 5 条），等结算（#8）或判定无法确认（#9）；最后 `dispose()`。
   * 各会话并行，单个会话最多等 `cancelTimeoutMs`。不 `dispose` 适配器。可重复调用，返回同一个
   * Promise。
   */
  shutdown(resumeActiveTurns = false): Promise<void> {
    this.#shutdown ??= this.#runShutdown(resumeActiveTurns);
    return this.#shutdown;
  }

  quitActivity(): MethodResult<'host.activity'> {
    let activeTurns = 0;
    let resumableTurns = 0;
    for (const runtime of this.#runtimes.values()) {
      if (!runtime.turn) continue;
      activeTurns++;
      if (canAutoContinueInterrupted(this.#snapshot(runtime), runtime.turn)) resumableTurns++;
    }
    return { activeTurns, resumableTurns };
  }

  async #runShutdown(resumeActiveTurns: boolean): Promise<void> {
    this.#shuttingDown = true;
    await Promise.all(
      [...this.#runtimes.values()].map((runtime) =>
        this.#serial(runtime, async () => {
          const snapshot = this.#snapshot(runtime);
          const turn = runtime.turn;
          if (
            turn &&
            !turn.command &&
            snapshot.session.state !== 'cancelling' &&
            canContinueInterrupted(snapshot.session)
          ) {
            turn.continuation =
              resumeActiveTurns && canAutoContinueInterrupted(snapshot, turn)
                ? 'on_restart'
                : 'manual';
          }
          await this.#cancelTurn(runtime, 'host_shutdown');
        }).catch(this.#onError),
      ),
    );
    await this.dispose();
  }

  /**
   * 停止消费引擎事件，之后不再写任何事件（不 `dispose` 适配器），等进行中的命令结束：还在等引擎的
   * 命令照常等适配器返回，然后以 `HOST_SHUTTING_DOWN` 失败。之后的调用同样返回
   * `HOST_SHUTTING_DOWN`。Host 优雅退出时用 `shutdown()`，它先取消回合再调用这里。
   */
  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#whenDisposed.resolve();
    clearInterval(this.#idleReleaseTimer);
    for (const settle of this.#appApprovals.values()) settle(false);
    this.#appApprovals.clear();
    for (const timer of this.#questionTimers.values()) clearTimeout(timer);
    this.#questionTimers.clear();
    for (const timer of this.#approvalTimers.values()) clearTimeout(timer);
    this.#approvalTimers.clear();
    this.#approvalDeadlines.clear();
    this.#autoContinueTimers.dispose();
    this.#idleCompactionTimers.dispose();
    this.#appTools?.dispose?.();
    this.#recaps.clear();
    this.workGroupSummaries.close();
    for (const abort of this.#insightRuns.values()) abort.abort();
    this.#insightRuns.clear();
    for (const runtime of this.#runtimes.values()) this.#detach(runtime);
    await Promise.all([...this.#runtimes.values()].map((runtime) => runtime.tail));
    this.#runtimes.clear();
  }

  /**
   * 单次生成（标题、输入建议、离开后摘要、你应该知道、回顾摘要）每个模型请求的用量：同会话里的请求一样记进用量统计，它们也按
   * 会话的模型计费。`also` 是调用方自己要的那份（回顾摘要显示消耗）。
   */
  #sideUsage(
    runtime: SessionRuntime,
    also?: TitleRequest['onUsage'],
  ): NonNullable<TitleRequest['onUsage']> {
    return (usage) => {
      also?.(usage);
      if (this.#onUsage === undefined || usage.recorded) return;
      const cacheRead = Math.min(usage.cacheReadTokens ?? 0, usage.inputTokens);
      const cacheWrite = Math.min(usage.cacheWriteTokens ?? 0, usage.inputTokens - cacheRead);
      const { providerId, modelId } = this.#snapshot(runtime).session;
      this.#onUsage(
        { sessionId: runtime.id, providerId, modelId },
        {
          type: 'usage.recorded',
          engineSessionId: runtime.engineSessionId,
          requestId: newId('req'),
          kind: 'auxiliary',
          origin: 'engine',
          granularity: 'request',
          ...(usage.model !== undefined && { model: usage.model }),
          ...(usage.upstream !== undefined && { upstream: usage.upstream }),
          inputTokens: usage.inputTokens - cacheRead - cacheWrite,
          outputTokens: usage.outputTokens,
          ...(cacheRead > 0 && { cacheReadTokens: cacheRead }),
          ...(cacheWrite > 0 && { cacheWriteTokens: cacheWrite }),
          ...(usage.cacheWrite1hTokens !== undefined && {
            cacheWrite1hTokens: usage.cacheWrite1hTokens,
          }),
          ...(usage.reasoningTokens !== undefined && { reasoningTokens: usage.reasoningTokens }),
        },
      );
    };
  }

  /**
   * 用会话的模型生成标题（prompts/README.md「会话标题」）：适配器发一次不带工具的请求，Host 解析并整理输出。成功、
   * 且这时标题仍是首条消息截断的那个（用户没有改过名）才写 `session.title_changed`（`generated`，带检索摘要）；
   * 失败或超时记告警、保留截断的标题，下一个回合正常结束后再试一次（`retry` 为真时不再试）。不排进会话的命令队列，也不影响状态机。
   */
  #generateTitle(
    runtime: SessionRuntime,
    content: readonly UserContentPart[],
    retry = false,
  ): void {
    const instructions = this.#titleInstructions;
    const generate = this.#adapter.generateTitle?.bind(this.#adapter);
    if (instructions === undefined || generate === undefined) return;
    const prompt = content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
    if (prompt.trim() === '') return;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TITLE_TIMEOUT_MS);
    const stop = () => abort.abort();
    void this.#whenDisposed.promise.then(stop);
    this.#titleLinks(prompt, abort.signal)
      .then((links) =>
        generate(runtime.engineSessionId, {
          instructions,
          input: titleInput(prompt, links),
          outputSchema: { ...TITLE_OUTPUT_SCHEMA },
          signal: abort.signal,
          onUsage: this.#sideUsage(runtime),
        }),
      )
      .then((output) => {
        if (this.#disposed || abort.signal.aborted) return;
        const generated = parseGeneratedTitle(output);
        if (generated === undefined) {
          if (!retry) runtime.titleRetry = content;
          this.#onWarning('生成的会话标题无法解析，保留截断的标题', {
            sessionId: runtime.id,
            output: output.slice(0, 500),
          });
          return;
        }
        // 等待期间用户可能改了名，或者标题已经不是这次截断的那个。
        const { session } = this.#snapshot(runtime);
        if (session.titleSource !== 'first_prompt') return;
        this.#write(runtime, [
          {
            type: 'session.title_changed',
            source: 'host',
            payload: {
              title: generated.title,
              source: 'generated',
              ...(generated.description !== undefined && { description: generated.description }),
            },
          },
        ]);
      })
      .catch((error: unknown) => {
        if (this.#disposed) return;
        // 模型一时慢或满载（超时、回合失败）时等回合结束再试一次；引擎不支持的不再试。
        if (!retry && !isAdapterError(error, 'invalid_input')) runtime.titleRetry = content;
        this.#onWarning('生成会话标题失败，保留截断的标题', {
          sessionId: runtime.id,
          error: abort.signal.aborted ? `${TITLE_TIMEOUT_MS} ms 内没有结果` : errorText(error),
        });
      })
      .finally(() => clearTimeout(timer));
  }

  /** 起标题前查清的链接：请求几乎只是链接时并行去查，各自失败或超过 `TITLE_LINK_TIMEOUT_MS` 的不带。 */
  async #titleLinks(prompt: string, signal: AbortSignal): Promise<LinkPreview[]> {
    const lookup = this.#lookupLink;
    const urls = lookup === undefined ? [] : opaqueLinks(prompt);
    if (lookup === undefined || urls.length === 0) return [];
    const limit = AbortSignal.any([signal, AbortSignal.timeout(TITLE_LINK_TIMEOUT_MS)]);
    const previews = await Promise.all(
      urls.map((url) => lookup(url, limit).catch(() => undefined)),
    );
    return previews.filter((preview) => preview !== undefined);
  }

  /** 中止还在生成的输入建议（它的结果已经没有用了）。 */
  #voidSuggestion(runtime: SessionRuntime): void {
    runtime.suggestion?.abort.abort();
    runtime.suggestion = undefined;
  }

  /**
   * 输入建议（0.53.0，domain-model §3.23）：回合 `turnId` 正常结束后，用会话的模型发一次不带工具的请求，预测用户接着会发的一句话，
   * 写 `suggestion.updated`。只在值得的时候生成——设置开着，会话是顶层的、不是支线、不是 agent 开的、空闲、不在计划模式、没有
   * 待审批 / 待回答 / 排着的消息，回合是用户的消息开的（不是命令、不是目标续跑）并且有回答——同一个回合只生成一次。等待期间
   * 用户发了消息、开始了新回合或回合被撤回，结果丢弃。失败、超时、解析不出来都只记告警：建议只是锦上添花，不影响会话。
   * 不排进会话的命令队列，也不影响状态机。
   */
  #suggest(runtime: SessionRuntime, turnId: TurnId): void {
    const options = this.#suggestion;
    const generate = this.#adapter.generateTitle?.bind(this.#adapter);
    if (options === undefined || generate === undefined || this.#disposed) return;
    if (runtime.parentId !== undefined || runtime.suggestion !== undefined) return;
    let input: string;
    try {
      if (!options.enabled()) return;
      const record = this.#record(runtime);
      if (
        record.side ||
        record.origin?.kind === 'agent' ||
        record.origin?.kind === 'second_opinion' ||
        record.origin?.kind === 'channel'
      ) {
        return;
      }
      const snapshot = this.#snapshot(runtime);
      const { session } = snapshot;
      if (
        session.state !== 'idle' ||
        session.activeTurn !== undefined ||
        session.readOnly !== undefined ||
        session.archivedAt !== undefined ||
        session.collaborationMode === 'plan' ||
        snapshot.pendingApprovals.length > 0 ||
        (snapshot.pendingQuestions?.length ?? 0) > 0 ||
        (snapshot.pendingMessages ?? []).some((pending) => pending.status === 'waiting')
      ) {
        return;
      }
      const events = this.#events.readSince(
        runtime.id,
        Math.max(0, session.lastSeq - SUGGESTION_EVENT_WINDOW),
      );
      // 命令开的回合（压缩、审查）与目标续跑不是用户在对话。
      const started = events.find(
        (event) => event.type === 'turn.started' && event.payload.turnId === turnId,
      );
      if (
        started?.type === 'turn.started' &&
        (started.payload.command !== undefined || started.payload.trigger === 'goal')
      ) {
        return;
      }
      const items = suggestionItems(events, turnId);
      if (items === undefined) return;
      input = suggestionInput(items);
    } catch (error) {
      // 会话在这期间被删了，等等：没有建议就是了。
      this.#onWarning('准备输入建议失败', { sessionId: runtime.id, error: errorText(error) });
      return;
    }
    const abort = new AbortController();
    const mine = { turnId, abort };
    runtime.suggestion = mine;
    const timer = setTimeout(() => abort.abort(), SUGGESTION_TIMEOUT_MS);
    void this.#whenDisposed.promise.then(() => abort.abort());
    generate(runtime.engineSessionId, {
      instructions: options.instructions,
      input,
      outputSchema: { ...SUGGESTION_OUTPUT_SCHEMA },
      signal: abort.signal,
      onUsage: this.#sideUsage(runtime),
    })
      .then((output) => {
        if (this.#disposed || abort.signal.aborted || runtime.suggestion !== mine) return;
        const text = parseSuggestion(output);
        if (text === undefined) return;
        this.#write(runtime, [
          { type: 'suggestion.updated', source: 'host', payload: { turnId, text } },
        ]);
      })
      .catch((error: unknown) => {
        if (this.#disposed || abort.signal.aborted) return;
        this.#onWarning('生成输入建议失败', { sessionId: runtime.id, error: errorText(error) });
      })
      .finally(() => {
        clearTimeout(timer);
        if (runtime.suggestion === mine) runtime.suggestion = undefined;
      });
  }

  /**
   * 你应该知道（0.79.0，domain-model §3.33）：回合 `turnId` 结束（正常或出错）后，用会话的模型发一次不带工具的请求，让它旁观会话，
   * 有值得说的事就写 `insight.updated`（`open`）。只在值得的时候检查——设置开着；会话是顶层的、不是支线、不是 agent 开的、不是只读或
   * 归档的；空闲，没有待审批 / 待回答 / 排着的消息；没有还没处理的一条；距上次检查过了 `INSIGHT_MIN_INTERVAL_MS`，之后 agent 又做了
   * `INSIGHT_MIN_NEW_ACTIONS` 件事——同一个会话同时只检查一次。失败、超时、解析不出来、模型说没有，都只是没有提示：它是锦上添花，
   * 不影响会话；失败只记告警。不排进会话的命令队列，也不影响状态机。
   */
  #checkInsight(runtime: SessionRuntime, turnId: TurnId): void {
    const options = this.#insight;
    const generate = this.#adapter.generateTitle?.bind(this.#adapter);
    if (options === undefined || generate === undefined || this.#disposed) return;
    if (runtime.parentId !== undefined || this.#insightRuns.has(runtime.id)) return;
    const now = options.now?.() ?? Date.now();
    let input: string;
    let throughSeq: number;
    try {
      if (!options.enabled()) return;
      const record = this.#record(runtime);
      if (
        record.side ||
        record.origin?.kind === 'agent' ||
        record.origin?.kind === 'second_opinion' ||
        record.origin?.kind === 'channel'
      ) {
        return;
      }
      const snapshot = this.#snapshot(runtime);
      const { session } = snapshot;
      if (
        session.state !== 'idle' ||
        session.activeTurn !== undefined ||
        session.readOnly !== undefined ||
        session.archivedAt !== undefined ||
        snapshot.pendingApprovals.length > 0 ||
        (snapshot.pendingQuestions?.length ?? 0) > 0 ||
        (snapshot.pendingMessages ?? []).some((pending) => pending.status === 'waiting')
      ) {
        return;
      }
      const events = this.#events.readSince(
        runtime.id,
        Math.max(0, session.lastSeq - INSIGHT_EVENT_WINDOW),
      );
      const items = insightItems(events);
      const insights = snapshot.insights ?? [];
      const last = this.#insightChecks.get(runtime.id);
      if (!shouldCheck({ now, last, items, insights })) return;
      throughSeq = session.lastSeq;
      input = insightInput(items, outcomeOf(events, turnId), insightHistory(insights));
    } catch (error) {
      // 会话在这期间被删了，等等：这次不检查。
      this.#onWarning('准备“你应该知道”的检查失败', {
        sessionId: runtime.id,
        error: errorText(error),
      });
      return;
    }
    this.#insightChecks.set(runtime.id, { at: now, throughSeq });
    const abort = new AbortController();
    this.#insightRuns.set(runtime.id, abort);
    const timer = setTimeout(() => abort.abort(), INSIGHT_TIMEOUT_MS);
    void this.#whenDisposed.promise.then(() => abort.abort());
    generate(runtime.engineSessionId, {
      instructions: options.instructions,
      input,
      outputSchema: { ...INSIGHT_OUTPUT_SCHEMA },
      signal: abort.signal,
      onUsage: this.#sideUsage(runtime),
    })
      .then((output) => {
        if (this.#disposed || abort.signal.aborted) return;
        const parsed = parseInsight(output);
        if (parsed === undefined) return;
        // 等待期间用户可能开了新回合：提示照样有效（说的是已经发生的事），照写。
        if ((this.#snapshot(runtime).insights ?? []).some((item) => item.status === 'open')) return;
        const ts = new Date().toISOString();
        this.#write(runtime, [
          {
            type: 'insight.updated',
            source: 'host',
            payload: {
              insight: {
                id: newId('isg'),
                turnId,
                ...parsed,
                status: 'open',
                throughSeq,
                createdAt: ts,
                updatedAt: ts,
              },
            },
          },
        ]);
      })
      .catch((error: unknown) => {
        if (this.#disposed || abort.signal.aborted) return;
        this.#onWarning('“你应该知道”的检查失败', {
          sessionId: runtime.id,
          error: errorText(error),
        });
      })
      .finally(() => {
        clearTimeout(timer);
        if (this.#insightRuns.get(runtime.id) === abort) this.#insightRuns.delete(runtime.id);
      });
  }

  /**
   * `session.respondInsight`（0.79.0）：用户把一条“你应该知道”标为已知或忽略，写 `insight.updated`。已经处理过的原样返回，不写事件；
   * 没有这一条时 `INVALID_PARAMS`。
   */
  respondInsight(
    params: MethodParams<'session.respondInsight'>,
  ): MethodResult<'session.respondInsight'> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    const insight = (this.#snapshot(runtime).insights ?? []).find(
      (item) => item.id === params.insightId,
    );
    if (insight === undefined) {
      const message = `insight ${params.insightId} not found in session ${params.sessionId}`;
      throw new HostError('INVALID_PARAMS', message, {
        issues: [{ path: ['insightId'], message }],
      });
    }
    if (insight.status !== 'open') return { insight };
    const next = { ...insight, status: params.response, updatedAt: new Date().toISOString() };
    this.#write(runtime, [{ type: 'insight.updated', source: 'host', payload: { insight: next } }]);
    return { insight: next };
  }

  readWorkGroupSummaries(params: MethodParams<'session.workGroupSummaries'>) {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    const generate = this.#adapter.generateTitle?.bind(this.#adapter);
    return this.workGroupSummaries.read(
      params,
      generate && runtime.attachment !== undefined
        ? (request) =>
            generate(runtime.engineSessionId, { ...request, onUsage: this.#sideUsage(runtime) })
        : undefined,
    );
  }

  /**
   * `session.recap`（0.54.0，domain-model §3.24）：用户回到离开过的会话时，客户端报告 `seenSeq`（离开时看到的最后一个事件）与
   * `awayMs`，这里判断要不要生成离开后摘要，要的话用会话的模型发一次不带工具的请求（适配器的 `generateTitle`，同会话标题）。
   * 不排进会话的命令队列、不写事件、不影响状态机；摘要只缓存在内存里，同一个位置（最后一个看得见的回合的结束事件）只生成
   * 一次，并发的请求共用同一次生成。不生成时回 `reason`；生成失败或超时静默，只记告警，回 `failed`。
   */
  async recap(params: MethodParams<'session.recap'>): Promise<MethodResult<'session.recap'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    const skip = (reason: string): MethodResult<'session.recap'> => ({ reason });
    if (this.#recapEnabled?.() === false) return skip('disabled');
    if (params.awayMs < SESSION_RECAP_MIN_AWAY_MS) return skip('too_short');
    if (runtime.parentId !== undefined || this.#record(runtime).side) return skip('sub_session');
    const { session } = this.#snapshot(runtime);
    if (session.state === 'running' || session.state === 'cancelling') return skip('running');
    if (session.state === 'awaiting_approval' || session.awaitingInput === true) {
      return skip('waiting');
    }
    const analysis = analyzeSession(this.#events.readTypes(runtime.id, RECAP_EVENT_TYPES));
    if (analysis.turns < RECAP_MIN_TURNS) return skip('few_turns');
    const marker = analysis.marker;
    if (marker === undefined || marker <= params.seenSeq) return skip('no_activity');
    // 0.128.0：最后一个回合 agent 自己收了尾（`turn.wrap_up`，新回合与用户消息会清掉它），直接用它的回顾，不调模型。
    if (session.wrapUp !== undefined) {
      return {
        recap: {
          text: session.wrapUp.recap,
          generatedAt: new Date().toISOString(),
          throughSeq: marker,
        },
      };
    }
    const generate = this.#adapter.generateTitle?.bind(this.#adapter);
    const instructions = this.#recapInstructions;
    if (generate === undefined || instructions === undefined) return skip('unsupported');
    if (session.state === 'closed') return skip('detached');
    const cached = this.#recaps.get(runtime.id, marker);
    if (cached !== undefined) return { recap: cached };
    if (runtime.attachment === undefined && !(await this.#reattachReleased(runtime))) {
      return skip('detached');
    }
    const pending =
      this.#recaps.pending(runtime.id, marker) ??
      this.#recaps.track(
        runtime.id,
        marker,
        this.#generateRecap(runtime, marker, instructions, recapInput(analysis), generate),
      );
    const recap = await pending;
    return recap === undefined ? skip('failed') : { recap };
  }

  async #generateRecap(
    runtime: SessionRuntime,
    marker: number,
    instructions: string,
    input: string,
    generate: NonNullable<AgentRuntimeAdapter['generateTitle']>,
  ): Promise<SessionRecap | undefined> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), RECAP_TIMEOUT_MS);
    const stop = () => abort.abort();
    void this.#whenDisposed.promise.then(stop);
    try {
      const output = await generate(runtime.engineSessionId, {
        instructions,
        input,
        outputSchema: { ...RECAP_OUTPUT_SCHEMA },
        signal: abort.signal,
        onUsage: this.#sideUsage(runtime),
      });
      if (this.#disposed || abort.signal.aborted) return undefined;
      const text = parseRecap(output);
      if (text === undefined) {
        this.#onWarning('生成的离开后摘要无法解析，不显示', {
          sessionId: runtime.id,
          output: output.slice(0, 500),
        });
        return undefined;
      }
      return { text, generatedAt: new Date().toISOString(), throughSeq: marker };
    } catch (error) {
      if (!this.#disposed) {
        this.#onWarning('生成离开后摘要失败', {
          sessionId: runtime.id,
          error: abort.signal.aborted ? `${RECAP_TIMEOUT_MS} ms 内没有结果` : errorText(error),
        });
      }
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 用会话当前的来源与模型发一次不带工具的请求（0.76.0，任务回顾的模型摘要，ADR-0012 决策 9）：同离开后摘要，经适配器的
   * `generateTitle`。这是用户明确点的，所以引擎会话没挂着、会话空闲时先恢复（同 `session.fork`）。不写事件、不改会话；回合进行中、
   * 有待审批或待回答的提问时不发。失败不抛错，回 `reason`：`unsupported`、`sub_session`、`running`、`unavailable`、`failed`。
   */
  async generateOnce(
    sessionId: SessionId,
    request: {
      instructions: string;
      input: string;
      outputSchema: Record<string, unknown>;
      timeoutMs: number;
      onUsage?: (usage: { inputTokens: number; outputTokens: number }) => void;
    },
  ): Promise<{ text: string; providerId: string; modelId: string } | { reason: string }> {
    this.#assertOpen();
    const runtime = this.#runtime(sessionId);
    const generate = this.#adapter.generateTitle?.bind(this.#adapter);
    if (generate === undefined) return { reason: 'unsupported' };
    if (runtime.parentId !== undefined) return { reason: 'sub_session' };
    const busy = () => {
      const { session } = this.#snapshot(runtime);
      return (
        session.state === 'running' ||
        session.state === 'cancelling' ||
        session.state === 'awaiting_approval' ||
        session.awaitingInput === true
      );
    };
    if (busy()) return { reason: 'running' };
    try {
      await this.#serial(runtime, async () => {
        const { session } = this.#snapshot(runtime);
        if (session.state === 'closed') throw new Error('session closed');
        if (!runtime.attachment) await this.#autoResume(runtime);
      });
    } catch (error) {
      this.#onWarning('生成回顾摘要前恢复引擎会话失败', {
        sessionId: runtime.id,
        error: errorText(error),
      });
      return { reason: 'unavailable' };
    }
    if (busy()) return { reason: 'running' };
    const record = this.#record(runtime);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), request.timeoutMs);
    const stop = () => abort.abort();
    void this.#whenDisposed.promise.then(stop);
    try {
      const text = await generate(runtime.engineSessionId, {
        instructions: request.instructions,
        input: request.input,
        outputSchema: { ...request.outputSchema },
        signal: abort.signal,
        onUsage: this.#sideUsage(runtime, request.onUsage),
      });
      if (this.#disposed || abort.signal.aborted) return { reason: 'failed' };
      return { text, providerId: record.providerId, modelId: record.modelId };
    } catch (error) {
      if (!this.#disposed) {
        this.#onWarning('生成回顾摘要失败', {
          sessionId: runtime.id,
          error: abort.signal.aborted ? `${request.timeoutMs} ms 内没有结果` : errorText(error),
        });
      }
      return { reason: 'failed' };
    } finally {
      clearTimeout(timer);
    }
  }

  // ── 命令的组成部分 ──────────────────────────────────────────────────

  /** `clientMessageId` 已有回执时：内容相同返回原结果，不同抛 `CLIENT_MESSAGE_CONFLICT`。 */
  #replay(
    runtime: SessionRuntime,
    clientMessageId: string | undefined,
    fingerprint: string,
  ): MethodResult<'session.send'> | undefined {
    if (clientMessageId === undefined) return undefined;
    const receipt = this.#storage.sendReceipts.get(runtime.id, clientMessageId);
    if (!receipt) return undefined;
    if (receipt.fingerprint !== fingerprint) {
      throw new HostError(
        'CLIENT_MESSAGE_CONFLICT',
        `clientMessageId ${clientMessageId} was used with a different request`,
        { clientMessageId },
      );
    }
    // 成为待发消息的发送（R11）：回执的 turnId 列放的是待发消息 ID。
    if (receipt.turnId.startsWith('pnd_')) {
      return { pendingId: receipt.turnId as PendingMessageId, seq: receipt.seq };
    }
    // 审批改道、附言交给了引擎的发送（0.144.0）：放的是审批 ID。
    if (receipt.turnId.startsWith('apr_')) {
      return { approvalId: receipt.turnId as ApprovalId, seq: receipt.seq };
    }
    return { turnId: receipt.turnId as TurnId, seq: receipt.seq };
  }

  /**
   * send 前把尚未挂上的引擎会话挂上，成功写 `session.resumed`（状态仍是 idle）。工作区目录不在了返回
   * `WORKSPACE_PATH_INVALID`，状态不变；引擎失败时 idle→error（#11），返回 `ENGINE_ERROR`，引擎会话恢复不了时
   * 另写 `session.read_only`。
   */
  async #autoResume(runtime: SessionRuntime, options: { quiet?: boolean } = {}): Promise<void> {
    const record = this.#record(runtime);
    await this.#readyDirectory(record);
    let engine: EngineSession;
    const rules = await this.#rulePlan(record.cwd, record.providerId, customTarget(record), () =>
      this.#profileVersion(record.workspaceId),
    );
    try {
      engine = await this.#adapter.resumeSession(
        runtime.engineSessionId,
        await this.#engineConfig(runtime.id, sessionConfig(record), rules, runtime.engineSessionId),
      );
      this.#attach(runtime);
    } catch (error) {
      const info = engineErrorInfo(error, 'session_unavailable');
      const snapshot = this.#snapshot(runtime);
      if (snapshot.session.state === 'idle') {
        this.#write(runtime, [
          engineError(info, true),
          stateChanged('idle', 'error', 'resume_failed'),
          ...readOnlyInputs(snapshot, error),
          ...settlePendings(snapshot, () => 'held'),
        ]);
      }
      throw new HostError('ENGINE_ERROR', info.message, info);
    }
    // 等待期间引擎可能已经报了退出（会话转 error），那时不再记恢复。
    if (this.#snapshot(runtime).session.state === 'idle') {
      const rulesInput = this.#rulesInput(runtime.id, rules, runtime.engineSessionId, {
        fresh: false,
      });
      const inputs = [
        ...(options.quiet === true ? [] : [resumedEvent(engine)]),
        ...(rulesInput === undefined ? [] : [rulesInput]),
      ];
      if (inputs.length > 0) this.#write(runtime, inputs);
    }
  }

  /**
   * 离开后摘要要用引擎会话：空闲释放放下的会话排进命令队列重新挂上，不写 `session.resumed`（释放时也没写事件，免得只是看一眼就
   * 改了会话的更新时间）。Host 重启后还没挂上的不挂（同以前）。挂上了返回 true。
   */
  async #reattachReleased(runtime: SessionRuntime): Promise<boolean> {
    if (runtime.released !== true) return false;
    try {
      await this.#serial(runtime, async () => {
        if (runtime.attachment !== undefined || runtime.released !== true) return;
        if (this.#snapshot(runtime).session.state !== 'idle') return;
        await this.#autoResume(runtime, { quiet: true });
      });
    } catch (error) {
      this.#onWarning('离开后摘要：重新挂上空闲释放的会话失败', {
        sessionId: runtime.id,
        error: errorText(error),
      });
      return false;
    }
    return runtime.attachment !== undefined;
  }

  /** #5，然后等结算（#8）或判定无法确认（#9）。不在活动状态时什么都不做。 */
  async #cancelTurn(
    runtime: SessionRuntime,
    reason: 'turn_cancelled' | 'session_closed' | 'host_shutdown',
    /** 用户单独停掉的子会话（0.14.0）：交给适配器，让它告诉父 agent。 */
    notifyParent = false,
  ): Promise<void> {
    const snapshot = this.#snapshot(runtime);
    const { state } = snapshot.session;
    if (state === 'running' || state === 'awaiting_approval') {
      this.#write(runtime, [
        ...resolveAll(snapshot.pendingApprovals, 'cancelled', { reason }),
        ...cancelQuestions(snapshot, reason),
        stateChanged(state, 'cancelling', 'cancel_requested', runtime.turn?.continuation),
      ]);
    } else if (state !== 'cancelling') {
      return;
    }
    // 等到回合结算（turn.finished 写入，可能经由引擎退出等别的路径）为止。引擎报取消失败、超时，
    // 或者没有内存里的回合可等，都按无法确认处理。
    const turn = runtime.turn;
    const deadline = Date.now() + this.#cancelTimeoutMs;
    const finished = turn ? turn.finished.promise.then(() => 'finished' as const) : never();
    const disposed = this.#whenDisposed.promise.then(() => 'disposed' as const);
    const engine = this.#adapter
      .cancel(runtime.engineSessionId, notifyParent ? { notifyParent } : undefined)
      .then(
        () => (turn ? ('confirmed' as const) : ('failed' as const)),
        () => 'failed' as const,
      );
    let outcome = await settleBy(Promise.race([finished, engine, disposed]), deadline);
    // 适配器返回时终结事件已经发出，等 Host 处理完。
    if (outcome === 'confirmed')
      outcome = await settleBy(Promise.race([finished, disposed]), deadline);
    if (outcome === 'finished' || outcome === 'disposed' || runtime.turn !== turn) return;

    // #9
    const { session } = this.#snapshot(runtime);
    if (session.state !== 'cancelling') return;
    const turnId = session.activeTurn?.turnId;
    this.#detach(runtime);
    this.#write(runtime, [
      engineError(
        {
          category: 'cancel_unconfirmed',
          message: `engine did not confirm the cancellation within ${this.#cancelTimeoutMs} ms`,
        },
        true,
        turnId,
      ),
      ...(turnId !== undefined
        ? finishTurn(
            turnId,
            turn?.openTools ?? [],
            'interrupted',
            this.#turnDuration(runtime),
            undefined,
            turn?.continuation && 'manual',
          )
        : []),
      stateChanged('cancelling', 'error', 'cancel_unconfirmed'),
      ...settlePendings(this.#snapshot(runtime), () => 'held'),
    ]);
  }

  // ── 引擎事件 ──────────────────────────────────────────────────────

  /** 订阅引擎会话的事件并开始消费。`subscribe` 同步抛出的错误交给调用方。 */
  #attach(runtime: SessionRuntime): void {
    // 新的引擎会话：下一回合前再跑一次 SessionStart。
    this.#hooks?.restarted(runtime.id);
    const iterator = this.#adapter.subscribe(runtime.engineSessionId)[Symbol.asyncIterator]();
    const attachment: Attachment = {
      iterator,
      detached: false,
      releaseProjection: this.#events.retain(runtime.id),
    };
    runtime.attachment = attachment;
    runtime.released = undefined;
    runtime.lastActiveAt = Date.now();
    void this.#consume(runtime, attachment);
  }

  /** Host 主动断开当前订阅：之后的事件丢弃，流结束不算中断。 */
  #detach(runtime: SessionRuntime): void {
    const attachment = runtime.attachment;
    if (!attachment) return;
    runtime.attachment = undefined;
    attachment.detached = true;
    attachment.releaseProjection();
    attachment.iterator.return?.().catch(this.#onError);
  }

  // ── 空闲释放 ──────────────────────────────────────────────────────

  /** 定时查一遍：空闲够久的挂着的会话排进各自的命令队列释放（`#releaseIdle` 在队列里再查一次）。 */
  #sweepIdle(): void {
    if (this.#shuttingDown || this.#disposed) return;
    const now = Date.now();
    for (const runtime of this.#runtimes.values()) {
      if (!this.#idleReleasable(runtime, now)) continue;
      // 排进队列时刷新的 lastActiveAt：之后有命令或引擎事件就不释放。
      let queuedAt = 0;
      this.#serial(runtime, () => this.#releaseIdle(runtime, queuedAt)).catch(this.#onError);
      queuedAt = runtime.lastActiveAt;
    }
  }

  /**
   * 能不能空闲释放：挂着的顶层会话或支线（子会话的引擎会话跟着父 agent，Host 不关），空闲满 `#idleReleaseMs`，状态 `idle`，没有回合、
   * 排着的命令、暂扣的事件、未决的审批与提问、进行中的目标、正在生成的输入建议、等着的空闲压缩，子会话也都闲着。
   */
  #idleReleasable(runtime: SessionRuntime, now: number, queued = 0): boolean {
    if (
      runtime.parentId !== undefined ||
      runtime.attachment === undefined ||
      runtime.attachment.detached ||
      runtime.turn !== undefined ||
      runtime.commands > queued ||
      runtime.holds > 0 ||
      runtime.held.length > 0 ||
      runtime.approvalIds.size > 0 ||
      runtime.questionIds.size > 0 ||
      runtime.suggestion !== undefined ||
      runtime.idleCompaction !== undefined ||
      now - runtime.lastActiveAt < this.#idleReleaseMs
    )
      return false;
    const snapshot = this.#events.snapshot(runtime.id);
    if (
      snapshot === undefined ||
      snapshot.session.state !== 'idle' ||
      snapshot.session.awaitingInput === true ||
      snapshot.session.goal?.status === 'active' ||
      snapshot.pendingApprovals.length > 0 ||
      (snapshot.pendingQuestions?.length ?? 0) > 0
    )
      return false;
    for (const child of this.#runtimes.values()) {
      if (child.parentId !== runtime.id) continue;
      if (child.turn !== undefined || child.commands > 0) return false;
      if (child.approvalIds.size > 0 || child.questionIds.size > 0) return false;
      const state = this.#events.snapshot(child.id)?.session.state;
      if (state !== undefined && ACTIVE_STATES.includes(state)) return false;
    }
    return true;
  }

  /**
   * 空闲释放（排在会话的命令队列里）：再查一次，问适配器关掉会不会丢掉还在跑的东西（`holdsIdleWork`，有就过一阵再问），然后照
   * `session.close` 关掉引擎会话、断开订阅，但不写事件、不改状态（仍是 `idle`）；下次发消息时自动恢复（`#autoResume`）。
   * 引擎关闭失败只记告警：恢复时引擎会话还挂着也照样能接上。
   */
  async #releaseIdle(runtime: SessionRuntime, queuedAt: number): Promise<void> {
    // 这个命令自己算一个排着的命令；空闲的时长排进来之前已经查过。
    const still = () =>
      !this.#shuttingDown &&
      !this.#disposed &&
      runtime.lastActiveAt === queuedAt &&
      this.#idleReleasable(runtime, Number.POSITIVE_INFINITY, 1);
    if (!still()) return;
    const attachment = runtime.attachment;
    if (attachment === undefined) return;
    let busy = false;
    try {
      busy = (await this.#adapter.holdsIdleWork?.(runtime.engineSessionId)) === true;
    } catch (error) {
      this.#onWarning('空闲释放前查询引擎失败，照常释放', {
        sessionId: runtime.id,
        error: errorText(error),
      });
    }
    if (busy || runtime.attachment !== attachment || !still()) return;
    attachment.detached = true;
    try {
      await this.#adapter.close(runtime.engineSessionId);
    } catch (error) {
      this.#onWarning('空闲释放时关闭引擎会话失败', {
        sessionId: runtime.id,
        error: errorText(error),
      });
    }
    this.#detach(runtime);
    runtime.released = true;
  }

  async #consume(runtime: SessionRuntime, attachment: Attachment): Promise<void> {
    let failure: EngineErrorInfo;
    try {
      for (;;) {
        const result = await attachment.iterator.next();
        if (attachment.detached) return;
        if (result.done) break;
        const event = await (this.#appTools?.prepareEvent?.(runtime.id, result.value) ??
          result.value);
        if (attachment.detached) return;
        if (event.type === 'review.findings') {
          // 存批注要读文件：先存好，再按到达的顺序写事件。
          const turn = runtime.turn;
          const source = turn?.command?.kind === 'review' ? turn.command.target : 'uncommitted';
          const findings = await this.#recordFindings(
            runtime.id,
            event.findings,
            source,
            turn?.turnId,
          );
          if (attachment.detached) return;
          this.#dispatch(runtime, () =>
            this.#writeFindings(runtime, 'review', findings, event.summary),
          );
          continue;
        }
        const images =
          event.type === 'tool.finished' ? await this.#toolImages(runtime, event.images) : [];
        if (attachment.detached) {
          for (const image of images) {
            await this.#images?.remove(image.imageId).catch((error) =>
              this.#onWarning('failed to remove an unreferenced tool image', {
                sessionId: runtime.id,
                error: errorText(error),
              }),
            );
          }
          return;
        }
        this.#dispatch(runtime, () => this.#handle(runtime, event, images));
        // engine.exited 是该会话订阅的最后一个事件。
        if (event.type === 'engine.exited') return;
      }
      failure = { category: 'unknown', message: 'engine event stream ended unexpectedly' };
    } catch (error) {
      if (attachment.detached) return;
      failure = { category: 'unknown', message: `engine event stream failed: ${errorText(error)}` };
    }
    this.#dispatch(runtime, () => {
      if (runtime.attachment === attachment) this.#engineFailed(runtime, failure);
    });
  }

  /** 审批提交期间先缓冲，否则立即处理。处理失败交给 `onError`。 */
  #dispatch(runtime: SessionRuntime, task: () => void): void {
    runtime.lastActiveAt = Date.now();
    if (runtime.holds > 0) {
      runtime.held.push(task);
      return;
    }
    try {
      task();
    } catch (error) {
      this.#onError(error);
    }
  }

  /** 解除一层暂扣；全部解除后按到达顺序处理缓冲的事件。 */
  #release(runtime: SessionRuntime): void {
    runtime.holds -= 1;
    // dispose 之后不再写事件，暂扣的事件随之丢弃。
    if (this.#disposed) runtime.held.length = 0;
    while (runtime.holds === 0 && runtime.held.length > 0) {
      const task = runtime.held.shift() as () => void;
      try {
        task();
      } catch (error) {
        this.#onError(error);
      }
    }
  }

  /**
   * 护栏拦下一步（0.86.0）：写 `guardrail.blocked`、记命中。属于进行中的回合时带 `turnId`；结束前检查在回合收尾时报，Host 可能
   * 已判定回合结束，这时不带。形状不对的（检查程序与 Host 版本不一致）只记告警。
   */
  #guardrailBlocked(runtime: SessionRuntime, event: GuardrailBlockedEvent): void {
    const { type: _type, engineSessionId: _engine, ...fields } = event;
    const clip = (text: string | undefined) =>
      text === undefined ? undefined : [...text].slice(0, GUARDRAIL_EVENT_TEXT_MAX_LENGTH).join('');
    const parsed = GuardrailBlockedSchema.safeParse({
      ...fields,
      ...(runtime.turn !== undefined && { turnId: runtime.turn.turnId }),
      ...(fields.command !== undefined && { command: clip(fields.command) }),
      ...(fields.path !== undefined && { path: clip(fields.path) }),
      reason: clip(fields.reason),
    });
    if (!parsed.success) {
      this.#onWarning('dropped a malformed guardrail event', {
        sessionId: runtime.id,
        guardrailId: fields.guardrailId,
      });
      return;
    }
    this.#write(runtime, [{ type: 'guardrail.blocked', source: 'host', payload: parsed.data }]);
    void this.#guardrails?.recordHit(parsed.data.guardrailId);
  }

  /** 把一个引擎事件写成 WevirEvent（domain-model §6、§9）。 */
  /**
   * 工具产出的图片（0.118.0）存进图片目录，换成引用；没有图片目录、存不下或认不出的跳过（记一条警告），最多
   * `TOOL_IMAGES_MAX` 张。
   */
  async #toolImages(
    runtime: SessionRuntime,
    images: readonly AgentToolImage[] | undefined,
  ): Promise<UserImagePart[]> {
    if (images === undefined || images.length === 0) return [];
    const saved: UserImagePart[] = [];
    for (const image of images.slice(0, TOOL_IMAGES_MAX)) {
      try {
        const part = await this.#images?.saveToolImage(image.data);
        if (part !== undefined) saved.push(part);
        else this.#onWarning('tool image skipped', { sessionId: runtime.id });
      } catch (error) {
        this.#onWarning('failed to save a tool image', {
          sessionId: runtime.id,
          error: errorText(error),
        });
      }
    }
    return saved;
  }

  #handle(runtime: SessionRuntime, event: AgentEvent, images: UserImagePart[] = []): void {
    const sessionId = runtime.id;
    switch (event.type) {
      case 'engine.exited':
        this.#engineFailed(runtime, exitInfo(event), { exited: true });
        return;
      case 'engine.notice':
        this.#write(runtime, [
          {
            type: 'engine.notice',
            source: 'engine',
            payload: { detail: event.detail, ...(runtime.turn && { turnId: runtime.turn.turnId }) },
          },
        ]);
        return;
      case 'engine.raw':
        this.#write(runtime, [
          {
            type: 'engine.raw',
            source: 'engine',
            payload: {
              protocol: event.protocol,
              method: event.method,
              ...(event.kind !== undefined && { kind: event.kind }),
              ...(event.params !== undefined && { params: event.params }),
            },
          },
        ]);
        return;
      case 'usage.updated':
        this.#write(runtime, [
          {
            type: 'usage.updated',
            source: 'engine',
            payload: {
              contextUsed: event.contextUsed,
              contextSize: event.contextSize,
              ...(event.totalTokens !== undefined && { totalTokens: event.totalTokens }),
              ...(event.autoCompactAt !== undefined && { autoCompactAt: event.autoCompactAt }),
              ...(event.promptCacheExpiresAt !== undefined && {
                promptCacheExpiresAt: event.promptCacheExpiresAt,
              }),
              ...(event.breakdown !== undefined && { breakdown: event.breakdown }),
            },
          },
        ]);
        this.#checkAutoCompaction(runtime, event);
        return;
      case 'turn.bound': {
        if (runtime.turn) {
          const bindings =
            this.#boundTurns.get(runtime.engineSessionId) ?? new Map<string, TurnId>();
          bindings.set(event.engineTurnId, runtime.turn.turnId);
          this.#boundTurns.set(runtime.engineSessionId, bindings);
          if (event.forkPoint && !runtime.turn.beforeSend && event.engineTurnId !== '') {
            runtime.turn.forkPoint ??= event.engineTurnId;
          }
        }
        return;
      }
      case 'usage.recorded': {
        if (this.#onUsage === undefined) return;
        const { providerId, modelId } = this.#events.state(sessionId) as Session;
        const turnId =
          event.engineTurnId === null
            ? undefined
            : event.engineTurnId !== undefined
              ? this.#boundTurns.get(runtime.engineSessionId)?.get(event.engineTurnId)
              : runtime.turn?.turnId;
        this.#onUsage(
          {
            sessionId,
            providerId: event.providerId ?? providerId,
            modelId,
            ...(turnId !== undefined && { turnId }),
          },
          event,
        );
        return;
      }
      case 'subagent.started':
        this.#subagentStarted(runtime, event);
        return;
      case 'subagent.updated':
        this.#subagentUpdated(runtime, event);
        return;
      case 'turn.started':
        this.#engineTurnStarted(runtime, event);
        return;
      case 'goal.updated':
        this.#goalUpdated(runtime, event.goal);
        return;
      case 'guardrail.blocked':
        this.#guardrailBlocked(runtime, event);
        return;
    }

    // 其余事件都属于进行中的回合。
    const turn = runtime.turn;
    if (!turn) {
      // Host 已判定回合结束（取消超时、引擎异常、关闭）之后，引擎的残余事件是预期的。
      const { state } = this.#events.state(sessionId) as Session;
      if (state !== 'error' && state !== 'closed') {
        this.#onError(new Error(`会话 ${sessionId} 没有进行中的回合，丢弃引擎事件 ${event.type}`));
      }
      return;
    }
    const { turnId } = turn;
    if (turn.retry !== undefined && RETRY_RECOVERY_EVENTS.has(event.type)) {
      // 模型又有输出了：重试已经恢复，时限作废。
      clearTimeout(turn.retry.timer);
      turn.retry = undefined;
    }
    switch (event.type) {
      case 'assistant.delta':
        this.#startup?.mark(sessionId, 'firstDelta');
        if (runtime.parentId !== undefined) {
          const phase = event.kind === 'text' ? 'writing' : 'thinking';
          if (turn.phase !== phase) {
            turn.phase = phase;
            if (!turn.openTools.size) this.#mirror(runtime.id, runtime.parentId);
          }
        }
        this.#events.appendDelta(sessionId, {
          turnId,
          streamId: streamOf(turn, event.attemptId),
          blockIndex: event.blockIndex,
          kind: event.kind,
          text: event.text,
        });
        return;
      case 'assistant.stream_ended':
        this.#write(runtime, [
          {
            type: 'assistant.stream_ended',
            source: 'engine',
            payload: { turnId, streamId: streamOf(turn, event.attemptId), outcome: event.outcome },
          },
        ]);
        return;
      case 'assistant.message':
      case 'assistant.thought':
        this.#startup?.mark(sessionId, 'firstDelta');
        if (runtime.parentId !== undefined)
          turn.phase = event.type === 'assistant.message' ? 'writing' : 'thinking';
        this.#write(runtime, [
          {
            type: event.type,
            source: 'engine',
            payload: {
              turnId,
              messageId: event.messageId,
              text: event.text,
              replaces: blockRefs(turn, event.replaces),
            },
          },
        ]);
        return;
      case 'tool.started': {
        const info: ToolInfo = { toolName: event.toolName, display: event.display };
        if (event.input !== undefined) info.input = event.input;
        turn.tools.set(event.toolCallId, info);
        turn.openTools.add(event.toolCallId);
        turn.phase = undefined;
        this.#write(runtime, [
          {
            type: 'tool.started',
            source: 'engine',
            payload: { turnId, toolCallId: event.toolCallId, ...info },
          },
        ]);
        return;
      }
      case 'tool.updated': {
        // 审批详情取工具最新的展示与输入（Codex 在请求审批前补上命令的理由，codex-event-mapping.md §6.6）。
        const info = turn.tools.get(event.toolCallId);
        if (info) {
          if (event.display !== undefined) info.display = event.display;
          if (event.input !== undefined) info.input = event.input;
        }
        if (
          event.output !== undefined &&
          event.display === undefined &&
          event.input === undefined
        ) {
          this.#events.appendToolOutput(sessionId, {
            turnId,
            toolCallId: event.toolCallId,
            output: {
              text: event.output,
              truncated: event.outputMeta?.truncated ?? false,
              ...(event.outputMeta && { originalLength: event.outputMeta.originalLength }),
            },
          });
          return;
        }
        this.#write(runtime, [
          {
            type: 'tool.updated',
            source: 'engine',
            payload: {
              turnId,
              toolCallId: event.toolCallId,
              ...(event.display !== undefined && { display: event.display }),
              ...(event.input !== undefined && { input: event.input }),
              ...(event.output !== undefined && {
                output: {
                  text: event.output,
                  truncated: event.outputMeta?.truncated ?? false,
                  ...(event.outputMeta && { originalLength: event.outputMeta.originalLength }),
                },
              }),
            },
          },
        ]);
        return;
      }
      case 'tool.finished': {
        // 引擎没区分失败和取消时，用回合是否正在取消推断，原文保留（domain-model §6.4）。
        const cancelling = this.#snapshot(runtime).session.state === 'cancelling';
        turn.openTools.delete(event.toolCallId);
        this.#write(runtime, [
          {
            type: 'tool.finished',
            source: 'engine',
            payload: {
              turnId,
              toolCallId: event.toolCallId,
              status:
                event.status === 'failed' && event.failureConfirmed !== true && cancelling
                  ? 'cancelled'
                  : event.status,
              ...(event.exitCode !== undefined && { exitCode: event.exitCode }),
              ...(event.output !== undefined && {
                output: {
                  text: event.output,
                  truncated: event.outputMeta?.truncated ?? false,
                  ...(event.outputMeta && { originalLength: event.outputMeta.originalLength }),
                },
              }),
              ...(images.length > 0 && { images }),
            },
          },
        ]);
        return;
      }
      case 'turn.retrying':
        // 引擎在重发模型请求（0.119.0）：是进度，回合照常进行；停在重试里太久时 Host 停下它（`#retrying`）。
        this.#retrying(runtime, turn, event.reason);
        this.#write(runtime, [
          {
            type: 'turn.retrying',
            source: 'engine',
            payload: {
              turnId,
              ...(positiveInt(event.delayMs) && { delayMs: event.delayMs }),
              ...(positiveInt(event.attempt) && { attempt: event.attempt }),
              ...(positiveInt(event.maxAttempts) && { maxAttempts: event.maxAttempts }),
              ...(event.reason !== undefined && event.reason !== '' && { reason: event.reason }),
            },
          },
        ]);
        return;
      case 'context.compacting':
      case 'context.compacted':
        if (event.type === 'context.compacted') turn.compacted = true;
        this.#write(runtime, [
          {
            type: event.type,
            source: 'engine',
            payload: { turnId, compactionId: event.compactionId, trigger: event.trigger },
          },
        ]);
        if (event.type === 'context.compacted' && event.trigger === 'auto') {
          turn.autoCompaction = { pending: true, fruitless: turn.autoCompaction?.fruitless ?? 0 };
        }
        return;
      case 'todo.updated':
        this.#write(runtime, [
          {
            type: 'todo.updated',
            source: 'host',
            payload: { turnId, toolCallId: event.toolCallId, items: event.items },
          },
        ]);
        return;
      case 'plan.delta':
        // 计划的流式预览（0.37.0）：同助手增量，按窗口合并后写入。
        if (event.planId === '') return;
        this.#events.appendPlanDelta(sessionId, {
          turnId,
          planId: event.planId,
          text: event.text,
          ...(event.restart && { restart: true }),
        });
        return;
      case 'plan.proposed':
        if (event.text.trim() === '' || event.planId === '') {
          this.#onWarning('引擎的计划是空的，丢弃', { sessionId });
          return;
        }
        this.#write(runtime, [
          {
            type: 'plan.proposed',
            source: 'engine',
            payload: { turnId, planId: event.planId, text: event.text },
          },
        ]);
        return;
      case 'tasks.suggested': {
        const tasks = suggestedTasks(event.tasks, event.toolCallId, turnId);
        if (tasks.length === 0) {
          this.#onWarning('引擎的建议没有可用的任务（标题或说明为空），丢弃', { sessionId });
          return;
        }
        this.#write(runtime, [
          {
            type: 'tasks.suggested',
            source: 'host',
            payload: { toolCallId: event.toolCallId, turnId, tasks },
          },
        ]);
        return;
      }
      case 'approval.requested':
        if (this.#roleRefused(runtime, turn, event)) return;
        if (event.fullAccessOverride === undefined) {
          if (!event.humanOnly && this.#autoAllowed(runtime, turn, event)) return;
          if (this.#policyAnswered(runtime, turn, event)) return;
        }
        this.#approvalRequested(runtime, turn, event);
        // 生命周期钩子（0.137.0）：审批照常写下，同时问 PermissionRequest 的 hooks；它们批准或拒绝时替用户答（`reason: 'hook'`）。
        if (
          event.fullAccessOverride === undefined &&
          this.#hooks?.has(runtime.id, 'PermissionRequest') === true
        ) {
          void this.#hookAnswer(runtime, turn, event).catch(this.#onError);
        }
        return;
      case 'approval.cancelled':
        this.#approvalCancelled(runtime, event);
        return;
      case 'question.requested':
        this.#questionRequested(runtime, turn, event);
        return;
      case 'question.cancelled':
        this.#questionCancelled(runtime, event);
        return;
      case 'turn.steered':
        this.#steered(runtime, turn, event);
        return;
      case 'turn.settled':
        if (turn.beforeSend) {
          this.#onError(
            new Error(`会话 ${sessionId} 的引擎回合在用户消息交出之前结束，并进用户的回合`),
          );
          return;
        }
        this.#turnEnded(runtime, turn, event.outcome, event.stopReason);
        return;
      case 'turn.failed':
        if (turn.beforeSend) {
          // 引擎自己开的回合失败了：错误照样写下（不致命），用户的回合接着交给引擎。
          this.#write(runtime, [
            engineError(
              {
                category: event.category,
                message: event.message,
                ...(event.code !== undefined && { code: event.code }),
              },
              false,
              turnId,
            ),
          ]);
          return;
        }
        this.#turnFailed(runtime, turn, event);
        return;
    }
  }

  /**
   * 回合失败（`turn.failed`）。因用量上限失败、引擎没报重置时刻、账号最近的用量里也找不到时（T3 Code 80e1e4d，一次运行的第一个
   * 请求就碰到上限，引擎还没推过用量），先重读账号的用量再记下，额度恢复后自动继续才有重置时刻：读的时候这个会话之后的引擎事件
   * 先缓冲，读完（或超过 `USAGE_REFRESH_TIMEOUT_MS`）先结算这个回合，再按到达顺序处理缓冲的。
   */
  #turnFailed(
    runtime: SessionRuntime,
    turn: TurnRuntime,
    event: TurnFailedEvent,
    refreshed = false,
  ): void {
    const { providerId } = this.#snapshot(runtime).session;
    const reported = event.usageLimit;
    const usageLimit =
      reported &&
      completeUsageLimit(
        refreshed || this.#autoContinue?.refreshUsage === undefined
          ? reported
          : {
              ...(reported.resetsAt !== undefined && { resetsAt: reported.resetsAt }),
              ...(reported.windowMinutes !== undefined && {
                windowMinutes: reported.windowMinutes,
              }),
            },
        this.#autoContinue?.account?.(providerId),
      );
    if (
      !refreshed &&
      usageLimit?.resetsAt === undefined &&
      event.usageLimit !== undefined &&
      this.#autoContinue?.refreshUsage !== undefined
    ) {
      runtime.holds += 1;
      void this.#refreshUsage(providerId).then(() => {
        runtime.held.unshift(() => {
          if (runtime.turn === turn) this.#turnFailed(runtime, turn, event, true);
        });
        this.#release(runtime);
      });
      return;
    }
    this.#turnEnded(runtime, turn, 'failed', undefined, {
      category: event.category,
      message: event.message,
      ...(event.code !== undefined && { code: event.code }),
      ...(usageLimit !== undefined && { usageLimit }),
    });
  }

  /** 重读账号的用量（`autoContinue.refreshUsage`），最多等 `USAGE_REFRESH_TIMEOUT_MS`；读不到就算了。 */
  async #refreshUsage(providerId: string): Promise<void> {
    const refresh = this.#autoContinue?.refreshUsage;
    if (refresh === undefined) return;
    const read = Promise.resolve()
      .then(() => refresh(providerId))
      .catch((error: unknown) =>
        this.#onWarning('failed to refresh account usage', {
          providerId,
          error: errorText(error),
        }),
      );
    await settleBy(read, Date.now() + USAGE_REFRESH_TIMEOUT_MS);
  }

  /**
   * 引擎在重试（retry-budget.ts）：回合里第一条 `turn.retrying` 排上时限，之后的只记下原因、不延长时限，到时 `#retryExpired`。
   * Claude 例外：每次 `api_retry` 都是新的一次尝试，时限从它重新算。模型重新有输出时 `#handle` 清掉它。
   */
  #retrying(runtime: SessionRuntime, turn: TurnRuntime, reason: string | undefined): void {
    if (turn.retry !== undefined) {
      turn.retry.reason = reason;
      if (
        this.#storage.providers.get(this.#snapshot(runtime).session.providerId)?.kind !== 'claude'
      ) {
        return;
      }
      clearTimeout(turn.retry.timer);
    }
    const timer = setTimeout(() => {
      this.#retryExpired(runtime, turn).catch(this.#onError);
    }, this.#retryBudgetMs);
    timer.unref?.();
    turn.retry = { timer, reason };
  }

  /**
   * 回合停在重试里超过时限：引擎不会自己停，Host 停下它（同用户按停止），结算时记为失败（`#turnEnded`）。最后一次重试是请求太多
   * （429）、来源又是订阅账号、而且账号的用量确实有用完的窗口时按用量上限记（`usageLimit`，重置时刻从账号的用量里补，先重读一次），
   * 否则是模型服务的错误。用户已经按了停止的不管，照常是取消。
   */
  async #retryExpired(runtime: SessionRuntime, turn: TurnRuntime): Promise<void> {
    const retry = turn.retry;
    if (retry === undefined || runtime.turn !== turn) return;
    turn.retry = undefined;
    const running = () =>
      !this.#shuttingDown &&
      !this.#disposed &&
      runtime.turn === turn &&
      this.#snapshot(runtime).session.state === 'running';
    if (!running()) return;
    const { providerId } = this.#snapshot(runtime).session;
    const account = this.#autoContinue?.account;
    let usageLimit: UsageLimit | undefined;
    if (retryRateLimited(retry.reason) && account?.(providerId) !== undefined) {
      if (rateLimitExhausted(account(providerId))) {
        usageLimit = completeUsageLimit({}, account(providerId));
      } else if (this.#autoContinue?.refreshUsage !== undefined) {
        await this.#refreshUsage(providerId);
        if (!running()) return;
        if (rateLimitExhausted(account(providerId))) {
          usageLimit = completeUsageLimit({}, account(providerId));
        }
      }
    }
    turn.retryExpired = {
      category: 'provider',
      message: retryExpiredMessage(this.#retryBudgetMs, retry.reason),
      ...(usageLimit !== undefined && { usageLimit }),
    };
    await this.cancel(runtime.id);
  }

  /**
   * 压缩不管用时停下回合：自动压缩之后的第一次用量仍不低于压缩线（`autoCompactAt`）时，引擎在下一个请求之后又会压缩，而再
   * 压缩也降不下来——上下文里压不掉的部分（工具与说明）已经到了压缩线，或模型服务回报的用量与实际不符。引擎不会自己停，
   * 回合一直压缩、每次都花额度（Codex 按 128k 登记 DeepSeek 时测到过）。连续 `FRUITLESS_AUTO_COMPACTIONS` 次这样，就写一条
   * 说明原因的 `engine.error`（不致命）并取消回合。引擎不报压缩线时不管。
   */
  #checkAutoCompaction(runtime: SessionRuntime, usage: UsageUpdatedEvent): void {
    const turn = runtime.turn;
    const compaction = turn?.autoCompaction;
    if (turn === undefined || compaction === undefined || !compaction.pending) return;
    compaction.pending = false;
    const { autoCompactAt, contextUsed, contextSize } = usage;
    if (autoCompactAt === undefined || contextUsed < autoCompactAt) {
      compaction.fruitless = 0;
      return;
    }
    compaction.fruitless += 1;
    if (compaction.fruitless < FRUITLESS_AUTO_COMPACTIONS) return;
    if (this.#shuttingDown || this.#disposed) return;
    const { state } = this.#snapshot(runtime).session;
    if (state !== 'running' && state !== 'awaiting_approval') return;
    this.#write(runtime, [
      engineError(
        {
          category: 'provider',
          message:
            `Stopped the turn: after ${compaction.fruitless} automatic context compactions in a row the model ` +
            `service still reported ${contextUsed} tokens in use, at or above the compaction threshold of ` +
            `${autoCompactAt} for a ${contextSize}-token context window, so compacting again would not help ` +
            `and every attempt costs tokens. If the model's context window is larger than ${contextSize}, ` +
            'set it in the model service settings; otherwise start a new session.',
        },
        false,
        turn.turnId,
      ),
    ]);
    this.cancel(runtime.id).catch(this.#onError);
  }

  /** #3：分配 ApprovalId，详情取自同一 toolCallId 的 `tool.started`。 */
  #approvalRequested(
    runtime: SessionRuntime,
    turn: TurnRuntime,
    event: ApprovalRequestedEvent,
    source: 'engine' | 'host' = 'engine',
  ): void {
    const { session } = this.#snapshot(runtime);
    const { state } = session;
    const approvalId = newId('apr');
    const now = Date.now();
    const tool = turn.tools.get(event.toolCallId);
    const approval: ApprovalRequest = {
      id: approvalId,
      sessionId: runtime.id,
      turnId: turn.turnId,
      toolCallId: event.toolCallId,
      options: event.options.map((option) => ({
        optionId: option.optionId,
        label: option.label,
        kind: option.kind,
        ...(option.policyTarget !== undefined && { policyTarget: option.policyTarget }),
        category: option.kind.startsWith('allow_') ? 'allow' : 'reject',
      })),
      detail: tool ? approvalDetail(tool, event) : null,
      status: 'pending',
      createdAt: new Date(now).toISOString(),
    };
    runtime.approvalIds.set(event.requestId, approvalId);
    runtime.requestIds.set(approvalId, event.requestId);
    const messageOptions = event.options.filter((option) => option.acceptsMessage === true);
    if (messageOptions.length > 0) {
      runtime.messageOptions.set(approvalId, new Set(messageOptions.map((o) => o.optionId)));
    }
    const rule =
      source === 'engine' && state !== 'cancelling'
        ? this.#ruleFor(runtime, tool, event)
        : undefined;
    if (rule?.proposed !== undefined) {
      approval.proposedRule = { prefixes: rule.proposed };
      runtime.proposedRules.set(approvalId, rule.proposed);
    }
    // 无人值守的会话里，按设置给审批一个过期时间（0.105.0）；规则马上替用户允许的不用。
    const timeoutMs = unattended(session) ? this.#approvalTimeoutMs() : 0;
    const expires = timeoutMs > 0 && state !== 'cancelling' && rule?.matched === undefined;
    if (expires) approval.expiresAt = new Date(now + timeoutMs).toISOString();
    // 高风险的审批（0.131.0）：手机作答前要验证本人。
    const risk = approvalRisk(approval.detail);
    if (risk !== undefined) approval.risk = risk;
    const inputs: AppendInput[] = [{ type: 'approval.requested', source, payload: { approval } }];
    if (state === 'running') {
      inputs.push(stateChanged('running', 'awaiting_approval', 'approval_requested'));
    } else if (state === 'cancelling') {
      // 取消已经开始：照记这次请求，并立即结掉；引擎侧由适配器的取消一并回复。
      inputs.push(resolved(approvalId, 'cancelled', { reason: 'turn_cancelled' }));
    }
    this.#write(runtime, inputs);
    if (expires) {
      const timer = setTimeout(
        () => this.#expireApproval(runtime, approvalId).catch(this.#onError),
        timeoutMs,
      );
      timer.unref?.();
      this.#approvalTimers.set(approvalId, timer);
      this.#approvalDeadlines.set(approvalId, now + timeoutMs);
    }
    if (rule?.matched !== undefined) {
      const { optionId, ruleIds } = rule.matched;
      this.#decide(runtime, approvalId, optionId, { reason: 'rule', optionId, ruleIds })
        .then(() => this.#approvalRules?.recordUse(ruleIds))
        .catch((error: unknown) => {
          // 用户抢先决定了、或回合已经结束：审批已不在未决状态，不是错误。
          if (!isHostError(error, 'ALREADY_DECIDED')) this.#onError(error);
        });
    }
  }

  /** PermissionRequest 的 hooks 替用户答一个审批；用户或规则先答了时什么都不做。 */
  async #hookAnswer(
    runtime: SessionRuntime,
    turn: TurnRuntime,
    event: ApprovalRequestedEvent,
  ): Promise<void> {
    const approvalId = runtime.approvalIds.get(event.requestId);
    if (approvalId === undefined || this.#hooks === undefined) return;
    const tool = turn.tools.get(event.toolCallId);
    const answer = await this.#hooks.permissionRequest(
      runtime.id,
      tool?.toolName ?? '',
      tool?.input,
    );
    if (
      answer === undefined ||
      (event.humanOnly && answer.behavior === 'allow') ||
      runtime.approvalIds.get(event.requestId) !== approvalId
    )
      return;
    const option =
      answer.behavior === 'allow'
        ? allowOnceOption(event.options)
        : rejectOnceOption(event.options);
    if (option === undefined) return;
    await this.#decide(runtime, approvalId, option.optionId, {
      reason: 'hook',
      optionId: option.optionId,
    }).catch((error: unknown) => {
      if (!isHostError(error, 'ALREADY_DECIDED') && !isHostError(error, 'APPROVAL_EXPIRED')) {
        throw error;
      }
    });
  }

  /**
   * 角色关掉的引擎工具（`SessionConfig.engineTools`）的审批请求：不写审批，直接拒绝这一次。引擎自己关不掉这类工具时（ACP 引擎的
   * 读、Codex 只读沙箱外的命令……）这是 Host 这边的底线，也不让审批规则、助理的规矩或用户替它放行；子会话按父会话的角色。
   * 只看引擎自带的工具（展示类型带 `mcpServer` 的 MCP 工具由应用级工具的过滤与引擎各自管）。没有拒绝的选项时取消回合。
   */
  #roleRefused(runtime: SessionRuntime, turn: TurnRuntime, event: ApprovalRequestedEvent): boolean {
    const display = turn.tools.get(event.toolCallId)?.display;
    if (display === undefined || display.mcpServer !== undefined) return false;
    const kind = DISPLAY_TOOL_CLASSES[display.kind];
    if (kind === undefined || !this.#roleLimitsOf(runtime.id)?.denied.includes(kind)) return false;
    if (this.#snapshot(runtime).session.state === 'cancelling') return false;
    this.#onWarning('the role does not allow this kind of engine tool; refused the approval', {
      sessionId: runtime.id,
      kind,
    });
    const option =
      rejectOnceOption(event.options) ??
      event.options.find(
        (candidate) => !candidate.policyTarget && candidate.kind.startsWith('reject'),
      );
    if (option === undefined) this.cancel(runtime.id).catch(this.#onError);
    else this.#answerEngine(runtime, event, option.optionId);
    return true;
  }

  /** 会话的角色限制；子会话（引擎派出的子 agent）没有自己的，按父会话的。 */
  #roleLimitsOf(sessionId: SessionId): EngineToolLimits | undefined {
    let id: SessionId | undefined = sessionId;
    for (let depth = 0; depth < 8 && id !== undefined; depth += 1) {
      const limits = this.#roleLimits.get(id);
      if (limits !== undefined) return limits;
      id = this.#storage.sessions.get(id)?.parentSessionId as SessionId | undefined;
    }
    return undefined;
  }

  /**
   * 应用级工具只看参数就知道不用批准的调用（`appTools.autoAllow`）：不写审批，直接用只允许这一次的选项回复引擎。回复失败的
   * 处理同 `#decide`（引擎侧已经结束的不算错）。取消已经开始、或没有只允许一次的选项时照常走审批。
   */
  #autoAllowed(runtime: SessionRuntime, turn: TurnRuntime, event: ApprovalRequestedEvent): boolean {
    const tool = turn.tools.get(event.toolCallId);
    if (tool === undefined || this.#snapshot(runtime).session.state === 'cancelling') return false;
    const option = allowOnceOption(event.options);
    if (option === undefined) return false;
    let allowed = false;
    try {
      allowed = this.#appTools?.autoAllow?.(runtime.id, tool) === true;
    } catch (error) {
      this.#onError(error);
    }
    if (!allowed) return false;
    this.#answerEngine(runtime, event, option.optionId);
    return true;
  }

  /**
   * 助理的规矩（`approvalPolicy`）替用户答的审批：不写审批，直接回复引擎。取消已经开始、或要允许却没有只允许一次的选项时照常
   * 走审批；要拒绝却没有拒绝这一次的选项时取消回合。
   */
  #policyAnswered(
    runtime: SessionRuntime,
    turn: TurnRuntime,
    event: ApprovalRequestedEvent,
  ): boolean {
    const policy = this.#approvalPolicy;
    if (policy === undefined || this.#snapshot(runtime).session.state === 'cancelling')
      return false;
    let decision: ReturnType<typeof policy>;
    try {
      decision = policy(runtime.id, turn.tools.get(event.toolCallId));
    } catch (error) {
      this.#onError(error);
      return false;
    }
    if (decision === 'allow') {
      if (event.humanOnly) return false;
      const option = allowOnceOption(event.options);
      if (option === undefined) return false;
      this.#answerEngine(runtime, event, option.optionId);
      return true;
    }
    if (decision !== 'reject') return false;
    const option = rejectOnceOption(event.options);
    if (option === undefined) {
      this.cancel(runtime.id).catch(this.#onError);
    } else {
      this.#answerEngine(runtime, event, option.optionId);
    }
    return true;
  }

  /** 不写审批、直接回复引擎；回复失败的处理同 `#decide`（引擎侧已经结束的不算错）。 */
  #answerEngine(runtime: SessionRuntime, event: ApprovalRequestedEvent, optionId: string): void {
    runtime.holds += 1;
    this.#adapter
      .respondToApproval(runtime.engineSessionId, event.requestId, { optionId })
      .catch((error: unknown) => {
        if (
          !isAdapterError(error, 'invalid_option') &&
          !isAdapterError(error, 'approval_not_found')
        ) {
          this.#engineFailed(runtime, engineErrorInfo(error));
        }
      })
      .finally(() => this.#release(runtime));
  }

  /**
   * 审批规则（0.80.0）：命令审批的命令被对这个项目有效的规则全部允许时，给出要替用户选的“允许”选项与匹配上的规则；否则给出
   * “总是允许”提议的前缀。只看引擎发来、带命令原文的审批，选项里要有只允许这一次的那种。
   */
  #ruleFor(
    runtime: SessionRuntime,
    tool: ToolInfo | undefined,
    event: ApprovalRequestedEvent,
  ):
    | { matched?: { optionId: string; ruleIds: ApprovalRuleId[] }; proposed?: string[][] }
    | undefined {
    if (
      event.humanOnly ||
      event.fullAccessOverride !== undefined ||
      event.suppressAlwaysAllowRule === true
    )
      return undefined;
    const rules = this.#approvalRules;
    const command = approvalCommand(tool);
    if (rules === undefined || command === undefined) return undefined;
    const option = allowOnceOption(event.options);
    if (option === undefined) return undefined;
    const workspaceId = this.workspaceOf(runtime.id);
    try {
      const ruleIds = rules.match(command, workspaceId);
      if (ruleIds !== null) return { matched: { optionId: option.optionId, ruleIds } };
      const proposed = rules.propose(command, workspaceId, event.proposedPrefix);
      return proposed === null ? undefined : { proposed };
    } catch (error) {
      // 规则出错不能挡住审批：照常问用户。
      this.#onError(error);
      return undefined;
    }
  }

  /**
   * 引擎侧结掉的审批。Host 已经结算过的（取消、关闭）不再重复。原因是引擎退出时不在这里结算：随后的
   * `engine.exited` 一并处理，会话从 awaiting_approval 直接转 error（#10），不经过 running。
   */
  #approvalCancelled(runtime: SessionRuntime, event: ApprovalCancelledEvent): void {
    if (event.reason === 'engine_exited') return;
    const approvalId = runtime.approvalIds.get(event.requestId);
    if (approvalId === undefined) return;
    const snapshot = this.#snapshot(runtime);
    if (!snapshot.pendingApprovals.some((pending) => pending.id === approvalId)) return;
    const inputs: AppendInput[] = [
      resolved(approvalId, 'cancelled', { reason: ENGINE_CANCEL_REASONS[event.reason] }),
    ];
    if (snapshot.session.state === 'awaiting_approval' && snapshot.pendingApprovals.length === 1) {
      inputs.push(stateChanged('awaiting_approval', 'running', 'approvals_settled'));
    }
    this.#write(runtime, inputs);
  }

  /** 引擎向用户提问（0.10.0）：分配 QuestionId，写 `question.requested`；取消已开始时随即结掉。 */
  #questionRequested(
    runtime: SessionRuntime,
    turn: TurnRuntime,
    event: QuestionRequestedEvent,
  ): void {
    const { session } = this.#snapshot(runtime);
    const questionId = newId('qst');
    const now = Date.now();
    // 不挂起回合的提问（0.156.0）不自动回答：引擎已经接着做了。
    const timeoutMs =
      this.#questionTimeoutMs > 0 && unattended(session) && event.async !== true
        ? this.#questionTimeoutMs
        : undefined;
    const question: QuestionRequest = {
      id: questionId,
      sessionId: runtime.id,
      turnId: turn.turnId,
      ...(event.toolCallId !== undefined && { toolCallId: event.toolCallId }),
      questions: event.questions.map((item) => {
        const defaultOption = defaultOptionOf(item);
        return {
          ...item,
          options: item.options.map((option) => ({ ...option })),
          ...(defaultOption !== undefined && { defaultOption }),
        };
      }),
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      ...(timeoutMs !== undefined && { autoAnswerAt: new Date(now + timeoutMs).toISOString() }),
      ...(event.async === true && { async: true as const }),
    };
    runtime.questionIds.set(event.requestId, questionId);
    runtime.questionRequests.set(questionId, event.requestId);
    this.#questionSessions.set(questionId, runtime.id);
    const inputs: AppendInput[] = [
      { type: 'question.requested', source: 'engine', payload: { question } },
    ];
    if (session.state === 'cancelling' && event.async !== true) {
      inputs.push(questionResolved(questionId, 'cancelled', { reason: 'turn_cancelled' }));
    } else if (timeoutMs !== undefined) {
      const timer = setTimeout(() => {
        this.#questionTimers.delete(questionId);
        this.#autoAnswer(runtime, questionId).catch(this.#onError);
      }, timeoutMs);
      timer.unref?.();
      this.#questionTimers.set(questionId, timer);
    }
    this.#write(runtime, inputs);
  }

  #clearQuestionTimer(questionId: QuestionId): void {
    const timer = this.#questionTimers.get(questionId);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.#questionTimers.delete(questionId);
  }

  /**
   * 到了 `autoAnswerAt` 还没人回答（0.72.0）：按每题的 `defaultOption` 回答（没有选项的题跳过），写 `question.resolved`
   * （`answered`，`timeout`）。排在会话的命令队列里，在这之前回答了或取消了就什么都不做。
   */
  async #autoAnswer(runtime: SessionRuntime, questionId: QuestionId): Promise<void> {
    if (this.#shuttingDown || this.#disposed) return;
    await this.#serial(runtime, async () => {
      const question = this.#events.question(runtime.id, questionId);
      if (question?.status !== 'pending') return;
      const answers = Object.fromEntries(
        question.questions.map((item) => [
          item.id,
          item.defaultOption === undefined ? [] : [item.defaultOption],
        ]),
      );
      await this.#answerQuestion(runtime, questionId, answers, {
        reason: 'timeout',
        answers: toAnswerRecord(question, answers),
      });
    });
  }

  /** 引擎侧结掉的提问；引擎退出时不在这里结算，随后的 `engine.exited` 一并处理。 */
  #questionCancelled(runtime: SessionRuntime, event: QuestionCancelledEvent): void {
    if (event.reason === 'engine_exited') return;
    const questionId = runtime.questionIds.get(event.requestId);
    if (questionId === undefined) return;
    const pending = this.#snapshot(runtime).pendingQuestions ?? [];
    if (!pending.some((question) => question.id === questionId)) return;
    this.#write(runtime, [
      questionResolved(questionId, 'cancelled', { reason: ENGINE_CANCEL_REASONS[event.reason] }),
    ]);
  }

  /**
   * `question.respond`（0.10.0）：按会话串行，首个回答生效。回答按问题核对（问题要在这一组里，单选的最多一个回答，不允许
   * “其他”的只能选选项），交给引擎后写 `question.resolved`（`answered`）。已经结束的问题返回它的结局，不报错；引擎侧已经
   * 结束（`question_not_found`）时它的 `question.cancelled` 在暂扣的事件里，处理完返回那个结局。
   */
  async respondToQuestion(
    params: MethodParams<'question.respond'>,
    answeredBy: ClientIdentity,
  ): Promise<MethodResult<'question.respond'>> {
    this.#assertOpen();
    const { questionId } = params;
    const sessionId = this.#questionSessions.get(questionId);
    if (sessionId === undefined) {
      throw new HostError('QUESTION_NOT_FOUND', `question ${questionId} not found`);
    }
    const runtime = this.#runtime(sessionId);
    let reply: string | undefined;
    const result = await this.#serial(runtime, async () => {
      const outcome = () => {
        const question = this.#events.question(runtime.id, questionId);
        if (!question || question.status === 'pending' || !question.resolution) return undefined;
        return { questionId, status: question.status, resolution: question.resolution };
      };
      const done = outcome();
      if (done) return done;
      const question = this.#events.question(runtime.id, questionId);
      if (!question) throw new HostError('QUESTION_NOT_FOUND', `question ${questionId} not found`);
      const answers = checkAnswers(question, params.answers);
      const resolution: QuestionResolution = {
        reason: 'user',
        answers: toAnswerRecord(question, answers),
        answeredBy,
      };
      if (question.async === true) {
        reply = this.#asyncAnswer(runtime, question, answers);
        this.#write(runtime, [questionResolved(questionId, 'answered', resolution)]);
        return { questionId, status: 'answered' as const, resolution };
      }
      if (await this.#answerQuestion(runtime, questionId, answers, resolution)) {
        return { questionId, status: 'answered' as const, resolution };
      }
      const after = outcome();
      if (after) return after;
      throw new Error(`引擎报告问题 ${questionId} 已结束，但没有上报结束事件`);
    });
    // `send` 自己排进命令队列，所以在队列外发。
    if (reply !== undefined) {
      await this.send(
        { sessionId, content: [{ type: 'text', text: reply }], delivery: 'steer' },
        answeredBy,
        { from: { sessionId, kind: 'report', question: { questionId } } },
      );
    }
    return result;
  }

  /**
   * 不挂起回合的提问的回答（0.156.0）：发给引擎的消息正文；全部跳过时 `undefined`（只结掉提问）。要发时先查会话收得下：回合进行中
   * 成为插话（引擎不能插话时排队），空闲时开新回合；出错、关闭、只读时报错，提问保持未答。要在会话的命令队列里调用。
   */
  #asyncAnswer(
    runtime: SessionRuntime,
    question: QuestionRequest,
    answers: Record<string, string[]>,
  ): string | undefined {
    const answered = Object.fromEntries(
      Object.entries(answers).filter(([, list]) => list.length > 0),
    );
    if (Object.keys(answered).length === 0) return undefined;
    const format = this.#adapter.formatAsyncAnswer?.bind(this.#adapter);
    if (format === undefined) throw new Error('引擎提了不挂起回合的问题，却写不出回答');
    const snapshot = this.#snapshot(runtime);
    if (!ACTIVE_STATES.includes(snapshot.session.state)) assertSendable(snapshot);
    return format(runtime.engineSessionId, question.questions, answered);
  }

  /**
   * 把回答交给引擎，成功后写 `question.resolved`（`answered`）。引擎侧已经结束（`question_not_found`）时返回 false，它的
   * `question.cancelled` 在暂扣的事件里；别的失败当作引擎异常。要在会话的命令队列里调用。
   */
  async #answerQuestion(
    runtime: SessionRuntime,
    questionId: QuestionId,
    answers: Record<string, string[]>,
    resolution: QuestionResolution,
  ): Promise<boolean> {
    const requestId = runtime.questionRequests.get(questionId);
    if (requestId === undefined) throw new Error(`问题 ${questionId} 没有对应的引擎请求`);
    const respond = this.#adapter.respondToQuestion?.bind(this.#adapter);
    if (respond === undefined) throw new Error('引擎不支持提问，却提了问题');
    let failure: { error: unknown } | undefined;
    runtime.holds += 1;
    try {
      try {
        await respond(runtime.engineSessionId, requestId, answers);
      } catch (error) {
        failure = { error };
      }
      if (!failure) {
        this.#write(runtime, [questionResolved(questionId, 'answered', resolution)]);
      } else if (!isAdapterError(failure.error, 'question_not_found')) {
        this.#engineFailed(runtime, engineErrorInfo(failure.error));
      }
    } finally {
      this.#release(runtime);
    }
    return failure === undefined;
  }

  // ── 子会话（R4，domain-model §3.3.1、§4.5） ─────────────────────────────

  /**
   * 适配器在父会话的流里报出一个子 agent（C1、C5）。没见过的引擎会话：建子会话（父会话的工作区、cwd 与 Provider，模型取
   * 适配器报的），写它的 `session.created`（带 `parent`）与兜底标题，再写父会话的 `subagent.started`，然后订阅它、用会话
   * 的模型生成标题。见过的（引擎重启后父 agent 又用到它）：重新订阅，`closed` / `error` 时恢复。
   */
  #subagentStarted(parent: SessionRuntime, event: SubagentStartedEvent): void {
    const existing = this.#storage.sessions.getByEngineSessionId(
      this.#engine,
      event.childEngineSessionId,
    );
    if (existing !== undefined) {
      if (existing.parentSessionId !== parent.id) {
        this.#onError(
          new Error(
            `引擎会话 ${event.childEngineSessionId} 已属于会话 ${existing.id}，不能当作 ${parent.id} 的子会话`,
          ),
        );
        return;
      }
      this.#reattachChild(this.#runtime(existing.id as SessionId));
      return;
    }
    const parentRecord = this.#record(parent);
    const childId = newId('ses');
    const now = isoNow();
    const modelId = event.modelId ?? parentRecord.modelId;
    const reasoningEffort =
      event.reasoningEffort ??
      (event.modelId === undefined ? parentRecord.reasoningEffort : undefined);
    const parentTurnId = parent.turn?.turnId;
    const record: SessionRecord = {
      id: childId,
      workspaceId: parentRecord.workspaceId,
      cwd: parentRecord.cwd,
      engine: this.#engine,
      engineSessionId: event.childEngineSessionId,
      providerId: parentRecord.providerId,
      modelId,
      parentSessionId: parent.id,
      parentToolCallId: event.parentToolCallId,
      title: '',
      titleSource: 'first_prompt',
      state: 'idle',
      lastSeq: 0,
      createdAt: now,
      updatedAt: now,
    };
    if (reasoningEffort !== undefined) record.reasoningEffort = reasoningEffort;
    // 子 agent 沿用父会话当时的权限模式（Codex 的子 thread 继承父回合的审批与沙箱设置）。
    const permissionMode = this.#snapshot(parent).session.permissionMode;
    if (permissionMode !== undefined) record.permissionMode = permissionMode;
    this.#storage.sessions.insert(record);
    const child = this.#runtime(childId);
    const title = makeTitle([{ type: 'text', text: event.title }]);
    this.#write(child, [
      {
        type: 'session.created',
        source: 'host',
        payload: {
          workspaceId: parentRecord.workspaceId as WorkspaceId,
          cwd: parentRecord.cwd,
          providerId: parentRecord.providerId,
          modelId,
          ...(reasoningEffort !== undefined && { reasoningEffort }),
          ...(permissionMode !== undefined && { permissionMode }),
          parent: {
            sessionId: parent.id,
            toolCallId: event.parentToolCallId,
            ...(parentTurnId !== undefined && { turnId: parentTurnId }),
          },
        },
      },
      ...(title === ''
        ? []
        : [
            {
              type: 'session.title_changed',
              source: 'host',
              payload: { title, source: 'first_prompt' },
            } satisfies AppendInput,
          ]),
    ]);
    const summary = this.#summary(childId, {
      parentToolCallId: event.parentToolCallId,
      ...(parentTurnId !== undefined && { parentTurnId }),
      ...(event.nickname !== undefined && { nickname: event.nickname }),
      ...(event.role !== undefined && { role: event.role }),
    });
    this.#write(parent, [
      { type: 'subagent.started', source: 'host', payload: { subagent: summary } },
    ]);
    try {
      this.#attach(child);
    } catch (error) {
      this.#engineFailed(child, engineErrorInfo(error));
      return;
    }
    if (event.prompt !== undefined)
      this.#generateTitle(child, [{ type: 'text', text: event.prompt }]);
  }

  /** 子会话又被报出：重新订阅；`closed` / `error` 时恢复（C5）。 */
  #reattachChild(child: SessionRuntime): void {
    if (!child.attachment) {
      try {
        this.#attach(child);
      } catch (error) {
        this.#onError(error);
        return;
      }
    }
    const { state } = this.#snapshot(child).session;
    if (state === 'closed' || state === 'error') {
      this.#write(child, [
        { type: 'session.resumed', source: 'host', payload: {} },
        stateChanged(state, 'idle', 'resumed'),
      ]);
    }
  }

  /**
   * 子 agent 晚到的信息：新的兜底标题（标题仍是兜底的才换）、昵称与角色（只在父会话的摘要里）；`closed` 是父 agent 关掉了
   * 它（C4）。
   */
  #subagentUpdated(parent: SessionRuntime, event: SubagentUpdatedEvent): void {
    const record = this.#storage.sessions.getByEngineSessionId(
      this.#engine,
      event.childEngineSessionId,
    );
    if (record === undefined || record.parentSessionId !== parent.id) {
      this.#onError(
        new Error(`会话 ${parent.id} 没有引擎会话为 ${event.childEngineSessionId} 的子会话`),
      );
      return;
    }
    const child = this.#runtime(record.id as SessionId);
    if (event.title !== undefined) {
      const title = makeTitle([{ type: 'text', text: event.title }]);
      const { session } = this.#snapshot(child);
      if (title !== '' && session.titleSource === 'first_prompt' && session.title !== title) {
        this.#write(child, [
          {
            type: 'session.title_changed',
            source: 'host',
            payload: { title, source: 'first_prompt' },
          },
        ]);
      }
    }
    if (event.nickname !== undefined || event.role !== undefined) {
      this.#mirror(child.id, parent.id, {
        ...(event.nickname !== undefined && { nickname: event.nickname }),
        ...(event.role !== undefined && { role: event.role }),
      });
    }
    if (event.closed) this.#closeChild(child);
  }

  /**
   * 父 agent 关掉了子会话（C4）：回合进行中时先结掉（未决审批 `session_closed`、未收尾工具 `unknown`、回合 `cancelled`），
   * 再转 `closed`。不断开订阅：父 agent 可能又用到它（C5）；引擎随后报的这个回合的结算没有回合可对，丢弃。
   */
  #closeChild(child: SessionRuntime): void {
    const snapshot = this.#snapshot(child);
    let { state } = snapshot.session;
    const { activeTurn } = snapshot.session;
    if (state === 'closed') return;
    const inputs: AppendInput[] = [];
    if (activeTurn) {
      inputs.push(
        ...resolveAll(snapshot.pendingApprovals, 'cancelled', { reason: 'session_closed' }),
        ...cancelQuestions(snapshot, 'session_closed'),
      );
      if (state === 'awaiting_approval') {
        inputs.push(stateChanged('awaiting_approval', 'running', 'approvals_settled'));
        state = 'running';
      }
      inputs.push(
        ...finishTurn(
          activeTurn.turnId,
          child.turn?.openTools ?? [],
          'cancelled',
          durationSince(activeTurn.startedAt),
        ),
        stateChanged(state, 'idle', 'turn_finished'),
      );
      state = 'idle';
    }
    inputs.push(stateChanged(state, 'closed', 'closed'));
    this.#write(child, inputs);
  }

  /**
   * 会话的目标变了（0.35.0）：与快照里的不同才写 `session.goal_changed`（引擎恢复会话时会再报一次当前的目标）。子会话没有目标。
   */
  #goalUpdated(runtime: SessionRuntime, goal: EngineGoal | null): void {
    if (runtime.parentId !== undefined) return;
    const next = goal === null ? undefined : toSessionGoal(goal);
    if (isDeepStrictEqual(this.#snapshot(runtime).session.goal, next)) return;
    this.#write(runtime, [
      { type: 'session.goal_changed', source: 'engine', payload: { goal: next ?? null } },
    ]);
  }

  /**
   * 普通会话的回合由引擎开始（0.35.0，目标进行中、会话空闲时引擎自己接着做）：会话 `idle` 时写 `turn.started`（带 `trigger`，没有
   * `user.message`）并转 `running`，不起标题。Host 这时已经开了自己的回合（消息交给引擎的路上引擎开了回合，引擎把消息并进了它）
   * 时丢掉，之后的事件归 Host 的回合。
   */
  #engineMainTurnStarted(runtime: SessionRuntime, event: TurnStartedEvent): void {
    if (runtime.turn) return;
    const { state } = this.#snapshot(runtime).session;
    if (state !== 'idle') {
      this.#onError(new Error(`会话 ${runtime.id} 是 ${state}，丢弃引擎开始的回合`));
      return;
    }
    const turnId = newId('trn');
    this.#write(runtime, [
      {
        type: 'turn.started',
        source: 'host',
        payload: { turnId, ...(event.trigger !== undefined && { trigger: event.trigger }) },
      },
      stateChanged('idle', 'running', 'turn_started'),
    ]);
    runtime.turn = {
      turnId,
      streams: new Map(),
      openTools: new Set(),
      tools: new Map(),
      finished: deferred(),
      addedWhileCancelling: new Set(),
    };
    void this.#execution?.prepare(runtime.id, turnId).catch(this.#onError);
    // 回合前的快照（0.20.0）：引擎已经开始了，尽快打；不会抛错。
    const checkpointCwd = this.#checkpointCwd(runtime);
    if (checkpointCwd !== undefined) {
      void this.#checkpoints?.beforeTurn(runtime.id, checkpointCwd, turnId);
    }
  }

  /** 子会话的回合由引擎开始（C2）：`closed` / `error` 时先恢复（C5），再 `turn.started`（带输入）并转 `running`。 */
  #engineTurnStarted(child: SessionRuntime, event: TurnStartedEvent): void {
    if (child.parentId === undefined) {
      this.#engineMainTurnStarted(child, event);
      return;
    }
    if (child.turn) {
      this.#onError(
        new Error(`子会话 ${child.id} 的回合 ${child.turn.turnId} 尚未结束，丢弃引擎开始的回合`),
      );
      return;
    }
    const { state } = this.#snapshot(child).session;
    const inputs: AppendInput[] = [];
    if (state === 'closed' || state === 'error') {
      inputs.push(
        { type: 'session.resumed', source: 'host', payload: {} },
        stateChanged(state, 'idle', 'resumed'),
      );
    } else if (state !== 'idle') {
      this.#onError(new Error(`子会话 ${child.id} 是 ${state}，丢弃引擎开始的回合`));
      return;
    }
    const turnId = newId('trn');
    const input = event.input?.filter((part) => part.text !== '');
    inputs.push(
      {
        type: 'turn.started',
        source: 'host',
        payload: { turnId, ...(input !== undefined && input.length > 0 && { input }) },
      },
      stateChanged('idle', 'running', 'turn_started'),
    );
    this.#write(child, inputs);
    child.turn = {
      turnId,
      streams: new Map(),
      openTools: new Set(),
      tools: new Map(),
      finished: deferred(),
      addedWhileCancelling: new Set(),
    };
  }

  /**
   * 子会话的摘要变了就在父会话的流里写 `subagent.updated`（完整摘要）。父会话还没有这个子会话的摘要（`subagent.started`
   * 写下之前）时不写。`meta` 是适配器晚报的昵称与角色。
   */
  #mirror(
    childId: SessionId,
    parentId: SessionId | undefined,
    meta: Pick<SubagentSummary, 'nickname' | 'role'> = {},
  ): void {
    if (parentId === undefined || this.#disposed) return;
    const previous = this.#events
      .snapshot(parentId)
      ?.subagents?.find((summary) => summary.sessionId === childId);
    if (previous === undefined) return;
    const next = this.#summary(childId, { ...previous, ...meta });
    if (isDeepStrictEqual(next, previous)) return;
    this.#events.appendMany(parentId, [
      { type: 'subagent.updated', source: 'host', payload: { subagent: next } },
    ]);
  }

  /**
   * 建议开出来的会话回合结束（0.16.0，domain-model §3.11）：建议还是 `started`（这是它开始之后第一个结束的回合）时，在提出
   * 建议的会话里写 `task.reported`，并在那个会话的引擎会话挂着时补一条说明（`injectNote`）。失败只记下，不影响这个会话。
   */
  #reportTask(runtime: SessionRuntime, turnId: TurnId, outcome: TurnOutcome): void {
    try {
      const origin = this.#storage.sessions.get(runtime.id)?.origin;
      if (origin?.kind !== 'suggested_task' || origin.taskId === undefined) return;
      const parentId = origin.sessionId as SessionId;
      const taskId = origin.taskId as TaskId;
      const task = this.#events.suggestedTask(parentId, taskId);
      if (task?.status !== 'started' || task.sessionId !== runtime.id) return;
      const summary = this.#lastAnswer(runtime.id, turnId);
      this.#events.append(parentId, {
        type: 'task.reported',
        source: 'host',
        payload: {
          taskId,
          sessionId: runtime.id,
          outcome,
          ...(summary !== undefined && { summary }),
        },
      });
      // 交给提出建议的会话的回报笔记与续上它，和别的子会话一起走应用级工具的回报（AppTools 的 `#noteTurn`）。
    } catch (error) {
      this.#onError(error);
    }
  }

  /**
   * 往会话的引擎上下文里补一段说明，不开回合（回报笔记，AppTools）：引擎会话挂着、适配器支持 `injectNote` 时补进去并返回 true，
   * 否则 false（调用方另想办法带过去）。
   */
  async injectNote(sessionId: SessionId, text: string): Promise<boolean> {
    const runtime = this.#runtimes.get(sessionId);
    if (!runtime?.attachment || runtime.attachment.detached || !this.#adapter.injectNote)
      return false;
    await this.#adapter.injectNote(runtime.engineSessionId, text);
    return true;
  }

  /** 一个回合最后一段回答的前 `TASK_SUMMARY_MAX_LENGTH` 字；没有回答时 `undefined`。 */
  #lastAnswer(sessionId: SessionId, turnId: TurnId): string | undefined {
    let text: string | undefined;
    for (const event of this.#events.readTypes(sessionId, ['assistant.message'], { turnId })) {
      if (event.type === 'assistant.message' && event.payload.turnId === turnId) {
        text = event.payload.text;
      }
    }
    const trimmed = text?.trim();
    if (!trimmed) return undefined;
    return trimmed.length > TASK_SUMMARY_MAX_LENGTH
      ? `${trimmed.slice(0, TASK_SUMMARY_MAX_LENGTH)}…`
      : trimmed;
  }

  /** 子会话的摘要：标题、模型、状态、起止时间与未决审批取自子会话的快照，其余取 `base`。 */
  #summary(
    childId: SessionId,
    base: Pick<SubagentSummary, 'parentToolCallId' | 'parentTurnId' | 'nickname' | 'role'>,
  ): SubagentSummary {
    const snapshot = this.#events.snapshot(childId);
    if (!snapshot) throw new Error(`会话 ${childId} 不存在`);
    const { session, pendingApprovals } = snapshot;
    const info = session.subagent;
    return {
      sessionId: childId,
      parentToolCallId: base.parentToolCallId,
      ...(base.parentTurnId !== undefined && { parentTurnId: base.parentTurnId }),
      title: session.title,
      modelId: session.modelId,
      ...(session.reasoningEffort !== undefined && { reasoningEffort: session.reasoningEffort }),
      ...(base.nickname !== undefined && { nickname: base.nickname }),
      ...(base.role !== undefined && { role: base.role }),
      status: info?.status ?? 'running',
      ...(info?.status === 'running' &&
        session.state !== 'idle' && {
          currentActivity: subagentActivity(this.#runtimes.get(childId)?.turn),
        }),
      startedAt: info?.startedAt ?? session.createdAt,
      ...(info?.endedAt !== undefined && { endedAt: info.endedAt }),
      pendingApprovals,
    };
  }

  /**
   * 父会话被取消或关闭时级联取消子会话（domain-model §4.5：Codex 取消父回合时不动子 agent，ADR-0005 决策 6.1 要求取消
   * 父回合即取消它）：每个活动中的子会话（递归）排进它自己的命令队列按 #5 取消，等它们都结算。
   */
  async #cancelChildren(
    parent: SessionRuntime,
    reason: 'turn_cancelled' | 'host_shutdown',
  ): Promise<void> {
    const children = this.#storage.sessions.list({
      parentSessionId: parent.id,
      includeRemovedWorkspaces: true,
    });
    await Promise.all(
      children.map(async (record) => {
        const child = this.#runtime(record.id as SessionId);
        await Promise.all([
          this.#serial(child, () => this.#cancelTurn(child, reason)),
          this.#cancelChildren(child, reason),
        ]);
      }),
    );
  }

  /** 子会话由父 agent 驱动，客户端的 send、cancel、close、resume 都不接受（domain-model §3.3.1）。 */
  /**
   * 请求里的权限模式（0.11.0）：引擎声明了 `permissionModes` 时返回它（省略时是 `on_request`，写进会话）；引擎不支持时只
   * 接受省略或 `on_request`，返回 undefined（会话不带这个字段）。引擎不支持的值回 `INVALID_PARAMS`。
   */
  /**
   * 快速模式（0.148.0）：Provider 的这个模型 `supportsFast` 时才可能打开，没要（`undefined`）时取模型的 `fastByDefault`；别的模型、
   * 不认识的模型一律标准速度，不报错。
   */
  #fastFor(providerId: string, modelId: string, requested: boolean | undefined): boolean {
    const models = (this.#storage.providers.get(providerId)?.models ?? []) as ProviderModel[];
    const model = models.find((candidate) => candidate.id === modelId);
    if (model?.supportsFast !== true) return false;
    return requested ?? model.fastByDefault === true;
  }

  #permissionMode(requested: PermissionMode | undefined): PermissionMode | undefined {
    const supported = this.#adapter.permissionModes;
    const mode = requested ?? DEFAULT_PERMISSION_MODE;
    if (supported === undefined && mode === DEFAULT_PERMISSION_MODE) return undefined;
    if (supported?.includes(mode)) return mode;
    const message = `this host engine does not support permission mode ${mode}`;
    throw new HostError('INVALID_PARAMS', message, {
      issues: [{ path: ['permissionMode'], message }],
    });
  }

  #assertNotChild(runtime: SessionRuntime): void {
    if (runtime.parentId === undefined) return;
    throw new HostError(
      'INVALID_STATE',
      'session is a sub-agent session; it is driven by its parent agent',
      { state: this.#snapshot(runtime).session.state, parentSessionId: runtime.parentId },
    );
  }

  /**
   * 回合结算（#6、#7、#8）：回合失败先写 `engine.error`（`fatal: false`）；仍未决的审批结为
   * `cancelled`；未收尾的工具补 `unknown`；`turn.finished`；回到 `idle`。取消期间的失败记为
   * `cancelled`。
   */
  #turnEnded(
    runtime: SessionRuntime,
    turn: TurnRuntime,
    engineOutcome: TurnOutcome,
    engineStopReason?: string,
    engineError?: EngineErrorInfo & { code?: number; usageLimit?: UsageLimit },
  ): void {
    const snapshot = this.#snapshot(runtime);
    let state = snapshot.session.state;
    // 重试超过时限、Host 停下的回合（`#retryExpired`）：取消结束的记为失败，带停下的原因。
    const expired = engineOutcome !== 'completed' ? turn.retryExpired : undefined;
    const outcome: TurnOutcome = expired !== undefined ? 'failed' : engineOutcome;
    const error = engineError ?? expired;
    const inputs: AppendInput[] = [];
    if (error) {
      inputs.push({
        type: 'engine.error',
        source: 'engine',
        payload: { ...presentEngineError(error), turnId: turn.turnId, fatal: false },
      });
    }
    // 适配器本应先发 approval.cancelled（turn_ended）；没发的话由 Host 结掉。
    inputs.push(
      ...resolveAll(snapshot.pendingApprovals, 'cancelled', { reason: 'turn_cancelled' }),
      ...cancelQuestions(snapshot, 'turn_cancelled'),
    );
    if (state === 'awaiting_approval') {
      inputs.push(stateChanged('awaiting_approval', 'running', 'approvals_settled'));
      state = 'running';
    }
    const finalOutcome =
      outcome === 'failed' && state === 'cancelling' && expired === undefined
        ? 'cancelled'
        : outcome;
    inputs.push(
      ...finishTurn(
        turn.turnId,
        turn.openTools,
        finalOutcome,
        this.#turnDuration(runtime),
        expired !== undefined ? undefined : engineStopReason,
        finalOutcome === 'cancelled' || finalOutcome === 'interrupted'
          ? turn.continuation
          : undefined,
        turn.forkPoint === undefined
          ? undefined
          : { engineSessionId: runtime.engineSessionId, messageId: turn.forkPoint },
      ),
      stateChanged(state, 'idle', 'turn_finished'),
      // 待发消息（domain-model §4.6）：没插进去的插话改为排队；回合没完成就暂停（取消过程中加入的除外）。
      ...settlePendings(snapshot, (pending) =>
        finalOutcome === 'completed' || turn.addedWhileCancelling.has(pending.id)
          ? 'waiting'
          : 'held',
      ),
      // 暂停是等用户看过自己排的消息；别的会话、Host 发来的没人会去看，之后的回合完成（不是停下的）就放行。
      ...(finalOutcome === 'completed' && state !== 'cancelling'
        ? releaseUnattended(snapshot)
        : []),
    );
    // 回合因用量上限失败时默认就排上额度恢复后自动继续（卡片上的勾选默认勾着，用户可以取消）；自动继续的回合又碰到上限（0.119.0，
    // 重置时刻估早了、或另一个窗口也用完了）时同样接着等。只排知道下一次重置、还在一天之内的；已经过去的重置时刻不排，免得每
    // 30 秒发一次。子会话由父 agent 驱动，只读的会话发不了消息，都不排。
    const resetsAt = error?.usageLimit?.resetsAt;
    const now = this.#now();
    const resumeAt =
      runtime.parentId === undefined &&
      snapshot.session.readOnly === undefined &&
      finalOutcome === 'failed' &&
      resetsAt !== undefined &&
      Date.parse(resetsAt) > now
        ? resumeAtFor(resetsAt, now, this.#autoContinue?.delayMs)
        : undefined;
    const settings = this.#routing?.();
    const decision =
      settings?.enabled === true &&
      finalOutcome === 'failed' &&
      error?.usageLimit !== undefined &&
      this.#canRoute(runtime, snapshot.session)
        ? decideRouting({
            settings,
            providers: this.#storage.providers.list(),
            account: (providerId) => this.#autoContinue?.account?.(providerId),
            from: { providerId: snapshot.session.providerId, modelId: snapshot.session.modelId },
            turnId: turn.turnId,
            previous: this.#events.routingState(runtime.id),
            now,
          })
        : undefined;
    if (decision !== undefined) {
      inputs.push({ type: 'routing.decided', source: 'host', payload: decision });
    }
    if (resumeAt !== undefined && decision?.to == null) {
      inputs.push(autoContinueEvent(turn.turnId, resumeAt));
    }
    this.#write(runtime, inputs);
    if (decision?.to != null) this.#scheduleRouting(runtime);
    // 还有等待中的排队消息：随后发出第一条，排在命令队列里。
    if (this.#snapshot(runtime).pendingMessages?.some((pending) => pending.status === 'waiting')) {
      void this.#scheduleDispatch(runtime);
    }
    if (finalOutcome === 'completed' && turn.command === undefined && !turn.compacted) {
      const window = this.#idleWindow(runtime);
      if (window !== undefined) {
        const { providerId, modelId } = this.#snapshot(runtime).session;
        runtime.idleCompaction = { providerId, modelId, expiresAt: window.end };
        this.#idleCompactionTimers.set(runtime.id, new Date(window.start).toISOString());
      }
    }
  }

  #idleWindow(runtime: SessionRuntime): ReturnType<typeof idleCompactionWindow> {
    if (
      this.#shuttingDown ||
      this.#disposed ||
      runtime.parentId !== undefined ||
      runtime.attachment === undefined ||
      this.#record(runtime).side ||
      this.#idleCompaction === undefined
    )
      return undefined;
    const snapshot = this.#snapshot(runtime);
    if (
      this.#storage.providers.get(snapshot.session.providerId)?.kind !== 'claude' ||
      !this.#idleCompaction.enabled(snapshot.session.providerId) ||
      this.#idleCompaction.hasBackgroundWork?.(runtime.id) ||
      this.#adapter.canIdleCompact?.(runtime.engineSessionId) === false ||
      this.#adapter.compact === undefined ||
      this.#adapter.supports?.(runtime.engineSessionId, 'compact') === false
    )
      return undefined;
    return idleCompactionWindow(snapshot, Date.now());
  }

  // ── 额度恢复后自动继续（0.119.0）──────────────────────────────────────

  /**
   * `session.setAutoContinue`：打开时会话要空闲，`turnId` 是最后一个回合、因用量上限失败、知道额度恢复的时刻且在一天之内（引擎没报
   * 时刻的再从账号的用量里找一次），之后没有换过来源；否则 `INVALID_STATE`。关掉总是可以（没开着时什么都不写）。
   */
  async setAutoContinue(
    params: MethodParams<'session.setAutoContinue'>,
  ): Promise<MethodResult<'session.setAutoContinue'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    return this.#serial(runtime, async () => {
      const { session } = this.#snapshot(runtime);
      if (!params.enabled) {
        if (session.autoContinue?.turnId === params.turnId) {
          this.#write(runtime, [autoContinueEvent(params.turnId, null)]);
        }
        return { session: this.#snapshot(runtime).session };
      }
      // 回合结束时已经默认排上了：不再写一遍。
      if (session.autoContinue?.turnId === params.turnId) return { session };
      const limited = this.#events.usageLimited(runtime.id);
      if (limited?.turnId !== params.turnId) {
        throw new HostError(
          'INVALID_STATE',
          `turn ${params.turnId} is not the last turn of the session or did not hit a usage limit`,
          { state: session.state },
        );
      }
      if (session.state !== 'idle' || session.readOnly !== undefined) {
        throw new HostError('INVALID_STATE', `session ${runtime.id} is ${session.state}`, {
          state: session.state,
          ...(session.readOnly !== undefined && { readOnly: session.readOnly }),
        });
      }
      // 之后换了来源：额度是原来那个账号的，等它重置没有意义。
      if (session.providerId !== limited.providerId) {
        throw new HostError(
          'INVALID_STATE',
          `the session moved from ${limited.providerId} to ${session.providerId} after the usage limit`,
          { state: session.state },
        );
      }
      const limit = completeUsageLimit(
        limited.limit,
        this.#autoContinue?.account?.(session.providerId),
      );
      const resumeAt = resumeAtFor(limit.resetsAt, this.#now(), this.#autoContinue?.delayMs);
      if (resumeAt === undefined) {
        throw new HostError(
          'INVALID_STATE',
          limit.resetsAt === undefined
            ? 'the usage limit has no known reset time'
            : `the usage limit resets at ${limit.resetsAt}, more than a day away`,
          { state: session.state },
        );
      }
      this.#write(runtime, [autoContinueEvent(params.turnId, resumeAt)]);
      return { session: this.#snapshot(runtime).session };
    });
  }

  /**
   * `session.continueWithModel`（0.143.0）：额度用完的回合换模型继续。先在会话的命令队列里核对 `turnId` 是最后一个、因用量上限失败的
   * 回合，会话空闲不只读，并取消排着的自动继续；再照 `session.configure` 换模型（别的来源时接力，错误同它）；最后替用户发
   * `SWITCH_CONTINUE_PROMPT`（`from.usageLimit`，同额度恢复后自动继续）。比的是碰到上限的那个回合用的来源与模型：都一样时
   * `INVALID_PARAMS`；会话已经在输入框换成了选的模型时不再换，直接继续。
   */
  async continueWithModel(
    params: MethodParams<'session.continueWithModel'>,
    sentBy: ClientIdentity,
  ): Promise<MethodResult<'session.continueWithModel'>> {
    return this.#continueWithModel(params, sentBy);
  }

  async #continueWithModel(
    params: MethodParams<'session.continueWithModel'>,
    sentBy: ClientIdentity,
    routing?: RoutingDecision,
  ): Promise<MethodResult<'session.continueWithModel'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    const assertLimited = () => {
      if (routing !== undefined) this.#assertRouting(runtime, routing);
      const { session } = this.#snapshot(runtime);
      const limited = this.#events.usageLimited(runtime.id);
      if (limited?.turnId !== params.turnId) {
        throw new HostError(
          'INVALID_STATE',
          `turn ${params.turnId} is not the last turn of the session or did not hit a usage limit`,
          { state: session.state },
        );
      }
      if (session.state !== 'idle' || session.readOnly !== undefined) {
        throw new HostError('INVALID_STATE', `session ${runtime.id} is ${session.state}`, {
          state: session.state,
          ...(session.readOnly !== undefined && { readOnly: session.readOnly }),
        });
      }
      return { session, limited };
    };
    const { providerId, modelId, current } = await this.#serial(runtime, async () => {
      const { session, limited } = assertLimited();
      const providerId = params.providerId ?? session.providerId;
      const modelId =
        params.modelId ??
        (providerId === session.providerId
          ? session.modelId
          : this.#storage.providers.get(providerId)?.defaultModelId);
      if (providerId === limited.providerId && modelId === limited.modelId) {
        const message = `turn ${params.turnId} already used ${providerId} / ${limited.modelId}`;
        throw new HostError('INVALID_PARAMS', message, {
          issues: [{ path: ['modelId'], message }],
        });
      }
      if (session.autoContinue !== undefined) {
        this.#write(runtime, [autoContinueEvent(session.autoContinue.turnId, null)]);
      }
      // 输入框里已经换成了这个模型（额度卡片还在）：不再换，直接继续。
      const current = providerId === session.providerId && modelId === session.modelId;
      return { providerId, modelId: params.modelId, current };
    });
    if (!current) {
      await this.#configure(
        {
          sessionId: params.sessionId,
          ...(providerId !== this.#snapshot(runtime).session.providerId && { providerId }),
          ...(modelId !== undefined && { modelId }),
          ...(params.reasoningEffort !== undefined && { reasoningEffort: params.reasoningEffort }),
        },
        routing,
      );
    }
    return this.#serial(runtime, async () => {
      assertLimited();
      const { turnId } = await this.#startTurn(runtime, {
        content: [{ type: 'text', text: SWITCH_CONTINUE_PROMPT }],
        sentBy,
        from: { sessionId: runtime.id, kind: 'report', usageLimit: { turnId: params.turnId } },
      });
      return { session: this.#snapshot(runtime).session, turnId };
    });
  }

  /** 启动对账之后，账号池与 Provider 桥接就绪时再完成排着的路由。 */
  resumePendingRouting(): void {
    for (const sessionId of this.#routingRecovery) this.#scheduleRouting(this.#runtime(sessionId));
    this.#routingRecovery.clear();
  }

  #canRoute(runtime: SessionRuntime, session: Session): boolean {
    return (
      runtime.parentId === undefined &&
      session.readOnly === undefined &&
      !this.#record(runtime).side
    );
  }

  #assertRouting(runtime: SessionRuntime, decision: RoutingDecision): void {
    const snapshot = this.#snapshot(runtime);
    const { session } = snapshot;
    const pending = this.#events.routingState(runtime.id)?.pending;
    if (
      this.#shuttingDown ||
      this.#disposed ||
      this.#routing?.()?.enabled !== true ||
      !this.#canRoute(runtime, session) ||
      session.state !== 'idle' ||
      pending?.turnId !== decision.turnId ||
      pending.attempt !== decision.attempt ||
      pending.at !== decision.at ||
      ![decision.from.providerId, decision.to?.providerId].includes(session.providerId) ||
      (snapshot.pendingMessages ?? []).some((message) => message.status !== 'held') ||
      snapshot.pendingApprovals.length > 0 ||
      (snapshot.pendingQuestions?.length ?? 0) > 0
    ) {
      throw new HostError('INVALID_STATE', 'routing decision is no longer pending', {
        state: session.state,
      });
    }
  }

  #scheduleRouting(runtime: SessionRuntime): void {
    // 不在引擎事件的命令队列里等待 configure：它也要进入同一个队列。
    void Promise.resolve()
      .then(async () => {
        if (this.#shuttingDown || this.#disposed || this.#routing?.()?.enabled !== true) return;
        const decision = this.#events.routingState(runtime.id)?.pending;
        if (decision?.to == null) return;
        const target = decision.to;
        try {
          await this.#continueWithModel(
            {
              sessionId: runtime.id,
              turnId: decision.turnId,
              ...decision.to,
            },
            this.#autoContinue?.identity ?? AUTO_CONTINUE_IDENTITY,
            decision,
          );
        } catch (error) {
          if (this.#shuttingDown || this.#disposed || this.#routing?.()?.enabled !== true) return;
          await this.#serial(runtime, async () => {
            const pending = this.#events.routingState(runtime.id)?.pending;
            if (pending?.turnId !== decision.turnId || pending.attempt !== decision.attempt) return;
            const { session } = this.#snapshot(runtime);
            const limited = this.#events.usageLimited(runtime.id);
            const resetsAt = limited?.limit.resetsAt;
            const now = this.#now();
            const resumeAt =
              session.state === 'idle' &&
              session.readOnly === undefined &&
              session.providerId === limited?.providerId &&
              resetsAt !== undefined &&
              Date.parse(resetsAt) > now
                ? resumeAtFor(resetsAt, now, this.#autoContinue?.delayMs)
                : undefined;
            this.#write(runtime, [
              {
                type: 'routing.decided',
                source: 'host',
                payload: {
                  ...decision,
                  to: null,
                  skipped: [
                    ...decision.skipped,
                    { providerId: target.providerId, reason: 'switch_failed' },
                  ],
                  at: new Date(now).toISOString(),
                },
              },
              ...(resumeAt === undefined ? [] : [autoContinueEvent(decision.turnId, resumeAt)]),
            ]);
          });
          this.#onWarning('usage-limit routing could not continue', {
            sessionId: runtime.id,
            error,
          });
        }
      })
      .catch(this.#onError);
  }

  continueAfterRestart(): void {
    for (const [sessionId, turnId] of this.#restartContinuations) {
      void this.retryTurn(
        { sessionId, turnId },
        this.#autoContinue?.identity ?? AUTO_CONTINUE_IDENTITY,
      ).catch((error: unknown) =>
        this.#onWarning('could not continue an interrupted session', {
          sessionId,
          error: errorText(error),
        }),
      );
    }
    this.#restartContinuations.clear();
  }

  async retryTurn(
    params: MethodParams<'session.retryTurn'>,
    sentBy: ClientIdentity,
  ): Promise<MethodResult<'session.retryTurn'>> {
    this.#assertOpen();
    const runtime = this.#runtime(params.sessionId);
    this.#assertNotChild(runtime);
    const before = this.#snapshot(runtime).session;
    if (
      before.state === 'error' &&
      !before.readOnly &&
      before.interruptedTurn?.turnId === params.turnId
    ) {
      await this.resume(params.sessionId);
    }
    return this.#serial(runtime, async () => {
      const snapshot = this.#snapshot(runtime);
      if (
        snapshot.session.state !== 'idle' ||
        snapshot.session.readOnly !== undefined ||
        (this.#events.retryableTurnId(runtime.id) !== params.turnId &&
          snapshot.session.interruptedTurn?.turnId !== params.turnId)
      ) {
        throw new HostError('INVALID_STATE', 'turn is no longer available for retry', {
          state: snapshot.session.state,
        });
      }
      return this.#startTurn(runtime, {
        content: [{ type: 'text', text: 'Please continue from where you left off.' }],
        sentBy,
        from: { sessionId: runtime.id, kind: 'report', retry: { turnId: params.turnId } },
        ...(snapshot.session.collaborationMode === 'plan' && { collaborationMode: 'plan' }),
      });
    });
  }

  /**
   * 到了发继续消息的时刻：仍排着同一个回合、会话空闲、没有待审批 / 待回答 / 等待中的待发消息时，以 `from.usageLimit` 替用户发
   * `AUTO_CONTINUE_PROMPT`（引擎看到的就是这句，不包信封）。不能发（有人在用、出错、只读）时关掉，不再等。失败的回合里排的消息
   * 都已暂停，不挡：继续的回合完成后别的会话、Host 发来的照常放行，用户自己的仍等用户继续。
   */
  #autoContinueDue(sessionId: SessionId): void {
    if (this.#shuttingDown || this.#disposed) return;
    let runtime: SessionRuntime;
    try {
      runtime = this.#runtime(sessionId);
    } catch {
      return;
    }
    this.#serial(runtime, async () => {
      if (this.#shuttingDown || this.#disposed) return;
      const snapshot = this.#snapshot(runtime);
      const pending = snapshot.session.autoContinue;
      if (pending === undefined) return;
      const { session } = snapshot;
      const limited = this.#events.usageLimited(runtime.id);
      const blocked =
        // 排上之后换了来源（换来源时会取消，这里兜住之前排上的）：不用新来源替用户发。
        (limited !== undefined && limited.providerId !== session.providerId) ||
        session.state !== 'idle' ||
        session.readOnly !== undefined ||
        (snapshot.pendingMessages ?? []).some((pending) => pending.status !== 'held') ||
        snapshot.pendingApprovals.length > 0 ||
        (snapshot.pendingQuestions?.length ?? 0) > 0;
      if (blocked) {
        this.#write(runtime, [autoContinueEvent(pending.turnId, null)]);
        return;
      }
      try {
        if (!runtime.attachment) await this.#autoResume(runtime);
        assertSendable(this.#snapshot(runtime));
        await this.#startTurn(runtime, {
          content: [{ type: 'text', text: AUTO_CONTINUE_PROMPT }],
          sentBy: this.#autoContinue?.identity ?? AUTO_CONTINUE_IDENTITY,
          from: { sessionId: runtime.id, kind: 'report', usageLimit: { turnId: pending.turnId } },
        });
      } catch (error) {
        if (this.#snapshot(runtime).session.autoContinue !== undefined) {
          this.#write(runtime, [autoContinueEvent(pending.turnId, null)]);
        }
        if (!isHostError(error)) throw error;
        this.#onWarning('auto-continue could not start a turn', { sessionId, error });
      }
    }).catch(this.#onError);
  }

  #now(): number {
    return this.#autoContinue?.now?.() ?? Date.now();
  }

  /**
   * 引擎不可用（#10）：进程退出、适配器调用失败、事件流中断。断开订阅；会话已是 `error` / `closed`
   * 时只断开；进程退出时（意外退出，或适配器为 Provider 配置、确认不了的取消重启），没有待运行目标、子任务、未决审批
   * 与提问的空闲会话也只断开，下次发送等要用引擎的命令自动恢复，不写错误与未读事件。
   * 否则未决审批结为 `cancelled`（`engine_exited`）、有回合时补齐工具并以 `interrupted`
   * 结束、写 `engine.error`（`fatal: true`），转 `error`。不是进程退出时，再尽力让引擎停下可能还在
   * 跑的回合。
   */
  #engineFailed(
    runtime: SessionRuntime,
    info: EngineErrorInfo,
    options: { exited?: boolean } = {},
  ): void {
    this.#detach(runtime);
    const snapshot = this.#snapshot(runtime);
    const { state, activeTurn, goal, subagent } = snapshot.session;
    if (state === 'error' || state === 'closed') return;
    if (
      options.exited &&
      state === 'idle' &&
      goal?.status !== 'active' &&
      subagent?.status !== 'running' &&
      snapshot.pendingApprovals.length === 0 &&
      blockingQuestions(snapshot).length === 0
    ) {
      return;
    }
    const inputs = [
      ...resolveAll(snapshot.pendingApprovals, 'cancelled', { reason: 'engine_exited' }),
      ...cancelQuestions(snapshot, 'engine_exited'),
    ];
    if (activeTurn) {
      inputs.push(
        ...finishTurn(
          activeTurn.turnId,
          runtime.turn?.openTools ?? [],
          'interrupted',
          durationSince(activeTurn.startedAt),
          undefined,
          canContinueInterrupted(snapshot.session) &&
            (runtime.turn?.continuation || (options.exited && state !== 'cancelling'))
            ? 'manual'
            : undefined,
        ),
      );
    }
    inputs.push(
      engineError(info, true, activeTurn?.turnId),
      stateChanged(state, 'error', 'engine_exited'),
      ...settlePendings(snapshot, () => 'held'),
    );
    this.#write(runtime, inputs);
    if (!options.exited) this.#adapter.cancel(runtime.engineSessionId).catch(() => {});
  }

  // ── 工具 ─────────────────────────────────────────────────────────

  /**
   * 写一批事件，并同步内存里的回合与审批映射：`turn.finished` 清掉进行中的回合，`approval.resolved`
   * 去掉 requestId 映射（之后引擎再报这个审批就忽略）。`dispose` 之后不再写。
   */
  #write(
    runtime: SessionRuntime,
    inputs: readonly AppendInput[],
    options?: Parameters<EventStore['appendMany']>[2],
  ) {
    // 不用 #assertOpen：shutdown() 期间取消回合、处理引擎事件仍要写。
    if (this.#disposed) throw new HostError('HOST_SHUTTING_DOWN', 'host is shutting down');
    const reportTo = runtime.turn?.reportTo;
    const finished = reportTo && inputs.find((input) => input.type === 'turn.finished');
    if (reportTo && finished) {
      const previous = options?.inTransaction;
      options = {
        inTransaction: (events) => {
          previous?.(events);
          this.#storage.sessionReports.add(
            reportTo,
            runtime.id,
            finished.payload.turnId,
            finished.payload.outcome,
          );
        },
      };
    }
    const events = this.#events.appendMany(runtime.id, inputs, options);
    for (const event of events) {
      if (
        PROMPT_SUGGESTION_VOIDING_EVENTS.has(event.type) ||
        event.type === 'session.configured' ||
        event.type === 'session.handoff' ||
        event.type === 'session.state_changed'
      ) {
        this.#idleCompactionTimers.clear(runtime.id);
        runtime.idleCompaction = undefined;
      }
      if (PROMPT_SUGGESTION_VOIDING_EVENTS.has(event.type)) this.#voidSuggestion(runtime);
      // 额度恢复后自动继续（0.119.0）：排上、关掉；任何新的回合都让它作废。
      if (event.type === 'session.auto_continue') {
        if (event.payload.resumeAt === null) this.#autoContinueTimers.clear(runtime.id);
        else this.#autoContinueTimers.set(runtime.id, event.payload.resumeAt);
      } else if (event.type === 'turn.started') {
        this.#autoContinueTimers.clear(runtime.id);
      }
      if (event.type === 'turn.finished') {
        this.#execution?.finish(runtime.id, event.payload.turnId);
        // 回合没有回答就结束（出错、取消）：这个会话不计。
        this.#startup?.drop(runtime.id);
        const turn = runtime.turn;
        if (turn?.turnId === event.payload.turnId) {
          runtime.turn = undefined;
          if (turn.retry !== undefined) clearTimeout(turn.retry.timer);
          turn.retry = undefined;
          turn.finished.resolve();
        }
        this.#reportTask(runtime, event.payload.turnId, event.payload.outcome);
        const onTurnFinished = this.#onTurnFinished;
        if (onTurnFinished !== undefined) {
          const info = {
            sessionId: runtime.id,
            turnId: event.payload.turnId,
            outcome: event.payload.outcome,
          };
          queueMicrotask(() => {
            try {
              onTurnFinished(info);
            } catch (error) {
              this.#onError(error);
            }
          });
        }
        const checkpointCwd = this.#checkpointCwd(runtime);
        if (checkpointCwd !== undefined) {
          this.#checkpoints?.afterTurn(runtime.id, checkpointCwd, event.payload.turnId);
        }
        if (event.payload.outcome === 'completed') {
          const { turnId } = event.payload;
          queueMicrotask(() => this.#suggest(runtime, turnId));
          const titleRetry = runtime.titleRetry;
          if (titleRetry !== undefined) {
            runtime.titleRetry = undefined;
            if (this.#snapshot(runtime).session.titleSource === 'first_prompt') {
              queueMicrotask(() => this.#generateTitle(runtime, titleRetry, true));
            }
          }
        }
        if (event.payload.outcome === 'completed' || event.payload.outcome === 'failed') {
          const { turnId } = event.payload;
          queueMicrotask(() => this.#checkInsight(runtime, turnId));
        }
      } else if (event.type === 'approval.resolved') {
        this.#clearApprovalTimer(event.payload.approvalId);
        const requestId = runtime.requestIds.get(event.payload.approvalId);
        if (requestId !== undefined) {
          const approval = this.#approvalRecord(event.payload.approvalId);
          const approved =
            event.payload.status === 'approved' &&
            event.payload.resolution.reason === 'user' &&
            event.payload.resolution.decidedBy !== undefined;
          this.#appTools?.resolved?.(runtime.id, approval.toolCallId, approved);
          this.#appApprovals.get(requestId)?.(approved);
          this.#appApprovals.delete(requestId);
          runtime.requestIds.delete(event.payload.approvalId);
          runtime.approvalIds.delete(requestId);
          runtime.proposedRules.delete(event.payload.approvalId);
          runtime.messageOptions.delete(event.payload.approvalId);
        }
      } else if (event.type === 'question.resolved') {
        this.#clearQuestionTimer(event.payload.questionId);
        const requestId = runtime.questionRequests.get(event.payload.questionId);
        if (requestId !== undefined) {
          runtime.questionRequests.delete(event.payload.questionId);
          runtime.questionIds.delete(requestId);
        }
      }
    }
    // 子会话的标题、状态、审批变了：父会话的摘要跟着变。
    if (runtime.parentId !== undefined) this.#mirror(runtime.id, runtime.parentId);
    return events;
  }

  /** 排在该会话上一个命令之后执行。 */
  #serial<T>(runtime: SessionRuntime, command: () => Promise<T>): Promise<T> {
    runtime.commands += 1;
    runtime.lastActiveAt = Date.now();
    const result = runtime.tail.then(command);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    runtime.tail = tail;
    void tail.then(() => {
      runtime.commands -= 1;
      runtime.lastActiveAt = Date.now();
      if (this.#disposed || runtime.tail !== tail) return;
      for (const [id, held] of this.#runtimes) {
        if (this.#runtimes.size <= 32) break;
        if (
          held.commands ||
          held.attachment ||
          held.turn ||
          held.holds ||
          held.held.length ||
          held.suggestion ||
          held.titleRetry ||
          held.idleCompaction
        )
          continue;
        if (held.approvalIds.size || held.questionIds.size) continue;
        if (this.#storage.sessions.get(id)?.state === 'closed') this.#runtimes.delete(id);
      }
    });
    return result;
  }

  /** 会话的内存状态；会话不存在或所属工作区已移除时抛 `notFound`。 */
  #runtime(
    sessionId: SessionId,
    notFound: 'SESSION_NOT_FOUND' | 'APPROVAL_NOT_FOUND' = 'SESSION_NOT_FOUND',
  ): SessionRuntime {
    const record = this.#storage.sessions.get(sessionId);
    const workspace = record && this.#storage.workspaces.get(record.workspaceId);
    if (!record || !workspace || workspace.removedAt !== undefined) {
      throw notFound === 'SESSION_NOT_FOUND'
        ? new HostError('SESSION_NOT_FOUND', `session ${sessionId} not found`)
        : new HostError('APPROVAL_NOT_FOUND', `approval of session ${sessionId} not found`);
    }
    let runtime = this.#runtimes.get(sessionId);
    if (!runtime) {
      runtime = {
        id: sessionId,
        engineSessionId: record.engineSessionId,
        ...(record.parentSessionId !== undefined && {
          parentId: record.parentSessionId as SessionId,
        }),
        tail: Promise.resolve(),
        commands: 0,
        lastActiveAt: Date.now(),
        holds: 0,
        held: [],
        approvalIds: new Map(),
        requestIds: new Map(),
        proposedRules: new Map(),
        messageOptions: new Map(),
        questionIds: new Map(),
        questionRequests: new Map(),
      };
      this.#runtimes.set(sessionId, runtime);
    }
    return runtime;
  }

  #record(runtime: SessionRuntime): SessionRecord {
    const record = this.#storage.sessions.get(runtime.id);
    if (!record) throw new Error(`会话 ${runtime.id} 不存在`);
    return record;
  }

  #snapshot(runtime: SessionRuntime): SessionSnapshot {
    const snapshot = this.#events.snapshot(runtime.id);
    // 0.43.0：会话可能在排着的命令之前被删掉。
    if (!snapshot) throw new HostError('SESSION_NOT_FOUND', `session ${runtime.id} not found`);
    return snapshot;
  }

  #approvalRecord(approvalId: ApprovalId): ApprovalRecord {
    const record = this.#storage.approvals.get(approvalId);
    if (!record) throw new HostError('APPROVAL_NOT_FOUND', `approval ${approvalId} not found`);
    return record;
  }

  #turnDuration(runtime: SessionRuntime): number {
    const activeTurn = this.#snapshot(runtime).session.activeTurn;
    return activeTurn ? durationSince(activeTurn.startedAt) : 0;
  }

  /** 启动对账用：从事件里找出回合中已开始、未结束的工具调用。 */
  #openToolsFromEvents(sessionId: SessionId, turnId: TurnId): Set<string> {
    const open = new Set<string>();
    for (const event of this.#events.readTypes(sessionId, ['tool.started', 'tool.finished'], {
      turnId,
      omitToolOutput: true,
    })) {
      if (event.type === 'tool.started' && event.payload.turnId === turnId) {
        open.add(event.payload.toolCallId);
      } else if (event.type === 'tool.finished' && event.payload.turnId === turnId) {
        open.delete(event.payload.toolCallId);
      }
    }
    return open;
  }

  #assertOpen(): void {
    if (this.#shuttingDown || this.#disposed) {
      throw new HostError('HOST_SHUTTING_DOWN', 'host is shutting down');
    }
  }
}

// ── 事件构造 ─────────────────────────────────────────────────────────

function stateChanged(
  from: SessionState,
  to: SessionState,
  reason: StateChangeReason,
  continuation?: 'manual' | 'on_restart',
): AppendInput {
  return {
    type: 'session.state_changed',
    source: 'host',
    payload: { from, to, reason, ...(continuation && { continuation }) },
  };
}

function resolved(
  approvalId: ApprovalId,
  status: ResolvedApprovalStatus,
  resolution: ApprovalResolution,
): AppendInput {
  return { type: 'approval.resolved', source: 'host', payload: { approvalId, status, resolution } };
}

function resolveAll(
  pending: readonly ApprovalRequest[],
  status: ResolvedApprovalStatus,
  resolution: ApprovalResolution,
): AppendInput[] {
  return pending.map((approval) => resolved(approval.id, status, resolution));
}

function questionResolved(
  questionId: QuestionId,
  status: 'answered' | 'cancelled',
  resolution: QuestionResolution,
): AppendInput {
  return { type: 'question.resolved', source: 'host', payload: { questionId, status, resolution } };
}

function toAnswerRecord(
  question: QuestionRequest,
  answers: Record<string, string[]>,
): QuestionResolution['answers'] {
  const secrets = new Set(question.questions.filter((item) => item.secret).map((item) => item.id));
  return Object.fromEntries(
    Object.entries(answers).map(([id, list]) => [
      id,
      { answers: secrets.has(id) && list.length > 0 ? [REDACTED] : list },
    ]),
  );
}

/** 标签末尾的“(Recommended)”“（推荐）”一类标记：Claude 与 Codex 的提问工具都让模型这样标出推荐的选项。 */
const RECOMMENDED_LABEL = /[(（]\s*(?:recommended|推荐|建议)\s*[)）]\s*$/i;

/** 推荐的选项（0.72.0）：引擎给的、标签标了推荐的，或第一个；没有选项时没有。 */
export function defaultOptionOf(question: UserQuestion): string | undefined {
  const labels = question.options.map((option) => option.label);
  if (question.defaultOption !== undefined && labels.includes(question.defaultOption)) {
    return question.defaultOption;
  }
  return labels.find((label) => RECOMMENDED_LABEL.test(label)) ?? labels[0];
}

/**
 * 未答的问题随回合、会话、引擎或 Host 一起取消（原因同审批）。不挂起回合的提问（0.156.0）不随回合与引擎：回答是一条用户消息，
 * 回合结束、取消或引擎退出后照样能发；只随会话关闭与 Host 重启取消。
 */
function cancelQuestions(
  snapshot: SessionSnapshot,
  reason: QuestionResolution['reason'],
): AppendInput[] {
  const withAsync = reason === 'session_closed' || reason === 'host_restarted';
  return (snapshot.pendingQuestions ?? [])
    .filter((question) => withAsync || question.async !== true)
    .map((question) => questionResolved(question.id, 'cancelled', { reason }));
}

/** 挂着回合、等回答才接着做的提问（不含 0.156.0 的不挂起回合的提问）。 */
function blockingQuestions(snapshot: SessionSnapshot): QuestionRequest[] {
  return (snapshot.pendingQuestions ?? []).filter((question) => question.async !== true);
}

/**
 * 核对回答：问题要在这一组里；单选的最多一个回答；不允许“其他”的回答只能是选项的 `label`。没回答的问题当作跳过（空数组）。
 */
function checkAnswers(
  question: QuestionRequest,
  answers: Record<string, { answers: string[] }>,
): Record<string, string[]> {
  const issues: { path: (string | number)[]; message: string }[] = [];
  const result: Record<string, string[]> = {};
  for (const [id, answer] of Object.entries(answers)) {
    const item = question.questions.find((candidate) => candidate.id === id);
    if (!item) {
      issues.push({ path: ['answers', id], message: `question ${id} is not in this request` });
      continue;
    }
    // 异步回答会作为普通用户消息持久化，没有直达引擎的私密回复通道。
    if (question.async && item.secret && answer.answers.length > 0) {
      issues.push({ path: ['answers', id, 'answers'], message: 'async answers cannot be secret' });
    }
    if (!item.multiSelect && answer.answers.length > 1) {
      issues.push({ path: ['answers', id, 'answers'], message: 'single-select question' });
    }
    if (!item.allowOther) {
      const labels = new Set(item.options.map((option) => option.label));
      answer.answers.forEach((value, index) => {
        if (!labels.has(value)) {
          issues.push({
            path: ['answers', id, 'answers', index],
            message: 'not one of the options',
          });
        }
      });
    }
    result[id] = answer.answers;
  }
  if (issues.length > 0) throw new HostError('INVALID_PARAMS', 'invalid answers', { issues });
  for (const item of question.questions) result[item.id] ??= [];
  return result;
}

/** Host 替用户发继续消息时的身份（没给 `autoContinue.identity` 时）。 */
const AUTO_CONTINUE_IDENTITY: ClientIdentity = {
  deviceId: 'wevir-host',
  clientId: 'wevir-auto-continue',
  clientKind: 'desktop',
};

function autoContinueEvent(turnId: TurnId, resumeAt: string | null): AppendInput {
  return { type: 'session.auto_continue', source: 'host', payload: { turnId, resumeAt } };
}

function positiveInt(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= 1;
}

function canContinueInterrupted(session: Session): boolean {
  return !session.parentSessionId && !session.readOnly;
}

function canAutoContinueInterrupted(snapshot: SessionSnapshot, turn: TurnRuntime): boolean {
  return (
    canContinueInterrupted(snapshot.session) &&
    !snapshot.session.channel &&
    !snapshot.session.automation &&
    !turn.command &&
    snapshot.session.state === 'running' &&
    !snapshot.pendingApprovals.length &&
    !snapshot.pendingQuestions?.length
  );
}

function engineError(
  info: EngineErrorInfo & { code?: number },
  fatal: boolean,
  turnId?: TurnId,
): AppendInput {
  return {
    type: 'engine.error',
    source: 'host',
    payload: { ...presentEngineError(info), fatal, ...(turnId !== undefined && { turnId }) },
  };
}

const REQUEST_TOO_LARGE =
  /^\s*(?:(?:unexpected status|API Error|HTTP(?: status)?|Error|status)\s*:?\s*413\b|(?:413\s+)?(?:Payload|Content|Request Entity) Too Large\b)/i;

function presentEngineError(info: EngineErrorInfo & { code?: number; usageLimit?: UsageLimit }) {
  if (
    (info.category === 'provider' || info.category === 'unknown') &&
    (info.code === 413 ||
      ((info.code === undefined || info.code < 0) && REQUEST_TOO_LARGE.test(info.message)))
  ) {
    return {
      category: 'provider' as const,
      code: 413,
      message:
        '请求体超过模型服务限制（HTTP 413）。缩短消息、移除大附件，或新建会话以减少历史上下文。',
    };
  }
  return info;
}

function resumedEvent(engine: EngineSession): AppendInput {
  return {
    type: 'session.resumed',
    source: 'host',
    payload: engine.engineVersion === undefined ? {} : { engineVersion: engine.engineVersion },
  };
}

/**
 * 引擎报 `session_lost` 时的 `session.read_only`。已经因同一原因只读的不再重复写。写在会话转入 `error` 之后，
 * 或会话已是 `error` / `closed` 时。
 */
function readOnlyInputs(snapshot: SessionSnapshot, error: unknown): AppendInput[] {
  if (!isAdapterError(error, 'session_lost') || error.lostReason === undefined) return [];
  const reason = READ_ONLY_REASONS[error.lostReason];
  if (snapshot.session.readOnly?.reason === reason) return [];
  return [
    {
      type: 'session.read_only',
      source: 'host',
      payload: { reason, message: error.message },
    },
  ];
}

function pendingUpdated(pending: PendingMessage): AppendInput {
  return { type: 'pending.updated', source: 'host', payload: { pending } };
}

/**
 * 回合结束或会话出错、关闭、Host 重启时的待发消息（domain-model §4.6）：等待中的插话（交出去还没插进去）改为排队
 * （`turn_ended`）；每条等待中的按 `status` 留在等待或暂停。没有变化的不写。
 */
function settlePendings(
  snapshot: SessionSnapshot,
  status: (pending: PendingMessage) => 'waiting' | 'held',
): AppendInput[] {
  const now = isoNow();
  return (snapshot.pendingMessages ?? []).flatMap((pending) => {
    if (pending.status !== 'waiting') return [];
    const next: PendingMessage = { ...pending, status: status(pending) };
    if (pending.delivery === 'steer') {
      next.delivery = 'queue';
      next.fallback = { reason: 'turn_ended' };
    }
    if (isDeepStrictEqual(next, pending)) return [];
    return [pendingUpdated({ ...next, updatedAt: now })];
  });
}

/**
 * 回合完成时放行暂停的、不是用户发的待发消息（T3 的 releaseUnattendedHolds）：带 `from` 的（别的会话的消息与回报、后台进程的
 * 通知、钩子、助理的唤醒与转帖）转回等待。引用第二意见与提问的回答（0.156.0）是用户的操作，与用户自己发的一样仍等用户继续。
 */
function releaseUnattended(snapshot: SessionSnapshot): AppendInput[] {
  const now = isoNow();
  return (snapshot.pendingMessages ?? [])
    .filter(
      (pending) =>
        pending.status === 'held' &&
        pending.from !== undefined &&
        pending.from.opinion === undefined &&
        pending.from.question === undefined,
    )
    .map((pending) => pendingUpdated({ ...pending, status: 'waiting', updatedAt: now }));
}

function isTerminalPending(pending: PendingMessage): boolean {
  return TERMINAL_PENDING_STATUSES.includes(pending.status);
}

function notEditable(pending: PendingMessage): HostError<'PENDING_NOT_EDITABLE'> {
  return new HostError(
    'PENDING_NOT_EDITABLE',
    pending.status === 'waiting' && pending.delivery === 'steer'
      ? 'the steer has been handed to the engine and cannot be changed'
      : `pending message is ${pending.status}`,
    { pendingId: pending.id, status: pending.status, delivery: pending.delivery },
  );
}

/** 结束回合：未收尾的工具补 `tool.finished`（`unknown`，domain-model §6.4），再 `turn.finished`。 */
function finishTurn(
  turnId: TurnId,
  openTools: Iterable<string>,
  outcome: TurnOutcome,
  durationMs: number,
  engineStopReason?: string,
  continuation?: 'manual' | 'on_restart',
  engineRef?: FinishedSessionTurn['engineRef'],
): AppendInput[] {
  const inputs: AppendInput[] = [...openTools].map((toolCallId) => ({
    type: 'tool.finished',
    source: 'host',
    payload: { turnId, toolCallId, status: 'unknown' },
  }));
  inputs.push({
    type: 'turn.finished',
    source: 'host',
    payload: {
      turnId,
      outcome,
      durationMs,
      ...(engineStopReason !== undefined && { engineStopReason }),
      ...(continuation && { continuation }),
      ...(engineRef !== undefined && { engineRef }),
    },
  });
  return inputs;
}

// ── 小工具 ───────────────────────────────────────────────────────────

/** 引擎的目标 → 协议的 `SessionGoal`（0.35.0）。 */
function toSessionGoal(goal: EngineGoal): SessionGoal {
  return {
    objective: goal.objective,
    status: goal.status,
    ...(goal.tokenBudget !== undefined && { tokenBudget: goal.tokenBudget }),
    tokensUsed: goal.tokensUsed,
    timeUsedSeconds: goal.timeUsedSeconds,
    updatedAt: goal.updatedAt,
  };
}

function assertSendable(snapshot: SessionSnapshot): void {
  const { state, activeTurn } = snapshot.session;
  if (ACTIVE_STATES.includes(state)) {
    throw new HostError('SESSION_BUSY', 'session is busy', {
      state,
      ...(activeTurn !== undefined && { activeTurn }),
    });
  }
  const { readOnly } = snapshot.session;
  if (readOnly !== undefined) {
    throw new HostError(
      'INVALID_STATE',
      `session is read-only (${readOnly.reason}): its engine session cannot be resumed; start a new session from its history`,
      { state, readOnly },
    );
  }
  if (state !== 'idle') {
    throw new HostError('INVALID_STATE', `session is ${state}; resume it first`, { state });
  }
}

/** 已结算的审批：按 `timeout` 过期的回 `APPROVAL_EXPIRED`（0.105.0），其余回 `ALREADY_DECIDED`。 */
function settled(approval: ApprovalRecord): HostError<'ALREADY_DECIDED' | 'APPROVAL_EXPIRED'> {
  if (approval.status === 'expired' && approval.resolution?.reason === 'timeout') {
    return new HostError('APPROVAL_EXPIRED', 'approval expired', {
      approvalId: approval.id as ApprovalId,
      resolution: approval.resolution as ApprovalResolution,
      ...(approval.resolvedAt !== undefined && { resolvedAt: approval.resolvedAt }),
    });
  }
  return alreadyDecided(approval);
}

function alreadyDecided(approval: ApprovalRecord): HostError<'ALREADY_DECIDED'> {
  return new HostError('ALREADY_DECIDED', 'approval already decided', {
    approvalId: approval.id as ApprovalId,
    status: approval.status as ResolvedApprovalStatus,
    resolution: approval.resolution as ApprovalResolution,
    ...(approval.resolvedAt !== undefined && { resolvedAt: approval.resolvedAt }),
  });
}

/** `task.reported` 的 `summary` 最多多少字（domain-model §3.11）。 */
const TASK_SUMMARY_MAX_LENGTH = 2000;
const TASK_TITLE_MAX_LENGTH = 200;
const TASK_PROMPT_MAX_LENGTH = 8000;

/** 引擎报的建议 → `SuggestedTask`：分配 ID，去掉标题或说明为空的，超长的截断。 */
function suggestedTasks(
  tasks: ReadonlyArray<{ title: string; prompt: string; reason?: string }>,
  toolCallId: string,
  turnId: TurnId,
): SuggestedTask[] {
  return tasks.flatMap((task) => {
    const title = task.title.trim().slice(0, TASK_TITLE_MAX_LENGTH);
    const prompt = task.prompt.trim().slice(0, TASK_PROMPT_MAX_LENGTH);
    if (title === '' || prompt === '') return [];
    const reason = task.reason?.trim();
    return [
      {
        id: newId('tsk'),
        title,
        prompt,
        ...(reason && { reason }),
        toolCallId,
        turnId,
        status: 'suggested' as const,
      },
    ];
  });
}

/** 撤销 / 重做的说明里引用用户消息的字数上限。 */
const UNDO_NOTE_PROMPT_MAX_LENGTH = 300;

/**
 * 撤销或重做之后补进引擎上下文的说明（`injectNote`，0.51.0）：引擎的历史里还有这个回合，要告诉模型它的文件改动现在是什么状态。
 * 文件没能还原（`files.status` 是 `unavailable`）时明说，让模型别当作已还原。
 */
export function undoRedoNote(
  kind: 'undo' | 'redo',
  prompt: string | undefined,
  files: FilesRestore,
): string {
  const turn =
    prompt === undefined ? 'one of your earlier turns' : `your earlier turn for "${prompt}"`;
  const count = files.fileCount ?? 0;
  const lines: string[] = [];
  if (kind === 'undo') {
    lines.push(`The user undid ${turn}. Treat that turn as if it had not happened.`);
    if (files.status === 'restored') {
      lines.push(
        `Its file changes were reverted automatically (${count} file${count === 1 ? '' : 's'}); the working directory is back to how it was before that turn.`,
      );
    } else if (files.status === 'unchanged') {
      lines.push(
        'The working directory already matched its state before that turn, so nothing needed reverting.',
      );
    } else {
      lines.push(
        'Its file changes could NOT be reverted automatically; check the files before relying on them.',
      );
    }
  } else {
    lines.push(`The user redid ${turn}, which they had undone before. It counts again.`);
    if (files.status === 'restored') {
      lines.push(
        `Its file changes were restored (${count} file${count === 1 ? '' : 's'}); the working directory is back to how it was after that turn.`,
      );
    } else if (files.status === 'unchanged') {
      lines.push('The working directory already matched its state after that turn.');
    } else {
      lines.push(
        'Its file changes could NOT be restored automatically; check the files before relying on them.',
      );
    }
  }
  return lines.join('\n\n');
}

function invalidOption(approvalId: ApprovalId, optionId: string): HostError<'INVALID_PARAMS'> {
  return new HostError('INVALID_PARAMS', `option ${optionId} is not offered by ${approvalId}`, {
    issues: [{ path: ['optionId'], message: `not one of the approval's options: ${optionId}` }],
  });
}

/** 工作区目录必须还在（domain-model §3.1：目录被移动或删除后建会话会失败）。 */
/** 规则记下档案版本（0.85.0）；没有规则或没有版本时原样返回。 */
function withProfileVersion<P extends RulePlan | undefined>(
  plan: P,
  version: ProfileVersionRef | undefined,
): P {
  if (plan === undefined || version === undefined) return plan;
  return { ...plan, rules: { ...plan.rules, profileVersion: version } };
}

async function assertDirectory(path: string): Promise<void> {
  let reason: 'not_found' | 'not_directory' | 'not_accessible' | undefined;
  try {
    if (!(await stat(path)).isDirectory()) reason = 'not_directory';
  } catch (error) {
    reason = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not_found' : 'not_accessible';
  }
  if (reason) {
    throw new HostError('WORKSPACE_PATH_INVALID', `workspace path is unusable: ${path}`, {
      path,
      reason,
    });
  }
}

/** `<worktreesDir>/<会话 ID>` 里下一个 worktree 的序号（目录名开头的 `<序号>-`）。 */
function nextWorktreeIndex(dir: string): number {
  let max = 0;
  try {
    for (const name of readdirSync(dir)) {
      const index = Number(/^(\d+)-/.exec(name)?.[1] ?? 0);
      if (index > max) max = index;
    }
  } catch {
    // 目录还没有。
  }
  return max + 1;
}

/** 移动之后补给引擎的说明（0.81.0）：之前的对话里的路径是旧目录的。 */
function moveNote(moved: SessionMove): string {
  const where =
    moved.to === 'worktree'
      ? `a new git worktree${moved.branch !== undefined ? ` on branch ${moved.branch}` : ''}`
      : `the project folder${moved.branch !== undefined ? ` (now on branch ${moved.branch})` : ''}`;
  return (
    `Wevir moved this session from ${moved.from} to ${moved.cwd}, ${where}. ` +
    'Uncommitted changes moved with it and the old folder was reset to its last commit. ' +
    `Work in ${moved.cwd} from now on; paths under ${moved.from} earlier in this conversation now mean the same files under ${moved.cwd}.`
  );
}

function sessionConfig(record: SessionRecord): SessionConfig {
  const config: SessionConfig = {
    cwd: record.cwd,
    providerId: record.providerId,
    modelId: record.modelId,
  };
  if (record.reasoningEffort !== undefined) config.reasoningEffort = record.reasoningEffort;
  if (record.fast === true) config.fast = true;
  if (record.permissionMode !== undefined) {
    config.permissionMode = record.permissionMode as PermissionMode;
  }
  if (record.extraRoots !== undefined) config.additionalRoots = record.extraRoots;
  return config;
}

/** 适配器错误 → `engine.error` 的归类与原文。 */
function engineErrorInfo(
  error: unknown,
  fallback: EngineErrorCategory = 'unknown',
): EngineErrorInfo {
  const message = errorText(error);
  if (isAdapterError(error)) {
    switch (error.code) {
      case 'session_not_found':
      case 'session_closed':
      case 'session_unavailable':
      case 'session_lost':
        return { category: 'session_unavailable', message };
      case 'cancel_unconfirmed':
        return { category: 'cancel_unconfirmed', message };
      case 'missing_credentials':
        return { category: 'missing_credentials', message };
    }
  }
  return { category: fallback, message };
}

function exitInfo(event: Extract<AgentEvent, { type: 'engine.exited' }>): EngineErrorInfo {
  if (event.reason === 'config_changed') {
    return {
      category: 'engine_exited',
      message: 'engine restarted to apply provider changes; resume the session to continue',
    };
  }
  if (event.reason === 'cancel_unconfirmed') {
    return {
      category: 'engine_exited',
      message:
        'engine restarted because a cancellation could not be confirmed; resume the session to continue',
    };
  }
  const how = event.signal !== null ? `signal ${event.signal}` : `code ${event.exitCode}`;
  const tail = event.stderrTail ? `\n${event.stderrTail}` : '';
  return { category: 'engine_exited', message: `engine exited with ${how}${tail}` };
}

function invalidContent(path: Array<string | number>, message: string): HostError {
  return new HostError('INVALID_PARAMS', message, { issues: [{ path, message }] });
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 用角色开的会话的第一条消息（roles.ts 的 `roleBrief`）：标题只看任务正文，不看 Wevir 拼进去的角色说明。 */
function withoutRoleBrief(content: readonly UserContentPart[]): readonly UserContentPart[] {
  const [first, ...rest] = content;
  if (first?.type !== 'text') return content;
  const task = roleBriefTask(first.text);
  return task === undefined ? content : [{ ...first, text: task }, ...rest];
}

function makeTitle(content: readonly UserContentPart[]): string {
  // 粘贴的大段（0.90.0）不进截断的标题，除非整条消息只有粘贴的。
  const own = content.filter((part) => part.type === 'text' && part.pasted !== true);
  const text = (own.some((part) => part.type === 'text' && part.text.trim() !== '') ? own : content)
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(text).slice(0, TITLE_MAX_LENGTH).join('');
}

/**
 * 按规则替用户选的选项：只允许这一次的那种（ACP 的 `allow_once`、Codex 等的 `allow_accept`）；没有就不自动允许，不替用户选
 * “本会话都允许”“总是允许”这类会改变引擎自己记忆的选项。
 */
/** 消息里的文字（UserPromptSubmit 的 `prompt`）；图片写成 `[image]`。 */
function plainTextOf(content: readonly UserContentPart[]): string {
  return content
    .map((part) =>
      part.type === 'text' ? part.text : part.type === 'file' ? `[file: ${part.name}]` : '[image]',
    )
    .join('\n');
}

function allowOnceOption(
  options: readonly RuntimeApprovalOption[],
): RuntimeApprovalOption | undefined {
  return options.find((option) => option.kind === 'allow_once' || option.kind === 'allow_accept');
}

/** 工具的展示类型 → 引擎工具的类别（`#roleRefused`）；计划、子 agent、图片与不认识的不归哪一类。 */
const DISPLAY_TOOL_CLASSES: Readonly<Partial<Record<ToolDisplay['kind'], EngineToolClass>>> = {
  shell: 'shell',
  read: 'read',
  search: 'read',
  edit: 'edit',
  write: 'edit',
  fetch: 'web',
};

/** 只拒绝这一次的选项；没有时取不“总是拒绝”以外的拒绝类选项。 */
function rejectOnceOption(
  options: readonly RuntimeApprovalOption[],
): RuntimeApprovalOption | undefined {
  return (
    options.find((option) => option.kind === 'reject_once') ??
    options.find((option) => option.kind.startsWith('reject') && !option.kind.includes('always'))
  );
}

function approvalDetail(tool: ToolInfo, event: ApprovalRequestedEvent): ApprovalDetail {
  const detail: ApprovalDetail = { toolName: tool.toolName, display: tool.display };
  if (event.reason !== undefined) detail.reason = event.reason;
  if (event.fullAccessOverride !== undefined) detail.fullAccessOverride = event.fullAccessOverride;
  const { input } = tool;
  if (input === undefined) return detail;
  detail.input = input;
  if (input !== null && typeof input === 'object') {
    const { justification, sandbox_permissions: sandboxPermissions } = input as Record<
      string,
      unknown
    >;
    if (typeof justification === 'string') detail.justification = justification;
    if (typeof sandboxPermissions === 'string') detail.sandboxPermissions = sandboxPermissions;
  }
  return detail;
}

function streamOf(turn: TurnRuntime, attemptId: string): StreamId {
  let streamId = turn.streams.get(attemptId);
  if (!streamId) {
    streamId = newId('stm');
    turn.streams.set(attemptId, streamId);
  }
  return streamId;
}

/** 引擎的增量块引用换成 StreamId；对不上的（没见过的 attempt）丢掉。 */
function blockRefs(turn: TurnRuntime, refs: readonly DeltaBlockRef[]): StreamBlockRef[] {
  const result: StreamBlockRef[] = [];
  for (const ref of refs) {
    const streamId = turn.streams.get(ref.attemptId);
    if (streamId) result.push({ streamId, blockIndex: ref.blockIndex });
  }
  return result;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** 在 `deadline`（`Date.now()` 毫秒）之前等到 `promise` 的结果，超时为 `'timeout'`。 */
async function settleBy<T>(promise: Promise<T>, deadline: number): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()));
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function never(): Promise<never> {
  return new Promise(() => {});
}

function durationSince(startedAt: string): number {
  return Math.max(0, Date.now() - Date.parse(startedAt));
}

function isoNow(): string {
  return new Date().toISOString();
}

/** 环境会话准备好的目录（#prepareEnvironment）。 */
/** `SessionManager.create` 的 `opinion`（0.75.0）。 */
/** Agent 分出自己时 `fork` 的附加参数（`agentFork`）。 */
export interface AgentForkOptions {
  /** 开它的会话：记成 `origin: { kind: 'agent' }`，`Session.openedBy` 由它来。 */
  openedBy?: SessionId;
  /** 在新开的 worktree 里，不带被分会话的环境与额外目录。 */
  worktree?: boolean;
  /** 换掉抄来的权限模式（调用方保证不比被分的会话宽）。 */
  permissionMode?: PermissionMode;
}

export interface OpinionSessionOptions {
  of: SessionOpinionOf;
  /** 原会话目录（realpath）、它当时的 HEAD 与工作树的树散列（`checkpoints.ts` 的 `workingTreeHash`）。 */
  snapshot: { from: string; head: string; tree: string };
}

/** 和另一个会话同一个目录（`create` 的 `sameDirectoryAs`）：不新开、也不收回它的 worktree。 */
function sharedDirectory(record: SessionRecord): PreparedEnvironment {
  return {
    ...(record.environmentId !== undefined && {
      environmentId: record.environmentId as EnvironmentId,
    }),
    cwd: record.cwd,
    extraRoots: [...(record.extraRoots ?? [])],
    worktrees: [],
    undo: async () => {},
  };
}

interface PreparedEnvironment {
  environmentId?: EnvironmentId;
  cwd: string;
  extraRoots: string[];
  worktrees: SessionWorktree[];
  /** 会话没建成时撤回已建的 worktree。 */
  undo: () => Promise<void>;
}
