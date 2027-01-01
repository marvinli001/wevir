import type { Session, SessionId, WorkspaceId } from '@wevir/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { assistantsAvailability } from '@/assistants/assistants-model';
import { automationsAvailability } from '@/automations/automations-model';
import { ErrorNote } from '@/components/error-note';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useWorkbenchData } from '@/data/workbench-data';
import { openFile } from '@/files/files-store';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { useHistoryNav } from '@/lib/history-nav';
import { getShortcut, IS_MAC, matchesShortcut } from '@/lib/shortcuts';
import { createPersistedStore } from '@/lib/store';
import { platformApi } from '@/platform/platform';
import { pluginsAvailability } from '@/plugins/plugins-model';
import { paths, SETTINGS_TABS } from '@/routes/paths';
import { setThemeMode } from '@/theme/theme';
import { tuningAvailability } from '@/tuning/tuning-model';
import { usePaneAccess } from './pane-access';
import { reopen, usePanes } from './pane-controller';
import { openableKinds } from './pane-kinds';
import { paneKindName } from './pane-registry';

export const holdQuit = createPersistedStore('wevir.hold-quit', false, (v) =>
  typeof v === 'boolean' ? v : undefined,
);
export const quickChat = createPersistedStore('wevir.quick-chat', false, (v) =>
  typeof v === 'boolean' ? v : undefined,
);
const overlay =
  'fixed left-1/2 top-1/2 z-(--layer-floating) -translate-1/2 rounded-xl border bg-popover p-3 text-sm shadow-xl';
export function WindowGestures() {
  const [holding, setHolding] = useState(false);
  const hold = holdQuit.use(),
    quick = quickChat.use();
  const history = useHistoryNav();
  const latest = useRef(history);
  latest.current = history;
  const [arrow, setArrow] = useState(0);
  useEffect(() => {
    if (!IS_MAC || !hold || !platformApi().quitAfterHold) return;
    let timer: number | undefined;
    const cancel = () => {
      clearTimeout(timer);
      timer = undefined;
      setHolding(false);
    };
    const down = (event: KeyboardEvent) => {
      if (
        !event.isTrusted ||
        event.code !== 'KeyQ' ||
        !event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      if (event.repeat || timer !== undefined) return;
      setHolding(true);
      timer = window.setTimeout(() => {
        cancel();
        void platformApi().quitAfterHold?.();
      }, 700);
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'KeyQ' || !event.metaKey) cancel();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', cancel);
    return () => {
      cancel();
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', cancel);
    };
  }, [hold]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === 'wevir.hold-quit') holdQuit.set(event.newValue === 'true');
      if (event.key === 'wevir.quick-chat') quickChat.set(event.newValue === 'true');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    void platformApi()
      .windowPreferences?.(hold, quick)
      .then((ok) => {
        if (!ok) quickChat.set(false);
      });
  }, [hold, quick]);
  useEffect(() => {
    if (!IS_MAC) return;
    let x = 0,
      y = 0,
      locked = false,
      timer = 0;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.defaultPrevented) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        x = y = 0;
        locked = false;
        setArrow(0);
      }, 180);
      if (locked) return;
      if (
        e
          .composedPath()
          .some(
            (n) =>
              n instanceof HTMLElement &&
              n.scrollWidth > n.clientWidth &&
              /auto|scroll/.test(getComputedStyle(n).overflowX),
          ) ||
        document.querySelector('[role="dialog"]')
      ) {
        locked = true;
        return;
      }
      x += e.deltaX;
      y += Math.abs(e.deltaY);
      if (y > 12 && y > Math.abs(x)) {
        locked = true;
        setArrow(0);
        return;
      }
      const h = latest.current;
      if (Math.abs(x) < 24 || !(x < 0 ? h.canBack : h.canForward)) return;
      setArrow(Math.sign(x));
      if (Math.abs(x) > 140) {
        locked = true;
        if (x < 0) h.back();
        else h.forward();
      }
    };
    window.addEventListener('wheel', wheel, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('wheel', wheel);
    };
  }, []);
  return (
    <>
      {holding && <div className={overlay}>{t('desk.quit')}</div>}
      {arrow !== 0 && (
        <div className={overlay} style={{ left: arrow < 0 ? '5%' : '95%' }}>
          {arrow < 0 ? '←' : '→'}
        </div>
      )}
    </>
  );
}

type Mode = 'commands' | 'files' | 'code';
interface Row {
  label: string;
  run: () => void;
  path?: string;
  line?: number;
  ranges?: number[][];
}
const recent: string[] = [];
function go(session: Session) {
  return paths.session(session.workspaceId, session.id);
}
export function useSecondaryPages() {
  const { client } = useHostConnection();
  const features = client?.hello.features;
  const manage = client?.can('host.manage') ?? true;
  return (
    [
      { id: 'assistants', enabled: assistantsAvailability(features) === 'ready' },
      { id: 'automations', enabled: automationsAvailability(features) === 'ready' },
      { id: 'plugins', enabled: manage && pluginsAvailability(features) === 'ready' },
      { id: 'tuning', enabled: manage && tuningAvailability(features) === 'ready' },
    ] as const
  )
    .filter((page) => page.enabled)
    .map(({ id }) => ({ id, label: t(`sidebar.${id}`), path: paths[id]() }));
}

export function DeskNav({ workspaceId }: { workspaceId: string | undefined }) {
  const { sessionId } = useParams();
  const data = useWorkbenchData();
  const pages = useSecondaryPages();
  const panes = usePanes();
  const access = usePaneAccess();
  const navigate = useNavigate();
  const { client } = useHostConnection();
  const [mode, setMode] = useState<Mode>();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [results, setResults] = useState<Row[]>([]);
  const [error, setError] = useState<string>();
  const [limited, setLimited] = useState(false);
  const [flags, setFlags] = useState({ regex: false, word: false, sensitive: false });
  const [mru, setMru] = useState<{ list: Session[]; i: number }>();
  const entries = data.status === 'ready' ? data.workspaces : [];
  const sessions = useMemo(() => entries.flatMap((e) => e.sessions), [entries]);
  const latest = useRef({ panes, sessions, mru });
  latest.current = { panes, sessions, mru };
  useEffect(() => {
    if (!sessionId) return;
    const i = recent.indexOf(sessionId);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(sessionId);
    recent.splice(64);
  }, [sessionId]);
  useEffect(() => {
    const split = (e: Event) => {
      const s = (e as CustomEvent<Session>).detail;
      if (s.id !== sessionId)
        latest.current.panes?.open({
          kind: 'session',
          params: { sessionId: s.id, label: s.title },
        });
    };
    const key = (e: KeyboardEvent) => {
      const { panes, sessions, mru } = latest.current;
      if (
        e.isComposing ||
        e.defaultPrevented ||
        (e.target instanceof Element && e.target.closest('[data-shortcut]'))
      )
        return;
      if (mru && e.key === 'Escape') {
        e.preventDefault();
        setMru(undefined);
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (e.ctrlKey && e.key === 'Tab' && !e.metaKey && !e.altKey && sessions.length > 1) {
        if ((e.target as Element)?.closest?.('[data-aux-pane]')) return;
        e.preventDefault();
        const list =
          mru?.list ??
          [...sessions].sort(
            (a, b) =>
              (recent.indexOf(a.id) < 0 ? 1000 : recent.indexOf(a.id)) -
              (recent.indexOf(b.id) < 0 ? 1000 : recent.indexOf(b.id)),
          );
        setMru({ list, i: ((mru?.i ?? 0) + (e.shiftKey ? -1 : 1) + list.length) % list.length });
        return;
      }
      if (matchesShortcut(e, getShortcut('reopen')) && panes) {
        e.preventDefault();
        reopen(panes);
        return;
      }
      const next = matchesShortcut(e, getShortcut('commands'))
        ? 'commands'
        : panes && workspaceId
          ? matchesShortcut(e, getShortcut('searchCode')) && client?.supports('workspace_tools')
            ? 'code'
            : matchesShortcut(e, getShortcut('quickFile'))
              ? 'files'
              : undefined
          : undefined;
      if (!next) return;
      e.preventDefault();
      setMode(next);
      setQuery('');
      setIndex(0);
    };
    const release = (e: KeyboardEvent) => {
      if (e.key !== 'Control') return;
      const m = latest.current.mru;
      const item = m?.list[m.i];
      if (item) navigate(go(item));
      setMru(undefined);
    };
    const blur = () => setMru(undefined);
    window.addEventListener('wevir-split', split);
    window.addEventListener('keydown', key, true);
    window.addEventListener('keyup', release);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('wevir-split', split);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', blur);
    };
  }, [navigate, workspaceId, sessionId, client]);
  useEffect(() => {
    setResults([]);
    setError(undefined);
    setLimited(false);
    setIndex(0);
    if (!client || !workspaceId || !mode || mode === 'commands' || (mode === 'code' && !query))
      return;
    let active = true;
    const search = async () => {
      const scope = {
        workspaceId: workspaceId as WorkspaceId,
        ...(sessionId && { sessionId: sessionId as SessionId }),
        query,
      };
      const list =
        mode === 'code'
          ? await client
              .request('workspace.searchCode', { ...scope, ...flags })
              .then((r) => ({ items: r.matches, truncated: r.truncated }))
          : await client.request('workspace.files', { ...scope, kind: 'file' }).then((r) => ({
              items: r.entries.map((e) => ({
                path: e.path,
                line: undefined,
                text: e.path,
                ranges: [],
              })),
              truncated: r.truncated,
            }));
      if (!active) return;
      setLimited(!!list.truncated);
      setResults(
        list.items.map(({ path, line, text, ranges }) => ({
          label: text,
          ...(line && { path, line, ranges }),
          run: () => openFile(latest.current.panes, path, line),
        })),
      );
    };
    const timer = setTimeout(
      () =>
        void search().catch((e) => {
          if (active) setError(describe(e));
        }),
      180,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, mode, query, flags, sessionId, workspaceId]);
  const rows: Row[] =
    mode === 'commands'
      ? [
          {
            label: t('sidebar.newSession'),
            run: () => navigate(workspaceId ? paths.draft(workspaceId) : '/'),
          },
          ...(sessionId && workspaceId && platformApi().openWindow
            ? [
                {
                  label: t('desk.pop'),
                  run: () => void platformApi().openWindow?.(paths.session(workspaceId, sessionId)),
                },
              ]
            : []),
          ...(panes && workspaceId
            ? [
                {
                  label: t('files.goToFile'),
                  run: () => {
                    setQuery('');
                    setMode('files');
                  },
                },
                ...(client?.supports('workspace_tools')
                  ? [
                      {
                        label: t('desk.code'),
                        run: () => {
                          setQuery('');
                          setMode('code');
                        },
                      },
                    ]
                  : []),
              ]
            : []),
          ...(panes
            ? [
                { label: t('desk.reopen'), run: () => reopen(panes) },
                ...openableKinds(false, access).map((kind) => ({
                  label: paneKindName(kind),
                  run: () => panes.open({ kind }),
                })),
              ]
            : []),
          ...pages.map(({ label, path }) => ({ label, run: () => navigate(path) })),
          ...SETTINGS_TABS.map((tab) => ({
            label: t(`settings.tab.${tab}`),
            run: () => navigate(paths.settings(tab)),
          })),
          ...(['system', 'light', 'dark'] as const).map((theme) => ({
            label: `${t('settings.appearance.theme')} · ${t(`settings.appearance.theme.${theme}`)}`,
            run: () => setThemeMode(theme),
          })),
          ...entries.map(({ workspace: w }) => ({
            label: w.displayName,
            run: () => navigate(paths.draft(w.id)),
          })),
          ...sessions.map((s) => ({
            label: s.title || t('session.untitled'),
            run: () => navigate(go(s)),
          })),
        ].filter((row) => row.label.toLowerCase().includes(query.toLowerCase()))
      : results;
  const select = (row?: Row) => {
    if (row) {
      setMode(undefined);
      row.run();
    }
  };
  const title = t(
    mode === 'files' ? 'files.goToFile' : mode === 'code' ? 'desk.code' : 'desk.commands',
  );
  return (
    <>
      {mru && (
        <div className={`${overlay} max-h-[70vh] w-96 max-w-full overflow-auto`}>
          {mru.list.map((s, i) => (
            <div
              key={s.id}
              ref={(el) => {
                if (i === mru.i) el?.scrollIntoView({ block: 'nearest' });
              }}
              className={`truncate rounded p-2 ${i === mru.i ? 'bg-accent' : ''}`}
            >
              {s.state === 'running' ? '◌ ' : s.state === 'awaiting_approval' ? '◇ ' : ''}
              {s.title || t('session.untitled')}
            </div>
          ))}
        </div>
      )}
      <Dialog
        open={!!mode}
        onOpenChange={(open) => {
          if (!open) setMode(undefined);
        }}
      >
        <DialogContent className="gap-2 p-3 sm:max-w-xl">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <div className="flex gap-1 pr-9">
            <input
              className="min-w-0 flex-1 px-2 outline-none"
              placeholder={title}
              maxLength={256}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') select(rows[index]);
                if (rows.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                  e.preventDefault();
                  setIndex((i) => (i + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length);
                }
              }}
            />
            {mode === 'code' &&
              (['sensitive', 'word', 'regex'] as const).map((f, i) => (
                <button
                  key={f}
                  type="button"
                  className="rounded p-1 text-xs aria-pressed:bg-accent"
                  aria-pressed={flags[f]}
                  onClick={() => setFlags({ ...flags, [f]: !flags[f] })}
                >
                  {['Aa', 'Ab', '.*'][i]}
                </button>
              ))}
          </div>
          {error && <ErrorNote>{error}</ErrorNote>}
          <div className="max-h-[55dvh] overflow-auto">
            {rows.map((row, i) => (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: 同名命令与结果按搜索位置区分，行无本地状态。
                key={row.label + i}
                type="button"
                className={
                  'block w-full truncate rounded p-2 text-left text-sm hover:bg-muted ' +
                  (i === index ? 'bg-accent' : '')
                }
                ref={(node) => {
                  if (index === i) node?.scrollIntoView({ block: 'nearest' });
                }}
                onClick={() => select(row)}
              >
                {row.path && (
                  <span className="block truncate text-xs text-muted-foreground">
                    {row.path} · {row.line}
                  </span>
                )}
                {row.ranges?.length ? (
                  <code>
                    {row.ranges.map(([a, b], j) => (
                      <span key={String(a)}>
                        {row.label.slice(row.ranges?.[j - 1]?.[1] ?? 0, a)}
                        <mark>{row.label.slice(a, b)}</mark>
                      </span>
                    ))}
                    {row.label.slice(row.ranges.at(-1)?.[1])}
                  </code>
                ) : (
                  row.label
                )}
              </button>
            ))}
            {limited && <p className="text-center">…</p>}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
