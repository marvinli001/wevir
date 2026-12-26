import type {
  ApprovalRequest,
  Session,
  TurnId,
  WevirEvent,
  WevirEventOf,
  WevirEventPayload,
  WevirEventType,
} from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import {
  type ChatPart,
  projectTranscript,
  TranscriptProjection,
  userContentText,
} from './projection.js';
import { applySessionEvent, applySubagentEvent } from './session-state.js';
import { identity, SES } from './test-utils.js';

const TURN: TurnId = 'trn_01JA2B3C4D5E6F7G8H9JKMNPQR';
const TURN2: TurnId = 'trn_01JA2B3C4D5E6F7G8H9JKMNPQS';
const STREAM = 'stm_01JA2B3C4D5E6F7G8H9JKMNPQR' as const;
const STREAM2 = 'stm_01JA2B3C4D5E6F7G8H9JKMNPQS' as const;
const APPROVAL = 'apr_01JA2B3C4D5E6F7G8H9JKMNPQR' as const;

/** 按调用顺序分配 seq 的事件构造器。 */
function events() {
  let seq = 0;
  const list: WevirEvent[] = [];
  const add = <T extends WevirEventType>(
    type: T,
    payload: WevirEventPayload<T>,
  ): WevirEventOf<T> => {
    seq += 1;
    const event = {
      seq,
      sessionId: SES,
      ts: new Date(Date.UTC(2026, 9, 13, 8, 0, 0, seq)).toISOString(),
      type,
      source: 'host',
      payload,
    } as WevirEventOf<T>;
    list.push(event);
    return event;
  };
  const turn = (turnId = TURN, text = '你好') => {
    add('user.message', { turnId, content: [{ type: 'text', text }], sentBy: identity });
    add('turn.started', { turnId });
    add('session.state_changed', { from: 'idle', to: 'running', reason: 'turn_started' });
  };
  add('session.created', {
    workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR',
    cwd: '/tmp/w',
    providerId: 'deepseek-official',
    modelId: 'deepseek-chat',
  });
  return { list, add, turn };
}

function assistantParts(events: WevirEvent[], options = {}): ChatPart[] {
  const message = projectTranscript(events, options).messages.find((m) => m.role === 'assistant');
  return [...(message?.parts ?? [])];
}

it('引擎段在流式更新时保持引用；旧回合补写仍归原段，重置后重放一致', () => {
  const e = events();
  e.turn();
  const projection = new TranscriptProjection();
  for (const event of e.list) projection.apply(event);
  const before = projection.snapshot();
  const handoff = e.add('session.handoff', {
    from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'one' },
    to: { providerId: 'claude', modelId: 'sonnet', engineSessionId: 'two' },
    resumed: false,
    strategy: 'full_thread_summary',
    items: 0,
    omittedItems: 0,
  });
  projection.apply(handoff);
  const switched = projection.snapshot();
  expect(before.engineSegments).toHaveLength(1);
  expect(switched.engineSegments).toHaveLength(2);
  projection.apply(
    e.add('assistant.message', { turnId: TURN, messageId: 'late', text: 'late', replaces: [] }),
  );
  const late = projection.snapshot();
  expect(late.engineSegments).toBe(switched.engineSegments);
  expect(late.messages.find((message) => message.role === 'assistant')).toMatchObject({
    engine: { segment: 0, providerId: 'deepseek-official', modelId: 'deepseek-chat' },
  });
  projection.reset();
  expect(projection.snapshot().engineSegments).toEqual([]);
  for (const event of e.list) projection.apply(event);
  expect(projection.snapshot()).toEqual(late);
});

function approval(toolCallId: string): ApprovalRequest {
  return {
    id: APPROVAL,
    sessionId: SES,
    turnId: TURN,
    toolCallId,
    options: [
      { optionId: 'allow', label: 'Allow once', kind: 'allow_once', category: 'allow' },
      { optionId: 'reject', label: 'Reject', kind: 'reject_once', category: 'reject' },
    ],
    detail: null,
    status: 'pending',
    createdAt: '2026-10-13T08:00:00.100Z',
  };
}

describe('TranscriptProjection：增量与已提交消息（domain-model §6.3）', () => {
  it('rebuilds late source prefixes in their own order while preserving local sequence references', () => {
    const e = events();
    e.add('session.read_only', { reason: 'synchronized', message: 'Synced history' });
    e.turn(TURN, 'Synthetic earlier input');
    e.add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: 'Synthetic earlier',
    });
    e.add('assistant.message', {
      turnId: TURN,
      messageId: 'earlier',
      text: 'Synthetic earlier final',
      replaces: [{ streamId: STREAM, blockIndex: 0 }],
    });
    e.add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 1 });
    e.turn(TURN2, 'Synthetic later input');
    e.add('assistant.message', {
      turnId: TURN2,
      messageId: 'later',
      text: 'Synthetic later final',
      replaces: [],
    });
    e.add('turn.finished', { turnId: TURN2, outcome: 'completed', durationMs: 1 });
    const original = e.list.slice(2);
    const split = original.findIndex(
      (event) => event.type === 'assistant.message' && event.payload.turnId === TURN,
    );
    const arrival = [...original.slice(split), ...original.slice(0, split)];
    const source = {
      vaultId: 'vault_synthetic',
      hostId: 'host_synthetic',
      deviceId: 'device_synthetic',
      sessionId: SES,
      streamId: 'source_stream',
    };
    const projection = new TranscriptProjection();
    projection.apply(e.list[0] as WevirEvent);
    projection.apply(e.list[1] as WevirEvent);
    const records = arrival.map((event, index) => ({
      ...event,
      seq: index + 3,
      ts: new Date(Date.UTC(2026, 10, 13, 0, 0, index)).toISOString(),
      syncOrigin: { ...source, seq: String(event.seq) },
    }));
    for (const event of records) {
      projection.apply(event);
      projection.snapshot();
    }
    const snapshot = projection.snapshot();
    const users = snapshot.messages.filter((message) => message.role === 'user');
    expect(users.map((message) => message.turnId)).toEqual([TURN, TURN2]);
    expect(users.map((message) => message.seqRange[0])).toEqual([
      records.find((event) => event.type === 'user.message' && event.payload.turnId === TURN)?.seq,
      records.find((event) => event.type === 'user.message' && event.payload.turnId === TURN2)?.seq,
    ]);
    expect(
      snapshot.messages
        .filter((message) => message.role === 'assistant')
        .flatMap((message) => message.parts)
        .filter((part) => part.type === 'text')
        .map((part) => part.text),
    ).toEqual(['Synthetic earlier final', 'Synthetic later final']);
    for (const event of records) {
      if (!['user.message', 'assistant.delta', 'assistant.message'].includes(event.type)) continue;
      const turnId = (event.payload as { turnId: TurnId }).turnId;
      const role = event.type === 'user.message' ? 'user' : 'assistant';
      const target = snapshot.messages.find(
        (message) => message.role === role && message.turnId === turnId,
      );
      expect(snapshot.sourceEventMessages?.get(event.seq)).toBe(target?.id);
    }
    expect(projection.lastSeq).toBe(records.length + 2);
    expect(snapshot).toMatchObject({
      state: 'closed',
      readOnly: { reason: 'synchronized' },
      pendingApprovals: [],
    });
    const stable = projection.snapshot();
    expect(stable).toBe(snapshot);
    const last = records.at(-1);
    if (!last) throw new Error('missing synthetic source event');
    expect(() =>
      projection.apply({
        ...last,
        seq: records.length + 3,
        syncOrigin: { ...source, streamId: 'parallel_stream', seq: '1' },
      }),
    ).toThrow('multiple source streams');
    expect(projection.lastSeq).toBe(records.length + 2);
    expect(projection.snapshot()).toBe(stable);
    projection.reset();
    expect(projection.snapshot().messages).toEqual([]);
  });

  it('keeps synchronized source history inert across historical resumes, approvals and UI requests', () => {
    const { list, add, turn } = events();
    add('session.read_only', { reason: 'synchronized', message: 'Synced history' });
    add('session.resumed', {});
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'call_1',
      toolName: 'shell',
      display: { kind: 'shell' },
      input: {},
    });
    add('approval.requested', { approval: approval('call_1') });
    add('session.state_changed', {
      from: 'running',
      to: 'awaiting_approval',
      reason: 'approval_requested',
    });
    add('ui.show', { target: { kind: 'changes' } });
    const transcript = projectTranscript(list);
    expect(transcript).toMatchObject({
      state: 'closed',
      readOnly: { reason: 'synchronized' },
      pendingApprovals: [],
      pendingQuestions: [],
      pendingMessages: [],
      railCards: [],
    });
    expect(transcript.approvals.get(APPROVAL)?.status).toBe('pending');
    expect(transcript.activeTurnId).toBeUndefined();
    expect(transcript.uiShow).toBeUndefined();
    const source: Session = {
      id: SES,
      workspaceId: 'ws_synthetic',
      cwd: '/synthetic/local',
      engine: { kind: 'sync', sessionId: 'synthetic' },
      providerId: 'synthetic',
      modelId: 'synthetic',
      title: 'Synthetic',
      titleSource: 'user',
      state: 'closed',
      readOnly: {
        reason: 'synchronized',
        message: 'Synced history',
        since: '2026-11-13T00:00:00.000Z',
      },
      createdAt: '2026-11-13T00:00:00.000Z',
      updatedAt: '2026-11-13T00:00:00.000Z',
      lastSeq: 0,
      origin: {
        kind: 'synced',
        vaultId: 'vault_synthetic',
        hostId: 'host_synthetic',
        sessionId: SES,
      },
    };
    const live = list.reduce(applySessionEvent, source);
    expect(live).toMatchObject({
      state: 'closed',
      readOnly: source.readOnly,
      engine: source.engine,
      cwd: source.cwd,
    });
    expect(live.activeTurn).toBeUndefined();
  });
  it('模型、档位与速度的变更在时间线留一行，权限变更与重复配置不留行', () => {
    const { list, add } = events();
    add('session.configured', { modelId: 'deepseek-chat', permissionMode: 'full_access' });
    expect(projectTranscript(list).messages).toEqual([]);
    const changed = add('session.configured', {
      modelId: 'deepseek-v4-pro',
      reasoningEffort: 'high',
      fast: true,
    });
    add('session.configured', {
      modelId: 'deepseek-v4-pro',
      reasoningEffort: 'high',
      fast: true,
      permissionMode: 'on_request',
    });
    add('session.configured', { modelId: 'deepseek-v4-pro' });
    add('session.configured', { modelId: 'deepseek-v4-pro', fast: false });
    const transcript = projectTranscript(list);
    expect(transcript.messages).toHaveLength(2);
    expect(transcript.messages[0]).toMatchObject({
      role: 'system',
      id: `system:${changed.seq}`,
      parts: [
        {
          type: 'notice',
          notice: {
            kind: 'configured',
            from: { providerId: 'deepseek-official', modelId: 'deepseek-chat' },
            to: {
              providerId: 'deepseek-official',
              modelId: 'deepseek-v4-pro',
              reasoningEffort: 'high',
              fast: true,
            },
          },
        },
      ],
    });
    expect(transcript.messages[1]?.parts).toMatchObject([
      {
        notice: {
          kind: 'configured',
          from: { reasoningEffort: 'high', fast: true },
          to: { reasoningEffort: undefined, fast: undefined },
        },
      },
    ]);
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    expect(projection.snapshot()).toEqual(transcript);
    projection.reset();
    for (const event of list) projection.apply(event);
    expect(projection.snapshot()).toEqual(transcript);
  });

  it('回合中的速度切换留在后续输出与插话之前，空闲时仍独立显示', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.message', { turnId: TURN, messageId: 'before', text: '切换前', replaces: [] });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot();
    for (const fast of [true, false, true]) {
      projection.apply(add('session.configured', { modelId: 'deepseek-chat', fast }));
      const live = projection.snapshot();
      expect(live.messages).toHaveLength(2);
      expect(live.messages[1]?.parts.at(-1)).toMatchObject({
        type: 'notice',
        notice: { kind: 'configured', to: { fast } },
      });
    }
    expect(before.messages[1]?.parts).toHaveLength(1);
    projection.apply(
      add('assistant.message', { turnId: TURN, messageId: 'after', text: '切换后', replaces: [] }),
    );
    projection.apply(
      add('user.steered', {
        turnId: TURN,
        pendingId: 'pnd_01JA2B3C4D5E6F7G8H9JKMNPQR',
        content: [{ type: 'text', text: '是卡住了吗？' }],
        sentBy: identity,
      }),
    );
    projection.apply(
      add('assistant.message', {
        turnId: TURN,
        messageId: 'reply',
        text: '没有卡住。',
        replaces: [],
      }),
    );
    projection.apply(add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 100 }));
    projection.apply(add('session.configured', { modelId: 'deepseek-chat', fast: false }));
    const transcript = projection.snapshot();
    expect(transcript.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'system',
    ]);
    expect(transcript.messages[1]?.parts).toMatchObject([
      { type: 'text', text: '切换前' },
      { type: 'notice', notice: { to: { fast: true } } },
      { type: 'notice', notice: { to: { fast: false } } },
      { type: 'notice', notice: { to: { fast: true } } },
      { type: 'text', text: '切换后' },
    ]);
    expect(transcript.messages[2]?.parts).toMatchObject([{ text: '是卡住了吗？' }]);
    expect(transcript.messages[3]?.parts).toMatchObject([{ text: '没有卡住。' }]);
    expect(transcript.messages[4]?.parts).toMatchObject([
      { type: 'notice', notice: { to: { fast: false } } },
    ]);
    expect(projectTranscript(list)).toEqual(transcript);
    projection.reset();
    for (const event of list) projection.apply(event);
    expect(projection.snapshot()).toEqual(transcript);
  });

  it('接力更新配置基线，之后相同的配置与只改思考强度都不标记', () => {
    const { list, add } = events();
    add('session.handoff', {
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'a' },
      to: { providerId: 'claude', modelId: 'opus', engineSessionId: 'b' },
      reasoningEffort: 'high',
      fast: true,
      resumed: false,
      strategy: 'full_thread_summary',
      items: 0,
      omittedItems: 0,
    });
    add('session.configured', { modelId: 'opus', reasoningEffort: 'high', fast: true });
    expect(projectTranscript(list).messages).toHaveLength(1);
    add('session.configured', { modelId: 'opus', reasoningEffort: 'low', fast: true });
    expect(projectTranscript(list).messages).toHaveLength(1);
    add('session.configured', { modelId: 'sonnet', reasoningEffort: 'low', fast: true });
    expect(projectTranscript(list).messages[1]?.parts).toMatchObject([
      {
        notice: {
          kind: 'configured',
          from: { providerId: 'claude', modelId: 'opus', reasoningEffort: 'low' },
          to: { providerId: 'claude', modelId: 'sonnet', reasoningEffort: 'low' },
        },
      },
    ]);
  });

  it('增量就地累加，已提交消息在原位置替换并沿用 key', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'reasoning',
      text: '想',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 1,
      kind: 'text',
      text: '你',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 1,
      kind: 'text',
      text: '好',
    });
    const streaming = assistantParts(list);
    expect(streaming).toMatchObject([
      { type: 'reasoning', text: '想', state: 'streaming' },
      { type: 'text', text: '你好', state: 'streaming' },
    ]);

    add('assistant.thought', {
      turnId: TURN,
      messageId: 'm1',
      text: '想一想',
      replaces: [{ streamId: STREAM, blockIndex: 0 }],
    });
    add('assistant.message', {
      turnId: TURN,
      messageId: 'm1',
      text: '你好！',
      replaces: [{ streamId: STREAM, blockIndex: 1 }],
    });
    const done = assistantParts(list);
    expect(done).toEqual([
      {
        type: 'reasoning',
        key: streaming[0]?.key,
        text: '想一想',
        state: 'done',
        // 起止沿用增量：从回合开始（seq 3）到最后一段思考增量（seq 5）。
        startedAt: '2026-10-13T08:00:00.003Z',
        endedAt: '2026-10-13T08:00:00.005Z',
      },
      { type: 'text', key: streaming[1]?.key, text: '你好！', state: 'done' },
    ]);
  });

  it('思考的起止：从回合上一次有输出算起，等审批的时间不算；没有增量时结束于已提交思考', () => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'call_1',
      toolName: 'shell',
      display: { kind: 'shell' },
      input: {},
    });
    add('approval.requested', { approval: approval('call_1') });
    add('approval.resolved', {
      approvalId: APPROVAL,
      status: 'approved',
      resolution: { optionId: 'allow', decidedBy: identity, reason: 'user' },
    });
    add('tool.finished', { turnId: TURN, toolCallId: 'call_1', status: 'completed' });
    add('usage.updated', { contextUsed: 1, contextSize: 2 });
    add('assistant.thought', { turnId: TURN, messageId: 'm1', text: '再想想', replaces: [] });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'reasoning',
      text: '还',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'reasoning',
      text: '有',
    });
    const [, committed, streaming] = assistantParts(list);
    // 已提交的思考（seq 10）从工具收尾（seq 8）算起，usage 不算输出。
    expect(committed).toMatchObject({
      type: 'reasoning',
      startedAt: '2026-10-13T08:00:00.008Z',
      endedAt: '2026-10-13T08:00:00.010Z',
    });
    // 增量里的思考从上一段思考（seq 10）算到最后一段增量（seq 12）。
    expect(streaming).toMatchObject({
      type: 'reasoning',
      state: 'streaming',
      startedAt: '2026-10-13T08:00:00.010Z',
      endedAt: '2026-10-13T08:00:00.012Z',
    });
  });

  it('没有可替换的增量时追加在末尾；只含空白的已提交块不显示', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.message', { turnId: TURN, messageId: 'm1', text: '  \n', replaces: [] });
    add('assistant.message', { turnId: TURN, messageId: 'm2', text: '整条', replaces: [] });
    expect(assistantParts(list)).toMatchObject([{ type: 'text', text: '整条', state: 'done' }]);
  });

  it('替换多个块时只留第一个的位置；被替换为空白时整段移除', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: 'a',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 1,
      kind: 'text',
      text: 'b',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM2,
      blockIndex: 0,
      kind: 'text',
      text: ' ',
    });
    add('assistant.message', {
      turnId: TURN,
      messageId: 'm1',
      text: 'ab',
      replaces: [
        { streamId: STREAM, blockIndex: 0 },
        { streamId: STREAM, blockIndex: 1 },
      ],
    });
    add('assistant.message', {
      turnId: TURN,
      messageId: 'm2',
      text: ' ',
      replaces: [{ streamId: STREAM2, blockIndex: 0 }],
    });
    expect(assistantParts(list)).toMatchObject([{ type: 'text', text: 'ab', state: 'done' }]);
  });

  it('前面的增量被合并后仍续写原来的块，提交不改动之前的快照', () => {
    const { list, add, turn } = events();
    turn();
    const delta = (blockIndex: number, text: string) =>
      add('assistant.delta', { turnId: TURN, streamId: STREAM, blockIndex, kind: 'text', text });
    delta(0, 'a');
    delta(1, 'b');
    delta(2, 'c');
    delta(3, 'd');
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot().messages[1]?.parts;
    projection.apply(
      add('assistant.message', {
        turnId: TURN,
        messageId: 'm1',
        text: 'ab',
        replaces: [1, 0].map((blockIndex) => ({ streamId: STREAM, blockIndex })),
      }),
    );
    projection.apply(delta(2, '续'));
    projection.apply(delta(3, '写'));
    expect(projection.snapshot().messages[1]?.parts).toMatchObject([
      { text: 'ab', state: 'done' },
      { text: 'c续', state: 'streaming' },
      { text: 'd写', state: 'streaming' },
    ]);
    expect(before).toMatchObject([{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }]);
  });

  it('abandoned 的 attempt 在 stream_ended 时丢弃；回合结束时丢弃仍未替换的增量', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: '放弃',
    });
    add('assistant.stream_ended', { turnId: TURN, streamId: STREAM, outcome: 'abandoned' });
    expect(assistantParts(list)).toEqual([]);
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM2,
      blockIndex: 0,
      kind: 'text',
      text: '孤儿',
    });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 10 });
    const transcript = projectTranscript(list);
    const assistant = transcript.messages.find((m) => m.role === 'assistant');
    expect(assistant?.parts).toEqual([]);
    expect(assistant).toMatchObject({ finished: { outcome: 'completed', durationMs: 10 } });
    expect(transcript.activeTurnId).toBeUndefined();
  });

  it('回合被中断（Host 或引擎退出）时保留中断前已生成的增量，只含空白的块不留', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'reasoning',
      text: '先看数据',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 1,
      kind: 'text',
      text: '第 1 段：华东',
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 2,
      kind: 'text',
      text: ' ',
    });
    add('turn.finished', { turnId: TURN, outcome: 'interrupted', durationMs: 5 });
    expect(assistantParts(list)).toMatchObject([
      { type: 'reasoning', text: '先看数据', state: 'done' },
      { type: 'text', text: '第 1 段：华东', state: 'done' },
    ]);
  });
});

describe('TranscriptProjection：上下文分布（0.50.0）', () => {
  const breakdown = {
    categories: [
      { name: 'Messages', tokens: 4000, kind: 'used' },
      { name: 'Free space', tokens: 196_000, kind: 'free' },
    ],
  };

  it('不带分布的 usage.updated 沿用上一次的，带了就换新的', () => {
    const { list, add, turn } = events();
    turn();
    add('usage.updated', { contextUsed: 4000, contextSize: 200_000, breakdown });
    add('usage.updated', { contextUsed: 5000, contextSize: 200_000 });
    expect(projectTranscript(list).usage).toEqual({
      contextUsed: 5000,
      contextSize: 200_000,
      breakdown,
    });
    add('context.compacted', { turnId: TURN, compactionId: 'c1', trigger: 'manual' });
    add('usage.updated', { contextUsed: 1000, contextSize: 200_000 });
    expect(projectTranscript(list).usage).toEqual({ contextUsed: 1000, contextSize: 200_000 });
    const fresh = { categories: [{ name: 'Messages', tokens: 5000, kind: 'used' }] };
    add('usage.updated', { contextUsed: 5000, contextSize: 200_000, breakdown: fresh });
    expect(projectTranscript(list).usage?.breakdown).toEqual(fresh);
  });

  it('从没报过分布时 usage 里没有这个字段', () => {
    const { list, add, turn } = events();
    turn();
    add('usage.updated', { contextUsed: 1, contextSize: 2 });
    expect(projectTranscript(list).usage).toEqual({ contextUsed: 1, contextSize: 2 });
  });

  it('缓存期限随请求更新，未知的新请求与新回合清掉旧值', () => {
    const { list, add, turn } = events();
    turn();
    const usage = { contextUsed: 220_000, contextSize: 1_000_000 };
    const promptCacheExpiresAt = '2026-11-03T01:00:00.000Z';
    add('usage.updated', { ...usage, promptCacheExpiresAt });
    expect(projectTranscript(list).usage?.promptCacheExpiresAt).toBe(promptCacheExpiresAt);
    add('usage.updated', usage);
    expect(projectTranscript(list).usage?.promptCacheExpiresAt).toBeUndefined();
    add('usage.updated', { ...usage, promptCacheExpiresAt });
    turn(TURN2);
    expect(projectTranscript(list).usage?.promptCacheExpiresAt).toBeUndefined();
  });
});

describe('TranscriptProjection：工具与审批', () => {
  it('工具从运行到审批再到被拒绝；未决审批按创建时间列出', () => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'call-1',
      toolName: 'write',
      display: { kind: 'write', paths: ['/x'], summary: '/x' },
      input: { file_path: '/x' },
    });
    add('approval.requested', { approval: approval('call-1') });
    let transcript = projectTranscript(list);
    expect(transcript.pendingApprovals.map((a) => a.id)).toEqual([APPROVAL]);
    expect(assistantParts(list)[0]).toMatchObject({
      type: 'tool',
      status: 'awaiting_approval',
      approval: { approvalId: APPROVAL, status: 'pending' },
    });

    add('approval.resolved', {
      approvalId: APPROVAL,
      status: 'denied',
      resolution: { reason: 'user', optionId: 'reject', decidedBy: identity },
    });
    add('tool.finished', {
      turnId: TURN,
      toolCallId: 'call-1',
      status: 'failed',
      output: { text: 'rejected', truncated: false },
    });
    transcript = projectTranscript(list);
    expect(transcript.pendingApprovals).toEqual([]);
    expect(transcript.approvals.get(APPROVAL)).toMatchObject({
      status: 'denied',
      resolution: { decidedBy: identity },
    });
    expect(assistantParts(list)[0]).toMatchObject({
      status: 'failed',
      output: { text: 'rejected' },
      approval: { status: 'denied' },
    });
  });

  it.each([0, 2])('命令最终退出码 %s 随结束状态投影，保留输出', (exitCode) => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'exec-1',
      toolName: 'commandExecution',
      display: { kind: 'shell', command: 'rg match present missing' },
      input: { status: 'inProgress', exitCode: null },
    });
    expect(assistantParts(list)[0]).not.toHaveProperty('exitCode');
    const status = exitCode === 0 ? 'completed' : 'failed';
    const output = { text: 'match\nrg: missing: No such file or directory\n', truncated: false };
    add('tool.finished', { turnId: TURN, toolCallId: 'exec-1', status, exitCode, output });
    expect(assistantParts(list)[0]).toMatchObject({ status, exitCode, output });
  });

  it('生成的图片（0.118.0）：tool.finished 的 images 放进工具段', () => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'ig1',
      toolName: 'imageGeneration',
      display: { kind: 'image' },
    });
    expect(assistantParts(list)[0]).not.toHaveProperty('images');
    const image = {
      type: 'image' as const,
      imageId: 'img_01JA2B3C4D5E6F7G8H9JKMNPQR' as const,
      mimeType: 'image/png' as const,
      size: 2048,
      width: 1024,
      height: 1024,
    };
    add('tool.finished', { turnId: TURN, toolCallId: 'ig1', status: 'completed', images: [image] });
    expect(assistantParts(list)[0]).toMatchObject({
      type: 'tool',
      status: 'completed',
      display: { kind: 'image' },
      images: [image],
    });
  });

  it('回合结束时仍未收尾的工具显示为 unknown', () => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'call-1',
      toolName: 'bash',
      display: { kind: 'shell', command: 'sleep 9' },
    });
    expect(assistantParts(list)[0]).toMatchObject({ status: 'running' });
    add('turn.finished', { turnId: TURN, outcome: 'interrupted', durationMs: 5 });
    expect(assistantParts(list)[0]).toMatchObject({ status: 'unknown' });
  });

  it('工具更新合并输出；待办每个回合只保留一份最新的', () => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'todo-1',
      toolName: 'todo_write',
      display: { kind: 'plan' },
    });
    add('todo.updated', {
      turnId: TURN,
      toolCallId: 'todo-1',
      items: [{ content: 'a', status: 'pending' }],
    });
    add('tool.updated', {
      turnId: TURN,
      toolCallId: 'todo-1',
      output: { text: 'ok', truncated: false },
    });
    add('todo.updated', {
      turnId: TURN,
      toolCallId: 'todo-2',
      items: [{ content: 'a', status: 'completed' }],
    });
    expect(assistantParts(list)).toMatchObject([
      { type: 'tool', output: { text: 'ok' } },
      { type: 'todo', items: [{ content: 'a', status: 'completed' }] },
    ]);
  });
});

describe('TranscriptProjection：会话级事件', () => {
  it('保留开局上下文的来源回执并按事件顺序重放', () => {
    const { list, add } = events();
    const receipt: WevirEventPayload<'session.context'> = {
      occasion: 'session_start',
      engineSession: 'new',
      channel: 'instructions',
      bytes: 0,
      budgetBytes: 8000,
      hash: '0'.repeat(64),
      included: [
        {
          kind: 'memory',
          scope: 'project',
          name: 'test-command',
          revision: 'abc',
          freshness: 'changed',
        },
      ],
      omitted: [],
    };
    add('session.context', receipt);
    add('session.context', { ...receipt, engineSession: 'resumed_frozen' });
    expect(
      projectTranscript(list)
        .messages.flatMap((message) => message.parts)
        .flatMap((part) => (part.type === 'notice' ? [part.notice] : [])),
    ).toEqual([
      { kind: 'context', receipt },
      { kind: 'context', receipt: { ...receipt, engineSession: 'resumed_frozen' } },
    ]);
    const switched = add('session.handoff', {
      from: { providerId: 'mock-a', modelId: 'mock', engineSessionId: 'a' },
      to: { providerId: 'mock-b', modelId: 'mock', engineSessionId: 'b' },
      resumed: false,
      strategy: 'full_thread_summary',
      items: 0,
      omittedItems: 0,
    });
    const supplied = add('session.context', receipt);
    const messages = projectTranscript(list).messages;
    expect(messages).toHaveLength(3);
    expect(messages[2]).toMatchObject({
      seqRange: [switched.seq, supplied.seq],
      parts: [{ type: 'notice', notice: { kind: 'handoff', contextPack: receipt } }],
    });
  });

  it('回合内的错误进助手消息，回合外的错误与恢复、关闭成为系统消息', () => {
    const { list, add, turn } = events();
    turn();
    add('engine.error', { category: 'provider', message: '429', turnId: TURN, fatal: false });
    add('turn.finished', { turnId: TURN, outcome: 'failed', durationMs: 3 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    add('engine.error', { category: 'engine_exited', message: 'exit 1', fatal: true });
    add('session.state_changed', { from: 'idle', to: 'error', reason: 'engine_exited' });
    add('session.resumed', { engineVersion: '0.2.1' });
    add('session.state_changed', { from: 'error', to: 'idle', reason: 'resumed' });
    const transcript = projectTranscript(list);
    expect(transcript.messages.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'system',
      'system',
    ]);
    expect(transcript.messages[1]?.parts).toMatchObject([{ type: 'error', category: 'provider' }]);
    expect(transcript.messages[2]?.parts).toMatchObject([{ type: 'error', fatal: true }]);
    expect(transcript.messages[3]?.parts).toMatchObject([
      { type: 'notice', notice: { kind: 'resumed', engineVersion: '0.2.1' } },
    ]);
    expect(transcript.state).toBe('idle');
    expect(transcript.lastError).toBeUndefined();
  });

  it('换目录（0.81.0）在移动处成为一条系统消息；紧跟着的引擎恢复不另起一行', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 3 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    add('session.moved', {
      to: 'worktree',
      from: '/app',
      cwd: '/w/1-app',
      branch: 'wevir/a1',
      ref: 'refs/wevir/move/ses_x/1',
      engine: 'resumed',
    });
    add('session.resumed', {});
    const transcript = projectTranscript(list);
    expect(transcript.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'system']);
    expect(transcript.messages[2]?.parts).toEqual([
      {
        type: 'notice',
        key: `n:${list.length - 1}`,
        notice: { kind: 'moved', to: 'worktree', cwd: '/w/1-app', branch: 'wevir/a1' },
      },
    ]);
  });

  it('接力（0.25.0）在切换处成为一条系统消息，带新旧两头；摘要不进消息', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 3 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    add('session.handoff', {
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'e1' },
      to: { providerId: 'claude', modelId: 'claude-opus-5-5', engineSessionId: 'e2' },
      permissionMode: 'on_request',
      resumed: false,
      strategy: 'full_thread_summary',
      covered: { fromSeq: 1, toSeq: 6 },
      items: 2,
      omittedItems: 0,
      context: 'Context handoff (full_thread_summary):\n…',
    });
    const transcript = projectTranscript(list);
    expect(transcript.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'system']);
    expect(transcript.messages[2]?.parts).toEqual([
      {
        type: 'notice',
        key: `n:${list.length}`,
        notice: {
          kind: 'handoff',
          at: list.at(-1)?.ts,
          providerId: 'claude',
          modelId: 'claude-opus-5-5',
          fromProviderId: 'deepseek-official',
          fromModelId: 'deepseek-chat',
          resumed: false,
          strategy: 'full_thread_summary',
          covered: { fromSeq: 1, toSeq: 6 },
          items: 2,
          omittedItems: 0,
          context: 'Context handoff (full_thread_summary):\n…',
          historyTool: false,
          delivery: { status: 'prepared' },
        },
      },
    ]);
  });

  it('接力的递交记录（0.59.0）：事件带了才有；historyTool 以事件的字段为准', () => {
    const { list, add } = events();
    const payload = {
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'e1' },
      to: { providerId: 'claude', modelId: 'claude-opus-5-5', engineSessionId: 'e2' },
      resumed: false,
      strategy: 'full_thread_summary',
      covered: { fromSeq: 1, toSeq: 2 },
      items: 1,
      omittedItems: 3,
      context:
        'Context handoff (full_thread_summary):\nRead the full history with the read_session_history tool',
    } as const;
    add('session.handoff', payload);
    add('session.handoff', {
      ...payload,
      bytes: 2336,
      budgetBytes: 16000,
      hash: 'a'.repeat(64),
      omitted: [{ first: 'e2', last: 'e4', count: 3 }],
      historyTool: false,
      constraints: 1,
      notes: [{ scope: 'project', name: 'invoice-cents', revision: '3f1c2a9b7d4e6f10' }],
    });
    const notices = projectTranscript(list).messages.flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === 'notice' && part.notice.kind === 'handoff' ? [part.notice] : [],
      ),
    );
    expect(notices[0]?.receipt).toBeUndefined();
    expect(notices[0]?.historyTool).toBe(true);
    expect(notices[1]).toMatchObject({
      historyTool: false,
      receipt: {
        bytes: 2336,
        budgetBytes: 16000,
        hash: 'a'.repeat(64),
        omitted: [{ first: 'e2', last: 'e4', count: 3 }],
        constraints: 1,
        notes: [{ scope: 'project', name: 'invoice-cents', revision: '3f1c2a9b7d4e6f10' }],
      },
    });
  });

  it('接力摘要的递交状态：interrupted 与命令开的回合不算，由消息开始的回合结束才算；没交出去又换来源时失败', () => {
    const { list, add, turn } = events();
    const handoff = (context?: string) =>
      add('session.handoff', {
        from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'e1' },
        to: { providerId: 'claude', modelId: 'claude-opus-5-5', engineSessionId: 'e2' },
        resumed: false,
        strategy: 'full_thread_summary',
        items: context === undefined ? 0 : 1,
        omittedItems: 0,
        ...(context !== undefined && { covered: { fromSeq: 1, toSeq: 2 }, context }),
      });
    const deliveries = () =>
      projectTranscript(list).messages.flatMap((message) =>
        message.parts.flatMap((part) =>
          part.type === 'notice' && part.notice.kind === 'handoff'
            ? [{ key: part.key, delivery: part.notice.delivery, tool: part.notice.historyTool }]
            : [],
        ),
      );
    const first = handoff(
      'Context handoff (full_thread_summary):\nRead the full history with the read_session_history tool: {}',
    );
    expect(deliveries()).toEqual([
      { key: `n:${first.seq}`, delivery: { status: 'prepared' }, tool: true },
    ]);
    // 引擎没开始这个回合：摘要留给下一条消息。
    turn(TURN, '一');
    add('turn.finished', { turnId: TURN, outcome: 'interrupted', durationMs: 1 });
    expect(deliveries()[0]?.delivery).toEqual({ status: 'prepared' });
    // 压缩（命令开的回合）不带摘要。
    const COMPACT = 'trn_01JA2B3C4D5E6F7G8H9JKMNPQT' as TurnId;
    add('turn.started', { turnId: COMPACT, command: { kind: 'compact' } });
    add('turn.finished', { turnId: COMPACT, outcome: 'completed', durationMs: 1 });
    expect(deliveries()[0]?.delivery).toEqual({ status: 'prepared' });
    turn(TURN2, '二');
    add('turn.finished', { turnId: TURN2, outcome: 'failed', durationMs: 1 });
    expect(deliveries()[0]?.delivery).toEqual({ status: 'delivered', turnId: TURN2 });

    // 没有要补的历史：没有摘要。再一次有摘要的接力，交出去之前又换了来源。
    handoff();
    handoff('Context handoff (delta_since_target_last_seen):\n…');
    handoff('Context handoff (full_thread_summary):\n…');
    expect(deliveries().map((entry) => [entry.delivery, entry.tool])).toEqual([
      [{ status: 'delivered', turnId: TURN2 }, true],
      [{ status: 'none' }, undefined],
      [{ status: 'failed', reason: 'superseded' }, false],
      [{ status: 'prepared' }, false],
    ]);
  });

  it('运行提示默认可见；首个文本清除等待状态，用户授权更新原审查记录', () => {
    const { list, add, turn } = events();
    add('engine.notice', { detail: { kind: 'mcp_failed', server: 'docs', message: 'ENOENT' } });
    turn();
    const denied = {
      kind: 'approval_review',
      reviewId: 'r1',
      action: 'git status',
      status: 'denied',
    } as const;
    add('engine.notice', { turnId: TURN, detail: { ...denied, status: 'inProgress' } });
    add('engine.notice', { turnId: TURN, detail: denied });
    add('engine.notice', {
      turnId: TURN,
      detail: { kind: 'output_buffering', active: true, model: 'gpt' },
    });
    expect(assistantParts(list)).toHaveLength(2);
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: 'Ready',
    });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 180 });
    add('engine.notice', { detail: { ...denied, status: 'userApproved' } });
    const notices = projectTranscript(list)
      .messages.flatMap((message) => message.parts)
      .filter((part) => part.type === 'notice');
    expect(notices).toMatchObject([
      { notice: { detail: { kind: 'mcp_failed', server: 'docs' } } },
      { notice: { detail: { kind: 'approval_review', reviewId: 'r1', status: 'userApproved' } } },
    ]);
  });

  it('engine.raw 只在 includeRaw 时投影，放进进行中的回合', () => {
    const { list, add, turn } = events();
    turn();
    add('engine.raw', {
      protocol: 'acp',
      method: 'session/update',
      kind: 'plan',
      params: { a: 1 },
    });
    expect(assistantParts(list)).toEqual([]);
    expect(assistantParts(list, { includeRaw: true })).toMatchObject([
      { type: 'raw', method: 'session/update', kind: 'plan', params: { a: 1 } },
    ]);
  });
});

describe('TranscriptProjection：快照', () => {
  it('没有新事件时返回同一个快照；只有改动过的消息换新对象', () => {
    const { list, add, turn } = events();
    turn(TURN, '第一轮');
    add('assistant.message', { turnId: TURN, messageId: 'm1', text: '一', replaces: [] });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 1 });
    turn(TURN2, '第二轮');
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const first = projection.snapshot();
    expect(projection.snapshot()).toBe(first);

    const delta = add('assistant.delta', {
      turnId: TURN2,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: '二',
    });
    projection.apply(delta);
    const second = projection.snapshot();
    expect(second).not.toBe(first);
    expect(second.messages.slice(0, 3)).toEqual(first.messages.slice(0, 3));
    for (let i = 0; i < 3; i++) expect(second.messages[i]).toBe(first.messages[i]);
    expect(second.messages[3]).not.toBe(first.messages[3]);
    expect(second.approvals).toBe(first.approvals);
    expect(second.lastSeq).toBe(delta.seq);
  });

  it('reset 之后从空投影重新开始', () => {
    const { list, turn } = events();
    turn();
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    projection.reset();
    expect(projection.snapshot()).toMatchObject({ messages: [], lastSeq: 0, state: undefined });
  });
});

describe('计划模式（0.36.0）', () => {
  it('计划是回合里的 plan 部件，同一 planId 原位替换；latestPlan 与 collaborationMode 跟着最近一条消息', () => {
    const { list, add } = events();
    add('user.message', {
      turnId: TURN,
      content: [{ type: 'text', text: '先出计划' }],
      sentBy: identity,
      collaborationMode: 'plan',
    });
    add('turn.started', { turnId: TURN });
    add('plan.proposed', { turnId: TURN, planId: 'p1', text: '# A' });
    add('plan.proposed', { turnId: TURN, planId: 'p1', text: '# B' });
    let transcript = projectTranscript(list);
    expect(transcript.collaborationMode).toBe('plan');
    expect(transcript.messages[0]).toMatchObject({ role: 'user', collaborationMode: 'plan' });
    expect(transcript.messages[1]?.parts).toEqual([
      { type: 'plan', key: 'p:p1', planId: 'p1', text: '# B', state: 'done' },
    ]);
    expect(transcript.latestPlan).toMatchObject({ turnId: TURN, planId: 'p1', text: '# B' });

    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('user.message', {
      turnId: TURN2,
      content: [{ type: 'text', text: '实施' }],
      sentBy: identity,
    });
    transcript = projectTranscript(list);
    expect(transcript.collaborationMode).toBe('default');
    expect(transcript.latestPlan).toBeUndefined();
    expect(transcript.messages.at(-1)).not.toHaveProperty('collaborationMode');
    // 计划部件留在给出它的回合里。
    expect(transcript.messages[1]?.parts[0]).toMatchObject({ type: 'plan', text: '# B' });
  });

  it('计划的增量（0.37.0）：写的时候就是 streaming 的 plan 部件，plan.proposed 以全文替换；预览不算 latestPlan', () => {
    const { list, add } = events();
    add('user.message', {
      turnId: TURN,
      content: [{ type: 'text', text: '先出计划' }],
      sentBy: identity,
      collaborationMode: 'plan',
    });
    add('turn.started', { turnId: TURN });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: '看过了。',
    });
    add('plan.delta', { turnId: TURN, planId: 'p1', text: '\n# 导' });
    add('plan.delta', { turnId: TURN, planId: 'p1', text: '出\n\n- 一' });
    let transcript = projectTranscript(list);
    expect(transcript.messages[1]?.parts.at(-1)).toEqual({
      type: 'plan',
      key: 'p:p1',
      planId: 'p1',
      text: '\n# 导出\n\n- 一',
      state: 'streaming',
    });
    expect(transcript.latestPlan).toBeUndefined();

    add('plan.proposed', { turnId: TURN, planId: 'p1', text: '# 导出\n\n- 一\n- 二' });
    // 给出之后迟到的增量（没有 restart）不再追加。
    add('plan.delta', { turnId: TURN, planId: 'p1', text: '迟到' });
    transcript = projectTranscript(list);
    const parts = transcript.messages[1]?.parts ?? [];
    expect(parts.filter((part) => part.type === 'plan')).toEqual([
      { type: 'plan', key: 'p:p1', planId: 'p1', text: '# 导出\n\n- 一\n- 二', state: 'done' },
    ]);
    expect(parts.findIndex((part) => part.type === 'plan')).toBe(1);
    expect(transcript.latestPlan).toMatchObject({ planId: 'p1', text: '# 导出\n\n- 一\n- 二' });

    // 从头重写：给出过的计划也作废，latestPlan 清空，等新的全文。
    add('plan.delta', { turnId: TURN, planId: 'p1', text: '# 第二版', restart: true });
    transcript = projectTranscript(list);
    expect(transcript.messages[1]?.parts[1]).toMatchObject({
      text: '# 第二版',
      state: 'streaming',
    });
    expect(transcript.latestPlan).toBeUndefined();
    add('plan.proposed', { turnId: TURN, planId: 'p1', text: '# 第二版' });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    transcript = projectTranscript(list);
    // 没被替换的文本增量在回合结束时去掉（§6.3），计划留下。
    expect(transcript.messages[1]?.parts).toMatchObject([{ text: '# 第二版', state: 'done' }]);
    expect(transcript.latestPlan).toMatchObject({ text: '# 第二版' });
  });

  it('回合结束时没写完的计划（0.37.0）：留下已写出的部分（incomplete），只有空白的去掉；都不是 latestPlan', () => {
    for (const outcome of ['cancelled', 'failed', 'interrupted', 'completed'] as const) {
      const { list, add } = events();
      add('user.message', {
        turnId: TURN,
        content: [{ type: 'text', text: '先出计划' }],
        sentBy: identity,
        collaborationMode: 'plan',
      });
      add('turn.started', { turnId: TURN });
      add('plan.delta', { turnId: TURN, planId: 'p1', text: '# 写到一半' });
      add('plan.delta', { turnId: TURN, planId: 'p2', text: ' \n' });
      add('turn.finished', { turnId: TURN, outcome, durationMs: 5 });
      const transcript = projectTranscript(list);
      expect(transcript.messages[1]?.parts, outcome).toEqual([
        { type: 'plan', key: 'p:p1', planId: 'p1', text: '# 写到一半', state: 'incomplete' },
      ]);
      expect(transcript.latestPlan).toBeUndefined();
    }
  });

  it('applySessionEvent：会话的 collaborationMode 跟着 user.message', () => {
    const { add } = events();
    const base = { id: SES, lastSeq: 1 } as Session;
    const planned = applySessionEvent(
      base,
      add('user.message', {
        turnId: TURN,
        content: [{ type: 'text', text: 'x' }],
        sentBy: identity,
        collaborationMode: 'plan',
      }),
    );
    expect(planned.collaborationMode).toBe('plan');
    const back = applySessionEvent(
      planned,
      add('user.message', {
        turnId: TURN2,
        content: [{ type: 'text', text: 'y' }],
        sentBy: identity,
      }),
    );
    expect(back).not.toHaveProperty('collaborationMode');
  });

  it('applySessionEvent：session.rules 换掉会话的规则文件，不带正文与引擎会话（0.68.0）', () => {
    const { add } = events();
    const base = { id: SES, lastSeq: 1 } as Session;
    const file = {
      path: '/w/CLAUDE.md',
      scope: 'project',
      kind: 'claude',
      delivery: 'wevir',
      bytes: 9,
    } as const;
    const next = applySessionEvent(
      base,
      add('session.rules', {
        providerId: 'grok',
        files: [file],
        channel: 'message',
        bytes: 120,
        budgetBytes: 32768,
        engineSessionId: 'e1',
        context: '# Rule files',
      }),
    );
    expect(next.rules).toEqual({
      providerId: 'grok',
      files: [file],
      channel: 'message',
      bytes: 120,
      budgetBytes: 32768,
    });
  });
});

describe('提问（0.10.0）', () => {
  it('提问是回合里的一个部件，等回答时在 pendingQuestions；结束后原位换成带结局的', () => {
    const { list, add, turn } = events();
    turn();
    const question = {
      id: 'qst_01JA2B3C4D5E6F7G8H9JKMNPQR' as const,
      sessionId: SES,
      turnId: TURN,
      questions: [{ id: 'scope', question: '做到哪一步？', options: [{ label: '全链路' }] }],
      status: 'pending' as const,
      createdAt: '2026-10-13T08:00:00.000Z',
    };
    add('question.requested', { question });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    let snapshot = projection.snapshot();
    expect(snapshot.pendingQuestions.map((q) => q.id)).toEqual([question.id]);
    expect(snapshot.messages.at(-1)?.parts.at(-1)).toMatchObject({
      type: 'question',
      question: { id: question.id, status: 'pending' },
    });
    const resolved = add('question.resolved', {
      questionId: question.id,
      status: 'answered',
      resolution: {
        reason: 'user',
        answers: { scope: { answers: ['全链路'] } },
        answeredBy: identity,
      },
    });
    projection.apply(resolved);
    snapshot = projection.snapshot();
    expect(snapshot.pendingQuestions).toEqual([]);
    expect(snapshot.messages.at(-1)?.parts.at(-1)).toMatchObject({
      type: 'question',
      question: { status: 'answered', resolution: { answers: { scope: { answers: ['全链路'] } } } },
    });
    const base: Session = {
      id: SES,
      workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR',
      cwd: '/tmp/w',
      engine: { kind: 'echo', sessionId: 'e1' },
      providerId: 'p',
      modelId: 'm',
      title: '',
      titleSource: 'first_prompt',
      state: 'idle',
      createdAt: '2026-10-13T08:00:00.000Z',
      updatedAt: '2026-10-13T08:00:00.000Z',
      lastSeq: 1,
    };
    expect(list.slice(0, -1).reduce(applySessionEvent, base).awaitingInput).toBe(true);
    expect(list.reduce(applySessionEvent, base).awaitingInput).toBeUndefined();
  });
});

describe('applySessionEvent', () => {
  const base: Session = {
    id: SES,
    workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR',
    cwd: '/tmp/w',
    engine: { kind: 'dsh', sessionId: 'e1' },
    providerId: 'deepseek-official',
    modelId: 'deepseek-chat',
    title: '',
    titleSource: 'first_prompt',
    state: 'idle',
    lastError: { category: 'provider', message: '旧错误' },
    createdAt: '2026-10-13T08:00:00.000Z',
    updatedAt: '2026-10-13T08:00:00.000Z',
    lastSeq: 1,
  };

  it('跟上状态、标题、活动回合与最近活动时间', () => {
    const { list, add, turn } = events();
    add('session.title_changed', { title: '你好', source: 'first_prompt' });
    turn();
    add('session.state_changed', {
      from: 'running',
      to: 'awaiting_approval',
      reason: 'approval_requested',
    });
    const session = list.reduce(applySessionEvent, base);
    expect(session).toMatchObject({
      title: '你好',
      state: 'awaiting_approval',
      activeTurn: { turnId: TURN },
      lastSeq: list.length,
      updatedAt: list.at(-1)?.ts,
    });
    expect(session.lastError).toBeUndefined();
    expect(base.state).toBe('idle');
  });

  it('最近活动（0.147.0）只跟着看得见的内容走；旧 Host 不给时不补', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    const finished = list.at(-2);
    add('engine.error', {
      category: 'engine_exited',
      message: 'engine restarted to apply provider changes; resume the session to continue',
      fatal: true,
    });
    add('session.state_changed', { from: 'idle', to: 'error', reason: 'engine_exited' });
    add('session.state_changed', { from: 'error', to: 'closed', reason: 'closed' });
    const tracked = { ...base, activityAt: base.createdAt, activitySeq: 1 };
    const session = list.reduce(applySessionEvent, tracked);
    expect(session).toMatchObject({
      activityAt: finished?.ts,
      activitySeq: finished?.seq,
      lastSeq: list.length,
      updatedAt: list.at(-1)?.ts,
    });
    const legacy = list.reduce(applySessionEvent, base);
    expect(legacy.activitySeq).toBeUndefined();
    expect(legacy.activityAt).toBeUndefined();
  });

  it('换模型与推理档位（0.9.0）：没给档位时清掉', () => {
    const { list, add } = events();
    add('session.configured', { modelId: 'deepseek-v4-pro', reasoningEffort: 'high' });
    const configured = list.reduce(applySessionEvent, base);
    expect(configured).toMatchObject({ modelId: 'deepseek-v4-pro', reasoningEffort: 'high' });
    add('session.configured', { modelId: 'deepseek-chat' });
    const cleared = list.reduce(applySessionEvent, base);
    expect(cleared.modelId).toBe('deepseek-chat');
    expect(cleared.reasoningEffort).toBeUndefined();

    // 权限模式（0.11.0）：带了就跟着变；不带（旧 Host）即 on_request。
    add('session.configured', { modelId: 'deepseek-chat', permissionMode: 'full_access' });
    expect(list.reduce(applySessionEvent, base).permissionMode).toBe('full_access');
    add('session.configured', { modelId: 'deepseek-chat' });
    expect(list.reduce(applySessionEvent, base).permissionMode).toBeUndefined();
  });

  it('快速模式（0.148.0）：session.configured 与 session.handoff 带了就打开，不带即标准速度', () => {
    const { list, add } = events();
    add('session.configured', { modelId: 'gpt-6.1-sol', fast: true });
    expect(list.reduce(applySessionEvent, base).fast).toBe(true);
    add('session.configured', { modelId: 'gpt-6.1-sol' });
    expect(list.reduce(applySessionEvent, base).fast).toBeUndefined();
    add('session.handoff', {
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'a' },
      to: { providerId: 'claude', modelId: 'claude-opus-5-5', engineSessionId: 'b' },
      fast: true,
      resumed: false,
      strategy: 'full_thread_summary',
      items: 0,
      omittedItems: 0,
    });
    expect(list.reduce(applySessionEvent, base).fast).toBe(true);
  });

  it('接力（0.25.0）：Provider、模型、引擎会话与权限模式换成新的，档位没给时清掉，只读解除', () => {
    const { list, add } = events();
    add('session.configured', { modelId: 'deepseek-v4-pro', reasoningEffort: 'high' });
    add('session.handoff', {
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'e1' },
      to: { providerId: 'claude', modelId: 'claude-opus-5-5', engineSessionId: 'e2' },
      permissionMode: 'on_request',
      resumed: false,
      strategy: 'full_thread_summary',
      covered: { fromSeq: 1, toSeq: 6 },
      items: 2,
      omittedItems: 0,
      context: 'Context handoff (full_thread_summary):\n…',
    });
    const session = list.reduce(applySessionEvent, {
      ...base,
      readOnly: { reason: 'engine_session_not_found', message: 'gone', since: base.createdAt },
    });
    expect(session).toMatchObject({
      providerId: 'claude',
      modelId: 'claude-opus-5-5',
      engine: { kind: base.engine.kind, sessionId: 'e2' },
      permissionMode: 'on_request',
    });
    expect(session.reasoningEffort).toBeUndefined();
    expect(session.readOnly).toBeUndefined();
  });

  it('已应用的 seq 与别的会话的事件原样返回', () => {
    const { list } = events();
    expect(applySessionEvent(base, list[0] as WevirEvent)).toBe(base);
    const other = { ...list[0], seq: 9, sessionId: 'ses_01JA2B3C4D5E6F7G8H9JKMNPQS' } as WevirEvent;
    expect(applySessionEvent(base, other)).toBe(base);
  });
});

describe('子会话（R4）', () => {
  const CHILD = 'ses_01JA2B3C4D5E6F7G8H9JKMNPZZ' as const;
  const summary = {
    sessionId: CHILD,
    parentToolCallId: 'call_spawn_1',
    parentTurnId: TURN,
    title: 'Helper task',
    modelId: 'deepseek-chat',
    status: 'running' as const,
    startedAt: '2026-10-13T08:00:00.010Z',
    pendingApprovals: [],
  };

  it('父会话：subagents 摘要按 sessionId 更新，派出它的回合里有原位更新的 subagent 部件', () => {
    const { list, add, turn } = events();
    turn();
    add('subagent.started', { subagent: summary });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot();
    expect(before.subagents).toEqual([summary]);
    expect(assistantParts(list)).toEqual([
      { type: 'subagent', key: `a:${CHILD}`, subagent: summary },
    ]);

    const done = { ...summary, status: 'completed' as const, endedAt: '2026-10-13T08:00:01.000Z' };
    const ended = add('subagent.updated', { subagent: done });
    projection.apply(ended);
    const after = projection.snapshot();
    expect(after.subagents).toEqual([done]);
    const parts = after.messages.find((m) => m.role === 'assistant')?.parts;
    // 父回合还没结束：“结束”部件跟在同一个回合里（R5）。
    expect(parts).toEqual([
      { type: 'subagent', key: `a:${CHILD}`, subagent: done },
      { type: 'subagent', key: `a:${CHILD}:end:${ended.seq}`, subagent: done, ended: 'completed' },
    ]);
    expect(after.parent).toBeUndefined();
  });

  it('子会话结束时，“结束”部件加在父会话当时的回合里；之后的摘要更新两个部件都跟着换', () => {
    const { list, add, turn } = events();
    turn();
    add('subagent.started', { subagent: summary });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    turn(TURN2, '继续');
    add('assistant.message', { turnId: TURN2, messageId: 'm2', text: '还在等', replaces: [] });
    const done = { ...summary, status: 'completed' as const, endedAt: '2026-10-13T08:00:01.000Z' };
    add('subagent.updated', { subagent: done });
    // 关闭不再加结束部件：只在离开 running 时加。
    const closed = { ...done, status: 'closed' as const, title: '生成的标题' };
    const last = add('subagent.updated', { subagent: closed });
    const transcript = projectTranscript(list);
    const [first, second] = transcript.messages.filter((m) => m.role === 'assistant');
    expect(first?.parts).toEqual([{ type: 'subagent', key: `a:${CHILD}`, subagent: closed }]);
    expect(second?.parts).toEqual([
      { type: 'text', key: expect.any(String), text: '还在等', state: 'done' },
      {
        type: 'subagent',
        key: `a:${CHILD}:end:${last.seq - 1}`,
        subagent: closed,
        ended: 'completed',
      },
    ]);
  });

  it('父会话空闲时子会话才结束：“结束”部件是一条系统消息', () => {
    const { list, add, turn } = events();
    turn();
    add('subagent.started', { subagent: summary });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    const failed = { ...summary, status: 'failed' as const, endedAt: '2026-10-13T08:00:01.000Z' };
    const ended = add('subagent.updated', { subagent: failed });
    const messages = projectTranscript(list).messages;
    expect(messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'subagent', key: `a:${CHILD}:end:${ended.seq}`, ended: 'failed' }],
    });
  });

  it('子会话：parent 取自 session.created，turn.started 的输入投影成来自父 agent 的用户消息', () => {
    const list: WevirEvent[] = [];
    let seq = 0;
    const add = <T extends WevirEventType>(type: T, payload: WevirEventPayload<T>) => {
      seq += 1;
      list.push({
        seq,
        sessionId: CHILD,
        ts: `2026-10-13T08:00:0${seq}.000Z`,
        type,
        source: 'host',
        payload,
      } as WevirEvent);
    };
    add('session.created', {
      workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR',
      cwd: '/tmp/w',
      providerId: 'deepseek-official',
      modelId: 'deepseek-chat',
      parent: { sessionId: SES, toolCallId: 'call_spawn_1', turnId: TURN },
    });
    add('turn.started', {
      turnId: TURN2,
      input: [{ type: 'text', text: 'Helper task\n做完说一声' }],
    });
    add('session.state_changed', { from: 'idle', to: 'running', reason: 'turn_started' });
    add('assistant.message', { turnId: TURN2, messageId: 'm1', text: '好了', replaces: [] });
    const transcript = projectTranscript(list);
    expect(transcript.parent).toEqual({ sessionId: SES, toolCallId: 'call_spawn_1', turnId: TURN });
    const [user, assistant] = transcript.messages;
    expect(user).toMatchObject({
      role: 'user',
      turnId: TURN2,
      fromParentAgent: true,
      parts: [{ type: 'text', text: 'Helper task\n做完说一声' }],
    });
    expect(user && 'sentBy' in user).toBe(false);
    expect(assistant).toMatchObject({ role: 'assistant', turnId: TURN2 });
  });

  it('applySessionEvent 推进子会话的状态；applySubagentEvent 推进父会话的子会话列表', () => {
    const child: Session = {
      id: CHILD,
      workspaceId: 'ws_01JA2B3C4D5E6F7G8H9JKMNPQR',
      cwd: '/tmp/w',
      engine: { kind: 'codex', sessionId: 'thread-child' },
      providerId: 'deepseek-official',
      modelId: 'deepseek-chat',
      title: 'Helper task',
      titleSource: 'first_prompt',
      state: 'idle',
      parentSessionId: SES,
      subagent: {
        parentToolCallId: 'call_spawn_1',
        status: 'running',
        startedAt: summary.startedAt,
      },
      createdAt: summary.startedAt,
      updatedAt: summary.startedAt,
      lastSeq: 2,
    };
    const event = <T extends WevirEventType>(seq: number, type: T, payload: WevirEventPayload<T>) =>
      ({
        seq,
        sessionId: CHILD,
        ts: `2026-10-13T08:00:0${seq}.000Z`,
        type,
        source: 'host',
        payload,
      }) as WevirEvent;
    let current = applySessionEvent(child, event(3, 'turn.started', { turnId: TURN2 }));
    current = applySessionEvent(
      current,
      event(4, 'turn.finished', { turnId: TURN2, outcome: 'completed', durationMs: 5 }),
    );
    expect(current.subagent).toEqual({
      parentToolCallId: 'call_spawn_1',
      status: 'completed',
      startedAt: summary.startedAt,
      endedAt: '2026-10-13T08:00:04.000Z',
    });
    current = applySessionEvent(
      current,
      event(5, 'session.state_changed', { from: 'idle', to: 'closed', reason: 'closed' }),
    );
    expect(current.subagent).toMatchObject({
      status: 'closed',
      endedAt: '2026-10-13T08:00:04.000Z',
    });

    const { add } = events();
    const started = add('subagent.started', { subagent: summary });
    const list1 = applySubagentEvent([], started);
    const done = { ...summary, status: 'completed' as const };
    const list2 = applySubagentEvent(list1, add('subagent.updated', { subagent: done }));
    expect(list1).toEqual([summary]);
    expect(list2).toEqual([done]);
    expect(
      applySubagentEvent(list2, add('usage.updated', { contextUsed: 1, contextSize: 2 })),
    ).toBe(list2);
  });
});

describe('待发消息与插话（R11）', () => {
  const PENDING = 'pnd_01JA2B3C4D5E6F7G8H9JKMNPQR' as const;
  const PENDING2 = 'pnd_01JA2B3C4D5E6F7G8H9JKMNPQS' as const;
  const base = {
    content: [{ type: 'text' as const, text: '顺便跑一下测试' }],
    sentBy: identity,
    createdAt: '2026-10-13T08:00:00.000Z',
    updatedAt: '2026-10-13T08:00:00.000Z',
  };

  it('pendingMessages 按加入的先后，到了终态就去掉', () => {
    const { list, add, turn } = events();
    turn();
    add('pending.added', {
      pending: { ...base, id: PENDING, delivery: 'steer', status: 'waiting' },
    });
    add('pending.added', {
      pending: { ...base, id: PENDING2, delivery: 'queue', status: 'waiting' },
    });
    let transcript = projectTranscript(list);
    expect(transcript.pendingMessages.map((p) => [p.id, p.delivery])).toEqual([
      [PENDING, 'steer'],
      [PENDING2, 'queue'],
    ]);
    add('pending.updated', {
      pending: { ...base, id: PENDING2, delivery: 'queue', status: 'held' },
    });
    add('pending.updated', {
      pending: { ...base, id: PENDING, delivery: 'steer', status: 'inserted', turnId: TURN },
    });
    transcript = projectTranscript(list);
    expect(transcript.pendingMessages.map((p) => [p.id, p.status])).toEqual([[PENDING2, 'held']]);
  });

  it('拒绝附言（0.144.0）：交给了引擎的那句话在拒绝处成为一条用户消息，之后的输出另起一条助手消息', () => {
    const { list, add, turn } = events();
    turn();
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'call_1',
      toolName: 'shell',
      display: { kind: 'shell' },
      input: {},
    });
    add('approval.requested', { approval: approval('call_1') });
    add('approval.resolved', {
      approvalId: APPROVAL,
      status: 'denied',
      resolution: {
        optionId: 'reject',
        decidedBy: identity,
        reason: 'user',
        message: '别删，先列出来',
      },
    });
    add('tool.finished', { turnId: TURN, toolCallId: 'call_1', status: 'failed' });
    add('assistant.message', { turnId: TURN, messageId: 'm1', text: '好，先列出来', replaces: [] });
    const transcript = projectTranscript(list);
    expect(
      transcript.messages.map((m) => [
        m.role,
        m.id,
        m.parts.map((p) => (p.type === 'text' ? p.text : p.type)),
      ]),
    ).toEqual([
      ['user', TURN, ['你好']],
      ['assistant', `${TURN}:assistant`, ['tool']],
      ['user', `${TURN}:declined:${APPROVAL}`, ['别删，先列出来']],
      ['assistant', expect.stringMatching(new RegExp(`^${TURN}:assistant:`)), ['好，先列出来']],
    ]);
    expect(transcript.messages[2]).toMatchObject({
      declinedApproval: APPROVAL,
      steered: true,
      sentBy: identity,
    });
  });

  it('插话：回合中间一条用户消息，之后的输出另起一条助手消息；finished 在最后一条，增量与工具在各自的消息里收尾', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM,
      blockIndex: 0,
      kind: 'text',
      text: '先',
    });
    add('tool.started', {
      turnId: TURN,
      toolCallId: 'call_1',
      toolName: 'shell',
      display: { kind: 'shell' },
      input: {},
    });
    add('user.steered', {
      turnId: TURN,
      pendingId: PENDING,
      clientMessageId: 'msg-3',
      content: [{ type: 'text', text: '顺便跑一下测试' }],
      sentBy: identity,
    });
    // 插话之前的增量，已提交消息晚到：仍在它所在的那条助手消息里原位替换。
    add('assistant.message', {
      turnId: TURN,
      messageId: 'm1',
      text: '先回答第一部分',
      replaces: [{ streamId: STREAM, blockIndex: 0 }],
    });
    add('assistant.delta', {
      turnId: TURN,
      streamId: STREAM2,
      blockIndex: 0,
      kind: 'text',
      text: '好',
    });
    add('assistant.message', {
      turnId: TURN,
      messageId: 'm2',
      text: '好的，测试也跑了',
      replaces: [{ streamId: STREAM2, blockIndex: 0 }],
    });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 10 });
    const { messages } = projectTranscript(list);
    expect(
      messages.map((m) => [
        m.role,
        m.id,
        m.parts.map((p) => (p.type === 'text' ? p.text : p.type)),
      ]),
    ).toEqual([
      ['user', TURN, ['你好']],
      ['assistant', `${TURN}:assistant`, ['先回答第一部分', 'tool']],
      ['user', `${TURN}:steer:${PENDING}`, ['顺便跑一下测试']],
      ['assistant', `${TURN}:assistant:7`, ['好的，测试也跑了']],
    ]);
    const [, first, steer, second] = messages;
    expect(steer).toMatchObject({ steered: true, pendingId: PENDING, clientMessageId: 'msg-3' });
    expect(first?.role === 'assistant' && first.finished).toBeFalsy();
    expect(second?.role === 'assistant' && second.finished).toEqual({
      outcome: 'completed',
      durationMs: 10,
    });
    // 两条助手消息都带回合开始的时刻（U2：进行中的计时与“已处理”的用时）。
    for (const message of [first, second]) {
      expect(message?.role === 'assistant' && message.startedAt).toBe('2026-10-13T08:00:00.003Z');
    }
    // 回合结束时第一条助手消息里没收尾的工具也显示为 unknown。
    expect(first?.parts.find((p) => p.type === 'tool')).toMatchObject({ status: 'unknown' });
  });

  it('排队发出的回合：用户消息带 pendingId', () => {
    const { list, add } = events();
    add('user.message', {
      turnId: TURN2,
      content: [{ type: 'text', text: '然后提交' }],
      sentBy: identity,
      pendingId: PENDING2,
    });
    const [message] = projectTranscript(list).messages;
    expect(message).toMatchObject({ role: 'user', pendingId: PENDING2 });
    expect(message).not.toHaveProperty('steered');
  });
});

describe('建议的后续任务（0.16.0）', () => {
  const CHILD = 'ses_01JA2B3C4D5E6F7G8H9JKMNPZZ' as const;
  const task = (id: `tsk_${string}`, title: string) => ({
    id,
    title,
    prompt: `do ${title}`,
    toolCallId: 'call_suggest_1',
    turnId: TURN,
    status: 'suggested' as const,
  });
  const A = task('tsk_01JA2B3C4D5E6F7G8H9JKMNPQA', 'tests');
  const B = task('tsk_01JA2B3C4D5E6F7G8H9JKMNPQB', 'readme');

  it('提出建议的回合里一个 tasks 部件，随开始与回报原位更新；回报时在当时的位置加一个 task_report 部件', () => {
    const { list, add, turn } = events();
    turn();
    add('tasks.suggested', { toolCallId: 'call_suggest_1', turnId: TURN, tasks: [A, B] });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot();
    const card = before.messages[1];
    expect(card?.parts.find((p) => p.type === 'tasks')).toEqual({
      type: 'tasks',
      key: 'k:call_suggest_1',
      toolCallId: 'call_suggest_1',
      tasks: [A, B],
    });
    expect(before.suggestedTasks).toEqual([A, B]);

    projection.apply(add('task.started', { taskId: A.id, sessionId: CHILD }));
    projection.apply(
      add('task.reported', {
        taskId: A.id,
        sessionId: CHILD,
        outcome: 'failed',
        summary: '没跑通',
      }),
    );
    const after = projection.snapshot();
    const reported = { ...A, status: 'reported', sessionId: CHILD, outcome: 'failed' };
    expect(after.messages[1]?.parts.find((p) => p.type === 'tasks')).toMatchObject({
      tasks: [reported, B],
    });
    expect(after.suggestedTasks).toEqual([reported, B]);
    // 回报时会话空闲：一条系统消息。
    expect(after.messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'task_report', key: `kr:${A.id}`, task: reported, summary: '没跑通' }],
    });
    // 不认识的任务忽略。
    projection.apply(
      add('task.started', { taskId: 'tsk_01JA2B3C4D5E6F7G8H9JKMNPQZ', sessionId: CHILD }),
    );
    expect(projection.snapshot().suggestedTasks).toHaveLength(2);
    projection.reset();
    expect(projection.snapshot().suggestedTasks).toEqual([]);
  });

  it('任务会话的回报消息到了：先前的 task_report 部件让给它，只装着它的系统消息整条去掉', () => {
    const { list, add, turn } = events();
    turn();
    add('tasks.suggested', { toolCallId: 'call_suggest_1', turnId: TURN, tasks: [A] });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    add('task.started', { taskId: A.id, sessionId: CHILD });
    add('task.reported', { taskId: A.id, sessionId: CHILD, outcome: 'completed' });
    expect(projectTranscript(list).messages.at(-1)?.parts[0]?.type).toBe('task_report');
    add('user.message', {
      turnId: TURN2,
      content: [{ type: 'text', text: 'Session report' }],
      sentBy: identity,
      from: { sessionId: CHILD, kind: 'report' },
    });
    const messages = projectTranscript(list).messages;
    expect(messages.flatMap((m) => m.parts).some((p) => p.type === 'task_report')).toBe(false);
    expect(messages.at(-1)).toMatchObject({
      role: 'user',
      from: { sessionId: CHILD, kind: 'report' },
    });
  });
});

describe('命令回合与上下文压缩（0.24.0）', () => {
  it('命令开的回合：一条带 command、没有文字的用户消息；压缩部件原位从 running 换成 completed', () => {
    const { list, add } = events();
    add('turn.started', { turnId: TURN, command: { kind: 'compact' } });
    add('session.state_changed', { from: 'idle', to: 'running', reason: 'turn_started' });
    add('context.compacting', { turnId: TURN, compactionId: 'c1', trigger: 'manual' });
    const running = projectTranscript(list).messages;
    expect(running[0]).toMatchObject({ role: 'user', command: { kind: 'compact' }, parts: [] });
    expect(running[1]?.parts).toEqual([
      { type: 'compaction', key: 'c:c1', compactionId: 'c1', trigger: 'manual', status: 'running' },
    ]);
    add('context.compacted', { turnId: TURN, compactionId: 'c1', trigger: 'manual' });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    const done = projectTranscript(list).messages;
    expect(done).toHaveLength(2);
    expect(done[1]?.parts).toMatchObject([{ type: 'compaction', status: 'completed' }]);
  });

  it('普通回合里的自动压缩；没压缩成的在回合结束时去掉', () => {
    const { list, add, turn } = events();
    turn();
    add('context.compacted', { turnId: TURN, compactionId: 'c1', trigger: 'auto' });
    add('context.compacting', { turnId: TURN, compactionId: 'c2', trigger: 'auto' });
    expect(assistantParts(list).map((part) => part.key)).toEqual(['c:c1', 'c:c2']);
    add('turn.finished', { turnId: TURN, outcome: 'failed', durationMs: 5 });
    expect(assistantParts(list)).toEqual([
      { type: 'compaction', key: 'c:c1', compactionId: 'c1', trigger: 'auto', status: 'completed' },
    ]);
    const user = projectTranscript(list).messages[0];
    expect(user).toMatchObject({ role: 'user' });
    expect(user && 'command' in user).toBe(false);
  });
});

describe('会话目标（0.35.0）', () => {
  const goal = {
    objective: '补齐测试',
    status: 'active' as const,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    updatedAt: '2026-10-15T08:00:00.000Z',
  };

  it('设目标的回合：用户消息带 trigger；引擎自己开的回合补一条带 trigger、没有文字的用户消息', () => {
    const { list, add } = events();
    add('user.message', {
      turnId: TURN,
      content: [{ type: 'text', text: '补齐测试' }],
      sentBy: identity,
    });
    add('turn.started', { turnId: TURN, trigger: 'goal' });
    add('session.goal_changed', { goal });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('turn.started', { turnId: TURN2, trigger: 'goal' });
    const { messages, goal: current } = projectTranscript(list);
    expect(messages[0]).toMatchObject({
      role: 'user',
      trigger: 'goal',
      parts: [{ type: 'text', text: '补齐测试' }],
    });
    const continuation = messages.find(
      (message) => 'turnId' in message && message.turnId === TURN2,
    );
    expect(continuation).toMatchObject({ role: 'user', trigger: 'goal', parts: [] });
    expect(current).toEqual(goal);
  });

  it('普通回合没有 trigger；清除目标后 goal 是 undefined', () => {
    const { list, add, turn } = events();
    turn();
    add('session.goal_changed', { goal: { ...goal, status: 'paused' } });
    expect(projectTranscript(list).goal?.status).toBe('paused');
    add('session.goal_changed', { goal: null });
    const { messages, goal: current } = projectTranscript(list);
    expect(messages[0] && 'trigger' in messages[0]).toBe(false);
    expect(current).toBeUndefined();
  });
});

describe('共享任务清单（0.52.0）', () => {
  const OTHER = 'ses_01JA2B3C4D5E6F7G8H9JKMNPR1' as const;
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    subject: `任务 ${id}`,
    status: 'pending' as const,
    blockedBy: [],
    notes: [],
    createdBy: SES,
    createdAt: '2026-10-17T08:00:00.000Z',
    updatedAt: '2026-10-17T08:00:00.000Z',
    ...extra,
  });

  it('没收到过是空数组；每条 tasks.board_updated 整份替换，不并入上一份', () => {
    const { list, add, turn } = events();
    turn();
    expect(projectTranscript(list).taskBoard).toEqual([]);
    add('tasks.board_updated', { tasks: [task('t1'), task('t2', { blockedBy: ['t1'] })] });
    expect(projectTranscript(list).taskBoard.map((item) => item.id)).toEqual(['t1', 't2']);
    add('tasks.board_updated', {
      tasks: [task('t2', { status: 'in_progress', owner: OTHER })],
    });
    expect(projectTranscript(list).taskBoard).toEqual([
      expect.objectContaining({ id: 't2', status: 'in_progress', owner: OTHER }),
    ]);
    add('tasks.board_updated', { tasks: [] });
    expect(projectTranscript(list).taskBoard).toEqual([]);
  });

  it('不产生消息；没有新事件时快照里的清单是同一个数组；reset 清掉', () => {
    const { list, add, turn } = events();
    turn();
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot().messages;
    add('tasks.board_updated', { tasks: [task('t1')] });
    projection.apply(list[list.length - 1] as WevirEvent);
    const first = projection.snapshot();
    expect(first.messages).toEqual(before);
    expect(first.taskBoard).toHaveLength(1);
    expect(projection.snapshot().taskBoard).toBe(first.taskBoard);
    projection.reset();
    expect(projection.snapshot().taskBoard).toEqual([]);
  });
});

describe('输入建议（0.53.0）', () => {
  it('没收到过是 undefined；suggestion.updated 设置，不产生消息；同一回合再来一条是替换', () => {
    const { list, add, turn } = events();
    turn();
    expect(projectTranscript(list).promptSuggestion).toBeUndefined();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 10 });
    const before = projectTranscript(list).messages;
    add('suggestion.updated', { turnId: TURN, text: '跑一下测试' });
    expect(projectTranscript(list).promptSuggestion).toEqual({ turnId: TURN, text: '跑一下测试' });
    expect(projectTranscript(list).messages).toEqual(before);
    add('suggestion.updated', { turnId: TURN, text: '提交吧' });
    expect(projectTranscript(list).promptSuggestion?.text).toBe('提交吧');
  });

  it('用户的新消息、回合重新开始、回合被撤回 / 撤销 / 重做：清掉；别的事件不动它', () => {
    const suggest = (add: ReturnType<typeof events>['add']) =>
      add('suggestion.updated', { turnId: TURN, text: '跑一下测试' });
    const cases: Array<[string, (add: ReturnType<typeof events>['add']) => void]> = [
      [
        'user.message',
        (add) =>
          add('user.message', {
            turnId: TURN2,
            content: [{ type: 'text', text: '好' }],
            sentBy: identity,
          }),
      ],
      [
        'user.steered',
        (add) =>
          add('user.steered', {
            turnId: TURN,
            pendingId: 'pnd_01JA2B3C4D5E6F7G8H9JKMNPQR',
            content: [{ type: 'text', text: '等等' }],
            sentBy: identity,
          }),
      ],
      ['turn.started', (add) => add('turn.started', { turnId: TURN2 })],
      ['turn.rewound', (add) => add('turn.rewound', { turnId: TURN })],
      ['turn.undone', (add) => add('turn.undone', { turnId: TURN })],
      ['turn.redone', (add) => add('turn.redone', { turnId: TURN })],
    ];
    for (const [name, voiding] of cases) {
      const { list, add, turn } = events();
      turn();
      add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 10 });
      suggest(add);
      add('usage.updated', { contextUsed: 1, contextSize: 2 });
      expect(projectTranscript(list).promptSuggestion, name).toBeDefined();
      voiding(add);
      expect(projectTranscript(list).promptSuggestion, name).toBeUndefined();
    }
  });

  it('没有新事件时快照里是同一个对象；reset 清掉', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 10 });
    add('suggestion.updated', { turnId: TURN, text: '跑一下测试' });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const first = projection.snapshot();
    expect(projection.snapshot().promptSuggestion).toBe(first.promptSuggestion);
    projection.reset();
    expect(projection.snapshot().promptSuggestion).toBeUndefined();
  });
});

describe('消息里的图片（0.28.0）', () => {
  const image = {
    type: 'image' as const,
    imageId: 'img_01JA2B3C4D5E6F7G8H9JKMNPQR' as const,
    mimeType: 'image/png' as const,
    size: 42,
    width: 4,
    height: 2,
  };

  it('用户消息：先是文本部件，之后每张图片一个；只有图片时没有文本部件', () => {
    const { list, add } = events();
    add('user.message', {
      turnId: TURN,
      content: [{ type: 'text', text: '看' }, image, { type: 'text', text: '这张' }],
      sentBy: identity,
    });
    add('user.message', { turnId: TURN2, content: [image], sentBy: identity });
    const users = projectTranscript(list).messages.filter((message) => message.role === 'user');
    expect(users[0]?.parts).toEqual([
      { type: 'text', key: 'text', text: '看\n这张', state: 'done' },
      { type: 'image', key: 'image:1', image },
    ]);
    expect(users[1]?.parts).toEqual([{ type: 'image', key: 'image:0', image }]);
  });

  it('粘贴的段落（0.90.0）：文本部件另带按顺序的 segments；没有粘贴的不带', () => {
    const { list, add } = events();
    add('user.message', {
      turnId: TURN,
      content: [
        { type: 'text', text: '为什么失败' },
        { type: 'text', text: 'Error: ENOENT', pasted: true },
      ],
      sentBy: identity,
    });
    const [user] = projectTranscript(list).messages.filter((message) => message.role === 'user');
    expect(user?.parts).toEqual([
      {
        type: 'text',
        key: 'text',
        text: '为什么失败\nError: ENOENT',
        state: 'done',
        segments: [{ text: '为什么失败' }, { text: 'Error: ENOENT', pasted: true }],
      },
    ]);
  });

  it('userContentText 只取文本', () => {
    expect(userContentText([{ type: 'text', text: 'a' }, image, { type: 'text', text: 'b' }])).toBe(
      'a\nb',
    );
    expect(userContentText([image])).toBe('');
  });
});

describe('应用级工具（0.30.0）', () => {
  it('用户消息带 from；ui.show 记成最近一次', () => {
    const { list, add } = events();
    const from = { sessionId: 'ses_01JA2B3C4D5E6F7G8H9JKMNPQS' as const, kind: 'report' as const };
    add('user.message', {
      turnId: TURN,
      content: [{ type: 'text', text: 'r' }],
      sentBy: identity,
      from,
    });
    add('turn.started', { turnId: TURN });
    const first = add('ui.show', { target: { kind: 'files' }, turnId: TURN });
    const last = add('ui.show', { target: { kind: 'file', path: 'a.md', line: 2 } });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const transcript = projection.snapshot();
    expect(transcript.messages[0]).toMatchObject({ role: 'user', from });
    expect(transcript.uiShow).toEqual({ seq: last.seq, ts: last.ts, target: last.payload.target });
    expect(first.seq).toBeLessThan(last.seq);
    expect(transcript.railCards).toEqual([]);
  });

  it('ui.show 的卡片（0.140.0）按第一次请求的先后记进 railCards，不重复', () => {
    const { list, add } = events();
    add('ui.show', { target: { kind: 'card', card: 'verification' } });
    add('ui.show', { target: { kind: 'changes' } });
    add('ui.show', { target: { kind: 'card', card: 'lsp' } });
    add('ui.show', { target: { kind: 'card', card: 'verification' } });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    expect(projection.snapshot().railCards).toEqual(['verification', 'lsp']);
  });
});

describe('撤回回合（0.38.0）', () => {
  it('turn.rewound 去掉那个回合的用户消息、回答与工具；之后同一个回合 ID 不再出现，新回合照常', () => {
    const { list, add, turn } = events();
    turn(TURN, '第一');
    add('assistant.message', { turnId: TURN, messageId: 'm1', text: '答一', replaces: [] });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    turn(TURN2, '第二');
    add('tool.started', {
      turnId: TURN2,
      toolCallId: 'call_1',
      toolName: 'shell',
      display: { kind: 'shell', summary: 'ls' },
    });
    add('tool.finished', { turnId: TURN2, toolCallId: 'call_1', status: 'completed' });
    add('assistant.message', { turnId: TURN2, messageId: 'm2', text: '答二', replaces: [] });
    add('turn.finished', { turnId: TURN2, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    expect(projectTranscript(list).messages).toHaveLength(4);

    add('turn.rewound', { turnId: TURN2 });
    const transcript = projectTranscript(list);
    expect(transcript.messages.map((m) => [m.role, m.role === 'system' ? '' : m.turnId])).toEqual([
      ['user', TURN],
      ['assistant', TURN],
    ]);
    // 撤回之后迟到的同一工具的事件不会把回合找回来。
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    expect(projection.snapshot().messages).toHaveLength(2);
  });
});

describe('撤销与重做回合（0.51.0）', () => {
  /** 两个完成的回合：第一、第二。 */
  function twoTurns() {
    const e = events();
    e.turn(TURN, '第一');
    e.add('assistant.message', { turnId: TURN, messageId: 'm1', text: '答一', replaces: [] });
    e.add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    e.add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    e.turn(TURN2, '第二');
    e.add('assistant.message', { turnId: TURN2, messageId: 'm2', text: '答二', replaces: [] });
    e.add('turn.finished', { turnId: TURN2, outcome: 'completed', durationMs: 5 });
    e.add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    return e;
  }
  const turnsOf = (list: WevirEvent[]) =>
    projectTranscript(list).messages.map((m) => (m.role === 'system' ? '' : m.turnId));

  it('turn.undone 把回合从消息记录里隐藏，turn.redone 带回来；redoTurnIds 记着能重做的，最近撤销的在最后', () => {
    const { list, add } = twoTurns();
    expect(projectTranscript(list).redoTurnIds).toEqual([]);

    add('turn.undone', { turnId: TURN2, files: { status: 'restored', fileCount: 2 } });
    expect(turnsOf(list)).toEqual([TURN, TURN]);
    expect(projectTranscript(list).redoTurnIds).toEqual([TURN2]);

    add('turn.undone', { turnId: TURN });
    expect(turnsOf(list)).toEqual([]);
    expect(projectTranscript(list).redoTurnIds).toEqual([TURN2, TURN]);

    add('turn.redone', { turnId: TURN });
    expect(turnsOf(list)).toEqual([TURN, TURN]);
    expect(projectTranscript(list).redoTurnIds).toEqual([TURN2]);
    add('turn.redone', { turnId: TURN2 });
    expect(turnsOf(list)).toEqual([TURN, TURN, TURN2, TURN2]);
    expect(projectTranscript(list).redoTurnIds).toEqual([]);
  });

  it('撤销之后又开始新回合：撤销的回合一直隐藏，不能重做；新回合照常出现', () => {
    const { list, add, turn } = twoTurns();
    add('turn.undone', { turnId: TURN2 });
    turn('trn_01JA2B3C4D5E6F7G8H9JKMNP03' as TurnId, '第三');
    const transcript = projectTranscript(list);
    expect(transcript.redoTurnIds).toEqual([]);
    expect(transcript.messages.map((m) => [m.role, m.role === 'system' ? '' : m.turnId])).toEqual([
      ['user', TURN],
      ['assistant', TURN],
      ['user', 'trn_01JA2B3C4D5E6F7G8H9JKMNP03'],
      ['assistant', 'trn_01JA2B3C4D5E6F7G8H9JKMNP03'],
    ]);
  });

  it('被撤销的回合又被撤回（编辑重发）：消息去掉，也不能再重做；没有变化的快照沿用同一个对象', () => {
    const { list, add } = twoTurns();
    add('turn.undone', { turnId: TURN2 });
    add('turn.rewound', { turnId: TURN2 });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const transcript = projection.snapshot();
    expect(transcript.redoTurnIds).toEqual([]);
    expect(transcript.messages).toHaveLength(2);
    expect(projection.snapshot()).toBe(transcript);
  });
});

describe('交给用户的文件（0.40.0）', () => {
  const report = { path: 'out/周报.docx', name: '周报.docx', size: 10 };
  const chart = { path: 'chart.png', name: 'chart.png', size: 3, mimeType: 'image/png' };

  it('回合里的 file.shared 是助手消息里当时位置的 files 部件；没有回合时是一条系统消息', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.message', { turnId: TURN, messageId: 'msg_1', text: '写好了。', replaces: [] });
    add('file.shared', { turnId: TURN, files: [report, chart] });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    const shared = add('file.shared', { files: [report] });
    const { messages } = projectTranscript(list);
    const answer = messages.find((m) => m.role === 'assistant');
    expect(answer?.parts.map((p) => p.type)).toEqual(['text', 'files']);
    expect(answer?.parts.at(-1)).toEqual({
      type: 'files',
      key: `f:${list.at(-4)?.seq}`,
      files: [report, chart],
    });
    expect(messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'files', key: `f:${shared.seq}`, files: [report] }],
    });
  });
});

describe('章节（0.82.0）', () => {
  const TURN2 = 'trn_01JA2B3C4D5E6F7G8H9JKMNP02' as TurnId;

  it('chapter.marked 是当时位置的 chapter 部件；chapters 按先后列出，撤销的回合里的不列；没变时是同一个数组', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.message', {
      turnId: TURN,
      messageId: 'msg_1',
      text: '先看代码。',
      replaces: [],
    });
    const impl = add('chapter.marked', { title: '实现', summary: '改协议', turnId: TURN });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    turn(TURN2, '跑测试');
    const verify = add('chapter.marked', { title: '验证', turnId: TURN2 });
    add('turn.finished', { turnId: TURN2, outcome: 'completed', durationMs: 5 });

    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const first = projection.snapshot();
    const answer = first.messages.find((m) => m.role === 'assistant');
    expect(answer?.parts.at(-1)).toEqual({
      type: 'chapter',
      key: `h:${impl.seq}`,
      seq: impl.seq,
      title: '实现',
      summary: '改协议',
    });
    expect(first.chapters.map((c) => [c.title, c.turnId, c.messageId])).toEqual([
      ['实现', TURN, answer?.id],
      ['验证', TURN2, expect.any(String)],
    ]);
    expect(first.chapters[1]?.key).toBe(`h:${verify.seq}`);

    const usage = add('usage.updated', { contextUsed: 10, contextSize: 100 });
    projection.apply(usage);
    expect(projection.snapshot().chapters).toBe(first.chapters);

    const undone = add('turn.undone', { turnId: TURN2 });
    projection.apply(undone);
    expect(projection.snapshot().chapters.map((c) => c.title)).toEqual(['实现']);
  });

  it('没有回合时是一条系统消息；没有章节时 chapters 是空数组', () => {
    const { list, add } = events();
    expect(projectTranscript(list).chapters).toEqual([]);
    add('chapter.marked', { title: '收尾' });
    const transcript = projectTranscript(list);
    expect(transcript.messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'chapter', title: '收尾' }],
    });
    expect(transcript.chapters).toEqual([
      expect.objectContaining({ title: '收尾', messageId: transcript.messages.at(-1)?.id }),
    ]);
    expect(transcript.chapters[0]).not.toHaveProperty('turnId');
  });
});

describe('回合收尾（0.128.0）', () => {
  it('turn.wrap_up 挂在回合当前的助手消息上，后一条替换前一条；插话去掉；撤销的回合不在', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.message', { turnId: TURN, messageId: 'msg_1', text: '改好了。', replaces: [] });
    add('turn.wrap_up', { turnId: TURN, recap: '改好了。' });
    const actions = [{ label: '提交', message: '提交。' }];
    const second = add('turn.wrap_up', {
      turnId: TURN,
      recap: '改好了，还没提交。',
      ask: '要提交吗？',
      actions,
      blocked: true,
    });
    add('assistant.message', {
      turnId: TURN,
      messageId: 'msg_2',
      text: '测试通过。',
      replaces: [],
    });
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });

    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const answers = projection.snapshot().messages.filter((m) => m.role === 'assistant');
    expect(answers).toHaveLength(1);
    expect(answers[0]?.role === 'assistant' && answers[0].wrapUp).toEqual({
      seq: second.seq,
      recap: '改好了，还没提交。',
      ask: '要提交吗？',
      actions,
      blocked: true,
    });

    projection.apply(add('turn.undone', { turnId: TURN }));
    expect(projection.snapshot().messages.some((m) => m.role === 'assistant')).toBe(false);
  });

  it('会话：wrapUp 跟着 turn.wrap_up（不带按钮），用户消息、新回合、插话、撤销或撤回那个回合时去掉', () => {
    const base = { id: SES, lastSeq: 0 } as Session;
    const event = <T extends WevirEventType>(seq: number, type: T, payload: WevirEventPayload<T>) =>
      ({
        seq,
        sessionId: SES,
        ts: '2026-10-13T08:00:00.000Z',
        type,
        source: 'host',
        payload,
      }) as WevirEventOf<T>;
    const on = applySessionEvent(
      base,
      event(1, 'turn.wrap_up', {
        turnId: TURN,
        recap: '还没提交。',
        ask: '要提交吗？',
        actions: [{ label: '提交', message: '提交。' }],
        blocked: true,
      }),
    );
    expect(on.wrapUp).toEqual({
      turnId: TURN,
      recap: '还没提交。',
      ask: '要提交吗？',
      blocked: true,
    });
    const cleared = [
      event(2, 'user.message', {
        turnId: TURN2,
        content: [{ type: 'text', text: '提交。' }],
        sentBy: identity,
      }),
      event(2, 'turn.started', { turnId: TURN2 }),
      event(2, 'turn.undone', { turnId: TURN }),
      event(2, 'turn.rewound', { turnId: TURN }),
      event(2, 'user.steered', {
        turnId: TURN,
        pendingId: 'pnd_01JA2B3C4D5E6F7G8H9JKMNPQR',
        content: [{ type: 'text', text: '等等' }],
        sentBy: identity,
      }),
    ];
    for (const next of cleared) {
      expect(applySessionEvent(on, next).wrapUp, next.type).toBeUndefined();
    }
    expect(applySessionEvent(on, event(2, 'turn.undone', { turnId: TURN2 })).wrapUp).toBe(
      on.wrapUp,
    );
  });

  it('插话之后去掉这个回合的收尾', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.wrap_up', { turnId: TURN, recap: '做到一半。' });
    add('user.steered', {
      turnId: TURN,
      pendingId: 'pnd_01JA2B3C4D5E6F7G8H9JKMNPQR',
      content: [{ type: 'text', text: '先停一下' }],
      sentBy: identity,
    });
    const messages = projectTranscript(list).messages;
    expect(messages.filter((m) => m.role === 'assistant' && m.wrapUp !== undefined)).toEqual([]);
  });
});

describe('审查发现（0.83.0）', () => {
  it('review.findings 是回合里当时位置的 findings 部件，带来源与总体说明', () => {
    const { list, add, turn } = events();
    turn();
    add('assistant.message', {
      turnId: TURN,
      messageId: 'msg_1',
      text: '有一处问题。',
      replaces: [],
    });
    const finding = {
      title: '越界',
      body: '',
      priority: 0,
      path: 'a.ts',
      startLine: 2,
      endLine: 2,
    };
    const reported = add('review.findings', {
      origin: 'review',
      summary: '总体',
      findings: [finding],
      turnId: TURN,
    });
    const { messages } = projectTranscript(list);
    const answer = messages.find((m) => m.role === 'assistant');
    expect(answer?.parts.at(-1)).toEqual({
      type: 'findings',
      key: `r:${reported.seq}`,
      origin: 'review',
      summary: '总体',
      findings: [finding],
    });
  });
});

describe('护栏（0.86.0）', () => {
  it('guardrail.blocked 是回合里当时位置的 guardrail 部件；没有 turnId 时是一条系统消息', () => {
    const { list, add, turn } = events();
    turn();
    const blocked = {
      guardrailId: 'grd_01JA2B3C4D5E6F7G8H9JKMNPQR',
      kind: 'forbidden_command',
      action: 'denied',
      tool: 'Bash',
      command: 'rm -rf build',
      reason: 'Blocked.',
      turnId: TURN,
    } as const;
    const inTurn = add('guardrail.blocked', blocked);
    const { turnId: _turn, ...late } = blocked;
    const after = add('guardrail.blocked', { ...late, kind: 'stop_check', action: 'allowed' });
    const { messages } = projectTranscript(list);
    const answer = messages.find((m) => m.role === 'assistant');
    expect(answer?.parts.at(-1)).toEqual({
      type: 'guardrail',
      key: `g:${inTurn.seq}`,
      blocked,
    });
    expect(messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'guardrail', key: `g:${after.seq}`, blocked: { action: 'allowed' } }],
    });
  });
});

describe('回合后验证（0.65.0）', () => {
  const run = {
    id: 'vrn_01JA2B3C4D5E6F7G8H9JKMNPQR',
    roundId: 'vrd_01JA2B3C4D5E6F7G8H9JKMNPQR',
    checkId: 'chk_01JA2B3C4D5E6F7G8H9JKMNPQR',
    checkRevision: 1,
    name: 'test',
    command: 'pnpm test',
    cwd: '',
    kind: 'test',
    trigger: 'after_turn',
    turnId: TURN,
    status: 'running',
    queuedAt: '2026-10-13T08:00:00.000Z',
  } as const;

  it('记录按 id 替换，验收与修复链取最近一次；没有这些事件时是 undefined', () => {
    const { list, add, turn } = events();
    turn();
    const before = projectTranscript(list);
    expect(before.verification).toBeUndefined();
    add('verification.updated', { run });
    add('acceptance.changed', {
      acceptance: { status: 'verifying', roundId: run.roundId, updatedAt: run.queuedAt },
    });
    add('verification.updated', {
      run: { ...run, status: 'failed', reason: 'exit_code', finishedAt: run.queuedAt },
    });
    add('acceptance.changed', {
      acceptance: { status: 'failed', roundId: run.roundId, updatedAt: run.queuedAt },
    });
    add('repair.updated', {
      repair: {
        id: 'rpr_01JA2B3C4D5E6F7G8H9JKMNPQR',
        roundId: run.roundId,
        originTurnId: TURN,
        status: 'running',
        attempt: 1,
        maxAttempts: 2,
        turnIds: [],
        startedAt: run.queuedAt,
        updatedAt: run.queuedAt,
      },
    });
    const { verification } = projectTranscript(list);
    expect(verification?.acceptance.status).toBe('failed');
    expect(verification?.runs.map((item) => [item.id, item.status])).toEqual([[run.id, 'failed']]);
    expect(verification?.repair).toMatchObject({ status: 'running', attempt: 1 });
    // 验证事件不是消息：消息记录里没有它们。
    expect(projectTranscript(list).messages).toEqual(before.messages);
  });
});

describe('第二意见（0.75.0）', () => {
  const OPINION = 'opn_01JA2B3C4D5E6F7G8H9JKMNPQR' as const;
  const running = {
    id: OPINION,
    sessionId: 'ses_01JA2B3C4D5E6F7G8H9JKMNPZZ' as const,
    providerId: 'claude',
    modelId: 'claude-opus-5-5',
    requestedBy: 'user',
    basis: { head: '4f1c2e9a7b3d5c6e8f0a1b2c3d4e5f6a7b8c9d0e' },
    status: 'running' as const,
    createdAt: '2026-10-20T00:00:00.000Z',
    updatedAt: '2026-10-20T00:00:00.000Z',
  };

  it('发起时在当时的位置加一个 opinion 部件，之后原位换成最新的，不另加部件', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    add('opinion.updated', { opinion: running });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot();
    expect(before.messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'opinion', key: `o:${OPINION}`, opinion: running }],
    });
    expect(before.opinions).toEqual([running]);

    const ready = {
      ...running,
      status: 'ready' as const,
      outcome: 'completed' as const,
      text: '没问题',
    };
    projection.apply(add('opinion.updated', { opinion: ready }));
    const after = projection.snapshot();
    expect(after.messages).toHaveLength(before.messages.length);
    expect(after.messages.at(-1)?.parts).toEqual([
      { type: 'opinion', key: `o:${OPINION}`, opinion: ready },
    ]);
    expect(after.opinions).toEqual([ready]);
    projection.reset();
    expect(projection.snapshot().opinions).toEqual([]);
  });
});

describe('你应该知道（0.79.0）', () => {
  it('insight.updated 按 id 替换，按提出的先后，不进消息流；reset 清掉', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.finished', { turnId: TURN, outcome: 'completed', durationMs: 5 });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const before = projection.snapshot();
    const open = {
      id: 'isg_01JA2B3C4D5E6F7G8H9JKMNPQR' as const,
      turnId: TURN,
      tag: 'heads_up' as const,
      summary: 'agent 改了全局的 npm 设置。',
      title: '全局 npm 设置被改了',
      detail: '写进了 ~/.npmrc。',
      status: 'open' as const,
      throughSeq: 3,
      createdAt: '2026-10-21T00:00:00.000Z',
      updatedAt: '2026-10-21T00:00:00.000Z',
    };
    const second = { ...open, id: 'isg_01JA2B3C4D5E6F7G8H9JKMNPR1' as const };
    projection.apply(add('insight.updated', { insight: open }));
    projection.apply(add('insight.updated', { insight: second }));
    projection.apply(add('insight.updated', { insight: { ...open, status: 'known' } }));
    const after = projection.snapshot();
    expect(after.insights.map((item) => [item.id, item.status])).toEqual([
      [open.id, 'known'],
      [second.id, 'open'],
    ]);
    expect(after.messages).toEqual(before.messages);
    projection.reset();
    expect(projection.snapshot().insights).toEqual([]);
  });
});

describe('重连进度与额度卡片（0.119.0）', () => {
  it('接连的 turn.retrying 合成一个部件，只留最近一次；中间有了输出就另起一个', () => {
    const { list, add, turn } = events();
    turn();
    add('turn.retrying', { turnId: TURN, attempt: 1, maxAttempts: 5, reason: 'disconnected' });
    add('turn.retrying', { turnId: TURN, attempt: 2, maxAttempts: 5, reason: 'disconnected' });
    expect(assistantParts(list)).toEqual([
      { type: 'retry', key: 't:5', attempt: 2, maxAttempts: 5, reason: 'disconnected' },
    ]);
    add('assistant.message', { turnId: TURN, messageId: 'm1', text: '好', replaces: [] });
    add('turn.retrying', { turnId: TURN });
    expect(assistantParts(list).map((part) => [part.type, part.key])).toEqual([
      ['retry', 't:5'],
      ['text', expect.any(String)],
      ['retry', 't:8'],
    ]);
  });

  it('用量上限的错误带 turnId 与 usageLimit；自动继续排上、发出之后卡片记下时刻，继续消息仍在消息里', () => {
    const { list, add, turn } = events();
    turn();
    add('engine.error', {
      category: 'provider',
      message: "You've hit your usage limit.",
      turnId: TURN,
      fatal: false,
      usageLimit: { resetsAt: '2026-10-13T13:00:00.000Z', windowMinutes: 300 },
    });
    add('turn.finished', { turnId: TURN, outcome: 'failed', durationMs: 10 });
    add('session.state_changed', { from: 'running', to: 'idle', reason: 'turn_finished' });
    add('session.auto_continue', { turnId: TURN, resumeAt: '2026-10-13T13:00:30.000Z' });
    let transcript = projectTranscript(list);
    expect(transcript.autoContinue).toEqual({ turnId: TURN, resumeAt: '2026-10-13T13:00:30.000Z' });
    expect(assistantParts(list)).toEqual([
      {
        type: 'error',
        key: 'e:5',
        category: 'provider',
        message: "You've hit your usage limit.",
        fatal: false,
        turnId: TURN,
        usageLimit: { resetsAt: '2026-10-13T13:00:00.000Z', windowMinutes: 300 },
      },
    ]);

    const resumed = add('user.message', {
      turnId: TURN2,
      content: [{ type: 'text', text: 'I hit my usage limit…' }],
      sentBy: identity,
      from: { sessionId: SES, kind: 'report', usageLimit: { turnId: TURN } },
    });
    add('turn.started', { turnId: TURN2 });
    transcript = projectTranscript(list);
    expect(transcript.autoContinue).toBeUndefined();
    expect(
      transcript.messages.find((m) => m.role === 'assistant' && m.turnId === TURN)?.parts[0],
    ).toMatchObject({ type: 'error', resumedAt: resumed.ts });
    expect(transcript.messages.find((m) => m.role === 'user' && m.turnId === TURN2)).toMatchObject({
      role: 'user',
      from: { usageLimit: { turnId: TURN } },
    });
  });

  it.each(['session.handoff', 'session.configured'] as const)(
    '额度路由：%s 保留原因、次数与跳过项，实际切换之后卡片才有目标',
    (kind) => {
      const { list, add, turn } = events();
      turn();
      add('engine.error', {
        category: 'provider',
        message: 'quota',
        fatal: false,
        turnId: TURN,
        usageLimit: {},
      });
      add('turn.finished', { turnId: TURN, outcome: 'failed', durationMs: 10 });
      const failover = { originTurnId: TURN, attempt: 1 };
      const target = {
        providerId: kind === 'session.configured' ? 'deepseek-official' : 'claude',
        modelId: 'other',
      };
      const skipped = [{ providerId: 'full', reason: 'exhausted' }];
      add('routing.decided', {
        turnId: TURN,
        ...failover,
        from: { providerId: 'deepseek-official', modelId: 'deepseek-chat' },
        to: target,
        skipped,
        at: '2026-11-03T00:00:00Z',
      });
      const projection = new TranscriptProjection();
      for (const event of list) projection.apply(event);
      const before = projection.snapshot();
      expect(
        before.messages.flatMap((message) => message.parts).find((part) => part.type === 'error'),
      ).not.toHaveProperty('routedTo');
      const common = { reason: 'usage_limit' as const, failover };
      const switched =
        kind === 'session.configured'
          ? add(kind, { ...common, modelId: target.modelId })
          : add(kind, {
              ...common,
              from: {
                providerId: 'deepseek-official',
                modelId: 'deepseek-chat',
                engineSessionId: 'a',
              },
              to: { ...target, engineSessionId: 'b' },
              resumed: false,
              strategy: 'full_thread_summary',
              items: 0,
              omittedItems: 0,
            });
      projection.apply(switched);
      const after = projection.snapshot();
      expect(
        after.messages.flatMap((message) => message.parts).find((part) => part.type === 'error'),
      ).toMatchObject({ routedTo: target });
      expect(
        before.messages.flatMap((message) => message.parts).find((part) => part.type === 'error'),
      ).not.toHaveProperty('routedTo');
      expect(after.messages.at(-1)?.parts).toMatchObject([{ notice: { ...common, skipped } }]);
      projection.reset();
      for (const event of list) projection.apply(event);
      expect(projection.snapshot()).toEqual(after);
      const manual = add('session.configured', { modelId: 'manual' });
      projection.apply(manual);
      expect(projection.snapshot().messages.at(-1)?.parts[0]).not.toHaveProperty('notice.skipped');
      expect(projection.snapshot().messages.at(-1)?.parts[0]).not.toHaveProperty('notice.reason');
    },
  );

  it('无目标的决定与没有原因的旧接力不生成自动接力结果', () => {
    const { list, add, turn } = events();
    turn();
    add('engine.error', {
      category: 'provider',
      message: 'quota',
      fatal: false,
      turnId: TURN,
      usageLimit: {},
    });
    add('routing.decided', {
      turnId: TURN,
      originTurnId: TURN,
      attempt: 0,
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat' },
      to: null,
      skipped: [],
      at: '2026-11-03T00:00:00Z',
    });
    add('session.handoff', {
      from: { providerId: 'deepseek-official', modelId: 'deepseek-chat', engineSessionId: 'a' },
      to: { providerId: 'claude', modelId: 'm', engineSessionId: 'b' },
      resumed: false,
      strategy: 'full_thread_summary',
      items: 0,
      omittedItems: 0,
    });
    expect(assistantParts(list)[0]).not.toHaveProperty('routedTo');
    expect(projectTranscript(list).messages.at(-1)?.parts[0]).not.toHaveProperty('notice.reason');
  });

  it('模型错误保留恢复动作与回合，隐藏继续消息保留来源供界面识别', () => {
    const { list, add, turn } = events();
    turn();
    add('engine.error', {
      category: 'provider',
      message: 'Incomplete response returned, reason: max_output_tokens',
      turnId: TURN,
      fatal: false,
    });
    add('turn.finished', { turnId: TURN, outcome: 'failed', durationMs: 10 });
    add('user.message', {
      turnId: TURN2,
      content: [{ type: 'text', text: 'Please continue from where you left off.' }],
      sentBy: identity,
      from: { sessionId: SES, kind: 'report', retry: { turnId: TURN } },
    });
    add('turn.started', { turnId: TURN2 });
    const transcript = projectTranscript(list);
    expect(transcript.messages.find((m) => m.role === 'assistant')?.parts).toMatchObject([
      { type: 'error', turnId: TURN, recovery: 'continue' },
    ]);
    expect(transcript.messages.find((m) => m.role === 'user' && m.turnId === TURN2)).toMatchObject({
      from: { retry: { turnId: TURN } },
    });
  });

  it('会话：auto_continue 打开、关掉，新的回合开始时去掉', () => {
    const base = { id: SES, lastSeq: 0 } as Session;
    const event = <T extends WevirEventType>(seq: number, type: T, payload: WevirEventPayload<T>) =>
      ({
        seq,
        sessionId: SES,
        ts: '2026-10-13T08:00:00.000Z',
        type,
        source: 'host',
        payload,
      }) as WevirEventOf<T>;
    const on = applySessionEvent(
      base,
      event(1, 'session.auto_continue', { turnId: TURN, resumeAt: '2026-10-13T13:00:30.000Z' }),
    );
    expect(on.autoContinue).toEqual({ turnId: TURN, resumeAt: '2026-10-13T13:00:30.000Z' });
    expect(
      applySessionEvent(on, event(2, 'session.auto_continue', { turnId: TURN, resumeAt: null }))
        .autoContinue,
    ).toBeUndefined();
    expect(applySessionEvent(on, event(2, 'turn.started', { turnId: TURN2 })).autoContinue).toBe(
      undefined,
    );
  });
});

describe('生命周期钩子结果', () => {
  it('按事件顺序投影回合与无回合的结果；重放和增量一致', () => {
    const { list, add, turn } = events();
    turn();
    const outcome = {
      event: 'UserPromptSubmit',
      action: 'blocked',
      command: 'node check.js',
      reason: 'Stop here',
      turnId: TURN,
    };
    const blocked = add('hook.outcome', outcome);
    add('turn.finished', { turnId: TURN, outcome: 'cancelled', durationMs: 1 });
    const { turnId: _turnId, ...outside } = outcome;
    const context = add('hook.outcome', { ...outside, action: 'context' });
    const projection = new TranscriptProjection();
    for (const event of list) projection.apply(event);
    const transcript = projectTranscript(list);
    expect(projection.snapshot()).toEqual(transcript);
    expect(transcript.messages.find((message) => message.role === 'assistant')?.parts).toEqual([
      { type: 'hook', key: `hook:${blocked.seq}`, outcome },
    ]);
    expect(transcript.messages.at(-1)).toMatchObject({
      role: 'system',
      parts: [{ type: 'hook', key: `hook:${context.seq}`, outcome: { action: 'context' } }],
    });
  });
});

it('消息仅在变化时复制数组，旧快照不变；章节按消息顺序，撤销/重做/撤回与重置保持一致', () => {
  const e = events();
  e.turn(TURN);
  e.add('chapter.marked', { turnId: TURN, title: 'first' });
  e.add('assistant.message', { turnId: TURN, messageId: 'one', text: 'old', replaces: [] });
  const projection = new TranscriptProjection();
  for (const event of e.list) projection.apply(event);
  const first = projection.snapshot();
  projection.apply(e.add('session.title_changed', { title: 'new title', source: 'user' }));
  expect(projection.snapshot().messages).toBe(first.messages);
  projection.apply(
    e.add('assistant.message', { turnId: TURN, messageId: 'one', text: 'new', replaces: [] }),
  );
  const changed = projection.snapshot();
  expect(changed.messages).not.toBe(first.messages);
  expect(first.messages[1]?.parts.find((part) => part.type === 'text')?.text).toBe('old');
  expect(changed.chapters).toBe(first.chapters);
  projection.apply(e.add('turn.started', { turnId: TURN2 }));
  projection.apply(e.add('chapter.marked', { turnId: TURN2, title: 'second' }));
  projection.apply(e.add('chapter.marked', { turnId: TURN, title: 'late first' }));
  expect(projection.snapshot().chapters.map((chapter) => chapter.title)).toEqual([
    'first',
    'late first',
    'second',
  ]);
  projection.apply(e.add('turn.undone', { turnId: TURN }));
  expect(projection.snapshot().chapters.map((chapter) => chapter.title)).toEqual(['second']);
  projection.apply(e.add('turn.redone', { turnId: TURN }));
  expect(projection.snapshot().chapters).toHaveLength(3);
  projection.apply(e.add('turn.rewound', { turnId: TURN }));
  expect(projection.snapshot().chapters.map((chapter) => chapter.title)).toEqual(['second']);
  projection.reset();
  expect(projection.snapshot().chapters).toEqual([]);
});
