import { constants } from 'node:fs';
import { access, mkdir, realpath, stat } from 'node:fs/promises';
import { basename, isAbsolute, relative, sep } from 'node:path';
import type {
  ClientCapabilities,
  ClientIdentity,
  Environment,
  EnvironmentFolder,
  EnvironmentId,
  ErrorData,
  MethodName,
  MethodParams,
  MethodResult,
  MemorySource as ProtocolMemorySource,
  ProviderProfile,
  Session,
  SessionId,
  WevirEvent,
  Workspace,
  WorkspaceId,
} from '@wevir/protocol';
import {
  DEFAULT_REMOTE_SETTINGS,
  isOutputStyle,
  messageContentIssue,
  publicModelCatalog,
  resolveProviderModels,
  SyncStatusSchema,
  ZUV_API_PROVIDER_ID,
} from '@wevir/protocol';
import type { AgentRuntimeAdapter, ProviderConfig } from '@wevir/runtime-adapter';
import type {
  EnvironmentRecord,
  ProviderProfileRecord,
  SecretStore,
  Storage,
  WorkspaceRecord,
} from '@wevir/storage';
import { CHATGPT_PROVIDER_ID, type HostAccounts, mergeAccountModelSettings } from './accounts.js';
import type { ApprovalRuleService } from './approval-rules/service.js';
import type { AutomationService } from './automations/service.js';
import type { AssistantFolders } from './channels/assistants.js';
import type { ChannelService } from './channels/service.js';
import type { ChatFolders } from './chats.js';
import { sessionCheckpointRange, type TurnCheckpoints } from './checkpoints.js';
import type { ContextSearch } from './context-search.js';
import {
  readVariables,
  resolveVariables,
  toVariables,
  type VariableEntries,
  writeVariables,
} from './environment-variables.js';
import type { EpisodeService } from './episodes/service.js';
import { HostError, isHostError } from './errors.js';
import type { EventStore } from './event-store.js';
import type { ExternalImport } from './external-import/service.js';
import { type FileUrls, isServablePath } from './file-urls.js';
import { FileReadRejected, readFileChunk } from './files-read.js';
import { createProjectDirectory } from './git/project.js';
import { readPullRequests } from './git/pull-request.js';
import type { GitService } from './git/service.js';
import {
  isSafeRelativePath,
  readBranch,
  readDiffFile,
  readStaged,
  readUncommitted,
  repoInfo,
} from './git-diff.js';
import { readGitStatus } from './git-status.js';
import type { GuardrailService } from './guardrails/service.js';
import type { HookService } from './hooks/service.js';
import { newId } from './ids.js';
import { discoverImageModels } from './image-gen.js';
import type { ImageStore } from './images.js';
import type { InboxService } from './inbox.js';
import type { KeepAwake } from './keep-awake.js';
import type { LspStatusService } from './lsp/service.js';
import type { MarketService } from './market/service.js';
import type { McpOAuthService } from './mcp-oauth/service.js';
import {
  MemoryError,
  type MemoryNote,
  type MemoryScope,
  type MemorySource,
  type MemoryStore,
} from './memory.js';
import { discoverPublicModels } from './model-catalog.js';
import { OfficeConversionFailed, type OfficeService } from './office/service.js';
import { discoverOllamaModels, ollamaOrigin } from './ollama-models.js';
import type { PluginRegistry } from './plugins.js';
import type { PreviewService } from './preview/service.js';
import type { ProcessOutputService } from './process-output.js';
import type { ReadinessService } from './readiness/service.js';
import type { DeviceService } from './remote/devices.js';
import type { RemoteListener } from './remote/listener.js';
import type { PairingService } from './remote/pairing.js';
import type { PushService } from './remote/push.js';
import type { RetroService } from './retro/service.js';
import type { ReviewService } from './review/service.js';
import type { SecondOpinionService } from './second-opinion.js';
import type { SessionContexts } from './session-context.js';
import { listedSession } from './session-list.js';
import type { SessionManager } from './session-manager.js';
import { SearchQueryError, type SessionSearch } from './session-search.js';
import { HostSettingsStore } from './settings.js';
import { toHostError } from './simulator/errors.js';
import type { SimulatorService } from './simulator/service.js';
import type { SpeechService } from './speech/service.js';
import type { SyncService } from './sync/service.js';
import type { TerminalService } from './terminals.js';
import type { ThemeService } from './themes/service.js';
import type { AutoTuner } from './tuning/auto.js';
import type { ProposalService } from './tuning/proposals.js';
import type { TuningService } from './tuning/service.js';
import type { TrialService } from './tuning/trials.js';
import type { PricingStore } from './usage/pricing.js';
import type { UsageService } from './usage/usage-service.js';
import type { VerificationService } from './verification/service.js';
import type { WebService } from './web/service.js';
import {
  DEFAULT_FILES_LIMIT,
  FileIndex,
  listDirectory,
  readWorkspaceFile,
  searchIndex,
  statWorkspaceFile,
  WriteRejected,
  writeWorkspaceFile,
} from './workspace-files.js';
import { searchCode, worktreePaths } from './workspace-tools.js';
import { WritingStyleError, type WritingStyleStore } from './writing-style/store.js';
import type { ZuvApiConnection } from './zuv/api-connection.js';
import { discoverZuvModels, isZuvApiBaseURL } from './zuv-models.js';

/** 一次请求的上下文：发起请求的连接在 `host.hello` 里给出的身份与能力位。 */
export interface RequestContext {
  readonly client: ClientIdentity;
  readonly capabilities: ClientCapabilities;
  readonly principal?: import('./permissions.js').ConnectionPrincipal;
  readonly signal?: AbortSignal;
}

export type MethodHandler<M extends MethodName> = (
  params: MethodParams<M>,
  context: RequestContext,
) => MethodResult<M> | Promise<MethodResult<M>>;

/**
 * 由 RPC 连接自己处理的方法：握手、心跳、退出、订阅、浏览器提供方（0.33.0）、终端的 attach（0.69.0）、通知意图的订阅与在场（0.106.0），
 * 登记的都是这条连接；远程设备的推送（0.112.0）要知道是哪台设备。
 */
export type ConnectionMethodName =
  | 'host.hello'
  | 'host.ping'
  | 'host.shutdown'
  | 'events.subscribe'
  | 'events.unsubscribe'
  | 'channel.subscribe'
  | 'channel.unsubscribe'
  | 'browser.register'
  | 'browser.unregister'
  | 'browser.respond'
  | 'computerLive.open'
  | 'computerLive.status'
  | 'computerLive.close'
  | 'computer.register'
  | 'computer.unregister'
  | 'computer.respond'
  | 'terminal.attach'
  | 'terminal.detach'
  | 'simulator.attach'
  | 'simulator.detach'
  | 'notification.subscribe'
  | 'presence.update'
  | 'push.get'
  | 'push.update'
  | 'push.register'
  | 'push.unregister';

/** 其余方法的实现表，RPC 层按方法注册表校验参数后分发到这里（host-api.md §3）。 */
export type HostMethodName = Exclude<MethodName, ConnectionMethodName>;
export type HostMethods = { [M in HostMethodName]: MethodHandler<M> };

export interface HostMethodsOptions {
  sync?: SyncService;
  plugins?: PluginRegistry;
  /** 远程 MCP 服务的 OAuth 登录（0.97.0）。 */
  mcpOAuth?: McpOAuthService;
  storage: Storage;
  events: EventStore;
  sessions: SessionManager;
  /** Provider 的 Key 只进这里，以 Provider ID 为键（domain-model §3.2）。 */
  secrets: SecretStore;
  /**
   * 引擎侧的 Provider 桥接（T3.4，`AgentRuntimeAdapter` 的可选方法）：写库前检查配置、每次变更后换上整套
   * Provider（含 Key）、`provider.test` 的探测。适配器没实现的部分跳过；没有 `testProvider` 时
   * `provider.test` 回 `ok: false`。
   */
  providers?: ProviderBridge;
  /** 引擎的账号（R6，`account.*`）；引擎没有账号时省略，`account.*` 回 `ENGINE_ERROR`。 */
  accounts?: HostAccounts;
  zuvApi?: ZuvApiConnection;
  /** Provider 写操作的串行锁；与 `HostAccounts` 共用，默认新建一个。 */
  providerLock?: ProviderLock;
  /** Host 设置（R11，`settings.*`）；省略时只在内存里（测试）。 */
  settings?: HostSettingsStore;
  themes?: ThemeService;
  /** 回合快照（0.20.0）；省略时 `workspace.diff` 的 `turn` 回 `unavailable`，`session.checkpoints` 为空（测试）。 */
  checkpoints?: TurnCheckpoints;
  /** 消息里的图片（0.28.0）；省略时 `image.*` 回 `INVALID_PARAMS`（测试）。 */
  images?: ImageStore;
  /** 文件预览的流式地址（0.32.0）；省略时 `workspace.fileUrl` 回 `unavailable: 'not_found'`（测试）。 */
  fileUrls?: FileUrls;
  /** 防休眠的判定（0.102.0，`power.get`）；省略时 `power.get` 回 `keepAwake: false`（测试）。 */
  keepAwake?: KeepAwake;
  /** 收件箱（0.105.0，`inbox.*`）；省略时 `inbox.*` 回 `INVALID_PARAMS`（测试）。 */
  inbox?: Pick<InboxService, 'list' | 'dismiss' | 'version'>;
  /** 远程设备与配对（0.107.0，`device.*`、`pairing.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  remote?: {
    devices: Pick<DeviceService, 'list' | 'get' | 'update' | 'revoke'>;
    pairing: Pick<PairingService, 'start' | 'cancel' | 'respond'>;
    /** 远程监听（0.109.0，`remote.status`）；省略时 `remote.status` 回 `INVALID_PARAMS`。 */
    listener?: Pick<RemoteListener, 'status'>;
    /** 推送（0.112.0，`device.update` 与 `pairing.respond` 的 `push`）；省略时这两个参数回 `INVALID_PARAMS`。 */
    push?: Pick<PushService, 'setDeviceEnabled'>;
  };
  /** 联网服务（0.34.0，`web.*`）；省略时 `web.*` 回 `INVALID_PARAMS`，Host 也不声明 `web_tools`。 */
  web?: WebService;
  /** 不在项目里的会话（0.39.0）：认出“对话”工作区（`kind: 'chats'`）；与 SessionManager 用同一个。 */
  chats?: ChatFolders;
  /** 跨会话记忆（0.57.0，`memory.*`）；省略时 `memory.*` 回 `INVALID_PARAMS`（测试）。 */
  memory?: MemoryStore;
  /** 写作风格（0.95.0，`writingStyle.*`）；省略时 `writingStyle.*` 回 `INVALID_PARAMS`（测试）。 */
  writingStyle?: WritingStyleStore;
  /** 工具预设的清单（0.61.0，`tools.presets`，AppTools 的 `presets`）；没有应用级工具时省略，方法回 `INVALID_PARAMS`。 */
  toolPresets?: () => MethodResult<'tools.presets'>;
  /** 用量统计（0.62.0，`usage.*`）；省略时 `usage.*` 回 `INVALID_PARAMS`（测试）。 */
  usage?: { service: UsageService; pricing: PricingStore };
  /** 回合后验证（0.65.0，`checks.*`、`verification.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  verification?: VerificationService;
  /** 自动化（0.66.0，`automation.*`）；省略时 `automation.*` 回 `INVALID_PARAMS`（测试）。 */
  automations?: AutomationService;
  /** 频道与助理（0.120.0，`channel.*`）；省略时 `channel.*` 回 `INVALID_PARAMS`（测试）。 */
  channels?: ChannelService;
  /** 助理的隐藏工作区（0.120.0）：不进 `workspace.list`、不能作为项目添加。 */
  assistants?: AssistantFolders;
  /** 行级批注（0.67.0，`review.*`）；省略时 `review.*` 回 `INVALID_PARAMS`（测试）。 */
  review?: ReviewService;
  /** 第二意见（0.75.0，`session.secondOpinion` / `session.quoteOpinion`）；省略时这两个方法回 `INVALID_PARAMS`（测试）。 */
  opinions?: SecondOpinionService;
  /** 暂存与提交（0.67.0，`git.*`）；省略时 `git.*` 回 `INVALID_PARAMS`（测试）。 */
  git?: GitService;
  /** 项目环境就绪（0.70.0，`readiness.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  readiness?: ReadinessService;
  /** 语言服务器的状态与安装（0.71.0，`lsp.*`）；省略时这些方法回 `INVALID_PARAMS`。 */
  lsp?: LspStatusService;
  /** 任务回顾（0.76.0，`retro.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  retro?: RetroService;
  episodes?: EpisodeService;
  contextSearch?: ContextSearch;
  contexts?: SessionContexts;
  /** 进程输出（0.69.0，`process.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  processes?: ProcessOutputService;
  /** 开发服务器预览（0.84.0，`preview.*`）；省略时这些方法回 `INVALID_PARAMS`。`preview.start` 还要 `processes`。 */
  previews?: PreviewService;
  /** 用户的交互终端（0.69.0，`terminal.*`）；node-pty 加载不了时省略，这些方法回 `INVALID_PARAMS`。 */
  terminals?: TerminalService;
  /** iOS 模拟器（0.122.0，`simulator.*`）；不在 macOS 或没有 helper 时省略，这些方法回 `INVALID_PARAMS`。 */
  simulators?: SimulatorService;
  /** 从其他应用导入（0.74.0，`import.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  externalImport?: ExternalImport;
  /** 会话全文搜索（0.77.0，`search.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  search?: SessionSearch;
  /** 审批规则（0.80.0，`approvalRule.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  approvalRules?: ApprovalRuleService;
  /** 调优的档案（0.85.0，`tuning.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  tuning?: TuningService;
  /** 调优的建议（0.87.0，`tuning.proposal.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  proposals?: ProposalService;
  /** 自动调优的试用与总览（0.108.0，`tuning.overview`）；省略时它回 `INVALID_PARAMS`（测试）。 */
  trials?: TrialService;
  /** 自动调优的后台生成（0.108.0）：会话关闭、归档前让它先生成。 */
  autoTuner?: Pick<AutoTuner, 'beforeClose'>;
  /** 护栏（0.86.0，`guardrail.*` 与 `repoHook.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  guardrails?: GuardrailService;
  /** 生命周期钩子（0.137.0，`hook.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  hooks?: HookService;
  /** 官方插件市场（0.91.0，`market.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  market?: MarketService;
  /** 听写（0.92.0，`speech.*`）；省略时这些方法回 `INVALID_PARAMS`（测试）。 */
  speech?: SpeechService;
  /** 办公文档预览（0.138.0，`office.*` 与 `workspace.officePdf`）；省略时 `office.*` 回 `INVALID_PARAMS`（测试）。 */
  office?: OfficeService;
}

/** Provider 的写操作要跨 await（先写 Key 再写行），串行执行，避免同一 ID 的两次写入交错。 */
export type ProviderLock = <T>(op: () => Promise<T>) => Promise<T>;

export function createProviderLock(): ProviderLock {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(op: () => Promise<T>): Promise<T> => {
    const result = tail.then(op);
    tail = result.catch(() => {});
    return result;
  };
}

export type ProviderBridge = Pick<
  AgentRuntimeAdapter,
  'validateProvider' | 'configureProviders' | 'testProvider' | 'googleVertex' | 'prewarm'
>;

/**
 * 把存储里的全部 Provider（含 Key）交给引擎（`configureProviders`）。Host 启动时调用一次，之后每次
 * `provider.upsert` / `provider.remove` 写库后调用（`createHostMethods` 内部）。
 */
export async function syncProviders(
  storage: Storage,
  secrets: SecretStore,
  bridge: ProviderBridge | undefined,
): Promise<void> {
  if (bridge?.configureProviders === undefined) return;
  const configs = await Promise.all(
    storage.providers
      .list()
      .map(async (record) => toProviderConfig(record, await secretOf(secrets, record))),
  );
  await bridge.configureProviders(configs);
}

/**
 * Host API 的业务方法（host-api.md §3.1）。会话与审批交给 `SessionManager`，工作区与 Provider 直接
 * 读写存储。参数已经过方法注册表校验；返回值由 RPC 层按注册表校验后再发出。
 */
export function createHostMethods(options: HostMethodsOptions): HostMethods {
  const creating = new Map<string, { owner: string; params: string; result: Promise<Session> }>();
  const plugins = (): PluginRegistry => {
    if (!options.plugins)
      throw new HostError('INVALID_PARAMS', 'This Host has no plugin registry', { issues: [] });
    return options.plugins;
  };
  const mcpOAuth = (): McpOAuthService => {
    if (!options.mcpOAuth)
      throw new HostError('INVALID_PARAMS', 'This Host has no MCP OAuth support', { issues: [] });
    return options.mcpOAuth;
  };
  const { storage, events, sessions, secrets, providers: bridge, accounts } = options;
  const settings = options.settings ?? new HostSettingsStore();
  const themes = () => {
    if (!options.themes) throw invalidParams(['themes'], 'This Host has no theme service');
    return options.themes;
  };
  const remoteService = (): NonNullable<HostMethodsOptions['remote']> => {
    if (options.remote === undefined) throw invalidParams([], 'this host has no remote access');
    return options.remote;
  };
  const inboxService = (): NonNullable<HostMethodsOptions['inbox']> => {
    if (options.inbox === undefined) throw invalidParams([], 'this host has no inbox');
    return options.inbox;
  };
  const webService = (): WebService => {
    if (options.web === undefined) throw invalidParams([], 'this host has no web service');
    return options.web;
  };
  const imageStore = (): ImageStore => {
    if (options.images === undefined) throw invalidParams([], 'this host does not store images');
    return options.images;
  };
  /**
   * `workspace.git` / `workspace.diff*` 读的目录：工作区目录，给了会话时是会话的目录（0.15.0 起环境会话的 worktree）。工作区
   * 不在或已移除回 WORKSPACE_NOT_FOUND，会话不属于它回 SESSION_NOT_FOUND。
   */
  const diffDirectory = (workspaceId: string, sessionId: string | undefined): string => {
    const workspace = storage.workspaces.get(workspaceId);
    if (!workspace || workspace.removedAt !== undefined) {
      throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
    }
    if (sessionId === undefined) {
      // “对话”工作区下是各个会话的文件夹，只能按会话读。
      if (options.chats?.isChats(workspace) === true) {
        throw invalidParams(['sessionId'], 'the chats workspace is read per session');
      }
      return workspace.rootPath;
    }
    const session = storage.sessions.get(sessionId);
    if (!session || session.workspaceId !== workspaceId) throw sessionNotFound(sessionId);
    if (session.origin?.kind === 'synced')
      throw invalidParams(['sessionId'], 'synchronized history has no local working directory');
    return session.cwd;
  };
  const changeDirectory = async (
    workspaceId: string,
    sessionId: string | undefined,
    folder: string | undefined,
  ): Promise<{ dir: string; sessionId: string | undefined }> => {
    const primary = diffDirectory(workspaceId, sessionId);
    if (folder === undefined) return { dir: await resolveWorkspacePath(primary), sessionId };
    const workspace = mustGetWorkspace(storage, workspaceId);
    const session = sessionId === undefined ? undefined : storage.sessions.get(sessionId);
    // 没保存额外目录的旧会话沿用项目列表；worktree 会话只用自己的目录。
    const roots =
      session === undefined ||
      ((session.extraRoots?.length ?? 0) === 0 && (session.worktrees?.length ?? 0) === 0)
        ? (workspace.extraFolders ?? [])
        : (session.extraRoots ?? []);
    const dir = await resolveWorkspacePath(folder).catch(() => {
      throw invalidParams(['folder'], 'folder must be an accessible absolute directory');
    });
    if ((await realpath(primary).catch(() => undefined)) === dir) return { dir, sessionId };
    for (const root of roots) {
      if ((await realpath(root).catch(() => undefined)) === dir) {
        return { dir, sessionId: undefined };
      }
    }
    throw invalidParams(
      ['folder'],
      'folder is not a source directory of this workspace or session',
    );
  };
  const inProjectFolder = (directory: string) =>
    storage.workspaces.list().some(
      (workspace) =>
        !options.chats?.isChats(workspace) &&
        !options.assistants?.isAssistant(workspace) &&
        [workspace.rootPath, ...(workspace.extraFolders ?? [])].some((root) => {
          const path = relative(root, directory);
          return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
        }),
    );
  const repositoryDirectory = async (
    scope: MethodParams<'git.branches'>,
    context: RequestContext,
  ) => {
    const target = await changeDirectory(scope.workspaceId, scope.sessionId, scope.folder);
    if (context.principal?.kind === 'device') {
      const repo = await repoInfo(target.dir);
      if (repo && repo.toplevel !== target.dir && !inProjectFolder(repo.toplevel)) {
        throw invalidParams(
          ['workspaceId'],
          'register the repository root for repository-wide Git operations',
        );
      }
    }
    return target;
  };
  /**
   * 目录里的一个文件（`workspace.fileUrl` 与 `files.read` 共用的检查）：路径相对、`/` 分隔、没有空段、`.` 与 `..`，目录同
   * `diffDirectory`，realpath 之后仍要在目录里、是普通文件（`statWorkspaceFile`）。路径不合规则回 `INVALID_PARAMS`，文件读不到时是
   * undefined。
   */
  const resolveWorkspaceFile = async (
    workspaceId: string,
    sessionId: string | undefined,
    path: string,
    folder?: string,
    artifactSeq?: number,
  ): Promise<{ root: string; file: Awaited<ReturnType<typeof statWorkspaceFile>> }> => {
    if (!isSafeRelativePath(path)) {
      throw invalidParams(['path'], 'path must be a relative path inside the directory');
    }
    if (sessionId) {
      const session = storage.sessions.get(sessionId);
      if (!session || session.workspaceId !== workspaceId) throw sessionNotFound(sessionId);
      if (session.origin?.kind === 'synced') {
        if (folder) throw invalidParams(['folder'], 'synchronized files do not use local folders');
        return (
          (await options.sync?.artifactFile(sessionId, path, artifactSeq)) ?? {
            root: '',
            file: undefined,
          }
        );
      }
    }
    if (artifactSeq !== undefined)
      throw invalidParams(['artifactSeq'], 'artifactSeq requires synchronized history');
    const { dir: root } = await changeDirectory(workspaceId, sessionId, folder);
    return { root, file: await statWorkspaceFile(root, path) };
  };
  // 写库成功之后才调用；引擎没能用上新配置时 Profile 仍已保存，报 ENGINE_ERROR 说明这一点。
  const applyProviders = async () => {
    try {
      await syncProviders(storage, secrets, bridge);
    } catch (error) {
      const message = `provider saved, but the engine could not apply it: ${errorText(error)}`;
      throw new HostError('ENGINE_ERROR', message, { category: 'unknown', message });
    }
  };
  const serialProvider = options.providerLock ?? createProviderLock();
  const toWorkspace = (record: WorkspaceRecord): Workspace => ({
    id: record.id as WorkspaceId,
    rootPath: record.rootPath,
    displayName: record.displayName,
    ...(options.chats?.isChats(record) === true && { kind: 'chats' as const }),
    ...(options.assistants?.isAssistant(record) === true && { kind: 'assistant' as const }),
    ...(record.extraFolders !== undefined &&
      record.extraFolders.length > 0 && { extraFolders: record.extraFolders }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
  /** 工作区移除或恢复时它的会话随之移出或回到列表（0.101.0，会话列表推送）。 */
  const workspaceSessionIds = (workspaceId: string): SessionId[] =>
    storage.sessions
      .list({
        workspaceId,
        includeRemovedWorkspaces: true,
        includeChildren: true,
        archived: 'include',
      })
      .map((record) => record.id as SessionId);
  /** 会话加上存储里的归档时刻（0.23.0，不是事件推导的）。 */
  const withArchive = (session: Session): Session => {
    const archivedAt = storage.sessions.get(session.id)?.archivedAt;
    return archivedAt === undefined ? session : { ...session, archivedAt };
  };
  // 0.22.0：@ 提及与文件窗格的名字搜索，按目录缓存几秒。
  const fileIndex = new FileIndex();
  const verification = (): VerificationService => {
    if (options.verification === undefined) {
      throw invalidParams([], 'this host has no verification service');
    }
    return options.verification;
  };
  const opinions = (): SecondOpinionService => {
    if (options.opinions === undefined) throw invalidParams([], 'this host has no second opinions');
    return options.opinions;
  };
  const approvalRules = (): ApprovalRuleService => {
    if (options.approvalRules === undefined)
      throw invalidParams([], 'this host has no approval rules');
    return options.approvalRules;
  };
  const tuning = (): TuningService => {
    if (options.tuning === undefined) throw invalidParams([], 'this host has no tuning profile');
    return options.tuning;
  };
  const proposals = (): ProposalService => {
    if (options.proposals === undefined)
      throw invalidParams([], 'this host has no tuning proposals');
    return options.proposals;
  };
  const guardrails = (): GuardrailService => {
    if (options.guardrails === undefined) throw invalidParams([], 'this host has no guardrails');
    return options.guardrails;
  };
  const hooks = (): HookService => {
    if (options.hooks === undefined) throw invalidParams([], 'this host has no lifecycle hooks');
    return options.hooks;
  };
  const market = (): MarketService => {
    if (options.market === undefined) throw invalidParams([], 'this host has no plugin market');
    return options.market;
  };
  const search = (): SessionSearch => {
    if (options.search === undefined) throw invalidParams([], 'this host has no session search');
    return options.search;
  };
  const review = (): ReviewService => {
    if (options.review === undefined) throw invalidParams([], 'this host has no review comments');
    return options.review;
  };
  /** 批注所在的目录（同 `workspace.diff`）：realpath，目录相同的会话共用一组批注。 */
  const reviewDirectory = async (workspaceId: WorkspaceId, sessionId: SessionId | undefined) => ({
    workspaceId,
    dir: await resolveWorkspacePath(diffDirectory(workspaceId, sessionId)),
  });
  const episodes = (): EpisodeService => {
    if (options.episodes === undefined) throw invalidParams([], 'this host has no episodes');
    return options.episodes;
  };
  const retroService = (): RetroService => {
    if (options.retro === undefined) throw invalidParams([], 'this host has no session retro');
    return options.retro;
  };
  const gitService = (): GitService => {
    if (options.git === undefined) throw invalidParams([], 'this host has no git staging');
    return options.git;
  };
  const gitDirectory = (workspaceId: WorkspaceId, sessionId: SessionId | undefined) =>
    resolveWorkspacePath(diffDirectory(workspaceId, sessionId));
  const usageStats = (): NonNullable<HostMethodsOptions['usage']> => {
    if (options.usage === undefined) throw invalidParams([], 'this host has no usage statistics');
    return options.usage;
  };
  const lspStatus = (): LspStatusService => {
    if (options.lsp === undefined) throw invalidParams([], 'this host has no language servers');
    return options.lsp;
  };
  const processOutput = (): ProcessOutputService => {
    if (options.processes === undefined) throw invalidParams([], 'this host has no process output');
    return options.processes;
  };
  const previews = (): PreviewService => {
    if (options.previews === undefined) throw invalidParams([], 'this host has no dev previews');
    return options.previews;
  };
  const speech = (): SpeechService => {
    if (options.speech === undefined) throw invalidParams([], 'this host has no dictation');
    return options.speech;
  };
  const office = (): OfficeService => {
    if (options.office === undefined) throw invalidParams([], 'this host has no office preview');
    return options.office;
  };
  const terminals = (): TerminalService => {
    if (options.terminals === undefined) throw invalidParams([], 'this host has no user terminal');
    return options.terminals;
  };
  /** iOS 模拟器的方法：模拟器的失败换成 `SIMULATOR_FAILED`。 */
  const simulator = async <T>(run: (service: SimulatorService) => Promise<T>): Promise<T> => {
    if (options.simulators === undefined) {
      throw invalidParams([], 'this host has no iOS simulator support');
    }
    try {
      return await run(options.simulators);
    } catch (error) {
      throw toHostError(error);
    }
  };
  const readiness = (): ReadinessService => {
    if (options.readiness === undefined)
      throw invalidParams([], 'this host has no readiness checks');
    return options.readiness;
  };
  const automations = (): AutomationService => {
    if (options.automations === undefined) throw invalidParams([], 'this host has no automations');
    return options.automations;
  };
  const channels = (): ChannelService => {
    if (options.channels === undefined) throw invalidParams([], 'this host has no channels');
    return options.channels;
  };
  const importer = (): ExternalImport => {
    if (options.externalImport === undefined) throw invalidParams([], 'this host cannot import');
    return options.externalImport;
  };
  const writingStyleStore = (): WritingStyleStore => {
    if (options.writingStyle === undefined) {
      throw invalidParams([], 'this host has no writing style store');
    }
    return options.writingStyle;
  };
  const memoryStore = (): MemoryStore => {
    if (options.memory === undefined) throw invalidParams([], 'this host has no memory store');
    return options.memory;
  };
  /**
   * `memory.*` 的范围：`project` 要有 `workspaceId`，工作区要在、没被移除（“对话”工作区也算）；`global` 不看 `workspaceId`。
   * 返回交给 MemoryStore 的工作区 ID。
   */
  const memoryWorkspace = (
    scope: MemoryScope,
    workspaceId: string | undefined,
  ): string | undefined => {
    if (scope === 'global') return undefined;
    if (workspaceId === undefined) {
      throw invalidParams(['workspaceId'], 'project memory needs workspaceId');
    }
    const workspace = storage.workspaces.get(workspaceId);
    if (!workspace || workspace.removedAt !== undefined) {
      throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
    }
    return workspaceId;
  };
  /**
   * `memory.read` 里来源会话现在怎样（0.58.0）：会话删了是 `deleted`；写下笔记的回合被撤回、或撤销了还没重做是 `withdrawn`。用户在设置里
   * 改的（没有会话）不加。
   */
  const withSourceStatus = (source: MemorySource | undefined): ProtocolMemorySource | undefined => {
    if (source?.sessionId === undefined) return source;
    const sessionId = source.sessionId;
    if (storage.sessions.get(sessionId) === undefined) return { ...source, status: 'deleted' };
    const withdrawn =
      source.turnId !== undefined &&
      turnWithdrawn(
        events.readTypes(sessionId, ['turn.rewound', 'turn.undone', 'turn.redone']),
        source.turnId,
      );
    return { ...source, status: withdrawn ? 'withdrawn' : 'available' };
  };
  /** MemoryStore 的错误换成 Host API 的：找不到是 `MEMORY_NOT_FOUND`，其余（不合规、超出上限）是 `INVALID_PARAMS`。 */
  const memoryCall = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof MemoryError)) throw error;
      if (error.code === 'not_found') throw new HostError('MEMORY_NOT_FOUND', error.message);
      throw invalidParams([], error.message);
    }
  };
  const requireAccounts = (): HostAccounts => {
    if (accounts === undefined) {
      const message = 'this host has no engine with accounts (use the Codex engine)';
      throw new HostError('ENGINE_ERROR', message, { category: 'unknown', message });
    }
    return accounts;
  };
  const requireZuvApi = (): ZuvApiConnection => {
    if (!options.zuvApi) throw invalidParams([], 'ZUV API connection is unavailable');
    return options.zuvApi;
  };

  /**
   * `provider.upsert` 的 `chatgpt`（R6）：模型列表向引擎要，客户端只改显示名与默认模型。引擎没有账号时与引擎不接受的配置
   * 一样回 `INVALID_PARAMS`。
   */
  const upsertChatgpt = async (
    params: Extract<MethodParams<'provider.upsert'>, { kind: 'chatgpt' }>,
  ): Promise<MethodResult<'provider.upsert'>> => {
    if (accounts === undefined) {
      const message = 'the engine does not accept this provider: no ChatGPT account in this host';
      throw new HostError('INVALID_PARAMS', message, { issues: [{ path: ['kind'], message }] });
    }
    // 0.63.0：`id` 可以是添加的 ChatGPT 账号。
    const id = params.id;
    if (id !== CHATGPT_PROVIDER_ID && accounts.kindOf(id) !== 'chatgpt') {
      throw invalidParams(['id'], `${id} is not a ChatGPT account`);
    }
    const { models } = await accounts.models({ kind: 'chatgpt', id });
    if (!models.some((model) => model.id === params.defaultModelId)) {
      throw invalidParams(['defaultModelId'], 'defaultModelId must be one of the account models');
    }
    return serialProvider(async () => {
      const existing = storage.providers.get(id);
      if (existing && existing.kind !== 'chatgpt') {
        throw invalidParams(['kind'], `kind of provider ${id} cannot be changed`);
      }
      const now = isoNow();
      const record: ProviderProfileRecord = {
        id,
        kind: 'chatgpt',
        displayName: params.displayName,
        models: mergeAccountModelSettings(models, existing?.models),
        defaultModelId: params.defaultModelId,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      if (existing?.enabled === false) record.enabled = false;
      if (existing) storage.providers.update(record);
      else storage.providers.insert(record);
      await applyProviders();
      return { provider: toProviderProfile(record), created: !existing };
    });
  };

  return {
    'plugins.list': () => plugins().list(),
    'connector.add': async ({ name, config, enabled, workspaceId }) => {
      // 0.74.0：只给一个项目的连接器，项目要在、没被移除。
      if (workspaceId !== undefined) {
        const workspace = storage.workspaces.get(workspaceId);
        if (!workspace || workspace.removedAt !== undefined) {
          throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
        }
      }
      return {
        connector: await plugins().add(name, config, enabled, undefined, {
          ...(workspaceId !== undefined && { workspaceId }),
        }),
      };
    },
    'connector.update': async ({ id, ...patch }) => ({
      connector: await plugins().update(id, patch),
    }),
    'connector.remove': async ({ id }) => {
      await plugins().removeConnector(id);
      return {};
    },
    'connector.setEnabled': async ({ id, enabled }) => ({
      connector: await plugins().update(id, { enabled }),
    }),
    // 0.97.0：远程 MCP 服务的 OAuth 登录。
    'connector.login': ({ scopes, ...ref }) => mcpOAuth().login(ref, scopes),
    'connector.loginCancel': async ({ loginId }) => {
      mcpOAuth().cancel(loginId);
      return {};
    },
    'connector.logout': async (ref) => {
      await mcpOAuth().logout(ref);
      return {};
    },
    'skill.install': ({ path }) => plugins().install(path),
    // 0.74.0：从 Claude Code、Codex、Grok Build、Antigravity 导入。
    'import.scan': ({ app }) => importer().scan(app),
    'import.apply': async ({ app, items }) => ({ results: await importer().apply(app, items) }),
    'skill.remove': async ({ id }) => {
      await plugins().removeSkill(id);
      return {};
    },
    'skill.setEnabled': async ({ id, enabled }) => ({
      skill: await plugins().setSkillEnabled(id, enabled),
    }),
    'plugin.preview': ({ path, entry }) => {
      if (path !== undefined) return plugins().previewPlugin(path);
      const id = entry as string;
      if (market().installing(id))
        throw invalidParams(['entry'], 'A market installation is already in progress');
      return market().install(id, (root) => plugins().previewPlugin(root), 'preview');
    },
    'plugin.install': ({ path, inputs, replace, expectedDigest }) =>
      plugins().installPlugin(path, {
        ...(inputs !== undefined && { inputs }),
        ...(replace !== undefined && { replace }),
        ...(expectedDigest !== undefined && { expectedDigest }),
      }),
    'plugin.remove': async ({ id }) => {
      await plugins().removePlugin(id);
      return {};
    },
    'plugin.setEnabled': async ({ id, enabled }) => ({
      plugin: await plugins().setPluginEnabled(id, enabled),
    }),
    'plugin.setInputs': async ({ id, values }) => ({
      plugin: await plugins().setPluginInputs(id, values),
    }),
    // 助理的隐藏工作区（0.120.0）不列。
    'workspace.list': () => ({
      workspaces: storage.workspaces
        .list()
        .filter((record) => options.assistants?.isAssistant(record) !== true)
        .map(toWorkspace),
    }),

    'workspace.add': async (params) => {
      const { record, created } = await addWorkspace(options, params);
      return { workspace: toWorkspace(record), created };
    },
    'workspace.create': async ({ parentPath, name, repositoryUrl }, context) => {
      const parent = await resolveWorkspacePath(parentPath);
      if (options.chats?.owns(parent) || options.assistants?.owns(parent)) {
        throw invalidParams(
          ['parentPath'],
          'choose a project folder outside the Wevir data directory',
        );
      }
      if (context.principal?.kind === 'device' && !inProjectFolder(parent)) {
        throw invalidParams(
          ['parentPath'],
          'a paired device can create a project inside a registered source folder',
        );
      }
      const rootPath = await createProjectDirectory(parent, name, repositoryUrl);
      const { record, created } = await addWorkspace(options, { rootPath });
      return { workspace: toWorkspace(record), created };
    },

    'workspace.remove': async ({ workspaceId }) => {
      const workspace = storage.workspaces.get(workspaceId);
      if (!workspace || workspace.removedAt !== undefined) {
        throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
      }
      if (options.chats?.isChats(workspace) === true) {
        throw invalidParams(['workspaceId'], 'the chats workspace cannot be removed');
      }
      const open = storage.sessions
        .list({ workspaceId })
        .filter((session) => session.state !== 'closed');
      if (open.length > 0) {
        throw new HostError('RESOURCE_IN_USE', `workspace ${workspaceId} has open sessions`, {
          sessionIds: open.map((session) => session.id as SessionId),
        });
      }
      // 不属于会话的用户终端也随项目结束（0.69.0）。
      options.terminals?.removeWorkspace(workspaceId);
      void options.readiness?.removeWorkspace(workspaceId as WorkspaceId);
      void options.previews?.removeWorkspace(workspaceId as WorkspaceId);
      await options.memory?.removeProject(workspaceId);
      storage.transaction(() => {
        options.episodes?.removeWorkspace(workspaceId);
        storage.workspaces.markRemoved(workspaceId, isoNow());
      });
      events.touch(workspaceSessionIds(workspaceId));
      return {};
    },

    // 0.49.0：改显示名（去掉首尾空白后不能是空的），rootPath 不可改；“对话”工作区不能改。0.64.0 起也能整组换掉其他源文件夹。
    'workspace.update': ({ workspaceId, displayName, extraFolders }) => {
      const workspace = storage.workspaces.get(workspaceId);
      if (!workspace || workspace.removedAt !== undefined) {
        throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
      }
      if (options.chats?.isChats(workspace) === true) {
        throw invalidParams(['workspaceId'], 'the chats workspace cannot be renamed');
      }
      const name = displayName?.trim();
      if (name === '') throw invalidParams(['displayName'], 'displayName must not be blank');
      // 先查完文件夹再写，任何一项不对都什么都不改；只改名时同步返回。
      const apply = (extra: string[] | undefined) => {
        const current = mustGetWorkspace(storage, workspaceId);
        if (current.removedAt !== undefined) {
          throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
        }
        if (name !== undefined && name !== current.displayName) {
          storage.workspaces.rename(workspaceId, name, isoNow());
        }
        if (extra !== undefined && !sameFolders(extra, current.extraFolders ?? [])) {
          storage.workspaces.setExtraFolders(workspaceId, extra, isoNow());
        }
        options.sync?.changed();
        return { workspace: toWorkspace(mustGetWorkspace(storage, workspaceId)) };
      };
      if (extraFolders === undefined) return apply(undefined);
      return resolveExtraFolders(workspace.rootPath, extraFolders, options.chats).then(apply);
    },

    // 0.15.0（U22.1，domain-model §3.10）：保存的环境。助理的环境跟着助理（channels/assistants.ts），不列出、不能改删。
    'environment.list': async () => ({
      environments: await Promise.all(
        storage.environments
          .list()
          .filter((record) => options.assistants?.isAssistantEnvironment(storage, record) !== true)
          .map(async (record) => toEnvironment(record, await readVariables(secrets, record.id))),
      ),
    }),

    // 0.130.0：环境变量的值进 SecretStore，先写它再写数据库行；数据库写失败时撤回。
    'environment.create': async ({ name, folders, variables }) => {
      const now = isoNow();
      const record: EnvironmentRecord = {
        id: newId('env'),
        name: environmentName(name),
        location: { kind: 'local' },
        folders: checkEnvironmentFolders(storage, folders, options),
        createdAt: now,
        updatedAt: now,
      };
      const entries = resolveVariables(variables ?? [], []);
      await writeVariables(secrets, record.id, entries);
      try {
        storage.environments.insert(record);
      } catch (error) {
        await writeVariables(secrets, record.id, []).catch(() => {});
        throw error;
      }
      return { environment: toEnvironment(record, entries) };
    },

    'environment.update': async ({ environmentId, name, folders, variables }) => {
      const current = storage.environments.get(environmentId);
      if (!current || options.assistants?.isAssistantEnvironment(storage, current) === true) {
        throw new HostError('ENVIRONMENT_NOT_FOUND', `environment ${environmentId} not found`);
      }
      const record: EnvironmentRecord = {
        ...current,
        ...(name !== undefined && { name: environmentName(name) }),
        ...(folders !== undefined && {
          folders: checkEnvironmentFolders(storage, folders, options),
        }),
        updatedAt: isoNow(),
      };
      const stored = await readVariables(secrets, environmentId);
      const entries = variables === undefined ? stored : resolveVariables(variables, stored);
      if (variables !== undefined) await writeVariables(secrets, environmentId, entries);
      storage.environments.update(record);
      return { environment: toEnvironment(record, entries) };
    },

    'environment.remove': async ({ environmentId }) => {
      const current = storage.environments.get(environmentId);
      if (
        current === undefined ||
        options.assistants?.isAssistantEnvironment(storage, current) === true ||
        !storage.environments.remove(environmentId)
      ) {
        throw new HostError('ENVIRONMENT_NOT_FOUND', `environment ${environmentId} not found`);
      }
      await writeVariables(secrets, environmentId, []);
      return {};
    },

    // 0.13.0（U18）：每次现读，目录已不存在时同 workspace.add 回 WORKSPACE_PATH_INVALID。
    'workspace.git': async ({ workspaceId, sessionId, folder }) =>
      readGitStatus((await changeDirectory(workspaceId, sessionId, folder)).dir),

    // 0.20.0：改动的 diff。`turn` 要给会话，读这个会话目录里的快照。
    'workspace.diff': async ({ workspaceId, sessionId, folder, source, ignoreWhitespace }) => {
      const snapshot = source.kind === 'turn' || source.kind === 'session';
      if (snapshot && folder !== undefined) {
        throw invalidParams(['folder'], `a ${source.kind} diff does not accept folder`);
      }
      if (snapshot && sessionId === undefined) {
        throw invalidParams(['sessionId'], `a ${source.kind} diff needs sessionId`);
      }
      const { dir } = await changeDirectory(workspaceId, sessionId, folder);
      if (source.kind === 'uncommitted') return readUncommitted(dir, ignoreWhitespace);
      if (source.kind === 'branch') return readBranch(dir, ignoreWhitespace);
      if (source.kind === 'staged') return readStaged(dir, ignoreWhitespace);
      if (!options.checkpoints || sessionId === undefined) {
        return { repo: true, unavailable: 'no_checkpoint' };
      }
      if (source.kind === 'session') {
        const range = sessionCheckpointRange(
          events.readTypes(sessionId, [
            'turn.started',
            'turn.finished',
            'turn.undone',
            'turn.redone',
          ]),
          storage.sessions.get(sessionId)?.forkedFrom?.turnId,
        );
        return options.checkpoints.sessionDiff(sessionId, dir, range, ignoreWhitespace);
      }
      return options.checkpoints.diff(sessionId, dir, source.turnId, ignoreWhitespace);
    },

    'workspace.diffFile': async ({
      workspaceId,
      sessionId,
      folder,
      oldRev,
      oldPath,
      newRev,
      newPath,
    }) => {
      for (const [key, value] of [
        ['oldPath', oldPath],
        ['newPath', newPath],
      ] as const) {
        if (value !== undefined && !isSafeRelativePath(value)) {
          throw invalidParams([key], `${key} must be a relative path inside the directory`);
        }
      }
      if (oldPath !== undefined && oldRev === undefined) {
        throw invalidParams(['oldRev'], 'oldPath needs oldRev');
      }
      const { dir } = await changeDirectory(workspaceId, sessionId, folder);
      return (
        (await readDiffFile(dir, {
          ...(oldRev !== undefined && { oldRev }),
          ...(oldPath !== undefined && { oldPath }),
          ...(newRev !== undefined && { newRev }),
          ...(newPath !== undefined && { newPath }),
        })) ?? { unavailable: 'not_found' }
      );
    },

    // 0.22.0：工作区的文件。路径相对会话目录（或工作区根目录），不能往上走。
    'workspace.searchCode': async (params) =>
      searchCode(
        await resolveWorkspacePath(diffDirectory(params.workspaceId, params.sessionId)),
        params,
      ),
    'git.worktrees': async (params, context) => {
      if (context.principal?.kind === 'device')
        throw invalidParams(['workspaceId'], 'local workspace required');
      return { paths: await worktreePaths((await repositoryDirectory(params, context)).dir) };
    },
    'git.pullRequests': async (params, context) =>
      readPullRequests((await repositoryDirectory(params, context)).dir, params.number),
    'workspace.files': async ({ workspaceId, sessionId, query, limit, kind }) => {
      const dir = await resolveWorkspacePath(diffDirectory(workspaceId, sessionId));
      return searchIndex(await fileIndex.snapshot(dir), query, limit ?? DEFAULT_FILES_LIMIT, kind);
    },

    'workspace.listDir': async ({ workspaceId, sessionId, path }) => {
      if (path !== '' && !isSafeRelativePath(path)) {
        throw invalidParams(['path'], 'path must be a relative path inside the directory');
      }
      return listDirectory(await resolveWorkspacePath(diffDirectory(workspaceId, sessionId)), path);
    },

    // 0.168.0 起可带 `folder`（会话的附加文件夹，校验同变更方法）。
    'workspace.readFile': async ({ workspaceId, sessionId, folder, path, artifactSeq }) => {
      if (!isSafeRelativePath(path)) {
        throw invalidParams(['path'], 'path must be a relative path inside the directory');
      }
      const { root, file } = await resolveWorkspaceFile(
        workspaceId,
        sessionId,
        path,
        folder,
        artifactSeq,
      );
      return file ? readWorkspaceFile(root, path) : { path, unavailable: 'not_found' };
    },

    // 0.32.0：文件预览的流式地址与编辑的写回。
    'workspace.fileUrl': async ({ workspaceId, sessionId, folder, path, artifactSeq }, context) => {
      const { root, file } = await resolveWorkspaceFile(
        workspaceId,
        sessionId,
        path,
        folder,
        artifactSeq,
      );
      if (!file || !options.fileUrls) return { path, unavailable: 'not_found' };
      // 令牌下只读得到能预览的类型（file-urls.ts），其余的文件不发地址。
      const local =
        context.principal?.kind === 'local' &&
        sessionId &&
        storage.sessions.get(sessionId)?.origin?.kind === 'synced'
          ? { localPath: file.real }
          : {};
      if (!isServablePath(path, true)) return { path, ...local, unavailable: 'unsupported' };
      const { url, expiresAt } = options.fileUrls.issue(root, path);
      return { path, ...local, url, size: file.size, mtimeMs: file.mtimeMs, expiresAt };
    },

    // 0.138.0：办公文档转成 PDF，地址指向 Host 的 PDF 缓存（同一套令牌）。
    'workspace.officePdf': async ({ workspaceId, sessionId, folder, path, artifactSeq }) => {
      const { file } = await resolveWorkspaceFile(
        workspaceId,
        sessionId,
        path,
        folder,
        artifactSeq,
      );
      if (!file || !options.fileUrls) return { path, unavailable: 'not_found' };
      if (options.office === undefined) return { path, unavailable: 'engine_missing' };
      try {
        const pdf = await options.office.convert(file);
        await mkdir(options.office.pdfDirectory, { recursive: true, mode: 0o700 });
        const root = await realpath(options.office.pdfDirectory);
        const { url, expiresAt } = options.fileUrls.issue(root, pdf.file);
        return {
          path,
          url,
          ...(pdf.pageCount !== undefined && { pageCount: pdf.pageCount }),
          ...(pdf.missingFonts.length > 0 && { missingFonts: pdf.missingFonts }),
          expiresAt,
        };
      } catch (error) {
        if (error instanceof OfficeConversionFailed) {
          return { path, unavailable: error.reason, message: error.message };
        }
        throw error;
      }
    },

    'workspace.writeFile': async ({
      workspaceId,
      sessionId,
      folder,
      path,
      text,
      expectedMtimeMs,
    }) => {
      if (!isSafeRelativePath(path)) {
        throw invalidParams(['path'], 'path must be a relative path inside the directory');
      }
      const { dir: root } = await changeDirectory(workspaceId, sessionId, folder);
      try {
        return await writeWorkspaceFile(root, path, text, expectedMtimeMs);
      } catch (error) {
        if (error instanceof WriteRejected) throw invalidParams(['path'], error.message);
        throw error;
      }
    },

    // 0.102.0：分块读文件（远程客户端用，`/files/` 只服务本机）。只给 sessionId 时工作区由会话定。
    'files.read': async ({ workspaceId, sessionId, path, artifactSeq, offset, length }) => {
      let workspace: string | undefined = workspaceId;
      if (workspace === undefined && sessionId !== undefined) {
        const session = storage.sessions.get(sessionId);
        if (!session) throw sessionNotFound(sessionId);
        workspace = session.workspaceId;
      }
      if (workspace === undefined) {
        throw invalidParams(['workspaceId'], 'workspaceId or sessionId is required');
      }
      const { file } = await resolveWorkspaceFile(
        workspace,
        sessionId,
        path,
        undefined,
        artifactSeq,
      );
      if (!file) throw invalidParams(['path'], 'path is not an existing file inside the directory');
      try {
        return await readFileChunk(file.real, path, offset, length);
      } catch (error) {
        if (error instanceof FileReadRejected) throw invalidParams(['path'], error.message);
        throw error;
      }
    },

    'session.checkpoints': async ({ sessionId }) => {
      const session = storage.sessions.get(sessionId);
      if (!session) throw sessionNotFound(sessionId);
      if (!options.checkpoints) return { repo: false, turns: [] };
      return options.checkpoints.list(sessionId, await resolveWorkspacePath(session.cwd));
    },

    'provider.list': () => ({ providers: storage.providers.list().map(toProviderProfile) }),

    'zuvApi.get': async () => ({ connection: await requireZuvApi().read() }),
    'zuvApi.login': async () => ({ connection: await requireZuvApi().login() }),
    'zuvApi.cancel': async ({ requestId }) => ({
      connection: await requireZuvApi().cancel(requestId),
    }),
    'zuvApi.disconnect': async () => ({ connection: await requireZuvApi().disconnect() }),
    'zuvApi.refreshModels': async () => ({ connection: await requireZuvApi().refreshModels() }),

    'provider.upsert': async (params) => {
      if (params.id === ZUV_API_PROVIDER_ID)
        throw invalidParams(['id'], 'ZUV API login manages this provider');
      if (params.kind === 'chatgpt') return upsertChatgpt(params);
      if (params.kind === 'google-vertex' && bridge?.googleVertex !== true)
        throw invalidParams(['kind'], 'this engine does not support Google Vertex');
      return serialProvider(async () => {
        const existing = storage.providers.get(params.id);
        if (!existing && params.id === 'zuv')
          throw invalidParams(['id'], 'zuv is reserved for the ZUV service account');
        if (existing && existing.kind !== params.kind) {
          throw invalidParams(['kind'], `kind of provider ${params.id} cannot be changed`);
        }
        if (
          (params.kind === 'openai-compatible' || params.kind === 'google-vertex') &&
          !params.models.some((model) => model.id === params.defaultModelId)
        ) {
          throw invalidParams(['defaultModelId'], 'defaultModelId must be one of models');
        }
        if (params.kind === 'openai-compatible' && params.transcriptionModels !== undefined) {
          const ids = params.transcriptionModels.map((model) => model.id);
          if (new Set(ids).size !== ids.length) {
            throw invalidParams(['transcriptionModels'], 'transcription model IDs must be unique');
          }
        }
        if (params.kind === 'openai-compatible' && params.imageModels !== undefined) {
          const ids = params.imageModels.map((model) => model.id);
          if (new Set(ids).size !== ids.length) {
            throw invalidParams(['imageModels'], 'image model IDs must be unique');
          }
        }

        const candidate: ProviderConfig = toProviderConfig(
          {
            id: params.id,
            kind: params.kind,
            displayName: params.displayName,
            models: params.models,
            defaultModelId: params.defaultModelId,
            createdAt: '',
            updatedAt: '',
            ...('baseURL' in params && params.baseURL !== undefined && { baseURL: params.baseURL }),
            ...(params.kind !== 'deepseek-official' && {
              api: params.api,
              ...(params.kind === 'google-vertex' &&
                params.vertex !== undefined && { vertex: params.vertex }),
              ...(params.compat !== undefined && { compat: params.compat }),
            }),
            // DeepSeek 官方只认 compat 的 `toolSearch`（Codex 的工具搜索开或关，网关的 `toolSearchMode`）；别的开关是给
            // 自己填地址的 Provider 的，照旧丢掉。
            ...(params.kind === 'deepseek-official' &&
              params.compat?.toolSearch !== undefined && {
                compat: { toolSearch: params.compat.toolSearch },
              }),
          },
          undefined,
        );
        const issues = bridge?.validateProvider?.(candidate) ?? [];
        if (issues.length > 0) {
          throw new HostError(
            'INVALID_PARAMS',
            `the engine does not accept this provider: ${issues.map((i) => i.message).join('; ')}`,
            { issues },
          );
        }

        let secretRef = existing?.secretRef;
        const secret = params.kind === 'google-vertex' ? params.serviceAccountJson : params.apiKey;
        if (typeof secret === 'string') {
          secretRef = params.id;
          await secrets.set(secretRef, secret);
        } else if (secret === null) {
          if (secretRef !== undefined) await secrets.delete(secretRef);
          secretRef = undefined;
        }

        const now = isoNow();
        const record: ProviderProfileRecord = {
          id: params.id,
          kind: params.kind,
          displayName: params.displayName,
          models: params.models,
          defaultModelId: params.defaultModelId,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        if ('baseURL' in params && params.baseURL !== undefined) record.baseURL = params.baseURL;
        if (params.kind === 'google-vertex' && params.vertex !== undefined)
          record.vertex = params.vertex;
        if (params.kind !== 'deepseek-official') {
          record.api = params.api;
          if (params.compat !== undefined) record.compat = params.compat;
        } else if (params.compat?.toolSearch !== undefined) {
          record.compat = { toolSearch: params.compat.toolSearch };
        }
        // 转写模型（0.92.0）：省略时保留已存的（旧客户端不知道这个字段）；空数组清空。
        if (params.kind === 'openai-compatible') {
          const transcription = params.transcriptionModels ?? existing?.transcriptionModels;
          if (Array.isArray(transcription) && transcription.length > 0) {
            record.transcriptionModels = transcription;
          }
          // 图片模型（0.139.0）：规则同转写模型。
          const images = params.imageModels ?? existing?.imageModels;
          if (Array.isArray(images) && images.length > 0) record.imageModels = images;
        }
        if (secretRef !== undefined) record.secretRef = secretRef;
        if (existing?.enabled === false) record.enabled = false;
        if (existing) storage.providers.update(record);
        else storage.providers.insert(record);
        await applyProviders();
        return { provider: toProviderProfile(record), created: !existing };
      });
    },

    'provider.remove': async ({ providerId }) => {
      await serialProvider(async () => {
        const provider = storage.providers.get(providerId);
        if (!provider) {
          throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
        }
        const open = storage.sessions
          .list({ includeRemovedWorkspaces: true })
          .filter((session) => session.providerId === providerId && session.state !== 'closed');
        if (open.length > 0) {
          throw new HostError(
            'RESOURCE_IN_USE',
            `provider ${providerId} is used by open sessions`,
            {
              sessionIds: open.map((session) => session.id as SessionId),
            },
          );
        }
        if (provider.secretRef !== undefined) await secrets.delete(provider.secretRef);
        storage.providers.delete(providerId);
        // 用量记录归属于 Provider（0.62.0 的用量统计），随它一起删。
        if (storage.usage.deleteProvider(providerId) > 0) options.usage?.service.recordsChanged();
        await applyProviders();
        return {};
      });
      if (providerId === ZUV_API_PROVIDER_ID) await options.zuvApi?.disconnect();
      return {};
    },

    'provider.test': async ({ providerId, modelId }) => {
      if (providerId === ZUV_API_PROVIDER_ID) {
        const connection = await requireZuvApi().refreshModels();
        const error =
          connection.error ??
          connection.modelsError ??
          (connection.status === 'connected' ? undefined : 'invalid_api_key');
        return error
          ? {
              ok: false,
              reason: 'auth',
              error: { category: 'missing_credentials', message: error },
            }
          : { ok: true };
      }
      const provider = storage.providers.get(providerId);
      if (!provider) {
        throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
      }
      if (bridge?.testProvider === undefined) {
        return {
          ok: false,
          error: { category: 'unknown', message: 'provider test is not available in this host' },
          reason: 'unknown',
        };
      }
      const config = toProviderConfig(provider, await secretOf(secrets, provider));
      return bridge.testProvider(config, modelId ?? provider.defaultModelId);
    },

    'provider.discoverModels': async ({ providerId, baseURL, apiKey, modelId }) => {
      if ((providerId === undefined) === (baseURL === undefined) || (providerId && apiKey))
        throw invalidParams(
          ['providerId'],
          'provide a stored providerId or an unsaved baseURL and key',
        );
      if (providerId !== undefined) {
        const target = await serialProvider(async () => {
          const provider = storage.providers.get(providerId);
          if (!provider)
            throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
          if (provider.kind !== 'openai-compatible')
            throw invalidParams(
              ['providerId'],
              'model discovery requires an OpenAI-compatible provider',
            );
          const catalog = publicModelCatalog(provider.baseURL ?? '');
          if (catalog) return { catalog };
          // Snapshot endpoint and credential under the same lock as provider.upsert.
          if (!isZuvApiBaseURL(provider.baseURL ?? '')) ollamaOrigin(provider.baseURL ?? '');
          return {
            baseURL: provider.baseURL ?? '',
            apiKey: await secretOf(secrets, provider),
            modelId,
          };
        });
        if (target.catalog) return discoverPublicModels(target.catalog, modelId);
        return isZuvApiBaseURL(target.baseURL)
          ? discoverZuvModels(modelId, fetch, target.apiKey ? { apiKey: target.apiKey } : undefined)
          : discoverOllamaModels(target);
      }
      const catalog = publicModelCatalog(baseURL ?? '');
      if (catalog) return discoverPublicModels(catalog, modelId);
      if (isZuvApiBaseURL(baseURL ?? ''))
        return discoverZuvModels(modelId, fetch, apiKey ? { apiKey } : undefined);
      return discoverOllamaModels({ baseURL: baseURL ?? '', apiKey, modelId });
    },

    // 0.139.0：已存的 Provider 用 SecretStore 里的 Key，没保存的表单带地址与可选的 Key（只在这次请求里用）。
    'provider.discoverImageModels': async ({ providerId, baseURL, apiKey }) => {
      if ((providerId === undefined) === (baseURL === undefined) || (providerId && apiKey))
        throw invalidParams(
          ['providerId'],
          'provide a stored providerId or an unsaved baseURL and key',
        );
      if (providerId === undefined) return discoverImageModels({ baseURL: baseURL ?? '', apiKey });
      const target = await serialProvider(async () => {
        const provider = storage.providers.get(providerId);
        if (!provider)
          throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
        if (provider.kind !== 'openai-compatible' || provider.baseURL === undefined)
          throw invalidParams(['providerId'], 'image models need an OpenAI-compatible provider');
        return { baseURL: provider.baseURL, apiKey: await secretOf(secrets, provider) };
      });
      return discoverImageModels(target);
    },

    // 0.129.0：失败（没装、没登录、启动不了）不报给客户端，建会话时照常报。停用的 Provider 不启动。
    'provider.prewarm': async ({ providerId }) => {
      const provider = storage.providers.get(providerId);
      if (provider !== undefined && provider.enabled !== false && bridge?.prewarm !== undefined) {
        await bridge.prewarm(providerId).catch(() => {});
      }
      return {};
    },
    'provider.setEnabled': ({ providerId, enabled }) =>
      serialProvider(async () => {
        const provider = storage.providers.get(providerId);
        if (!provider) {
          throw new HostError('PROVIDER_NOT_FOUND', `provider ${providerId} not found`);
        }
        const { enabled: _was, ...rest } = provider;
        const record: ProviderProfileRecord = enabled ? rest : { ...rest, enabled: false };
        if ((provider.enabled !== false) !== enabled) {
          record.updatedAt = isoNow();
          storage.providers.update(record);
        }
        return { provider: toProviderProfile(record) };
      }),

    // 客户端读账号（连上、回到前台）时顺带让过期的用量在后台重读，结果经 account.updated 到（usage-refresh.ts）。
    'account.list': async () => {
      const accounts = requireAccounts();
      const list = await accounts.list();
      accounts.usage.nudge();
      return { accounts: list };
    },

    'account.get': async ({ kind, id, refresh, checkUpdate }) => {
      const accounts = requireAccounts();
      const account = await accounts.read(
        { kind, id },
        { ...(refresh === true && { refresh }), ...(checkUpdate === true && { checkUpdate }) },
      );
      if (refresh !== true) accounts.usage.nudge(id ?? kind);
      return { account };
    },

    'account.setPath': async ({ kind, path }) => ({
      account: await requireAccounts().setPath(kind, path),
    }),

    'account.install': async ({ kind }) => ({ account: await requireAccounts().install(kind) }),

    'account.login': async ({ kind, id, method, upstream, option, apiKey }) => ({
      account: await requireAccounts().login({ kind, id }, method, {
        ...(upstream !== undefined && { upstream }),
        ...(option !== undefined && { option }),
        ...(apiKey !== undefined && { apiKey }),
      }),
    }),

    'account.upstreams': async ({ kind, id }) => ({
      upstreams: await requireAccounts().upstreams({ kind, id }),
    }),

    'account.cancelLogin': async ({ kind, id, loginId }) => ({
      account: await requireAccounts().cancelLogin({ kind, id }, loginId),
    }),

    'account.logout': async ({ kind, id, upstream }) => ({
      account: await requireAccounts().logout(
        { kind, id },
        upstream === undefined ? {} : { upstream },
      ),
    }),

    'account.consumeResetCredit': async ({ kind, id, ...request }) =>
      requireAccounts().consumeResetCredit({ kind, id }, request),

    // 0.63.0：同一来源的多个账号。
    'account.add': async ({ kind, label }) => ({
      account: await requireAccounts().add(kind, label),
    }),

    'account.remove': async ({ id }) => {
      await requireAccounts().remove(id, () =>
        storage.sessions
          .list({ includeRemovedWorkspaces: true })
          .filter((session) => session.providerId === id && session.state !== 'closed')
          .map((session) => session.id),
      );
      return {};
    },

    'account.setLabel': async ({ id, label }) => ({
      account: await requireAccounts().setLabel(id, label),
    }),

    'account.setModelContextWindow': async ({ id, modelId, contextWindow }) => {
      const account = requireAccounts();
      if (account.kindOf(id) !== 'chatgpt') {
        throw invalidParams(['id'], 'this account does not support context window settings');
      }
      const { models } = await account.models({ kind: 'chatgpt', id });
      const model = models.find((entry) => entry.id === modelId);
      const settings = model?.contextWindowSettings;
      if (settings === undefined) {
        throw invalidParams(
          ['modelId'],
          'this model does not provide a configurable context window',
        );
      }
      if (contextWindow !== null && contextWindow > settings.max) {
        throw invalidParams(['contextWindow'], `context window must not exceed ${settings.max}`);
      }
      return serialProvider(async () => {
        const existing = storage.providers.get(id);
        if (existing === undefined)
          throw new HostError('PROVIDER_NOT_FOUND', `provider ${id} not found`);
        const next = mergeAccountModelSettings(models, existing.models).map((entry) => {
          if (entry.id !== modelId) return entry;
          return {
            ...entry,
            contextWindow: contextWindow ?? settings.default,
            contextWindowSettings: {
              default: settings.default,
              max: settings.max,
              ...(contextWindow !== null && { override: contextWindow }),
            },
          };
        });
        const record = { ...existing, models: next, updatedAt: isoNow() };
        storage.providers.update(record);
        await applyProviders();
        return { provider: toProviderProfile(record) };
      });
    },

    'session.create': async (params, context) => {
      if (!params.sessionId) return { session: await sessions.create(params) };
      const owner =
        context.principal?.kind === 'device' ? `device:${context.principal.deviceId}` : 'local';
      const body = JSON.stringify(params);
      const receipt = storage.db
        .prepare('SELECT owner,params FROM session_create_requests WHERE session_id=?')
        .get(params.sessionId);
      if (receipt) {
        if (receipt.owner !== owner || receipt.params !== body)
          throw invalidParams(['sessionId'], 'session creation identity changed');
        assertSessionVisible(storage, params.sessionId);
        const snapshot = events.snapshot(params.sessionId);
        if (!snapshot)
          throw new HostError('INVALID_STATE', 'Session creation is incomplete', {
            state: 'closed',
          });
        return { session: withArchive(snapshot.session) };
      }
      if (storage.sessions.get(params.sessionId))
        throw invalidParams(['sessionId'], 'session identity is already in use');
      const pending = creating.get(params.sessionId);
      if (pending) {
        if (pending.owner !== owner || pending.params !== body)
          throw invalidParams(['sessionId'], 'session creation identity changed');
        return { session: await pending.result };
      }
      const result = sessions.create(params, { creation: { owner, params: body } });
      creating.set(params.sessionId, { owner, params: body, result });
      try {
        return { session: await result };
      } finally {
        creating.delete(params.sessionId);
      }
    },

    'session.list': ({ workspaceId, parentSessionId, sideOf, archived }) => {
      if (workspaceId !== undefined) {
        const workspace = storage.workspaces.get(workspaceId);
        if (!workspace || workspace.removedAt !== undefined) {
          throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
        }
      }
      // 默认不含子会话；给了 parentSessionId 只列它的子会话（domain-model §3.3.1）。
      if (parentSessionId !== undefined) assertSessionVisible(storage, parentSessionId);
      if (sideOf !== undefined) assertSessionVisible(storage, sideOf);
      // 0.23.0：默认不含已归档的会话，archived 时只列它们。
      const records = storage.sessions.list({
        ...(workspaceId !== undefined && { workspaceId }),
        ...(parentSessionId !== undefined && { parentSessionId }),
        ...(sideOf !== undefined && { sideOf }),
        ...(archived === true && { archived: 'only' as const }),
      });
      return {
        // 频道的协调者与线程（0.120.0）在频道里看，不进会话列表；开在用户项目里的线程（0.134.0）除外。
        sessions: records.flatMap((record) => {
          if (!listedSession(storage, record)) return [];
          return [events.listRow(record)];
        }),
      };
    },

    'host.activity': () => sessions.quitActivity(),

    'session.composerCatalog': async ({ sessionId }) => {
      assertSessionVisible(storage, sessionId);
      return sessions.composerCatalog(
        sessionId,
        (cwd) => options.plugins?.enabledSkills(cwd) ?? Promise.resolve([]),
      );
    },

    'session.get': ({ sessionId }) => {
      assertSessionVisible(storage, sessionId);
      const snapshot = events.snapshot(sessionId);
      if (!snapshot) throw sessionNotFound(sessionId);
      return { ...snapshot, session: withArchive(snapshot.session) };
    },

    // 0.23.0：用户改名，标题去掉首尾空白后不能是空的。
    'session.rename': async ({ sessionId, title }) => {
      assertSessionVisible(storage, sessionId);
      const trimmed = title.trim();
      if (trimmed === '') throw invalidParams(['title'], 'title must not be blank');
      return { session: withArchive(await sessions.rename(sessionId, trimmed)) };
    },

    // 0.23.0：归档前先关闭会话；只有顶层、不是支线的会话能归档。已归档时不改时刻。0.81.0：归档时给会话开的 worktree 打快照、删目录，
    // 取消归档时重开（domain-model §3.36）。
    'session.archive': async ({ sessionId, archived }) => {
      assertSessionVisible(storage, sessionId);
      const record = storage.sessions.get(sessionId);
      if (!record) throw sessionNotFound(sessionId);
      if (record.parentSessionId !== undefined || record.side) {
        throw invalidParams(['sessionId'], 'only top-level sessions can be archived');
      }
      if (archived) await options.autoTuner?.beforeClose(sessionId);
      const worktrees = await sessions.archive(sessionId, archived);
      const snapshot = events.snapshot(sessionId);
      if (!snapshot) throw sessionNotFound(sessionId);
      return {
        session: withArchive(snapshot.session),
        ...(worktrees.length > 0 && { worktrees }),
      };
    },

    // 0.43.0：永久删掉已归档的会话（domain-model §3.20）。
    'session.delete': async ({ sessionId, force }) => {
      assertSessionVisible(storage, sessionId);
      return sessions.delete(sessionId, { ...(force !== undefined && { force }) });
    },

    'session.usage': async ({ archived }) => ({
      sessions: await sessions.usage(archived === true),
    }),

    'session.configure': async (params) => ({ session: await sessions.configure(params) }),
    'session.handoffPreview': (params) => sessions.handoffPreview(params),
    // 0.81.0：在本地 checkout 与 worktree 之间换目录（domain-model §3.36）。
    'session.move': async (params) => {
      assertSessionVisible(storage, params.sessionId);
      const result = await sessions.move(params);
      return { ...result, session: withArchive(result.session) };
    },

    'session.send': (params, { client }) => sessions.send(params, client),

    'session.cancel': async ({ sessionId }) => {
      await sessions.cancel(sessionId);
      return {};
    },

    'session.close': async ({ sessionId }) => {
      await options.autoTuner?.beforeClose(sessionId);
      await sessions.close(sessionId);
      return {};
    },

    // 恢复一个已归档的会话（在它里面接着发消息）即取消归档（0.23.0）。
    'session.resume': async ({ sessionId }) => {
      const session = await sessions.resume(sessionId);
      if (storage.sessions.get(sessionId)?.archivedAt !== undefined) {
        storage.sessions.setArchived(sessionId, undefined);
        events.touch([sessionId]);
      }
      return { session };
    },

    'session.fork': async (params) => ({ session: await sessions.fork(params) }),
    'session.createFromHistory': async ({ sessionId, ...options }) => ({
      session: await sessions.createFromHistory(sessionId, options),
    }),
    'session.rewind': (params) => sessions.rewind(params),
    'session.undo': (params) => sessions.undo(params),
    'session.workGroupSummaries': (params) => sessions.readWorkGroupSummaries(params),
    'session.recap': (params) => sessions.recap(params),
    'session.respondInsight': (params) => sessions.respondInsight(params),
    'session.redo': (params) => sessions.redo(params),

    // 0.24.0：由命令开始的回合，没有 user.message（domain-model §4.7）。
    'session.compact': ({ sessionId }) => sessions.compact(sessionId),

    'session.review': (params) => sessions.review(params),

    // 0.75.0：第二意见。
    'session.secondOpinion': ({ sessionId, focus, ...request }, { client }) =>
      opinions().request(
        sessionId,
        {
          ...request,
          ...(focus !== undefined && { focus: focus.trim() }),
          requestedBy: 'user',
        },
        client,
      ),

    'session.quoteOpinion': (params, { client }) => opinions().quote(params, client),

    // 0.35.0：会话目标。
    'session.setGoal': (params, { client }) => sessions.setGoal(params, client),

    'session.updateGoal': ({ sessionId, status }) => sessions.updateGoal(sessionId, status),

    'session.clearGoal': ({ sessionId }) => sessions.clearGoal(sessionId),
    'session.setAutoContinue': (params) => sessions.setAutoContinue(params),
    'session.continueWithModel': (params, { client }) => sessions.continueWithModel(params, client),
    'session.retryTurn': (params, { client }) => sessions.retryTurn(params, client),
    'routing.decisions': (params) => events.routingDecisions(params),

    'pending.update': async (params) => ({ pending: await sessions.updatePending(params) }),

    'pending.cancel': (params) => ({ pending: sessions.cancelPending(params) }),

    'pending.resume': async ({ sessionId }) => ({
      pendingMessages: await sessions.resumePending(sessionId),
    }),

    'file.upload': async (params) => ({ file: await imageStore().uploadFile(params) }),
    'file.read': (params) => imageStore().readFile(params),
    'image.upload': async (params) => ({ image: await imageStore().upload(params) }),

    'image.read': (params) => imageStore().read(params),

    'settings.get': () => ({ settings: settings.get() }),
    'themes.list': () => themes().list(),
    'themes.get': ({ id, backdropStatus }) => themes().get(id, backdropStatus),
    'themes.save': (input) => themes().save(input),
    'themes.create': (input) => themes().create(input),
    'themes.delete': ({ id }) => themes().delete(id),
    'themes.setActive': ({ id, expected }) => themes().setActive(id, expected),
    'sync.cancelBundle': ({ vaultId, entityId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.cancelBundle(vaultId, entityId);
    },
    'sync.bundleVaults': () => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.bundleVaults();
    },
    'sync.bundles': ({ vaultId, after }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.bundleList(vaultId, after);
    },
    'sync.bundlePreview': ({ vaultId, entityId, fileOffset, opId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.bundlePreview(vaultId, entityId, fileOffset, opId);
    },
    'sync.bundleVersions': ({ vaultId, entityId, after }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.bundleVersions(vaultId, entityId, after);
    },
    'sync.keepLocalBundle': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.keepLocalBundle(params);
    },
    'sync.bundleTargets': ({ vaultId, entityId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.bundleTargets(vaultId, entityId);
    },
    'sync.applyBundle': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.applyBundle(params);
    },
    'sync.bundleFile': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.bundleFile(params);
    },
    'sync.editBundleFile': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.editBundleFile(params);
    },
    'sync.retryBundle': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.retryBundle(params);
    },
    'sync.settingsConflicts': ({ after }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.settingsConflicts(after);
    },
    'sync.sessionConflicts': ({ after }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.sessionConflicts(after);
    },
    'sync.previewSessionMerge': ({ entityId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.previewSessionMerge(entityId);
    },
    'sync.resolveSession': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resolveSession(params);
    },
    'sync.previewSettingsMerge': ({ entityId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.previewSettingsMerge(entityId);
    },
    'sync.resolveSettings': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resolveSettings(params);
    },
    'sync.projectCatalog': ({ enable }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.projectCatalog(enable);
    },
    'sync.memoryConflicts': ({ after }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.memoryConflicts(after);
    },
    'sync.previewMemoryMerge': ({ entityId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.previewMemoryMerge(entityId);
    },
    'sync.resolveMemory': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resolveMemory(params);
    },
    'sync.resolveProject': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resolveProject(params);
    },
    'sync.configure': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.configure(params);
    },
    'sync.retry': () => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.retry();
    },
    'sync.recoverOutbox': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoverOutbox(params);
    },
    'sync.resetPrepare': ({ restart }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resetPrepare(restart);
    },
    'sync.resetApply': ({ jobId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resetApply(jobId);
    },
    'sync.resetCancel': ({ jobId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.resetCancel(jobId);
    },
    'sync.devices': () => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.devices();
    },
    'sync.approveDevice': ({ deviceId }, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.approveDevice(deviceId, context.signal);
    },
    'sync.workspaceCapture': (params) => {
      if (!options.sync)
        throw new HostError('INVALID_STATE', 'sync is unavailable', { state: 'closed' });
      return options.sync.workspaceCapture(params);
    },
    'sync.workspaceSnapshots': ({ sessionId }) =>
      options.sync?.workspaceSnapshots(sessionId) ?? { snapshots: [] },
    'sync.workspaceDiscard': ({ restoreId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.workspaceDiscard(restoreId);
    },
    'sync.workspaceRestore': (params) => {
      if (!options.sync)
        throw new HostError('INVALID_STATE', 'sync is unavailable', { state: 'closed' });
      return options.sync.workspaceRestore(params);
    },
    'sync.recoveryRequest': ({ vaultId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoveryRequest(vaultId);
    },
    'sync.recoveryInfo': () => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoveryInfo();
    },
    'sync.recoveryStatus': ({ vaultId, refresh }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoveryStatus(vaultId, refresh);
    },
    'sync.recoveryComplete': ({ vaultId, requestId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoveryComplete(vaultId, requestId);
    },
    'sync.recoverySnapshot': ({ vaultId, jobId }, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoverySnapshot(vaultId, jobId, context.signal);
    },
    'sync.recoveryDownload': (params, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.recoveryDownload(params, context.signal);
    },
    'sync.unlockKeys': ({ vaultId }, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.unlockKeys(vaultId, context.signal);
    },
    'sync.deleteCloud': ({ vaultId, stepUpId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.deleteCloud(vaultId, stepUpId);
    },
    'sync.detach': ({ vaultId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.detach(vaultId);
    },
    'sync.cancelRecovery': () => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.cancelRecovery();
    },
    'sync.exportLocal': ({ directory }, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.exportLocal(directory, context.signal);
    },
    'sync.importPrepare': ({ path }, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importPrepare(path, context.signal);
    },
    'sync.importApply': ({ importId }, context) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importApply(importId, context.signal);
    },
    'sync.importList': () => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importList();
    },
    'sync.importRead': ({ importId, after }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importRead(importId, after);
    },
    'sync.importEntry': ({ importId, entryId }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importEntry(importId, entryId);
    },
    'sync.importConversation': ({ importId, sessionId, afterSeq }) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importConversation(importId, sessionId, afterSeq);
    },
    'sync.importRestorePreview': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importRestorePreview(params);
    },
    'sync.importRestore': (params) => {
      if (!options.sync)
        throw new HostError('SYNC_FAILED', 'UPGRADE_REQUIRED', { code: 'UPGRADE_REQUIRED' });
      return options.sync.importRestore(params);
    },
    'sync.status': () => {
      if (options.sync) return options.sync.status();
      const vault = storage.sync.activeVault();
      return SyncStatusSchema.parse({
        protocol: 'wevir-sync/1',
        artifactRevision: 1,
        ...(vault && {
          binding: {
            vaultId: vault.vaultId,
            deviceId: vault.deviceId,
            enabled: vault.enabled,
            revision: vault.revision,
            categories: vault.categories,
            projectIds: vault.projectIds,
          },
        }),
        ...(vault
          ? storage.sync.counts(vault.vaultId)
          : { pending: 0, quarantined: 0, conflicts: 0 }),
      });
    },
    // 0.102.0：防休眠的判定在 Host，桌面主进程按它执行。
    'power.get': () => ({ keepAwake: options.keepAwake?.keepAwake ?? false }),

    // 0.91.0：官方插件市场。
    'market.status': () => market().status(),
    'market.index': ({ refresh }) => market().index(refresh === true),
    'market.file': ({ entry, path }) => market().file(entry, path),
    // 0.99.0：下载、校验后走 plugin.install 的同一套事务。
    'market.install': ({ entry, inputs, replace, expectedDigest }) =>
      market().install(
        entry,
        (root, signal) =>
          plugins().installPlugin(root, {
            ...(inputs !== undefined && { inputs }),
            ...(replace !== undefined && { replace }),
            ...(expectedDigest !== undefined && { expectedDigest }),
            signal,
          }),
        'install',
        expectedDigest,
      ),
    'market.installCancel': ({ entry }) => {
      market().cancelInstall(entry);
      return {};
    },

    'settings.update': async (params) => {
      // 0.78.0：输出风格只收 Host 认识的名字。
      const style = params.settings.outputStyle;
      if (style !== undefined && !isOutputStyle(style)) {
        throw invalidParams(['settings', 'outputStyle'], `unknown output style ${style}`);
      }
      const updated = await settings.update(params.settings);
      // 0.95.0：关掉写作风格时删掉建档用的样本（档案留着）。
      if (params.settings.writingStyle === false) {
        await options.writingStyle?.discardSamples();
      }
      return { settings: updated };
    },

    // 0.95.0：用户看、改、删写作风格档案（domain-model §3.43）。
    'writingStyle.get': async () => {
      const profile = await writingStyleStore().get();
      return profile === undefined ? {} : { profile };
    },
    'writingStyle.update': async ({ content, revision }) => {
      const store = writingStyleStore();
      try {
        return await store.save(content, {
          by: 'user',
          ...(revision !== undefined && { revision }),
        });
      } catch (error) {
        if (error instanceof WritingStyleError) throw invalidParams(['content'], error.message);
        throw error;
      }
    },
    'writingStyle.delete': async () => {
      await writingStyleStore().delete();
      return {};
    },

    // 0.57.0：用户管理跨会话记忆（domain-model §3.21）。
    'memory.list': async ({ workspaceId }) => {
      const memory = memoryStore();
      return memoryCall(() =>
        memory.listAll(
          workspaceId === undefined ? undefined : memoryWorkspace('project', workspaceId),
        ),
      );
    },

    'memory.read': async ({ scope, workspaceId, name }) => {
      const memory = memoryStore();
      const workspace = memoryWorkspace(scope, workspaceId);
      const note = toMemoryNote(
        await memoryCall(() => memory.read(scope, workspace, name, { includeDisabled: true })),
      );
      const origin = withSourceStatus(note.origin);
      const lastEdit = withSourceStatus(note.lastEdit);
      return {
        note: {
          ...note,
          ...(origin !== undefined && { origin }),
          ...(lastEdit !== undefined && { lastEdit }),
        },
      };
    },

    'memory.update': async ({
      scope,
      workspaceId,
      name,
      revision,
      type,
      description,
      content,
      paths,
      invalidate,
    }) => {
      const memory = memoryStore();
      const workspace = memoryWorkspace(scope, workspaceId);
      const result = await memoryCall(() =>
        memory.update(scope, workspace, name, revision, {
          ...(type !== undefined && { type }),
          ...(description !== undefined && { description }),
          ...(content !== undefined && { content }),
          ...(paths !== undefined && { paths }),
          ...(invalidate !== undefined && { invalidate }),
        }),
      );
      return {
        note: toMemoryNote(result.note),
        ...(result.conflict === true && { conflict: true as const }),
      };
    },

    'memory.setEnabled': async ({ scope, workspaceId, name, enabled }) => {
      const memory = memoryStore();
      const workspace = memoryWorkspace(scope, workspaceId);
      return {
        note: toMemoryNote(
          await memoryCall(() => memory.setEnabled(scope, workspace, name, enabled)),
        ),
      };
    },

    'memory.delete': async ({ scope, workspaceId, name, revision }) => {
      const memory = memoryStore();
      const workspace = memoryWorkspace(scope, workspaceId);
      const result = await memoryCall(() =>
        memory.delete(scope, workspace, name, {
          includeDisabled: true,
          ...(revision !== undefined && { revision }),
        }),
      );
      return result.conflict === undefined
        ? {}
        : { conflict: true as const, note: toMemoryNote(result.conflict) };
    },

    'usage.turns': async ({ sessionIds }) => ({ turns: usageStats().service.turns(sessionIds) }),
    'usage.summary': async ({ edges, filter }) => {
      const service = usageStats().service;
      const summary = service.summary(edges, filter);
      const savings = await service.savings(edges, filter);
      return { ...summary, ...(savings !== undefined && { savings }) };
    },
    'usage.records': async (params) => {
      if (params.to < params.from) throw invalidParams(['to'], 'to must not be before from');
      return usageStats().service.records(params);
    },
    'usage.pricing': async ({ refresh }) => {
      const { pricing } = usageStats();
      if (refresh === true) await pricing.refresh();
      return { pricing: pricing.status() };
    },
    'checks.list': ({ workspaceId }) => verification().listChecks(workspaceId),
    'checks.candidates': async ({ workspaceId }) => ({
      candidates: await verification().candidates(workspaceId),
    }),
    'checks.save': async ({ workspaceId, check }) => ({
      check: await verification().saveCheck(workspaceId, check),
    }),
    'checks.remove': async ({ workspaceId, checkId }) => ({
      removed: await verification().removeCheck(workspaceId, checkId),
    }),
    'checks.setRepair': async ({ workspaceId, repair }) => ({
      repair: await verification().setRepair(workspaceId, repair),
    }),
    'verification.run': ({ sessionId, checkIds }) => verification().run(sessionId, checkIds),
    'verification.cancel': ({ sessionId }) => verification().cancel(sessionId),
    'verification.status': (params) => verification().status(params),
    'verification.output': ({ sessionId, runId, offset }) =>
      verification().output(sessionId, runId, offset),

    // 0.77.0：会话全文搜索。客户端（用户）可以搜全部项目；Agent 的 wevir_session_search 只限它的项目（app-tools.ts）。
    'search.query': (params) => {
      try {
        return search().query(params);
      } catch (error) {
        if (error instanceof SearchQueryError) throw invalidParams(['query'], error.message);
        throw error;
      }
    },
    'search.status': () => search().status(),
    'search.rebuild': () => search().rebuild(),

    // 0.67.0：行级批注（ADR-0009）。目录的选法同 workspace.diff。
    'review.list': async ({ workspaceId, sessionId, status }) => ({
      comments: await review().list(await reviewDirectory(workspaceId, sessionId), status),
    }),
    'review.add': async ({ workspaceId, sessionId, ...input }) => ({
      comment: await review().add(await reviewDirectory(workspaceId, sessionId), {
        ...input,
        ...(sessionId !== undefined && { sessionId }),
      }),
    }),
    'review.update': async ({ commentId, body }) => ({
      comment: await review().update(commentId, body),
    }),
    'review.remove': ({ commentIds }) => ({ removed: review().remove(commentIds) }),
    'review.send': async ({ workspaceId, sessionId, ...params }, { client }) =>
      review().send(await reviewDirectory(workspaceId, sessionId), params, client),

    // 0.76.0：任务回顾（ADR-0012）。
    'context.preview': ({ sessionId }) => {
      assertSessionVisible(storage, sessionId);
      if (options.contexts === undefined) throw invalidParams([], 'this host has no context packs');
      return options.contexts.preview(sessionId);
    },
    'context.search': (params) => {
      if (options.contextSearch === undefined)
        throw invalidParams([], 'this host has no context search');
      return options.contextSearch.query(params);
    },
    'episode.list': (params) => episodes().list(params),
    'episode.get': ({ id }) => ({ episode: episodes().get(id) }),
    'episode.update': (params) => episodes().update(params),
    'episode.delete': (params) => episodes().delete(params),
    'episode.refresh': async ({ sessionId }) => {
      assertSessionVisible(storage, sessionId);
      const episode = await episodes().refresh(sessionId, true);
      return episode === undefined ? {} : { episode };
    },
    'retro.get': ({ sessionId, redact }) =>
      retroService().get(sessionId, redact === undefined ? {} : { redact }),
    'retro.summarize': ({ sessionId }) => retroService().summarize(sessionId),

    // 0.67.0：暂存与提交（ADR-0009）。只由用户在“变更”窗格发起，目录的选法同 workspace.diff。
    'git.status': async ({ workspaceId, sessionId, folder }) => {
      const git = gitService();
      const target = await changeDirectory(workspaceId, sessionId, folder);
      return git.status(target.dir, target.sessionId);
    },
    'git.stage': async ({ workspaceId, sessionId, folder, paths, expected }) => {
      const git = gitService();
      const target = await changeDirectory(workspaceId, sessionId, folder);
      return { status: await git.stage(target.dir, paths, expected, target.sessionId) };
    },
    'git.unstage': async ({ workspaceId, sessionId, folder, paths, expected }) => {
      const git = gitService();
      const target = await changeDirectory(workspaceId, sessionId, folder);
      return { status: await git.unstage(target.dir, paths, expected, target.sessionId) };
    },
    'git.commit': async ({
      workspaceId,
      sessionId,
      folder,
      message,
      expected,
      includeExternal,
    }) => {
      const git = gitService();
      const target = await changeDirectory(workspaceId, sessionId, folder);
      return git.commit(
        target.dir,
        { message, expected, ...(includeExternal !== undefined && { includeExternal }) },
        target.sessionId,
      );
    },
    'git.branches': async ({ workspaceId, sessionId, folder }) =>
      gitService().branches((await changeDirectory(workspaceId, sessionId, folder)).dir),
    'git.switchBranch': async (params, context) => {
      const target = await repositoryDirectory(params, context);
      return {
        status: await gitService().switchBranch(
          target.dir,
          params.branch,
          params.expected,
          target.sessionId,
        ),
      };
    },
    'git.push': async (params, context) => {
      const target = await repositoryDirectory(params, context);
      return {
        status: await gitService().push(
          target.dir,
          params.remote,
          params.expected,
          target.sessionId,
        ),
      };
    },
    'git.createPullRequest': async (params, context) => {
      const target = await repositoryDirectory(params, context);
      return gitService().pullRequest(target.dir, params.remote, params.expected, params);
    },
    'lsp.status': async ({ workspaceId, sessionId, refresh }) =>
      lspStatus().status(await gitDirectory(workspaceId, sessionId), refresh === true),
    'lsp.restart': async ({ workspaceId, sessionId, serverId, root }) => ({
      server: await lspStatus().restart(await gitDirectory(workspaceId, sessionId), serverId, root),
    }),
    'lsp.log': async ({ workspaceId, sessionId, serverId, root }) => ({
      log: await lspStatus().log(await gitDirectory(workspaceId, sessionId), serverId, root),
    }),
    'lsp.install': async ({ workspaceId, sessionId, serverId, root, planId, confirmGlobal }) => ({
      run: await lspStatus().install(
        await gitDirectory(workspaceId, sessionId),
        serverId,
        root,
        planId,
        confirmGlobal === true,
      ),
    }),
    'lsp.cancelInstall': async ({ installId }) => ({ run: lspStatus().cancel(installId) }),
    'process.list': ({ workspaceId, sessionId }) => ({
      processes: processOutput().list({
        ...(workspaceId !== undefined && { workspaceId }),
        ...(sessionId !== undefined && { sessionId }),
      }),
    }),
    'process.output': ({ processId, offset, until }) =>
      processOutput().output(processId, offset, until),
    'process.stop': ({ processId, signal }) => ({
      process: processOutput().stop(processId, signal),
    }),
    'office.status': () => ({ status: office().status() }),
    'office.install': () => office().install(),
    'office.cancelInstall': () => office().cancelInstall(),
    'office.uninstall': () => office().uninstall(),
    'speech.status': () => ({ status: speech().status() }),
    'speech.install': () => speech().install(),
    'speech.cancelInstall': () => speech().cancelInstall(),
    'speech.uninstall': () => speech().uninstall(),
    'speech.begin': () => speech().begin(),
    'speech.append': (params) => speech().append(params),
    'speech.finish': (params) => {
      if (params.sessionId !== undefined) assertSessionVisible(storage, params.sessionId);
      return speech().finish(params);
    },
    'speech.discard': (params) => speech().discard(params),
    'preview.list': ({ sessionId }) => previews().list(sessionId),
    'preview.save': async ({ workspaceId, config, previous }) => ({
      configs: await previews().save(workspaceId, config, {
        ...(previous !== undefined && { previous }),
        addedBy: 'user',
      }),
    }),
    'preview.remove': async ({ workspaceId, name }) => ({
      configs: await previews().remove(workspaceId, name),
    }),
    'preview.start': async ({ sessionId, name }) => {
      const started = await previews().start({ sessionId, name, startedBy: 'user' });
      if (started.status === 'blocked') {
        return {
          status: 'blocked',
          readiness: started.readiness.map((item) => ({
            kind: item.kind,
            name: item.name,
            path: item.path,
            status: item.status,
            ...(item.reason !== undefined && { reason: item.reason }),
          })),
        };
      }
      if (started.status === 'port_in_use') {
        return { status: 'port_in_use', port: started.port, url: started.url };
      }
      const process = processOutput().toHost(started.process);
      if (process === undefined)
        throw new HostError('SESSION_NOT_FOUND', `session ${sessionId} not found`);
      return { status: started.status, process };
    },
    'readiness.get': async ({ workspaceId, sessionId, refresh, workspaceRestoreId }) => ({
      report: await readiness().get({
        workspaceId,
        ...(sessionId !== undefined && { sessionId }),
        ...(refresh !== undefined && { refresh }),
        ...(workspaceRestoreId !== undefined && { workspaceRestoreId }),
      }),
    }),
    'readiness.install': async ({
      workspaceId,
      sessionId,
      planId,
      timeoutMs,
      workspaceRestoreId,
    }) => ({
      run: await readiness().install({
        workspaceId,
        ...(sessionId !== undefined && { sessionId }),
        planId,
        ...(timeoutMs !== undefined && { timeoutMs }),
        ...(workspaceRestoreId !== undefined && { workspaceRestoreId }),
      }),
    }),
    'readiness.cancel': async ({ runId }) => ({ run: readiness().cancel(runId) }),
    'readiness.output': ({ runId, offset }) => readiness().output(runId, offset),
    'readiness.setCredential': ({ workspaceId, name, value }) =>
      readiness().setCredential({ workspaceId, name, ...(value !== undefined && { value }) }),
    'terminal.create': async (params) => ({ terminal: await terminals().create(params) }),
    'terminal.list': (params) => ({ terminals: terminals().list(params) }),
    'terminal.input': (params) => {
      terminals().input(params);
      return {};
    },
    'terminal.resize': (params) => {
      terminals().resize(params);
      return {};
    },
    'terminal.close': (params) => {
      terminals().close(params);
      return {};
    },
    'simulator.list': () => simulator((service) => service.list()),
    'simulator.boot': ({ udid }) =>
      simulator(async (service) => {
        await service.boot(udid);
        return {};
      }),
    'simulator.shutdown': ({ udid }) =>
      simulator(async (service) => {
        await service.shutdown(udid);
        return {};
      }),
    'simulator.create': (params) =>
      simulator(async (service) => ({ device: await service.create(params) })),
    'simulator.input': ({ udid, input }) => simulator((service) => service.input(udid, input)),
    'simulator.screenshot': (params) => simulator((service) => service.screenshot(params)),
    'simulator.record.start': ({ udid }) =>
      simulator(async (service) => ({ recordingId: await service.recordStart(udid) })),
    'simulator.record.stop': ({ recordingId }) =>
      simulator((service) => service.recordStop(recordingId)),
    'simulator.configure': (params) =>
      simulator(async (service) => {
        await service.configure(params);
        return {};
      }),
    'simulator.clipboard.get': ({ udid }) =>
      simulator(async (service) => ({ text: await service.simctl.pasteboardGet(udid) })),
    'simulator.clipboard.set': ({ udid, text }) =>
      simulator(async (service) => {
        await service.simctl.pasteboardSet(udid, text);
        return {};
      }),
    'channel.list': ({ kind }) => ({
      channels: channels().list(kind),
      listVersion: channels().listVersion,
    }),
    'channel.get': ({ channelId }) => channels().get(channelId),
    'channel.create': async (params) => ({ channel: await channels().create(params) }),
    'channel.update': async (params) => ({ channel: await channels().update(params) }),
    'channel.pause': async ({ channelId, paused }) => ({
      channel: await channels().update({ channelId, paused }),
    }),
    'channel.delete': async ({ channelId }) => {
      await channels().delete(channelId);
      return {};
    },
    'channel.posts': (params) => channels().posts(params),
    // 帖子里的图片（0.135.0 起助理的输入框能带）：换成 Host 记下的、挪出暂存区，同 `session.send`。
    'channel.post': async (params, { client }) => {
      const issue = messageContentIssue(params.content);
      if (issue) throw invalidParams(['content'], issue);
      const content = params.content.some((part) => part.type !== 'text')
        ? await imageStore().keep(params.content)
        : params.content;
      return { post: channels().post({ ...params, content }, client) };
    },
    'channel.react': (params) => ({ post: channels().react(params, 'user') }),
    'channel.markRead': ({ channelId, seq }, { client }) => {
      channels().markRead(channelId, seq, client);
      return {};
    },
    'channel.startThread': async ({ channelId, rootPostId, title }) => ({
      thread: await channels().startThread({
        channelId,
        rootPostId,
        ...(title !== undefined && { title }),
        openedBy: 'user',
      }),
    }),
    'channel.resolveThread': ({ channelId, sessionId, resolved }) => ({
      thread: channels().resolveThread({ channelId, sessionId, resolved, by: 'user' }),
    }),
    'channel.respondSuggestion': (params, { client }) => ({
      post: channels().respondSuggestion(params, client),
    }),
    'channel.updateTask': async (params) => ({ tasks: await channels().updateTask(params) }),
    'channel.wake': ({ channelId }) => {
      channels().wake(channelId);
      return {};
    },
    'channel.rotate': async ({ channelId }) => ({ channel: await channels().rotate(channelId) }),
    'channel.stop': async ({ channelId }) => {
      await channels().stop(channelId);
      return {};
    },

    'automation.list': async () => ({ automations: automations().list() }),
    'automation.get': async ({ automationId }) => automations().get(automationId),
    'automation.create': async (params) => ({
      automation: await automations().create(params, { kind: 'user' }),
    }),
    'automation.update': async (params) => ({ automation: await automations().update(params) }),
    'automation.delete': async ({ automationId }) => {
      await automations().delete(automationId);
      return {};
    },
    'automation.run': async ({ automationId }) => ({
      run: await automations().runNow(automationId),
    }),
    'automation.testCheck': async (params) => ({
      result: await automations().testCheck(params),
    }),
    'tools.presets': async () => {
      if (options.toolPresets === undefined) {
        throw invalidParams([], 'this host has no Wevir app tools');
      }
      return options.toolPresets();
    },

    'web.get': async () => ({ web: webService().settings() }),
    'web.update': async (params) => ({ web: await webService().update(params) }),
    'web.test': (params) => webService().test(params),

    'question.respond': (params, { client }) => sessions.respondToQuestion(params, client),

    'approval.authorizeDenied': async ({ sessionId, reviewId }, { client }) => {
      await sessions.authorizeDenied(sessionId, reviewId, client);
      return {};
    },
    'approval.respond': async (params, { client, capabilities }) => {
      try {
        return await sessions.respondToApproval(params, client);
      } catch (error) {
        // COMPAT(approvalTimeout): added in 0.105.0, remove gate after 2027-06-01
        if (capabilities.approval_timeout !== true && isHostError(error, 'APPROVAL_EXPIRED')) {
          const { approvalId, resolution, resolvedAt } = error.data;
          throw new HostError('ALREADY_DECIDED', 'approval already decided', {
            approvalId,
            status: 'expired',
            resolution: { ...resolution, reason: 'host_restarted' },
            ...(resolvedAt !== undefined && { resolvedAt }),
          });
        }
        throw error;
      }
    },

    // 0.105.0：收件箱。
    'inbox.list': () => {
      const inbox = inboxService();
      return { items: inbox.list(), inboxVersion: inbox.version };
    },
    'inbox.dismiss': ({ itemId }) => {
      inboxService().dismiss(itemId);
      return {};
    },

    // 0.107.0：远程设备与配对。只有本机连接能调（rpc-connection.ts）。
    'device.list': () => ({ devices: remoteService().devices.list() }),
    'device.update': async ({ push, ...params }) => {
      const remote = remoteService();
      const device = remote.devices.update(params);
      if (push === undefined) return { device };
      if (remote.push === undefined) throw invalidParams(['push'], 'this host has no push service');
      await remote.push.setDeviceEnabled(device.id, push.enabled);
      return { device: remote.devices.get(device.id) ?? device };
    },
    'device.revoke': async ({ id }) => ({ device: await remoteService().devices.revoke(id) }),
    'pairing.start': ({ web }) => remoteService().pairing.start({ ...(web === true && { web }) }),
    'pairing.cancel': ({ pairingId }) => {
      remoteService().pairing.cancel(pairingId);
      return {};
    },
    'pairing.respond': async ({ requestId, allow, push }) => {
      const remote = remoteService();
      if (push === true && remote.push === undefined) {
        throw invalidParams(['push'], 'this host has no push service');
      }
      const device = remote.pairing.respond(requestId, allow);
      if (device === undefined) return {};
      // 0.112.0：配对时问一次推送。答“开”时打开这台设备的推送，总开关关着时一并打开。
      if (push === true && remote.push !== undefined) {
        await remote.push.setDeviceEnabled(device.id, true);
        const current = settings.get().remote ?? DEFAULT_REMOTE_SETTINGS;
        if (current.push.enabled !== true) {
          await settings.update({
            remote: { ...current, push: { ...current.push, enabled: true } },
          });
        }
      }
      return { device: remote.devices.get(device.id) ?? device };
    },
    // 0.109.0：远程监听的状态。
    'remote.status': () => {
      const listener = remoteService().listener;
      if (listener === undefined) throw invalidParams([], 'this host has no remote listener');
      return listener.status();
    },

    // 0.80.0：审批规则。项目要存在（未移除）。
    'approvalRule.list': ({ workspaceId }) => {
      if (workspaceId !== undefined) requireWorkspace(storage, workspaceId);
      // 移除了的项目的规则留着（项目加回来时还在），只是不列。
      const rules = approvalRules()
        .list(workspaceId)
        .filter(
          (rule) =>
            rule.workspaceId === undefined ||
            storage.workspaces.get(rule.workspaceId)?.removedAt === undefined,
        );
      return { rules };
    },
    'approvalRule.add': ({ prefix, workspaceId }) => {
      if (workspaceId !== undefined) requireWorkspace(storage, workspaceId);
      return { rule: approvalRules().add(prefix, workspaceId) };
    },
    'approvalRule.delete': ({ ruleId }) => ({ deleted: approvalRules().delete(ruleId) }),
    'approvalRule.suggest': ({ workspaceId }) => {
      if (workspaceId !== undefined) requireWorkspace(storage, workspaceId);
      return { suggestions: approvalRules().suggest(workspaceId) };
    },

    // 0.85.0：调优的档案。
    'tuning.get': (params) => tuning().get(params),
    'tuning.versions': (params) => tuning().versions(params),
    'tuning.version': (params) => tuning().version(params),
    'tuning.diff': (params) => tuning().diff(params),
    'tuning.blob': (params) => tuning().blob(params),
    // 0.86.0：护栏。项目的规则要项目存在（未移除）；项目移除后规则留着，加回来时还在。
    'guardrail.list': ({ workspaceId }) => {
      if (workspaceId !== undefined) requireWorkspace(storage, workspaceId);
      return { guardrails: guardrails().list(workspaceId as WorkspaceId | undefined) };
    },
    'guardrail.add': async (params) => {
      if (params.workspaceId !== undefined) requireWorkspace(storage, params.workspaceId);
      return { guardrail: await guardrails().add(params) };
    },
    'guardrail.update': async (params) => ({ guardrail: await guardrails().update(params) }),
    'guardrail.delete': async ({ guardrailId }) => {
      await guardrails().delete(guardrailId);
      return {};
    },
    'guardrail.setEnabled': async ({ guardrailId, enabled }) => ({
      guardrail: await guardrails().setEnabled(guardrailId, enabled),
    }),
    'repoHook.list': ({ workspaceId }) => {
      requireWorkspace(storage, workspaceId);
      return guardrails().repoHooks(workspaceId as WorkspaceId);
    },
    'repoHook.setEnabled': async ({ workspaceId, hookId, enabled }) => {
      requireWorkspace(storage, workspaceId);
      return {
        hook: await guardrails().setRepoHookEnabled(workspaceId as WorkspaceId, hookId, enabled),
      };
    },
    // 0.137.0：生命周期钩子。
    'hook.list': ({ workspaceId }) => {
      if (workspaceId !== undefined) requireWorkspace(storage, workspaceId);
      return hooks().list(workspaceId as WorkspaceId | undefined);
    },
    'hook.add': async (params) => {
      if (params.workspaceId !== undefined) requireWorkspace(storage, params.workspaceId);
      return { hook: await hooks().add(params) };
    },
    'hook.update': async (params) => ({ hook: await hooks().update(params) }),
    'hook.delete': async ({ hookId }) => {
      await hooks().delete(hookId);
      return {};
    },
    'hook.setEnabled': async (params) => {
      if (params.workspaceId !== undefined) requireWorkspace(storage, params.workspaceId);
      return { hook: await hooks().setEnabled(params) };
    },
    // 0.87.0：调优的建议。
    'tuning.proposal.generate': (params) => proposals().generate(params),
    'tuning.proposal.list': (params) => {
      if (params.workspaceId !== undefined) requireWorkspace(storage, params.workspaceId);
      return proposals().list(params);
    },
    'tuning.proposal.update': (params) => proposals().update(params),
    'tuning.proposal.decide': (params) => proposals().decide(params),
    // 0.108.0：自动调优。
    'tuning.proposal.revert': async ({ proposalId }) => ({
      proposal: await proposals().revert(proposalId, 'user'),
    }),
    'tuning.overview': (params) => {
      if (options.trials === undefined)
        throw invalidParams([], 'this host has no automatic tuning');
      if (params.workspaceId !== undefined) requireWorkspace(storage, params.workspaceId);
      return options.trials.overview(params);
    },
  };
}

/** 工作区存在且未被移除，否则抛 `WORKSPACE_NOT_FOUND`。 */
function requireWorkspace(storage: Storage, workspaceId: string): void {
  const workspace = storage.workspaces.get(workspaceId);
  if (!workspace || workspace.removedAt !== undefined) {
    throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
  }
}

/**
 * 会话存在且所属工作区未被移除，否则抛 `SESSION_NOT_FOUND`（host-api.md §7）。与
 * `SessionManager` 判断会话是否存在的口径一致。
 */
export function assertSessionVisible(storage: Storage, sessionId: SessionId): void {
  const record = storage.sessions.get(sessionId);
  const workspace = record && storage.workspaces.get(record.workspaceId);
  if (!record || !workspace || workspace.removedAt !== undefined) {
    throw sessionNotFound(sessionId);
  }
}

/**
 * 把文件夹登记成项目（`workspace.add`；助理把线程开进用户授权的文件夹时也用它，0.134.0）。已登记的直接返回，移除过的恢复（它的
 * 会话随之回到列表）。
 */
export async function addWorkspace(
  options: Pick<HostMethodsOptions, 'storage' | 'events' | 'chats' | 'assistants'>,
  params: MethodParams<'workspace.add'>,
): Promise<{ record: WorkspaceRecord; created: boolean }> {
  const { storage, events } = options;
  const real = await resolveWorkspacePath(params.rootPath);
  if (options.chats?.owns(real) === true) {
    throw invalidParams(['rootPath'], 'this folder holds Wevir chats');
  }
  if (options.assistants?.owns(real) === true) {
    throw invalidParams(['rootPath'], 'this folder holds Wevir assistants');
  }
  const extra =
    params.extraFolders === undefined
      ? []
      : await resolveExtraFolders(real, params.extraFolders, options.chats);
  // 查重与插入在同一个同步段里，两个并发的 add 不会都插入。
  const existing = storage.workspaces.getByRootPath(real);
  if (existing) {
    if (existing.removedAt !== undefined) {
      storage.workspaces.restore(existing.id, isoNow());
      events.touch(
        storage.sessions
          .list({
            workspaceId: existing.id,
            includeRemovedWorkspaces: true,
            includeChildren: true,
            archived: 'include',
          })
          .map((record) => record.id as SessionId),
      );
    }
    return { record: mustGetWorkspace(storage, existing.id), created: false };
  }
  const now = isoNow();
  const record: WorkspaceRecord = {
    id: newId('ws'),
    rootPath: real,
    displayName: params.displayName ?? (basename(real) || real),
    ...(extra.length > 0 && { extraFolders: extra }),
    createdAt: now,
    updatedAt: now,
  };
  storage.workspaces.insert(record);
  return { record, created: true };
}

/** `workspace.add` 的路径检查：绝对路径、存在、是目录、可读可进入；返回 realpath。 */
async function resolveWorkspacePath(rootPath: string): Promise<string> {
  type Reason = ErrorData<'WORKSPACE_PATH_INVALID'>['reason'];
  const invalid = (reason: Reason) =>
    new HostError('WORKSPACE_PATH_INVALID', `workspace path is invalid: ${reason}`, {
      path: rootPath,
      reason,
    });
  if (!isAbsolute(rootPath)) throw invalid('not_absolute');
  let real: string;
  try {
    real = await realpath(rootPath);
    if (!(await stat(real)).isDirectory()) throw invalid('not_directory');
    await access(real, constants.R_OK | constants.X_OK);
  } catch (error) {
    if (error instanceof HostError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw invalid('not_found');
    if (code === 'ENOTDIR') throw invalid('not_directory');
    if (code === 'EACCES' || code === 'EPERM') throw invalid('not_accessible');
    throw error;
  }
  return real;
}

/**
 * 项目的其他源文件夹（0.64.0）：每个都按 `workspace.add` 的规矩查（错误带出问题的那个路径），取 realpath；不能是主文件夹、
 * 不能重复、不能是放对话的目录。
 */
async function resolveExtraFolders(
  rootPath: string,
  folders: readonly string[],
  chats: ChatFolders | undefined,
): Promise<string[]> {
  const resolved: string[] = [];
  for (const folder of folders) {
    const real = await resolveWorkspacePath(folder);
    if (real === rootPath) {
      throw invalidParams(['extraFolders'], `${folder} is the project's main folder`);
    }
    if (resolved.includes(real)) throw invalidParams(['extraFolders'], `${folder} is listed twice`);
    if (chats?.owns(real) === true) {
      throw invalidParams(['extraFolders'], 'this folder holds Wevir chats');
    }
    resolved.push(real);
  }
  return resolved;
}

function sameFolders(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((folder, index) => folder === b[index]);
}

function mustGetWorkspace(storage: Storage, id: string): WorkspaceRecord {
  const record = storage.workspaces.get(id);
  if (!record) throw new Error(`工作区 ${id} 不存在`);
  return record;
}

/** 线缆上只暴露是否有 Key（`hasSecret`），不暴露 `secretRef`。 */
function toProviderProfile(record: ProviderProfileRecord): ProviderProfile {
  const profile = {
    id: record.id,
    kind: record.kind,
    displayName: record.displayName,
    models: record.models,
    defaultModelId: record.defaultModelId,
    hasSecret: record.secretRef !== undefined,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.api !== undefined && { api: record.api }),
    ...(record.baseURL !== undefined && { baseURL: record.baseURL }),
    ...(record.compat !== undefined && { compat: record.compat }),
    ...(record.vertex !== undefined && { vertex: record.vertex }),
    ...(record.transcriptionModels !== undefined && {
      transcriptionModels: record.transcriptionModels,
    }),
    ...(record.imageModels !== undefined && { imageModels: record.imageModels }),
    ...(record.enabled === false && { enabled: false }),
  };
  // 记录里的枚举与 JSON 列是 string / unknown；形状由写入时的参数校验保证，发出前再按注册表校验。
  return profile as ProviderProfile;
}

/** 存储的一行 + Key → 交给引擎的 Provider。`models`、`compat` 是写入时已校验过的 protocol 形状。 */
function toProviderConfig(
  record: ProviderProfileRecord,
  apiKey: string | undefined,
): ProviderConfig {
  const config: ProviderConfig = {
    id: record.id,
    kind: record.kind as ProviderConfig['kind'],
    displayName: record.displayName,
    models: resolveProviderModels(toProviderProfile(record)),
    defaultModelId: record.defaultModelId,
  };
  if (record.api !== undefined) config.api = record.api;
  if (record.baseURL !== undefined) config.baseURL = record.baseURL;
  if (record.compat !== undefined) config.compat = record.compat as ProviderConfig['compat'];
  if (record.vertex !== undefined) config.vertex = record.vertex;
  if (apiKey !== undefined) {
    if (record.kind === 'google-vertex') config.serviceAccountJson = apiKey;
    else config.apiKey = apiKey;
  }
  return config;
}

async function secretOf(
  secrets: SecretStore,
  record: ProviderProfileRecord,
): Promise<string | undefined> {
  return record.secretRef === undefined ? undefined : await secrets.get(record.secretRef);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 环境的名字：去掉首尾空白后 1–60 字。 */
function environmentName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 60) {
    throw invalidParams(['name'], 'environment name must be 1–60 characters');
  }
  return trimmed;
}

/** 环境的文件夹：工作区都在、没被移除，不重复，不是“对话”或助理的工作区。 */
function checkEnvironmentFolders(
  storage: Storage,
  folders: readonly EnvironmentFolder[],
  { chats, assistants }: { chats?: ChatFolders; assistants?: AssistantFolders },
): EnvironmentRecord['folders'] {
  const seen = new Set<string>();
  for (const folder of folders) {
    if (seen.has(folder.workspaceId)) {
      throw invalidParams(['folders'], `workspace ${folder.workspaceId} is listed twice`);
    }
    seen.add(folder.workspaceId);
    const workspace = storage.workspaces.get(folder.workspaceId);
    if (!workspace || workspace.removedAt !== undefined) {
      throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${folder.workspaceId} not found`);
    }
    if (chats?.isChats(workspace) === true) {
      throw invalidParams(['folders'], 'the chats workspace cannot be in an environment');
    }
    if (assistants?.isAssistant(workspace) === true) {
      throw new HostError('WORKSPACE_NOT_FOUND', `workspace ${folder.workspaceId} not found`);
    }
  }
  return folders.map((folder) => ({ workspaceId: folder.workspaceId, worktree: folder.worktree }));
}

function toEnvironment(record: EnvironmentRecord, variables: VariableEntries): Environment {
  return {
    id: record.id as EnvironmentId,
    name: record.name,
    location: { kind: 'local' },
    folders: record.folders.map((folder) => ({
      workspaceId: folder.workspaceId as WorkspaceId,
      worktree: folder.worktree === 'new' ? 'new' : 'none',
    })),
    ...(variables.length > 0 && { variables: toVariables(variables) }),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** 线缆上的笔记：只有协议里的字段。 */
function toMemoryNote(note: MemoryNote): MemoryNote {
  const { scope, name, type, description, content, updatedAt, enabled, revision } = note;
  return {
    scope,
    name,
    type,
    description,
    content,
    updatedAt,
    enabled,
    revision,
    ...(note.paths !== undefined && { paths: note.paths }),
    ...(note.anchorHead !== undefined && { anchorHead: note.anchorHead }),
    ...(note.validity !== undefined && { validity: note.validity }),
    ...(note.freshness !== undefined && { freshness: note.freshness }),
    ...(note.origin !== undefined && { origin: note.origin }),
    ...(note.lastEdit !== undefined && { lastEdit: note.lastEdit }),
  };
}

/** 回合现在看不看得见：被撤回（`turn.rewound`）就不在了；撤销（`turn.undone`）了要看之后有没有重做（`turn.redone`）。 */
function turnWithdrawn(sessionEvents: readonly WevirEvent[], turnId: string): boolean {
  let withdrawn = false;
  for (const event of sessionEvents) {
    if (event.type === 'turn.rewound' && event.payload.turnId === turnId) return true;
    if (event.type === 'turn.undone' && event.payload.turnId === turnId) withdrawn = true;
    if (event.type === 'turn.redone' && event.payload.turnId === turnId) withdrawn = false;
  }
  return withdrawn;
}

function invalidParams(path: string[], message: string): HostError<'INVALID_PARAMS'> {
  return new HostError('INVALID_PARAMS', message, { issues: [{ path, message }] });
}

function sessionNotFound(sessionId: string): HostError<'SESSION_NOT_FOUND'> {
  return new HostError('SESSION_NOT_FOUND', `session ${sessionId} not found`);
}

function isoNow(): string {
  return new Date().toISOString();
}
