// 本机记下最近所在的工作区，以及新建会话时选择的目录。null 对应“不在目录中工作”。

import { useEffect } from 'react';
import { projectsOf, type WorkbenchData, type WorkspaceEntry } from '@/data/workbench-model';
import type { LayoutPrefs } from '@/layout/layout-state';
import { createPersistedStore } from '@/lib/store';

export interface LastLocation {
  workspaceId: string | null;
  newSessionWorkspaceId: string | null;
}

export function parseLastLocation(raw: unknown): LastLocation | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { workspaceId, newSessionWorkspaceId = workspaceId } = raw as Record<string, unknown>;
  const valid = (id: unknown): id is string | null =>
    id === null || (typeof id === 'string' && id !== '');
  if (!valid(workspaceId) || !valid(newSessionWorkspaceId)) return undefined;
  return { workspaceId, newSessionWorkspaceId };
}

const lastLocation = createPersistedStore<LastLocation | null>(
  'wevir.last-location.v1',
  null,
  parseLastLocation,
);

export const useLastLocation = lastLocation.use;

export function rememberWorkspace(
  workspaceId: string | null,
  reason: 'select' | 'visit' = 'select',
) {
  const last = lastLocation.get();
  const newSessionWorkspaceId =
    reason === 'select' ? workspaceId : (last?.newSessionWorkspaceId ?? null);
  if (last?.workspaceId === workspaceId && last.newSessionWorkspaceId === newSessionWorkspaceId)
    return;
  lastLocation.set({ workspaceId, newSessionWorkspaceId });
}

/** 在工作台布局里调用：进了某个工作区的会话或草稿就记下它。 */
export function useRememberLocation(workspaceId: string | undefined) {
  useEffect(() => {
    if (workspaceId !== undefined) rememberWorkspace(workspaceId, 'visit');
  }, [workspaceId]);
}

/**
 * 按状态分组时沿用新建会话选择的目录，按项目分组时沿用最近所在的工作区。
 * 目录不可用时，支持对话的 Host 显示无目录，旧 Host 退回最近有活动的项目或第一个项目。
 */
export function homeWorkspace(
  data: Extract<WorkbenchData, { status: 'ready' }>,
  last: LastLocation | null,
  chats = false,
  sidebarView: LayoutPrefs['sidebarView'] = 'status',
): WorkspaceEntry | undefined {
  const projects = projectsOf(data.workspaces);
  const id = sidebarView === 'status' ? last?.newSessionWorkspaceId : last?.workspaceId;
  const remembered = projects.find((entry) => entry.workspace.id === id);
  if (remembered) return remembered;
  if (chats) return undefined;
  let latest: { entry: WorkspaceEntry; updatedAt: string } | undefined;
  for (const entry of projects) {
    const newest = entry.sessions[0];
    if (newest && (!latest || newest.updatedAt > latest.updatedAt)) {
      latest = { entry, updatedAt: newest.updatedAt };
    }
  }
  return latest?.entry ?? projects[0];
}
