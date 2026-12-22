// codex-app-server 协议里本包用到的子集，手写（不整批拷贝生成的类型）。每个类型注明它对应的生成文件，路径相对
// upstream/codex/codex-rs/app-server-protocol/schema/typescript/（锁定 rust-v0.179.0 = def35dc）。只写本包读写的
// 字段，其余字段按 `[key: string]: unknown` 不管；收到的消息不做 schema 校验，读之前自己检查要用的字段（mapping.ts）。
// 0.36.0 起 initialize 带 `experimentalApi: true`（ADR-0005 补记 16，结束未决事项 5），为的是协作模式（计划模式）：
// `turn/start` 的 `collaborationMode` 与 `item/plan/delta`。其余仍只用稳定面的字段，用到的实验字段逐个注明。升级时与新版本的
// schema diff（ADR-0005 决策 7）。
//
// 线上格式：stdio 上逐行 JSON，形状是 JSON-RPC 2.0 但不带 "jsonrpc" 字段（app-server-protocol/src/rpc.rs:1-2）。

/** RequestId.ts */
export type RequestId = string | number;

/** 客户端发出的请求（JSONRPCRequest，没有 "jsonrpc"）。 */
export interface RpcRequest {
  id: RequestId;
  method: string;
  params?: unknown;
}

/** 服务端回复（JSONRPCResponse / JSONRPCError）。 */
export interface RpcResponse {
  id: RequestId;
  result?: unknown;
  error?: RpcErrorBody;
}

export interface RpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}

/** v2/ModelProviderError.ts：JSON-RPC error.data 的结构化服务商错误。 */
export type ModelProviderError =
  | { type: 'modelProviderMismatch'; modelProvider: string; currentModelProvider: string }
  | { type: 'modelProviderNotConfigured'; modelProvider: string }
  | { type: 'modelProviderPolicyConflict'; modelProvider: string; requiredModelProvider: string };

/** 通知（JSONRPCNotification）：没有 id。 */
export interface RpcNotification {
  method: string;
  params?: unknown;
}

// ── 握手 ─────────────────────────────────────────────────────────────────────────────

/** ClientInfo.ts */
export interface ClientInfo {
  /** 会成为发给模型服务的 `originator` 请求头与 User-Agent 前缀；OpenAI 要求写应用自己的名字（codex-notes §2.1）。 */
  name: string;
  title: string | null;
  version: string;
}

/** InitializeCapabilities.ts（只写本包设的两个必填字段，其余可选字段不发）。 */
export interface InitializeCapabilities {
  experimentalApi: boolean;
  requestAttestation: boolean;
  requiredHumanApproval?: boolean;
}

/** InitializeParams.ts */
export interface InitializeParams {
  clientInfo: ClientInfo;
  capabilities: InitializeCapabilities | null;
}

/** InitializeResponse.ts */
export interface InitializeResponse {
  userAgent: string;
  codexHome: string;
  platformFamily: string;
  platformOs: string;
}

// ── Thread 与 Turn（v2/）────────────────────────────────────────────────────────────

/** v2/SandboxMode.ts */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** v2/AskForApproval.ts（只用字符串形式；`granular` 对象形式有实验字段）。 */
export type AskForApproval = 'untrusted' | 'on-request' | 'never';

/**
 * v2/ThreadStartParams.ts 的稳定字段里本包用到的。`config` 是按点分路径写的配置覆盖（与 `-c key=value` 相同），
 * 值是 JSON，Codex 转成 TOML 合并进这个 thread 的配置。
 */
export interface ThreadStartParams {
  model?: string | null;
  modelProvider?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  config?: Record<string, unknown> | null;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
  /** 不写 rollout、不进 `thread/list`：生成标题的临时 thread 用（终端界面 app/thread_title.rs 的做法）。 */
  ephemeral?: boolean | null;
}

/**
 * v2/ThreadResumeParams.ts 的稳定字段里本包用到的。按 `threadId` 从磁盘上的 rollout 恢复；thread 仍加载在进程里
 * 时重新订阅它（覆盖与当前设置不同的只在它空闲、没有订阅者时生效）。`excludeTurns`：不回放历史（Host 自己有）。
 */
export interface ThreadResumeParams {
  threadId: string;
  model?: string | null;
  modelProvider?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  config?: Record<string, unknown> | null;
  baseInstructions?: string | null;
  excludeTurns?: boolean;
}

/** v2/ThreadResumeResponse.ts（与 ThreadStartResponse 同样只读这几项）。 */
export type ThreadResumeResponse = ThreadStartResponse;

/**
 * v2/ThreadForkParams.ts 的稳定字段里本包用到的（支线会话，0.17.0）：按 `threadId` 分出新 thread，`lastTurnId` 只分到那个
 * 回合为止（不能是进行中的），`ephemeral` 不落盘，`excludeTurns` 不回放历史。
 */
export interface ThreadForkParams {
  threadId: string;
  lastTurnId?: string | null;
  model?: string | null;
  modelProvider?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  sandbox?: SandboxMode | null;
  config?: Record<string, unknown> | null;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
  ephemeral?: boolean;
  excludeTurns?: boolean;
}

/** v2/ThreadForkResponse.ts（与 ThreadStartResponse 同样只读这几项）。 */
export type ThreadForkResponse = ThreadStartResponse;

/** v2/ThreadTurnsListParams.ts（分支与撤回，0.38.0）：按回合翻 thread 的历史，默认从新到旧。 */
export interface ThreadTurnsListParams {
  threadId: string;
  cursor?: string | null;
  limit?: number | null;
  sortDirection?: 'asc' | 'desc' | null;
  itemsView?: 'notLoaded' | 'summary' | 'full' | null;
}

/** v2/ThreadTurnsListResponse.ts 里本包读的：每个回合的 ID 与状态。 */
export interface ThreadTurnsListResponse {
  data: Array<{ id: string; status: 'completed' | 'interrupted' | 'failed' | 'inProgress' }>;
  nextCursor?: string | null;
}

/**
 * v2/ThreadRevertParams.ts（撤回，0.38.0）：thread 的历史换成 `beforeTurnId` 之前的部分（不含它与之后的回合）。只对分页历史的
 * thread 有效（非临时 thread 默认如此），不改文件。
 */
export interface ThreadRevertParams {
  threadId: string;
  beforeTurnId: string;
}

/**
 * v2/Thread.ts（只读这几项；都是稳定字段，`canAcceptDirectInput` 等实验字段不读）。子 agent 的 thread 有
 * `parentThreadId`、`agentNickname`、`agentRole`（R4，codex-notes §2.4）。
 */
export interface Thread {
  id: string;
  parentThreadId?: string | null;
  agentNickname?: string | null;
  agentRole?: string | null;
  /** 界面给的 thread 名称（`thread/name/set`）。 */
  name?: string | null;
  [key: string]: unknown;
}

/** v2/ThreadReadParams.ts（`includeTurns` 不发：只要元数据）。 */
export interface ThreadReadParams {
  threadId: string;
}

/** v2/ThreadReadResponse.ts */
export interface ThreadReadResponse {
  thread: Thread;
}

/** v2/ThreadStartResponse.ts */
export interface ThreadStartResponse {
  thread: Thread;
  model: string;
  modelProvider: string;
  cwd: string;
  reasoningEffort: string | null;
  [key: string]: unknown;
}

/** v2/UserInput.ts 的 `text` 变体。 */
export interface TextUserInput {
  type: 'text';
  text: string;
  /** v2/TextElement.ts：界面定义的文本片段；Wevir 不用，发空数组。 */
  text_elements: never[];
}

/**
 * v2/UserInput.ts 的 `localImage` 变体（0.28.0）：Codex 读这个文件，按 `input_image`（data URL）交给模型；模型的
 * `input_modalities` 没有 image 时换成占位文字（core/src/context_manager/normalize.rs）。
 */
export interface LocalImageUserInput {
  type: 'localImage';
  path: string;
}

/** v2/UserInput.ts：音频可引用 URL 或后端文件 ID。 */
export type AudioUserInput = { type: 'audio' } & ({ url: string } | { fileId: string });

/** v2/UserInput.ts 的 wire 子集；Wevir 当前发送 text / localImage。 */
export type UserInput = TextUserInput | LocalImageUserInput | AudioUserInput;

/** v2/ApprovalsReviewer.ts：`auto_review` 由 Codex 的审查子 agent 用会话的模型判断（旧名 `guardian_subagent`）。 */
export type ApprovalsReviewer = 'user' | 'auto_review';

/** v2/SandboxPolicy.ts 里本包用到的三种（`type` 是判别字段；workspaceWrite 的其余字段取默认值）。 */
export type SandboxPolicy =
  | { type: 'dangerFullAccess' }
  /** `writableRoots`：cwd 之外还能写的目录（0.15.0 的环境会话，codex-event-mapping.md §4.8）。 */
  | { type: 'workspaceWrite'; writableRoots?: string[] }
  /** 角色关掉了改文件时（roles.ts）。 */
  | { type: 'readOnly'; networkAccess: boolean };

/** v2/TurnStartParams.ts 的稳定字段里本包用到的。 */
export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  /** 这个回合及之后的模型（会话中换模型，0.9.0）。 */
  model?: string | null;
  /** 这个回合及之后的推理强度（ReasoningEffort.ts）。 */
  effort?: string | null;
  /**
   * 这个回合及之后的速度档（快速模式 0.148.0）：目录里的档位 ID（`priority` 即 Fast）或 `default`（明确要标准速度，不用目录的默认档）。
   * null 清掉，用目录的默认；省略不改。
   */
  serviceTier?: string | null;
  /**
   * 这个回合及之后的审批策略（v2/AskForApproval.ts；字段是 `experimental(nested)`，只有 granular 一种要 experimentalApi，
   * 本包只用 `on-request` 与 `never`，权限模式 0.11.0）。
   */
  approvalPolicy?: AskForApproval | null;
  /** 这个回合及之后审批请求交给谁审（v2/ApprovalsReviewer.ts，稳定字段）。 */
  approvalsReviewer?: ApprovalsReviewer | null;
  /** 这个回合及之后的沙箱（v2/SandboxPolicy.ts，稳定字段）。 */
  sandboxPolicy?: SandboxPolicy | null;
  /** 约束最终助手消息的 JSON Schema（生成标题用）。 */
  outputSchema?: unknown;
  /**
   * 协作模式（CollaborationMode.ts，实验字段 `turn/start.collaborationMode`，0.36.0）：这个回合及之后的模式；优先于 `model`、
   * `effort`，所以 `settings` 里带同样的模型与档位。`developer_instructions` 为 null 时用 Codex 内置的模式说明。
   */
  collaborationMode?: CollaborationMode | null;
}

/** ModeKind.ts */
export type ModeKind = 'plan' | 'default';

/** CollaborationMode.ts 与 Settings.ts（字段是 snake_case）。 */
export interface CollaborationMode {
  mode: ModeKind;
  settings: {
    model: string;
    /** ReasoningEffort.ts；null 用模型的默认档位。 */
    reasoning_effort: string | null;
    /** null：这个模式的内置说明（collaboration-mode-templates/templates/）。 */
    developer_instructions: string | null;
  };
}

/** v2/TurnStatus.ts */
export type TurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

/** v2/TurnError.ts。`codexErrorInfo` 是 v2/CodexErrorInfo.ts 的字符串或对象，原样保留。 */
export interface TurnError {
  message: string;
  codexErrorInfo: unknown;
  additionalDetails: string | null;
  [key: string]: unknown;
}

/** v2/Turn.ts */
export interface Turn {
  id: string;
  /** 这串工作的第一个回合（子 agent 的回合指向派出它的父回合，codex-notes §2.4）。旧记录里可能为 null。 */
  rootTurnId?: string | null;
  status: TurnStatus;
  error: TurnError | null;
  [key: string]: unknown;
}

/** v2/TurnStartResponse.ts */
export interface TurnStartResponse {
  turn: Turn;
}

/**
 * v2/TurnSteerParams.ts 的稳定字段（R11，codex-event-mapping.md §4.5）。`responsesapiClientMetadata`、`additionalContext`
 * 是实验字段，不用。
 */
export interface TurnSteerParams {
  threadId: string;
  input: UserInput[];
  /** 必须是进行中的回合，否则 app-server 拒绝。 */
  expectedTurnId: string;
  /** 回填到这次输入的 userMessage item 的 `clientId`，据此认出插话进了回合。 */
  clientUserMessageId?: string | null;
}

/** v2/TurnSteerResponse.ts */
export interface TurnSteerResponse {
  turnId: string;
}

/**
 * v2/ThreadInjectItemsParams.ts（稳定；响应 v2/ThreadInjectItemsResponse.ts 是空对象）：往 thread 的历史里补 Responses API 的
 * 原始 item，不开新回合。
 */
export interface ThreadInjectItemsParams {
  threadId: string;
  items: unknown[];
}

/**
 * v2/ThreadCompactStartParams.ts（0.24.0，codex-event-mapping.md §4.9；响应 v2/ThreadCompactStartResponse.ts 是空对象）：立即压缩
 * thread 的上下文。app-server 自己开一个回合（`turn/started`），回合里一个 `contextCompaction` item。
 */
export interface ThreadCompactStartParams {
  threadId: string;
}

/** v2/ThreadGoalStatus.ts（0.35.0，codex-event-mapping.md §6.13）。 */
export type ThreadGoalStatus =
  | 'active'
  | 'paused'
  | 'blocked'
  | 'usageLimited'
  | 'budgetLimited'
  | 'complete';

/** v2/ThreadGoal.ts：时间都是秒。 */
export interface ThreadGoal {
  threadId: string;
  objective: string;
  status: ThreadGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

/** v2/ThreadUsage.ts：微单位整数在 JSON wire 上解码为 number。 */
export interface ThreadUsage {
  threadId: string;
  estimatedUsageCreditsMicros: number;
  estimatedUsageUsdMicros: number | null;
  nativeUsageUsdMicros?: number | null;
  groups: ThreadUsageBreakdownGroup[];
}

/** v2/ThreadUsageBreakdownGroup.ts */
export interface ThreadUsageBreakdownGroup {
  model: string | null;
  reasoningEffort: string | null;
  speed: string | null;
  estimatedUsageCreditsMicros: number;
  netNewInputTokens: number | null;
  cachedInputTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

/** v2/ThreadGoalMutationOrigin.ts：`user` 时 Codex 把这次改动作为用户的话记进模型的上下文。 */
export type ThreadGoalMutationOrigin = 'user' | 'automatic';

/** v2/ThreadGoalSetParams.ts（响应 v2/ThreadGoalSetResponse.ts 是 `{ goal }`）。没有目标时 `objective` 必填。 */
export interface ThreadGoalSetParams {
  threadId: string;
  origin?: ThreadGoalMutationOrigin | null;
  objective?: string | null;
  status?: ThreadGoalStatus | null;
  tokenBudget?: number | null;
}

/** v2/ThreadGoalSetResponse.ts */
export interface ThreadGoalSetResponse {
  goal: ThreadGoal;
}

/** v2/ThreadGoalClearParams.ts（响应 v2/ThreadGoalClearResponse.ts 是 `{ cleared }`）。 */
export interface ThreadGoalClearParams {
  threadId: string;
  origin?: ThreadGoalMutationOrigin | null;
}

/** v2/ThreadGoalClearResponse.ts */
export interface ThreadGoalClearResponse {
  cleared: boolean;
}

/** v2/ReviewTarget.ts */
export type ReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title: string | null }
  | { type: 'custom'; instructions: string };

/** v2/ReviewDelivery.ts：0.167.1 已移除 detached。 */
export type ReviewDelivery = 'inline';

/** v2/ReviewStartParams.ts：inline 在 thread 自己身上审查。 */
export interface ReviewStartParams {
  threadId: string;
  target: ReviewTarget;
  delivery?: ReviewDelivery | null;
}

/** v2/ReviewStartResponse.ts */
export interface ReviewStartResponse {
  turn: Turn;
  reviewThreadId: string;
}

/** v2/TurnInterruptParams.ts（响应 v2/TurnInterruptResponse.ts 是空对象）。 */
export interface TurnInterruptParams {
  threadId: string;
  turnId: string;
}

/**
 * v2/ThreadBackgroundTerminalsTerminateParams.ts（实验 API；响应 `{ terminated: boolean }`）：结束 thread 的一个
 * unified exec 进程，`processId` 即命令 item 的 `processId`。
 */
export interface ThreadBackgroundTerminalsTerminateParams {
  threadId: string;
  processId: string;
}

/** v2/ThreadBackgroundTerminalsListParams.ts（实验 API）：thread 里还在跑的 unified exec 进程，分页。 */
export interface ThreadBackgroundTerminalsListParams {
  threadId: string;
  cursor?: string | null;
  limit?: number | null;
}

/** v2/ThreadBackgroundTerminalsListResponse.ts：本包只看有没有。 */
export interface ThreadBackgroundTerminalsListResponse {
  data: Array<{ processId: string; command: string }>;
  nextCursor: string | null;
}

/** v2/ThreadDeleteParams.ts（0.43.0）：删掉 thread 与它派出的子 thread（rollout 与状态库），之后不能再 resume。 */
export interface ThreadDeleteParams {
  threadId: string;
}

/** v2/ThreadDeleteResponse.ts */
export type ThreadDeleteResponse = Record<string, never>;

/** v2/ThreadUnsubscribeParams.ts */
export interface ThreadUnsubscribeParams {
  threadId: string;
}

/** v2/ThreadUnsubscribeStatus.ts */
export type ThreadUnsubscribeStatus = 'notLoaded' | 'notSubscribed' | 'unsubscribed';

/** v2/ThreadUnsubscribeResponse.ts */
export interface ThreadUnsubscribeResponse {
  status: ThreadUnsubscribeStatus;
}

// ── Item（v2/ThreadItem.ts 的变体，只写映射用到的字段）────────────────────────────────

/** v2/ThreadItem.ts：wire 保持平铺；旧记录可能没有生命周期时间。 */
export interface ThreadItemTiming {
  startedAtMs?: number | null;
  completedAtMs?: number | null;
}

/** v2/CommandAction.ts */
export type CommandAction =
  | { type: 'read'; command: string; name: string; path: string }
  | { type: 'listFiles'; command: string; path: string | null }
  | { type: 'search'; command: string; query: string | null; path: string | null }
  | { type: 'unknown'; command: string };

/** v2/CommandExecutionStatus.ts、v2/PatchApplyStatus.ts（另有 McpToolCallStatus 等没有 declined 的）。 */
export type ItemStatus = 'inProgress' | 'completed' | 'failed' | 'declined' | 'interrupted';

/** v2/PatchChangeKind.ts */
export type PatchChangeKind =
  | { type: 'add' }
  | { type: 'delete' }
  | { type: 'update'; move_path: string | null };

/** v2/FileUpdateChange.ts */
export interface FileUpdateChange {
  path: string;
  kind: PatchChangeKind;
  diff: string;
}

/**
 * ThreadItem `agentMessage`。`delivery: 'async'` 且带 `questions` 的（0.156.0）是 `request_user_input_async` 的提问：`id` 是工具
 * 调用的 call_id，`text` 是 Codex 把题目与选项拼成的 Markdown（v2/AgentMessageDelivery.ts、v2/AsyncUserInputQuestion.ts）。
 */
export interface AgentMessageItem extends ThreadItemTiming {
  type: 'agentMessage';
  id: string;
  text: string;
  delivery?: 'async' | null;
  questions?: AsyncUserInputQuestion[] | null;
}

/** v2/AsyncUserInputQuestion.ts：不挂起回合的提问的一题。没有选项时只能自己填。 */
export interface AsyncUserInputQuestion {
  title: string;
  options?: string[] | null;
}

/**
 * ThreadItem `plan`（0.36.0）：计划模式里模型给出的 `<proposed_plan>` 块，Codex 从回答里拆出来，`text` 是块里的 Markdown；
 * 以 `item/completed` 的为准（`item/plan/delta` 是实验的预览）。
 */
export interface PlanItem extends ThreadItemTiming {
  type: 'plan';
  id: string;
  text: string;
}

/** ThreadItem `reasoning`：`summary` 与 `content`（原始推理）都是字符串数组。 */
export interface ReasoningItem extends ThreadItemTiming {
  type: 'reasoning';
  id: string;
  summary: string[];
  content: string[];
}

/** ThreadItem `commandExecution` */
export interface CommandExecutionItem extends ThreadItemTiming {
  type: 'commandExecution';
  id: string;
  command: string;
  cwd: string;
  /** unified exec 的进程 ID（不是操作系统 pid）；还没起进程（等审批）时为 null。 */
  processId?: string | null;
  status: ItemStatus;
  commandActions: CommandAction[];
  aggregatedOutput: string | null;
  exitCode: number | null;
  durationMs: number | null;
}

/** ThreadItem `fileChange` */
export interface FileChangeItem extends ThreadItemTiming {
  type: 'fileChange';
  id: string;
  changes: FileUpdateChange[];
  status: ItemStatus;
}

/** ThreadItem `mcpToolCall`（`result`、`error` 是 v2/McpToolCallResult.ts、v2/McpToolCallError.ts，原样保留）。 */
export interface McpToolCallItem extends ThreadItemTiming {
  type: 'mcpToolCall';
  id: string;
  server: string;
  tool: string;
  status: ItemStatus;
  arguments: unknown;
  result: unknown;
  error: { message?: string } | null;
}

/** ThreadItem `dynamicToolCall`（`contentItems` 是 v2/DynamicToolCallOutputContentItem.ts）。 */
export interface DynamicToolCallItem extends ThreadItemTiming {
  type: 'dynamicToolCall';
  id: string;
  namespace: string | null;
  tool: string;
  arguments: unknown;
  status: ItemStatus;
  contentItems: Array<{ type: string; text?: string }> | null;
  success: boolean | null;
}

/**
 * v2/CollabAgentStatus.ts：`pendingInit`、`running`、`interrupted`、`completed`、`errored`、`shutdown`、`notFound`
 * （等待或关闭一个不存在的子 agent 时）。
 */
export type CollabAgentStatus = string;

/** v2/CollabAgentState.ts */
export interface CollabAgentState {
  status: CollabAgentStatus;
  message: string | null;
}

/**
 * ThreadItem `collabAgentToolCall`（v2/CollabAgentTool.ts：`spawnAgent`、`sendInput`、`resumeAgent`、`wait`、`closeAgent`
 * 等；v2/CollabAgentToolCallStatus.ts）。`receiverThreadIds` 是子 agent 的 thread（spawn 时就是新派出的那个）。
 */
export interface CollabAgentToolCallItem extends ThreadItemTiming {
  type: 'collabAgentToolCall';
  id: string;
  tool: string;
  status: ItemStatus;
  senderThreadId: string;
  receiverThreadIds: string[];
  prompt: string | null;
  model: string | null;
  reasoningEffort: string | null;
  agentsStates: Record<string, CollabAgentState | undefined>;
}

/** ThreadItem `userMessage`（v2/UserInput.ts）：只读文本。 */
export interface UserMessageItem extends ThreadItemTiming {
  type: 'userMessage';
  id: string;
  /** `turn/start` / `turn/steer` 的 `clientUserMessageId`（R11 用插话的）；没给时为 null。 */
  clientId?: string | null;
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
}

/**
 * ThreadItem `webSearch`（WebSearchItem.ts）。没有 `status`：开始时 `query` 是空串、`action` 与 `results` 为 null，
 * 完成时 `query` 才有内容（搜索词，打开网页时是网址）。
 */
export interface WebSearchToolItem extends ThreadItemTiming {
  type: 'webSearch';
  id: string;
  query: string;
  /** `search` / `openPage` / `findInPage` / `other`（v2/WebSearchAction.ts）。 */
  action?: { type: string; [key: string]: unknown } | null;
  results?: unknown[] | null;
}

/** ThreadItem `imageView`（没有 `status`）。 */
export interface ImageViewItem extends ThreadItemTiming {
  type: 'imageView';
  id: string;
  path: string;
}

/**
 * ThreadItem `imageGeneration`（ImageGenerationItem.ts，rust-v0.165.0 的 image_gen 扩展）：模型调 `image_gen.imagegen`，
 * Codex 经当前 Provider 的 Images API 生成或编辑图片。开始时 `in_progress`；完成时图片有两种给法：`result` 是 PNG 的
 * base64，或者只给图片后端的 `fileId`、不带图片数据（rust-v0.164.0 起，两者必有其一）。`savedPath` 是 Codex 存下的文件
 * （`$CODEX_HOME/generated_images/<thread>/<call>.png`），存不下时没有。
 */
export interface ImageGenerationItem extends ThreadItemTiming {
  type: 'imageGeneration';
  id: string;
  /** `in_progress`、`completed`、`failed`。 */
  status: string;
  /** 完成或失败时是模型给的提示词。 */
  revisedPrompt: string | null;
  transparentBackground?: boolean;
  /** 额度用完时才有（目前只有这一种）。 */
  failure: { type: 'usageLimitExceeded'; limitId: string; resetsAt: number | null } | null;
  savedPath?: string;
  /** 这次请求实际读到的本地输入图片（编辑图片时），旧 item 没有。 */
  inputImages?: { path: string; sha256: string }[];
  /** 图片后端给的生成 ID，没有时为 null（rust-v0.166.0 起才有）。 */
  generationId?: string | null;
  /** PNG 的 base64；与 `fileId` 二者有其一（上游的类型是两者的联合，这里写成两个可选字段）。 */
  result?: string;
  /** 图片后端的文件 ID，不带图片数据。 */
  fileId?: string;
}

/** 映射成工具调用的 item（mapping.ts）。 */
export type ToolItem =
  | CommandExecutionItem
  | FileChangeItem
  | McpToolCallItem
  | DynamicToolCallItem
  | CollabAgentToolCallItem
  | WebSearchToolItem
  | ImageViewItem
  | ImageGenerationItem;

/** 其余 item（userMessage、plan、contextCompaction 等）只看 `type` 与 `id`。 */
export interface OtherItem extends ThreadItemTiming {
  type: string;
  id: string;
  [key: string]: unknown;
}

// ── 通知的参数 ─────────────────────────────────────────────────────────────────────────

/** v2/ItemStartedNotification.ts、v2/ItemCompletedNotification.ts */
export interface ItemNotification {
  item: OtherItem;
  threadId: string;
  turnId: string;
}

/**
 * v2/AgentMessageDeltaNotification.ts、v2/ReasoningTextDeltaNotification.ts（`contentIndex`）、
 * v2/ReasoningSummaryTextDeltaNotification.ts（`summaryIndex`）、v2/CommandExecutionOutputDeltaNotification.ts。
 */
export interface DeltaNotification {
  threadId: string;
  turnId: string;
  itemId: string;
  delta: string;
  contentIndex?: number;
  summaryIndex?: number;
}

/** v2/FileChangePatchUpdatedNotification.ts */
export interface PatchUpdatedNotification {
  threadId: string;
  turnId: string;
  itemId: string;
  changes: FileUpdateChange[];
}

/** v2/McpToolCallProgressNotification.ts */
export interface McpProgressNotification {
  threadId: string;
  turnId: string;
  itemId: string;
  message: string;
}

/** v2/TurnStartedNotification.ts、v2/TurnCompletedNotification.ts */
export interface TurnNotification {
  threadId: string;
  turn: Turn;
}

/** v2/ThreadNameUpdatedNotification.ts */
export interface ThreadNameUpdatedNotification {
  threadId: string;
  threadName?: string;
}

/** v2/TokenUsageBreakdown.ts */
export interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  /** 缓存写入（Responses 的 `input_tokens_details.cache_write_tokens`）；和缓存命中一样含在 `inputTokens` 里。老版本没有。 */
  cacheWriteInputTokens?: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

/** v2/ThreadTokenUsageUpdatedNotification.ts（`tokenUsage` 是 v2/ThreadTokenUsage.ts）。 */
export interface TokenUsageNotification {
  threadId: string;
  turnId: string;
  tokenUsage: {
    total: TokenUsageBreakdown;
    last: TokenUsageBreakdown;
    modelContextWindow: number | null;
  };
}

/** v2/ErrorNotification.ts */
export interface ErrorNotification {
  error: TurnError;
  willRetry: boolean;
  threadId: string;
  turnId: string;
}

/** v2/TurnPlanStepStatus.ts */
export type TurnPlanStepStatus = 'pending' | 'inProgress' | 'completed';

/** v2/TurnPlanStep.ts */
export interface TurnPlanStep {
  step: string;
  status: TurnPlanStepStatus;
}

/** v2/TurnPlanUpdatedNotification.ts：模型调 `update_plan` 时发，没有对应的 item。 */
export interface TurnPlanUpdatedNotification {
  threadId: string;
  turnId: string;
  explanation: string | null;
  plan: TurnPlanStep[];
}

/**
 * v2/ServerRequestResolvedNotification.ts：一个服务端请求结束了。客户端回复之后紧接着到；回合在审批未决时被中断，
 * 它在 `turn/completed` 之后才到（codex-notes §2.3）。
 */
export interface ServerRequestResolvedNotification {
  threadId: string;
  requestId: RequestId;
}

// ── 服务端请求（ServerRequest.ts）──────────────────────────────────────────────────────

/**
 * 审批类服务端请求（codex-event-mapping.md §6.6）。`item/permissions/requestApproval` 只来自 `request_permissions`
 * 工具（`features.request_permissions_tool`，UnderDevelopment、默认关，Wevir 不开），不在这里。
 */
export const APPROVAL_REQUESTS = Object.freeze([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
] as const);

export type ApprovalRequestMethod = (typeof APPROVAL_REQUESTS)[number];

/** v2/CommandExecutionApprovalKind.ts：执行命令，或往已有终端写 stdin。 */
export type CommandExecutionApprovalKind = 'command' | 'humanCommand' | 'writeStdin';

/**
 * v2/CommandExecutionRequestApprovalParams.ts 的稳定字段里本包读的。`approvalId` 在沙箱外重试、zsh 子命令与 stdin 的审批
 * 里有（同一个 item 可能有多次审批）；开启实验协议时带 `availableDecisions`。
 */
export interface CommandExecutionRequestApprovalParams {
  kind?: CommandExecutionApprovalKind;
  threadId: string;
  turnId: string;
  itemId: string;
  approvalId?: string | null;
  reason?: string | null;
  command?: string | null;
  cwd?: string | null;
  commandActions?: CommandAction[] | null;
  availableDecisions?: unknown[] | null;
  networkApprovalContext?: { host: string; protocol: string } | null;
  /**
   * “以后以这个前缀开头的命令不再问”的提议（按词）：模型给了 `prefix_rule` 用它，否则多半是整条命令。适配器原样转给 Host 作审批
   * 规则的参考（`PendingApproval.proposedPrefix`）；用户选择引擎提供的持久修改时原样回传
   * （codex-event-mapping.md §6.6）。
   */
  proposedExecpolicyAmendment?: unknown;
}

/** v2/FileChangeRequestApprovalParams.ts。补丁内容不在请求里，在同一 itemId 的 fileChange item。 */
export interface FileChangeRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  reason?: string | null;
  grantRoot?: string | null;
}

/** v2/ToolRequestUserInputQuestion.ts（实验字段，0.10.0 的提问）。Codex 的问题都要有选项，`isOther` 恒为 true。 */
export interface ToolRequestUserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther?: boolean;
  isSecret?: boolean;
  options: Array<{ label: string; description: string }> | null;
}

/** v2/ToolRequestUserInputParams.ts：`item/tool/requestUserInput` 的参数。 */
export interface ToolRequestUserInputParams {
  threadId: string;
  turnId: string;
  itemId: string;
  questions: ToolRequestUserInputQuestion[];
  isBlocking?: boolean;
}

/** v2/ToolRequestUserInputResponse.ts：按问题 ID 的回答。 */
export interface ToolRequestUserInputResponse {
  answers: Record<string, { answers: string[] }>;
}

export const REQUEST_USER_INPUT = 'item/tool/requestUserInput';

/**
 * v2/McpServerElicitationRequestParams.ts（0.30.0）：MCP 服务要用户确认。Codex 批准 MCP 工具调用也走它（`_meta` 的
 * `codex_approval_kind` 是 `mcp_tool_call`，表单没有字段）。本包只读这些字段。
 */
export interface McpServerElicitationRequestParams {
  threadId: string;
  turnId?: string | null;
  serverName: string;
  /** `form`：`requestedSchema` 是表单（v2/McpElicitationSchema.ts）；`url`：`url` 与 `elicitationId`。 */
  mode?: string;
  message?: string;
  requestedSchema?: unknown;
  url?: string;
  elicitationId?: string;
  _meta?: unknown;
}

/** v2/McpServerElicitationRequestResponse.ts。 */
export interface McpServerElicitationResponse {
  action: 'accept' | 'decline' | 'cancel';
  content?: unknown;
}

export const MCP_ELICITATION_REQUEST = 'mcpServer/elicitation/request';
/** `_meta.codex_approval_kind`：批准 MCP 工具调用的请求（codex-rs protocol/src/mcp_approval_meta.rs）。 */
export const MCP_TOOL_APPROVAL_KIND = 'mcp_tool_call';

/**
 * 审批的回复：v2/CommandExecutionRequestApprovalResponse.ts 与 v2/FileChangeRequestApprovalResponse.ts 的
 * 字符串决定（v2/CommandExecutionApprovalDecision.ts、v2/FileChangeApprovalDecision.ts 的公共部分）。
 */
export type ApprovalDecisionValue = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

export interface ApprovalResponse {
  decision: ApprovalDecisionValue;
}

// ── 账号（R6，ChatGPT 进程） ──────────────────────────────────────────────────────────────

/** v2/LoginAccountParams.ts 里 Wevir 用的两种：浏览器（`chatgpt`）与设备码（`chatgptDeviceCode`）。 */
export type LoginAccountParams = { type: 'chatgpt' } | { type: 'chatgptDeviceCode' };

/** v2/LoginAccountResponse.ts 里对应的两种。 */
export type LoginAccountResponse =
  | { type: 'chatgpt'; loginId: string; authUrl: string }
  | { type: 'chatgptDeviceCode'; loginId: string; verificationUrl: string; userCode: string }
  | { type: string; [key: string]: unknown };

/** v2/CancelLoginAccountParams.ts / v2/CancelLoginAccountResponse.ts。 */
export interface CancelLoginAccountParams {
  loginId: string;
}
export interface CancelLoginAccountResponse {
  status: 'canceled' | 'notFound';
}

/** v2/AccountLoginCompletedNotification.ts（`account/login/completed`）。 */
export interface AccountLoginCompletedNotification {
  loginId: string | null;
  success: boolean;
  error: string | null;
}

/** v2/AccountUpdatedNotification.ts（`account/updated`）：`authMode` 是 AuthMode.ts，`planType` 是 PlanType.ts。 */
export interface AccountUpdatedNotification {
  authMode: string | null;
  planType: string | null;
}

/** v2/Account.ts：Wevir 只认 `chatgpt`，其余（`apiKey`、`amazonBedrock`）按没有 ChatGPT 登录处理。 */
export type CodexAccount =
  | { type: 'chatgpt'; email: string | null; planType: string; workspaceName: string | null }
  | { type: string; [key: string]: unknown };

/** v2/GetAccountParams.ts / v2/GetAccountResponse.ts（`account/read`）。 */
export interface GetAccountParams {
  refreshToken?: boolean;
}
export interface GetAccountResponse {
  account: CodexAccount | null;
  requiresOpenaiAuth: boolean;
  workspaceRouting?: { chatgptAccountId: string } | null;
}

/** v2/RateLimitWindow.ts：`resetsAt` 是 Unix 秒。 */
export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

/**
 * v2/RateLimitSnapshot.ts 里本包读的。`limitId` 是计量的额度（`codex` 是主额度，其余是某些模型单独的额度，如 Spark），
 * `limitName` 是后者给人看的名字。
 */
export interface RateLimitSnapshot {
  limitId?: string | null;
  limitName?: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  individualLimit?: { remainingPercent: number; resetsAt: number } | null;
  planType: string | null;
}

/** v2/GetAccountRateLimitsResponse.ts（`account/rateLimits/read`）里本包读的。 */
export interface GetAccountRateLimitsResponse {
  rateLimits: RateLimitSnapshot;
  /** 全部额度，键是 `limitId`；旧版本没有。 */
  rateLimitsByLimitId?: Record<string, RateLimitSnapshot> | null;
  rateLimitResetCredits?: {
    availableCount: number;
    credits:
      | {
          id: string;
          resetType: 'codexRateLimits' | 'unknown';
          status: 'available' | 'redeeming' | 'redeemed' | 'unknown';
          expiresAt: number | null;
        }[]
      | null;
  } | null;
}

/** v2/ConsumeAccountRateLimitResetCreditResponse.ts。 */
export interface ConsumeAccountRateLimitResetCreditResponse {
  outcome: 'reset' | 'nothingToReset' | 'noCredit' | 'alreadyRedeemed';
}

/** v2/AccountRateLimitsUpdatedNotification.ts（`account/rateLimits/updated`，稀疏更新）。 */
export interface AccountRateLimitsUpdatedNotification {
  rateLimits: Partial<RateLimitSnapshot>;
}

/** v2/ModelListParams.ts / v2/ModelListResponse.ts（`model/list`）。 */
export interface ModelListParams {
  cursor?: string | null;
  limit?: number | null;
  includeHidden?: boolean | null;
}
export interface ModelListResponse {
  data: CodexModel[];
  nextCursor: string | null;
}

/** v2/Model.ts 里本包读的；`supportedReasoningEfforts` 是 v2/ReasoningEffortOption.ts。 */
export interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort: string;
  inputModalities: string[];
  /** 已废弃的速度档列表（v2/Model.ts），新目录用 `serviceTiers`；快速是 `fast`。 */
  additionalSpeedTiers?: string[];
  /** v2/ModelServiceTier.ts：快速档的 ID 是 `priority`（名字 Fast）。 */
  serviceTiers?: Array<{ id: string; name: string; description: string }>;
  /** 目录给这个模型的默认档位 ID；null 表示标准速度。 */
  defaultServiceTier?: string | null;
  isDefault: boolean;
}
