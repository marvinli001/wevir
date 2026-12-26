import type { ChatMessage, ChatPart, ChatPartOf } from '@wevir/client-sdk';
import type { TodoItem, TurnId } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import {
  latestTodos,
  todoProgress,
  todoRowState,
  todoStatus,
  turnRecap,
  visibleTodos,
} from './todo-model';

const T1 = 'trn_1' as TurnId;
const T2 = 'trn_2' as TurnId;
const TS = '2026-10-15T08:00:00.000Z';

const user = (turnId: TurnId): ChatMessage => ({
  id: `u:${turnId}`,
  role: 'user',
  turnId,
  parts: [{ type: 'text', key: 'x', text: 'go', state: 'done' }],
  seqRange: [1, 1],
  ts: TS,
});
const assistant = (
  turnId: TurnId,
  parts: ChatPart[],
  id = `a:${turnId}`,
  outcome?: 'completed' | 'interrupted' | 'cancelled',
): ChatMessage => ({
  id,
  role: 'assistant',
  turnId,
  parts,
  seqRange: [2, 3],
  ...(outcome !== undefined && { finished: { outcome, durationMs: 1000 } }),
});
const todo = (...statuses: string[]): ChatPart => ({
  type: 'todo',
  key: 'todo',
  items: statuses.map((status, index) => ({ content: `step ${index + 1}`, status })),
});
const tool = (id: string, kind: 'read' | 'shell'): ChatPart => ({
  type: 'tool',
  key: `t:${id}`,
  toolCallId: id,
  toolName: kind,
  display: { kind },
  status: 'completed',
  input: {},
  startedAt: TS,
});
const items = (...statuses: string[]): TodoItem[] =>
  statuses.map((status, index) => ({ content: `s${index}`, status }));

describe('todoStatus', () => {
  it('认得 Codex 与 dsh 的写法，认不出的按未开始', () => {
    expect(
      ['completed', 'in_progress', 'inProgress', 'pending', 'blocked'].map((status) =>
        todoStatus({ status }),
      ),
    ).toEqual(['completed', 'in_progress', 'in_progress', 'pending', 'pending']);
  });
});

describe('latestTodos', () => {
  it('取最近一个回合的清单；那个回合没有清单时不显示更早回合的', () => {
    const first = [user(T1), assistant(T1, [todo('completed', 'in_progress')])];
    expect(latestTodos({ messages: first, activeTurnId: T1 })).toMatchObject({
      turnId: T1,
      active: true,
      items: [{ status: 'completed' }, { status: 'in_progress' }],
    });
    expect(latestTodos({ messages: [...first, user(T2)], activeTurnId: T2 })).toBeUndefined();
    expect(
      latestTodos({ messages: [user(T1), assistant(T1, [todo()])], activeTurnId: undefined }),
    ).toBeUndefined();
  });

  it('回合自己做完收了尾（completed）才算 finishedWell：进行中、被停、中断的都不算', () => {
    const run = (outcome: 'completed' | 'interrupted' | 'cancelled' | undefined, active?: TurnId) =>
      latestTodos({
        messages: [user(T1), assistant(T1, [todo('completed', 'in_progress')], 'a', outcome)],
        activeTurnId: active,
      })?.finishedWell;
    expect(run('completed')).toBe(true);
    expect(run('cancelled')).toBe(false);
    expect(run('interrupted')).toBe(false);
    expect(run(undefined)).toBe(false);
    expect(run('completed', T1)).toBe(false);
  });

  it('取消了的项不算：做完其余的就是全部完成；全取消了时不显示', () => {
    const messages = [user(T1), assistant(T1, [todo('completed', 'cancelled', 'completed')])];
    const todos = latestTodos({ messages, activeTurnId: T1 });
    expect(todos?.items.map((item) => item.status)).toEqual(['completed', 'completed']);
    expect(todoProgress(todos?.items ?? [])).toMatchObject({ done: 2, total: 2 });
    expect(turnRecap({ messages, activeTurnId: T1 })).toEqual({
      kind: 'todos',
      progress: { done: 2, total: 2, current: undefined },
    });
    expect(
      latestTodos({ messages: [user(T1), assistant(T1, [todo('cancelled')])], activeTurnId: T1 }),
    ).toBeUndefined();
  });

  it('插话分出的后一条助手消息也算同一个回合', () => {
    const messages = [
      user(T1),
      assistant(T1, [tool('a', 'read')], 'a1'),
      assistant(T1, [todo('pending')], 'a2'),
    ];
    expect(latestTodos({ messages, activeTurnId: undefined })?.active).toBe(false);
  });
});

describe('进度与收起', () => {
  it('超过五项保留当前项附近三项，展开、任务推进与结束切换不丢项', () => {
    const list = items('done', 'done', 'done', 'active', 'pending', 'pending', 'pending');
    const todos = { items: list, turnId: T1, active: true, finishedWell: false };
    expect(visibleTodos({ ...todos, items: list.slice(0, 5) }, false)).toHaveLength(5);
    expect(visibleTodos(todos, false)).toEqual(list.slice(2, 5));
    expect(visibleTodos(todos, true)).toBe(list);
    expect(visibleTodos({ ...todos, active: false, finishedWell: true }, false)).toEqual(
      list.slice(-3),
    );
    const pending = items(...Array(6).fill('pending'));
    expect(visibleTodos({ ...todos, items: pending }, false)).toEqual(pending.slice(0, 3));
  });
  it('进度与进行中的那项', () => {
    expect(todoProgress(items('completed', 'in_progress', 'pending'))).toEqual({
      done: 1,
      total: 3,
      current: { content: 's1', status: 'in_progress' },
    });
  });

  it('回合自己做完收了尾：没标完的项显示成做完，进度也算做完；真正标完的不变', () => {
    expect(todoRowState({ status: 'in_progress' }, false, true)).toBe('settled');
    expect(todoRowState({ status: 'pending' }, false, true)).toBe('settled');
    expect(todoRowState({ status: 'completed' }, false, true)).toBe('completed');
    // 回合还在进行时不改。
    expect(todoRowState({ status: 'in_progress' }, true, true)).toBe('in_progress');
    expect(todoProgress(items('completed', 'in_progress', 'pending'), true)).toEqual({
      done: 3,
      total: 3,
      current: undefined,
    });
  });

  it('回合结束后还在“进行中”的一项不再转圈，没开始的照旧', () => {
    expect(todoRowState({ status: 'in_progress' }, true)).toBe('in_progress');
    expect(todoRowState({ status: 'in_progress' }, false)).toBe('stalled');
    expect(todoRowState({ status: 'pending' }, false)).toBe('pending');
    expect(todoRowState({ status: 'completed' }, false)).toBe('completed');
  });
});

describe('turnRecap', () => {
  it('有清单时是进度，没有时是最近一个工作组的摘要，都没有时不显示', () => {
    expect(
      turnRecap({
        messages: [user(T1), assistant(T1, [todo('completed', 'in_progress')])],
        activeTurnId: T1,
      }),
    ).toMatchObject({ kind: 'todos', progress: { done: 1, total: 2 } });
    const recap = turnRecap({
      messages: [user(T1), assistant(T1, [tool('a', 'read'), tool('b', 'shell')])],
      activeTurnId: T1,
    });
    expect(recap?.kind).toBe('work');
    expect(recap?.kind === 'work' && recap.summary).toBeTruthy();
    expect(turnRecap({ messages: [user(T1)], activeTurnId: T1 })).toBeUndefined();
  });

  it('等审批的命令不算进回顾：卡片问的就是它', () => {
    const waiting: ChatPart = {
      ...(tool('c', 'shell') as ChatPartOf<'tool'>),
      status: 'awaiting_approval',
    };
    const recap = turnRecap({
      messages: [user(T1), assistant(T1, [tool('b', 'shell'), waiting])],
      activeTurnId: T1,
    });
    expect(recap).toEqual({ kind: 'work', summary: '运行了 1 条命令' });
    expect(
      turnRecap({ messages: [user(T1), assistant(T1, [waiting])], activeTurnId: T1 }),
    ).toBeUndefined();
  });
});
