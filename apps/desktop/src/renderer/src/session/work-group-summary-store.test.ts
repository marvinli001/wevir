import type { WevirClient } from '@wevir/client-sdk';
import type { NotificationParams, SessionId } from '@wevir/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import type { ToolPart } from './tool-model';
import { summarySegment, WorkGroupSummaryStore } from './work-group-summary-store';

const sessionId: SessionId = 'ses_1';
const other: SessionId = 'ses_2';
const segment = { segmentKey: '0eab8a0a3380abf4', toolCallIds: ['a', 'b'] };

it('只选已结算且需要摘要的工具组', () => {
  const tool: ToolPart = {
    type: 'tool',
    key: 't:a',
    toolCallId: 'a',
    toolName: 'read',
    status: 'completed',
    input: {},
    display: { kind: 'read', paths: ['file'] },
    startedAt: '2026-11-01T00:00:00Z',
  };
  const reasoning = { type: 'reasoning', key: 'r', text: '修复登录', state: 'done' } as const;
  expect(summarySegment([reasoning])).toBeUndefined();
  expect(summarySegment([tool])).toBeUndefined();
  expect(summarySegment([tool, { ...tool, status: 'running' }])).toBeUndefined();
  expect(summarySegment([tool, reasoning, { ...tool, toolCallId: 'b' }])).toEqual({
    toolCallIds: ['a', 'b'],
    thinking: '修复登录',
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it('40ms 按会话合并，12 条分批，取消未发送的请求，通知只更新匹配的订阅', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async () => ({ summaries: {}, pending: [] }));
  let notify: ((update: NotificationParams<'session.workGroupSummaryUpdated'>) => void) | undefined;
  const store = new WorkGroupSummaryStore({
    request: request as unknown as WevirClient['request'],
    onWorkGroupSummaryUpdated(listener) {
      notify = listener;
      return () => {
        notify = undefined;
      };
    },
  });
  const received = vi.fn();
  const unrelated = vi.fn();
  store.watch(sessionId, segment, received);
  store.watch(sessionId, segment, vi.fn());
  store.watch(other, segment, unrelated);
  for (let i = 0; i < 12; i++)
    store.watch(sessionId, { ...segment, segmentKey: String(i).padStart(16, '0') }, unrelated);
  store.watch(other, { ...segment, segmentKey: 'abc' }, unrelated)();
  await vi.advanceTimersByTimeAsync(39);
  expect(request).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenCalledWith('session.workGroupSummaries', {
    sessionId: other,
    segments: [segment],
    generate: true,
  });
  store.watch(sessionId, segment, vi.fn());
  await vi.advanceTimersByTimeAsync(50);
  notify?.({ sessionId, segmentKey: segment.segmentKey, summary: '修复登录令牌过期问题' });
  expect(received).toHaveBeenCalledWith('修复登录令牌过期问题');
  expect(unrelated).not.toHaveBeenCalled();
  store.watch(sessionId, segment, received);
  expect(received).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(50);
  expect(request).toHaveBeenCalledTimes(3);
});
