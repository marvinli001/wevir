import type { Session } from '@wevir/protocol';
import type { Reviews } from '@/data/session-review';
import { type SessionThread, threadSessions } from '@/data/session-threads';
import {
  byRecentActivity,
  canSettle,
  chatsOf,
  groupByStatus,
  inOrder,
  projectsOf,
  type StatusRow,
  taskStatus,
  type WorkspaceEntry,
} from '@/data/workbench-model';
import type { LayoutPrefs } from './layout-state';
import { type MoreWindow, moreWindow } from './more-list-model';

export const PAGE_SIZE = 5;

export interface SidebarThread extends SessionThread {
  open: boolean;
  workspace?: StatusRow['workspace'];
}

export interface ThreadPage extends MoreWindow {
  id: string;
  items: SidebarThread[];
}

type SidebarRow = Pick<StatusRow, 'session' | 'workspace'>;

interface Options
  extends Pick<
    LayoutPrefs,
    'sidebarView' | 'projectsCollapsed' | 'collapsedWorkspaces' | 'collapsedThreads'
  > {
  activeId: string | undefined;
  pinned: readonly string[];
  pinnedProjects: readonly string[];
  projectOrder: readonly string[];
  reviews: Reviews | null;
  shown: Readonly<Record<string, number>>;
}

/** 按渲染顺序生成各段，巡检只走展开的行。收起线程时，正在看的子会话仍然单独可见。 */
export function sidebarModel(workspaces: readonly WorkspaceEntry[], options: Options) {
  const { activeId, reviews, shown, collapsedThreads, projectsCollapsed } = options;
  const visible: Session[] = [];
  let current: Session | undefined;
  const pinned = new Map<string, SidebarRow>();
  const settled: StatusRow[] = [];
  const reviewable: SidebarRow[] = [];
  const entries = workspaces
    .filter(({ workspace }) => workspace.kind !== 'assistant')
    .map(({ workspace, sessions }) => ({
      workspace,
      sessions: sessions.filter((session) => {
        if (session.archivedAt || session.parentSessionId || session.side) return false;
        const status = taskStatus(session, reviews);
        if (status === 'settled') {
          settled.push({ session, workspace, children: [] });
          return false;
        }
        if (session.id === activeId) current = session;
        if (
          status === 'needsYou' &&
          canSettle(session) &&
          session.state === 'idle' &&
          !session.lastError &&
          !session.readOnly
        )
          reviewable.push({ session, workspace });
        if (!options.pinned.includes(session.id)) return true;
        pinned.set(session.id, { session, workspace });
        return false;
      }),
    }));
  const pins = options.pinned.flatMap((id) => pinned.get(id) ?? []);
  if (!projectsCollapsed) visible.push(...pins.map((row) => row.session));

  function page(
    id: string,
    rows: (SessionThread & { workspace?: StatusRow['workspace'] })[],
    expanded = true,
    limited = true,
  ): ThreadPage {
    const items = rows.map(({ session, children, workspace }) => ({
      ...(workspace && { workspace }),
      session,
      children,
      open:
        !collapsedThreads.includes(session.id) ||
        children.some((child) => taskStatus(child, reviews) === 'needsYou'),
    }));
    const index = items.findIndex(
      ({ session, children }) =>
        session.id === activeId || children.some((child) => child.id === activeId),
    );
    const window = moreWindow(
      items.length,
      PAGE_SIZE,
      limited ? (shown[id] ?? PAGE_SIZE) : items.length,
      index,
    );
    if (expanded && !projectsCollapsed) {
      for (const { session, children, open } of items.slice(0, window.visible)) {
        visible.push(session);
        for (const child of children) {
          if (open || child.id === activeId) visible.push(child);
        }
      }
    }
    return { id, items, ...window, less: limited && window.less };
  }

  const status = options.sidebarView === 'status' ? groupByStatus(entries, reviews) : undefined;
  const groups = status && {
    needsYou: page('needsYou', status.needsYou, true, false),
    running: page('running', status.running, true, false),
    active: page('active', status.active),
  };
  const projects = status
    ? []
    : inOrder(inOrder(projectsOf(entries), options.projectOrder), options.pinnedProjects).map(
        ({ workspace, sessions }) => {
          const expanded = !options.collapsedWorkspaces.includes(workspace.id);
          return {
            workspace,
            expanded,
            list: page(workspace.id, threadSessions(sessions), expanded),
          };
        },
      );
  const chats = status ? undefined : chatsOf(entries);
  const chatList = chats?.sessions.length
    ? page(chats.workspace.id, threadSessions(chats.sessions))
    : undefined;
  const settledOpen = !!shown.settled;
  settled.sort((a, b) => byRecentActivity(a.session, b.session));
  const settledList = page('settled', settled, settledOpen);
  return {
    pins,
    groups,
    projects,
    chatList,
    settledList,
    settledOpen,
    visible,
    reviewable,
    current,
  };
}

export function adjacentSession(
  visible: readonly Session[],
  currentId: string | undefined,
  direction: -1 | 1,
  include: (session: Session) => boolean = () => true,
): Session | undefined {
  const index = visible.findIndex((session) => session.id === currentId);
  const start = index < 0 && direction === -1 ? visible.length : index;
  for (let offset = 1; offset <= visible.length; offset++) {
    const target = visible[(start + offset * direction + visible.length) % visible.length];
    if (target && target.id !== currentId && include(target)) return target;
  }
  return undefined;
}
