// 会话的“未读”标记（T5.2）：本机记下每个会话看过的最后一个事件 seq，会话最近活动的 seq（0.147.0，`sessionActivitySeq`）比它大
// 就算未读：引擎重启、关闭、恢复这类 Host 自己的事件只推进 lastSeq，不让看过的会话变回未读。第一次见到的会话以当时的 lastSeq
// 为起点（不把历史会话全标成未读）；打开会话时更新。只存在本机的 localStorage，不同步到其他设备。

import { sessionActivitySeq } from '@wevir/client-sdk';
import type { Session } from '@wevir/protocol';
import { useSyncExternalStore } from 'react';
import { createPersistedStore } from '@/lib/store';

type SeenMap = Readonly<Record<string, number>>;

const seen = createPersistedStore<SeenMap>('wevir.sessions-seen.v1', {}, (raw) =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? Object.fromEntries(
        Object.entries(raw).filter(
          (entry): entry is [string, number] => typeof entry[1] === 'number',
        ),
      )
    : undefined,
);

/** 读到新的会话列表时调用：给没见过的会话记起点，并清掉列表里已经没有的会话。 */
export function recordBaselines(sessions: readonly Session[]): void {
  seen.set((current) => {
    const next: Record<string, number> = {};
    for (const session of sessions) next[session.id] = current[session.id] ?? session.lastSeq;
    return next;
  });
}

export function getSeenSeq(sessionId: string): number | undefined {
  return seen.get()[sessionId];
}

export function markSeen(session: Session): void {
  if (seen.get()[session.id] === session.lastSeq) return;
  seen.set((current) => ({ ...current, [session.id]: session.lastSeq }));
}

/** 标记为未读：记的位置退到最近活动之前，最近活动的 seq 就比它大；会话再被打开时照常记为已读。 */
export function markUnread(session: Session): void {
  const before = Math.max(0, sessionActivitySeq(session) - 1);
  if (seen.get()[session.id] === before) return;
  seen.set((current) => ({ ...current, [session.id]: before }));
}

export function isUnread(map: SeenMap, session: Session): boolean {
  const last = map[session.id];
  return last !== undefined && sessionActivitySeq(session) > last;
}

export const useSeenSessions = seen.use;

/** 一个会话是否未读。打开着的会话每条事件都会记一次已读，只订阅这一个布尔值的组件不跟着重渲染。 */
export function useUnread(session: Session): boolean {
  return useSyncExternalStore(seen.subscribe, () => isUnread(seen.get(), session));
}
