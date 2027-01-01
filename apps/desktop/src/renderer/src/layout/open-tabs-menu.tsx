import { ChevronDown, X } from 'lucide-react';
import { Fragment, type KeyboardEvent } from 'react';
import { IconButton } from '@/components/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { formatShortcut, useKeybindings } from '@/lib/shortcuts';
import { usePaneAccess } from './pane-access';
import { usePanes } from './pane-controller';
import { openableKinds } from './pane-kinds';
import { PaneLaunchers } from './pane-launchers';
import { paneIcon, paneKindName, paneTitle } from './pane-registry';
import { tabCount } from './pane-state';

/** 窗格区的下拉菜单，零标签时也能直接打开文件与浏览器。 */
export function OpenTabsMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const bindings = useKeybindings();
  const panes = usePanes();
  if (!panes) return null;
  const count = tabCount(panes.scope);
  const closeOnDelete = (event: KeyboardEvent, tabId: string) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    event.preventDefault();
    panes.closeTab(tabId);
  };
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <IconButton
            label={count ? t('layout.openTabsCount', { count }) : t('layout.openPane')}
            className="w-5"
            data-testid="pane-menu"
            shortcut={formatShortcut(bindings.openTabs)}
            tooltipSide="bottom"
          >
            <ChevronDown aria-hidden />
          </IconButton>
        }
      />
      <DropdownMenuContent align="end" className="w-60">
        <PaneLaunchers panes={panes} location="menu" />
        <OpenPaneSubmenu />
        {count > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t('layout.openTabs')}</DropdownMenuLabel>
            {panes.scope.groups.map((group, index) => (
              <Fragment key={group.id}>
                {index > 0 && <DropdownMenuSeparator />}
                {group.tabs.map((tab) => {
                  const Icon = paneIcon(tab.kind);
                  const title = paneTitle(tab);
                  return (
                    <DropdownMenuItem
                      key={tab.id}
                      className="group/item"
                      onClick={() => panes.activate(tab.id)}
                      onKeyDown={(event) => closeOnDelete(event, tab.id)}
                    >
                      <Icon aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      {/* 只给鼠标用的关闭按钮（菜单项里不能再嵌一个可聚焦的按钮）；键盘在这一行上按 Delete。 */}
                      <span
                        aria-hidden
                        title={t('pane.closeTab', { title })}
                        onClick={(event) => {
                          event.stopPropagation();
                          event.preventDefault();
                          panes.closeTab(tab.id);
                        }}
                        className="flex size-4 items-center justify-center rounded-sm opacity-0 group-hover/item:opacity-100 hover:bg-accent"
                      >
                        <X className="size-3" />
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </Fragment>
            ))}
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** “打开窗格 ▸”：能打开的种类，新开的自成一个窗格（§3.1）。 */
export function OpenPaneSubmenu() {
  const panes = usePanes();
  const access = usePaneAccess();
  if (!panes) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t('layout.openPane')}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-44">
        {openableKinds(import.meta.env.DEV, access)
          .filter((kind) => kind !== 'browser' && kind !== 'files')
          .map((kind) => {
            const Icon = paneIcon(kind);
            return (
              <DropdownMenuItem key={kind} onClick={() => panes.open({ kind })}>
                <Icon aria-hidden />
                {paneKindName(kind)}
              </DropdownMenuItem>
            );
          })}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
