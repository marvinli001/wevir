// 实时清单与“这一轮”回顾（U20，desktop-tokens.md §25；2026-11-02 起清单画在消息流里回合末尾）的纯逻辑：最近一个回合的清单、进度、收起规则与回顾的素材。

import type { ChatMessage, Transcript } from '@wevir/client-sdk';
import type { TodoItem, TurnId } from '@wevir/protocol';
import { groupWork, tallyWork, workSummary } from './tool-model';

export type TodoStatus = 'completed' | 'in_progress' | 'pending';

/** `TodoItem.status` 是引擎原值（已见 pending / in_progress / completed），认不出的按未开始算。 */
export function todoStatus(item: Pick<TodoItem, 'status'>): TodoStatus {
  const status = item.status.toLowerCase().replace(/[-\s]/g, '_');
  if (status === 'completed' || status === 'done') return 'completed';
  if (status === 'in_progress' || status === 'inprogress' || status === 'active') {
    return 'in_progress';
  }
  return 'pending';
}

/** 取消了的一项（OpenCode 的 todowrite 有 `cancelled`）：不再是要做的事，清单与进度里都不算。 */
function todoCancelled(item: Pick<TodoItem, 'status'>): boolean {
  const status = item.status.toLowerCase();
  return status === 'cancelled' || status === 'canceled';
}

export interface TurnTodos {
  turnId: TurnId;
  items: readonly TodoItem[];
  /** 这个回合还在进行。 */
  active: boolean;
  /**
   * 这个回合自己做完收了尾（`completed`，不是被停、出错或中断）：模型常常忙完了不再回头更新清单，没标完的项这时按“已做完”
   * 显示（`settled`）。回合没正常结束时仍照原样，不替模型改。
   */
  finishedWell: boolean;
}

function lastTurnId(messages: readonly ChatMessage[]): TurnId | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as ChatMessage;
    if (message.role !== 'system') return message.turnId;
  }
  return undefined;
}

/**
 * 一个回合的清单（不含取消了的项）；回合没有清单（或清单是空的、全取消了）时是 undefined。`messages` 可以是整个会话的，
 * 只看这个回合的。
 */
export function turnTodos(
  messages: readonly ChatMessage[],
  turnId: TurnId,
  active: boolean,
): TurnTodos | undefined {
  for (const message of messages) {
    if (message.role === 'system' || message.turnId !== turnId) continue;
    const part = message.parts.find((candidate) => candidate.type === 'todo');
    const items = part?.type === 'todo' ? part.items.filter((item) => !todoCancelled(item)) : [];
    if (items.length > 0) {
      return {
        turnId,
        items,
        active,
        finishedWell:
          !active &&
          messages.some(
            (candidate) =>
              candidate.role === 'assistant' &&
              candidate.turnId === turnId &&
              candidate.finished?.outcome === 'completed',
          ),
      };
    }
  }
  return undefined;
}

/** 会话最近一个回合的清单；那个回合没有清单时是 undefined，更早回合的清单不算。 */
export function latestTodos(
  transcript: Pick<Transcript, 'messages' | 'activeTurnId'>,
): TurnTodos | undefined {
  const turnId = lastTurnId(transcript.messages);
  if (turnId === undefined) return undefined;
  return turnTodos(transcript.messages, turnId, transcript.activeTurnId === turnId);
}

export interface TodoProgress {
  done: number;
  total: number;
  /** 进行中的第一项。 */
  current: TodoItem | undefined;
}

/** `settled`：回合自己做完收了尾，没标完的也算做完（见 `TurnTodos.finishedWell`）。 */
export function todoProgress(items: readonly TodoItem[], settled = false): TodoProgress {
  return {
    done: settled ? items.length : items.filter((item) => todoStatus(item) === 'completed').length,
    total: items.length,
    current: settled ? undefined : items.find((item) => todoStatus(item) === 'in_progress'),
  };
}

export const TODO_FOLD_THRESHOLD = 5;

/** 长清单收起时保留当前项和上下文；全部完成时显示末尾。 */
export function visibleTodos({ items, finishedWell }: TurnTodos, open: boolean) {
  if (open || items.length <= TODO_FOLD_THRESHOLD) return items;
  const { current } = todoProgress(items, finishedWell);
  const focus = current
    ? items.indexOf(current)
    : finishedWell
      ? -1
      : items.findIndex((item) => todoStatus(item) !== 'completed');
  const start = focus < 0 ? items.length - 3 : Math.max(0, Math.min(focus - 1, items.length - 3));
  return items.slice(start, start + 3);
}

/**
 * 一项在卡片上的样子：回合自己做完收了尾（`finishedWell`）时没标完的显示成做完（`settled`，比真正标完的淡一点）；回合是被停、
 * 出错或中断的，还是“进行中”的不再转圈（`stalled`），没开始的照旧，不替模型改成完成。
 */
export function todoRowState(
  item: Pick<TodoItem, 'status'>,
  turnActive: boolean,
  finishedWell = false,
): TodoStatus | 'stalled' | 'settled' {
  const status = todoStatus(item);
  if (status === 'completed' || turnActive) return status;
  if (finishedWell) return 'settled';
  return status === 'in_progress' ? 'stalled' : status;
}

/** 回顾的素材：有清单时是进度，没有时是这一轮最近一个工作组的摘要（不算等审批的工具）；都没有时是 undefined。 */
export type Recap = { kind: 'todos'; progress: TodoProgress } | { kind: 'work'; summary: string };

export function turnRecap(
  transcript: Pick<Transcript, 'messages' | 'activeTurnId'>,
): Recap | undefined {
  const todos = latestTodos(transcript);
  if (todos) return { kind: 'todos', progress: todoProgress(todos.items) };
  const turnId = lastTurnId(transcript.messages);
  if (turnId === undefined) return undefined;
  const parts = transcript.messages.flatMap((message) =>
    message.role === 'assistant' && message.turnId === turnId ? message.parts : [],
  );
  const work = groupWork(parts).findLast((item) => item.kind === 'work');
  if (work?.kind !== 'work') return undefined;
  // 卡片问的那个工具（等审批）还没做，不算进“这一轮做了什么”。
  const done = work.entries.filter(
    (entry) => entry.type !== 'tool' || entry.status !== 'awaiting_approval',
  );
  const summary = workSummary(tallyWork(done, transcript.activeTurnId === turnId));
  return summary === '' ? undefined : { kind: 'work', summary };
}
