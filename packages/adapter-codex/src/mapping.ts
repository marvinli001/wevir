import type {
  AgentEvent,
  AssistantStreamEndedEvent,
  DeltaBlockRef,
  EngineNotice,
  EngineRawEvent,
  TodoItem,
  ToolDisplay,
  TurnFailedEvent,
  TurnSettledEvent,
  UsageRecordedEvent,
} from '@wevir/runtime-adapter';
import {
  APP_TOOLS_MORE_SERVER,
  APP_TOOLS_SERVER,
  boundedToolOutput,
  redactDiagnostics,
  ToolOutputBuffer,
} from '@wevir/runtime-adapter';
import { parseGuardrailMarkers } from '@wevir/runtime-adapter/guardrail';
import { HISTORY_TOOL_SERVER } from '@wevir/runtime-adapter/history-tool';
import { asyncQuestions } from './async-questions.js';
import { type GuardianDenial, guardianReview } from './guardian.js';
import type {
  AgentMessageItem,
  ApprovalRequestMethod,
  CommandExecutionItem,
  CommandExecutionRequestApprovalParams,
  DeltaNotification,
  ErrorNotification,
  FileChangeItem,
  FileChangeRequestApprovalParams,
  ItemNotification,
  McpProgressNotification,
  McpToolCallItem,
  PatchUpdatedNotification,
  ReasoningItem,
  TokenUsageBreakdown,
  TokenUsageNotification,
  ToolItem,
  TurnError,
  TurnNotification,
  TurnPlanStepStatus,
  TurnPlanUpdatedNotification,
} from './protocol.js';
import { type CodexReview, parseCodexReview } from './review-findings.js';
import { SUGGEST_TASKS_SERVER, SUGGEST_TASKS_TOOL, suggestedTasksOf } from './suggest-tasks.js';
import {
  fileChangeDisplay,
  isToolItem,
  toolDisplay,
  toolImages,
  toolInput,
  toolName,
  toolOutput,
  toolStatus,
} from './tool-display.js';
import { classifyTurnError, codexMessageResetAt, isUsageLimit } from './turn-error.js';

// codex-app-server 的通知 → AgentEvent（docs/architecture/codex-event-mapping.md §6，codex-notes §10）。一个会话
// （一个 thread）一个映射器，按通知到达的顺序调用 `map`；回合开始时 `reset`。输入是 app-server 写出的原始参数，
// 不做 schema 校验，只检查要读的字段；对不上的整条保留为 engine.raw，不丢弃。
//
// 增量与已提交消息：Codex 的增量与已提交项共用 itemId，对齐是直接的（不需要 adapter-dsh 的 DeltaMerger）。每个
// agentMessage / reasoning item 是一个 attempt（`attemptId` = itemId；推理摘要另用 `<itemId>/summary`），块号是
// 内容序号（agentMessage 只有块 0）。

/** engine.raw 的 `protocol`。 */
export const ENGINE_RAW_PROTOCOL = 'codex-app-server';

/** Wevir 自己的本机 MCP 服务：建议任务、读历史、应用级工具（常驻与按需两个）。 */
const WEVIR_MCP_SERVERS: readonly string[] = [
  SUGGEST_TASKS_SERVER,
  HISTORY_TOOL_SERVER,
  APP_TOOLS_SERVER,
  APP_TOOLS_MORE_SERVER,
];

/** 映射成 Wevir 事件的通知（其余一律 engine.raw，除了 `IGNORED_NOTIFICATIONS`）。 */
export const MAPPED_NOTIFICATIONS = Object.freeze([
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/patchUpdated',
  'item/mcpToolCall/progress',
  'item/autoApprovalReview/started',
  'item/autoApprovalReview/completed',
  'guardianWarning',
  'warning',
  'model/safetyBuffering/updated',
  'mcpServer/startupStatus/updated',
  'thread/tokenUsage/updated',
  'turn/plan/updated',
  'item/plan/delta',
  'turn/completed',
  'error',
  // 会话目标（0.35.0，goals.ts，适配器在回合之外也处理）。
  'thread/goal/updated',
  'thread/goal/cleared',
  // 护栏（0.86.0，§6.17）：检查程序拦下时的 hook 结果 → guardrail.blocked；别的 hook 的结果照常留 engine.raw。
  'hook/completed',
] as const);

/**
 * `turn/plan/updated` 没有对应的工具调用（`update_plan` 不产生 item），`todo.updated.toolCallId` 用这个前缀加回合 ID
 * 合成（codex-event-mapping.md §6.1）。客户端只按回合取最新的计划，不按 toolCallId 找工具。
 */
export const PLAN_TOOL_CALL_PREFIX = 'plan:';

/** Codex 的计划步骤状态 → Wevir 的待办状态（与 dsh 的 `todo_write` 同一套：pending / in_progress / completed）。 */
const PLAN_STATUS: Record<TurnPlanStepStatus, string> = {
  pending: 'pending',
  inProgress: 'in_progress',
  completed: 'completed',
};

/**
 * 认识、但没有对应 Wevir 事件、也不值得保留的通知：回合开始（Host 自己写 `turn.started`）、推理摘要分段的
 * 标记（块号已在增量里）、thread 的运行状态（Host 自己维护会话状态）、新 thread 的通知（会话由 `thread/start`
 * 的结果登记）。
 */
export const IGNORED_NOTIFICATIONS = Object.freeze([
  'turn/started',
  'item/reasoning/summaryPartAdded',
  'thread/status/changed',
  'thread/started',
  // 已弃用、由 `contextCompaction` item 取代的压缩通知（0.24.0，§4.9）：压缩照 item 报。
  'thread/compacted',
  // 0.36.0 开了实验面之后多出来的（ADR-0005 补记 16）：thread 设置的回执（`turn/start` 带的协作模式等）、Wevir 不用的 thread
  // 队列、内容审核的元数据都没有对应的 Wevir 事件。
  'thread/settings/updated',
  'thread/queue/changed',
  'thread/section/changed',
  'turn/moderationMetadata',
  // 撤回（0.38.0，`thread/revert`）的回执：Host 自己写 `turn.rewound`。
  'thread/reverted',
  // 删除会话（0.43.0，`thread/delete`）的回执：thread 已经不在了。
  'thread/deleted',
  // rust-v0.163.0 的实验面新增：thread 的已读位置（第一条未读的回合）；Host 自己维护未读状态。
  'thread/readState/changed',
  // hook 开始跑（0.86.0）：结果看 `hook/completed`。
  'hook/started',
] as const);

/**
 * 这些 item 不产生事件：用户消息由 Host 自己记（`user.message`）；审查的进入与退出（0.24.0，§4.9）由 Host 的
 * `turn.started.command` 表示，审查结果是随后的 agentMessage。0.83.0 起 `exitedReviewMode` 的文字拆得出发现时，随后同样文字的
 * agentMessage 只报总体说明，发现另报 `review.findings`。
 */
const SILENT_ITEMS = new Set([
  'userMessage',
  'enteredReviewMode',
  'exitedReviewMode',
  // Stop hook 让 Agent 接着做时注入的提示（0.86.0，§6.17）：护栏的由 `guardrail.blocked` 表示。
  'hookPrompt',
]);

/** 上下文压缩的 item（0.24.0，§4.9）。 */
const COMPACTION_ITEM = 'contextCompaction';

/** 计划模式给出的计划（0.36.0，§6.14）。 */
const PLAN_ITEM = 'plan';

const SUMMARY_SUFFIX = '/summary';

interface StreamState {
  kind: 'text' | 'reasoning';
  /** 块号 → 到目前为止的增量文本。 */
  blocks: Map<number, string>;
  ended: boolean;
}

interface ItemState {
  type: string;
  /** attemptId → 增量。 */
  streams: Map<string, StreamState>;
  /** 工具：`item/started` 时的 item 与展示。 */
  tool?: ToolItem;
  display?: ToolDisplay;
  /** 命令输出增量。MCP 进度是一条完整状态，结束时由结果替换。 */
  output: ToolOutputBuffer;
  mcpProgress?: true;
  completed: boolean;
  /** 计划（0.37.0）：这个回合里已经报过它的预览或全文。 */
  planSeen?: boolean;
  /** 计划：Codex 又开始了这个 item（每个请求都从头写同一个 `<turnId>-plan`），下一段增量带 `restart`。 */
  planRestart?: boolean;
}

export interface CodexEventMapperOptions {
  gatewayUsage?: boolean;
  /** 会话模型的上下文大小（模型目录的 `context_window`）；不知道时用 Codex 报的 `modelContextWindow`。 */
  contextSize?: () => number | undefined;
  /** Codex 自动压缩的阈值（0.29.0，`autoCompactLimit`）；不知道时（ChatGPT 登录的模型）不报。 */
  autoCompactAt?: () => number | undefined;
  /** 会话当前的模型（0.62.0，`usage.recorded.model`）：Codex 的用量通知不带模型。 */
  model?: () => string | undefined;
  /** 量请求时长用的时钟（测试替换）。 */
  now?: () => number;
  /** ChatGPT 登录的进程：订阅账号的 429 是额度到了（`isUsageLimit`）。 */
  subscription?: boolean;
  timeZone?: string;
}

/** 量一次请求的时刻（0.62.0）：开始、第一段与最后一段模型输出。 */
interface RequestTiming {
  startedAt?: number;
  firstAt?: number;
  lastAt?: number;
}

/** 模型输出的增量（第一个 token 的时刻看它们）。 */
const OUTPUT_DELTAS: ReadonlySet<string> = new Set([
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/plan/delta',
]);

export class CodexEventMapper {
  readonly engineSessionId: string;
  readonly #items = new Map<string, ItemState>();
  readonly #contextSize: () => number | undefined;
  readonly #autoCompactAt: () => number | undefined;
  readonly #model: () => string | undefined;
  readonly #now: () => number;
  readonly #subscription: boolean;
  readonly #timeZone: string | undefined;
  readonly #gatewayUsage: boolean;
  /** 这个回合里的压缩怎么来的：`compact` 开的回合是 `manual`，其余是引擎自己压缩（0.24.0）。 */
  #compaction: 'manual' | 'auto' = 'auto';
  /** 上一条用量通知的 thread 累计（0.62.0）：累计没变的通知不是新的请求。 */
  #usageTotal?: TokenUsageBreakdown;
  #timing: RequestTiming = {};
  /** 这个回合的审查结果（0.83.0）：`exitedReviewMode` 的文字与从中拆出的发现，等随后同样文字的 agentMessage。 */
  #review?: { text: string; parsed: CodexReview };

  constructor(engineSessionId: string, options: CodexEventMapperOptions = {}) {
    this.engineSessionId = engineSessionId;
    this.#gatewayUsage = options.gatewayUsage === true;
    this.#contextSize = options.contextSize ?? (() => undefined);
    this.#autoCompactAt = options.autoCompactAt ?? (() => undefined);
    this.#model = options.model ?? (() => undefined);
    this.#now = options.now ?? Date.now;
    this.#subscription = options.subscription === true;
    this.#timeZone = options.timeZone;
  }

  readonly denials = new Map<string, GuardianDenial>();

  /** 回合开始（或结束）：丢掉上一个回合的 item 状态。`compaction`：这个回合里的压缩记为哪种（0.24.0）。 */
  reset(compaction: 'manual' | 'auto' = 'auto'): void {
    this.#items.clear();
    this.#compaction = compaction;
    this.#review = undefined;
    // 回合的第一个请求从这里算起（0.62.0）。
    this.#timing = { startedAt: this.#now() };
  }

  /**
   * 一条通知对应的 AgentEvent，按发出顺序。`turn/completed` 的最后一个事件是回合的终结事件。`stale`：不属于进行中回合的
   * 通知（适配器判断），它的用量只更新累计、不记成请求（0.62.0），MCP 服务的启动状态不出事件。
   */
  map(method: string, params: unknown, context: { stale?: boolean } = {}): AgentEvent[] {
    if ((IGNORED_NOTIFICATIONS as readonly string[]).includes(method)) return [];
    if (!isRecord(params)) return [this.raw(method, params)];
    if (context.stale !== true) this.#observeOutput(method, params);
    switch (method) {
      case 'item/started':
        return isItemNotification(params) ? this.#itemStarted(params) : [this.raw(method, params)];
      case 'item/completed':
        return isItemNotification(params)
          ? this.#itemCompleted(params)
          : [this.raw(method, params)];
      case 'item/agentMessage/delta':
        return isDelta(params)
          ? this.#delta(params.itemId, params.itemId, 0, 'text', params.delta)
          : [this.raw(method, params)];
      case 'item/plan/delta':
        return isDelta(params)
          ? this.#planDelta(params.itemId, params.delta)
          : [this.raw(method, params)];
      case 'item/reasoning/textDelta':
        return isDelta(params)
          ? this.#delta(
              params.itemId,
              params.itemId,
              params.contentIndex ?? 0,
              'reasoning',
              params.delta,
            )
          : [this.raw(method, params)];
      case 'item/reasoning/summaryTextDelta':
        return isDelta(params)
          ? this.#delta(
              params.itemId,
              `${params.itemId}${SUMMARY_SUFFIX}`,
              params.summaryIndex ?? 0,
              'reasoning',
              params.delta,
            )
          : [this.raw(method, params)];
      case 'item/commandExecution/outputDelta':
        return isDelta(params)
          ? this.#toolOutput(params.itemId, params.delta)
          : [this.raw(method, params)];
      case 'item/mcpToolCall/progress': {
        if (!isMcpProgress(params)) return [this.raw(method, params)];
        const state = this.#items.get(params.itemId);
        if (state?.tool?.type !== 'mcpToolCall' || state.completed) return [];
        state.mcpProgress = true;
        return [
          {
            type: 'tool.updated',
            engineSessionId: this.engineSessionId,
            toolCallId: params.itemId,
            ...boundedToolOutput(params.message),
          },
        ];
      }
      case 'item/fileChange/patchUpdated':
        return isPatchUpdated(params) ? this.#patchUpdated(params) : [this.raw(method, params)];
      case 'thread/tokenUsage/updated':
        return isTokenUsage(params)
          ? this.#usage(params, context.stale === true)
          : [this.raw(method, params)];
      case 'warning':
      case 'guardianWarning':
        return typeof params.message === 'string' && params.message
          ? [this.notice({ kind: 'warning', message: redactDiagnostics(params.message) })]
          : [this.raw(method, params)];
      case 'model/safetyBuffering/updated':
        return typeof params.showBufferingUi === 'boolean' && typeof params.model === 'string'
          ? [
              this.notice({
                kind: 'output_buffering',
                model: params.model,
                active: params.showBufferingUi,
              }),
            ]
          : [this.raw(method, params)];
      case 'item/autoApprovalReview/started':
      case 'item/autoApprovalReview/completed': {
        const review = guardianReview(params);
        if (!review) return [this.raw(method, params)];
        if (
          review.event &&
          method === 'item/autoApprovalReview/completed' &&
          !this.denials.has(review.detail.reviewId)
        ) {
          this.denials.set(review.detail.reviewId, { detail: review.detail, event: review.event });
          if (this.denials.size > 10) {
            const oldest = this.denials.keys().next().value;
            if (oldest !== undefined) this.denials.delete(oldest);
          }
        }
        return [this.notice(review.detail)];
      }
      case 'mcpServer/startupStatus/updated':
        if (params.status === 'failed' && typeof params.name === 'string' && params.name) {
          return [
            this.notice({
              kind: 'mcp_failed',
              server: params.name,
              ...(typeof params.error === 'string' && { message: redactDiagnostics(params.error) }),
            }),
          ];
        }
        // 回合之外的：`config/mcpServer/reload` 让每个挂着的 thread 都重启 MCP 服务，记进空闲会话会推进它的 `updatedAt` 与
        // `lastSeq`（左栏的排序与未读）。
        if (context.stale === true) return [];
        // Wevir 自己的 MCP 服务（§6.8、§6.10、§6.11）每个 thread 起一次：正常启动不出事件，起不来的照常留 engine.raw。
        return WEVIR_MCP_SERVERS.includes(params.name as string) &&
          (params.status === 'starting' || params.status === 'ready')
          ? []
          : [this.raw(method, params)];
      case 'turn/plan/updated':
        return isPlanUpdated(params) ? [this.#plan(params)] : [this.raw(method, params)];
      case 'error':
        return this.#error(params as Partial<ErrorNotification>, method);
      case 'turn/completed':
        return isTurnNotification(params)
          ? this.#turnCompleted(params)
          : [this.raw(method, params)];
      case 'hook/completed':
        return this.#hookCompleted(params);
      default:
        return [this.raw(method, params)];
    }
  }

  /**
   * 一个 hook 跑完（0.86.0）：护栏的检查程序拦下（或到次数上限放行）时，它的输出里有标记（理由在 `feedback`，放行的在
   * `systemMessage` 即 `warning`），一个标记一个 `guardrail.blocked`。没有标记的照常留 engine.raw。
   */
  #hookCompleted(params: Record<string, unknown>): AgentEvent[] {
    const run = isRecord(params.run) ? params.run : undefined;
    const entries = Array.isArray(run?.entries) ? run.entries : [];
    const events: AgentEvent[] = [];
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.text !== 'string') continue;
      for (const marker of parseGuardrailMarkers(entry.text)) {
        events.push({
          type: 'guardrail.blocked',
          engineSessionId: this.engineSessionId,
          ...marker,
        });
      }
    }
    return events.length > 0 ? events : [this.raw('hook/completed', params)];
  }

  notice(detail: EngineNotice): Extract<AgentEvent, { type: 'engine.notice' }> {
    return { type: 'engine.notice', engineSessionId: this.engineSessionId, detail };
  }

  raw(method: string, params: unknown, kind?: string): EngineRawEvent {
    return {
      type: 'engine.raw',
      engineSessionId: this.engineSessionId,
      protocol: ENGINE_RAW_PROTOCOL,
      method,
      ...(kind !== undefined && { kind }),
      ...(params !== undefined && { params }),
    };
  }

  /**
   * 服务 `server` 还没完成的 MCP 工具调用里最近开始的那个（0.30.0）：Codex 的 MCP 批准请求（`mcpServer/elicitation/request`）
   * 不带 item id，调用在请求之前已经以 `item/started` 报出（codex-event-mapping.md §6.11）。
   */
  /**
   * 回合里还在运行的命令的 unified exec 进程 ID。Codex 中断回合时不结束这些进程（上游有意把它们留作后台终端，终端界面
   * 另有 `/stop` 清理），用户停止回合时适配器按这些 ID 结束它们（codex-adapter.ts 的 `cancel`）。
   */
  runningProcesses(): string[] {
    const ids: string[] = [];
    for (const state of this.#items.values()) {
      if (state.completed || state.tool?.type !== 'commandExecution') continue;
      const processId = state.tool.processId;
      if (typeof processId === 'string' && processId !== '') ids.push(processId);
    }
    return ids;
  }

  openMcpCall(server: string): string | undefined {
    let found: string | undefined;
    for (const [id, state] of this.#items) {
      if (state.type !== 'mcpToolCall' || state.completed) continue;
      if ((state.tool as McpToolCallItem | undefined)?.server === server) found = id;
    }
    return found;
  }

  /**
   * 审批请求之前要发的事件（codex-event-mapping.md §6.6）。Host 从同一 toolCallId 的工具取审批详情：app-server 在
   * 请求之前已经发了这个 item 的 `item/started`（命令原文、cwd、commandActions，补丁的 changes），这里只补上请求里的
   * 理由（`reason` → 输入的 `justification`，与模型调 `exec_command` 时的参数同名），发一条 `tool.updated`；没见过
   * 这个 item 时按请求合成一条 `tool.started`。
   */
  approvalPrelude(
    method: ApprovalRequestMethod,
    params: CommandExecutionRequestApprovalParams | FileChangeRequestApprovalParams,
  ): AgentEvent[] {
    const reason = typeof params.reason === 'string' && params.reason !== '' ? params.reason : '';
    const command =
      method === 'item/commandExecution/requestApproval'
        ? (params as CommandExecutionRequestApprovalParams)
        : undefined;
    const network = command?.networkApprovalContext;
    const url =
      network?.host && network.protocol ? `${network.protocol}://${network.host}` : undefined;
    const networkDisplay: ToolDisplay | undefined = url
      ? { kind: 'fetch', summary: url, url }
      : undefined;
    const state = this.#items.get(params.itemId);
    if (state?.tool !== undefined) {
      if ((!reason && !networkDisplay) || state.completed) return [];
      return [
        {
          type: 'tool.updated',
          engineSessionId: this.engineSessionId,
          toolCallId: params.itemId,
          input: {
            ...state.tool,
            ...(reason && { justification: reason }),
            ...(network && { networkApprovalContext: network }),
          },
          ...(networkDisplay && { display: networkDisplay }),
        },
      ];
    }
    const item: ToolItem =
      method === 'item/commandExecution/requestApproval'
        ? ({
            type: 'commandExecution',
            id: params.itemId,
            command: (params as CommandExecutionRequestApprovalParams).command ?? '',
            cwd: (params as CommandExecutionRequestApprovalParams).cwd ?? '',
            status: 'inProgress',
            commandActions: (params as CommandExecutionRequestApprovalParams).commandActions ?? [],
            aggregatedOutput: null,
            exitCode: null,
            durationMs: null,
          } satisfies CommandExecutionItem)
        : ({
            type: 'fileChange',
            id: params.itemId,
            changes: [],
            status: 'inProgress',
          } satisfies FileChangeItem);
    const events = this.#toolStarted(item);
    const started = events[0];
    if (started?.type === 'tool.started') {
      if (reason || network)
        started.input = {
          ...item,
          ...(reason && { justification: reason }),
          ...(network && { networkApprovalContext: network }),
        };
      if (networkDisplay) started.display = networkDisplay;
    }
    return events;
  }

  // ── item ────────────────────────────────────────────────────────────────────────────

  #state(id: string, type: string): ItemState {
    let state = this.#items.get(id);
    if (state === undefined) {
      state = { type, streams: new Map(), output: new ToolOutputBuffer(), completed: false };
      this.#items.set(id, state);
    }
    return state;
  }

  #itemStarted(params: ItemNotification): AgentEvent[] {
    const item = params.item;
    if (item.type === 'agentMessage' || item.type === 'reasoning') {
      const state = this.#state(item.id, item.type);
      // thread/resume 会先回放未结束消息的全文，再继续发送增量。
      if (
        item.type === 'agentMessage' &&
        isAgentMessage(item) &&
        item.delivery !== 'async' &&
        this.#review === undefined
      ) {
        const streamed = state.streams.get(item.id)?.blocks.get(0) ?? '';
        if (item.text.length > streamed.length && item.text.startsWith(streamed))
          return this.#delta(item.id, item.id, 0, 'text', item.text.slice(streamed.length));
      }
      return [];
    }
    if (item.type === COMPACTION_ITEM) {
      this.#state(item.id, item.type);
      return [this.#compactionEvent('context.compacting', item.id)];
    }
    // 计划开始时还是空的，内容来自增量与完成时的全文。Codex 每个请求都重新开始同一个计划 item：重试请求、同一回合再写一次
    // 计划时，这次从头重写。
    if (item.type === PLAN_ITEM) {
      const state = this.#state(item.id, item.type);
      if (state.planSeen) {
        state.planRestart = true;
        state.completed = false;
      }
      return [];
    }
    if (SILENT_ITEMS.has(item.type)) return [];
    if (!isToolItem(item)) return [this.raw('item/started', params, item.type)];
    const events = this.#toolStarted(item);
    if (item.type === 'commandExecution' && item.aggregatedOutput) {
      // 回放最多带最近 20,000 字符，不能把已有输出再追加一遍。
      const previous = this.#items.get(item.id)?.output.snapshot().output ?? '';
      if (
        item.aggregatedOutput.length > previous.length &&
        item.aggregatedOutput.startsWith(previous)
      )
        events.push(...this.#toolOutput(item.id, item.aggregatedOutput.slice(previous.length)));
    }
    return events;
  }

  #compactionEvent(
    type: 'context.compacting' | 'context.compacted',
    compactionId: string,
  ): AgentEvent {
    return {
      type,
      engineSessionId: this.engineSessionId,
      compactionId,
      trigger: this.#compaction,
    };
  }

  #toolStarted(item: ToolItem): AgentEvent[] {
    const state = this.#state(item.id, item.type);
    if (state.tool !== undefined) return [];
    const display = toolDisplay(item);
    if (item.type === 'commandExecution' && item.cwd) display.cwd = item.cwd;
    state.tool = item;
    state.display = display;
    return [
      {
        type: 'tool.started',
        engineSessionId: this.engineSessionId,
        toolCallId: item.id,
        toolName: toolName(item),
        display,
        input: toolInput(item),
      },
    ];
  }

  #itemCompleted(params: ItemNotification): AgentEvent[] {
    const item = params.item;
    switch (item.type) {
      case 'agentMessage':
        if (!isAgentMessage(item)) return [this.raw('item/completed', params, item.type)];
        {
          const question = this.#asyncQuestion(item);
          if (question !== undefined) return question;
        }
        if (this.#review !== undefined && item.text === this.#review.text) {
          const { parsed } = this.#review;
          this.#review = undefined;
          return [...this.#commit(item.id, 'text', parsed.summary), this.#findings(parsed)];
        }
        return this.#commit(item.id, 'text', item.text);
      case 'exitedReviewMode': {
        const parsed = typeof item.review === 'string' ? parseCodexReview(item.review) : undefined;
        if (parsed && typeof item.review === 'string') this.#review = { text: item.review, parsed };
        return [];
      }
      case 'reasoning':
        return isReasoning(item)
          ? this.#commit(item.id, 'reasoning', reasoningText(item))
          : [this.raw('item/completed', params, item.type)];
    }
    if (item.type === COMPACTION_ITEM) {
      const state = this.#state(item.id, item.type);
      if (state.completed) return [];
      state.completed = true;
      return [this.#compactionEvent('context.compacted', item.id)];
    }
    if (item.type === PLAN_ITEM) {
      const state = this.#state(item.id, item.type);
      state.completed = true;
      state.planSeen = true;
      const text = typeof item.text === 'string' ? item.text.trim() : '';
      if (text === '') return [this.raw('item/completed', params, item.type)];
      return [
        { type: 'plan.proposed', engineSessionId: this.engineSessionId, planId: item.id, text },
      ];
    }
    if (SILENT_ITEMS.has(item.type)) return [];
    if (!isToolItem(item)) return [this.raw('item/completed', params, item.type)];
    const events = this.#toolStarted(item);
    const state = this.#state(item.id, item.type);
    if (state.completed) return events;
    state.completed = true;
    const display = toolDisplay(item);
    if (item.type === 'commandExecution' && item.cwd) display.cwd = item.cwd;
    const displayChanged = JSON.stringify(display) !== JSON.stringify(state.display);
    // 网页搜索开始时的 item 是空的（query 为空串、action 为 null），完成时的动作才是参数。
    const input = item.type === 'webSearch' ? toolInput(item) : undefined;
    const inputChanged =
      input !== undefined &&
      state.tool !== undefined &&
      JSON.stringify(input) !== JSON.stringify(toolInput(state.tool));
    if (displayChanged || inputChanged) {
      state.display = display;
      events.push({
        type: 'tool.updated',
        engineSessionId: this.engineSessionId,
        toolCallId: item.id,
        ...(displayChanged && { display }),
        ...(inputChanged && { input }),
      });
    }
    const streamed = state.output.snapshot();
    const output = toolOutput(item, streamed.output) ?? (state.mcpProgress ? '' : undefined);
    const bounded =
      item.type === 'commandExecution' && item.aggregatedOutput === null
        ? streamed
        : output === undefined
          ? undefined
          : boundedToolOutput(output);
    const images = toolImages(item);
    events.push({
      type: 'tool.finished',
      engineSessionId: this.engineSessionId,
      toolCallId: item.id,
      // declined（被拒绝）、interrupted 都记为 failed：tool.finished 只有两种状态，拒绝的语义由审批事件承担
      // （ADR-0005 决策 6.2）；webSearch / imageView 没有状态字段，见 toolStatus。
      status: toolStatus(item),
      ...(item.type === 'commandExecution' &&
        item.exitCode !== null && { exitCode: item.exitCode }),
      ...(output !== undefined && bounded),
      ...(images !== undefined && { images }),
    });
    // 建议的后续任务（0.16.0，§6.8）：Wevir 自己的 MCP 工具调用完成了，参数就是建议。
    if (
      item.type === 'mcpToolCall' &&
      item.server === SUGGEST_TASKS_SERVER &&
      item.tool === SUGGEST_TASKS_TOOL &&
      item.status === 'completed'
    ) {
      const tasks = suggestedTasksOf(item.arguments);
      if (tasks.length > 0) {
        events.push({
          type: 'tasks.suggested',
          engineSessionId: this.engineSessionId,
          toolCallId: item.id,
          tasks,
        });
      }
    }
    return events;
  }

  #toolOutput(itemId: string, delta: string): AgentEvent[] {
    const state = this.#items.get(itemId);
    if (state?.tool === undefined || state.completed) return [];
    state.output.append(delta);
    return [
      {
        type: 'tool.updated',
        engineSessionId: this.engineSessionId,
        toolCallId: itemId,
        ...state.output.snapshot(),
      },
    ];
  }

  #patchUpdated(params: PatchUpdatedNotification): AgentEvent[] {
    const state = this.#items.get(params.itemId);
    if (state?.tool?.type !== 'fileChange' || state.completed) return [];
    const item: FileChangeItem = { ...state.tool, changes: params.changes };
    state.tool = item;
    state.display = fileChangeDisplay(params.changes);
    return [
      {
        type: 'tool.updated',
        engineSessionId: this.engineSessionId,
        toolCallId: params.itemId,
        display: state.display,
        input: item,
      },
    ];
  }

  // ── 增量与已提交消息 ─────────────────────────────────────────────────────────────────

  /** 计划的增量（0.37.0，§6.14）：流式预览，以 `item/completed` 的全文为准；完成之后的忽略。 */
  #planDelta(itemId: string, text: string): AgentEvent[] {
    const state = this.#state(itemId, PLAN_ITEM);
    if (state.completed || text === '') return [];
    const restart = state.planRestart === true;
    state.planSeen = true;
    state.planRestart = false;
    return [
      {
        type: 'plan.delta',
        engineSessionId: this.engineSessionId,
        planId: itemId,
        text,
        ...(restart && { restart: true as const }),
      },
    ];
  }

  #delta(
    itemId: string,
    attemptId: string,
    blockIndex: number,
    kind: 'text' | 'reasoning',
    text: string,
  ): AgentEvent[] {
    const item = this.#state(itemId, kind === 'text' ? 'agentMessage' : 'reasoning');
    if (item.completed) return [];
    let stream = item.streams.get(attemptId);
    if (stream === undefined) {
      stream = { kind, blocks: new Map(), ended: false };
      item.streams.set(attemptId, stream);
    }
    if (stream.ended) return [];
    stream.blocks.set(blockIndex, (stream.blocks.get(blockIndex) ?? '') + text);
    return [
      {
        type: 'assistant.delta',
        engineSessionId: this.engineSessionId,
        attemptId,
        blockIndex,
        kind,
        text,
      },
    ];
  }

  /**
   * 已提交的消息或思考：替换这个 item 的全部增量块，并结束它的增量流。没有增量、文本也是空的（例如没有原始推理的
   * reasoning 项）不发事件。
   */
  #commit(itemId: string, kind: 'text' | 'reasoning', text: string): AgentEvent[] {
    const item = this.#state(itemId, kind === 'text' ? 'agentMessage' : 'reasoning');
    if (item.completed) return [];
    item.completed = true;
    const open = [...item.streams.entries()].filter(([, stream]) => !stream.ended);
    if (open.length === 0 && text === '') return [];
    const replaces: DeltaBlockRef[] = open.flatMap(([attemptId, stream]) =>
      [...stream.blocks.keys()].map((blockIndex) => ({ attemptId, blockIndex })),
    );
    const events: AgentEvent[] = [
      {
        type: kind === 'text' ? 'assistant.message' : 'assistant.thought',
        engineSessionId: this.engineSessionId,
        messageId: itemId,
        text,
        replaces,
      },
    ];
    for (const [attemptId, stream] of open) {
      stream.ended = true;
      events.push(this.#streamEnded(attemptId, 'committed'));
    }
    return events;
  }

  /**
   * `request_user_input_async` 的提问（0.156.0，codex-event-mapping.md §6.6）：Codex 把它报成一条 `delivery: 'async'` 的 agentMessage，
   * 模型随即接着做。报成不挂起回合的 `question.requested`，不再当助手消息；题目没有一题可用时照常当消息。
   */
  #asyncQuestion(item: AgentMessageItem): AgentEvent[] | undefined {
    if (item.delivery !== 'async' || !Array.isArray(item.questions)) return undefined;
    const questions = asyncQuestions(item.id, item.questions);
    if (questions.length === 0) return undefined;
    const state = this.#state(item.id, 'agentMessage');
    if (state.completed) return [];
    state.completed = true;
    return [
      {
        type: 'question.requested',
        engineSessionId: this.engineSessionId,
        requestId: item.id,
        toolCallId: item.id,
        questions,
        async: true,
      },
    ];
  }

  /** 审查的发现（0.83.0）；总体说明已作为助手消息报过时不再带。 */
  #findings(review: CodexReview, withSummary = false): AgentEvent {
    return {
      type: 'review.findings',
      engineSessionId: this.engineSessionId,
      ...(withSummary && review.summary !== '' && { summary: review.summary }),
      findings: review.findings,
    };
  }

  #streamEnded(attemptId: string, outcome: 'committed' | 'abandoned'): AssistantStreamEndedEvent {
    return {
      type: 'assistant.stream_ended',
      engineSessionId: this.engineSessionId,
      attemptId,
      outcome,
    };
  }

  /**
   * 回合结束时还没提交的增量（取消或出错发生在流式中途，Codex 不再发 `item/completed`，codex-notes §2.2）：
   * 含非空白字符的按已提交消息补发，保留已经显示的输出（与 dsh 取消时一次性补发已生成部分的做法一致）；只有空白的
   * 以 `abandoned` 结束。
   */
  #flushOpenStreams(): AgentEvent[] {
    const events: AgentEvent[] = [];
    for (const [itemId, item] of this.#items) {
      if (item.completed || item.streams.size === 0) continue;
      const open = [...item.streams.entries()].filter(([, stream]) => !stream.ended);
      if (open.length === 0) continue;
      const kind = open[0]?.[1].kind ?? 'text';
      // 推理同时有原始推理与摘要时以原始推理为准（与 reasoningText 一致）。
      const main = streamText(open.filter(([attemptId]) => !attemptId.endsWith(SUMMARY_SUFFIX)));
      const text = main.trim() !== '' ? main : streamText(open);
      if (text.trim() === '') {
        item.completed = true;
        for (const [attemptId, stream] of open) {
          stream.ended = true;
          events.push(this.#streamEnded(attemptId, 'abandoned'));
        }
      } else {
        events.push(...this.#commit(itemId, kind, text));
      }
    }
    return events;
  }

  /** `error` 带 `willRetry: true`：Codex 会重发整个请求，已经流出的增量不会再被提交，按 abandoned 结束。 */
  #abandonOpenStreams(): AgentEvent[] {
    const events: AgentEvent[] = [];
    for (const item of this.#items.values()) {
      if (item.completed) continue;
      for (const [attemptId, stream] of item.streams) {
        if (stream.ended) continue;
        stream.ended = true;
        events.push(this.#streamEnded(attemptId, 'abandoned'));
      }
      if (item.streams.size > 0) item.completed = true;
    }
    return events;
  }

  // ── 用量、计划、错误、回合结束 ─────────────────────────────────────────────────────────

  #plan(params: TurnPlanUpdatedNotification): AgentEvent {
    const items: TodoItem[] = params.plan.map((step) => ({
      content: step.step,
      status: PLAN_STATUS[step.status] ?? step.status,
    }));
    return {
      type: 'todo.updated',
      engineSessionId: this.engineSessionId,
      toolCallId: `${PLAN_TOOL_CALL_PREFIX}${params.turnId}`,
      items,
    };
  }

  /** 量请求时长（0.62.0）：模型输出的增量记第一个与最后一个 token 的时刻，工具 item 开始与消息、推理 item 完成也算输出到了。 */
  #observeOutput(method: string, params: Record<string, unknown>): void {
    const output =
      OUTPUT_DELTAS.has(method) ||
      (method === 'item/started' && isToolItem(params.item)) ||
      (method === 'item/completed' &&
        isRecord(params.item) &&
        (params.item.type === 'agentMessage' ||
          params.item.type === 'reasoning' ||
          params.item.type === PLAN_ITEM));
    if (!output) return;
    const now = this.#now();
    if (OUTPUT_DELTAS.has(method)) this.#timing.firstAt ??= now;
    this.#timing.lastAt = now;
  }

  /**
   * 已用量取最近一次请求含缓存的输入。压缩后的重估只有 totalTokens，保留引擎重估的窗口用量。
   *
   * 每次请求的用量（0.62.0，`usage.recorded`）取 `last`。同一个请求 Codex 可能报不止一次（限额更新、压缩后重估上下文只改
   * `last` 的估算、`thread/resume` 与 `thread/fork` 时重放），这些通知的 thread 累计 `total` 都没有新增，所以只有累计变了、
   * `last` 有输入输出、又属于进行中回合的才记；`requestId` 是回合 ID 加累计的总数，同一个请求重复报也是同一个。Codex 的
   * `inputTokens` 含缓存的命中与写入（OpenAI 口径），减掉才是事件的口径。时长从回合开始或上一个请求的用量到达（Codex 等
   * 工具跑完才报用量，下一个请求紧接着发出）算到最后一段输出，首个 token 是第一段增量；只有工具调用、没有增量的请求不报
   * 首个 token 的时间。
   */
  #usage(params: TokenUsageNotification, stale: boolean): AgentEvent[] {
    const recorded = this.#gatewayUsage ? [] : this.#recordUsage(params, stale);
    const contextSize = this.#contextSize() ?? params.tokenUsage.modelContextWindow ?? undefined;
    if (contextSize === undefined)
      return [...recorded, this.raw('thread/tokenUsage/updated', params)];
    const autoCompactAt = this.#autoCompactAt();
    const { last } = params.tokenUsage;
    return [
      ...recorded,
      {
        type: 'usage.updated',
        engineSessionId: this.engineSessionId,
        contextUsed: last.inputTokens || last.outputTokens ? last.inputTokens : last.totalTokens,
        contextSize,
        // 这个 thread 累计的（0.14.0），子 thread 各算各的。
        ...(typeof params.tokenUsage.total?.totalTokens === 'number' && {
          totalTokens: params.tokenUsage.total.totalTokens,
        }),
        ...(autoCompactAt !== undefined && { autoCompactAt }),
      },
    ];
  }

  #recordUsage(params: TokenUsageNotification, stale: boolean): UsageRecordedEvent[] {
    const { total, last } = params.tokenUsage;
    const previous = this.#usageTotal;
    if (isRecord(total) && typeof total.totalTokens === 'number') this.#usageTotal = total;
    if (stale || !isRecord(total) || typeof total.totalTokens !== 'number') return [];
    if (previous !== undefined && previous.totalTokens === total.totalTokens) return [];
    const count = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
    const input = count(last.inputTokens);
    const output = count(last.outputTokens);
    if (input + output === 0) return [];
    const cacheRead = Math.min(count(last.cachedInputTokens), input);
    const cacheWrite = Math.min(count(last.cacheWriteInputTokens), input - cacheRead);
    const reasoning = Math.min(count(last.reasoningOutputTokens), output);
    const timing = this.#timing;
    const now = this.#now();
    this.#timing = { startedAt: now };
    const startedAt = timing.startedAt;
    const durationMs =
      startedAt !== undefined && timing.lastAt !== undefined && timing.lastAt >= startedAt
        ? timing.lastAt - startedAt
        : undefined;
    const firstTokenMs =
      startedAt !== undefined && timing.firstAt !== undefined && timing.firstAt >= startedAt
        ? timing.firstAt - startedAt
        : undefined;
    const model = this.#model();
    return [
      {
        type: 'usage.recorded',
        engineSessionId: this.engineSessionId,
        requestId: `${params.turnId}:${count(total.totalTokens)}`,
        ...(model !== undefined && model !== '' && { model }),
        inputTokens: input - cacheRead - cacheWrite,
        outputTokens: output,
        ...(cacheRead > 0 && { cacheReadTokens: cacheRead }),
        ...(cacheWrite > 0 && { cacheWriteTokens: cacheWrite }),
        ...(reasoning > 0 && { reasoningTokens: reasoning }),
        ...(durationMs !== undefined && { durationMs }),
        ...(firstTokenMs !== undefined && { firstTokenMs }),
      },
    ];
  }

  /**
   * `error` 通知原样保留为 engine.raw。`willRetry: true` 的不是回合失败，是 Codex 在重发请求（0.119.0 起报 `turn.retrying`，
   * 界面显示“正在重新连接 2/5”）：结束已经流出的增量。`willRetry: false` 的随后有 `turn/completed`（failed），回合失败以它为准。
   */
  #error(params: Partial<ErrorNotification>, method: string): AgentEvent[] {
    const events: AgentEvent[] = [this.raw(method, params)];
    if (params.willRetry === true) {
      events.push(...this.#abandonOpenStreams(), this.#retrying(params.error));
    }
    return events;
  }

  /**
   * 重试的进度（codex-rs core/src/responses_retry.rs）：`message` 是 `Reconnecting... 2/5`，或等网络恢复时不计次数的
   * `Reconnecting... waiting for network`；断开的原因在 `additionalDetails`。认不出次数时只报原因。
   */
  #retrying(error: Partial<TurnError> | undefined): AgentEvent {
    const message = typeof error?.message === 'string' ? error.message : '';
    const counted = /^Reconnecting\.\.\. (\d+)\/(\d+)/.exec(message);
    const details = typeof error?.additionalDetails === 'string' ? error.additionalDetails : '';
    const reason = details !== '' ? details : message.startsWith('Reconnecting...') ? '' : message;
    return {
      type: 'turn.retrying',
      engineSessionId: this.engineSessionId,
      ...(counted !== null && {
        attempt: Number(counted[1]),
        maxAttempts: Number(counted[2]),
      }),
      ...(reason !== '' && { reason }),
    };
  }

  #turnCompleted(params: TurnNotification): AgentEvent[] {
    const { turn } = params;
    let terminal: TurnSettledEvent | TurnFailedEvent;
    switch (turn.status) {
      case 'completed':
      case 'interrupted':
        terminal = {
          type: 'turn.settled',
          engineSessionId: this.engineSessionId,
          outcome: turn.status === 'completed' ? 'completed' : 'cancelled',
          stopReason: turn.status,
        };
        break;
      case 'failed': {
        const error = turn.error;
        const details = error?.additionalDetails;
        const { category, httpStatus } = classifyTurnError(error);
        const usageLimit = isUsageLimit(error, this.#subscription);
        const fallbackResetsAt =
          usageLimit && error !== null && error !== undefined
            ? codexMessageResetAt(`${error.message}\n${details ?? ''}`, this.#now(), this.#timeZone)
            : undefined;
        terminal = {
          type: 'turn.failed',
          engineSessionId: this.engineSessionId,
          category,
          message:
            (error?.message ?? 'Codex 报告回合失败') +
            (details !== null && details !== undefined && details !== '' ? `\n${details}` : ''),
          ...(httpStatus !== undefined && { code: httpStatus }),
          ...(usageLimit && {
            usageLimit: { ...(fallbackResetsAt !== undefined && { fallbackResetsAt }) },
          }),
        };
        break;
      }
      default:
        return [this.raw('turn/completed', params)];
    }
    // 审查结果之后没有那条 agentMessage（不该发生）：发现连同总体说明一起报。
    const review = this.#review;
    const events = [
      ...this.#flushOpenStreams(),
      ...this.#failOpenTools(turn.status === 'interrupted'),
      ...(review !== undefined ? [this.#findings(review.parsed, true)] : []),
      terminal,
    ];
    this.reset();
    return events;
  }

  /**
   * 回合被中断时还没结束的工具：Codex 不会再发它们的 `item/completed`（审批挂起时取消、审批选了“告诉它换个做法”
   * 的补丁），按失败结束；取消期间 Host 把它记为 cancelled（domain-model.md §6.4）。
   */
  #failOpenTools(interrupted: boolean): AgentEvent[] {
    const events: AgentEvent[] = [];
    for (const [itemId, item] of this.#items) {
      if (item.tool === undefined || item.completed) continue;
      if (!interrupted && !item.mcpProgress) continue;
      item.completed = true;
      events.push({
        type: 'tool.finished',
        engineSessionId: this.engineSessionId,
        toolCallId: itemId,
        status: 'failed',
        ...(item.mcpProgress && { output: '' }),
      });
    }
    return events;
  }
}

/**
 * 若干增量流按块号拼起来的文本。推理摘要的各块之间空一行，与 `item/completed` 时的 `reasoningText` 一致（中途停止时
 * 不把几段摘要粘成一段）；正文与原始推理的块直接相连。
 */
function streamText(streams: ReadonlyArray<[string, StreamState]>): string {
  return streams
    .map(([attemptId, stream]) =>
      [...stream.blocks.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, piece]) => piece)
        .join(attemptId.endsWith(SUMMARY_SUFFIX) ? '\n\n' : ''),
    )
    .join('');
}

/** reasoning 项的文本：有原始推理（DeepSeek 等）就用它，否则用摘要（OpenAI）。 */
function reasoningText(item: ReasoningItem): string {
  const content = item.content.join('');
  return content !== '' ? content : item.summary.join('\n\n');
}

// ── 形状检查 ───────────────────────────────────────────────────────────────────────────

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isItemNotification(
  params: Record<string, unknown>,
): params is ItemNotification & Record<string, unknown> {
  const item = params.item;
  return isRecord(item) && typeof item.type === 'string' && typeof item.id === 'string';
}

function isDelta(
  params: Record<string, unknown>,
): params is DeltaNotification & Record<string, unknown> {
  return typeof params.itemId === 'string' && typeof params.delta === 'string';
}

function isMcpProgress(
  params: Record<string, unknown>,
): params is McpProgressNotification & Record<string, unknown> {
  return typeof params.itemId === 'string' && typeof params.message === 'string';
}

function isPatchUpdated(
  params: Record<string, unknown>,
): params is PatchUpdatedNotification & Record<string, unknown> {
  return typeof params.itemId === 'string' && Array.isArray(params.changes);
}

function isTokenUsage(
  params: Record<string, unknown>,
): params is TokenUsageNotification & Record<string, unknown> {
  const usage = params.tokenUsage;
  return isRecord(usage) && isRecord(usage.last) && typeof usage.last.totalTokens === 'number';
}

function isPlanUpdated(
  params: Record<string, unknown>,
): params is TurnPlanUpdatedNotification & Record<string, unknown> {
  return (
    typeof params.turnId === 'string' &&
    Array.isArray(params.plan) &&
    params.plan.every(
      (step) => isRecord(step) && typeof step.step === 'string' && typeof step.status === 'string',
    )
  );
}

function isTurnNotification(
  params: Record<string, unknown>,
): params is TurnNotification & Record<string, unknown> {
  return isRecord(params.turn) && typeof params.turn.status === 'string';
}

function isAgentMessage(
  item: Record<string, unknown>,
): item is AgentMessageItem & Record<string, unknown> {
  return typeof item.text === 'string';
}

function isReasoning(
  item: Record<string, unknown>,
): item is ReasoningItem & Record<string, unknown> {
  return (
    Array.isArray(item.content) &&
    Array.isArray(item.summary) &&
    item.content.every((piece) => typeof piece === 'string') &&
    item.summary.every((piece) => typeof piece === 'string')
  );
}
