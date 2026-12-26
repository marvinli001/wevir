// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts（权限模式、模型选择、提问）与
// provider/acp/AntigravityAcpSupport.ts（antigravityPermissionMode、applyAntigravityAcpModelSelection）
// 来源提交 ec1313c8f8333292506f05a355bb72d308a455d8；思考档位照 4432fbef71817c279290f86549be660af25005f2
// 会话元信息与回合错误照 ab8e488e10d883fa880b0ddcf01917b51839ab07（AntigravityAcpSupport.ts、AntigravityTurnOutcome.ts）；
// 没有动静的回合超时照 3f905cac2e4dd968684298673546aacca3323b1d（AntigravityAdapterV2.ts 的 `promptInactivityTimeout`）
// 会话中观察到非默认模型的思考档位照 dde7b49df1639f54178498c957967540ef361811（AntigravityProvider.ts）
// 回合用量参考 packages/provider-acp/src/server/adapter.ts 7a9fc05c500bf296018d84ade8f2a51141e18bc8。
// Copyright (c) 2026 T3 Tools Inc.
// 修改：建在 Wevir 的通用 ACP 适配器（AcpAdapter）上，一个进程承载全部会话。原生 CLI 固定为 default。
// Wevir 的推理档位对到运行体的 `thinking_level`；会话中换模型、档位与模式记下、
// 下一个回合开始前生效；不声明 fs 能力（T3 1.4.1 起也不再声明写文件，编辑用运行体自己的 diff），工具在运行体自己的环境里
// 执行，审批照 ACP 原样转交；没有 T3 的附件、子 agent 批次与文本生成。
//
// Antigravity 引擎的 AgentRuntimeAdapter（订阅来源 `antigravity`，docs/architecture/antigravity-event-mapping.md）。

import { AcpAdapter, type AcpSessionSetup, type AdapterLogger } from '@wevir/adapter-acp';
import {
  methods,
  type PromptResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@wevir/adapter-acp/sdk';
import {
  AdapterError,
  type AgentInput,
  type EngineRuleFiles,
  type EngineSession,
  isAdapterError,
  type PermissionMode,
  type SessionConfig,
  type TurnFailedEvent,
} from '@wevir/runtime-adapter';
import type { AppToolsBridge } from '@wevir/runtime-adapter/app-tools-bridge';
import { AntigravityAccounts } from './accounts.js';
import { ANTIGRAVITY_ENGINE, classifyAntigravityTurnError } from './engine.js';
import { AntigravityInstallation, type AntigravityInstallationOptions } from './installation.js';
import { antigravityThinkingOption, thinkingLevelFor } from './models.js';
import {
  type AntigravityLauncher,
  type AntigravityRuntimeContext,
  antigravityAccountPaths,
  antigravityPaths,
  createAntigravityProcess,
  validateAntigravityRuntime,
} from './process.js';
import { antigravityQuestion } from './protocol.js';
import { antigravityAppendsSystemPrompt, antigravitySessionMeta } from './session-meta.js';
import { AntigravityStepUsage } from './step-usage.js';
import { watchAntigravityPromptOutcome } from './turn-outcome.js';

const PERMISSION_CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
/** 回合结束时会话库里还有没结束的步骤：隔这么久再读一次（只再读一次，剩下的随下一个回合）。 */
const USAGE_RETRY_MS = 2_000;
/**
 * Antigravity 会让 `session/prompt` 一直挂着、不再发任何更新：这么久没有动静就结束回合并换掉进程（T3 同为 15 分钟）。长时间的
 * 工具调用与等用户的审批、提问不计时。
 */
const PROMPT_INACTIVITY_TIMEOUT_MS = 15 * 60_000;

/** Wevir 的权限模式 → Antigravity 的会话模式（T3 的 antigravityPermissionMode）。 */
export const ANTIGRAVITY_MODES: Readonly<Record<PermissionMode, string>> = Object.freeze({
  on_request: 'default',
  auto_review: 'default',
  full_access: 'yolo',
});

export interface AntigravityAdapterOptions {
  /** Wevir 的数据目录：运行体、profile 与临时目录都在 `<home>/engines/antigravity/` 下。 */
  home: string;
  logger?: AdapterLogger;
  env?: NodeJS.ProcessEnv;
  /**
   * 0.63.0：添加的账号：profile（登录凭据）、临时目录与模型缓存放在这里（`<数据目录>/accounts/<id>/antigravity`）；运行体仍是
   * `engines/antigravity/runtime` 里共用的那份。省略时是首个账号。
   */
  accountRoot?: string;
  /** BROWSER 钩子用的 Node；默认 Host 自己（process.execPath）。 */
  nodeExecutable?: string;
  /** 测试用：替换发行清单、下载与校验。 */
  installation?: Partial<Omit<AntigravityInstallationOptions, 'directory'>>;
  initializeTimeoutMs?: number;
  cancelTimeoutMs?: number;
  /** 应用级工具的 stdio 桥（0.30.0）：会话带 `appTools` 时经 ACP 挂上。 */
  appToolsBridge?: AppToolsBridge;
  /** 测试用：读用量的 fetch（accounts.ts、usage.ts）。 */
  usageFetch?: typeof fetch;
}

interface SessionSettings {
  providerId: string;
  configOptions: unknown;
  modes: unknown;
  permissionMode: PermissionMode;
  promptRules?: string;
  /** 会话中改了、下一个回合开始前才交给运行体的设置。 */
  pending?: { modelId: string; reasoningEffort?: string; permissionMode: PermissionMode };
  /** 运行体会话库里每次模型请求的 token（`step-usage.ts`）。 */
  usage: AntigravityStepUsage;
}

export class AntigravityAdapter extends AcpAdapter {
  readonly accounts: AntigravityAccounts;
  readonly permissionModes: readonly PermissionMode[] = ['on_request', 'full_access'];
  readonly installation: AntigravityInstallation;
  readonly #launcher: AntigravityLauncher;
  readonly #sessions = new Map<string, SessionSettings>();
  readonly #profile: string;
  readonly #usageTimers = new Set<NodeJS.Timeout>();

  async ruleFiles(): Promise<EngineRuleFiles> {
    await this.pendingRestart?.catch(() => {});
    const initialize = await this.process.start().catch(() => undefined);
    return {
      user: [],
      project: ['gemini', 'agents'],
      imports: false,
      instructions: antigravityAppendsSystemPrompt(initialize, this.#isNativeCli),
    };
  }

  constructor(options: AntigravityAdapterOptions) {
    const env = options.env ?? process.env;
    const logger: AdapterLogger = options.logger ?? {
      warn: (message, fields) =>
        process.stderr.write(
          `[adapter-antigravity] ${message}${fields === undefined ? '' : ` ${JSON.stringify(fields)}`}\n`,
        ),
    };
    const shared = antigravityPaths(options.home);
    const paths =
      options.accountRoot === undefined ? shared : antigravityAccountPaths(options.accountRoot);
    let accounts: AntigravityAccounts | undefined;
    const context: AntigravityRuntimeContext = {
      // 构造顺序：installation 在下面赋值，进程只在第一次用到时才启动。
      installation: undefined as unknown as AntigravityInstallation,
      paths,
      env,
      customPath: () => accounts?.customPath ?? null,
      logger,
      ...(options.nodeExecutable !== undefined && { nodeExecutable: options.nodeExecutable }),
      ...(options.initializeTimeoutMs !== undefined && {
        initializeTimeoutMs: options.initializeTimeoutMs,
      }),
    };
    const installation = new AntigravityInstallation({
      directory: shared.root,
      env,
      validate: (executable, version, signal) =>
        validateAntigravityRuntime(context, executable, version, signal),
      ...options.installation,
    });
    context.installation = installation;
    // 默认账号随 Host 启动。添加账号时其他进程仍可能在用刚换下的发布。
    if (options.accountRoot === undefined) void installation.removeInactiveReleases();
    let launcher: AntigravityLauncher | undefined;
    super({
      // 会话报要登录时账号改为未登录（登录过期、被撤销）。
      engine: {
        ...ANTIGRAVITY_ENGINE,
        classifyTurnError: (error) => {
          const classified = classifyAntigravityTurnError(error);
          if (classified.category === 'missing_credentials') accounts?.markSignInRequired();
          return classified;
        },
      },
      createProcess: (hooks) => {
        const created = createAntigravityProcess({ context, hooks, authenticate: 'session' });
        launcher = created.launcher;
        return created.process;
      },
      logger,
      promptInactivityTimeoutMs: PROMPT_INACTIVITY_TIMEOUT_MS,
      ...(options.cancelTimeoutMs !== undefined && { cancelTimeoutMs: options.cancelTimeoutMs }),
      ...(options.appToolsBridge !== undefined && { appToolsBridge: options.appToolsBridge }),
    });
    this.installation = installation;
    this.#profile = paths.profile;
    this.#launcher = launcher as AntigravityLauncher;
    accounts = new AntigravityAccounts({
      context,
      onSignedOut: async () => {
        // 旧进程里缓存着凭据：停掉它，挂着的会话脱开，下次用时以新的登录重新启动。
        await this.stopEngine('config_changed');
        await this.#launcher.cleanup();
      },
      ...(options.usageFetch !== undefined && { fetch: options.usageFetch }),
    });
    this.accounts = accounts;
    this.watchRuntime(accounts, (state) => {
      const running = this.#launcher.executable;
      return (
        running === undefined ||
        (state.executablePath === running.executablePath &&
          state.version === (running.version ?? undefined))
      );
    });
  }

  override async createSession(config: SessionConfig): Promise<EngineSession> {
    return this.#signInAware(async () =>
      this.#withRuntimeVersion(await super.createSession(config)),
    );
  }

  /** 新会话页选中 Antigravity 时预先启动并认证，第一条消息只等 `session/new`。 */
  async prewarm(): Promise<void> {
    this.assertUsable();
    try {
      await this.process.start();
    } catch (error) {
      if (isAdapterError(error, 'missing_credentials')) this.accounts.markSignInRequired();
      throw error;
    }
  }

  override async resumeSession(
    engineSessionId: string,
    config: SessionConfig,
  ): Promise<EngineSession> {
    return this.#signInAware(async () =>
      this.#withRuntimeVersion(await super.resumeSession(engineSessionId, config)),
    );
  }

  /** 会话中换模型、推理档位或权限模式：记下，下一个回合开始前交给运行体（AgentRuntimeAdapter.configureSession 的约定）。 */
  async configureSession(
    engineSessionId: string,
    config: { modelId: string; reasoningEffort?: string; permissionMode?: PermissionMode },
  ): Promise<void> {
    this.assertUsable();
    this.assertOpenSession(engineSessionId);
    const settings = this.#sessions.get(engineSessionId);
    if (settings === undefined) return;
    settings.pending = {
      modelId: config.modelId,
      ...(config.reasoningEffort !== undefined && { reasoningEffort: config.reasoningEffort }),
      permissionMode: config.permissionMode ?? 'on_request',
    };
  }

  override async send(engineSessionId: string, input: AgentInput): Promise<void> {
    const settings = this.#sessions.get(engineSessionId);
    const pending = settings?.pending;
    if (settings !== undefined && pending !== undefined) {
      this.assertUsable();
      this.assertOpenSession(engineSessionId);
      // 模型照通用适配器的路由选定（session/set_config_option `model`）。
      await this.applyRoute(engineSessionId, {
        providerId: settings.providerId,
        modelId: pending.modelId,
      });
      settings.configOptions = this.sessionConfigOptions(engineSessionId);
      await this.#applyThinking(engineSessionId, settings, pending.reasoningEffort);
      await this.#applyMode(engineSessionId, settings, pending.permissionMode);
      // 会话里选过非默认模型：记下它报的思考档位，模型列表下次刷新时不必再逐个探测。
      this.accounts.noteSessionModels(settings.configOptions);
      if (settings.pending === pending) settings.pending = undefined;
    }
    const rules = settings?.promptRules;
    return super.send(
      engineSessionId,
      rules && input.content.length > 0
        ? { ...input, content: [{ type: 'text', text: rules }, ...input.content] }
        : input,
    );
  }

  /** 回答 Antigravity 借审批方法发来的提问（`interaction_*`，见 `interceptPermission`）。 */
  async respondToQuestion(
    engineSessionId: string,
    requestId: string,
    answers: Record<string, string[]>,
  ): Promise<void> {
    this.assertUsable();
    this.answerQuestion(engineSessionId, requestId, answers);
  }

  override async dispose(): Promise<void> {
    for (const timer of this.#usageTimers) clearTimeout(timer);
    this.#usageTimers.clear();
    await super.dispose();
    await this.accounts.dispose();
    await this.#launcher.cleanup();
    this.#sessions.clear();
  }

  protected override async afterActivation(
    engineSessionId: string,
    config: SessionConfig,
    setup: AcpSessionSetup,
  ): Promise<unknown> {
    const usage = new AntigravityStepUsage(this.#profile, engineSessionId);
    const settings: SessionSettings = {
      providerId: config.providerId,
      configOptions: setup.configOptions,
      modes: setup.modes,
      permissionMode: 'on_request',
      ...(config.ruleInstructions &&
        !antigravityAppendsSystemPrompt(this.process.initializeResponse, this.#isNativeCli) && {
          promptRules: config.ruleInstructions,
        }),
      usage,
    };
    await this.#applyThinking(engineSessionId, settings, config.reasoningEffort);
    await this.#applyMode(engineSessionId, settings, config.permissionMode ?? 'on_request');
    usage.start();
    this.#sessions.set(engineSessionId, settings);
    this.accounts.noteSessionModels(settings.configOptions);
    return settings.configOptions;
  }

  // 1.5 的 inputTokens 已扣除缓存命中。标准用量覆盖本回合，会话库从下一步继续读。
  protected override recordPromptUsage(
    id: string,
    usage: NonNullable<PromptResponse['usage']>,
  ): void {
    super.recordPromptUsage(id, {
      ...usage,
      inputTokens: usage.inputTokens + (usage.cachedReadTokens ?? 0),
    });
  }

  protected override sessionMeta(config: SessionConfig): Record<string, unknown> | undefined {
    return antigravitySessionMeta(
      this.process.initializeResponse,
      this.#isNativeCli,
      config.ruleInstructions,
      this.appTools === true && config.appTools !== undefined,
    );
  }

  protected override refreshUsage(): Promise<void> {
    return this.accounts.refreshUsage('antigravity');
  }

  protected override watchPromptOutcome(
    engineSessionId: string,
  ): (response: PromptResponse) => TurnFailedEvent | undefined {
    return watchAntigravityPromptOutcome(this.#profile, engineSessionId);
  }

  /**
   * 回合结束后读运行体会话库里这个回合的模型请求，报 `usage.recorded`（运行体不经 ACP 报分项用量，见 `step-usage.ts`）。
   * 不在结算里同步读：先让出事件循环；还有没结束的步骤时隔 `USAGE_RETRY_MS` 再读一次。
   */
  protected override afterTurn(engineSessionId: string, usageRecorded: boolean): void {
    const usage = this.#sessions.get(engineSessionId)?.usage;
    if (usage === undefined) return;
    if (usageRecorded) {
      usage.start();
      return;
    }
    const read = (retry: boolean) => {
      const timer = setTimeout(
        () => {
          this.#usageTimers.delete(timer);
          const result = usage.read();
          for (const entry of result.usage) this.recordUsage(engineSessionId, entry);
          if (result.pending && retry) read(false);
        },
        retry ? 0 : USAGE_RETRY_MS,
      );
      timer.unref?.();
      this.#usageTimers.add(timer);
    };
    read(true);
  }

  /**
   * `interaction_*` 的 `session/request_permission` 是向用户的单选题（T3 的 extractAntigravityUserInputQuestion）：经
   * `requestAnswers` 报 `question.requested`，回答（Host 已按问题核对过）换成引擎要的选项 ID 再回复。换不上或提问被取消时
   * 回复 cancelled。
   */
  protected override interceptPermission(
    params: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> | undefined {
    const question = antigravityQuestion(params);
    if (question === undefined) {
      if (!this.#isNativeCli) return undefined;
      // 引擎的持久授权会跳过下一次 ACP 回调，长期规则由 Host 管理。
      const options = params.options
        .filter((option) => option.kind === 'allow_once' || option.kind === 'reject_once')
        .map((option) => ({ optionId: option.optionId, label: option.name, kind: option.kind }));
      const allowOnce = options.find((option) => option.kind === 'allow_once');
      if (
        allowOnce !== undefined &&
        this.#sessions.get(params.sessionId)?.permissionMode === 'full_access'
      ) {
        return Promise.resolve({ outcome: { outcome: 'selected', optionId: allowOnce.optionId } });
      }
      if (options.length === 0) return Promise.resolve(PERMISSION_CANCELLED);
      return this.requestApproval(
        params.sessionId,
        params.toolCall.toolCallId,
        options,
        signal,
      ).then(
        (optionId): RequestPermissionResponse =>
          optionId === undefined
            ? PERMISSION_CANCELLED
            : { outcome: { outcome: 'selected', optionId } },
      );
    }
    return this.requestAnswers(
      params.sessionId,
      params.toolCall.toolCallId,
      question.questions,
      signal,
    ).then((answers) => {
      if (answers === undefined) return PERMISSION_CANCELLED;
      const response = question.respond(answers);
      if (response === undefined) {
        this.logger.warn('Antigravity 提问的回答对不上选项，回复 cancelled', {
          engineSessionId: params.sessionId,
          toolCallId: params.toolCall.toolCallId,
        });
        return PERMISSION_CANCELLED;
      }
      return response;
    });
  }

  async #signInAware(run: () => Promise<EngineSession>): Promise<EngineSession> {
    try {
      return await run();
    } catch (error) {
      if (isAdapterError(error, 'missing_credentials')) this.accounts.markSignInRequired();
      throw error;
    }
  }

  get #isNativeCli(): boolean {
    return this.#launcher.executable?.kind === 'native';
  }

  #withRuntimeVersion(session: EngineSession): EngineSession {
    const engineVersion =
      this.#launcher.executable?.version ??
      this.process.initializeResponse?.agentInfo?.version.replace(/^agy_acp_server_/u, '');
    return engineVersion === undefined ? session : { ...session, engineVersion };
  }

  /**
   * 会话的思考档位（T3 的 thinking levels）：当前模型有 `thought_level` 选项时把 Wevir 的推理档位换成它提供的运行体档位，
   * 与当前值不同就 `session/set_config_option`。没给档位时沿用运行体的默认；模型没有档位或没有这一档时告警，不换。
   */
  async #applyThinking(
    engineSessionId: string,
    settings: SessionSettings,
    effort: string | undefined,
  ): Promise<void> {
    if (effort === undefined) return;
    const option = antigravityThinkingOption(settings.configOptions);
    const level = option === undefined ? undefined : thinkingLevelFor(effort, option.values);
    if (option === undefined || level === undefined) {
      this.logger.warn('Antigravity 的这个模型没有这个思考档位，沿用当前档位', {
        engineSessionId,
        effort,
        available: option?.values ?? [],
      });
      return;
    }
    if (option.currentValue === level) return;
    try {
      settings.configOptions = await this.setSessionConfigOption(engineSessionId, option.id, level);
    } catch (error) {
      throw new AdapterError(
        'invalid_input',
        `Antigravity 选不上思考档位 ${level}：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  /**
   * 会话的权限模式：mode 类 config option（`category: "mode"`，Antigravity 的 `mode`）在就用 `session/set_config_option`，
   * 只有 ACP `modes` 时用 `session/set_mode`（T3 AcpSessionRuntime 的 setMode）。运行体没有这个模式时告警，不换。
   */
  async #applyMode(
    engineSessionId: string,
    settings: SessionSettings,
    permissionMode: PermissionMode,
  ): Promise<void> {
    if (this.#isNativeCli) {
      await this.#applyNativeMode(engineSessionId, settings);
      settings.permissionMode = permissionMode;
      return;
    }
    const modeId = ANTIGRAVITY_MODES[permissionMode];
    const connection = this.process.connection;
    const option = modeOption(settings.configOptions);
    if (option !== undefined) {
      if (option.currentValue === modeId) return;
      if (!option.values.includes(modeId))
        return this.#modeUnavailable(modeId, option.currentValue);
      settings.configOptions = await this.setSessionConfigOption(
        engineSessionId,
        option.id,
        modeId,
      );
      const applied = modeOption(settings.configOptions)?.currentValue;
      if (applied !== modeId) this.#modeUnavailable(modeId, applied ?? option.currentValue);
      return;
    }
    const modes = settings.modes as
      | { currentModeId?: unknown; availableModes?: Array<{ id?: unknown }> }
      | undefined;
    if (modes === undefined || modes === null || modes.currentModeId === modeId) return;
    if (!modes.availableModes?.some((mode) => mode.id === modeId)) {
      return this.#modeUnavailable(modeId, modes.currentModeId);
    }
    await connection.agent.request(methods.agent.session.setMode, {
      sessionId: engineSessionId,
      modeId,
    });
    settings.modes = { ...modes, currentModeId: modeId };
  }

  #modeUnavailable(modeId: string, current: unknown): void {
    if (modeId === 'default' && current !== undefined && current !== modeId) {
      throw new AdapterError(
        'engine_unavailable',
        'Antigravity could not switch to approval-required mode.',
      );
    }
    this.logger.warn('Antigravity 没有这个会话模式，沿用当前模式', { modeId, current });
  }

  async #applyNativeMode(engineSessionId: string, settings: SessionSettings): Promise<void> {
    const option = modeOption(settings.configOptions);
    const modes = settings.modes as
      | { currentModeId?: unknown; availableModes?: Array<{ id?: unknown }> }
      | undefined;
    const current = option?.currentValue ?? modes?.currentModeId;
    // One-mode releases omit modes. The private profile already selects default.
    if (current === undefined || current === 'default') return;
    const unavailable = () =>
      new AdapterError(
        'engine_unavailable',
        'Antigravity could not switch to its default approval mode.',
      );
    const agent = this.process.connection.agent;
    if (option !== undefined) {
      if (!option.values.includes('default')) throw unavailable();
      const result = await this.setSessionConfigOption(engineSessionId, option.id, 'default');
      const updated = modeOption(result)?.currentValue;
      if (updated !== undefined && updated !== 'default') throw unavailable();
      settings.configOptions = result;
    } else {
      if (!modes?.availableModes?.some((mode) => mode.id === 'default')) throw unavailable();
      await agent.request(methods.agent.session.setMode, {
        sessionId: engineSessionId,
        modeId: 'default',
      });
      settings.modes = { ...modes, currentModeId: 'default' };
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** mode 类的 select 选项（id、当前值、可选值）。 */
function modeOption(
  configOptions: unknown,
): { id: string; currentValue?: string; values: string[] } | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  const option = configOptions.find(
    (o) => isRecord(o) && o.category === 'mode' && o.type === 'select' && typeof o.id === 'string',
  ) as Record<string, unknown> | undefined;
  if (option === undefined) return undefined;
  const values: string[] = [];
  const collect = (entries: unknown) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      if (typeof entry.value === 'string') values.push(entry.value);
      else collect(entry.options);
    }
  };
  collect(option.options);
  return {
    id: option.id as string,
    ...(typeof option.currentValue === 'string' && { currentValue: option.currentValue }),
    values,
  };
}
