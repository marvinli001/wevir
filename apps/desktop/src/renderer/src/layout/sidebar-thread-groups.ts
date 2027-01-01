import { type Session, SessionIdSchema, WorkspaceIdSchema } from '@wevir/protocol';
import { z } from 'zod';
import { createPersistedStore, createStore } from '@/lib/store';

export const GROUP_NAME_MAX = 80;
const groupSchema = z.object({
  id: z.string().min(1),
  workspaceId: WorkspaceIdSchema,
  name: z.string().trim().min(1).max(GROUP_NAME_MAX),
  sessionIds: z.array(SessionIdSchema).min(1),
  collapsed: z.boolean(),
});
export type ThreadGroup = z.infer<typeof groupSchema>;

export const threadGroups = createPersistedStore<readonly ThreadGroup[]>(
  'wevir.thread-groups.v1',
  [],
  (raw) =>
    Array.isArray(raw) ? raw.flatMap((item) => groupSchema.safeParse(item).data ?? []) : undefined,
);

type Thread = Pick<Session, 'workspaceId' | 'id'>;
export const groupRequest = createStore<{ session: Thread } | { group: ThreadGroup } | undefined>(
  undefined,
);

/** 只记录线程根。移走最后一个成员时一并移除空组，加入已有组时展开它。 */
export function moveThread(session: Thread, target?: { id: string } | { name: string }): void {
  const { id, workspaceId } = session;
  threadGroups.set((groups) => {
    const destination = target && 'id' in target ? target.id : undefined;
    if (destination && !groups.some((g) => g.workspaceId === workspaceId && g.id === destination))
      return groups;
    const next = groups.flatMap((group) => {
      if (group.workspaceId !== workspaceId) return group;
      const sessionIds = group.sessionIds.filter((member) => member !== id);
      if (group.id === destination)
        return { ...group, sessionIds: [...sessionIds, id], collapsed: false };
      return sessionIds.length ? { ...group, sessionIds } : [];
    });
    if (target && 'name' in target) {
      next.push({
        id: crypto.randomUUID(),
        workspaceId,
        name: target.name,
        sessionIds: [id],
        collapsed: false,
      });
    }
    return next;
  });
}

export function updateThreadGroup(id: string, change: { name: string } | { collapsed: boolean }) {
  threadGroups.set((groups) =>
    groups.map((group) => (group.id === id ? { ...group, ...change } : group)),
  );
}

export function dissolveThreadGroup(id: string) {
  threadGroups.set((groups) => groups.filter((group) => group.id !== id));
}
