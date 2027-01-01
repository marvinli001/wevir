import { cn } from 'cn';
import {
  Columns2,
  Ellipsis,
  Maximize2,
  Minimize2,
  PictureInPicture2,
  Plus,
  Rows2,
  X,
} from 'lucide-react';
import { type KeyboardEvent, type MouseEvent, useMemo, useState } from 'react';
import { IconButton } from '@/components/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tab, TabList } from '@/components/ui/tabs';
import { t } from '@/i18n';
import { formatShortcut, useKeybindings } from '@/lib/shortcuts';
import type { DisplayPane } from './arrange';
import { player } from './mini-player';
import { usePaneAccess } from './pane-access';
import { usePanes } from './pane-controller';
import { PaneHeaderProvider } from './pane-header';
import { openableKinds, PANE_KIND_SPECS } from './pane-kinds';
import { PaneStart } from './pane-launchers';
import { PaneContent, type PaneContext, paneIcon, paneKindName, paneTitle } from './pane-registry';
import { expandedPaneScope, type PaneTab } from './pane-state';

/**
 * 窗格（desktop-layout.md §3.6）：圆角卡片，窗格头左边是标题或标签条，右边是更多、最大化、关闭；双击窗格头的
 * 空白处最大化或还原。被折叠在一起的几个窗格显示成一个，标签条按原来的窗格分段。内容可以换掉标题、在“更多”左边加按钮
 * （pane-header.tsx）。
 */
export function Pane({ pane, context }: { pane: DisplayPane; context: PaneContext }) {
  const floating = player.use();
  const bindings = useKeybindings();
  const panes = usePanes();
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const slots = useMemo(
    () => ({ title: titleSlot, actions: actionsSlot }),
    [titleSlot, actionsSlot],
  );
  if (!panes) return null;
  const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
  if (!active) return <PaneStart id={pane.id} panes={panes} context={context} />;
  const maximized = panes.maximized === pane.id;
  const focused =
    panes.scope.focus[0] !== undefined && pane.groupIds.includes(panes.scope.focus[0]);
  const showTabs = pane.tabs.length > 1 || PANE_KIND_SPECS[active.kind].multiple;
  const title = paneTitle(active);
  const ActiveIcon = paneIcon(active.kind);

  const onHeaderDoubleClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    panes.toggleMaximize(pane.id);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !maximized) return;
    event.preventDefault();
    panes.toggleMaximize(pane.id);
  };

  return (
    <section
      aria-label={title}
      data-pane-id={pane.id}
      data-aux-pane=""
      tabIndex={-1}
      onPointerDownCapture={() => panes.focus(pane.id)}
      onKeyDown={onKeyDown}
      className="surface-card flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden outline-none focus-visible:focus-field"
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 双击窗格头最大化只是鼠标的便捷操作，键盘有最大化按钮与快捷键。 */}
      <header
        onDoubleClick={onHeaderDoubleClick}
        className={cn(
          'flex h-9 shrink-0 items-center gap-0.5 pr-1 pl-1.5 text-sm',
          focused ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        {showTabs ? (
          <TabStrip pane={pane} />
        ) : (
          <>
            <h2 className="flex min-w-0 items-center gap-1.5 px-1.5 font-medium [header:has([data-pane-title]>*)_&]:hidden">
              <ActiveIcon className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{title}</span>
            </h2>
            <div ref={setTitleSlot} data-pane-title className="flex min-w-0 items-center" />
          </>
        )}
        {showTabs && <NewTabMenu groupId={pane.id} />}
        <div className="min-w-2 flex-1 self-stretch" />
        {(active.kind === 'browser' || active.kind === 'simulator') && (
          <button
            type="button"
            title={t('desk.pip')}
            className="rounded p-1 hover:bg-muted"
            onClick={() => {
              if (floating?.tab.id === active.id) player.set(undefined);
              else {
                player.set({ tab: active, context });
                panes.toggleAux();
              }
            }}
          >
            <PictureInPicture2 className="size-4" />
          </button>
        )}
        <div ref={setActionsSlot} className="flex shrink-0 items-center gap-0.5 empty:hidden" />
        <MoreMenu pane={pane} active={active} />
        <IconButton
          label={t(maximized ? 'pane.restore' : 'pane.maximize')}
          shortcut={formatShortcut(bindings.maximize)}
          size="icon-xs"
          onClick={() => panes.toggleMaximize(pane.id)}
          tooltipSide="bottom"
        >
          {maximized ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
        <IconButton
          label={t('pane.close')}
          size="icon-xs"
          onClick={() => panes.closeGroups(pane.groupIds)}
          tooltipSide="bottom"
        >
          <X />
        </IconButton>
      </header>
      <div role="tabpanel" aria-label={title} className="min-h-0 flex-1 overflow-hidden">
        <PaneHeaderProvider value={slots}>
          {floating?.tab.id === active.id ? (
            <button
              type="button"
              className="size-full text-sm"
              onClick={() => player.set(undefined)}
            >
              {t('desk.pip')}
            </button>
          ) : (
            <PaneContent key={active.id} tab={active} context={context} />
          )}
        </PaneHeaderProvider>
      </div>
    </section>
  );
}

/**
 * 标签条：每个标签有图标、名称和关闭按钮；被并在一起的窗格之间画一条竖线。选中的底色是一块单独的指示，换标签时滑过去
 * （components/glide.tsx）。
 */
function TabStrip({ pane }: { pane: DisplayPane }) {
  const panes = usePanes();
  if (!panes) return null;
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, tab: PaneTab) => {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    event.preventDefault();
    panes.closeTab(tab.id);
  };
  return (
    <TabList
      value={pane.activeTabId}
      onValueChange={(id) => panes.activate(id)}
      className="relative isolate flex h-8 min-w-0 shrink items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
    >
      {pane.tabs.map((tab, index) => {
        const Icon = paneIcon(tab.kind);
        const selected = tab.id === pane.activeTabId;
        const title = paneTitle(tab);
        return (
          <div key={tab.id} className="flex shrink-0 items-center">
            {index > 0 && pane.segmentStarts.includes(index) && (
              <span aria-hidden className="mx-1 h-4 w-px bg-border" />
            )}
            <div
              data-indicator-target
              className={cn(
                'group/tab flex items-center rounded-lg pr-0.5 transition-colors duration-150 ease-smooth',
                selected ? 'text-foreground' : 'hover:bg-accent/60',
              )}
            >
              <Tab
                value={tab.id}
                onKeyDown={(event) => onTabKeyDown(event, tab)}
                className="flex max-w-48 items-center gap-1.5 rounded-lg pr-1 pl-2"
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{title}</span>
              </Tab>
              <button
                type="button"
                tabIndex={-1}
                aria-label={t('pane.closeTab', { title })}
                onClick={() => panes.closeTab(tab.id)}
                className={cn(
                  'relative flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none after:absolute after:-inset-1 hover:bg-accent hover:text-foreground focus-visible:focus-ring',
                  !selected && 'opacity-0 group-hover/tab:opacity-100',
                )}
              >
                <X className="size-3" aria-hidden />
              </button>
            </div>
          </div>
        );
      })}
    </TabList>
  );
}

/** “＋”：选一个种类，加进这个窗格（截图 03）。 */
function NewTabMenu({ groupId }: { groupId: string }) {
  const panes = usePanes();
  const access = usePaneAccess();
  if (!panes) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <IconButton label={t('pane.newTab')} size="icon-xs" tooltipSide="bottom">
            <Plus />
          </IconButton>
        }
      />
      <DropdownMenuContent className="w-44">
        {openableKinds(import.meta.env.DEV, access).map((kind) => {
          const Icon = paneIcon(kind);
          return (
            <DropdownMenuItem key={kind} onClick={() => panes.open({ kind, into: groupId })}>
              <Icon aria-hidden />
              {paneKindName(kind)}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** “⋯”：拆分、移到别的窗格、关闭；折叠时说明合并了几个窗格。 */
function MoreMenu({ pane, active }: { pane: DisplayPane; active: PaneTab }) {
  const panes = usePanes();
  if (!panes) return null;
  const { groups } = expandedPaneScope(panes.scope);
  const group = groups.find((candidate) => candidate.tabs.some((tab) => tab.id === active.id));
  const canSplit = (group?.tabs.length ?? 0) > 1;
  const others = groups.filter((candidate) => candidate.id !== group?.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <IconButton label={t('pane.more')} size="icon-xs" tooltipSide="bottom">
            <Ellipsis />
          </IconButton>
        }
      />
      <DropdownMenuContent align="end" className="w-48">
        {pane.groupIds.length > 1 && (
          <>
            <DropdownMenuItem disabled>
              {t('pane.merged', { count: pane.groupIds.length })}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem disabled={!canSplit} onClick={() => panes.split(active.id, 'right')}>
          <Columns2 aria-hidden />
          {t('pane.splitRight')}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canSplit} onClick={() => panes.split(active.id, 'down')}>
          <Rows2 aria-hidden />
          {t('pane.splitDown')}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={others.length === 0}>
            {t('pane.moveTo')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-44">
            {others.map((other) => {
              const shown = other.tabs.find((tab) => tab.id === other.activeTabId) ?? other.tabs[0];
              if (!shown) return null;
              const Icon = paneIcon(shown.kind);
              return (
                <DropdownMenuItem key={other.id} onClick={() => panes.move(active.id, other.id)}>
                  <Icon aria-hidden />
                  <span className="truncate">{paneTitle(shown)}</span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => panes.closeGroups(pane.groupIds)}>
          <X aria-hidden />
          {t('pane.close')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
