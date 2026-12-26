import { workGroupKey } from '@wevir/protocol';
import type { TitleRequest } from '@wevir/runtime-adapter';
import { afterEach, expect, it, vi } from 'vitest';
import { createStore, ev, SES, TURN, useStorages, useTempDir } from './test-utils.js';
import {
  loadWorkGroupInstructions,
  parseWorkGroupSummary,
  WorkGroupSummaries,
} from './work-group-summary.js';

const dir = useTempDir();
const storages = useStorages();
const summary = '排查登录令牌过期问题';
const result = JSON.stringify({ summary });

function setup() {
  const storage = storages.open(dir());
  const events = createStore(storage);
  let enabled = true;
  const service = new WorkGroupSummaries(
    storage,
    events,
    loadWorkGroupInstructions(),
    () => enabled,
  );
  return {
    events,
    service,
    disable: () => {
      enabled = false;
    },
  };
}

async function segment(...toolCallIds: string[]) {
  return { toolCallIds, segmentKey: await workGroupKey(toolCallIds) };
}

afterEach(() => {
  vi.useRealTimers();
});

it('过滤未完成、单文件、重复、伪造键，脱敏后不包含工具输出或无关输入', async () => {
  const { events, service, disable } = setup();
  const serviceUpdate = vi.fn();
  service.watch(serviceUpdate);
  const secret = `sk-${'x'.repeat(28)}`;
  const read = ev.toolStarted('read');
  read.payload.display = { kind: 'read', paths: ['a'] };
  events.appendMany(SES, [
    read,
    ev.toolFinished('read', 'completed'),
    ev.toolStarted('active'),
    ev.toolStarted('cmd', { command: secret, body: 'private' }),
    {
      type: 'tool.updated',
      source: 'engine',
      payload: { toolCallId: 'cmd', turnId: TURN, display: { kind: 'shell', summary: secret } },
    },
    ev.toolFinished('cmd', 'failed', 'private'),
  ]);
  const cmd = { ...(await segment('cmd')), thinking: secret };
  const segments = [
    await segment('read'),
    await segment('active'),
    await segment('read', 'read'),
    { ...cmd, segmentKey: 'a'.repeat(16) },
    cmd,
  ];
  const query = { sessionId: SES, segments, generate: true };
  const generate = vi.fn(async (_request: TitleRequest) => result);
  expect((await service.read({ ...query, generate: false }, generate)).pending).toEqual([]);
  expect((await service.read(query, generate)).pending).toEqual([cmd.segmentKey]);
  expect(generate).toHaveBeenCalledTimes(1);
  const input = generate.mock.calls[0]?.[0].input ?? '';
  expect(input).not.toContain(secret);
  expect(input).not.toContain('private');
  expect(JSON.parse(input)).toMatchObject({
    thinking: '[REDACTED]',
    tools: [{ failed: true, summary: '[REDACTED]', params: { command: '[REDACTED]' } }],
  });
  await vi.waitFor(() => expect(serviceUpdate).toHaveBeenCalledTimes(1));
  disable();
  expect(
    (await service.read({ ...query, segments: [cmd, await segment('read', 'cmd')] }, generate))
      .summaries,
  ).toEqual({ [cmd.segmentKey]: summary });
  expect(generate).toHaveBeenCalledTimes(1);
});

it('校验整个组，最多 24 个操作、6000 字节', async () => {
  const { events, service } = setup();
  const ids = Array.from({ length: 30 }, (_, i) => String(i));
  for (const id of ids)
    events.appendMany(SES, [
      ev.toolStarted(id, { query: '读'.repeat(180) }),
      ev.toolFinished(id, 'completed'),
    ]);
  const generate = vi.fn(async (_request: TitleRequest) => result);
  await service.read(
    { sessionId: SES, segments: [await segment(...ids)], generate: true },
    generate,
  );
  const input = generate.mock.calls[0]?.[0].input ?? '';
  expect(Buffer.byteLength(input)).toBeLessThanOrEqual(6000);
  expect(JSON.parse(input).tools.length).toBeLessThanOrEqual(24);
});

it('并发 2、排队 64，重复请求共享，超时释放，三次失败熔断，单键冷却十分钟', async () => {
  vi.useFakeTimers();
  const { events, service } = setup();
  const segments = await Promise.all(
    Array.from({ length: 68 }, (_, i) => {
      events.appendMany(SES, [ev.toolStarted(String(i)), ev.toolFinished(String(i), 'completed')]);
      return segment(String(i));
    }),
  );
  const generate = vi.fn(() => new Promise<string>(() => {}));
  const ask = (start: number, end: number) =>
    service.read(
      { sessionId: SES, generate: true, segments: segments.slice(start, end) },
      generate,
    );
  await ask(0, 2);
  await ask(0, 2);
  for (let i = 2; i < 62; i += 12) await ask(i, i + 12);
  expect((await ask(62, 68)).pending.length).toBe(4);
  expect(generate).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(25000);
  expect(generate).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(25000);
  expect((await ask(66, 67)).pending).toEqual([]);
  await vi.advanceTimersByTimeAsync(300000);
  expect((await ask(0, 1)).pending).toEqual([]);
  expect((await ask(66, 67)).pending.length).toBe(1);
  await vi.advanceTimersByTimeAsync(300000);
  expect((await ask(0, 1)).pending.length).toBe(1);
  service.close();
});

it('只保留具体的单行短摘要', () => {
  expect(loadWorkGroupInstructions()).not.toMatch(/<!--|\{\{/);
  expect(parseWorkGroupSummary(result)).toBe(summary);
  expect(parseWorkGroupSummary('{"summary":"Check login token expiry."}')).toBe(
    'Check login token expiry',
  );
  for (const text of [
    '调用工具执行其他步骤',
    'Ran tools to edit files',
    '<b>Login</b>',
    'a'.repeat(121),
    '检查登录\n令牌过期问题',
    '`检查登录令牌过期问题`',
  ]) {
    expect(parseWorkGroupSummary(JSON.stringify({ summary: text }))).toBeUndefined();
  }
  expect(parseWorkGroupSummary('invalid')).toBeUndefined();
});
