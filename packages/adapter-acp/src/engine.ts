import type {
  ApprovalOption,
  SessionLostReason,
  TodoItem,
  ToolDisplay,
  TurnFailedEvent,
} from '@wevir/runtime-adapter';
import type { AdapterCapabilities } from '@wevir/runtime-adapter/contract';
import type { AcpSessionNotification, AcpSessionUpdate } from './acp-mapping.js';

// 引擎描述（ADR-0005 决策 1.3）：通用 ACP 适配器对一个 ACP 引擎需要知道的全部差异。进程、连接、映射、事件队列、
// 会话与审批的记账都是通用的（docs/architecture/acp-event-mapping.md 第一部分），每个引擎只给出这里的几项。
// 描述分两层：`AcpEngine` 与进程实例无关（名字、版本、能力、错误归类、工具展示、路由、可选的增量旁路）；
// `AcpLauncher` 是一个进程的启动方式（可执行入口与参数、cwd、环境），依赖数据目录与当前的 Provider 配置，
// 由引擎的适配器在建进程时给出（acp-process.ts）。

export interface AcpEngine {
  /** 引擎名，出现在错误与告警里（“dsh 进程已退出…”），也是默认告警前缀 `[adapter-<name>]`。 */
  readonly name: string;
  /** 适配器锁定的引擎版本，记进 `EngineSession.engineVersion`（ACP 的 `agentInfo.version` 不可靠）。 */
  readonly version: string;
  /** 契约测试的能力声明里与增量无关的部分；`incrementalStream` 由 `messageChunks` 决定（`acpAdapterCapabilities`）。 */
  readonly capabilities: AcpEngineCapabilities;
  /** 工具调用的展示类型与待办。 */
  readonly tools: AcpToolPresentation;
  /** 会话的路由（Provider 与模型）怎样写进 ACP 的 config option、怎样从中读回。 */
  readonly route: AcpRouteCodec;
  /** `session/prompt` 失败（回合失败）的归类。原文保留在结果里。 */
  classifyTurnError(error: unknown): ClassifiedTurnError;
  /** `session/resume` 失败的归类。不是 ACP 错误（连接断开等）的归 `unknown`。 */
  classifyResumeError(error: unknown): ClassifiedResumeError;
  /**
   * 可选：`session/prompt` 的这个失败之后引擎进程要换掉（Copilot：会话丢了或锁住了，之后每条消息都这样失败，直到换进程；T3 Code
   * 28bfae00d4a481b83ee587f9c86661a38230afb1）。返回 true 时适配器等到没有进行中的回合与建会话时重启进程，挂着的会话脱开，下一次
   * 发消息时恢复到新进程上。已经请求取消的回合不看。
   */
  restartAfterTurnError?(error: unknown): boolean;
  /**
   * 恢复会话发哪个请求：`resume`（默认）是 `session/resume`；`load` 是 `session/load`（Devin 只实现了它）。`session/load` 先把
   * 历史作 `session/update` 回放，引擎的适配器要在恢复期间丢掉这些回放，不然它们落进还挂着的会话成了 `engine.raw`。
   */
  readonly resumeMethod?: 'resume' | 'load';
  /**
   * `agent_message_chunk` / `agent_thought_chunk` 的语义（acp-event-mapping.md §1.5）。`committed`（默认）：每条是一块已提交的
   * 完整内容，必须带 `messageId`，没有逐字增量；`streamed`（Grok Build、Gemini CLI）：每条是一段逐字增量，适配器自己
   * 把连续的增量合成一块再提交（chunk-stream.ts）。
   */
  readonly messageChunks?: 'committed' | 'streamed';
  /**
   * 可选：`session/new`、`session/load` / `session/resume` 的结果里 ACP 的 `models`（`availableModels` 与 `currentModelId`）并进
   * `configOptions`，返回新的 `configOptions`（Kiro：v2 引擎只给 `models`，`session/set_model` 的当前值要从模型选项里读）。
   * 按引擎写出的顺序同步调用，不得抛错。
   */
  sessionModels?(configOptions: unknown, models: unknown): unknown;
  /**
   * 应用级工具的 MCP 服务在引擎的 `initialize` 声明了 `mcpCapabilities.http` 时直接给 HTTP 形式（Host 的 `/mcp` 加这个会话的
   * 令牌），不经 stdio 桥（Copilot 1.0.105 不接客户端给的 stdio 服务；T3 Code 94a53a2f79c3b61f3a94ac6a97311ce0deb69306）。默认
   * 不开：有的引擎声明了 http 却丢掉注入的 HTTP 服务（T3 记的 codex-acp 1.2.0、pi-acp）。
   */
  readonly mcpOverHttp?: boolean;
  /** `initialize` 请求的 `_meta`（Grok：`clientType: extension`，自动模式拦下的操作才会问客户端）。 */
  readonly initializeMeta?: Readonly<Record<string, unknown>>;
  /** `initialize` 的 `clientCapabilities._meta`（Copilot：订阅哪些原始会话事件，用来读额度）。 */
  readonly clientCapabilitiesMeta?: Readonly<Record<string, unknown>>;
  /**
   * 引擎自己的 ACP 扩展方法（方法名以 `_` 开头，acp-event-mapping.md §1.7）。`notifications` 与 `session/update` 一样在
   * SDK 之前按序截下，交给适配器的 `extNotification`；`requests` 登记给 SDK，交给适配器的 `extRequest`。没列出的扩展
   * 通知由 SDK 丢弃，扩展请求回 `Method not found`。
   */
  readonly extensions?: AcpExtensions;
  /**
   * 交给用户的审批选项（`session/request_permission` 的 `options` 已转成 `ApprovalOption`）。不给时原样全部交出；
   * Grok 去掉对整个项目长期有效的授权（grok-event-mapping.md §5）。返回空数组时按原样交出。
   */
  approvalOptions?(options: ApprovalOption[]): ApprovalOption[];
  /**
   * 可选：`session/update` 进映射之前的整理（Antigravity：给工具负载设上限、去掉图片数据），按引擎写出的顺序同步调用，
   * 不得抛错。
   */
  normalizeUpdate?(notification: AcpSessionNotification): AcpSessionNotification;
  /**
   * 用户消息里的图片（0.28.0）：`true` 时适配器声明 `acceptsImages`，图片发成 ACP 的 `image` 内容块（base64，文本在前，同 T3
   * Code 的 ACP 适配器）。不看 `initialize` 的 `promptCapabilities.image`：Grok 报 `false` 却收图片（T3 的
   * supportsImagePrompts），dsh 报的值取决于插件的默认模型，Wevir 不给它开。
   */
  readonly images?: boolean;
}

export interface AcpExtensions {
  readonly requests?: readonly string[];
  /** 初始化要等客户端回答的扩展请求，不能缓冲到 SDK 接管之后。 */
  readonly duringInitialize?: boolean;
  readonly notifications?: readonly string[];
}

export type AcpEngineCapabilities = Omit<
  AdapterCapabilities,
  'incrementalStream' | 'subagents' | 'steer'
>;

/**
 * 工具展示（domain-model.md §7）。ACP 的 `kind`、`locations` 各引擎给得不一样（dsh 的 `kind` 恒为 `other`），
 * 所以由引擎决定：`toolName` 是 `tool_call.title`，`rawInput` 是模型给的参数，`update` 是整条更新（要看
 * `kind`、`locations` 的引擎从这里取）。
 */
export interface AcpToolPresentation {
  display(toolName: string, rawInput: unknown, update: AcpSessionUpdate): ToolDisplay;
  /** 这次工具调用若是写待办（完整列表），返回条目；否则 undefined，不发 `todo.updated`。 */
  todos?(toolName: string, rawInput: unknown): TodoItem[] | undefined;
  /**
   * 引擎用 ACP `plan` 更新报完整的待办列表时（Grok：`todo_write` 可以只给改动的几项，合并后的列表随后以 `plan` 发出）：
   * 这个工具调用是否写待办。`plan` 记在本回合最近一个这样的调用上，发 `todo.updated`；没有这一项的引擎 `plan` 保留为
   * `engine.raw`（acp-event-mapping.md §1.6）。
   */
  isPlanTool?(toolName: string): boolean;
}

/**
 * 路由（ADR-0001 补记 5）：一个引擎进程承载多个 Provider，每个会话在 `session/new` / `session/resume` 之后用
 * `session/set_config_option` 选定自己的模型与推理强度。
 */
export interface AcpRouteCodec {
  /**
   * 怎样换模型：`config_option`（默认，dsh）用 `session/set_config_option`；`set_model`（Grok）用 ACP 的
   * `session/set_model`，推理强度放在同一请求的 `_meta.reasoningEffort` 里。两种都从 `configOptions` 读当前值。
   */
  readonly modelMethod?: 'config_option' | 'set_model';
  /** 选模型的 config option（dsh：`model`）。 */
  readonly modelOption: string;
  /**
   * 可选：按 ACP 的选项类别找模型选项（Copilot：`model`），`configOptions` 里有这一类的 select 时用它的 ID，没有时用
   * `modelOption`。
   */
  readonly modelCategory?: string;
  /** 选推理强度的 config option（dsh：`reasoning_effort`）；没有就不设、不读。 */
  readonly reasoningEffortOption?: string;
  /** `set_model` 可以从引擎的模型目录预先读出目标模型的可用档位。 */
  offeredReasoningEfforts?(initialize: unknown, modelId: string): readonly string[] | undefined;
  /**
   * 可选：建会话与恢复后总是写一次选定的模型，即使引擎报的当前值已经是它（Copilot：`session/new` 报的是内置的默认值，不是
   * 它实际要跑的模型，github/copilot-cli#5363；T3 Code #35199）。会话中换模型照常只在值不同时写。
   */
  readonly alwaysSetModel?: boolean;
  /** 动态目录可能落后于服务端，未列出的模型交给运行体校验（Antigravity）。 */
  readonly allowUnlistedModel?: boolean;
  /**
   * `SessionConfig` 的 Provider 与模型 → 模型选项的值。undefined 表示用引擎会话当前的模型，不换（Grok 的 `grok-build`：
   * CLI 的产品名，不是模型 ID）。
   */
  encode(providerId: string, modelId: string): string | undefined;
  /** 模型选项的值 → 模型 ID；解析不了返回 undefined（Host 用请求值）。 */
  decodeModel(value: string): string | undefined;
}

export type TurnErrorCategory = TurnFailedEvent['category'];

export interface ClassifiedTurnError {
  category: TurnErrorCategory;
  /** 引擎原文（ACP 错误的 `message`），不截断；适配器发出 `turn.failed` 前只遮盖像密钥的片段。 */
  message: string;
  code?: number;
  usageLimit?: TurnFailedEvent['usageLimit'];
}

export type ResumeFailure =
  /** 再试也恢复不了：适配器报 `session_lost`，Host 把会话标为只读。 */
  | { kind: 'lost'; reason: SessionLostReason }
  /** cwd 与创建时不一致：工作区目录被移走、删除或换成了别处的链接。 */
  | { kind: 'cwd_mismatch' }
  /** 会话仍挂在本进程上（适配器以为它已关闭：之前的 `session/close` 失败过）：沿用。 */
  | { kind: 'already_active' }
  | { kind: 'unknown' };

export interface ClassifiedResumeError {
  failure: ResumeFailure;
  /** 引擎原文，不截断、不改写；进 `AdapterError.message`。 */
  message: string;
  code?: number;
}
