import { sessionActivitySeq } from '@wevir/client-sdk';
import type { Session } from '@wevir/protocol';
import { Check, CheckCheck } from 'lucide-react';
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ErrorNote } from '@/components/error-note';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useDismissedWrapUps } from '@/data/dismissed-wrap-ups';
import { usePinnedSessions } from '@/data/session-actions';
import { reviewSessions, sessionReviews } from '@/data/session-review';
import { useAdjacentTranscripts } from '@/data/workbench-data';
import { canSettle, taskStatus } from '@/data/workbench-model';
import { usePinnedWorkspaces, useProjectOrder } from '@/data/workspace-actions';
import { t } from '@/i18n';
import {
  formatShortcut,
  getShortcut,
  isComposingKey,
  matchesShortcut,
  useKeybindings,
} from '@/lib/shortcuts';
import { workspaceLabel } from '@/projects/chats';
import { paths } from '@/routes/paths';
import { router } from '@/routes/router';
import { layoutPrefs } from './layout-state';
import { useAwake } from './side-tools';
import { adjacentSession, sidebarModel } from './sidebar-model';
import {
  GROUP_NAME_MAX,
  groupRequest,
  moveThread,
  threadGroups,
  updateThreadGroup,
} from './sidebar-thread-groups';

function useSessionList() {
  const data = useAwake();
  const prefs = layoutPrefs.use();
  const navigate = useNavigate();
  const { sessionId } = useParams();
  const reviews = sessionReviews.use();
  const pinned = usePinnedSessions();
  const pinnedProjects = usePinnedWorkspaces();
  const projectOrder = useProjectOrder();
  useDismissedWrapUps();
  const [shown, setShown] = useState<Record<string, number>>({});
  const model = sidebarModel(data.status === 'ready' ? data.workspaces : [], {
    ...prefs,
    activeId: sessionId,
    pinned,
    pinnedProjects,
    projectOrder,
    reviews,
    threadGroups: threadGroups.use(),
    shown,
  });
  const show = (id: string, count: number) => setShown((current) => ({ ...current, [id]: count }));
  const current = model.current;
  useAdjacentTranscripts(
    current && adjacentSession(model.visible, current.id, -1)?.id,
    current && adjacentSession(model.visible, current.id, 1)?.id,
  );
  const settle = (sessions: Session[]) => {
    const advance = sessions.some((s) => s.id === sessionId);
    const next =
      advance &&
      adjacentSession(
        model.visible,
        sessionId,
        1,
        (s) => !sessions.includes(s) && taskStatus(s, reviews) === 'needsYou',
      );
    reviewSessions(sessions, true);
    if (advance)
      void navigate(next ? paths.session(next.workspaceId, next.id) : paths.home(), {
        flushSync: true,
      });
  };
  const settleCurrent =
    current && canSettle(current) && taskStatus(current, reviews) !== 'settled'
      ? () => settle([current])
      : undefined;

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event)) return;
      const previous = matchesShortcut(event, getShortcut('previousSession'));
      const finish = matchesShortcut(event, getShortcut('settleNext'));
      if (!finish && !previous && !matchesShortcut(event, getShortcut('nextSession'))) return;
      if (
        document.querySelector(
          '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden]), [role="menu"][data-open]',
        )
      )
        return;
      // 连续按键时，路由可能已切到下一条，而 React 仍在提交上一条的视图。
      const currentId = router.state.matches.at(-1)?.params.sessionId;
      if (finish) {
        if (!settleCurrent || currentId !== sessionId) return;
        event.preventDefault();
        if (!event.repeat) settleCurrent();
        return;
      }
      const target = adjacentSession(model.visible, currentId, previous ? -1 : 1);
      if (target) {
        event.preventDefault();
        // 流式增量会持续打断过渡渲染，键盘切换要先提交目标会话和它的焦点。
        void navigate(paths.session(target.workspaceId, target.id), { flushSync: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [model.visible, navigate, sessionId, settleCurrent]);

  return { data, model, show, settle, settleCurrent };
}

const SidebarContext = createContext<ReturnType<typeof useSessionList> | null>(null);

// 停靠、浮层和边缘预览共用展开进度与一份快捷键监听。
export function SidebarProvider({ children }: { children: ReactNode }) {
  const list = useSessionList();
  return (
    <SidebarContext value={list}>
      {children}
      <ThreadGroupDialog />
    </SidebarContext>
  );
}

function ThreadGroupDialog() {
  const request = groupRequest.use();
  const groups = threadGroups.use();
  const group = request && 'group' in request ? request.group : undefined;
  const [name, setName] = useState('');
  useLayoutEffect(() => {
    if (request) setName('group' in request ? request.group.name : '');
  }, [request]);
  const workspaceId =
    request && ('session' in request ? request.session : request.group).workspaceId;
  const trimmed = name.trim();
  const duplicate = groups.some(
    (g) => g.workspaceId === workspaceId && g.id !== group?.id && g.name === trimmed,
  );
  const title = t(group ? 'sidebar.threadGroup.rename' : 'sidebar.threadGroup.new');
  const close = () => groupRequest.set(undefined);
  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!request || !trimmed || duplicate) return;
            if ('group' in request) updateThreadGroup(request.group.id, { name: trimmed });
            else moveThread(request.session, { name: trimmed });
            close();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <Input
            autoFocus
            aria-label={title}
            value={name}
            maxLength={GROUP_NAME_MAX}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
          />
          {duplicate && <ErrorNote>{t('sidebar.threadGroup.duplicate')}</ErrorNote>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={!trimmed || duplicate} data-confirm>
              {t('session.renameSave')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function useSidebarSessions() {
  const list = useContext(SidebarContext);
  if (!list) throw new Error('Missing SidebarProvider');
  return list;
}

export function SettleCurrent() {
  const { settleCurrent } = useSidebarSessions();
  const bindings = useKeybindings();
  if (!settleCurrent) return null;
  return (
    <IconButton
      label={t('shortcuts.settleNext')}
      shortcut={formatShortcut(bindings.settleNext)}
      className="absolute top-2 right-1"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={settleCurrent}
    >
      <Check />
    </IconButton>
  );
}

export function BatchSettle() {
  const {
    model: { reviewable },
    settle,
  } = useSidebarSessions();
  const [selection, setSelection] = useState<Record<string, number>>();
  if (!selection && reviewable.length < 2) return null;
  const selected = reviewable.filter(
    ({ session }) => selection?.[session.id] === sessionActivitySeq(session),
  );
  return (
    <>
      <IconButton
        label={t('session.settleMany')}
        className="text-muted-foreground"
        onClick={() => setSelection({})}
      >
        <CheckCheck />
      </IconButton>
      <Dialog open={!!selection} onOpenChange={(open) => !open && setSelection(undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('session.settleMany')}</DialogTitle>
          </DialogHeader>
          <label className="flex cursor-pointer items-center gap-2 px-2">
            <Checkbox
              checked={selected.length > 0 && selected.length === reviewable.length}
              indeterminate={selected.length > 0 && selected.length < reviewable.length}
              onCheckedChange={(checked) =>
                setSelection(
                  checked
                    ? Object.fromEntries(
                        reviewable.map(({ session }) => [session.id, sessionActivitySeq(session)]),
                      )
                    : {},
                )
              }
            />
            {t('appMenu.selectAll')}
          </label>
          <div className="max-h-[50vh] overflow-auto">
            {reviewable.map(({ session, workspace }) => (
              <label
                key={session.id}
                className="flex cursor-pointer items-center gap-2 rounded-md p-2 hover:bg-muted"
              >
                <Checkbox
                  checked={selection?.[session.id] === sessionActivitySeq(session)}
                  onCheckedChange={(checked) =>
                    setSelection((current) => {
                      const next = { ...current };
                      if (checked) next[session.id] = sessionActivitySeq(session);
                      else delete next[session.id];
                      return next;
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate">
                  {session.title || t('session.untitled')}
                </span>
                <span className="max-w-40 truncate text-xs text-muted-foreground">
                  {workspaceLabel(workspace)}
                </span>
              </label>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSelection(undefined)}>
              {t('common.cancel')}
            </Button>
            <Button
              disabled={!selected.length}
              onClick={() => {
                settle(selected.map(({ session }) => session));
                setSelection(undefined);
              }}
            >
              {t('session.settle')} · {selected.length}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
