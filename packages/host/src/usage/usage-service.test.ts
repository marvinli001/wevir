import { join } from 'node:path';
import type { UsageRecordedEvent } from '@wevir/runtime-adapter';
import { describe, expect, it, vi } from 'vitest';
import { seedSession, useStorages, useTempDir } from '../test-utils.js';
import { PricingStore } from './pricing.js';
import { costOf, UsageService } from './usage-service.js';

const API = {
  anthropic: {
    models: {
      'claude-opus-5-5': { cost: { input: 5, output: 25, cache_read: 0.5, cache_write: 6.25 } },
    },
  },
  openai: { models: { 'gpt-5.5': { cost: { input: 2, output: 10, cache_read: 0.2 } } } },
};

const HOUR = 3_600_000;
const T0 = 1_760_918_400_000;

function event(overrides: Partial<UsageRecordedEvent> = {}): UsageRecordedEvent {
  return {
    type: 'usage.recorded',
    engineSessionId: 'eng_1',
    requestId: 'req_1',
    inputTokens: 1_000,
    outputTokens: 500,
    cacheReadTokens: 10_000,
    cacheWriteTokens: 2_000,
    ...overrides,
  };
}

describe('UsageService', () => {
  const dir = useTempDir();
  const storages = useStorages();

  async function setup(options: { priced?: boolean } = {}) {
    const storage = storages.open(dir());
    for (const [id, kind, displayName] of [
      ['prv_claude', 'claude', 'Claude'],
      ['prv_chatgpt', 'chatgpt', 'ChatGPT'],
      ['chatgpt-abcd', 'chatgpt', 'Codex · 工作'],
      ['prv_zuv', 'openai-compatible', 'ZUV API'],
    ] as const) {
      storage.providers.insert({
        id,
        kind,
        displayName,
        models: [],
        defaultModelId: 'x',
        createdAt: '2026-10-20T00:00:00.000Z',
        updatedAt: '2026-10-20T00:00:00.000Z',
      });
    }
    const pricing = new PricingStore({
      file: join(dir(), 'pricing.json'),
      fetch: async () => new Response(JSON.stringify(API)),
      now: () => T0,
    });
    if (options.priced !== false) await pricing.refresh();
    let now = T0;
    const service = new UsageService({ storage, pricing, now: () => now });
    return { storage, service, pricing, at: (ms: number) => (now = ms) };
  }

  const claude = { sessionId: 'ses_1', providerId: 'prv_claude', modelId: 'claude-opus-5-5' };
  const chatgpt = { sessionId: 'ses_2', providerId: 'prv_chatgpt', modelId: 'gpt-5.5' };

  it('按 5 分钟与 1 小时两档计算 Claude 的缓存写入费用', async () => {
    const { service } = await setup();
    const costs = { cacheWrite: 0.01625 };
    service.record(claude, event({ cacheWrite1hTokens: 1_000 }));
    expect(service.records({ from: 0, to: T0 + 1 }).records[0]).toMatchObject({
      cost: costs,
      price: { cacheWrite: 8.125 },
      tokens: { cacheWrite: 2_000 },
    });
    expect(service.summary([0, T0 + 1], undefined).totals.cost).toBeCloseTo(0.03875);
  });

  it('记下请求：来源与显示名取自 Provider，模型缺省用会话的，重复的请求只记一次', async () => {
    const { service } = await setup();
    service.record(claude, event({ durationMs: 4_000, firstTokenMs: 900, reasoningTokens: 100 }));
    service.record(claude, event({ outputTokens: 9_999 }));
    service.record(chatgpt, event({ model: 'gpt-5.5-2026-04-01', durationMs: 7_200_000 }));
    const { records, total } = service.records({ from: 0, to: T0 + 1 });
    expect(total).toBe(2);
    expect(records[1]).toEqual({
      id: expect.any(String),
      precision: 'engine',
      at: T0,
      sessionId: 'ses_1',
      requestId: 'req_1',
      source: 'claude',
      providerId: 'prv_claude',
      providerName: 'Claude',
      model: 'claude-opus-5-5',
      tokens: { input: 1_000, output: 500, cacheRead: 10_000, cacheWrite: 2_000, reasoning: 100 },
      cost: costOf(
        { input: 1_000, output: 500, cacheRead: 10_000, cacheWrite: 2_000, reasoning: 100 },
        { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
      ),
      price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
      priceSource: 'anthropic',
      durationMs: 4_000,
      firstTokenMs: 900,
    });
    // 去掉日期找到 gpt-5.5；耗时超过一小时不记。
    expect(records[0]).toMatchObject({ model: 'gpt-5.5-2026-04-01', priceSource: 'openai' });
    expect(records[0]?.durationMs).toBeUndefined();
  });

  it('按任务合计子代理、第二意见、重试、压缩与辅助请求', async () => {
    const { storage, service } = await setup();
    seedSession(storage, 'ses_1');
    const root = storage.sessions.get('ses_1');
    if (root === undefined) throw new Error('missing task session fixture');
    storage.sessions.insert({
      ...root,
      id: 'ses_child',
      parentSessionId: root.id,
      engineSessionId: 'child',
    });
    storage.sessions.insert({
      ...root,
      id: 'ses_review',
      engineSessionId: 'review',
      origin: { kind: 'second_opinion', sessionId: root.id, opinionId: 'opn_fixture' },
    });
    const input = { ...claude, turnId: 'trn_task' };
    service.record(
      input,
      event({ requestId: 'agent', kind: 'agent', outcome: 'client_closed', usageReported: false }),
    );
    service.record(input, event({ requestId: 'retry', kind: 'agent' }));
    service.record(input, event({ requestId: 'retry', outputTokens: 9000 }));
    service.record(input, event({ requestId: 'compact', kind: 'compaction' }));
    service.record(claude, event({ requestId: 'title', kind: 'auxiliary' }));
    service.record(
      { ...claude, sessionId: 'ses_child' },
      event({ requestId: 'retry', kind: 'subagent' }),
    );
    service.record(
      { ...chatgpt, sessionId: 'ses_review' },
      event({ requestId: 'review', kind: 'agent' }),
    );
    service.record(chatgpt, event({ requestId: 'unrelated' }));
    const filter = { sessionId: 'ses_1' } as const;
    const { totals } = service.summary([0, T0 + 1], filter);
    expect(totals).toMatchObject({
      requests: 6,
      missingUsage: 1,
      unpriced: 1,
      subscriptionEstimate: true,
      tokens: { input: 5000, output: 2500 },
    });
    expect(totals).not.toHaveProperty('estimatedCost');
    const records = service.records({ from: 0, to: T0 + 1, filter });
    expect(records.total).toBe(totals.requests);
    expect(records.records.filter((record) => record.requestId === 'retry')).toHaveLength(2);
    expect(records.records.find((record) => record.outcome === 'client_closed')).not.toHaveProperty(
      'cost',
    );
    const project = { workspaceId: root.workspaceId as `ws_${string}` };
    expect(service.summary([0, T0 + 1], project).totals).toEqual(totals);
    const related = new Set([root.id, 'ses_child', 'ses_review']);
    expect(totals.tokens.output).toBe(
      storage.usage
        .range(0, T0 + 1)
        .filter((row) => related.has(row.sessionId) && row.usageReported !== false)
        .reduce((sum, row) => sum + row.outputTokens, 0),
    );
  });

  it('缺价时保留已知成本小计，省略完整估算', async () => {
    const { service } = await setup();
    service.record(claude, event());
    const priced = service.summary([0, T0 + 1], undefined).totals;
    expect(priced).toMatchObject({
      estimatedCost: priced.cost,
      missingUsage: 0,
      subscriptionEstimate: true,
    });
    service.record(chatgpt, event({ model: 'unknown-model' }));
    const unpriced = service.summary([0, T0 + 1], undefined).totals;
    expect(unpriced).toMatchObject({
      modelRequests: 2,
      cost: priced.cost,
      unpriced: 1,
      missingUsage: 0,
    });
    expect(unpriced).not.toHaveProperty('estimatedCost');
  });

  it('保存回合归属；回合外的记录没有回合', async () => {
    const { service, storage } = await setup();
    service.record({ ...claude, turnId: 'trn_1' }, event());
    service.record(claude, event({ requestId: 'outside' }));
    expect(storage.usage.range(0, T0 + 1).map((row) => row.turnId)).toEqual(['trn_1', undefined]);
  });

  it('回合查询分精度；缺失 usage 不估价，已知请求数仍保留', async () => {
    const { service } = await setup();
    service.record({ ...claude, turnId: 'trn_a' }, event({ origin: 'gateway', kind: 'agent' }));
    service.record({ ...claude, turnId: 'trn_a' }, event({ requestId: 'engine' }));
    service.record(
      { ...claude, turnId: 'trn_a' },
      event({ requestId: 'missing', origin: 'gateway', usageReported: false }),
    );
    const [turn] = service.turns(['ses_1']);
    expect(turn?.groups).toMatchObject([
      {
        precision: 'exact',
        requests: { total: 2, agent: 1, unknown: 1 },
        missingUsage: 1,
        tokens: { input: 1000 },
      },
      {
        precision: 'engine',
        requests: { total: 1 },
        missingUsage: 0,
        cost: { total: expect.any(Number) },
      },
    ]);
    expect(turn?.groups[0]?.cost).toBeUndefined();
    expect(
      service.records({ from: 0, to: T0 + 1 }).records.find((row) => row.requestId === 'missing')
        ?.cost,
    ).toBeUndefined();
  });

  it('summary 与 records 使用同一精度筛选；回合行不能冒充一次请求', async () => {
    const { service } = await setup();
    service.record(claude, event({ requestId: 'exact', origin: 'gateway' }));
    service.record(claude, event({ requestId: 'engine' }));
    service.record(claude, event({ requestId: 'cursor', granularity: 'turn' }));
    service.record(claude, event({ requestId: 'grok', granularity: 'turn', modelCalls: 4 }));
    expect(service.summary([0, T0 + 1], { precision: 'exact' }).totals).toMatchObject({
      requests: 1,
      modelRequests: 1,
      tokens: { input: 1000 },
    });
    expect(
      service
        .records({ from: 0, to: T0 + 1, filter: { precision: 'exact' } })
        .records.map((row) => row.requestId),
    ).toEqual(['exact']);
    expect(service.summary([0, T0 + 1], { precision: 'turn' }).totals).toMatchObject({
      requests: 2,
      modelRequests: 4,
    });
  });

  it('汇总、分桶和分组分别累计已知请求数和成本，缺失项按 0 计', async () => {
    const { service, at } = await setup();
    service.record(claude, event({ granularity: 'turn' }));
    service.record(chatgpt, event({ model: 'unknown-model' }));
    at(T0 + HOUR);
    service.record(claude, event({ requestId: 'next', granularity: 'turn', usageReported: false }));

    const all = service.summary([T0, T0 + HOUR, T0 + 2 * HOUR], undefined);
    const priced = { modelRequests: 0, cost: expect.closeTo(0.035) };
    const unpriced = { modelRequests: 1, cost: 0 };
    expect(all.totals).toMatchObject({ ...priced, modelRequests: 1, requests: 3, unpriced: 2 });
    expect(all.buckets).toMatchObject([
      { ...priced, modelRequests: 1 },
      { modelRequests: 0, cost: 0 },
    ]);
    expect(all.byProvider).toMatchObject([priced, unpriced]);
    expect(all.byModel).toMatchObject([priced, unpriced]);
  });

  it('成本：单价是每百万 token，没有缓存价时按输入价', () => {
    expect(
      costOf(
        { input: 1e6, output: 2e6, cacheRead: 1e6, cacheWrite: 1e6, reasoning: 0 },
        { input: 2, output: 10 },
      ),
    ).toEqual({ input: 2, output: 20, cacheRead: 2, cacheWrite: 2, total: 26 });
  });

  it('汇总按客户端的分桶聚合，来源列表保留时段内的全部来源', async () => {
    const { service, at } = await setup();
    at(T0 + 10);
    service.record(
      claude,
      event({ requestId: 'a', outputTokens: 400, durationMs: 2_000, firstTokenMs: 500 }),
    );
    at(T0 + HOUR + 10);
    service.record(claude, event({ requestId: 'b', outputTokens: 100, durationMs: 2_000 }));
    service.record(chatgpt, event({ requestId: 'c', model: 'unknown-model' }));
    at(T0 + 3 * HOUR);
    service.record(chatgpt, event({ requestId: 'late' }));

    const edges = [T0, T0 + HOUR, T0 + 2 * HOUR];
    const all = service.summary(edges, undefined);
    expect(all.totals.requests).toBe(3);
    expect(all.buckets.map((b) => b.requests)).toEqual([1, 2]);
    expect(all.totals.unpriced).toBe(1);
    expect(all.totals.tokens).toEqual({
      input: 3_000,
      output: 1_000,
      cacheRead: 30_000,
      cacheWrite: 6_000,
      reasoning: 0,
    });
    // 输出不到 200 的请求不算速度；首字照算。
    expect(all.totals.timing).toEqual({
      timedRequests: 1,
      outputTokens: 400,
      durationMs: 2_000,
      firstTokenCount: 1,
      firstTokenMs: 500,
    });
    expect(all.byProvider.map((p) => [p.providerName, p.requests])).toEqual([
      ['Claude', 2],
      ['ChatGPT', 1],
    ]);
    expect(all.byModel.map((m) => m.model)).toEqual(['claude-opus-5-5', 'unknown-model']);
    expect(all.options).toEqual({
      precisions: ['engine'],
      sources: ['chatgpt', 'claude'],
      providers: [
        { id: 'prv_chatgpt', name: 'ChatGPT', source: 'chatgpt' },
        { id: 'prv_claude', name: 'Claude', source: 'claude' },
      ],
      models: ['claude-opus-5-5', 'unknown-model'],
    });

    const filtered = service.summary(edges, { sources: ['chatgpt'], models: [] });
    expect(filtered.totals.requests).toBe(1);
    expect(filtered.totals.cost).toBe(0);
    expect(filtered.options.sources).toEqual(['chatgpt', 'claude']);
    expect(filtered.options.models).toEqual(['unknown-model']);
    expect(service.records({ from: T0, to: T0 + 2 * HOUR, filter: { sources: [] } }).total).toBe(3);
  });

  it('模型选项按账号和精度筛选，选中模型后仍可切换同范围的模型', async () => {
    const { service } = await setup();
    const work = { ...chatgpt, providerId: 'chatgpt-abcd', sessionId: 'ses_work' };
    const api = { providerId: 'prv_zuv', sessionId: 'ses_api', modelId: 'xai/grok-4.7' };
    service.record(chatgpt, event());
    service.record(work, event({ model: 'gpt-6.2-astra' }));
    service.record(work, event({ requestId: 'sol', model: 'gpt-6.2-sol' }));
    service.record(api, event({ origin: 'gateway' }));

    const edges = [T0, T0 + 1];
    const account = { providerIds: [work.providerId] };
    const workModels = ['gpt-6.2-astra', 'gpt-6.2-sol'];
    expect(service.summary(edges, account).options.models).toEqual(workModels);
    const selected = service.summary(edges, { ...account, models: ['gpt-6.2-sol'] });
    expect(selected.options.models).toEqual(workModels);
    expect(selected.byModel.map((row) => row.model)).toEqual(['gpt-6.2-sol']);
    expect(service.summary(edges, { ...account, precision: 'exact' }).options).toMatchObject({
      models: [],
      precisions: ['engine'],
    });
    expect(service.summary(edges, { precision: 'exact' }).options.models).toEqual([api.modelId]);
    expect(service.summary(edges, undefined).options.models).toEqual([
      chatgpt.modelId,
      ...workModels,
      api.modelId,
    ]);
  });

  it('分桶要严格升序且不超过上限', async () => {
    const { service } = await setup();
    expect(() => service.summary([2, 1], undefined)).toThrow(/ascending/);
    expect(() =>
      service.summary(
        Array.from({ length: 402 }, (_, i) => i),
        undefined,
      ),
    ).toThrow(/at most 400/);
  });

  it('没有价格表时都不估价；价格表取到后同样的记录有了成本', async () => {
    const { service, pricing } = await setup({ priced: false });
    service.record(claude, event());
    expect(service.summary([0, T0 + 1], undefined).totals).toMatchObject({ cost: 0, unpriced: 1 });
    await pricing.refresh();
    expect(service.summary([0, T0 + 1], undefined).totals.unpriced).toBe(0);
  });

  it('批量估价时只读一次连接地址，下一次查询使用改过的地址', async () => {
    const { storage, service, pricing } = await setup();
    const profile = {
      id: 'prv_api',
      kind: 'openai-compatible',
      displayName: 'API',
      models: [],
      baseURL: 'https://first.example',
      defaultModelId: 'gpt-5.5',
      createdAt: new Date(T0).toISOString(),
      updatedAt: new Date(T0).toISOString(),
    };
    storage.providers.insert(profile);
    const context = {
      sessionId: 'ses_api',
      providerId: profile.id,
      modelId: profile.defaultModelId,
    };
    service.record(context, event());
    service.record(context, event({ requestId: 'req_2' }));
    const profiles = vi.spyOn(storage.providers, 'get');
    const urls = vi.spyOn(storage.providers, 'baseURLs');
    const lookup = vi.spyOn(pricing, 'lookup');
    expect(service.summary([T0, T0 + 1], undefined).totals.requests).toBe(2);
    expect(urls).toHaveBeenCalledTimes(1);
    expect(lookup.mock.lastCall?.[1].baseURL).toBe(profile.baseURL);
    storage.providers.update({ ...profile, baseURL: 'https://second.example' });
    expect(service.records({ from: T0, to: T0 + 1 }).total).toBe(2);
    expect(urls).toHaveBeenCalledTimes(2);
    expect(lookup.mock.lastCall?.[1].baseURL).toBe('https://second.example');
    expect(profiles).not.toHaveBeenCalled();
  });

  it('新记录与价格表变化合并成最多每秒一次 usage.changed', async () => {
    vi.useFakeTimers();
    try {
      const { service } = await setup();
      const listener = vi.fn();
      service.watch(listener);
      service.record(claude, event({ requestId: 'x' }));
      service.record(claude, event({ requestId: 'y' }));
      service.pricingChanged();
      await vi.advanceTimersByTimeAsync(0);
      expect(listener).toHaveBeenCalledTimes(1);
      service.record(claude, event({ requestId: 'x' }));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(listener).toHaveBeenCalledTimes(1);
      service.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
