import { type ParseArgsOptionsConfig, parseArgs } from 'node:util';
import { resolveHome } from '@wevir/host/runtime';
import packageJson from '../package.json' with { type: 'json' };
import {
  accountLogin,
  accountLogout,
  accountStatus,
  parseAccountKind,
} from './commands/account.js';
import {
  type AutomationFlags,
  automationCreate,
  automationDelete,
  automationList,
  automationRun,
  automationSetEnabled,
  automationShow,
  automationTestCheck,
  automationUpdate,
  joinMonthlyArgs,
  parsePermission,
} from './commands/automation.js';
import { exec } from './commands/exec.js';
import { hostStart, hostStatus, hostStop } from './commands/host.js';
import { hostDevices, hostPair, hostRemote } from './commands/host-remote.js';
import { inboxDismiss, inboxList, inboxRespond } from './commands/inbox.js';
import {
  type MemoryEditFlags,
  memoryDelete,
  memoryEdit,
  memoryList,
  memoryOptions,
  memorySetEnabled,
  memoryShow,
} from './commands/memory.js';
import {
  mcpAdd,
  pluginInstall,
  pluginList,
  pluginRemove,
  pluginSetEnabled,
} from './commands/plugin.js';
import { processList, processOutput, processStop, usageSummary } from './commands/process.js';
import {
  providerAdd,
  providerList,
  providerModels,
  providerRemove,
  providerSetEnabled,
  providerTest,
} from './commands/provider.js';
import { remoteForget, remoteList, remotePair } from './commands/remote.js';
import { ruleAdd, ruleDelete, ruleList, ruleSuggest } from './commands/rule.js';
import { sessionAttach, sessionList, sessionNew, sessionSend } from './commands/session.js';
import {
  sessionArchive,
  sessionCancel,
  sessionClose,
  sessionCompact,
  sessionConfig,
  sessionDelete,
  sessionFork,
  sessionRename,
  sessionShow,
  sessionUndo,
} from './commands/session-manage.js';
import {
  instructionsClear,
  instructionsSet,
  instructionsShow,
  settingsList,
  settingsSet,
} from './commands/settings.js';
import {
  accountAdd,
  accountInstall,
  accountLabel,
  accountList,
  accountPath,
  accountRemove,
  accountShow,
  accountUpstreams,
  accountLogin as subscriptionLogin,
  accountLogout as subscriptionLogout,
} from './commands/subscription.js';
import { syncCall, syncInvoke } from './commands/sync.js';
import { themeList, themeSet } from './commands/theme.js';
import { webEnable, webKey, webStatus, webTest, webUse } from './commands/web.js';
import {
  workspaceAdd,
  workspaceList,
  workspaceRemove,
  workspaceRename,
} from './commands/workspace.js';
import { zuvApiDisconnect, zuvApiLogin, zuvApiStatus } from './commands/zuv-api.js';
import { type CliIO, type Context, createContext } from './context.js';
import { EXIT, UsageError } from './errors.js';
import { padEnd } from './format.js';
import { detectLocale, type PlainMessageKey, setLocale, t } from './i18n/index.js';

export const CLI_VERSION: string = packageJson.version;

type Values = Record<string, string | boolean | undefined>;

interface CommandDef {
  /** 一行概要，出现在总帮助里。 */
  summary: PlainMessageKey;
  /** 用法行（不带“用法：”）。 */
  usage: PlainMessageKey;
  /** 用法行之后的说明与选项（命令帮助）。 */
  help?: PlainMessageKey;
  options: ParseArgsOptionsConfig;
  positionals: { min: number; max: number };
  /** 交给 parseArgs 之前改写参数（`--monthly 15 09:00` 这类两个词的值）。 */
  rewriteArgs?(args: readonly string[]): string[];
  /** 能经 `--remote <名称>` 在配对过的电脑上跑（只用 JSON-RPC、不碰本机文件与进程的命令）。 */
  remote?: boolean;
  run(ctx: Context, values: Values, positionals: string[]): Promise<number>;
}

const str = (value: string | boolean | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;

const json = { json: { type: 'boolean' } } as const;

const execOptions = {
  cwd: { type: 'string' },
  provider: { type: 'string' },
  model: { type: 'string' },
  'permission-mode': { type: 'string' },
  'output-schema': { type: 'string' },
  ...json,
} as const;

function optionalCheckNames(args: readonly string[]): string[] {
  if (!args.includes('--require-checks')) return [...args];
  const { tokens } = parseArgs({
    args: [...args],
    options: { ...execOptions, 'require-checks': { type: 'boolean' } },
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const positionals = new Set(
    tokens.filter((token) => token.kind === 'positional').map(({ index }) => index),
  );
  const normalized = [...args];
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name !== 'require-checks' || token.inlineValue) continue;
    // Preserve the single required prompt when the optional names are omitted.
    if (positionals.size < 2 || !positionals.has(token.index + 1)) {
      normalized[token.index] = '--require-checks=';
    } else {
      positionals.delete(token.index + 1);
    }
  }
  return normalized;
}

/** 检查脚本的选项（0.73.0）：`create`、`update` 与 `test-check` 共用。 */
const CHECK_OPTIONS: ParseArgsOptionsConfig = {
  check: { type: 'string' },
  wake: { type: 'string' },
  'check-timeout': { type: 'string' },
};

/** `automation create` 与 `update` 共用的选项。 */
const AUTOMATION_OPTIONS: ParseArgsOptionsConfig = {
  title: { type: 'string' },
  manual: { type: 'boolean' },
  once: { type: 'string' },
  every: { type: 'string' },
  daily: { type: 'string' },
  days: { type: 'string' },
  monthly: { type: 'string' },
  timezone: { type: 'string' },
  project: { type: 'string' },
  provider: { type: 'string' },
  model: { type: 'string' },
  effort: { type: 'string' },
  permission: { type: 'string' },
  notify: { type: 'string' },
  'same-session': { type: 'boolean' },
  session: { type: 'string' },
  ...CHECK_OPTIONS,
  ...json,
};

const AUTOMATION_FLAG_KEYS = {
  title: 'title',
  prompt: 'prompt',
  manual: 'manual',
  once: 'once',
  every: 'every',
  daily: 'daily',
  days: 'days',
  monthly: 'monthly',
  timezone: 'timezone',
  project: 'project',
  'no-project': 'noProject',
  provider: 'provider',
  model: 'model',
  'default-model': 'defaultModel',
  effort: 'effort',
  'default-effort': 'defaultEffort',
  permission: 'permission',
  notify: 'notify',
  'same-session': 'sameSession',
  'new-session': 'newSession',
  session: 'session',
  check: 'check',
  wake: 'wake',
  'check-timeout': 'checkTimeout',
  'no-check': 'noCheck',
  disabled: 'disabled',
} as const satisfies Record<string, keyof AutomationFlags>;

function automationFlags(values: Values): AutomationFlags {
  const flags: Record<string, string | boolean> = {};
  for (const [option, key] of Object.entries(AUTOMATION_FLAG_KEYS)) {
    const value = values[option];
    if (value !== undefined) flags[key] = value;
  }
  return flags as AutomationFlags;
}

function ruleOptions(values: Values): { workspace?: string; json: boolean } {
  const workspace = str(values.workspace);
  return { ...(workspace !== undefined && { workspace }), json: values.json === true };
}

const COMMANDS: Record<string, Record<string, CommandDef>> = {
  sync: {
    call: {
      summary: 'cmd.sync.call.summary',
      usage: 'cmd.sync.call.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncInvoke(ctx, p[0] as string, v.stdin === true),
    },
    conversation: {
      summary: 'cmd.sync.conversation.summary',
      usage: 'cmd.sync.conversation.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 2, max: 2 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(
          ctx,
          'sync.importConversation',
          { importId: p[0], sessionId: p[1] },
          v.stdin === true,
        ),
    },
    status: {
      summary: 'cmd.sync.status.summary',
      usage: 'cmd.sync.status.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => syncCall(ctx, 'sync.status', {}, v.stdin === true),
    },
    retry: {
      summary: 'cmd.sync.retry.summary',
      usage: 'cmd.sync.retry.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => syncCall(ctx, 'sync.retry', {}, v.stdin === true),
    },
    configure: {
      summary: 'cmd.sync.configure.summary',
      usage: 'cmd.sync.configure.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => syncCall(ctx, 'sync.configure', {}, v.stdin === true),
    },
    devices: {
      summary: 'cmd.sync.devices.summary',
      usage: 'cmd.sync.devices.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => syncCall(ctx, 'sync.devices', {}, v.stdin === true),
    },
    approve: {
      summary: 'cmd.sync.approve.summary',
      usage: 'cmd.sync.approve.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncCall(ctx, 'sync.approveDevice', { deviceId: p[0] }, v.stdin === true),
    },
    'recovery-request': {
      summary: 'cmd.sync.recovery-request.summary',
      usage: 'cmd.sync.recovery-request.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(ctx, 'sync.recoveryRequest', { vaultId: p[0] }, v.stdin === true),
    },
    'recovery-status': {
      summary: 'cmd.sync.recovery-status.summary',
      usage: 'cmd.sync.recovery-status.usage',
      options: { stdin: { type: 'boolean' }, refresh: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(
          ctx,
          'sync.recoveryStatus',
          { vaultId: p[0], refresh: v.refresh === true },
          v.stdin === true,
        ),
    },
    'recovery-complete': {
      summary: 'cmd.sync.recovery-complete.summary',
      usage: 'cmd.sync.recovery-complete.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 2, max: 2 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(
          ctx,
          'sync.recoveryComplete',
          { vaultId: p[0], requestId: p[1] },
          v.stdin === true,
        ),
    },
    unlock: {
      summary: 'cmd.sync.unlock.summary',
      usage: 'cmd.sync.unlock.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncCall(ctx, 'sync.unlockKeys', { vaultId: p[0] }, v.stdin === true),
    },
    snapshot: {
      summary: 'cmd.sync.snapshot.summary',
      usage: 'cmd.sync.snapshot.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 2 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(
          ctx,
          'sync.recoverySnapshot',
          { vaultId: p[0], ...(p[1] && { jobId: p[1] }) },
          v.stdin === true,
        ),
    },
    download: {
      summary: 'cmd.sync.download.summary',
      usage: 'cmd.sync.download.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => syncCall(ctx, 'sync.recoveryDownload', {}, v.stdin === true),
    },
    export: {
      summary: 'cmd.sync.export.summary',
      usage: 'cmd.sync.export.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 1 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(ctx, 'sync.exportLocal', { ...(p[0] && { directory: p[0] }) }, v.stdin === true),
    },
    import: {
      summary: 'cmd.sync.import.summary',
      usage: 'cmd.sync.import.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncCall(ctx, 'sync.importPrepare', { path: p[0] }, v.stdin === true),
    },
    'import-apply': {
      summary: 'cmd.sync.import-apply.summary',
      usage: 'cmd.sync.import-apply.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncCall(ctx, 'sync.importApply', { importId: p[0] }, v.stdin === true),
    },
    imports: {
      summary: 'cmd.sync.imports.summary',
      usage: 'cmd.sync.imports.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => syncCall(ctx, 'sync.importList', {}, v.stdin === true),
    },
    entries: {
      summary: 'cmd.sync.entries.summary',
      usage: 'cmd.sync.entries.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncCall(ctx, 'sync.importRead', { importId: p[0] }, v.stdin === true),
    },
    entry: {
      summary: 'cmd.sync.entry.summary',
      usage: 'cmd.sync.entry.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 2, max: 2 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(ctx, 'sync.importEntry', { importId: p[0], entryId: p[1] }, v.stdin === true),
    },
    detach: {
      summary: 'cmd.sync.detach.summary',
      usage: 'cmd.sync.detach.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, p) => syncCall(ctx, 'sync.detach', { vaultId: p[0] }, v.stdin === true),
    },
    'delete-cloud': {
      summary: 'cmd.sync.delete-cloud.summary',
      usage: 'cmd.sync.delete-cloud.usage',
      options: { stdin: { type: 'boolean' } },
      positionals: { min: 2, max: 2 },
      remote: true,
      run: (ctx, v, p) =>
        syncCall(ctx, 'sync.deleteCloud', { vaultId: p[0], stepUpId: p[1] }, v.stdin === true),
    },
  },
  exec: {
    '': {
      summary: 'cmd.exec.summary',
      usage: 'cmd.exec.usage',
      help: 'cmd.exec.help',
      options: { ...execOptions, 'require-checks': { type: 'string' } },
      rewriteArgs: optionalCheckNames,
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [prompt]) => {
        const cwd = str(v.cwd);
        const provider = str(v.provider);
        const model = str(v.model);
        const permission = str(v['permission-mode']);
        const outputSchema = str(v['output-schema']);
        const requireChecks = str(v['require-checks']);
        return exec(ctx, prompt as string, {
          ...(cwd !== undefined && { cwd }),
          ...(provider !== undefined && { provider }),
          ...(model !== undefined && { model }),
          ...(permission !== undefined && { permissionMode: parsePermission(permission) }),
          ...(outputSchema !== undefined && { outputSchema }),
          ...(requireChecks !== undefined && { requireChecks: requireChecks || true }),
          json: v.json === true,
        });
      },
    },
  },
  host: {
    remote: {
      summary: 'cmd.host.remote.summary',
      usage: 'cmd.host.remote.usage',
      help: 'cmd.host.remote.help',
      options: { relay: { type: 'string' }, 'web-url': { type: 'string' }, ...json },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [action]) =>
        hostRemote(ctx, action as string, str(v.relay), str(v['web-url']), v.json === true),
    },
    pair: {
      summary: 'cmd.host.pair.summary',
      usage: 'cmd.host.pair.usage',
      options: { web: { type: 'boolean' }, qr: { type: 'boolean' } },
      positionals: { min: 0, max: 0 },
      run: (ctx, v) => hostPair(ctx, v.web === true, v.qr === true),
    },
    devices: {
      summary: 'cmd.host.devices.summary',
      usage: 'cmd.host.devices.usage',
      help: 'cmd.host.devices.help',
      options: {
        name: { type: 'string' },
        grant: { type: 'string' },
        remove: { type: 'string' },
        ...json,
      },
      positionals: { min: 1, max: 2 },
      run: (ctx, v, [action, id]) =>
        hostDevices(
          ctx,
          action as string,
          id,
          str(v.name),
          str(v.grant),
          str(v.remove),
          v.json === true,
        ),
    },
    start: {
      summary: 'cmd.host.start.summary',
      usage: 'cmd.host.start.usage',
      help: 'cmd.host.start.help',
      options: { adapter: { type: 'string' }, 'log-level': { type: 'string' } },
      positionals: { min: 0, max: 0 },
      run: (ctx, v) => {
        const adapter = str(v.adapter);
        const logLevel = str(v['log-level']);
        return hostStart(ctx, {
          ...(adapter !== undefined && { adapter }),
          ...(logLevel !== undefined && { logLevel }),
        });
      },
    },
    status: {
      summary: 'cmd.host.status.summary',
      usage: 'cmd.host.status.usage',
      help: 'cmd.host.status.help',
      options: {},
      positionals: { min: 0, max: 0 },
      run: (ctx) => hostStatus(ctx),
    },
    stop: {
      summary: 'cmd.host.stop.summary',
      usage: 'cmd.host.stop.usage',
      help: 'cmd.host.stop.help',
      options: {},
      positionals: { min: 0, max: 0 },
      run: (ctx) => hostStop(ctx),
    },
  },
  workspace: {
    add: {
      summary: 'cmd.workspace.add.summary',
      usage: 'cmd.workspace.add.usage',
      help: 'cmd.workspace.add.help',
      options: { name: { type: 'string' } },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [path]) => {
        const name = str(v.name);
        return workspaceAdd(ctx, path as string, name === undefined ? {} : { name });
      },
    },
    list: {
      summary: 'cmd.workspace.list.summary',
      usage: 'cmd.workspace.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => workspaceList(ctx, { json: v.json === true }),
    },
    rename: {
      summary: 'cmd.workspace.rename.summary',
      usage: 'cmd.workspace.rename.usage',
      options: {},
      positionals: { min: 2, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, _v, [path, ...words]) => workspaceRename(ctx, path as string, words.join(' ')),
    },
    remove: {
      summary: 'cmd.workspace.remove.summary',
      usage: 'cmd.workspace.remove.usage',
      help: 'cmd.workspace.remove.help',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [path]) => workspaceRemove(ctx, path as string),
    },
  },
  provider: {
    add: {
      summary: 'cmd.provider.add.summary',
      usage: 'cmd.provider.add.usage',
      help: 'cmd.provider.add.help',
      options: {
        kind: { type: 'string' },
        id: { type: 'string' },
        name: { type: 'string' },
        api: { type: 'string' },
        'base-url': { type: 'string' },
        model: { type: 'string' },
        'context-window': { type: 'string' },
        images: { type: 'string' },
        'no-key': { type: 'boolean' },
      },
      positionals: { min: 0, max: 0 },
      run: (ctx, v) => {
        const flags: Record<string, string | boolean> = {};
        const map = {
          kind: 'kind',
          id: 'id',
          name: 'name',
          api: 'api',
          'base-url': 'baseUrl',
          model: 'model',
          'context-window': 'contextWindow',
          images: 'images',
          'no-key': 'noKey',
        } as const;
        for (const [option, key] of Object.entries(map)) {
          const value = v[option];
          if (value !== undefined) flags[key] = value;
        }
        return providerAdd(ctx, flags);
      },
    },
    list: {
      summary: 'cmd.provider.list.summary',
      usage: 'cmd.provider.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => providerList(ctx, { json: v.json === true }),
    },
    models: {
      summary: 'cmd.provider.models.summary',
      usage: 'cmd.provider.models.usage',
      options: json,
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => providerModels(ctx, id as string, { json: v.json === true }),
    },
    enable: {
      summary: 'cmd.provider.enable.summary',
      usage: 'cmd.provider.enable.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => providerSetEnabled(ctx, id as string, true),
    },
    disable: {
      summary: 'cmd.provider.disable.summary',
      usage: 'cmd.provider.disable.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => providerSetEnabled(ctx, id as string, false),
    },
    remove: {
      summary: 'cmd.provider.remove.summary',
      usage: 'cmd.provider.remove.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [id]) => providerRemove(ctx, id as string),
    },
    test: {
      summary: 'cmd.provider.test.summary',
      usage: 'cmd.provider.test.usage',
      help: 'cmd.provider.test.help',
      options: { model: { type: 'string' } },
      positionals: { min: 0, max: 1 },
      run: (ctx, v, [id]) => {
        const model = str(v.model);
        return providerTest(ctx, id, model === undefined ? {} : { model });
      },
    },
    login: {
      summary: 'cmd.provider.login.summary',
      usage: 'cmd.provider.login.usage',
      help: 'cmd.provider.login.help',
      options: {},
      positionals: { min: 0, max: 1 },
      run: (ctx, _v, [kind]) =>
        kind === 'zuv' ? zuvApiLogin(ctx) : accountLogin(ctx, parseAccountKind(kind)),
    },
    status: {
      summary: 'cmd.provider.status.summary',
      usage: 'cmd.provider.status.usage',
      options: {},
      positionals: { min: 0, max: 1 },
      run: (ctx, _v, [kind]) =>
        kind === 'zuv' ? zuvApiStatus(ctx) : accountStatus(ctx, parseAccountKind(kind)),
    },
    logout: {
      summary: 'cmd.provider.logout.summary',
      usage: 'cmd.provider.logout.usage',
      help: 'cmd.provider.logout.help',
      options: {},
      positionals: { min: 0, max: 1 },
      run: (ctx, _v, [kind]) =>
        kind === 'zuv' ? zuvApiDisconnect(ctx) : accountLogout(ctx, parseAccountKind(kind)),
    },
  },
  account: {
    list: {
      summary: 'cmd.account.list.summary',
      usage: 'cmd.account.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => accountList(ctx, { json: v.json === true }),
    },
    status: {
      summary: 'cmd.account.status.summary',
      usage: 'cmd.account.status.usage',
      help: 'cmd.account.status.help',
      options: { refresh: { type: 'boolean' }, ...json },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [value]) =>
        accountShow(ctx, value as string, { json: v.json === true, refresh: v.refresh === true }),
    },
    login: {
      summary: 'cmd.account.login.summary',
      usage: 'cmd.account.login.usage',
      help: 'cmd.account.login.help',
      options: {
        browser: { type: 'boolean' },
        'device-code': { type: 'boolean' },
        option: { type: 'string' },
        upstream: { type: 'string' },
      },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [value]) => {
        const option = str(v.option);
        const upstream = str(v.upstream);
        return subscriptionLogin(ctx, value as string, {
          ...(v.browser === true && { browser: true }),
          ...(v['device-code'] === true && { deviceCode: true }),
          ...(option !== undefined && { option }),
          ...(upstream !== undefined && { upstream }),
        });
      },
    },
    logout: {
      summary: 'cmd.account.logout.summary',
      usage: 'cmd.account.logout.usage',
      help: 'cmd.account.logout.help',
      options: { upstream: { type: 'string' } },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [value]) => {
        const upstream = str(v.upstream);
        return subscriptionLogout(ctx, value as string, {
          ...(upstream !== undefined && { upstream }),
        });
      },
    },
    upstreams: {
      summary: 'cmd.account.upstreams.summary',
      usage: 'cmd.account.upstreams.usage',
      options: json,
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [value]) => accountUpstreams(ctx, value as string, { json: v.json === true }),
    },
    install: {
      summary: 'cmd.account.install.summary',
      usage: 'cmd.account.install.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [value]) => accountInstall(ctx, value as string),
    },
    add: {
      summary: 'cmd.account.add.summary',
      usage: 'cmd.account.add.usage',
      options: { label: { type: 'string' }, ...json },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [value]) => {
        const label = str(v.label);
        return accountAdd(ctx, value as string, {
          ...(label !== undefined && { label }),
          json: v.json === true,
        });
      },
    },
    remove: {
      summary: 'cmd.account.remove.summary',
      usage: 'cmd.account.remove.usage',
      help: 'cmd.account.remove.help',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [value]) => accountRemove(ctx, value as string),
    },
    label: {
      summary: 'cmd.account.label.summary',
      usage: 'cmd.account.label.usage',
      options: { clear: { type: 'boolean' } },
      positionals: { min: 1, max: 2 },
      run: (ctx, v, [value, label]) =>
        accountLabel(ctx, value as string, label, { clear: v.clear === true }),
    },
    path: {
      summary: 'cmd.account.path.summary',
      usage: 'cmd.account.path.usage',
      options: { clear: { type: 'boolean' } },
      positionals: { min: 1, max: 2 },
      run: (ctx, v, [value, path]) =>
        accountPath(ctx, value as string, path, { clear: v.clear === true }),
    },
  },
  web: {
    status: {
      summary: 'cmd.web.status.summary',
      usage: 'cmd.web.status.usage',
      options: {},
      positionals: { min: 0, max: 0 },
      run: (ctx) => webStatus(ctx),
    },
    on: {
      summary: 'cmd.web.on.summary',
      usage: 'cmd.web.on.usage',
      options: {},
      positionals: { min: 0, max: 0 },
      run: (ctx) => webEnable(ctx, true),
    },
    off: {
      summary: 'cmd.web.off.summary',
      usage: 'cmd.web.off.usage',
      options: {},
      positionals: { min: 0, max: 0 },
      run: (ctx) => webEnable(ctx, false),
    },
    use: {
      summary: 'cmd.web.use.summary',
      usage: 'cmd.web.use.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [service]) => webUse(ctx, service as string),
    },
    key: {
      summary: 'cmd.web.key.summary',
      usage: 'cmd.web.key.usage',
      help: 'cmd.web.key.help',
      options: { remove: { type: 'boolean' } },
      positionals: { min: 0, max: 1 },
      run: (ctx, v, [service]) => webKey(ctx, service, { remove: v.remove === true }),
    },
    test: {
      summary: 'cmd.web.test.summary',
      usage: 'cmd.web.test.usage',
      options: {},
      positionals: { min: 0, max: 1 },
      run: (ctx, _v, [service]) => webTest(ctx, service),
    },
  },
  session: {
    new: {
      summary: 'cmd.session.new.summary',
      usage: 'cmd.session.new.usage',
      help: 'cmd.session.new.help',
      options: {
        workspace: { type: 'string', short: 'w' },
        provider: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        permission: { type: 'string' },
        worktree: { type: 'boolean' },
        detach: { type: 'boolean' },
        plan: { type: 'boolean' },
      },
      positionals: { min: 0, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, v, positionals) => {
        const workspace = str(v.workspace);
        const provider = str(v.provider);
        const model = str(v.model);
        const effort = str(v.effort);
        const permission = str(v.permission);
        const prompt = positionals.length > 0 ? positionals.join(' ') : undefined;
        return sessionNew(ctx, prompt, {
          ...(workspace !== undefined && { workspace }),
          ...(provider !== undefined && { provider }),
          ...(model !== undefined && { model }),
          ...(effort !== undefined && { effort }),
          ...(permission !== undefined && { permission: parsePermission(permission) }),
          ...(v.worktree === true && { worktree: true }),
          ...(v.detach === true && { detach: true }),
          ...(v.plan === true && { plan: true }),
        });
      },
    },
    list: {
      summary: 'cmd.session.list.summary',
      usage: 'cmd.session.list.usage',
      help: 'cmd.session.list.help',
      options: {
        workspace: { type: 'string', short: 'w' },
        archived: { type: 'boolean' },
        ...json,
      },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => {
        const workspace = str(v.workspace);
        return sessionList(ctx, {
          ...(workspace !== undefined && { workspace }),
          archived: v.archived === true,
          json: v.json === true,
        });
      },
    },
    show: {
      summary: 'cmd.session.show.summary',
      usage: 'cmd.session.show.usage',
      options: json,
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => sessionShow(ctx, id as string, { json: v.json === true }),
    },
    attach: {
      summary: 'cmd.session.attach.summary',
      usage: 'cmd.session.attach.usage',
      help: 'cmd.session.attach.help',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionAttach(ctx, id as string),
    },
    send: {
      summary: 'cmd.session.send.summary',
      usage: 'cmd.session.send.usage',
      help: 'cmd.session.send.help',
      options: { plan: { type: 'boolean' } },
      positionals: { min: 2, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, v, [id, ...words]) =>
        sessionSend(ctx, id as string, words.join(' '), { plan: v.plan === true }),
    },
    config: {
      summary: 'cmd.session.config.summary',
      usage: 'cmd.session.config.usage',
      help: 'cmd.session.config.help',
      options: {
        provider: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        'default-effort': { type: 'boolean' },
        permission: { type: 'string' },
        ...json,
      },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => {
        const flags: Record<string, string | boolean> = {};
        for (const [option, key] of Object.entries({
          provider: 'provider',
          model: 'model',
          effort: 'effort',
          'default-effort': 'defaultEffort',
          permission: 'permission',
          json: 'json',
        })) {
          const value = v[option];
          if (value !== undefined) flags[key] = value;
        }
        return sessionConfig(ctx, id as string, flags);
      },
    },
    rename: {
      summary: 'cmd.session.rename.summary',
      usage: 'cmd.session.rename.usage',
      options: {},
      positionals: { min: 2, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, _v, [id, ...words]) => sessionRename(ctx, id as string, words.join(' ')),
    },
    undo: {
      summary: 'cmd.session.undo.summary',
      usage: 'cmd.session.undo.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionUndo(ctx, id as string, false),
    },
    redo: {
      summary: 'cmd.session.redo.summary',
      usage: 'cmd.session.redo.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionUndo(ctx, id as string, true),
    },
    fork: {
      summary: 'cmd.session.fork.summary',
      usage: 'cmd.session.fork.usage',
      help: 'cmd.session.fork.help',
      options: { turn: { type: 'string' }, ...json },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => {
        const turn = str(v.turn);
        return sessionFork(ctx, id as string, {
          ...(turn !== undefined && { turn }),
          json: v.json === true,
        });
      },
    },
    compact: {
      summary: 'cmd.session.compact.summary',
      usage: 'cmd.session.compact.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionCompact(ctx, id as string),
    },
    cancel: {
      summary: 'cmd.session.cancel.summary',
      usage: 'cmd.session.cancel.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionCancel(ctx, id as string),
    },
    close: {
      summary: 'cmd.session.close.summary',
      usage: 'cmd.session.close.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionClose(ctx, id as string),
    },
    archive: {
      summary: 'cmd.session.archive.summary',
      usage: 'cmd.session.archive.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionArchive(ctx, id as string, true),
    },
    unarchive: {
      summary: 'cmd.session.unarchive.summary',
      usage: 'cmd.session.unarchive.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => sessionArchive(ctx, id as string, false),
    },
    delete: {
      summary: 'cmd.session.delete.summary',
      usage: 'cmd.session.delete.usage',
      help: 'cmd.session.delete.help',
      options: { force: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => sessionDelete(ctx, id as string, { force: v.force === true }),
    },
  },
  automation: {
    list: {
      summary: 'cmd.automation.list.summary',
      usage: 'cmd.automation.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => automationList(ctx, { json: v.json === true }),
    },
    show: {
      summary: 'cmd.automation.show.summary',
      usage: 'cmd.automation.show.usage',
      help: 'cmd.automation.show.help',
      options: json,
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => automationShow(ctx, id as string, { json: v.json === true }),
    },
    create: {
      summary: 'cmd.automation.create.summary',
      usage: 'cmd.automation.create.usage',
      help: 'cmd.automation.create.help',
      options: { ...AUTOMATION_OPTIONS, disabled: { type: 'boolean' } },
      positionals: { min: 0, max: Number.POSITIVE_INFINITY },
      rewriteArgs: joinMonthlyArgs,
      run: (ctx, v, words) =>
        automationCreate(ctx, words, automationFlags(v), { json: v.json === true }),
    },
    update: {
      summary: 'cmd.automation.update.summary',
      usage: 'cmd.automation.update.usage',
      help: 'cmd.automation.update.help',
      options: {
        ...AUTOMATION_OPTIONS,
        prompt: { type: 'string' },
        'no-project': { type: 'boolean' },
        'default-model': { type: 'boolean' },
        'default-effort': { type: 'boolean' },
        'new-session': { type: 'boolean' },
        'no-check': { type: 'boolean' },
      },
      positionals: { min: 1, max: 1 },
      rewriteArgs: joinMonthlyArgs,
      run: (ctx, v, [id]) =>
        automationUpdate(ctx, id as string, automationFlags(v), { json: v.json === true }),
    },
    enable: {
      summary: 'cmd.automation.enable.summary',
      usage: 'cmd.automation.enable.usage',
      options: json,
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [id]) =>
        automationSetEnabled(ctx, id as string, true, { json: v.json === true }),
    },
    disable: {
      summary: 'cmd.automation.disable.summary',
      usage: 'cmd.automation.disable.usage',
      options: json,
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [id]) =>
        automationSetEnabled(ctx, id as string, false, { json: v.json === true }),
    },
    run: {
      summary: 'cmd.automation.run.summary',
      usage: 'cmd.automation.run.usage',
      help: 'cmd.automation.run.help',
      options: json,
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => automationRun(ctx, id as string, { json: v.json === true }),
    },
    'test-check': {
      summary: 'cmd.automation.testCheck.summary',
      usage: 'cmd.automation.testCheck.usage',
      help: 'cmd.automation.testCheck.help',
      options: { ...CHECK_OPTIONS, ...json },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [id]) =>
        automationTestCheck(ctx, id as string, automationFlags(v), { json: v.json === true }),
    },
    delete: {
      summary: 'cmd.automation.delete.summary',
      usage: 'cmd.automation.delete.usage',
      help: 'cmd.automation.delete.help',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [id]) => automationDelete(ctx, id as string),
    },
  },
  inbox: {
    list: {
      summary: 'cmd.inbox.list.summary',
      usage: 'cmd.inbox.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => inboxList(ctx, { json: v.json === true }),
    },
    dismiss: {
      summary: 'cmd.inbox.dismiss.summary',
      usage: 'cmd.inbox.dismiss.usage',
      help: 'cmd.inbox.dismiss.help',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => inboxDismiss(ctx, id as string),
    },
    respond: {
      summary: 'cmd.inbox.respond.summary',
      usage: 'cmd.inbox.respond.usage',
      help: 'cmd.inbox.respond.help',
      options: { remember: { type: 'string' } },
      positionals: { min: 2, max: 2 },
      remote: true,
      run: (ctx, v, [id, answer]) => {
        const remember = str(v.remember);
        return inboxRespond(ctx, id as string, answer as string, {
          ...(remember !== undefined && { remember }),
        });
      },
    },
  },
  memory: {
    list: {
      summary: 'cmd.memory.list.summary',
      usage: 'cmd.memory.list.usage',
      help: 'cmd.memory.list.help',
      options: { workspace: { type: 'string', short: 'w' }, ...json },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => memoryList(ctx, memoryOptions(str(v.workspace), v.json === true)),
    },
    show: {
      summary: 'cmd.memory.show.summary',
      usage: 'cmd.memory.show.usage',
      options: { workspace: { type: 'string', short: 'w' }, ...json },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [name]) =>
        memoryShow(ctx, name as string, memoryOptions(str(v.workspace), v.json === true)),
    },
    edit: {
      summary: 'cmd.memory.edit.summary',
      usage: 'cmd.memory.edit.usage',
      help: 'cmd.memory.edit.help',
      options: {
        workspace: { type: 'string', short: 'w' },
        description: { type: 'string' },
        type: { type: 'string' },
        content: { type: 'string' },
        stdin: { type: 'boolean' },
      },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [name]) => {
        const flags: MemoryEditFlags = memoryOptions(str(v.workspace), false);
        const description = str(v.description);
        const type = str(v.type);
        const content = str(v.content);
        return memoryEdit(ctx, name as string, {
          ...flags,
          ...(description !== undefined && { description }),
          ...(type !== undefined && { type }),
          ...(content !== undefined && { content }),
          ...(v.stdin === true && { stdin: true }),
        });
      },
    },
    enable: {
      summary: 'cmd.memory.enable.summary',
      usage: 'cmd.memory.enable.usage',
      options: { workspace: { type: 'string', short: 'w' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [name]) =>
        memorySetEnabled(ctx, name as string, true, memoryOptions(str(v.workspace), false)),
    },
    disable: {
      summary: 'cmd.memory.disable.summary',
      usage: 'cmd.memory.disable.usage',
      options: { workspace: { type: 'string', short: 'w' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [name]) =>
        memorySetEnabled(ctx, name as string, false, memoryOptions(str(v.workspace), false)),
    },
    delete: {
      summary: 'cmd.memory.delete.summary',
      usage: 'cmd.memory.delete.usage',
      options: { workspace: { type: 'string', short: 'w' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [name]) =>
        memoryDelete(ctx, name as string, memoryOptions(str(v.workspace), false)),
    },
  },
  plugin: {
    list: {
      summary: 'cmd.plugin.list.summary',
      usage: 'cmd.plugin.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => pluginList(ctx, { json: v.json === true }),
    },
    enable: {
      summary: 'cmd.plugin.enable.summary',
      usage: 'cmd.plugin.enable.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => pluginSetEnabled(ctx, id as string, true),
    },
    disable: {
      summary: 'cmd.plugin.disable.summary',
      usage: 'cmd.plugin.disable.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => pluginSetEnabled(ctx, id as string, false),
    },
    install: {
      summary: 'cmd.plugin.install.summary',
      usage: 'cmd.plugin.install.usage',
      help: 'cmd.plugin.install.help',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [path]) => pluginInstall(ctx, path as string),
    },
    remove: {
      summary: 'cmd.plugin.remove.summary',
      usage: 'cmd.plugin.remove.usage',
      help: 'cmd.plugin.remove.help',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => pluginRemove(ctx, id as string),
    },
  },
  mcp: {
    add: {
      summary: 'cmd.mcp.add.summary',
      usage: 'cmd.mcp.add.usage',
      help: 'cmd.mcp.add.help',
      options: {
        url: { type: 'string' },
        workspace: { type: 'string', short: 'w' },
        disabled: { type: 'boolean' },
      },
      positionals: { min: 1, max: Number.POSITIVE_INFINITY },
      run: (ctx, v, [name, ...command]) => {
        const url = str(v.url);
        const workspace = str(v.workspace);
        return mcpAdd(ctx, name as string, command, {
          ...(url !== undefined && { url }),
          ...(workspace !== undefined && { workspace }),
          ...(v.disabled === true && { disabled: true }),
        });
      },
    },
  },
  theme: {
    list: {
      summary: 'cmd.theme.list.summary',
      usage: 'cmd.theme.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => themeList(ctx, v.json === true),
    },
    set: {
      summary: 'cmd.theme.set.summary',
      usage: 'cmd.theme.set.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => themeSet(ctx, id as string),
    },
    clear: {
      summary: 'cmd.theme.clear.summary',
      usage: 'cmd.theme.clear.usage',
      options: {},
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx) => themeSet(ctx, null),
    },
  },
  settings: {
    list: {
      summary: 'cmd.settings.list.summary',
      usage: 'cmd.settings.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => settingsList(ctx, { json: v.json === true }),
    },
    set: {
      summary: 'cmd.settings.set.summary',
      usage: 'cmd.settings.set.usage',
      help: 'cmd.settings.set.help',
      options: {},
      positionals: { min: 2, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, _v, [key, ...words]) => settingsSet(ctx, key as string, words.join(' ')),
    },
  },
  instructions: {
    show: {
      summary: 'cmd.instructions.show.summary',
      usage: 'cmd.instructions.show.usage',
      options: {},
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx) => instructionsShow(ctx),
    },
    set: {
      summary: 'cmd.instructions.set.summary',
      usage: 'cmd.instructions.set.usage',
      help: 'cmd.instructions.set.help',
      options: {},
      positionals: { min: 1, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, _v, words) => instructionsSet(ctx, words),
    },
    clear: {
      summary: 'cmd.instructions.clear.summary',
      usage: 'cmd.instructions.clear.usage',
      options: {},
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx) => instructionsClear(ctx),
    },
  },
  process: {
    list: {
      summary: 'cmd.process.list.summary',
      usage: 'cmd.process.list.usage',
      options: {
        workspace: { type: 'string', short: 'w' },
        session: { type: 'string' },
        ...json,
      },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => {
        const workspace = str(v.workspace);
        const session = str(v.session);
        return processList(ctx, {
          ...(workspace !== undefined && { workspace }),
          ...(session !== undefined && { session }),
          json: v.json === true,
        });
      },
    },
    output: {
      summary: 'cmd.process.output.summary',
      usage: 'cmd.process.output.usage',
      options: { all: { type: 'boolean' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => processOutput(ctx, id as string, { all: v.all === true }),
    },
    stop: {
      summary: 'cmd.process.stop.summary',
      usage: 'cmd.process.stop.usage',
      options: { signal: { type: 'string' } },
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, v, [id]) => {
        const signal = str(v.signal);
        return processStop(ctx, id as string, signal === undefined ? {} : { signal });
      },
    },
  },
  usage: {
    summary: {
      summary: 'cmd.usage.summary.summary',
      usage: 'cmd.usage.summary.usage',
      options: { days: { type: 'string' }, ...json },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => {
        const days = str(v.days);
        return usageSummary(ctx, { ...(days !== undefined && { days }), json: v.json === true });
      },
    },
  },
  rule: {
    list: {
      summary: 'cmd.rule.list.summary',
      usage: 'cmd.rule.list.usage',
      help: 'cmd.rule.list.help',
      options: { workspace: { type: 'string', short: 'w' }, ...json },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => ruleList(ctx, ruleOptions(v)),
    },
    add: {
      summary: 'cmd.rule.add.summary',
      usage: 'cmd.rule.add.usage',
      help: 'cmd.rule.add.help',
      options: { workspace: { type: 'string', short: 'w' }, ...json },
      positionals: { min: 1, max: Number.POSITIVE_INFINITY },
      remote: true,
      run: (ctx, v, words) => ruleAdd(ctx, words, ruleOptions(v)),
    },
    delete: {
      summary: 'cmd.rule.delete.summary',
      usage: 'cmd.rule.delete.usage',
      options: {},
      positionals: { min: 1, max: 1 },
      remote: true,
      run: (ctx, _v, [id]) => ruleDelete(ctx, id as string),
    },
    suggest: {
      summary: 'cmd.rule.suggest.summary',
      usage: 'cmd.rule.suggest.usage',
      help: 'cmd.rule.suggest.help',
      options: { workspace: { type: 'string', short: 'w' }, ...json },
      positionals: { min: 0, max: 0 },
      remote: true,
      run: (ctx, v) => ruleSuggest(ctx, ruleOptions(v)),
    },
  },
  remote: {
    pair: {
      summary: 'cmd.remote.pair.summary',
      usage: 'cmd.remote.pair.usage',
      help: 'cmd.remote.pair.help',
      options: { name: { type: 'string' }, 'device-name': { type: 'string' } },
      positionals: { min: 1, max: 1 },
      run: (ctx, v, [input]) => {
        const name = str(v.name);
        const deviceName = str(v['device-name']);
        return remotePair(ctx, input as string, {
          ...(name !== undefined && { name }),
          ...(deviceName !== undefined && { deviceName }),
        });
      },
    },
    list: {
      summary: 'cmd.remote.list.summary',
      usage: 'cmd.remote.list.usage',
      options: json,
      positionals: { min: 0, max: 0 },
      run: (ctx, v) => remoteList(ctx, { json: v.json === true }),
    },
    forget: {
      summary: 'cmd.remote.forget.summary',
      usage: 'cmd.remote.forget.usage',
      help: 'cmd.remote.forget.help',
      options: {},
      positionals: { min: 1, max: 1 },
      run: (ctx, _v, [name]) => remoteForget(ctx, name as string),
    },
  },
};

/** 只写组名（或组名后直接跟选项）时执行的命令：`wevir inbox` 即 `wevir inbox list`。 */
const DEFAULT_COMMANDS: Record<string, string> = {
  inbox: 'list',
  settings: 'list',
  theme: 'list',
  instructions: 'show',
  usage: 'summary',
};

const GROUP_TITLES: Record<string, PlainMessageKey> = {
  exec: 'group.exec',
  host: 'group.host',
  workspace: 'group.workspace',
  provider: 'group.provider',
  account: 'group.account',
  web: 'group.web',
  session: 'group.session',
  automation: 'group.automation',
  inbox: 'group.inbox',
  memory: 'group.memory',
  plugin: 'group.plugin',
  mcp: 'group.mcp',
  settings: 'group.settings',
  theme: 'group.theme',
  instructions: 'group.instructions',
  process: 'group.process',
  usage: 'group.usage',
  rule: 'group.rule',
  remote: 'group.remote',
};

/** 总帮助里的一行：用法 + 概要。 */
function commandLine(def: CommandDef): string {
  return `  ${padEnd(t(def.usage), 52)} ${t(def.summary)}`;
}

/** 命令帮助：用法行、概要，再接必要的说明与选项。 */
function commandHelp(def: CommandDef): string {
  const head = `${t('cli.usage', { usage: t(def.usage) })}\n\n${t(def.summary)}`;
  return def.help === undefined ? head : `${head}\n\n${t(def.help)}`;
}

function groupTitle(group: string): string {
  const key = GROUP_TITLES[group];
  return key === undefined ? group : t(key);
}

export function mainHelp(): string {
  const sections = Object.entries(COMMANDS).map(
    ([group, commands]) =>
      `${groupTitle(group)}\n${Object.values(commands)
        .map((def) => commandLine(def))
        .join('\n')}`,
  );
  return `${t('cli.title', { version: CLI_VERSION })}

${t('cli.usage', { usage: t('cli.mainUsage') })}

${sections.join('\n\n')}

${t('cli.globalHelp')}`;
}

function groupHelp(group: string): string {
  const commands = COMMANDS[group] ?? {};
  return `${groupTitle(group)}\n${Object.values(commands)
    .map((def) => commandLine(def))
    .join('\n')}`;
}

/** 翻译 `parseArgs` 的报错。 */
function usageFromParseError(error: unknown, group: string, name: string): UsageError {
  const { code, message } = error as { code?: string; message: string };
  const option = /'([^']+)'/.exec(message)?.[1];
  const hint = t('usage.seeCommandHelp', { command: `${group} ${name}`.trim() });
  switch (code) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return new UsageError(t('usage.unknownOption', { option: option ?? message }), hint);
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return new UsageError(t('usage.badOptionValue', { option: option ?? '' }), hint);
    case 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL':
      return new UsageError(t('usage.extraArgs', { args: option ?? message }), hint);
    default:
      return new UsageError(message, hint);
  }
}

interface Leading {
  home?: string;
  remote?: string;
  help: boolean;
  version: boolean;
  rest: string[];
}

/** 命令之前的全局选项。 */
function parseLeading(argv: readonly string[]): Leading {
  const result: Leading = { help: false, version: false, rest: [] };
  let i = 0;
  for (; i < argv.length; i += 1) {
    const token = argv[i] as string;
    if (token === '-h' || token === '--help') result.help = true;
    else if (token === '-v' || token === '--version') result.version = true;
    else if (token === '--home') {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError(t('usage.homeMissing'));
      result.home = value;
      i += 1;
    } else if (token.startsWith('--home=')) result.home = token.slice('--home='.length);
    else if (token === '--remote') {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError(t('usage.remoteMissing'));
      result.remote = value;
      i += 1;
    } else if (token.startsWith('--remote=')) result.remote = token.slice('--remote='.length);
    else if (token.startsWith('-'))
      throw new UsageError(t('usage.unknownOption', { option: token }));
    else break;
  }
  result.rest = argv.slice(i);
  return result;
}

/** `wevir` 的主流程，返回退出码（调用方负责 `process.exit`）。 */
export async function runCli(io: CliIO): Promise<number> {
  setLocale(detectLocale(io.env));
  let ctx: Context | undefined;
  try {
    const leading = parseLeading(io.argv);
    const [group, ...afterGroup] = leading.rest;
    const fallback = group === undefined ? undefined : DEFAULT_COMMANDS[group];
    const first = afterGroup[0];
    const useDefault =
      fallback !== undefined &&
      !leading.help &&
      (first === undefined || (first.startsWith('-') && first !== '-h' && first !== '--help'));
    const [name, ...rest] =
      group === 'exec' ? ['', ...afterGroup] : useDefault ? [fallback, ...afterGroup] : afterGroup;
    if (group === undefined || group === 'help') {
      if (leading.version && group === undefined) {
        io.stdout.write(`${CLI_VERSION}\n`);
        return EXIT.ok;
      }
      io.stdout.write(`${mainHelp()}\n`);
      return EXIT.ok;
    }
    const commands = COMMANDS[group];
    if (!commands) throw new UsageError(t('usage.unknownCommand', { command: group }));
    if (name === undefined || name.startsWith('-')) {
      const asked = leading.help || name === '-h' || name === '--help';
      (asked ? io.stdout : io.stderr).write(`${groupHelp(group)}\n`);
      return asked ? EXIT.ok : EXIT.usage;
    }
    const def = commands[name];
    if (!def) {
      throw new UsageError(
        t('usage.unknownCommand', { command: `wevir ${group} ${name}` }),
        t('usage.seeGroupHelp', { group }),
      );
    }
    let parsed: { values: Values; positionals: string[] };
    try {
      parsed = parseArgs({
        args: def.rewriteArgs?.(rest) ?? rest,
        options: {
          ...def.options,
          home: { type: 'string' },
          remote: { type: 'string' },
          help: { type: 'boolean', short: 'h' },
        },
        allowPositionals: true,
        strict: true,
      }) as { values: Values; positionals: string[] };
    } catch (error) {
      throw usageFromParseError(error, group, name);
    }
    const { values, positionals } = parsed;
    if (leading.help || values.help) {
      io.stdout.write(`${commandHelp(def)}\n`);
      return EXIT.ok;
    }
    if (group === 'sync' && name !== 'call' && values.stdin && def.positionals.min > 0)
      throw new UsageError(t('sync.stdinUnsupported'));
    if (positionals.length < def.positionals.min) {
      throw new UsageError(
        t('usage.missingArgs'),
        t('usage.seeCommandHelp', { command: `${group} ${name}`.trim() }),
      );
    }
    if (positionals.length > def.positionals.max) {
      if (group === 'provider' && name === 'add') {
        throw new UsageError(t('cmd.provider.add.usage'), t('cmd.provider.add.help'));
      }
      throw new UsageError(
        t('usage.extraArgs', { args: positionals.slice(def.positionals.max).join(' ') }),
        t('usage.seeCommandHelp', { command: `${group} ${name}`.trim() }),
      );
    }
    const homeOption = str(values.home) ?? leading.home;
    if (homeOption === '') throw new UsageError(t('usage.homeEmpty'));
    const home = resolveHome({
      ...(homeOption !== undefined && { home: homeOption }),
      env: io.env,
      cwd: io.cwd,
    });
    const remote = str(values.remote) ?? leading.remote;
    if (remote !== undefined) {
      if (remote === '') throw new UsageError(t('usage.remoteMissing'));
      if (def.remote !== true) {
        throw new UsageError(t('usage.notRemote', { command: `wevir ${group} ${name}` }));
      }
    }
    ctx = createContext(io, home, remote);
    try {
      return await def.run(ctx, values, positionals);
    } finally {
      await ctx.settle();
    }
  } catch (error) {
    if (ctx) ctx.printError(error);
    else createContext(io, '').printError(error);
    return (error as { exitCode?: number }).exitCode ?? EXIT.failure;
  }
}
