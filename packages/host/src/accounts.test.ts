// R6：Host 的 ChatGPT 账号（host-api.md §3.1 account.*、§10）。引擎换成带假账号的 EchoAdapter；真实 codex-app-server 的
// 账号流程在 packages/adapter-codex 的 codex-runtime.chatgpt.integration.test.ts。

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderProfile } from '@wevir/protocol';
import type {
  AccountKind,
  AccountLoginMethod,
  AccountModels,
  AccountResetCreditRequest,
  AccountState,
  AgentRuntimeAdapter,
  EngineAccounts,
  ProviderConfig,
  ProviderIssue,
} from '@wevir/runtime-adapter';
import { EchoAdapter } from '@wevir/runtime-adapter/echo';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeAccountModelSettings } from './accounts.js';
import { EngineRouter } from './engine-router.js';
import { type RunningHost, startHost } from './host-process.js';
import { createLogger } from './logger.js';
import { loadTerminalModules } from './terminals.js';
import { TestRpcClient, useTempDir } from './test-utils.js';

/** node-pty 装得上的平台（macOS、Windows）才有用户终端。 */
const userTerminal = (await loadTerminalModules(() => {})) !== undefined;

const tempDir = useTempDir();
const running: RunningHost[] = [];
const clients: TestRpcClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.ws.terminate();
  for (const host of running.splice(0)) await host.shutdown();
});

const MODELS: AccountModels = {
  models: [
    { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', reasoningEfforts: ['low', 'high'] },
    { id: 'gpt-6-astra', displayName: 'GPT-6-Astra' },
  ],
  defaultModelId: 'gpt-6.1-sol',
};

/** 假的引擎账号：状态由测试推动。 */
class FakeAccounts implements EngineAccounts {
  consumeResetCredit?: EngineAccounts['consumeResetCredit'];
  readonly kinds: readonly AccountKind[] = ['chatgpt'];
  state: AccountState = { kind: 'chatgpt', status: 'signed_out' };
  models_: AccountModels = MODELS;
  readonly calls: string[] = [];
  update: { currentVersion: string; latestVersion: string } | undefined;
  updateError: string | undefined;
  async checkUpdate() {
    this.calls.push('checkUpdate');
    if (this.updateError) throw new Error(this.updateError);
    return this.update;
  }
  readonly #listeners = new Set<(state: AccountState) => void>();

  async read(): Promise<AccountState> {
    this.calls.push('read');
    return this.state;
  }
  async login(_kind: AccountKind, method: AccountLoginMethod): Promise<AccountState> {
    this.calls.push(`login:${method}`);
    if (method === 'device_code') throw new Error('failed to request device code: offline');
    this.set({
      kind: 'chatgpt',
      status: 'signing_in',
      login: {
        loginId: 'login-1',
        method,
        authUrl: 'https://auth.openai.com/oauth/authorize?x=1',
        startedAt: '2026-10-14T08:00:00.000Z',
      },
    });
    return this.state;
  }
  async cancelLogin(_kind: AccountKind, loginId?: string): Promise<AccountState> {
    this.calls.push(`cancel:${loginId}`);
    this.set({ kind: 'chatgpt', status: 'signed_out' });
    return this.state;
  }
  async logout(): Promise<AccountState> {
    this.calls.push('logout');
    this.set({ kind: 'chatgpt', status: 'signed_out' });
    return this.state;
  }
  async models(): Promise<AccountModels> {
    return this.models_;
  }
  onChange(listener: (state: AccountState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  set(state: AccountState): void {
    this.state = state;
    for (const listener of this.#listeners) listener(state);
  }
  signIn(): void {
    this.set({ kind: 'chatgpt', status: 'signed_in', email: 'me@example.com', plan: 'plus' });
  }
}

/** 有账号的引擎：EchoAdapter 加上假账号；只接受 chatgpt 类 Provider 的检查照 Codex 的规则。 */
class AccountAdapter extends EchoAdapter {
  readonly accounts = new FakeAccounts();
  readonly applied: ProviderConfig[][] = [];
  validateProvider(provider: ProviderConfig): ProviderIssue[] {
    return provider.kind === 'chatgpt' && provider.id !== 'chatgpt'
      ? [{ path: ['id'], message: 'bad id' }]
      : [];
  }
  async configureProviders(providers: readonly ProviderConfig[]): Promise<void> {
    this.applied.push([...providers]);
  }
}

async function start(
  adapter: AgentRuntimeAdapter = new AccountAdapter(),
  home = join(tempDir(), 'home'),
) {
  const host = await startHost({
    adapter,
    engine: 'echo',
    home,
    logger: createLogger({ mirror: () => {} }),
  });
  running.push(host);
  const token = (
    JSON.parse(readFileSync(join(home, 'run', 'host.json'), 'utf8')) as { token: string }
  ).token;
  const connect = async (
    capabilities: Record<string, boolean> = { provider_kind_chatgpt: true },
  ) => {
    const client = await TestRpcClient.connect(host.url);
    clients.push(client);
    const frame = await client.hello(token, undefined, capabilities);
    expect(frame.error).toBeUndefined();
    return { client, hello: frame.result };
  };
  return { host, connect };
}

describe('ChatGPT 账号（account.*）', () => {
  it('重置卡按账号 ID 路由，更新仅对应的账号，保留兑换请求的幂等标识', async () => {
    const engines: AccountAdapter[] = [];
    const consumed: unknown[][] = [];
    const makeAdapter = () => {
      const adapter = new AccountAdapter();
      const index = engines.length;
      engines.push(adapter);
      consumed.push([]);
      adapter.accounts.set({
        kind: 'chatgpt',
        status: 'signed_in',
        email: `account-${index}@example.com`,
        resetCredits: { availableCount: 1 },
      });
      adapter.accounts.consumeResetCredit = async (_kind, request) => {
        consumed[index]?.push(request);
        adapter.accounts.set({ ...adapter.accounts.state, resetCredits: { availableCount: 0 } });
        return { account: adapter.accounts.state, outcome: 'reset' };
      };
      return adapter;
    };
    const { connect } = await start(
      new EngineRouter([{ name: 'codex', adapter: makeAdapter(), kinds: ['chatgpt'] }], {
        accountEngines: { kinds: ['chatgpt'], create: () => makeAdapter() },
      }),
    );
    const { client, hello } = await connect({
      provider_kind_chatgpt: true,
      subscription_accounts: true,
    });
    expect(hello.features.account_reset_credits).toBe(true);
    await client.request('account.get', { kind: 'chatgpt' });
    const { account } = await client.request('account.add', { kind: 'chatgpt' });
    const request = {
      idempotencyKey: 'db101d5c-e272-4eca-afde-110a9124c42c',
      creditId: 'credit-1',
    };
    const result = await client.request('account.consumeResetCredit', {
      kind: 'chatgpt',
      id: account.id,
      ...request,
    });
    expect(result).toMatchObject({
      outcome: 'reset',
      account: {
        id: account.id,
        email: 'account-1@example.com',
        resetCredits: { availableCount: 0 },
      },
    });
    expect(consumed).toEqual([[], [request]]);
    expect(
      (await client.request('account.get', { kind: 'chatgpt' })).account.resetCredits,
    ).toMatchObject({ availableCount: 1 });
    expect(client.notifications('account.updated').at(-1)?.account.id).toBe(account.id);
    expect(
      (await client.call('account.consumeResetCredit', { kind: 'claude', ...request })).error?.code,
    ).toBe(-32602);
    expect(
      (
        await client.call('account.consumeResetCredit', {
          kind: 'chatgpt',
          id: 'chatgpt-ffff',
          ...request,
        })
      ).error?.code,
    ).toBe(-32602);
  });

  it('合并同一账号的并发兑换，旧客户端重发时返回回执，拒绝过期的数量确认', async () => {
    const adapter = new AccountAdapter();
    adapter.accounts.set({
      kind: 'chatgpt',
      status: 'signed_in',
      email: 'me@example.com',
      resetCredits: { availableCount: 2 },
    });
    let entered = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = () => {};
    const proceed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const consumed: AccountResetCreditRequest[] = [];
    adapter.accounts.consumeResetCredit = async (_kind, request) => {
      consumed.push(request);
      entered();
      await proceed;
      return { account: adapter.accounts.state, outcome: 'reset' };
    };
    const { connect } = await start(adapter);
    const a = (await connect()).client;
    const b = (await connect()).client;
    const { account } = await a.request('account.get', { kind: 'chatgpt' });
    const request = {
      kind: 'chatgpt' as const,
      expectedAvailableCount: 2,
      expectedCreditRevision: account.resetCredits?.revision,
    };
    const legacy = { ...request, idempotencyKey: '5e29ff5a-0a10-4cc8-8db0-c375d56b4045' };
    const first = a.request('account.consumeResetCredit', request);
    await started;
    const second = b.request('account.consumeResetCredit', legacy);
    try {
      expect(
        (await b.request('account.get', { kind: 'chatgpt' })).account.pendingResetCredit,
      ).toBeDefined();
    } finally {
      release();
    }
    expect((await Promise.all([first, second])).map(({ outcome }) => outcome)).toEqual([
      'reset',
      'reset',
    ]);
    expect(consumed).toHaveLength(1);
    expect(consumed[0]?.idempotencyKey).not.toBe(legacy.idempotencyKey);
    expect((await b.request('account.consumeResetCredit', legacy)).outcome).toBe('reset');
    expect(
      (await a.request('account.get', { kind: 'chatgpt' })).account.resetCredits?.availableCount,
    ).toBe(2);
    expect((await a.call('account.consumeResetCredit', request)).error?.code).toBe(-32602);
    expect(consumed).toHaveLength(1);
  });

  it('同一账号的登出等兑换完成后才改变凭据', async () => {
    const adapter = new AccountAdapter();
    adapter.accounts.set({
      kind: 'chatgpt',
      status: 'signed_in',
      email: 'me@example.com',
      resetCredits: { availableCount: 1 },
    });
    let release = () => {};
    const proceed = new Promise<void>((resolve) => {
      release = resolve;
    });
    adapter.accounts.consumeResetCredit = async () => {
      await proceed;
      return { account: adapter.accounts.state, outcome: 'reset' };
    };
    const { connect } = await start(adapter);
    const a = (await connect()).client;
    const b = (await connect()).client;
    const ref = { kind: 'chatgpt' as const };
    await a.request('account.get', ref);
    const redemption = a.request('account.consumeResetCredit', {
      ...ref,
      expectedAvailableCount: 1,
    });
    try {
      await vi.waitFor(() => {
        expect(a.notifications('account.updated').at(-1)?.account.pendingResetCredit).toBeDefined();
      });
      const logout = b.request('account.logout', ref);
      expect((await b.request('account.get', ref)).account.status).toBe('signed_in');
      release();
      expect((await redemption).account.status).toBe('signed_in');
      expect((await logout).account.status).toBe('signed_out');
    } finally {
      release();
      await redemption.catch(() => undefined);
    }
  });

  it('Host 重启后仍可确认结果未知的兑换，即使可用卡已变化', async () => {
    const home = join(tempDir(), 'reset-credit-restart');
    const account: AccountState = {
      kind: 'chatgpt',
      status: 'signed_in',
      email: 'me@example.com',
      resetCredits: {
        availableCount: 1,
        credits: [{ id: 'first', resetType: 'codexRateLimits', status: 'available' }],
      },
    };
    const firstAdapter = new AccountAdapter();
    firstAdapter.accounts.set(account);
    const consumed: AccountResetCreditRequest[] = [];
    firstAdapter.accounts.consumeResetCredit = async (_kind, request) => {
      consumed.push(request);
      throw new Error('redemption response lost');
    };
    const firstHost = await start(firstAdapter, home);
    const a = (await firstHost.connect()).client;
    const signedIn = (await a.request('account.get', { kind: 'chatgpt' })).account;
    const request = {
      kind: 'chatgpt' as const,
      expectedAccountIdentity: signedIn.resetCreditIdentity,
      creditId: 'first',
    };
    expect((await a.call('account.consumeResetCredit', request)).error?.message).toBe(
      'redemption response lost',
    );
    const { pendingResetCredit } = (await a.request('account.get', { kind: 'chatgpt' })).account;
    expect(pendingResetCredit).toMatchObject({ creditId: 'first', attemptId: expect.any(Number) });
    a.ws.terminate();
    await firstHost.host.shutdown();
    running.splice(running.indexOf(firstHost.host), 1);

    const newAdapter = new AccountAdapter();
    const nextAccount: AccountState = {
      ...account,
      resetCredits: {
        availableCount: 1,
        credits: [{ id: 'second', resetType: 'codexRateLimits', status: 'available' }],
      },
    };
    newAdapter.accounts.set({ ...nextAccount, email: 'other@example.com' });
    newAdapter.accounts.consumeResetCredit = async (_kind, input) => {
      consumed.push(input);
      return { account: newAdapter.accounts.state, outcome: 'alreadyRedeemed' };
    };
    const b = (await (await start(newAdapter, home)).connect()).client;
    const retry = { kind: 'chatgpt' as const, pendingAttemptId: pendingResetCredit?.attemptId };
    expect(
      (await b.request('account.get', { kind: 'chatgpt' })).account.pendingResetCredit,
    ).toBeUndefined();
    expect((await b.call('account.consumeResetCredit', retry)).error?.code).toBe(-32602);
    newAdapter.accounts.set(nextAccount);
    expect(
      (await b.request('account.get', { kind: 'chatgpt' })).account.pendingResetCredit,
    ).toEqual(pendingResetCredit);
    expect(
      (await b.call('account.consumeResetCredit', { kind: 'chatgpt', creditId: 'second' })).error
        ?.code,
    ).toBe(-32602);
    const result = await b.request('account.consumeResetCredit', retry);
    expect(result.outcome).toBe('alreadyRedeemed');
    expect(result.account.pendingResetCredit).toBeUndefined();
    expect(result.account.resetCredits).toMatchObject({
      availableCount: 1,
      credits: nextAccount.resetCredits?.credits,
    });
    expect((await b.request('account.consumeResetCredit', retry)).outcome).toBe('alreadyRedeemed');
    expect(consumed).toEqual([expect.objectContaining({ creditId: 'first' }), consumed[0]]);
  });

  it('兑换后的第一次额度读取未刷新时继续读取并推送', async () => {
    const adapter = new AccountAdapter();
    adapter.accounts.set({
      kind: 'chatgpt',
      status: 'signed_in',
      email: 'me@example.com',
      resetCredits: { availableCount: 1 },
      rateLimits: { primary: { usedPercent: 99 } },
    });
    adapter.accounts.consumeResetCredit = async () => {
      adapter.accounts.state = { ...adapter.accounts.state, resetCredits: { availableCount: 0 } };
      delete adapter.accounts.state.rateLimits;
      return { account: adapter.accounts.state, outcome: 'reset' };
    };
    const { connect } = await start(adapter);
    const a = (await connect()).client;
    const b = (await connect()).client;
    await b.request('account.get', { kind: 'chatgpt' });
    const result = await a.request('account.consumeResetCredit', {
      kind: 'chatgpt',
      expectedAvailableCount: 1,
    });
    expect(result.account.rateLimits).toBeUndefined();
    adapter.accounts.state = {
      ...adapter.accounts.state,
      rateLimits: { primary: { usedPercent: 0 } },
    };
    await vi.waitFor(
      () => {
        expect(
          b.notifications('account.updated').at(-1)?.account.rateLimits?.primary.usedPercent,
        ).toBe(0);
      },
      { timeout: 2_500 },
    );
  });

  it('窗口元数据暂缺时保留上次配置；上限下降时裁剪生效值并保留用户选择', () => {
    const saved = [
      {
        id: 'm',
        contextWindow: 800000,
        contextWindowSettings: { default: 500000, max: 872000, override: 800000 },
      },
    ];
    expect(mergeAccountModelSettings([{ id: 'm' }], saved)).toEqual(saved);
    expect(
      mergeAccountModelSettings(
        [
          {
            id: 'm',
            contextWindow: 272000,
            contextWindowSettings: { default: 272000, max: 272000 },
          },
        ],
        saved,
      )[0],
    ).toEqual({
      id: 'm',
      contextWindow: 272000,
      contextWindowSettings: { default: 272000, max: 272000, override: 800000 },
    });
  });
  it('ChatGPT 能力按引擎声明，ZUV 服务账号独立存在；不支持的 ChatGPT 账号保留 ENGINE_ERROR', async () => {
    const withAccounts = await start();
    expect((await withAccounts.connect()).hello.features).toEqual({
      themes: true,
      session_creation_identity: true,
      plugins: true,
      plugin_packages: true,
      plugin_preview: true,
      plugin_market: true,
      market_files: true,
      market_install: true,
      provider_model_discovery: true,
      rule_files: true,
      second_opinion: true,
      pending_messages: true,
      host_settings: true,
      sync_metadata: true,
      zuv_account: true,
      zuv_api_connection: true,
      cloud_sync: true,
      sync_workspace: true,
      sync_project_catalog: true,
      sync_project_conflicts: true,
      sync_memory_conflicts: true,
      sync_settings_conflicts: true,
      sync_session_conflicts: true,
      sync_bundles: true,
      sync_reset: true,
      sync_execution: true,
      sync_outbox_recovery: true,
      sync_recovery: true,
      sync_version_restore: true,
      sync_artifacts: true,
      subscription_sources: true,
      workspace_git: true,
      workspace_diff: true,
      workspace_tools: true,
      workspace_files: true,
      workspace_update: true,
      workspace_folders: true,
      multi_folder_changes: true,
      multi_folder_files: true,
      file_preview: true,
      office_preview: true,
      image_generation: true,
      session_rename: true,
      session_retro: true,
      session_archive: true,
      session_delete: true,
      worktree_archive: true,
      session_move: true,
      session_handoff: true,
      handoff_material: true,
      handoff_preview: true,
      subagent_cancel: true,
      subagent_activity: true,
      environments: true,
      environment_variables: true,
      approval_risk: true,
      approval_messages: true,
      fast_mode: true,
      session_worktree: true,
      provider_enabled: true,
      chat_sessions: true,
      memory: true,
      memory_anchors: true,
      episodes: true,
      context_search: true,
      chatgpt_account: true,
      subscription_context_window: true,
      session_configure: true,
      user_questions: true,
      question_timeout: true,
      verification: true,
      review_comments: true,
      review_findings: true,
      git_commit: true,
      process_output: true,
      ...(userTerminal && { user_terminal: true }),
      workspace_readiness: true,
      external_import: true,
      external_session_import: true,
      session_from_history: true,
      permission_modes: true,
      suggested_tasks: true,
      side_sessions: true,
      side_session_list: true,
      speech: true,
      mcp_oauth: true,
      permission_enforcement: true,
      session_list_push: true,
      files_read: true,
      prevent_sleep: true,
      idle_compaction: true,
      proactive_subagents: true,
      inbox: true,
      approval_timeout: true,
      notification_intents: true,
      remote_devices: true,
      remote_listener: true,
      remote_relay: true,
      remote_push: true,
      remote_web: true,
      usage_auto_continue: true,
      usage_limit_switch: true,
      usage_limit_routing: true,
      turn_retry: true,
      session_branches: true,
      session_rewind: true,
      session_rewind_history: true,
      session_composer_catalog: true,
      session_restart_continuation: true,
      engine_notices: true,
      git_workflow: true,
      user_files: true,
      session_search: true,
      agent_instructions: true,
      writing_style: true,
      approval_rules: true,
      tuning: true,
      lifecycle_hooks: true,
      session_undo: true,
      session_compact: true,
      session_review: true,
      session_goals: true,
      usage_stats: true,
      context_ledger: true,
      automations: true,
      channels: true,
      channel_schedules: true,
      channel_groups: true,
      channel_composer: true,
      channel_chat: true,
      channel_panel: true,
      channel_pause: true,
      channel_push: true,
      automation_conditions: true,
      user_images: true,
      plan_mode: true,
    });

    const plain = await start(new EchoAdapter());
    const { client, hello } = await plain.connect();
    expect(hello.features).toEqual({
      themes: true,
      session_creation_identity: true,
      plugins: true,
      plugin_packages: true,
      plugin_preview: true,
      plugin_market: true,
      market_files: true,
      market_install: true,
      provider_model_discovery: true,
      rule_files: true,
      second_opinion: true,
      pending_messages: true,
      host_settings: true,
      sync_metadata: true,
      zuv_account: true,
      zuv_api_connection: true,
      cloud_sync: true,
      sync_workspace: true,
      sync_project_catalog: true,
      sync_project_conflicts: true,
      sync_memory_conflicts: true,
      sync_settings_conflicts: true,
      sync_session_conflicts: true,
      sync_bundles: true,
      sync_reset: true,
      sync_execution: true,
      sync_outbox_recovery: true,
      sync_recovery: true,
      sync_version_restore: true,
      sync_artifacts: true,
      subscription_sources: true,
      workspace_git: true,
      workspace_diff: true,
      workspace_tools: true,
      workspace_files: true,
      workspace_update: true,
      workspace_folders: true,
      multi_folder_changes: true,
      multi_folder_files: true,
      file_preview: true,
      office_preview: true,
      image_generation: true,
      session_rename: true,
      session_retro: true,
      session_archive: true,
      session_delete: true,
      worktree_archive: true,
      session_move: true,
      session_handoff: true,
      handoff_material: true,
      handoff_preview: true,
      subagent_cancel: true,
      subagent_activity: true,
      environments: true,
      environment_variables: true,
      approval_risk: true,
      approval_messages: true,
      fast_mode: true,
      session_worktree: true,
      provider_enabled: true,
      chat_sessions: true,
      memory: true,
      memory_anchors: true,
      episodes: true,
      context_search: true,
      session_configure: true,
      user_questions: true,
      question_timeout: true,
      verification: true,
      review_comments: true,
      review_findings: true,
      git_commit: true,
      process_output: true,
      ...(userTerminal && { user_terminal: true }),
      workspace_readiness: true,
      external_import: true,
      external_session_import: true,
      session_from_history: true,
      permission_modes: true,
      suggested_tasks: true,
      side_sessions: true,
      side_session_list: true,
      speech: true,
      mcp_oauth: true,
      permission_enforcement: true,
      session_list_push: true,
      files_read: true,
      prevent_sleep: true,
      inbox: true,
      idle_compaction: true,
      proactive_subagents: true,
      approval_timeout: true,
      notification_intents: true,
      remote_devices: true,
      remote_listener: true,
      remote_relay: true,
      remote_push: true,
      remote_web: true,
      usage_auto_continue: true,
      usage_limit_switch: true,
      usage_limit_routing: true,
      turn_retry: true,
      session_branches: true,
      session_rewind: true,
      session_rewind_history: true,
      session_composer_catalog: true,
      session_restart_continuation: true,
      engine_notices: true,
      git_workflow: true,
      user_files: true,
      session_search: true,
      agent_instructions: true,
      writing_style: true,
      approval_rules: true,
      tuning: true,
      lifecycle_hooks: true,
      session_undo: true,
      session_compact: true,
      session_review: true,
      session_goals: true,
      usage_stats: true,
      context_ledger: true,
      automations: true,
      channels: true,
      channel_schedules: true,
      channel_groups: true,
      channel_composer: true,
      channel_chat: true,
      channel_panel: true,
      channel_pause: true,
      channel_push: true,
      automation_conditions: true,
      user_images: true,
      plan_mode: true,
    });
    const frame = await client.call('account.get', { kind: 'chatgpt' });
    expect(frame.error).toMatchObject({ code: -32041, data: { category: 'unknown' } });
    const upsert = await client.call('provider.upsert', {
      id: 'chatgpt',
      kind: 'chatgpt',
      displayName: 'ChatGPT',
      defaultModelId: 'gpt-6.1-sol',
    });
    expect(upsert.error).toMatchObject({ code: -32602 });
  });

  it('调过 account.* 的连接收到 account.updated，别的连接收不到；连接断开后不再发', async () => {
    const adapter = new AccountAdapter();
    const { connect } = await start(adapter);
    const watcher = (await connect()).client;
    const other = (await connect()).client;
    // 0.63.0 起 Host 给每个账号盖上账号 ID（首个账号等于种类）。
    expect(await watcher.request('account.get', { kind: 'chatgpt' })).toEqual({
      account: { kind: 'chatgpt', id: 'chatgpt', status: 'signed_out' },
    });
    const { account } = await watcher.request('account.login', {
      kind: 'chatgpt',
      method: 'browser',
    });
    expect(account).toMatchObject({ status: 'signing_in', login: { method: 'browser' } });
    await watcher.until(
      () => watcher.notifications('account.updated').find((p) => p.account.status === 'signing_in'),
      'signing_in 的通知',
    );
    adapter.accounts.signIn();
    await watcher.until(
      () => watcher.notifications('account.updated').find((p) => p.account.status === 'signed_in'),
      'signed_in 的通知',
    );
    expect(other.notifications('account.updated')).toEqual([]);
    expect(
      await watcher.request('account.cancelLogin', { kind: 'chatgpt', loginId: 'login-1' }),
    ).toEqual({ account: { kind: 'chatgpt', id: 'chatgpt', status: 'signed_out' } });
    expect(adapter.accounts.calls).toContain('cancel:login-1');
    expect((await watcher.request('account.logout', { kind: 'chatgpt' })).account.status).toBe(
      'signed_out',
    );
  });

  it('引擎失败（设备码连不上登录服务）回 ENGINE_ERROR，带原文', async () => {
    const { connect } = await start();
    const { client } = await connect();
    const frame = await client.call('account.login', { kind: 'chatgpt', method: 'device_code' });
    expect(frame.error).toMatchObject({
      code: -32041,
      data: { message: 'failed to request device code: offline' },
    });
  });

  it('同模型的账号覆盖互相隔离，Host 重启与目录刷新后仍保留', async () => {
    const makeAdapter = () => {
      const adapter = new AccountAdapter();
      adapter.accounts.models_ = {
        models: [
          {
            id: 'gpt-6.1-sol',
            contextWindow: 500000,
            contextWindowSettings: { default: 500000, max: 872000 },
          },
        ],
        defaultModelId: 'gpt-6.1-sol',
      };
      adapter.accounts.signIn();
      return adapter;
    };
    const router = () =>
      new EngineRouter([{ name: 'codex', adapter: makeAdapter(), kinds: ['chatgpt'] }], {
        accountEngines: { kinds: ['chatgpt'], create: () => makeAdapter() },
      });
    const home = join(tempDir(), 'home');
    const first = await start(router(), home);
    const { client } = await first.connect({
      provider_kind_chatgpt: true,
      subscription_accounts: true,
    });
    await client.request('account.get', { kind: 'chatgpt' });
    const { account } = await client.request('account.add', { kind: 'chatgpt' });
    const id = account.id as string;
    await client.request('account.get', { kind: 'chatgpt', id });
    await client.request('account.setModelContextWindow', {
      id,
      modelId: 'gpt-6.1-sol',
      contextWindow: 800000,
    });
    let providers = (await client.request('provider.list')).providers as ProviderProfile[];
    expect(providers.find((entry) => entry.id === 'chatgpt')?.models[0]?.contextWindow).toBe(
      500000,
    );
    expect(providers.find((entry) => entry.id === id)?.models[0]?.contextWindow).toBe(800000);
    await first.host.shutdown();
    running.splice(running.indexOf(first.host), 1);
    const second = await start(router(), home);
    const next = (
      await second.connect({ provider_kind_chatgpt: true, subscription_accounts: true })
    ).client;
    await next.request('account.get', { kind: 'chatgpt', id, refresh: true });
    providers = (await next.request('provider.list')).providers;
    expect(
      providers.find((entry) => entry.id === id)?.models[0]?.contextWindowSettings?.override,
    ).toBe(800000);
    expect(
      providers.find((entry) => entry.id === 'chatgpt')?.models[0]?.contextWindowSettings?.override,
    ).toBeUndefined();
  });

  it('按模型保存窗口、验证上限、刷新与默认模型变更保留覆盖，清除后回到默认', async () => {
    const adapter = new AccountAdapter();
    adapter.accounts.models_ = {
      models: [
        {
          id: 'gpt-6.1-sol',
          contextWindow: 500000,
          contextWindowSettings: { default: 500000, max: 872000 },
        },
        {
          id: 'gpt-6-astra',
          contextWindow: 500000,
          contextWindowSettings: { default: 500000, max: 872000 },
        },
        { id: 'unknown' },
      ],
      defaultModelId: 'gpt-6.1-sol',
    };
    const { connect } = await start(adapter);
    const { client } = await connect();
    await client.request('account.get', { kind: 'chatgpt' });
    adapter.accounts.signIn();
    await waitForProviders(client, 1);
    const setWindow = (modelId: string, contextWindow: number | null) =>
      client.request('account.setModelContextWindow', { id: 'chatgpt', modelId, contextWindow });
    const { provider } = await setWindow('gpt-6-astra', 872000);
    expect(provider.models[1]).toMatchObject({
      contextWindow: 872000,
      contextWindowSettings: { default: 500000, max: 872000, override: 872000 },
    });
    expect(provider.models[0]?.contextWindowSettings?.override).toBeUndefined();
    await expect(setWindow('gpt-6-astra', 872001)).rejects.toThrow();
    await expect(setWindow('unknown', 500000)).rejects.toThrow();
    await expect(
      client.request('account.setModelContextWindow', {
        id: 'missing',
        modelId: 'gpt-6-astra',
        contextWindow: 500000,
      }),
    ).rejects.toThrow();
    await client.request('provider.upsert', {
      id: 'chatgpt',
      kind: 'chatgpt',
      displayName: 'ChatGPT',
      defaultModelId: 'gpt-6-astra',
    });
    await client.request('account.get', { kind: 'chatgpt', refresh: true });
    const refreshed = (await client.request('provider.list')).providers[0];
    expect(refreshed?.models[1]?.contextWindowSettings?.override).toBe(872000);
    expect(adapter.applied.at(-1)?.[0]?.models[1]?.contextWindow).toBe(872000);
    const reset = await setWindow('gpt-6-astra', null);
    expect(reset.provider.models[1]).toMatchObject({ contextWindow: 500000 });
    expect(reset.provider.models[1]?.contextWindowSettings?.override).toBeUndefined();
  });

  it('登录成功后 Host 建 chatgpt Provider（模型与默认模型来自引擎），交给引擎；没有 provider_kind_chatgpt 的连接看不到它', async () => {
    const adapter = new AccountAdapter();
    const { connect } = await start(adapter);
    const { client } = await connect();
    await client.request('account.get', { kind: 'chatgpt' });
    adapter.accounts.signIn();
    const listed = await waitForProviders(client, 1);
    expect(listed[0]).toMatchObject({
      id: 'chatgpt',
      kind: 'chatgpt',
      displayName: 'ChatGPT',
      models: MODELS.models,
      defaultModelId: 'gpt-6.1-sol',
      hasSecret: false,
    });
    expect(adapter.applied.at(-1)?.map((p) => p.id)).toEqual(['chatgpt']);

    const old = (await connect({})).client;
    expect((await old.request('provider.list')).providers).toEqual([]);

    // 改默认模型：只能选引擎给的模型。
    const bad = await client.call('provider.upsert', {
      id: 'chatgpt',
      kind: 'chatgpt',
      displayName: 'ChatGPT',
      defaultModelId: 'gpt-4o',
    });
    expect(bad.error).toMatchObject({ code: -32602 });
    const { provider: updated, created } = await client.request('provider.upsert', {
      id: 'chatgpt',
      kind: 'chatgpt',
      displayName: '我的 ChatGPT',
      defaultModelId: 'gpt-6-astra',
    });
    expect(created).toBe(false);
    expect(updated).toMatchObject({ displayName: '我的 ChatGPT', defaultModelId: 'gpt-6-astra' });

    // 再次登录成功时刷新模型：默认模型还在就保留，不在了换成引擎的默认。
    adapter.accounts.models_ = {
      models: [{ id: 'gpt-7' }, { id: 'gpt-6-astra' }],
      defaultModelId: 'gpt-7',
    };
    adapter.accounts.set({ kind: 'chatgpt', status: 'signed_out' });
    adapter.accounts.signIn();
    const refreshed = await waitForProviders(
      client,
      1,
      (providers) => providers[0]?.models.length === 2 && providers[0].models[0].id === 'gpt-7',
    );
    expect(refreshed[0]).toMatchObject({
      displayName: '我的 ChatGPT',
      defaultModelId: 'gpt-6-astra',
    });
  });
});

// biome-ignore lint/suspicious/noExplicitAny: 测试只读 Provider 的字段。
async function waitForProviders(client: TestRpcClient, count: number, ok?: (p: any[]) => boolean) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const { providers } = await client.request('provider.list');
    if (providers.length === count && (ok === undefined || ok(providers))) return providers;
    if (Date.now() > deadline)
      throw new Error(`provider.list 没等到：${JSON.stringify(providers)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('托管运行体更新', () => {
  it('只在显式检查时查询，区分新版、已是最新和较旧版本；失败报原因，安装版本变化后不保留旧结果', async () => {
    const adapter = new AccountAdapter();
    const { accounts } = adapter;
    accounts.set({ kind: 'chatgpt', status: 'signed_out', installed: true, version: '1.2.3' });
    accounts.update = { currentVersion: '1.2.3', latestVersion: '1.3.0' };
    const { connect } = await start(adapter);
    const { client } = await connect();
    await client.request('account.get', { kind: 'chatgpt' });
    expect(accounts.calls).not.toContain('checkUpdate');
    const checked = await client.request('account.get', { kind: 'chatgpt', checkUpdate: true });
    expect(checked.account.runtimeUpdate).toEqual({ ...accounts.update, available: true });
    accounts.update.latestVersion = '1.2.3';
    expect(
      (await client.request('account.get', { kind: 'chatgpt', checkUpdate: true })).account
        .runtimeUpdate?.available,
    ).toBe(false);
    accounts.update.latestVersion = '1.0.0';
    expect(
      (await client.request('account.get', { kind: 'chatgpt', checkUpdate: true })).account
        .runtimeUpdate?.available,
    ).toBe(false);
    accounts.updateError = 'release server offline';
    const failed = await client.call('account.get', { kind: 'chatgpt', checkUpdate: true });
    expect(failed.error?.message).toContain('release server offline');
    accounts.set({ ...accounts.state, version: '1.3.0' });
    expect(
      (await client.request('account.get', { kind: 'chatgpt' })).account.runtimeUpdate,
    ).toBeUndefined();
  });
});
