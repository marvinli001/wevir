import type { AssistantChatMessage, UserChatMessage } from '@wevir/client-sdk';
import { MESSAGE_TEXT_MAX_LENGTH, type Session } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import type { PaneContext } from '@/layout/pane-registry';
import { contextMergePair, mergedTurnIds, mergePreview, mergeTurns } from './context-merge';
import { appendQuote } from './selection-model';

const now = '2026-10-15T00:00:00.000Z';
const source: Session = {
  id: 'ses_source',
  workspaceId: 'ws_1',
  cwd: '/w',
  engine: { kind: 'echo', sessionId: 'source' },
  providerId: 'echo',
  modelId: 'm',
  title: '方案',
  titleSource: 'first_prompt',
  state: 'idle',
  createdAt: now,
  updatedAt: now,
  lastSeq: 5,
};
const target: Session = { ...source, id: 'ses_target' };
const context: PaneContext = {
  entry: {
    workspace: { id: 'ws_1', rootPath: '/w', displayName: 'W', createdAt: now, updatedAt: now },
    sessions: [source, target],
  },
  sessionId: target.id,
  childId: undefined,
};

const text = (text: string) => ({ type: 'text', key: text, state: 'done', text }) as const;
const user: UserChatMessage = {
  id: 'u',
  role: 'user',
  turnId: 'trn_a',
  seqRange: [1, 1],
  ts: now,
  parts: [text('问题')],
};
const assistant: AssistantChatMessage = {
  id: 'a',
  role: 'assistant',
  turnId: user.turnId,
  seqRange: [2, 5],
  parts: [text('回答')],
  finished: { outcome: 'completed', durationMs: 5 },
};
const turn = { id: user.turnId, number: 1, question: '问题', answer: '回答' };
const draft = { text: '已有草稿', pastes: [], attachments: [] };

describe('合并上下文', () => {
  it('只允许项目中两个不同的可写普通会话，按当前列表判断状态', () => {
    expect(contextMergePair(source, context)).toEqual({ source, target });
    expect(contextMergePair(target, context)).toHaveProperty('disabled');
    expect(contextMergePair(source, { ...context, sessionId: undefined })).toEqual({
      disabled: 'mergeContext.noMain',
    });
    expect(contextMergePair({ ...source, workspaceId: 'ws_2' }, context)).toEqual({
      disabled: 'mergeContext.sameProject',
    });
    const readOnly = { reason: 'imported', message: '', since: now } as const;
    for (const sessions of [
      [target],
      [{ ...source, readOnly }, target],
      [source, { ...target, readOnly }],
      [{ ...source, side: true as const }, target],
      [source, { ...target, parentSessionId: source.id }],
      [{ ...source, archivedAt: now }, target],
    ]) {
      const entry = context.entry && { ...context.entry, sessions };
      expect(contextMergePair(source, { ...context, entry })).toHaveProperty('disabled');
    }
  });

  it('只取用户正文、本人插话与最终回答，忽略系统提示、代发、粘贴、审批、工具和思考', () => {
    const segments = [{ text: '问题' }, { text: '粘贴', pasted: true as const }];
    expect(
      mergeTurns([
        { ...user, parts: [{ ...text('问题\n粘贴'), segments }] },
        { id: 's', role: 'system', parts: [text('系统')], seqRange: [2, 2] },
        { ...user, from: { sessionId: 'ses_x', kind: 'message' }, parts: [text('代发')] },
        { ...user, declinedApproval: 'apr_x', parts: [text('审批')] },
        { ...user, steered: true, parts: [text('补充')] },
        {
          ...assistant,
          parts: [
            text('进度'),
            { ...text('思考'), type: 'reasoning' },
            {
              type: 'tool',
              key: 'tool',
              toolCallId: 'tool',
              toolName: 'shell',
              display: { kind: 'shell', command: '命令' },
              status: 'completed',
              input: { value: '日志' },
              startedAt: now,
            },
            text('回答'),
          ],
        },
      ]),
    ).toEqual([{ ...turn, question: '问题\n\n补充' }]);
  });

  it('跳过未结束、失败、中断、取消和流式输出，正文为空时可带回已完成的收尾摘要', () => {
    expect(mergeTurns([user, { ...assistant, finished: undefined }])).toEqual([]);
    for (const outcome of ['failed', 'interrupted', 'cancelled'] as const) {
      const finished = { outcome, durationMs: 1 };
      expect(mergeTurns([user, { ...assistant, finished }])).toEqual([]);
    }
    const parts = [{ ...text('增量'), state: 'streaming' as const }];
    expect(mergeTurns([user, { ...assistant, parts }])).toEqual([]);
    const wrapUp = { seq: 4, recap: '结论' };
    expect(mergeTurns([user, { ...assistant, parts: [], wrapUp }])).toEqual([
      { ...turn, answer: '结论' },
    ]);
  });

  it('预览就是追加到草稿的引用，已添加的回合在草稿、排队和发送后都能识别', () => {
    const next = { ...turn, id: 'trn_b' as const, number: 3, answer: '结论' };
    const preview = mergePreview(source, [turn, next], draft, false);
    const inserted = appendQuote(draft.text, preview?.text ?? '')?.text ?? '';
    expect(inserted).toBe(`已有草稿\n\n${preview?.quote}`);
    expect(inserted).toContain('来源会话 · 方案 #ses_source');
    expect(inserted).toMatch(/第 1 回合.*问题.*回答.*第 3 回合.*结论/s);
    const empty = { messages: [], pendingMessages: [] };
    const ids = new Set(['trn_a', 'trn_b']);
    expect(mergedTurnIds({ ...draft, text: inserted }, empty)).toEqual(ids);
    const messages = [{ ...user, parts: [text(inserted)] }];
    expect(mergedTurnIds(draft, { ...empty, messages })).toEqual(ids);
    expect(mergedTurnIds(draft, { ...empty, messages: [user] })).toEqual(new Set([user.turnId]));
    expect(
      mergedTurnIds(draft, {
        messages: [],
        pendingMessages: [
          {
            id: 'pnd_x',
            content: [{ type: 'text', text: inserted }],
            delivery: 'queue',
            status: 'waiting',
            sentBy: { clientKind: 'desktop', clientId: 'c', deviceId: 'd' },
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
    ).toEqual(ids);
    const answer = mergePreview(source, [turn], draft, true);
    expect(answer?.quote).toContain('回答');
    expect(answer?.quote).not.toContain('问题');
  });

  it('保留长回答的首尾、标出截断，按最终引用和原草稿中的粘贴块限制长度', () => {
    const long = { ...turn, answer: `开头${'文'.repeat(9000)}结论` };
    const preview = mergePreview(source, [long], draft, false);
    expect(preview?.truncated).toBe(true);
    expect(preview?.quote).toMatch(/开头.*内容已截断.*结论/s);
    expect(mergePreview(source, [long, long, long], draft, false)?.issue).toBeTruthy();
    const pastes = [{ key: 'k', text: 'x'.repeat(MESSAGE_TEXT_MAX_LENGTH - 20) }];
    expect(mergePreview(source, [turn], { ...draft, pastes }, false)?.issue).toBeTruthy();
    expect(mergePreview(source, [], draft, false)).toBeUndefined();
  });
});
