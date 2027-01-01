import { hostSupports } from '@wevir/client-sdk';
import type { Session } from '@wevir/protocol';
import { cn } from 'cn';
import {
  Blocks,
  Bot,
  CalendarClock,
  ChartColumn,
  Check,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderOpen,
  Library,
  Pencil,
  Plus,
  Rows3,
  Search,
  Settings,
  SlidersHorizontal,
  SquarePen,
  Undo2,
  Ungroup,
} from 'lucide-react';
import { type KeyboardEvent, memo, type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { NavLink, useLocation, useNavigate, useParams } from 'react-router';
import { ThreadAssistantMark, ThreadAssistants } from '@/assistants/thread-mark';
import { AnimatedRows } from '@/components/animated-rows';
import { Collapse } from '@/components/collapse';
import { ErrorNote } from '@/components/error-note';
import { IconButton } from '@/components/icon-button';
import { PinIcon } from '@/components/session-icons';
import { StatusDot, type StatusTone } from '@/components/status-dot';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu';
import { DialogTrigger } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useWrapUpDismissed } from '@/data/dismissed-wrap-ups';
import { isUnread, useSeenSessions } from '@/data/seen-sessions';
import { useLeaving, useSessionActions } from '@/data/session-actions';
import { reviewSessions, sessionReviews } from '@/data/session-review';
import { sourceOf } from '@/data/sources';
import { useSessionActivity, useWorkbenchProviders } from '@/data/workbench-data';
import {
  canSettle,
  type SessionMarker,
  sessionMarker,
  taskStatus,
  type WorkspaceEntry,
} from '@/data/workbench-model';
import { usePinnedWorkspaces, useWorkspaceManagement } from '@/data/workspace-actions';
import { useHostConnection } from '@/host/host-connection';
import { type PlainMessageKey, t } from '@/i18n';
import { formatShortcut, useKeybindings } from '@/lib/shortcuts';
import { capabilities, platformSlots } from '@/platform/platform';
import { workspaceLabel } from '@/projects/chats';
import { openCreateProject } from '@/projects/create-project';
import { rememberWorkspace } from '@/routes/last-location';
import { paths } from '@/routes/paths';
import { searchOpen } from '@/search/search-model';
import { RunClock } from '@/session/agent-status';
import { offlineLibraryDialog } from '@/session/offline-library';
import { SetupProgress } from '@/session/worktree-start';
import { UpdateEntryButton } from '@/updates/update-entry';
import { usageAvailability } from '@/usage/usage-model';
import { useSecondaryPages } from './desk-nav';
import { layoutPrefs, toggleThread, toggleWorkspace } from './layout-state';
import { moreChunks } from './more-list-model';
import { beginPinDrag, PinDragGhost, PinnedGroup, usePinDragId } from './pin-drag';
import { ProjectContextMenuItems } from './project-context-menu';
import {
  beginProjectDrag,
  ProjectDragGhost,
  ProjectDropLine,
  useProjectDragId,
} from './project-drag';
import { RoleLabel } from './role-label';
import { MenuItem, SessionContextMenuItems, ThreadGroupSub } from './session-context-menu';
import { ExtraActions, Pressure, ReminderList, useHover } from './side-tools';
import { PAGE_SIZE, type SidebarGroup, type SidebarThread, type ThreadPage } from './sidebar-model';
import { BatchSettle, SettleCurrent, useSidebarSessions } from './sidebar-sessions';
import { dissolveThreadGroup, groupRequest, updateThreadGroup } from './sidebar-thread-groups';

const PAGE_ICONS = {
  assistants: Bot,
  automations: CalendarClock,
  plugins: Blocks,
  tuning: SlidersHorizontal,
};
const ROW =
  'flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-base outline-none ' +
  'transition-colors duration-150 ease-smooth hover:bg-sidebar-accent/70 focus-visible:focus-ring';
const ROW_ACTIVE = 'bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent';

export const Sidebar = memo(function Sidebar({ controls }: { controls?: ReactNode }) {
  const bindings = useKeybindings();
  const location = useLocation();
  const { client } = useHostConnection();
  const navigate = useNavigate();
  const pages = useSecondaryPages();
  const showAssistants = pages.some((page) => page.id === 'assistants');
  const showUsage = usageAvailability(client?.hello.features) === 'ready';
  const showSearch = client !== undefined && hostSupports(client.hello.features, 'session_search');
  return (
    <div className="flex h-full min-h-0 flex-col" data-app-sidebar="">
      <div className="app-drag flex h-11 shrink-0 items-center pl-[max(0.5rem,var(--traffic-lights-inset))]">
        {controls}
      </div>

      <div className="flex shrink-0 items-center gap-1 px-2 pb-1">
        <NavLink
          to={paths.home()}
          end
          className={({ isActive }) => cn(ROW, 'flex-1', isActive && ROW_ACTIVE)}
        >
          <SquarePen className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {t('sidebar.newSession')}
        </NavLink>
        {showSearch && (
          <IconButton
            label={t('sidebar.search')}
            shortcut={formatShortcut(bindings.search)}
            onClick={() => searchOpen.set(true)}
            data-testid="sidebar-search"
          >
            <Search />
          </IconButton>
        )}
      </div>

      {/* 助理开在项目里的线程（0.134.0）行尾画助理的头像。 */}
      {showAssistants && client !== undefined ? (
        <ThreadAssistants client={client}>
          <ProjectsSection />
        </ThreadAssistants>
      ) : (
        <ProjectsSection />
      )}
      <SetupProgress />
      <ReminderList />
      <PinDragGhost />
      <ProjectDragGhost />

      <div className="shrink-0 p-2">
        <Pressure />
        <UpdateEntryButton className="mb-0.5" />
        {platformSlots().sidebarFooter?.()}
        {!capabilities().localHost && (
          <DialogTrigger handle={offlineLibraryDialog} className={cn(ROW, 'mb-0.5')}>
            <Library className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            {t('portable.library')}
          </DialogTrigger>
        )}
        <div className="flex items-center gap-1">
          <NavLink
            to={paths.settings()}
            state={{ from: location }}
            className={({ isActive }) =>
              cn(ROW, 'flex-1 justify-center text-sm', isActive && ROW_ACTIVE)
            }
          >
            <Settings className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{t('sidebar.settings')}</span>
          </NavLink>
          {showUsage && (
            <NavLink
              to={paths.usage()}
              className={({ isActive }) =>
                cn(ROW, 'w-auto max-w-[48%] gap-1.5 text-sm', isActive && ROW_ACTIVE)
              }
              data-testid="sidebar-usage"
              title={t('sidebar.usage')}
            >
              <ChartColumn className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{t('sidebar.usage')}</span>
            </NavLink>
          )}
          {pages.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <IconButton
                    label={t('sidebar.more')}
                    data-testid="sidebar-more"
                    className={cn(
                      pages.some(
                        ({ path }) =>
                          location.pathname === path || location.pathname.startsWith(`${path}/`),
                      ) && ROW_ACTIVE,
                    )}
                  >
                    <Ellipsis />
                  </IconButton>
                }
              />
              <DropdownMenuContent align="end" side="top">
                {pages.map(({ id, label, path }) => {
                  const Icon = PAGE_ICONS[id];
                  return (
                    <DropdownMenuItem
                      key={id}
                      data-testid={`sidebar-${id}`}
                      onClick={() => navigate(path)}
                    >
                      <Icon />
                      {label}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </div>
  );
});

/**
 * 会话一节：标题点一下收起整节（Codex 的“项目 ⌄”），右边是按状态 / 按项目的切换（U19，desktop-layout.md §13）与创建项目的
 * +。
 */
function ProjectsSection() {
  const { projectsCollapsed, sidebarView } = layoutPrefs.use();
  const title = t(sidebarView === 'status' ? 'sidebar.sessions' : 'sidebar.projects');
  const manage = useWorkspaceManagement();
  return (
    <>
      <div className="group/projects flex h-9 shrink-0 items-center justify-between pr-2 pl-2">
        <button
          type="button"
          aria-expanded={!projectsCollapsed}
          aria-controls="sidebar-projects"
          onClick={() =>
            layoutPrefs.set((p) => ({ ...p, projectsCollapsed: !p.projectsCollapsed }))
          }
          className="flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:focus-ring"
        >
          {title}
          <ChevronDown
            aria-hidden
            className={cn(
              'size-3.5 opacity-0 transition-[opacity,rotate] duration-200 ease-expand group-hover/projects:opacity-100',
              projectsCollapsed && '-rotate-90 opacity-100',
            )}
          />
        </button>
        <div className="flex items-center gap-0.5">
          <BatchSettle />
          <ViewButton view="status" current={sidebarView} />
          <ViewButton view="project" current={sidebarView} />
          {manage.create && (
            <IconButton
              label={t('sidebar.createProject')}
              size="icon-sm"
              className="text-muted-foreground"
              onClick={() => openCreateProject()}
            >
              <Plus />
            </IconButton>
          )}
        </div>
      </div>
      <ScrollArea fade className="min-h-0 flex-1">
        <nav id="sidebar-projects" aria-label={title} className="px-2 pb-2">
          <Collapse open={!projectsCollapsed}>
            <SessionTree />
          </Collapse>
        </nav>
      </ScrollArea>
    </>
  );
}

function ViewButton({
  view,
  current,
}: {
  view: 'status' | 'project';
  current: 'status' | 'project';
}) {
  const active = view === current;
  return (
    <IconButton
      label={t(view === 'status' ? 'sidebar.view.status' : 'sidebar.view.project')}
      size="icon-sm"
      aria-pressed={active}
      className={cn('text-muted-foreground', active && 'bg-sidebar-accent text-foreground')}
      onClick={() => layoutPrefs.set((prefs) => ({ ...prefs, sidebarView: view }))}
      data-testid={`sidebar-view-${view}`}
    >
      {view === 'status' ? <Rows3 /> : <Folder />}
    </IconButton>
  );
}

/** 两种视图和快捷键共用同一份会话顺序。 */
function SessionTree() {
  const { data, model, show } = useSidebarSessions();
  const seen = useSeenSessions();
  const pinnedProjects = usePinnedWorkspaces();
  if (data.status === 'loading') return null;
  if (data.status === 'error') {
    return (
      <ErrorNote className="px-2 py-1 text-sm">
        {t('sidebar.loadFailed', { error: data.error })}
      </ErrorNote>
    );
  }
  const { pins, groups, projects, chatList, settledList, settledOpen } = model;
  const listed = projects.map(({ workspace }) => workspace.id);
  const entries = new Map(
    projects.length ? data.workspaces.map((entry) => [entry.workspace.id, entry] as const) : [],
  );
  if (
    !pins.length &&
    !projects.length &&
    !chatList &&
    !settledList.items.length &&
    (!groups ||
      (!groups.needsYou.items.length &&
        !groups.running.items.length &&
        !groups.active.items.length))
  ) {
    return (
      <p className="px-2 py-1 text-sm text-muted-foreground">
        {t(data.workspaces.length === 0 ? 'sidebar.noProjects' : 'sidebar.noSessions')}
      </p>
    );
  }
  return (
    <div className="space-y-1" data-testid={groups ? 'sidebar-status' : undefined}>
      <PinnedGroup
        rows={pins}
        render={({ session, workspace }) => (
          <SessionRow
            workspaceId={workspace.id}
            session={session}
            unread={isUnread(seen, session)}
            project={workspaceLabel(workspace)}
          />
        )}
      />
      {groups ? (
        <>
          <StatusGroup title={t('sidebar.group.needsYou')} id="needs-you" list={groups.needsYou} />
          <StatusGroup title={t('sidebar.group.running')} id="running" list={groups.running} />
          <StatusGroup title={t('sidebar.group.active')} id="active" list={groups.active} />
        </>
      ) : (
        <>
          <ul className="relative space-y-0.5" data-project-list="">
            {projects.map(({ workspace, list, expanded }) => {
              const entry = entries.get(workspace.id);
              return (
                entry && (
                  <ProjectItem
                    key={workspace.id}
                    entry={entry}
                    list={list}
                    listed={listed}
                    expanded={expanded}
                    pinned={pinnedProjects.includes(workspace.id)}
                  />
                )
              );
            })}
            <ProjectDropLine />
          </ul>
          {chatList && <ChatsGroup list={chatList} />}
        </>
      )}
      {settledList.items.length > 0 && (
        <section data-testid="sidebar-group-settled">
          <button
            type="button"
            className="flex h-8 items-center gap-1 px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
            aria-expanded={settledOpen}
            onClick={() => show('settled', settledOpen ? 0 : PAGE_SIZE)}
          >
            {t('sidebar.group.settled')} · {settledList.items.length}
            <ChevronDown
              aria-hidden
              className={cn(
                'size-3.5 transition-transform duration-200 ease-expand',
                !settledOpen && '-rotate-90',
              )}
            />
          </button>
          <Collapse open={settledOpen}>
            <ThreadList list={settledList} />
          </Collapse>
        </section>
      )}
    </div>
  );
}

function StatusGroup({ title, id, list }: { title: string; id: string; list: ThreadPage }) {
  if (!list.items.length) return null;
  const headingId = `sidebar-group-${id}`;
  return (
    <section aria-labelledby={headingId} data-testid={`sidebar-group-${id}`}>
      <h3
        id={headingId}
        className="flex h-7 items-center px-2 text-xs font-medium text-muted-foreground"
      >
        {title}
      </h3>
      <ThreadList list={list} />
    </section>
  );
}

/** 按项目分组时项目下面的“对话”（0.39.0，照 Codex 桌面端）：不在项目里的会话，标题右边悬停出现“新对话”。 */
function ChatsGroup({ list }: { list: ThreadPage }) {
  const navigate = useNavigate();
  return (
    <section
      aria-labelledby="sidebar-group-chats"
      data-testid="sidebar-group-chats"
      className="group/chats pt-3"
    >
      <div className="relative flex h-8 items-center">
        <h3 id="sidebar-group-chats" className="px-2 text-xs font-medium text-muted-foreground">
          {t('sidebar.chats')}
        </h3>
        <IconButton
          label={t('sidebar.newChat')}
          size="icon-sm"
          className="absolute right-1 text-muted-foreground opacity-0 group-hover/chats:opacity-100 focus-visible:opacity-100"
          onClick={() => {
            rememberWorkspace(null);
            navigate(paths.home());
          }}
        >
          <SquarePen />
        </IconButton>
      </div>
      <ThreadList list={list} />
    </section>
  );
}

function ProjectItem({
  entry,
  listed,
  expanded,
  pinned,
  list,
}: {
  entry: WorkspaceEntry;
  /** 左栏现在的项目顺序，菜单的上移、下移用。 */
  listed: readonly string[];
  expanded: boolean;
  pinned: boolean;
  list: ThreadPage;
}) {
  const { workspace } = entry;
  const { show } = useSidebarSessions();
  const navigate = useNavigate();
  const listId = `project-sessions-${workspace.id}`;
  const FolderIcon = expanded ? FolderOpen : Folder;
  const dragging = useProjectDragId() === workspace.id;

  return (
    <li data-project-row={workspace.id} className={cn(dragging && 'opacity-40')}>
      <ContextMenu>
        <ContextMenuTrigger
          render={<div className="group/project relative" data-project-id={workspace.id} />}
        >
          <button
            type="button"
            className={cn(ROW, 'pr-10 text-sidebar-foreground')}
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => {
              if (!expanded) show(workspace.id, PAGE_SIZE);
              toggleWorkspace(workspace.id);
            }}
            onPointerDown={(event) =>
              beginProjectDrag(event, { id: workspace.id, title: workspace.displayName })
            }
          >
            <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left">{workspace.displayName}</span>
            {pinned && (
              <PinIcon
                filled
                data-pinned-project=""
                className="size-3 shrink-0 text-muted-foreground group-hover/project:hidden"
              />
            )}
          </button>
          <IconButton
            label={t('sidebar.newSessionIn', { name: workspace.displayName })}
            size="icon-sm"
            className="absolute top-1 right-1 text-muted-foreground opacity-0 group-hover/project:opacity-100 focus-visible:opacity-100"
            onClick={() => {
              rememberWorkspace(workspace.id);
              navigate(paths.home());
            }}
          >
            <SquarePen />
          </IconButton>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ProjectContextMenuItems entry={entry} pinned={pinned} listed={listed} />
        </ContextMenuContent>
      </ContextMenu>
      <Collapse open={expanded && list.items.length > 0} id={listId}>
        <ThreadList list={list} />
      </Collapse>
    </li>
  );
}

function ThreadList({ list }: { list: ThreadPage }) {
  const { sessionId } = useParams();
  const seen = useSeenSessions();
  return (
    <MoreList
      list={list}
      render={(thread) =>
        'group' in thread ? (
          <ThreadGroupItem key={thread.group.id} item={thread} />
        ) : (
          <ThreadItem
            key={thread.session.id}
            workspaceId={thread.session.workspaceId}
            thread={thread}
            open={thread.open}
            activeId={sessionId}
            isUnread={(session) => isUnread(seen, session)}
          />
        )
      }
    />
  );
}

function ThreadGroupItem({ item }: { item: SidebarGroup }) {
  const { group, list, workspace } = item;
  const listId = `thread-group-${list.id}`;
  const menu = (
    <>
      <MenuItem id="rename-group" icon={<Pencil />} onClick={() => groupRequest.set({ group })}>
        {t('sidebar.threadGroup.rename')}
      </MenuItem>
      <MenuItem
        id="dissolve-group"
        icon={<Ungroup />}
        onClick={() => dissolveThreadGroup(group.id)}
      >
        {t('sidebar.threadGroup.dissolve')}
      </MenuItem>
    </>
  );
  return (
    <li data-thread-group={group.id}>
      <div className="group/thread-group relative">
        <ContextMenu>
          <ContextMenuTrigger render={<div />}>
            <button
              type="button"
              className={cn(
                ROW,
                'h-8 gap-1.5 pr-9 text-sm',
                group.collapsed && list.active && ROW_ACTIVE,
              )}
              aria-expanded={!group.collapsed}
              aria-controls={listId}
              onClick={() => updateThreadGroup(group.id, { collapsed: !group.collapsed })}
            >
              <ChevronDown
                aria-hidden
                className={cn(
                  'size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-expand',
                  group.collapsed && '-rotate-90',
                )}
              />
              <span className="min-w-0 flex-1 truncate text-left font-medium" title={group.name}>
                {group.name}
              </span>
              {workspace && (
                <span className="max-w-[40%] truncate text-xs text-muted-foreground">
                  {workspaceLabel(workspace)}
                </span>
              )}
              <span className="absolute right-3 text-xs text-muted-foreground group-hover/thread-group:invisible group-focus-within/thread-group:invisible">
                {list.items.length}
              </span>
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>{menu}</ContextMenuContent>
        </ContextMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <IconButton
                label={t('sidebar.more')}
                size="icon-sm"
                className="absolute top-0.5 right-1 text-muted-foreground opacity-0 group-hover/thread-group:opacity-100 group-focus-within/thread-group:opacity-100"
              >
                <Ellipsis />
              </IconButton>
            }
          />
          <DropdownMenuContent align="end" className="w-auto">
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Collapse open={!group.collapsed} id={listId}>
        <div className="ml-4 border-l border-foreground/15 pl-1">
          <ThreadList list={list} />
        </div>
      </Collapse>
    </li>
  );
}

/**
 * 子会话前面那条线（照 Claude Code 桌面端）：竖线对着父会话的状态格中心，连到下一个，最后一个拐个弯收住，弯钩停在子会话状态格
 * 左边。子会话的状态格（`SessionRow` 的 `branch`）在线右边，状态点不压在线上。用前景色的 20%：`border` 在侧栏
 * 底色上几乎看不见。
 */
const BRANCH =
  'relative pl-11 before:pointer-events-none before:absolute before:-top-0.5 before:left-4 before:border-l before:border-foreground/20';
const BRANCH_MID = 'before:bottom-0';
const BRANCH_LAST = 'before:h-[20px] before:w-2 before:rounded-bl-md before:border-b';

/**
 * 一个线程：开出别的会话的会话下面列着它开出的会话；收起时只留一行“N 个子会话”，点它展开。当前会话是其中一个子会话时
 * 收起后它那一行还在，下面写“另外 N 个子会话”（照 Claude Code 桌面端）。标题后面的箭头展开、收起，焦点在行上时左右方向键
 * 也行。
 */
function ThreadItem({
  workspaceId,
  thread,
  open,
  activeId,
  isUnread,
}: {
  workspaceId: string;
  thread: SidebarThread;
  open: boolean;
  activeId: string | undefined;
  isUnread: (session: Session) => boolean;
}) {
  const { session, children } = thread;
  const count = children.length;
  const project = thread.workspace && workspaceLabel(thread.workspace);
  // 当前的子会话收起时也留着：前后两段各自收起，它那一行不动。
  const keptIndex = children.findIndex((child) => child.id === activeId);
  const kept = keptIndex === -1 ? undefined : children[keptIndex];
  const hidden = kept === undefined ? children : children.filter((child) => child !== kept);
  // 收起时那一行写上收起的有几个在跑；有没看过的（跑完了的）右边带未读点。需要用户处理的子会话不会收起（threadOpen）。
  const runningCount = hidden.filter((child) => sessionMarker(child) === 'running').length;
  const unreadChild = hidden.some((child) => isUnread(child) && sessionMarker(child) !== 'running');
  const summary = !open && hidden.length > 0;
  const branchRow = (child: Session, last: boolean) => (
    <li key={child.id} className={cn(BRANCH, last ? BRANCH_LAST : BRANCH_MID)}>
      <SessionRow
        workspaceId={workspaceId}
        session={child}
        unread={isUnread(child)}
        project={project}
        branch
      />
    </li>
  );
  const segment = (items: readonly Session[]) =>
    items.length > 0 && (
      <Collapse open={open}>
        <ul className="space-y-0.5 pt-0.5">
          {items.map((child) => branchRow(child, child === children[count - 1]))}
        </ul>
      </Collapse>
    );
  return (
    <li data-thread={count > 0 ? session.id : undefined}>
      <SessionRow
        workspaceId={workspaceId}
        session={session}
        unread={isUnread(session)}
        project={project}
        {...(count > 0 && { thread: { count, open } })}
      />
      <Leaving sessionId={session.id}>
        {segment(kept === undefined ? children : children.slice(0, keptIndex))}
        {kept !== undefined && (
          <ul className="pt-0.5">
            {branchRow(kept, summary ? false : open ? keptIndex === count - 1 : true)}
          </ul>
        )}
        {kept !== undefined && segment(children.slice(keptIndex + 1))}
        {hidden.length > 0 && (
          <Collapse open={summary} motion="fade">
            <div className={cn(BRANCH, BRANCH_LAST, 'pt-0.5')}>
              <button
                type="button"
                aria-expanded={false}
                data-thread-summary={session.id}
                onClick={() => toggleThread(session.id)}
                className={cn(ROW, 'h-8 text-sm text-muted-foreground hover:text-foreground')}
              >
                <span className="min-w-0 flex-1 truncate text-left">
                  {t(kept === undefined ? 'sidebar.threadCount' : 'sidebar.threadMore', {
                    count: hidden.length,
                  })}
                  {runningCount > 0 && ` · ${t('sidebar.threadRunning', { count: runningCount })}`}
                </span>
                {unreadChild && (
                  <StatusDot
                    tone="accent"
                    label={t('session.marker.unread')}
                    className="size-1.5"
                  />
                )}
              </button>
            </div>
          </Collapse>
        )}
      </Leaving>
    </li>
  );
}

function MoreList({
  list,
  render,
}: {
  list: ThreadPage;
  render: (item: SidebarThread | SidebarGroup) => ReactNode;
}) {
  const { show } = useSidebarSessions();
  const { items, visible, more, less } = list;
  const limit = PAGE_SIZE;
  const chunks = useMemo(() => moreChunks(items, visible, limit), [items, visible]);
  return (
    <>
      <ul className="space-y-0.5">{items.slice(0, limit).map(render)}</ul>
      <AnimatedRows as="div" items={chunks.starts} keyOf={String}>
        {(start) => (
          <ul className="space-y-0.5 pt-0.5 empty:hidden">{chunks.itemsAt(start).map(render)}</ul>
        )}
      </AnimatedRows>
      {(more || less) && (
        <div className="mt-0.5 flex items-center gap-0.5">
          {more && (
            <button
              type="button"
              onClick={() => show(list.id, visible + limit)}
              className={cn(ROW, 'flex-1 pl-8 text-muted-foreground hover:text-foreground')}
            >
              {t('sidebar.showMore')}
            </button>
          )}
          {less && (
            <button
              type="button"
              onClick={() => show(list.id, limit)}
              className={cn(
                ROW,
                'text-muted-foreground hover:text-foreground',
                more ? 'w-auto shrink-0 px-2' : 'flex-1 pl-8',
              )}
            >
              {t('sidebar.showLess')}
            </button>
          )}
        </div>
      )}
    </>
  );
}

// 文案 key 而不是文案：模块加载时界面语言的目录还没读进来，这里调 t() 会定格成简体中文。
const MARKERS: Record<SessionMarker, { tone: StatusTone; label: PlainMessageKey }> = {
  running: { tone: 'accent', label: 'session.marker.running' },
  awaiting_approval: { tone: 'warning', label: 'session.marker.awaitingApproval' },
  awaiting_input: { tone: 'warning', label: 'session.marker.awaitingInput' },
  awaiting_decision: { tone: 'warning', label: 'session.marker.awaitingDecision' },
  error: { tone: 'danger', label: 'session.marker.error' },
};

interface SessionRowProps {
  workspaceId: string;
  session: Session;
  unread: boolean;
  /** 跨项目分组始终保留归属。 */
  project?: string | undefined;
  /** 它开出的会话归在它下面（session-threads.ts）：几个、展开着没有。标题后面有展开、收起的箭头。 */
  thread?: { count: number; open: boolean };
  /** 子会话行（`BRANCH`）：状态格移到行左边、那条线的右边，标题紧跟行首。 */
  branch?: boolean;
}

/**
 * 列表每次更新只换掉有新事件的那个会话对象，其余的会话对象不变：行按内容比较，流式回答时左栏其他行不跟着重渲染。
 */
function sameRow(a: SessionRowProps, b: SessionRowProps): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.session === b.session &&
    a.unread === b.unread &&
    a.project === b.project &&
    a.thread?.count === b.thread?.count &&
    a.thread?.open === b.thread?.open &&
    a.branch === b.branch
  );
}

function SessionActivityLine({ session }: { session: Session }) {
  const activity = useSessionActivity(session.id);
  return (
    <span className="min-w-0 truncate">
      {session.state === 'cancelling'
        ? t('work.stopping')
        : (activity?.label ?? t('session.marker.running'))}
    </span>
  );
}

const SessionRow = memo(function SessionRow({
  workspaceId,
  session,
  unread,
  project,
  thread,
  branch,
}: SessionRowProps) {
  // 行按内容比较（sameRow）：关掉这个会话的下一步卡片时自己订阅着重渲染，“等决定”的点跟着消失。
  useWrapUpDismissed(session.wrapUp?.turnId);
  const { sessionId } = useParams();
  const status = taskStatus(session, sessionReviews.use());
  const settled = status === 'settled';
  const showAction = !settled && canSettle(session);
  const active = session.id === sessionId;
  const activeAction = showAction && active;
  const link = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    if (active) link.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const marker = sessionMarker(session);
  const markerInfo = marker && { tone: MARKERS[marker].tone, label: t(MARKERS[marker].label) };
  const review = status === 'needsYou' && marker === undefined;
  const working = marker === 'running';
  const goal = session.goal?.status === 'active';
  const provider = useWorkbenchProviders()?.find((item) => item.id === session.providerId);
  const source = provider && sourceOf(provider);
  const engine = source
    ? t(source.name)
    : session.engine.kind === 'codex'
      ? t('source.codex')
      : session.engine.kind;
  const label = review ? t('session.marker.review') : markerInfo?.label;
  const hover = useHover(session);
  const settledUnread = unread && !working;
  const actions = useSessionActions(session);
  const dragging = usePinDragId() === session.id;
  return (
    <Leaving sessionId={session.id}>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <div
              className={cn('relative transition-opacity duration-150', dragging && 'opacity-40')}
              onPointerDown={(event) => beginPinDrag(event, session)}
            />
          }
        >
          <NavLink
            to={paths.session(workspaceId, session.id)}
            ref={link}
            data-session-row=""
            {...hover.events}
            draggable={false}
            {...(thread && {
              'aria-expanded': thread.open,
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key === (thread.open ? 'ArrowLeft' : 'ArrowRight')) {
                  event.preventDefault();
                  toggleThread(session.id);
                }
              },
            })}
            className={({ isActive }) =>
              cn(
                ROW,
                'text-soft-foreground select-none',
                'h-11 gap-1.5',
                isActive && ROW_ACTIVE,
                activeAction && 'pr-9',
              )
            }
          >
            <span
              className={cn(
                'flex w-4 shrink-0 justify-center',
                branch && 'absolute inset-y-0 -left-4 items-center',
              )}
            >
              {markerInfo ? (
                <StatusDot
                  tone={markerInfo.tone}
                  {...(working && session.activeTurn && { label: markerInfo.label })}
                />
              ) : settledUnread ? (
                <StatusDot tone="accent" label={t('session.marker.unread')} className="size-1.5" />
              ) : goal ? (
                <StatusDot tone="accent" label={t('session.marker.goal')} />
              ) : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-1 leading-5">
                <span className={cn('truncate', settledUnread && 'font-semibold text-foreground')}>
                  {session.title || t('session.untitled')}
                </span>
                {thread && (
                  <span
                    aria-hidden
                    data-thread-toggle={session.id}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      toggleThread(session.id);
                    }}
                    className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-foreground/8 hover:text-foreground"
                  >
                    <ChevronDown
                      className={cn(
                        'size-3.5 transition-transform duration-200 ease-expand',
                        !thread.open && '-rotate-90',
                      )}
                    />
                  </span>
                )}
                <span className="flex-1" />
                {session.channel !== undefined && (
                  <ThreadAssistantMark channelId={session.channel.channelId} />
                )}
                {goal && working && (
                  <span data-goal className="shrink-0 text-xs text-muted-foreground">
                    {t('session.marker.goal')}
                  </span>
                )}
                {working && session.activeTurn ? (
                  <RunClock
                    since={session.activeTurn.startedAt}
                    className="shrink-0 text-xs text-muted-foreground"
                  />
                ) : label ? (
                  <span className="max-w-[48%] shrink-0 truncate text-xs font-medium text-foreground">
                    {label}
                  </span>
                ) : goal ? (
                  <span data-goal className="shrink-0 text-xs">
                    {t('session.marker.goal')}
                  </span>
                ) : null}
              </span>
              <span className="flex min-w-0 items-center gap-1 text-xs leading-4 text-muted-foreground">
                {project && (
                  <>
                    <span className="max-w-[46%] shrink-0 truncate">{project}</span>
                    <span aria-hidden>·</span>
                  </>
                )}
                <span
                  className={cn(
                    'shrink-0 truncate',
                    working && project ? 'max-w-[32%]' : 'max-w-[46%]',
                  )}
                >
                  {engine}
                </span>
                {working && (
                  <>
                    <span aria-hidden>·</span>
                    <SessionActivityLine session={session} />
                  </>
                )}
                {session.openedBy?.role !== undefined && (
                  <RoleLabel
                    role={session.openedBy.role}
                    className="ml-auto shrink bg-transparent px-0 leading-4"
                  />
                )}
              </span>
            </span>
          </NavLink>
          {activeAction && <SettleCurrent />}
        </ContextMenuTrigger>
        <ContextMenuContent>
          {(settled || showAction) && (
            <MenuItem
              id="settle"
              icon={settled ? <Undo2 /> : <Check />}
              onClick={() => reviewSessions([session], !settled)}
            >
              {t(settled ? 'session.restoreActive' : 'session.settle')}
            </MenuItem>
          )}
          <ExtraActions session={session} />
          {!branch && !actions.pinned && !settled && <ThreadGroupSub session={session} />}
          <SessionContextMenuItems cwd={session.cwd} actions={actions} />
        </ContextMenuContent>
      </ContextMenu>
      {hover.card}
    </Leaving>
  );
}, sameRow);

/**
 * 归档的会话离开列表（session-actions.ts 的 `leaving`）：行高收到 0、同时淡出，收完才从列表里拿掉，下面的行跟着滑上来。
 * 平时不裁剪，免得切掉焦点环。格子里的一项默认不窄于内容，`min-w-0` 让行跟着侧栏的宽度截断标题。
 */
function Leaving({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const leaving = useLeaving(sessionId);
  return (
    <div
      inert={leaving}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-200 ease-expand',
        leaving ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr]',
      )}
    >
      <div className={cn('min-h-0 min-w-0', leaving && 'overflow-hidden')}>{children}</div>
    </div>
  );
}
