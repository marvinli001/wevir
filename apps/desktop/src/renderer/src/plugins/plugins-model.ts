// 插件页的纯逻辑（0.42.0，docs/architecture/desktop-layout.md §23）：功能门控与分段、连接器的状态、Skills 的分组与短描述、
// 插件包含的各项、SKILL.md 的预览正文。不碰 DOM 与 Host，组件与测试都用它。

import { hostSupports } from '@wevir/client-sdk';
import type { Connector, HostFeatures, Plugin, PluginsList, Skill } from '@wevir/protocol';
import type { StatusTone } from '@/components/status-dot';
import type { PlainMessageKey } from '@/i18n';
import { PLUGINS_TABS, type PluginsTab } from '@/routes/paths';

export type PluginInputView = Plugin['inputs'][number];

// ---- 功能门控与分段 ----

/** 页面能不能用：还没连上（`features` 未知）、Host 没有 `plugins` 功能、可用。 */
export type PluginsAvailability = 'pending' | 'unsupported' | 'ready';

/** `features` 是 `host.hello` 的功能表；还没连上时是 undefined。左栏的入口只在 `ready` 时显示。 */
export function pluginsAvailability(features: HostFeatures | undefined): PluginsAvailability {
  if (features === undefined) return 'pending';
  return hostSupports(features, 'plugins') ? 'ready' : 'unsupported';
}

/** Host 有 `plugin_market`（0.91.0）才有“市场”分段，有 `plugin_packages`（0.42.0）才有“插件”分段。 */
export function visibleTabs(features: HostFeatures): readonly PluginsTab[] {
  return PLUGINS_TABS.filter((tab) => {
    if (tab === 'market') return hostSupports(features, 'plugin_market');
    if (tab === 'plugins') return hostSupports(features, 'plugin_packages');
    return true;
  });
}

/** 没有记下上次的分段时用的：第一个不是“市场”的分段。 */
export function defaultTab(features: HostFeatures): PluginsTab {
  return visibleTabs(features).find((tab) => tab !== 'market') ?? 'connectors';
}

/** 插件、MCP 服务与 Skills 一个都没有（从没装过任何东西）。 */
export function nothingInstalled(list: Pick<PluginsList, 'plugins' | 'connectors' | 'skills'>) {
  return (
    (list.plugins ?? []).length === 0 && list.connectors.length === 0 && list.skills.length === 0
  );
}

/**
 * `/plugins`（左栏的入口）转去的分段（plugin-market.md §9）：从没装过任何东西时进市场，其余沿用上次的分段，没有记下的或它已不
 * 可用时用 `defaultTab`。`list` 读不到时按装过东西处理。
 */
export function landingTab(
  features: HostFeatures,
  last: PluginsTab | undefined,
  list: Pick<PluginsList, 'plugins' | 'connectors' | 'skills'> | undefined,
): PluginsTab {
  const visible = visibleTabs(features);
  if (list !== undefined && visible.includes('market') && nothingInstalled(list)) return 'market';
  if (last !== undefined && visible.includes(last)) return last;
  return defaultTab(features);
}

/** URL 里的分段：认得且 Host 支持就用；否则 undefined，转回 `/plugins` 由 `landingTab` 决定。 */
export function resolveTab(
  param: string | undefined,
  features: HostFeatures,
): PluginsTab | undefined {
  return visibleTabs(features).find((tab) => tab === param);
}

// ---- 连接器 ----

export type ConnectorStateKey =
  | 'disabled'
  | 'missingInputs'
  | 'connected'
  | 'starting'
  | 'failed'
  | 'authRequired'
  | 'signingIn'
  | 'insufficientScope'
  | 'signInFailed'
  | 'idle';

export interface ConnectorState {
  key: ConnectorStateKey;
  tone: StatusTone;
  /** 进行中的状态让圆点闪烁。 */
  pulse: boolean;
}

/** 状态的文案 key（zh-CN.ts 的 `plugins.connector.state.*`）。 */
export const CONNECTOR_STATE_LABEL: Record<ConnectorStateKey, PlainMessageKey> = {
  disabled: 'plugins.connector.state.disabled',
  missingInputs: 'plugins.connector.state.missingInputs',
  connected: 'plugins.connector.state.connected',
  starting: 'plugins.connector.state.starting',
  failed: 'plugins.connector.state.failed',
  authRequired: 'plugins.connector.state.authRequired',
  signingIn: 'plugins.connector.state.signingIn',
  insufficientScope: 'plugins.connector.state.insufficientScope',
  signInFailed: 'plugins.connector.state.signInFailed',
  idle: 'plugins.connector.state.idle',
};

const STATES: Record<ConnectorStateKey, Omit<ConnectorState, 'key'>> = {
  disabled: { tone: 'neutral', pulse: false },
  missingInputs: { tone: 'warning', pulse: false },
  connected: { tone: 'success', pulse: false },
  starting: { tone: 'accent', pulse: true },
  failed: { tone: 'danger', pulse: false },
  authRequired: { tone: 'warning', pulse: false },
  signingIn: { tone: 'accent', pulse: true },
  insufficientScope: { tone: 'warning', pulse: false },
  signInFailed: { tone: 'danger', pulse: false },
  idle: { tone: 'neutral', pulse: false },
};

/**
 * 连接器此刻的状态：连接器自己或所属插件关着是“已关闭”，缺必填输入项是“缺少输入项”，其余按引擎报的 `status`（Codex 的
 * McpServerConnectionStatus：notStarted、starting、connected、authenticationRequired、failed、cancelled、disabled）；引擎还
 * 没启动、没有状态时是“未启动”。OAuth 连接器（0.97.0）没登录好时先看 `oauth.status`。
 */
export function connectorState(connector: Connector, plugin?: Plugin): ConnectorState {
  return {
    key: connectorStateKey(connector, plugin),
    ...STATES[connectorStateKey(connector, plugin)],
  };
}

function connectorStateKey(connector: Connector, plugin?: Plugin): ConnectorStateKey {
  if (!connector.enabled || plugin?.enabled === false) return 'disabled';
  if (connector.missingInputs !== undefined && connector.missingInputs.length > 0) {
    return 'missingInputs';
  }
  switch (connector.oauth?.status) {
    case 'required':
      return 'authRequired';
    case 'signing_in':
      return 'signingIn';
    case 'insufficient_scope':
      return 'insufficientScope';
    case 'error':
      return 'signInFailed';
  }
  switch (connector.status) {
    case 'connected':
      return 'connected';
    case 'starting':
      return 'starting';
    case 'failed':
    case 'cancelled':
      return 'failed';
    case 'authenticationRequired':
      return 'authRequired';
    case 'disabled':
      return 'disabled';
    default:
      return 'idle';
  }
}

/** OAuth 连接器要（重新）登录：没登录、权限不够或上次登录失败。 */
export function needsSignIn(connector: Connector): boolean {
  const status = connector.oauth?.status;
  return status === 'required' || status === 'insufficient_scope' || status === 'error';
}

/** 自动探测尚未认出 OAuth 时，引擎也可能先报未登录。只对当前项目可用的 HTTP 服务发起登录。 */
export function mcpSignInTarget(
  list: PluginsList,
  workspaceId: string,
  server: string,
  message?: string,
): Connector | undefined {
  const connector = list.connectors.find(
    (item) => item.name === server && (!item.workspaceId || item.workspaceId === workspaceId),
  );
  if (connector?.config.transport !== 'http') return undefined;
  const plugin = list.plugins?.find((item) => item.id === connector.pluginId);
  const { key } = connectorState(connector, plugin);
  if (
    key === 'disabled' ||
    key === 'missingInputs' ||
    key === 'signingIn' ||
    connector.config.auth === 'none' ||
    Object.keys(connector.config.headers ?? {}).some(
      (name) => name.toLowerCase() === 'authorization',
    )
  ) {
    return undefined;
  }
  return needsSignIn(connector) ||
    key === 'authRequired' ||
    connector.authStatus === 'notLoggedIn' ||
    /\bnot logged in\b|\bcodex mcp login\b/i.test(message ?? '')
    ? connector
    : undefined;
}

/** 插件里第一个要登录或正在登录的连接器（按名字），市场详情页的主按钮用它。 */
export function pluginSignIn(
  plugin: Plugin,
  list: Pick<PluginsList, 'connectors' | 'skills'>,
): Connector | undefined {
  if (!plugin.enabled) return undefined;
  return pluginItems(plugin, list).connectors.find(
    (connector) =>
      connector.enabled && (needsSignIn(connector) || connector.oauth?.status === 'signing_in'),
  );
}

/** 命令与参数的显示写法：带空白的参数加引号（只用于显示）。 */
export function commandLine(command: string, args: readonly string[] = []): string {
  return [command, ...args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))].join(' ');
}

// ---- 范围与来源（0.74.0） ----

/**
 * 名字与这个范围冲突的连接器（添加、编辑时校验重名）：名字在全局与同一项目之间唯一，不同项目可以重名，所以全局的新名字与
 * 所有连接器比，项目的与全局及同一项目的比。`exceptId` 是编辑时它自己。
 */
export function conflictingNames(
  connectors: readonly Connector[],
  workspaceId: string | undefined,
  exceptId?: string,
): Set<string> {
  return new Set(
    connectors
      .filter(
        (item) =>
          item.id !== exceptId &&
          (workspaceId === undefined ||
            item.workspaceId === undefined ||
            item.workspaceId === workspaceId),
      )
      .map((item) => item.name),
  );
}

/** 散装连接器还没填值的环境变量或请求头键（导入的连接器）；插件的输入项不算，那些在插件详情里填。 */
export function missingSecretKeys(connector: Connector): string[] {
  return connector.pluginId === undefined ? (connector.missingInputs ?? []) : [];
}

// ---- Skills ----

export interface SkillGroups {
  wevir: Skill[];
  user: Skill[];
  project: Skill[];
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** 按名字排（数字按大小），同名按路径，列表不随 Host 返回的顺序跳。 */
export function byName<T extends { name: string }>(
  items: readonly T[],
  tie?: (a: T, b: T) => number,
) {
  return [...items].sort((a, b) => collator.compare(a.name, b.name) || (tie?.(a, b) ?? 0));
}

/** 三组：Wevir（含插件里的）、我的（`~/.agents/skills`）、项目；没有的组是空表。 */
export function groupSkills(skills: readonly Skill[]): SkillGroups {
  const sorted = byName(skills, (a, b) => collator.compare(a.path, b.path));
  return {
    wevir: sorted.filter((skill) => skill.source === 'wevir'),
    user: sorted.filter((skill) => skill.source === 'user'),
    project: sorted.filter((skill) => skill.source === 'project'),
  };
}

/** 行里的一行描述：短描述优先，没有就取描述，折成一行。 */
export function skillSummary(skill: Pick<Skill, 'shortDescription' | 'description'>): string {
  return (skill.shortDescription ?? skill.description).replace(/\s+/g, ' ').trim();
}

/**
 * 项目 Skills 所在的项目文件夹名：路径形如 `<项目>/.agents/skills/<名字>/SKILL.md` 或 `<项目>/.codex/skills/…`（Host 也会列
 * 已登记项目的祖先文件夹里的，这时是那个祖先）；认不出时没有。
 */
export function skillProject(skill: Pick<Skill, 'path'>): string | undefined {
  const parts = skill.path.split(/[\\/]+/);
  for (let index = parts.length - 3; index >= 1; index--) {
    if (
      (parts[index] === '.agents' || parts[index] === '.codex') &&
      parts[index + 1] === 'skills'
    ) {
      return parts[index - 1] || undefined;
    }
  }
  return undefined;
}

/** 预览用的 SKILL.md 正文：去掉开头的 YAML frontmatter（`---` 包起来的头）。没有 frontmatter 时原样返回。 */
export function skillBody(text: string): string {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  return match ? source.slice(match[0].length).replace(/^(?:[ \t]*\r?\n)+/, '') : source;
}

// ---- 插件 ----

/** 必填、还没填的输入项；插件行写“缺少输入项”、详情里标出来。 */
export function missingRequiredInputs(plugin: Plugin): PluginInputView[] {
  return plugin.inputs.filter((input) => input.required && !input.set);
}

/** 插件包含的连接器与 Skills（按插件记的 ID 找，找不到的跳过），各自按名字排。 */
export function pluginItems(
  plugin: Plugin,
  list: Pick<PluginsList, 'connectors' | 'skills'>,
): { connectors: Connector[]; skills: Skill[] } {
  const connectors = new Set(plugin.connectors);
  const skills = new Set(plugin.skills);
  return {
    connectors: byName(list.connectors.filter((item) => connectors.has(item.id))),
    skills: byName(list.skills.filter((item) => skills.has(item.id))),
  };
}

/** 项目里每个 ID 对应的插件，给“来自〈插件名〉”用。 */
export function pluginsById(plugins: readonly Plugin[]): ReadonlyMap<string, Plugin> {
  return new Map(plugins.map((plugin) => [plugin.id, plugin]));
}

/** “来自”那一行写的名字：插件的显示名，插件不在列表里时退回 ID。 */
export function originName(
  pluginId: string | undefined,
  plugins: ReadonlyMap<string, Plugin>,
): string | undefined {
  return pluginId === undefined ? undefined : (plugins.get(pluginId)?.name ?? pluginId);
}

// ---- 本地合并 ----

function replaceById<T extends { id: string }>(items: readonly T[], next: T): T[] {
  return items.map((item) => (item.id === next.id ? next : item));
}

/** 方法的结果（开关改了、输入项存了）立即合进列表，不等 `plugins.changed` 触发的重读。 */
export function replaceConnector(list: PluginsList, connector: Connector): PluginsList {
  return { ...list, connectors: replaceById(list.connectors, connector) };
}

export function replaceSkill(list: PluginsList, skill: Skill): PluginsList {
  return { ...list, skills: replaceById(list.skills, skill) };
}

export function replacePlugin(list: PluginsList, plugin: Plugin): PluginsList {
  return { ...list, plugins: replaceById(list.plugins ?? [], plugin) };
}
