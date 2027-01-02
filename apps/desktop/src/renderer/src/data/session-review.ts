import { sessionActivitySeq } from '@wevir/client-sdk';
import type { Session } from '@wevir/protocol';
import { createPersistedStore } from '@/lib/store';
import { getSeenSeq } from './seen-sessions';

export type Reviews = Readonly<Record<string, { seq: number; settled: boolean }>>;

export const sessionReviews = createPersistedStore<Reviews | null>(
  'wevir.session-review.v1',
  null,
  (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    return Object.fromEntries(
      Object.entries(raw).filter(
        ([, value]) => Number.isSafeInteger(value?.seq) && typeof value?.settled === 'boolean',
      ),
    );
  },
);

// 首次升级时跳过已读的历史会话，避免批量收起列表一次列出全部历史。
export function initializeReviews(sessions: readonly Session[]): void {
  if (sessionReviews.get() !== null) return;
  const initial: Record<string, { seq: number; settled: boolean }> = {};
  for (const session of sessions) {
    const seq = sessionActivitySeq(session);
    if (session.state === 'idle' && seq > 1 && (getSeenSeq(session.id) ?? 0) >= seq)
      initial[session.id] = { seq, settled: false };
  }
  sessionReviews.set(initial);
}

export function reviewSessions(sessions: readonly Session[], settled: boolean): void {
  sessionReviews.set((current) => {
    const next = { ...current };
    for (const session of sessions)
      next[session.id] = { seq: sessionActivitySeq(session), settled };
    return next;
  });
}
