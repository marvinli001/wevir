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

// 只在升级时沿用已有的阅读位置。此后即使一直看着会话，阅读位置也不能替代验收。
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
