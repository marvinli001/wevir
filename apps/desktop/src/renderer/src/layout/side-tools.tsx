import type { HostProcess, Session } from '@wevir/protocol';
import { Bell, Columns2, ExternalLink, Send, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useParams } from 'react-router';
import { COMPACT_ICON, COMPACT_ITEM } from '@/components/compact-menu';
import { ErrorNote } from '@/components/error-note';
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSessionActivity, useWorkbenchData } from '@/data/workbench-data';
import { describe, useCan, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { createPersistedStore } from '@/lib/store';
import { platformApi } from '@/platform/platform';
import { paths } from '@/routes/paths';
import { ActivityText } from '@/session/agent-status';
import { useSendToSession } from '@/session/session-message-dialog';
import { usePanes } from './pane-controller';

const reminders = createPersistedStore<Record<string, number>>('wevir.snooze.v1', {}, (v) =>
  v && typeof v === 'object' ? (v as Record<string, number>) : undefined,
);
function clear(id: string) {
  reminders.set((current) => {
    const next = { ...current };
    delete next[id];
    return next;
  });
}
export function useAwake() {
  const data = useWorkbenchData();
  const times = reminders.use();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const pending = Object.values(times).filter((n) => n > now);
    if (!pending.length) return;
    const timeout = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, Math.min(...pending) - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [times, now]);
  if (data.status !== 'ready' || !Object.keys(times).length) return data;
  return {
    ...data,
    workspaces: data.workspaces.map((w) => ({
      ...w,
      sessions: w.sessions
        .filter((s) => (times[s.id] ?? 0) <= now || s.state === 'awaiting_approval')
        .sort((a, b) => (times[b.id] ?? 0) - (times[a.id] ?? 0)),
    })),
  };
}
export function ReminderList() {
  const data = useWorkbenchData(),
    times = reminders.use();
  const navigate = useNavigate();
  const { sessionId } = useParams();
  useEffect(() => {
    if (sessionId && times[sessionId]) clear(sessionId);
  }, [sessionId, times]);
  const [now, setNow] = useState(Date.now);
  const count = Object.keys(times).length;
  useEffect(() => {
    if (!count) return;
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [count]);
  if (data.status !== 'ready' || !count) return null;
  return (
    <div className="max-h-32 space-y-1 overflow-auto px-2 text-xs">
      {data.workspaces
        .flatMap((w) => w.sessions)
        .map((s) => {
          const due = times[s.id];
          if (!due) return null;
          return (
            <button
              key={s.id}
              type="button"
              className="flex w-full items-center gap-2 rounded p-1 hover:bg-muted"
              onClick={() => {
                clear(s.id);
                navigate(paths.session(s.workspaceId, s.id));
              }}
            >
              <Bell className="size-3" />
              <span className="flex-1 truncate">{s.title}</span>
              {due > now ? new Date(due).toLocaleTimeString() : t('desk.snooze')}
            </button>
          );
        })}
    </div>
  );
}

export function ExtraActions({ session: s }: { session: Session }) {
  const panes = usePanes();
  const { sessionId } = useParams();
  const { openWindow } = platformApi();
  const send = useSendToSession(s.id);
  const otherSession = s.id !== sessionId;
  if (!otherSession && !openWindow) return null;
  return (
    <>
      {send && (
        <ContextMenuItem className={COMPACT_ITEM} onClick={send} data-menu-item="send-message">
          <Send aria-hidden className={COMPACT_ICON} />
          {t('session.sendMessage')}
        </ContextMenuItem>
      )}
      {panes && otherSession && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onClick={() =>
            panes.open({ kind: 'session', params: { sessionId: s.id, label: s.title } })
          }
        >
          <Columns2 className={COMPACT_ICON} />
          {t('desk.split')}
        </ContextMenuItem>
      )}
      {openWindow && (
        <ContextMenuItem
          className={COMPACT_ITEM}
          onClick={() => void openWindow(paths.session(s.workspaceId, s.id))}
        >
          <ExternalLink className={COMPACT_ICON} />
          {t('desk.pop')}
        </ContextMenuItem>
      )}
      {otherSession && (
        <ContextMenuSub>
          <ContextMenuSubTrigger className={COMPACT_ITEM}>
            <Bell className={COMPACT_ICON} />
            {t('desk.snooze')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-40">
            <ContextMenuItem
              className={COMPACT_ITEM}
              onClick={() => reminders.set((old) => ({ ...old, [s.id]: Date.now() + 3600000 }))}
            >
              1 h
            </ContextMenuItem>
            <ContextMenuItem
              className={COMPACT_ITEM}
              onClick={() => {
                const due = new Date();
                due.setDate(due.getDate() + 1);
                due.setHours(9, 0, 0, 0);
                reminders.set((old) => ({ ...old, [s.id]: due.getTime() }));
              }}
            >
              {t('automations.moment.tomorrow', { time: '09:00' })}
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      <ContextMenuSeparator />
    </>
  );
}
export function useHover(s: Session) {
  const [rect, setRect] = useState<DOMRect>();
  const timer = useRef<number>(0);
  const leave = () => {
    clearTimeout(timer.current);
    setRect(undefined);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    events: {
      onMouseEnter: (e: React.MouseEvent) => {
        const box = e.currentTarget.getBoundingClientRect();
        timer.current = window.setTimeout(() => setRect(box), 550);
      },
      onMouseLeave: leave,
      onPointerDownCapture: leave,
    },
    card: rect && createPortal(<SessionCard s={s} rect={rect} />, document.body),
  };
}
function SessionCard({ s, rect }: { s: Session; rect: DOMRect }) {
  const activity = useSessionActivity(s.id);
  const { client } = useHostConnection();
  const [stats, setStats] = useState('');
  const [approval, setApproval] = useState('');
  useEffect(() => {
    if (s.state !== 'awaiting_approval') return;
    let active = true;
    void client?.request('session.get', { sessionId: s.id }).then(
      ({ pendingApprovals }) => {
        if (active)
          setApproval(
            pendingApprovals
              .map(
                ({ detail }) =>
                  detail?.display.command ?? detail?.display.summary ?? detail?.toolName,
              )
              .filter(Boolean)
              .join(' · '),
          );
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [client, s.state, s.id]);
  useEffect(() => {
    let active = true;
    void client
      ?.request('workspace.diff', {
        sessionId: s.id,
        workspaceId: s.workspaceId,
        source: { kind: 'uncommitted' },
      })
      .then(
        (r) => {
          if (active && r.repo)
            setStats([r.branch, `+${r.added ?? 0}`, `−${r.removed ?? 0}`].join(' '));
        },
        () => {},
      );
    return () => {
      active = false;
    };
  }, [client, s.id, s.workspaceId]);
  return (
    <div
      className="pointer-events-none fixed z-(--layer-floating) w-72 space-y-1 rounded-xl border bg-popover p-3 text-xs shadow-lg"
      style={{
        left: Math.max(4, Math.min(innerWidth - 300, rect.right + 6)),
        top: Math.max(4, Math.min(rect.top, innerHeight - 170)),
      }}
    >
      <p className="line-clamp-2 break-words font-medium">{s.title}</p>
      {activity && <ActivityText activity={activity} />}
      {s.state === 'awaiting_approval' && (
        <p className="line-clamp-2">
          {t('session.marker.awaitingApproval')} {approval}
        </p>
      )}
      <p className="line-clamp-3">{s.lastError?.message ?? s.wrapUp?.recap}</p>
      <p className="truncate font-mono text-muted-foreground">{s.cwd}</p>
      <p>{stats}</p>
    </div>
  );
}

export function Pressure() {
  const { client } = useHostConnection();
  const navigate = useNavigate();
  const [high, setHigh] = useState(false);
  const [jobs, setJobs] = useState<(HostProcess & { cpu: number; mb: number })[]>([]);
  const [summary, setSummary] = useState('');
  const [error, setError] = useState('');
  const canStop = useCan('session.write');
  useEffect(() => {
    if (!client || !platformApi().pressure) return;
    let active = true;
    const check = async () => {
      const p = await platformApi().pressure?.();
      if (!p || !active) return;
      const busy = p.load > 1.2 || p.free < 0.025;
      setHigh(busy);
      setSummary(`CPU × ${p.load.toFixed(1)} · RAM ${Math.round((1 - p.free) * 100)}%`);
      if (busy) {
        const { processes } = await client.request('process.list', {});
        const running = processes.filter((j) => j.status === 'running');
        const sample = await platformApi().pressure?.(
          running.flatMap((j) => (j.pid ? [j.pid] : [])),
        );
        if (active)
          setJobs(
            running
              .map((j) => ({ ...j, ...(sample?.usage[j.pid ?? 0] ?? { cpu: 0, mb: 0 }) }))
              .sort((a, b) => b.cpu - a.cpu || b.mb - a.mb),
          );
      }
    };
    const tick = () => void check().catch((e) => setError(describe(e)));
    tick();
    const timer = setInterval(tick, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [client]);
  if (!high) return null;
  return (
    <Popover>
      <PopoverTrigger className="flex items-center gap-2 p-2 text-xs">
        <TriangleAlert className="size-4 text-icon-warning" />
        {t('desk.pressure')}
      </PopoverTrigger>
      <PopoverContent className="max-h-80 w-72 overflow-auto p-2 text-xs">
        <p className="mb-1 tabular-nums">{summary}</p>
        {jobs.map((j) => (
          <div key={j.id} className="flex gap-1 py-1">
            <button
              className="flex-1 truncate text-left"
              type="button"
              onClick={() => navigate(paths.session(j.workspaceId, j.source.sessionId))}
            >
              {j.name}{' '}
              {j.mb > 0 && (
                <span className="tabular-nums">
                  {Math.round(j.cpu)}% · {Math.round(j.mb)} MB
                </span>
              )}
            </button>
            {canStop && j.stopSignals.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  void client
                    ?.request('process.stop', {
                      processId: j.id,
                      signal: j.stopSignals.includes('SIGKILL') ? 'SIGKILL' : j.stopSignals[0],
                    })
                    .then(
                      () => setJobs((current) => current.filter((p) => p.id !== j.id)),
                      (e) => setError(describe(e)),
                    )
                }
              >
                {t('session.stop')}
              </button>
            )}
          </div>
        ))}
        {error && <ErrorNote>{error}</ErrorNote>}
      </PopoverContent>
    </Popover>
  );
}
