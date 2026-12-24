// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code packages/provider-cursor/src/server/adapter.ts（makeCursorAgentOptions、cursorRuntimeAgentPolicy、
// openAgent、startTurn、interruptTurn）、CursorAgentSdk.ts、driver.ts
// 来源提交 ec1313c8f8333292506f05a355bb72d308a455d8
// Copyright (c) 2026 T3 Tools Inc.
// 修改：Effect 改写成普通 TS 的 AgentRuntimeAdapter；去掉 T3 的 MCP 服务、skills、附件与计划模式；权限模式改按 Wevir 的三种映射；
// 换权限时重新打开 agent；取消 10 秒确认不了时自己按取消结算。跟进 T3 be1d066732：回合已经结束后 SDK 迟到的恢复失败不算回合失败；
// 跟进 T3 8298664e9e：用量到了上限时回合失败带 `usageLimit`，之前先重读账号的用量；跟进 T3 8c15be97dd：找遗留的 run 时读完
// listRuns 的每一页；跟进 T3 d3ef7e8e52：没选的模型参数带上目录里的默认值；跟进 c165587702：回合结束时从检查点报上下文用量；跟进
// d313b2aff3 与 0b308312d5 的检查点判断：在第一个检查点之前取消的 run 被 Cursor 丢掉，下一条消息带上它的请求；跟进 cc97303381：
// mcp.json 里用了 `${workspaceFolder}` 等变量的服务展开后随每次 send 交出（workspace-mcp.ts）。
// 手动压缩照 c8a601c0dfa5c7626e51e06d727076f6b840a005（CursorAgentSdk.ts、adapter.ts）的 summarize()；回合后的恢复失败包含
// 连接反复失败照 b9c310971001a4b0ca3010ddb13af4d028c60acc（#41176）。
//
// Cursor 引擎（订阅来源 `cursor`，ADR-0005 补记 14，docs/architecture/cursor-event-mapping.md）：经官方 `@cursor/sdk` 在 Host
// 进程里跑本地 agent。一个 Wevir 会话是一个 Cursor agent（引擎会话 ID = agentId），一个回合是一次 `agent.send` 开出的 run。
//
// Cursor 的 SDK 没有审批回调：工具调用要么在沙箱里直接做，要么交给 Cursor 的 Auto-review 分类器决定，要么不用沙箱（T3 的能力表
// supports*Approval 都是 false）。Wevir 的三种权限模式按语义映射到 `sandboxOptions.enabled` 与 `autoReview`（permissionPolicy）。

import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type {
  AgentOptions,
  InteractionUpdate,
  McpServerConfig,
  SDKModel,
  SDKUserMessage,
  SettingSource,
} from '@cursor/sdk';
import {
  AdapterError,
  type AgentEvent,
  type AgentInput,
  type AgentRuntimeAdapter,
  APP_TOOLS_SERVER,
  type ApprovalDecision,
  type AppToolsEndpoint,
  type EngineRuleFiles,
  type EngineSession,
  type EngineToolClass,
  type EngineToolEnforcement,
  EventHub,
  isAdapterError,
  type PendingApproval,
  type PermissionMode,
  type SessionConfig,
  type TurnFailedEvent,
  trimSessionCache,
} from '@wevir/runtime-adapter';
import { CursorAccounts } from './accounts.js';
import { cursorCredentialsPath } from './credentials.js';
import {
  adapterError,
  errorMessage,
  isActiveRunConflict,
  isAgentNotFound,
  isAuthenticationFailure,
  isCancellationError,
  isUsageLimitError,
} from './errors.js';
import { CursorTurnMapper } from './mapping.js';
import { AUTO_MODEL_ID, modelSelection } from './models.js';
import {
  CURSOR_SDK_VERSION,
  type CursorAgentHandle,
  type CursorRun,
  type CursorSdk,
  loadCursorSdk,
} from './sdk.js';
import type { CursorSdkInstaller } from './sdk-install.js';
import { workspaceMcpServers } from './workspace-mcp.js';

/** 等取消确认的时限（T3 的 interruptTurn 等 10 秒）。 */
export const CANCEL_TIMEOUT_MS = 10_000;
/** 回合撞上用量上限时最多等多久重读账号的用量。 */
export const USAGE_REFRESH_TIMEOUT_MS = 5_000;
/** 读 SDK 本地存储（检查点、run 记录）与工作区 mcp.json 最多等多久；超时按读不到处理。 */
export const STORE_READ_TIMEOUT_MS = 5_000;

/** 告警与日志出口；Host 的 Logger 满足这个接口（`addSecret` 登记 API Key，日志里抹掉）。 */
export interface CursorAdapterLogger {
  warn(message: string, fields?: Record<string, unknown>): void;
  info?(message: string, fields?: Record<string, unknown>): void;
  addSecret?(value: string): void;
}

export interface CursorAdapterOptions {
  /** Wevir 数据目录（绝对路径）；登录铸出的 API Key 存在其中的 `engines/cursor/auth.json`。 */
  home: string;
  logger?: CursorAdapterLogger;
  /** Host 进程的环境变量（`CURSOR_API_KEY`）；省略时当作空。 */
  env?: NodeJS.ProcessEnv;
  /**
   * 0.63.0：添加的账号把铸出的 API Key 存在这里（`<数据目录>/accounts/<id>/cursor/auth.json`）；省略时是首个账号的
   * `engines/cursor/auth.json`。
   */
  credentialsPath?: string;
  /**
   * 安装包不带 SDK 时的安装器（sdk-install.ts，Host 的各个 Cursor 账号共用一个）：SDK 从它装好的目录加载，没装时账号报
   * `installed: false`、`account.install` 经它下载。省略时用 Host 自己解析得到的 SDK（开发环境经 pnpm 装的）。
   */
  sdkInstaller?: CursorSdkInstaller;
  /** 测试用：换掉 SDK。 */
  sdk?: () => Promise<CursorSdk>;
  cancelTimeoutMs?: number;
  loginTimeoutMs?: number;
  /** 测试用：换掉 `process.platform`（Windows 只有完全访问）。 */
  platform?: NodeJS.Platform;
  /** 测试用：换掉用户主目录（`~/.cursor/mcp.json` 与 `mcp-disabled.json`）。 */
  userHome?: string;
}

/** CursorAdapter 声明的权限模式。 */
export const PERMISSION_MODES: readonly PermissionMode[] = [
  'on_request',
  'auto_review',
  'full_access',
];

/**
 * 本平台能用的权限模式：请求批准与自动审核要 Cursor 的沙箱，SDK（1.0.35）在 Windows 上一律报沙箱不支持，所以 Windows 只有
 * 完全访问（维护者 2026-10-29 定）。
 */
export function cursorPermissionModes(
  platform: NodeJS.Platform = process.platform,
): readonly PermissionMode[] {
  return platform === 'win32' ? ['full_access'] : PERMISSION_MODES;
}

/** 会话的权限模式在本平台用不了时给人看的原因。 */
export const WINDOWS_FULL_ACCESS_ONLY =
  "Cursor on Windows runs only in full access: Cursor's sandbox, which request approval and auto review need, is not available on Windows. Switch this session to full access.";

/**
 * 权限模式 → SDK 的本地选项（cursor-event-mapping.md §3.2）。SDK 不能问用户，所以：
 * - `on_request`：在 Cursor 的沙箱里做，不开 Auto-review，沙箱外的操作没人批准就不做（越界的不问也不做）；
 * - `auto_review`：沙箱加 Cursor 的 Auto-review（分类器替用户判断越界的操作，对应“先由模型审查”）；
 * - `full_access`：不用沙箱、不审查。
 * T3 的 cursorRuntimeAgentPolicy 是同一组开关（approval-required 开 Auto-review，full-access 关沙箱）。
 */
export function permissionPolicy(mode: PermissionMode | undefined): {
  autoReview: boolean;
  sandboxEnabled: boolean;
} {
  switch (mode) {
    case 'full_access':
      return { autoReview: false, sandboxEnabled: false };
    case 'auto_review':
      return { autoReview: true, sandboxEnabled: true };
    default:
      return { autoReview: false, sandboxEnabled: true };
  }
}

/**
 * 本地 agent 读的 Cursor 设置层，与 Cursor CLI 相同：项目与用户的规则、skills、hooks、MCP，团队与 MDM 的策略，账号的插件（T3 的
 * CURSOR_AGENT_SETTING_SOURCES）。不写时 SDK 一层都不读。沙箱策略文件总会读，hooks 只能拒绝或询问（本地 run 把询问当拒绝），
 * 这些层放宽不了上面的沙箱与审查设置。
 */
export const SETTING_SOURCES: readonly SettingSource[] = [
  'project',
  'user',
  'team',
  'mdm',
  'plugins',
];

/**
 * 角色关掉的引擎工具类别 → SDK 的工具名（`AgentOptions.disallowedTools`，SDK 1.0.35 的 `ToolName`：agent proto 里 `tool` 的各个
 * `*ToolCall` 去掉后缀，见打包的 tools-option.ts）。`shell` 是一组，连带往 shell 的 stdin 写。
 */
const CURSOR_TOOLS_OF_CLASS: Readonly<Record<EngineToolClass, readonly string[]>> = {
  read: ['read', 'grep', 'glob', 'ls', 'semSearch', 'readLints'],
  edit: ['edit', 'delete', 'applyAgentDiff'],
  shell: ['shell'],
  web: ['webSearch', 'webFetch', 'fetch'],
};

/**
 * 角色关掉的引擎工具（`SessionConfig.engineTools`）→ `disallowedTools`。SDK 的限制只管主循环，`task` 开出的子 agent 用它们自己的
 * 工具，所以关掉任何一类时连 `task` 一起关。不持久在 agent 上，每次打开（新建、恢复、换权限重开）都要给。
 */
export function disallowedTools(denied: readonly EngineToolClass[] | undefined): string[] {
  if (denied === undefined || denied.length === 0) return [];
  return [...denied.flatMap((kind) => CURSOR_TOOLS_OF_CLASS[kind]), 'task'];
}

/**
 * 会话的配置 → `Agent.create` / `Agent.resume` 的选项（T3 的 makeCursorAgentOptions；T3 自己的 MCP 服务换成 Wevir 的应用级工具，
 * 0.30.0，cursor-event-mapping.md §7）。
 */
export function agentOptions(input: {
  apiKey: string;
  cwd: string;
  modelId: string;
  reasoningEffort?: string;
  fast?: boolean;
  permissionMode?: PermissionMode;
  catalog?: readonly SDKModel[];
  appTools?: AppToolsEndpoint;
  deniedTools?: readonly EngineToolClass[];
}): AgentOptions {
  const policy = permissionPolicy(input.permissionMode);
  const disallowed = disallowedTools(input.deniedTools);
  return {
    model: modelSelection(input.modelId, input.reasoningEffort, input.fast, input.catalog),
    name: 'Wevir',
    mode: 'agent',
    apiKey: input.apiKey,
    local: {
      cwd: input.cwd,
      autoReview: policy.autoReview,
      settingSources: [...SETTING_SOURCES],
      sandboxOptions: { enabled: policy.sandboxEnabled },
      enableAgentRetries: true,
    },
    ...(disallowed.length > 0 && { disallowedTools: disallowed }),
    ...(input.appTools !== undefined && { mcpServers: appToolsServers(input.appTools) }),
  };
}

/** 应用级工具的 HTTP MCP 服务（0.30.0）。 */
function appToolsServers(appTools: AppToolsEndpoint | undefined): Record<string, McpServerConfig> {
  if (appTools === undefined) return {};
  return {
    [APP_TOOLS_SERVER]: {
      type: 'http',
      url: appTools.url,
      headers: { Authorization: `Bearer ${appTools.token}` },
    },
  };
}

interface SessionSettings {
  modelId: string;
  reasoningEffort?: string;
  fast?: boolean;
  permissionMode?: PermissionMode;
}

interface Turn {
  compact: boolean;
  /** 这个 run 交出的用户文字（含带上的被丢请求）；压缩时没有。 */
  prompt: string | undefined;
  run: CursorRun | undefined;
  mapper: CursorTurnMapper | undefined;
  cancelling: boolean;
  /** 已发出终结事件（或已放弃），之后的更新都不要。 */
  done: boolean;
  readonly settled: Promise<void>;
  readonly resolve: () => void;
}

interface Session {
  readonly id: string;
  readonly cwd: string;
  settings: SessionSettings;
  /** 应用级工具（0.30.0）：重新打开 agent 时照样挂上。 */
  appTools: AppToolsEndpoint | undefined;
  /** 角色关掉的引擎工具类别：重新打开 agent 时照样给（`disallowedTools` 不持久在 agent 上）。 */
  deniedTools: readonly EngineToolClass[] | undefined;
  /** 挂着的 agent；关闭、登出、dispose 之后是 undefined，要 `resumeSession`。 */
  agent: CursorAgentHandle | undefined;
  hub: EventHub<AgentEvent>;
  turn: Turn | undefined;
  /** 权限模式变了：下一个回合前按新设置重新打开 agent（沙箱与 Auto-review 只能在打开时给）。 */
  reopen: boolean;
  /** 刚恢复：第一条消息可能撞上上一个进程留下的 run（T3 的 abandonedRunRecoveryAvailable）。 */
  recoverAbandonedRun: boolean;
  /**
   * 上一个被取消的 run 与它的请求（T3 d313b2aff3）：Cursor 只从 run 的第一个检查点起保留它，之前取消的整个从对话里丢掉，
   * 下一条消息要带上它的请求（0b308312d5 先看 run 有没有自己的检查点）。
   */
  interrupted: { runId: string; text: string } | undefined;
}

export class CursorAdapter implements AgentRuntimeAdapter {
  readonly accounts: CursorAccounts;
  readonly permissionModes: readonly PermissionMode[];
  /** 应用级工具（0.30.0）：HTTP 的 MCP 服务交给 agent；Cursor 没有审批，工具直接调用。 */
  readonly appTools = true;
  /** 角色关掉的引擎工具：四类都从主循环的工具里去掉（`disallowedTools`）；沙箱里的命令照样能写工作区，靠权限模式。 */
  readonly engineToolEnforcement: EngineToolEnforcement = {
    classes: ['read', 'edit', 'shell', 'web'],
  };

  /**
   * 0.68.0：Cursor 的 SDK 从 cwd 一路往上读 `.cursor/rules`、AGENTS.md、CLAUDE.md 与 CLAUDE.local.md，仓库根的 .cursorrules（打包的
   * 689.js，`loadRulesFromDirAndAncestors`）；用户级的规则在 Cursor 的账号设置里，不是文件。SDK 的 `systemPrompt` 会整个换掉
   * Cursor 的提示词，不能用来补，所以补给的随下一条消息交。
   */
  ruleFiles(): EngineRuleFiles {
    return {
      user: [],
      project: ['agents', 'claude', 'cursor'],
      imports: false,
      instructions: false,
    };
  }

  /** 图片（0.28.0）：经 SDK 的 `images` 交给 Cursor，模型由它挑。 */
  acceptsImages(): boolean {
    return true;
  }
  readonly #options: CursorAdapterOptions;
  readonly #sdk: () => Promise<CursorSdk>;
  readonly #sessions = new Map<string, Session>();
  #disposed = false;

  constructor(options: CursorAdapterOptions) {
    this.#options = options;
    this.permissionModes = cursorPermissionModes(options.platform);
    const installer = options.sdkInstaller;
    this.#sdk =
      options.sdk ??
      (installer === undefined
        ? () => loadCursorSdk()
        : async () => {
            const installation = await installer.active();
            if (installation === undefined) {
              throw new Error('the Cursor SDK is not installed; install it in Settings');
            }
            return loadCursorSdk(installation.root);
          });
    const logger = options.logger;
    this.accounts = new CursorAccounts({
      sdk: () => this.#sdk(),
      ...(installer !== undefined && { installer }),
      credentialsPath: options.credentialsPath ?? cursorCredentialsPath(options.home),
      ...(options.env !== undefined && { env: options.env }),
      ...(logger?.addSecret !== undefined && { addSecret: (value) => logger.addSecret?.(value) }),
      onSignedOut: () =>
        this.#detachAll('signed out of Cursor; sign in again and resume the session'),
      ...(options.loginTimeoutMs !== undefined && { loginTimeoutMs: options.loginTimeoutMs }),
    });
  }

  async createSession(config: SessionConfig): Promise<EngineSession> {
    this.#alive();
    await checkCwd(config.cwd);
    const settings = settingsOf(config);
    const apiKey = await this.accounts.requireApiKey();
    const sdk = await this.#loadSdk();
    const options = agentOptions({
      apiKey,
      cwd: config.cwd,
      ...settings,
      catalog: await this.#catalog(apiKey, settings),
      ...(config.appTools !== undefined && { appTools: config.appTools }),
      ...(config.engineTools !== undefined && { deniedTools: config.engineTools.denied }),
    });
    let agent: CursorAgentHandle;
    try {
      agent = await sdk.createAgent(options);
    } catch (error) {
      throw adapterError(error, 'agent create');
    }
    if (this.#disposed) {
      agent.close();
      throw new AdapterError('disposed', 'the Cursor adapter was disposed');
    }
    this.#sessions.set(agent.agentId, {
      id: agent.agentId,
      cwd: config.cwd,
      settings,
      appTools: config.appTools,
      deniedTools: config.engineTools?.denied,
      agent,
      hub: new EventHub(),
      turn: undefined,
      reopen: false,
      recoverAbandonedRun: false,
      interrupted: undefined,
    });
    return engineSession(agent.agentId, settings);
  }

  async resumeSession(engineSessionId: string, config: SessionConfig): Promise<EngineSession> {
    this.#alive();
    const existing = this.#sessions.get(engineSessionId);
    if (existing?.agent !== undefined) return engineSession(engineSessionId, existing.settings);
    await checkCwd(config.cwd);
    const settings = settingsOf(config);
    const apiKey = await this.accounts.requireApiKey();
    const sdk = await this.#loadSdk();
    const options = agentOptions({
      apiKey,
      cwd: config.cwd,
      ...settings,
      catalog: await this.#catalog(apiKey, settings),
      ...(config.appTools !== undefined && { appTools: config.appTools }),
      ...(config.engineTools !== undefined && { deniedTools: config.engineTools.denied }),
    });
    let agent: CursorAgentHandle;
    try {
      agent = await sdk.resumeAgent(engineSessionId, options);
    } catch (error) {
      if (isAgentNotFound(error)) {
        throw new AdapterError('session_lost', `Cursor has no agent ${engineSessionId}`, {
          cause: error,
          lostReason: 'not_found',
        });
      }
      throw adapterError(error, 'agent resume');
    }
    if (this.#disposed) {
      agent.close();
      throw new AdapterError('disposed', 'the Cursor adapter was disposed');
    }
    this.#sessions.set(engineSessionId, {
      id: engineSessionId,
      cwd: config.cwd,
      settings,
      appTools: config.appTools,
      deniedTools: config.engineTools?.denied,
      agent,
      hub: new EventHub(),
      turn: undefined,
      reopen: false,
      recoverAbandonedRun: true,
      interrupted: undefined,
    });
    return engineSession(engineSessionId, settings);
  }

  subscribe(engineSessionId: string): AsyncIterable<AgentEvent> {
    this.#alive();
    return this.#attached(engineSessionId).hub.subscribe();
  }

  async send(engineSessionId: string, input: AgentInput): Promise<void> {
    return this.#startTurn(engineSessionId, input, false);
  }

  async steer(engineSessionId: string, steerId: string, input: AgentInput): Promise<void> {
    this.#alive();
    const session = this.#attached(engineSessionId);
    const turn = session.turn;
    const run = turn?.run;
    if (turn === undefined || turn.compact || turn.cancelling || turn.done || !run?.steer) {
      throw new AdapterError('steer_rejected', 'Cursor has no active run that can be steered');
    }
    const parts: string[] = [];
    for (const part of input.content) {
      if (part.type === 'image') {
        throw new AdapterError('steer_rejected', 'Cursor only accepts text when steering a run');
      }
      parts.push(part.text);
    }
    const text = parts.join('\n\n');
    if (text.trim() === '') throw new AdapterError('invalid_input', 'the message is empty');

    let delivered: boolean;
    try {
      delivered = await Promise.race([
        run.steer(text).then((outcome) => outcome === 'complete_delivered'),
        turn.settled.then(() => false),
      ]);
    } catch (error) {
      throw new AdapterError('steer_rejected', `Cursor steer failed: ${errorMessage(error)}`, {
        cause: error,
      });
    }
    // SDK 在消息进入回合后才确认。SDK 拒绝或回合已收尾时，让 Host 保留这条待发消息。
    if (!delivered || turn.done) {
      throw new AdapterError(
        'steer_rejected',
        'Cursor did not deliver the message to the active run',
      );
    }
    this.#emit(session, [{ type: 'turn.steered', engineSessionId, steerId }]);
  }

  async compact(engineSessionId: string): Promise<void> {
    return this.#startTurn(engineSessionId, { content: [] }, true);
  }

  async #startTurn(engineSessionId: string, input: AgentInput, compact: boolean): Promise<void> {
    this.#alive();
    const session = this.#attached(engineSessionId);
    if (session.turn !== undefined) {
      throw new AdapterError('session_busy', 'the Cursor agent is already running a turn');
    }
    const text = input.content
      .flatMap((part) => (part.type !== 'image' ? [part.text] : []))
      .join('\n\n');
    // 图片（0.28.0）：SDK 的 `SDKUserMessage.images`，base64（同 T3 Code 的 CursorAdapterV2）。
    // 只有文本时不让出事件循环。
    const reads = input.content.flatMap((part) =>
      part.type === 'image'
        ? [
            readFile(part.path).then((bytes) => ({
              data: bytes.toString('base64'),
              mimeType: part.mimeType,
            })),
          ]
        : [],
    );
    const images = reads.length === 0 ? [] : await Promise.all(reads);
    if (!compact && text.trim() === '' && images.length === 0) {
      throw new AdapterError('invalid_input', 'the message is empty');
    }
    // 没经过界面的会话（旧会话、接力过来的）可能还是请求批准：不替用户升成完全访问，说明原因。
    if (!this.permissionModes.includes(session.settings.permissionMode ?? 'on_request')) {
      throw new AdapterError('invalid_input', WINDOWS_FULL_ACCESS_ONLY);
    }

    let resolve: () => void = () => {};
    const settled = new Promise<void>((done) => {
      resolve = done;
    });
    const turn: Turn = {
      compact,
      prompt: undefined,
      run: undefined,
      mapper: undefined,
      cancelling: false,
      done: false,
      settled,
      resolve,
    };
    session.turn = turn;
    try {
      const apiKey = await this.accounts.requireApiKey();
      // 从 Auto 换到具体模型时不会重开 agent，目录可能还没读过。
      const catalog =
        compact && !session.reopen ? undefined : await this.#catalog(apiKey, session.settings);
      const agent = await this.#openAgent(session, apiKey, catalog);
      const dropped = compact ? undefined : await this.#droppedRequest(session);
      const prompt =
        dropped === undefined
          ? text
          : `Your previous turn was interrupted and is missing from your history. Some of its work may already be done. Its request was:\n\n${dropped}\n\nThe new message, which may continue or change that request:\n\n${text}`;
      turn.prompt = compact ? undefined : prompt;
      const message: string | SDKUserMessage =
        images.length === 0 ? prompt : { text: prompt, images };
      // send 时给的 mcpServers 换掉建 agent 时的那组，所以应用级工具也要一起给（T3 cc97303381）。
      const workspace = compact ? {} : await this.#workspaceMcpServers(session);
      const mcpServers =
        Object.keys(workspace).length === 0
          ? undefined
          : { ...workspace, ...appToolsServers(session.appTools) };
      // run 开出之前 SDK 就可能调 onDelta：先存着，有了 runId 再按顺序映射（T3 的 pendingUpdates）。
      const pending: InteractionUpdate[] = [];
      const onDelta = ({ update }: { update: InteractionUpdate }) => {
        if (turn.done) return;
        if (turn.mapper === undefined) pending.push(update);
        else this.#emit(session, turn.mapper.map(update));
      };
      const send = () =>
        compact
          ? agent.summarize()
          : agent.send(message, {
              model: modelSelection(
                session.settings.modelId,
                session.settings.reasoningEffort,
                session.settings.fast,
                catalog,
              ),
              mode: 'agent',
              ...(mcpServers !== undefined && { mcpServers }),
              onDelta,
            });
      let run: CursorRun;
      try {
        run = await send();
      } catch (error) {
        if (!session.recoverAbandonedRun || !isActiveRunConflict(error)) throw error;
        run = await this.#recoverAbandonedRun(session, apiKey, error, send);
      }
      session.recoverAbandonedRun = false;
      if (!compact) session.interrupted = undefined;
      if (turn.done) {
        // 等 run 开出的时候会话被关了或适配器被释放了。
        run.cancel().catch(() => {});
        return;
      }
      const mapper = new CursorTurnMapper(engineSessionId, run.id);
      turn.run = run;
      turn.mapper = mapper;
      if (compact) {
        this.#emit(session, [
          {
            type: 'context.compacting',
            engineSessionId,
            compactionId: run.id,
            trigger: 'manual',
          },
        ]);
      }
      for (const update of pending) this.#emit(session, mapper.map(update));
      if (turn.cancelling) run.cancel().catch(() => {});
      void this.#watch(session, turn, run, mapper);
    } catch (error) {
      if (session.turn === turn) session.turn = undefined;
      turn.done = true;
      turn.resolve();
      if (isAdapterError(error)) throw error;
      throw adapterError(error, 'send');
    }
  }

  async configureSession(
    engineSessionId: string,
    config: {
      modelId: string;
      reasoningEffort?: string;
      fast?: boolean;
      permissionMode?: PermissionMode;
    },
  ): Promise<void> {
    this.#alive();
    const session = this.#sessions.get(engineSessionId);
    if (session === undefined) {
      throw new AdapterError('session_not_found', `unknown Cursor agent ${engineSessionId}`);
    }
    const previous = permissionPolicy(session.settings.permissionMode);
    const next = permissionPolicy(config.permissionMode);
    session.settings = settingsOf(config);
    if (
      previous.autoReview !== next.autoReview ||
      previous.sandboxEnabled !== next.sandboxEnabled
    ) {
      session.reopen = true;
    }
  }

  async respondToApproval(
    engineSessionId: string,
    requestId: string,
    _decision: ApprovalDecision,
  ): Promise<void> {
    this.#alive();
    if (!this.#sessions.has(engineSessionId)) {
      throw new AdapterError('session_not_found', `unknown Cursor agent ${engineSessionId}`);
    }
    throw new AdapterError('approval_not_found', `Cursor has no approval ${requestId}`);
  }

  async listPendingApprovals(_engineSessionId?: string): Promise<PendingApproval[]> {
    this.#alive();
    return [];
  }

  async cancel(engineSessionId: string): Promise<void> {
    const session = this.#sessions.get(engineSessionId);
    const turn = session?.turn;
    if (session === undefined || turn === undefined || turn.done) return;
    turn.cancelling = true;
    if (turn.run !== undefined) {
      try {
        await turn.run.cancel();
      } catch (error) {
        if (!isCancellationError(error)) {
          this.#options.logger?.warn('Cursor run cancel failed', {
            engineSessionId,
            error: errorMessage(error),
          });
        }
      }
    }
    const timeoutMs = this.#options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const confirmed = await Promise.race([
      turn.settled.then(() => true),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    if (confirmed) return;
    // SDK 在时限内没结束这个 run：这边不再等它，按取消结算（T3 同样在 10 秒后自己收尾）。之后的更新都丢掉；下一条消息若撞上
    // 还没停的 run，按恢复的办法取消它再发。
    this.#options.logger?.warn('Cursor run did not stop in time; settling it as cancelled', {
      engineSessionId,
    });
    session.recoverAbandonedRun = true;
    if (turn.run !== undefined) this.#remember(session, turn, turn.run);
    this.#settle(session, turn, [
      ...(turn.mapper?.finish('cancelled') ?? []),
      { type: 'turn.settled', engineSessionId, outcome: 'cancelled', stopReason: 'cancelled' },
    ]);
  }

  async close(engineSessionId: string): Promise<void> {
    this.#alive();
    const session = this.#sessions.get(engineSessionId);
    if (session === undefined) {
      throw new AdapterError('session_not_found', `unknown Cursor agent ${engineSessionId}`);
    }
    if (session.agent === undefined) return;
    await this.cancel(engineSessionId);
    session.agent?.close();
    session.agent = undefined;
    session.hub.end();
    this.#sessions.delete(engineSessionId);
    this.#sessions.set(engineSessionId, session);
    trimSessionCache(
      this.#sessions,
      (held) =>
        held.agent === undefined && held.turn === undefined && !held.hub.awaitingFirstSubscriber,
    );
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    this.accounts.dispose();
    for (const session of this.#sessions.values()) {
      const turn = session.turn;
      if (turn !== undefined) {
        turn.done = true;
        turn.run?.cancel().catch(() => {});
        session.turn = undefined;
        turn.resolve();
      }
      session.agent?.close();
      session.agent = undefined;
      session.hub.end();
    }
    this.#sessions.clear();
  }

  // ── 回合 ─────────────────────────────────────────────────────────────────────

  /** 等 run 结束，发出终结事件（T3 的 startTurn 里 sdkRun.wait 之后的那一段）。 */
  async #watch(
    session: Session,
    turn: Turn,
    run: CursorRun,
    mapper: CursorTurnMapper,
  ): Promise<void> {
    const engineSessionId = session.id;
    let events: AgentEvent[];
    try {
      const result = await run.wait();
      if (turn.done) return;
      const lateResumeFailure = isResumeFailureAfterTurnEnded(mapper, result);
      if (lateResumeFailure) {
        this.#options.logger?.warn('Cursor gave up resuming a run whose turn had already ended', {
          engineSessionId,
          runId: run.id,
        });
      }
      const usageLimited =
        result.status === 'error' &&
        !lateResumeFailure &&
        !turn.cancelling &&
        runErrorCategory(result.error) !== 'missing_credentials' &&
        isUsageLimitError(result.error);
      if (usageLimited) {
        await this.#refreshUsage();
        if (turn.done) return;
      }
      // 没有进展的恢复写出的文字不是这个回合的回答。
      const answer = lateResumeFailure || turn.compact ? [] : mapper.finalResult(result.result);
      if (turn.cancelling || result.status === 'cancelled') {
        this.#remember(session, turn, run);
        events = [
          ...answer,
          ...mapper.finish('cancelled'),
          { type: 'turn.settled', engineSessionId, outcome: 'cancelled', stopReason: 'cancelled' },
        ];
      } else if (result.status === 'error' && !lateResumeFailure) {
        const message = result.error?.message || 'Cursor run failed';
        events = [
          ...answer,
          ...mapper.finish('failed'),
          {
            type: 'turn.failed',
            engineSessionId,
            category: runErrorCategory(result.error),
            message,
            ...(usageLimited && { usageLimit: {} }),
          },
        ];
      } else {
        const failure = mapper.reply.failure;
        events =
          failure === undefined
            ? [
                ...answer,
                ...mapper.finish('completed'),
                ...(turn.compact
                  ? [
                      {
                        type: 'context.compacted' as const,
                        engineSessionId,
                        compactionId: run.id,
                        trigger: 'manual' as const,
                      },
                    ]
                  : []),
                {
                  type: 'turn.settled',
                  engineSessionId,
                  outcome: 'completed',
                  stopReason: lateResumeFailure ? 'finished' : result.status,
                },
              ]
            : [
                ...answer,
                ...mapper.finish('failed'),
                { type: 'turn.failed', engineSessionId, category: 'provider', message: failure },
              ];
      }
    } catch (error) {
      if (turn.done) return;
      const cancelled = turn.cancelling || isCancellationError(error);
      const usageLimited =
        !cancelled && !isAuthenticationFailure(error) && isUsageLimitError(error);
      if (usageLimited) {
        await this.#refreshUsage();
        if (turn.done) return;
      }
      if (cancelled) this.#remember(session, turn, run);
      events = cancelled
        ? [
            ...mapper.finish('cancelled'),
            {
              type: 'turn.settled',
              engineSessionId,
              outcome: 'cancelled',
              stopReason: 'cancelled',
            },
          ]
        : [
            ...mapper.finish('failed'),
            {
              type: 'turn.failed',
              engineSessionId,
              category: isAuthenticationFailure(error)
                ? 'missing_credentials'
                : usageLimited
                  ? 'provider'
                  : 'unknown',
              message: errorMessage(error),
              ...(usageLimited && { usageLimit: {} }),
            },
          ];
    }
    // 回合报的用量是计费的（每一步都算），上下文用了多少只有检查点知道（T3 c165587702）。
    const fill = await this.#contextFill(session);
    if (turn.done) return;
    this.#settle(session, turn, fill === undefined ? events : [fill, ...events]);
  }

  /** 回合结束时上下文的用量：agent 最近的检查点里的 `tokenDetails`；没有检查点、读不到或没有上限时不报。 */
  async #contextFill(session: Session): Promise<AgentEvent | undefined> {
    try {
      const sdk = await this.#loadSdk();
      const checkpoint = await within(sdk.loadCheckpoint(session.id, session.cwd));
      const details = (
        checkpoint as { tokenDetails?: { usedTokens?: unknown; maxTokens?: unknown } }
      )?.tokenDetails;
      const used = details?.usedTokens;
      const max = details?.maxTokens;
      // 没设的 protobuf 消息读出来是 0。
      if (!isTokenCount(used) || !isTokenCount(max) || max === 0) return undefined;
      return {
        type: 'usage.updated',
        engineSessionId: session.id,
        contextUsed: used,
        contextSize: max,
      };
    } catch (error) {
      this.#options.logger?.warn('Cursor context usage unavailable', {
        engineSessionId: session.id,
        error: errorMessage(error),
      });
      return undefined;
    }
  }

  /** 记下被取消的 run 的请求，下一条消息看它有没有被 Cursor 丢掉。 */
  #remember(session: Session, turn: Turn, run: CursorRun): void {
    if (turn.prompt === undefined || turn.prompt.trim() === '') return;
    session.interrupted = { runId: run.id, text: turn.prompt };
  }

  /**
   * 上一个被取消的 run 的请求，在它被 Cursor 丢掉时（run 没有自己的检查点：最近的检查点还是开始时那个，T3 0b308312d5）；
   * 有检查点时它还在对话里，不带。读不到 run 记录时照带（宁可重复，不丢请求）。
   */
  async #droppedRequest(session: Session): Promise<string | undefined> {
    const interrupted = session.interrupted;
    if (interrupted === undefined) return undefined;
    try {
      const sdk = await this.#loadSdk();
      const run = await within(sdk.getRun(session.id, interrupted.runId, session.cwd));
      const latest = run?.latestCheckpointRef?.blobId;
      if (latest !== undefined && latest !== run?.startCheckpointRef?.blobId) {
        session.interrupted = undefined;
        return undefined;
      }
    } catch (error) {
      this.#options.logger?.warn(
        'Cursor run record unavailable; resending the interrupted request',
        {
          engineSessionId: session.id,
          error: errorMessage(error),
        },
      );
    }
    return interrupted.text;
  }

  /** 工作区 mcp.json 里要展开变量的服务（workspace-mcp.ts）；读不了时告警，交给 SDK 自己起。 */
  async #workspaceMcpServers(session: Session): Promise<Record<string, McpServerConfig>> {
    try {
      return await within(
        workspaceMcpServers(session.cwd, {
          env: this.#options.env ?? process.env,
          userHome: this.#options.userHome ?? homedir(),
        }),
      );
    } catch (error) {
      this.#options.logger?.warn('Cursor workspace MCP servers unresolved', {
        engineSessionId: session.id,
        error: errorMessage(error),
      });
      return {};
    }
  }

  /**
   * 回合撞上用量上限：先重读这个账号的用量（最多等 `USAGE_REFRESH_TIMEOUT_MS`，读不到就算了），Host 记下上限时好从刚读到的
   * 用量里补额度恢复的时刻（auto-continue.ts 的 completeUsageLimit）。
   */
  async #refreshUsage(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.accounts.refreshUsage('cursor').catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, USAGE_REFRESH_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
  }

  #settle(session: Session, turn: Turn, events: AgentEvent[]): void {
    if (turn.done) return;
    turn.done = true;
    this.#emit(session, events);
    if (session.turn === turn) session.turn = undefined;
    turn.resolve();
  }

  /**
   * 恢复的 agent 第一次发消息就撞上“already has active run”：上一个 Host 进程的 run 还登记着。找出它、取消、再发一次；找不到
   * 就照原样报错（T3 的 CursorAgentSdk.send）。
   */
  async #recoverAbandonedRun(
    session: Session,
    apiKey: string,
    conflict: unknown,
    send: () => Promise<CursorRun>,
  ): Promise<CursorRun> {
    session.recoverAbandonedRun = false;
    const sdk = await this.#loadSdk();
    // 本地存储按从旧到新列 run，还在跑的那个在最后一页，所以每一页都要读（T3 8c15be97dd）。
    let active: { id: string; status: string } | undefined;
    let cursor: string | undefined;
    do {
      const page = await sdk.listRuns(session.id, {
        cwd: session.cwd,
        apiKey,
        ...(cursor !== undefined && { cursor }),
      });
      active = page.items.findLast((candidate) => candidate.status === 'running') ?? active;
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    if (active === undefined) throw conflict;
    this.#options.logger?.warn('cancelling a Cursor run left over from an earlier process', {
      engineSessionId: session.id,
      runId: active.id,
    });
    await sdk.cancelRun(active.id, { cwd: session.cwd, apiKey });
    return send();
  }

  /** 会话的 agent；权限模式变了时按新设置重新打开（`Agent.resume`）。 */
  async #openAgent(
    session: Session,
    apiKey: string,
    catalog: SDKModel[] | undefined,
  ): Promise<CursorAgentHandle> {
    const agent = session.agent;
    if (agent === undefined) throw new AdapterError('session_closed', 'the Cursor agent is closed');
    if (!session.reopen) return agent;
    const sdk = await this.#loadSdk();
    const options = agentOptions({
      apiKey,
      cwd: session.cwd,
      ...session.settings,
      catalog,
      ...(session.appTools !== undefined && { appTools: session.appTools }),
      ...(session.deniedTools !== undefined && { deniedTools: session.deniedTools }),
    });
    let reopened: CursorAgentHandle;
    try {
      reopened = await sdk.resumeAgent(session.id, options);
    } catch (error) {
      throw adapterError(error, 'agent resume');
    }
    agent.close();
    session.agent = reopened;
    session.reopen = false;
    return reopened;
  }

  // ── 其他 ─────────────────────────────────────────────────────────────────────

  /** 登出：用着旧 Key 的会话都停下、脱开（T3：sign-out stops sessions that hold the credential），之后要登录再恢复。 */
  #detachAll(reason: string): void {
    for (const session of this.#sessions.values()) {
      if (session.agent === undefined) continue;
      const turn = session.turn;
      const events: AgentEvent[] = [];
      if (turn !== undefined && !turn.done) {
        turn.done = true;
        turn.run?.cancel().catch(() => {});
        events.push(...(turn.mapper?.finish('failed') ?? []));
        session.turn = undefined;
        turn.resolve();
      }
      events.push({
        type: 'engine.exited',
        engineSessionId: session.id,
        exitCode: null,
        signal: null,
        stderrTail: reason,
      });
      this.#emit(session, events);
      session.agent.close();
      session.agent = undefined;
      session.hub.end();
    }
  }

  /**
   * 模型参数（推理档位、快速模式与其余参数的默认值）换成 SDK 参数要模型列表：有缓存用缓存，没有时除 Auto 外读一次（失败就不带）。
   */
  async #catalog(apiKey: string, settings: SessionSettings): Promise<SDKModel[] | undefined> {
    const cached = this.accounts.cachedModels(apiKey);
    if (cached !== undefined || settings.modelId === AUTO_MODEL_ID) return cached;
    return this.accounts.catalogModels(apiKey).catch(() => undefined);
  }

  #emit(session: Session, events: readonly AgentEvent[]): void {
    for (const event of events) session.hub.emit(event);
  }

  #attached(engineSessionId: string): Session {
    const session = this.#sessions.get(engineSessionId);
    if (session === undefined) {
      throw new AdapterError('session_not_found', `unknown Cursor agent ${engineSessionId}`);
    }
    if (session.agent === undefined) {
      throw new AdapterError(
        'session_closed',
        `the Cursor agent ${engineSessionId} is not attached`,
      );
    }
    return session;
  }

  async #loadSdk(): Promise<CursorSdk> {
    try {
      return await this.#sdk();
    } catch (error) {
      throw new AdapterError(
        'engine_unavailable',
        `Cursor SDK failed to load: ${errorMessage(error)}`,
        {
          cause: error,
        },
      );
    }
  }

  #alive(): void {
    if (this.#disposed) throw new AdapterError('disposed', 'the Cursor adapter was disposed');
  }
}

function settingsOf(config: {
  modelId: string;
  reasoningEffort?: string;
  fast?: boolean;
  permissionMode?: PermissionMode;
}): SessionSettings {
  return {
    modelId: config.modelId,
    ...(config.reasoningEffort !== undefined && { reasoningEffort: config.reasoningEffort }),
    ...(config.fast === true && { fast: true }),
    ...(config.permissionMode !== undefined && { permissionMode: config.permissionMode }),
  };
}

function engineSession(engineSessionId: string, settings: SessionSettings): EngineSession {
  return {
    engineSessionId,
    modelId: settings.modelId,
    ...(settings.reasoningEffort !== undefined && { reasoningEffort: settings.reasoningEffort }),
    engineVersion: CURSOR_SDK_VERSION,
  };
}

/**
 * 工作目录要是存在的目录：SDK 在不存在的目录里起 shell 会变成进程级的 unhandled rejection（errors.ts 的
 * isCursorShellSpawnFailure），先在这里拦下。
 */
async function checkCwd(cwd: string): Promise<void> {
  if (cwd === '') throw new AdapterError('invalid_input', 'cwd is empty');
  const info = await stat(cwd).catch(() => undefined);
  if (info?.isDirectory() !== true) {
    throw new AdapterError('invalid_input', `${cwd} is not a directory`);
  }
}

/** run 以 error 结束时的归类：认证类是 missing_credentials，其余算模型服务（Cursor）那边的错。 */
/**
 * 回合结束后，可重试的流错误会让 SDK 在同一个 run 里从较早的检查点恢复；恢复一直没有进展时，它用这条错误结束 run，而回答早已
 * 交付（T3 be1d066732）；连接一直失败的重试用另一条原文（T3 b9c310971）。
 */
const POST_TURN_RETRY_ERRORS = new Set([
  'Agent turn stopped after repeated resume attempts made no progress',
  'Connection failed repeatedly',
]);

function isResumeFailureAfterTurnEnded(
  mapper: CursorTurnMapper,
  result: { status: string; error?: { message: string } },
): boolean {
  return (
    mapper.turnEnded &&
    result.status === 'error' &&
    POST_TURN_RETRY_ERRORS.has(result.error?.message ?? '')
  );
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** 最多等 `STORE_READ_TIMEOUT_MS`，超时抛错。 */
async function within<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out after ${STORE_READ_TIMEOUT_MS} ms`)),
          STORE_READ_TIMEOUT_MS,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function runErrorCategory(
  error: { message: string; code?: string } | undefined,
): TurnFailedEvent['category'] {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
  return /unauthenticated|unauthorized|authentication|api key/i.test(text)
    ? 'missing_credentials'
    : 'provider';
}
