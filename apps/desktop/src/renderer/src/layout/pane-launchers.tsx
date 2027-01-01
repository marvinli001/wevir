// 顶栏、窗格菜单与窄窗浮层共用开关。

import { cn } from 'cn';
import { Check } from 'lucide-react';
import { IconButton } from '@/components/icon-button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useHostConnection } from '@/host/host-connection';
import { formatShortcut, useKeybindings } from '@/lib/shortcuts';
import { displayPanes } from './arrange';
import { usePaneAccess } from './pane-access';
import type { PaneController } from './pane-controller';
import { type PaneKind, paneKindUsable } from './pane-kinds';
import { paneIcon, paneKindName } from './pane-registry';
import { findKindTab } from './pane-state';

type LauncherKind = Extract<PaneKind, 'terminal' | 'browser' | 'files'>;

export const PANE_LAUNCHERS: readonly LauncherKind[] = ['terminal', 'browser', 'files'];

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
