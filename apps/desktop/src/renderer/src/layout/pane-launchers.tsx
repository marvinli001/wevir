// 顶栏、窗格菜单与窄窗浮层共用开关。

import { cn } from 'cn';
import { Check, ChevronDown, MessagesSquare, X } from 'lucide-react';
import { useDiffSupported } from '@/changes/changes-data';
import { IconButton } from '@/components/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useFilesSupported } from '@/files/files-data';
import { useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { formatShortcut, useKeybindings } from '@/lib/shortcuts';
import { useRetroSupported } from '@/retro/retro-data';
import { displayPanes } from './arrange';
import { usePaneAccess } from './pane-access';
import type { PaneController } from './pane-controller';
import { type PaneKind, paneKindUsable } from './pane-kinds';
import { type PaneContext, paneIcon, paneKindName } from './pane-registry';
import { findKindTab } from './pane-state';

type LauncherKind = Extract<PaneKind, 'terminal' | 'browser' | 'files'>;

export const PANE_LAUNCHERS: readonly LauncherKind[] = ['terminal', 'browser', 'files'];

const START_ROW =
  'flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-sm outline-none transition-colors hover:bg-accent/70 focus-visible:focus-ring';

export function PaneStart({
  id,
  panes,
  context: { entry, sessionId },
}: {
  id: string;
  panes: PaneController;
  context: PaneContext;
}) {
  const { client } = useHostConnection();
  const access = usePaneAccess();
  const bindings = useKeybindings();
  const files = useFilesSupported();
  const changes = useDiffSupported();
  const retro = useRetroSupported();
  const overlay = panes.plan.mode === 'overlay';
  const session = entry?.sessions.find((item) => item.id === sessionId);
  const peers = (entry?.sessions ?? []).filter(
    (item) => item.id !== sessionId && !item.parentSessionId && !item.side && !item.archivedAt,
  );
  const kinds: PaneKind[] = [];
  if (entry && files && session?.origin?.kind !== 'synced') kinds.push('files');
  if (entry && access.terminalWrite && client?.supports('user_terminal')) kinds.push('terminal');
  if (session && access.browserPane) kinds.push('browser');
  if (session && changes) kinds.push('changes');
  if (session) kinds.push('tasks');
  if (session && retro) kinds.push('retro');
  if (access.simulator) kinds.push('simulator');
  return (
    <section
      data-pane-id={id}
      data-aux-pane=""
      tabIndex={-1}
      aria-label={t('layout.openPane')}
      className="surface-card flex size-full min-h-0 min-w-0 flex-col overflow-hidden outline-none focus-visible:focus-field"
    >
      {!overlay && (
        <div className="flex h-9 shrink-0 items-center justify-end px-1">
          <IconButton label={t('pane.close')} size="icon-xs" onClick={panes.toggleAux}>
            <X />
          </IconButton>
        </div>
      )}
      <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto px-5', !overlay && 'pb-9')}>
        <div className="mx-auto my-auto w-full max-w-72 space-y-0.5 py-4">
          <h2 className="mb-3 text-center text-sm font-medium">{t('layout.openPane')}</h2>
          {kinds.map((kind) => {
            const Icon = paneIcon(kind);
            return (
              <button
                key={kind}
                type="button"
                className={START_ROW}
                onClick={() => panes.open({ kind })}
              >
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{paneKindName(kind)}</span>
                {(kind === 'terminal' || kind === 'browser' || kind === 'files') && (
                  <kbd className="shrink-0 rounded-md border px-1.5 text-muted-foreground">
                    {formatShortcut(bindings[kind])}
                  </kbd>
                )}
              </button>
            );
          })}
          {peers.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger className={START_ROW}>
                <MessagesSquare aria-hidden className="size-4 text-muted-foreground" />
                {paneKindName('session')}
                <ChevronDown aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-(--anchor-width)">
                {peers.map(({ id, title }) => (
                  <DropdownMenuItem
                    key={id}
                    onClick={() =>
                      panes.open({ kind: 'session', params: { sessionId: id, label: title } })
                    }
                  >
                    <span className="truncate">{title || t('session.untitled')}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {kinds.length === 0 && peers.length === 0 && (
            <p className="text-center text-sm text-muted-foreground">
              {t(client ? 'files.unsupported' : 'settings.noHost')}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function launcherTab(panes: PaneController, kind: LauncherKind) {
  const shown = displayPanes(panes.auxShown ? panes.plan.tree : undefined);
  return findKindTab(
    panes.scope,
    kind,
    shown.map((pane) => pane.activeTabId),
  );
}

/** 打开快捷键始终显示对应窗格。 */
export function showPaneKind(panes: PaneController, kind: LauncherKind): void {
  const found = launcherTab(panes, kind);
  if (found) panes.activate(found.tab.id);
  else panes.open({ kind });
}

export function PaneLaunchers({
  panes,
  location,
}: {
  panes: PaneController | undefined;
  location: 'header' | 'menu' | 'overlay';
}) {
  const { client } = useHostConnection();
  const access = usePaneAccess();
  const bindings = useKeybindings();
  return PANE_LAUNCHERS.filter(
    (kind) =>
      (location === 'overlay' ||
        (location === 'header' ? kind === 'terminal' : kind !== 'terminal')) &&
      paneKindUsable(kind, access) &&
      (kind !== 'terminal' || client?.supports('user_terminal')),
  ).map((kind) => {
    const Icon = paneIcon(kind);
    const shown = panes !== undefined && launcherTab(panes, kind)?.shown === true;
    const toggle = () => panes && (shown ? panes.collapseKind(kind) : showPaneKind(panes, kind));
    if (location === 'menu')
      return (
        <DropdownMenuItem key={kind} onClick={toggle} data-testid={`launch-${kind}`}>
          <Icon aria-hidden />
          {paneKindName(kind)}
          {shown && <Check className="ml-auto" aria-hidden />}
        </DropdownMenuItem>
      );
    return (
      <IconButton
        key={kind}
        label={paneKindName(kind)}
        shortcut={formatShortcut(bindings[kind])}
        aria-pressed={shown}
        className={cn(shown && 'bg-accent')}
        disabled={panes === undefined}
        onClick={toggle}
        tooltipSide="bottom"
        data-testid={`launch-${kind}`}
      >
        <Icon />
      </IconButton>
    );
  });
}
