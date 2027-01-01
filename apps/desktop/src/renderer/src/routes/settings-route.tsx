import { hostSupports } from '@wevir/client-sdk';
import type { Permission } from '@wevir/protocol';
import { cn } from 'cn';
import {
  Archive,
  Bell,
  Brain,
  Cpu,
  Folder,
  Globe,
  HardDrive,
  Import,
  Info,
  Keyboard,
  type LucideIcon,
  Mic,
  MousePointerClick,
  Palette,
  Route,
  Search,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { type Location, NavLink, useLocation, useNavigate, useParams } from 'react-router';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { useHostConnection } from '@/host/host-connection';
import { hostIndicator } from '@/host/host-status';
import { type PlainMessageKey, t } from '@/i18n';
import {
  clampSidebarWidth,
  LAYOUT,
  settingsNavDocks,
  settingsNavWidth,
} from '@/layout/layout-rules';
import { layoutPrefs, useViewportWidth } from '@/layout/layout-state';
import { Splitter } from '@/layout/splitter';
import { WindowControls } from '@/layout/window-controls';
import { capabilities } from '@/platform/platform';
import { AppearanceSettings } from '@/settings/appearance-settings';
import { ApprovalRuleSettings } from '@/settings/approval-rule-settings';
import { ArchivedSettings } from '@/settings/archived-settings';
import { ComputerSettings } from '@/settings/computer-settings';
import { DevicesSettings } from '@/settings/devices-settings';
import { DictationSettings } from '@/settings/dictation-settings';
import { GeneralSettings } from '@/settings/general-settings';
import { ImportSettings } from '@/settings/import-settings';
import { MemorySettings } from '@/settings/memory-settings';
import { NotificationSettingsPage } from '@/settings/notification-settings-page';
import { PersonalizationSettings } from '@/settings/personalization-settings';
import { PrivacySettings } from '@/settings/privacy-settings';
import { ProviderSettings } from '@/settings/provider-settings';
import { RoutingSettingsPage } from '@/settings/routing-settings';
import { settingsTabVisible } from '@/settings/settings-access';
import { LIST_CARD, SettingsSection } from '@/settings/settings-ui';
import { ShortcutsSettings } from '@/settings/shortcuts-settings';
import { StorageSettings } from '@/settings/storage-settings';
import { WebSettingsPage } from '@/settings/web-settings';
import { WorkspaceSettings } from '@/settings/workspace-settings';
import { AppUpdateSettings } from '@/updates/update-settings';
import { NotFound } from './not-found';
import { isSettingsTab, paths, type SettingsTab } from './paths';

interface TabInfo {
  label: PlainMessageKey;
  icon: LucideIcon;
  /** 搜索时除了名字还认这些词（这一页里各项设置的名字）。 */
  keywords: PlainMessageKey[];
}

const TABS: Record<SettingsTab, TabInfo> = {
  privacy: {
    label: 'settings.tab.privacy',
    icon: ShieldCheck,
    keywords: [
      'settings.privacy.enabled',
      'settings.privacy.coverage',
      'settings.privacy.covered',
      'settings.privacy.excluded',
      'settings.privacy.outside',
      'settings.privacy.exemptValue',
      'settings.privacy.exemptValues',
      'settings.privacy.exemptRules',
    ],
  },
  general: {
    label: 'settings.tab.general',
    icon: Settings2,
    keywords: [
      'settings.appearance.language',
      'settings.section.permissions',
      'settings.section.market',
      'settings.market.mirror',
      'permission.full_access',
      'settings.preventSleep',
      'settings.chat.sendWhileBusy',
      'settings.chat.suggestions',
      'settings.chat.recap',
      'settings.chat.workGroupSummaries',
      'settings.chat.insights',
      'settings.chat.proactiveSubagents',
      'settings.chat.ruleFiles',
      'settings.chat.idleCompaction',
      'permission.on_request',
      'permission.auto_review',
      'settings.composer.send',
      'settings.editor',
      'rail.label',
      'rail.instructions',
      'rail.rules',
      'rail.readiness',
      'rail.checks',
      'rail.preview',
      'rail.lsp',
      'rail.taskBoard',
      'rail.retro',
    ],
  },
  appearance: {
    label: 'settings.tab.appearance',
    icon: Palette,
    keywords: [
      'settings.appearance.mode',
      'settings.appearance.theme',
      'settings.appearance.accent',
      'settings.appearance.background',
      'settings.appearance.font',
      'settings.appearance.uiFontSize',
      'settings.appearance.codeFontSize',
      'settings.appearance.contentFont',
      'settings.appearance.codeFont',
      'settings.appearance.translucentWindow',
      'settings.appearance.contrast',
      'settings.appearance.advanced',
      'settings.appearance.reset',
      'settings.appearance.import',
      'settings.appearance.importTheme',
      'settings.appearance.createTheme',
      'settings.appearance.foreground',
    ],
  },
  notifications: {
    label: 'settings.tab.notifications',
    icon: Bell,
    keywords: [
      'settings.notify.system',
      'settings.section.notifyChannels',
      'settings.section.notifyEvents',
      'settings.notify.inApp',
      'settings.notify.sound',
      'settings.notify.completed',
      'settings.notify.approval',
      'settings.notify.question',
      'settings.notify.failed',
      'settings.notify.automation',
      'settings.notify.channel',
      'settings.notify.agent',
      'settings.notify.badgeDock',
      'settings.notify.badge',
    ],
  },
  devices: {
    label: 'settings.tab.devices',
    icon: Smartphone,
    keywords: [
      'settings.devices.remote',
      'settings.devices.relay',
      'settings.devices.add',
      'settings.devices.addWeb',
      'settings.devices.lan',
      'settings.devices.tailscale',
      'settings.devices.list',
      'settings.devices.empty',
      'settings.devices.preferences',
      'settings.devices.web',
      'settings.devices.webUrl',
      'settings.devices.network',
      'settings.pairing.push',
    ],
  },
  shortcuts: {
    label: 'settings.tab.shortcuts',
    icon: Keyboard,
    keywords: [
      'shortcuts.newSession',
      'shortcuts.settings',
      'appMenu.restoreDefaultTheme',
      'shortcuts.search',
      'shortcuts.back',
      'shortcuts.forward',
      'shortcuts.previousSession',
      'shortcuts.nextSession',
      'shortcuts.settleNext',
      'shortcuts.sendNext',
      'shortcuts.previousTurn',
      'shortcuts.nextTurn',
      'shortcuts.newline',
      'shortcuts.sendOther',
      'shortcuts.stop',
      'shortcuts.commands',
      'shortcuts.mention',
      'shortcuts.send',
      'shortcuts.toggleSidebar',
      'shortcuts.toggleAux',
      'shortcuts.terminal',
      'shortcuts.browser',
      'shortcuts.files',
      'shortcuts.openTabs',
      'shortcuts.maximize',
      'shortcuts.splitRight',
      'shortcuts.nextTab',
      'shortcuts.previousTab',
      'shortcuts.nextPane',
      'shortcuts.previousPane',
      'shortcuts.lowerEffort',
      'shortcuts.higherEffort',
      'shortcuts.dictation',
      'shortcuts.reset',
    ],
  },
  storage: {
    label: 'settings.tab.storage',
    icon: HardDrive,
    keywords: [
      'settings.storage.clean',
      'settings.storage.category.cache',
      'settings.storage.category.logs',
      'settings.storage.category.browser',
      'settings.storage.category.sessions',
      'settings.storage.category.worktrees',
      'settings.storage.category.engines',
      'settings.storage.category.components',
    ],
  },
  providers: {
    label: 'settings.tab.providers',
    icon: Cpu,
    keywords: [
      'provider.section.accounts',
      'provider.section.subscriptions',
      'provider.section.keyed',
      'account.chatgpt.title',
      'provider.add',
      'provider.test',
      'provider.edit',
      'provider.remove',
      'provider.defaultModel',
      'provider.form.apiKey',
      'provider.form.api',
      'provider.form.baseURL',
      'provider.form.reasoning',
    ],
  },
  routing: {
    label: 'settings.tab.routing',
    icon: Route,
    keywords: [
      'routing.enabled',
      'routing.chain',
      'routing.preferReset',
      'routing.current',
      'routing.backup',
      'routing.add',
      'routing.model',
    ],
  },
  personalization: {
    label: 'settings.tab.personalization',
    icon: Sparkles,
    keywords: [
      'settings.personalization.outputStyle',
      'settings.personalization.instructions',
      'settings.personalization.writingStyle',
    ],
  },
  web: {
    label: 'settings.tab.web',
    icon: Globe,
    keywords: [
      'settings.web.enabled',
      'settings.web.service',
      'settings.web.test',
      'settings.web.save',
    ],
  },
  computerUse: {
    label: 'settings.tab.computerUse',
    icon: MousePointerClick,
    keywords: [
      'settings.computerUse.enabled',
      'settings.computerUse.screenRecording',
      'settings.computerUse.accessibility',
      'settings.computerUse.permissions',
    ],
  },
  dictation: {
    label: 'settings.tab.dictation',
    icon: Mic,
    keywords: [
      'settings.dictation.transcriber',
      'settings.dictation.polish',
      'settings.dictation.localModel',
    ],
  },
  memory: {
    label: 'settings.tab.memory',
    icon: Brain,
    keywords: [
      'settings.memory.auto',
      'settings.memory.global',
      'settings.memory.project',
      'settings.memory.paths',
      'settings.memory.empty',
      'settings.episodes.title',
      'settings.episodes.auto',
    ],
  },
  approvalRules: {
    label: 'settings.tab.approvalRules',
    icon: ShieldCheck,
    keywords: ['settings.approvalRules.rules', 'settings.approvalRules.suggested'],
  },
  import: {
    label: 'settings.tab.import',
    icon: Import,
    keywords: [
      'import.app.claude',
      'import.app.codex',
      'import.app.grok',
      'import.app.antigravity',
      'settings.import.app',
      'settings.import.group.memory',
      'settings.import.group.session',
      'settings.import.group.connector',
      'settings.import.group.skill',
      'settings.import.global',
    ],
  },
  workspaces: {
    label: 'settings.tab.workspaces',
    icon: Folder,
    keywords: [
      'project.create.title',
      'workspace.remove',
      'settings.checks',
      'settings.checks.add',
      'settings.checks.candidates',
      'settings.checks.repair',
      'settings.checks.repair.enabled',
      'settings.checks.repair.attempts',
      'settings.checks.repair.duration',
      'settings.checks.repair.tokens',
    ],
  },
  archived: {
    label: 'settings.tab.archived',
    icon: Archive,
    keywords: ['settings.archived.search', 'settings.archived.empty', 'session.unarchive'],
  },
  about: {
    label: 'settings.tab.about',
    icon: Info,
    keywords: [
      'settings.about.host',
      'settings.about.hostVersion',
      'settings.about.version',
      'settings.about.channel',
      'settings.about.update',
      'settings.about.protocolVersion',
      'settings.about.status',
      'settings.about.process',
      'settings.about.hostId',
    ],
  },
};

const GROUPS: { label: PlainMessageKey; tabs: SettingsTab[] }[] = [
  {
    label: 'settings.group.app',
    tabs: [
      'general',
      'appearance',
      'privacy',
      'notifications',
      'devices',
      'shortcuts',
      'storage',
      'about',
    ],
  },
  {
    label: 'settings.group.work',
    tabs: [
      'providers',
      'routing',
      'personalization',
      'web',
      'computerUse',
      'dictation',
      'memory',
      'approvalRules',
      'import',
      'workspaces',
      'archived',
    ],
  },
];

/** 打开设置前所在的位置（左栏“设置”链接带上），历史里退无可退时后退回到那里。 */
interface SettingsState {
  from?: Location;
}

/**
 * `/settings/:tab`：整窗的设置页（U7 照 Codex 桌面端）。左边是设置自己的侧栏：后退 / 前进、“设置”标题、搜索框、分组的
 * 页面列表；右边一列最宽 720px，页面标题下面是一组组卡片（settings/settings-ui.tsx）。
 *
 * 左栏与工作台的侧栏共用宽度偏好（layout-rules.ts 的 settingsNavWidth）：从对话进设置左栏不变宽窄，在这里拖也改那边。
 * 视口窄到左栏停靠不下（settingsNavDocks：手机、窄的浏览器窗口）时左栏改成浮层，内容区顶上放打开它的按钮。
 */
export function SettingsRoute() {
  const { tab } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const from = (location.state as SettingsState | null)?.from;
  const visible = useTabVisible();
  const [query, setQuery] = useState('');
  const viewportWidth = useViewportWidth();
  const preferredWidth = layoutPrefs.use().sidebarWidth;
  // 拖动分隔条时的草稿宽度，松开才写进偏好。
  const [dragWidth, setDragWidth] = useState<number>();
  const dragStart = useRef(0);
  const navWidth = settingsNavWidth(viewportWidth, dragWidth ?? preferredWidth);
  const navMin = settingsNavWidth(viewportWidth, LAYOUT.sidebarMin);
  const navMax = settingsNavWidth(viewportWidth, LAYOUT.sidebarMax);
  const commitWidth = (width: number) => {
    setDragWidth(undefined);
    layoutPrefs.set((current) => ({ ...current, sidebarWidth: clampSidebarWidth(width) }));
  };
  const validTab = isSettingsTab(tab) && visible(tab) ? tab : undefined;
  // 只保留有草稿的分页。各自的滚动位置随表单保留，其他分页离开时释放订阅。
  const [draftTabs, setDraftTabs] = useState<SettingsTab[]>([]);
  const mountedTabs =
    validTab && !draftTabs.includes(validTab) ? [...draftTabs, validTab] : draftTabs;
  if (
    mountedTabs !== draftTabs &&
    (validTab === 'providers' || validTab === 'privacy' || validTab === 'import')
  ) {
    setDraftTabs(mountedTabs);
  }

  const docked = settingsNavDocks(viewportWidth);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const overlayToggleRef = useRef<HTMLButtonElement>(null);
  // 浮层里点了一页就收起。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在换页时触发。
  useEffect(() => setOverlayOpen(false), [tab]);
  const onBack = () => navigate(from ?? paths.home());
  const nav = (controls: ReactNode) => (
    <SettingsNav controls={controls} query={query} onQuery={setQuery} state={from && { from }} />
  );

  return (
    <div className="app-shell relative flex h-full" data-translucent-root data-app-shell="">
      {docked ? (
        <>
          <nav
            data-app-sidebar=""
            aria-label={t('settings.title')}
            className="flex shrink-0 flex-col text-sidebar-foreground"
            style={{ width: navWidth }}
          >
            {nav(<WindowControls onBack={onBack} />)}
          </nav>
          <Splitter
            orientation="vertical"
            label={t('layout.resizeSidebar')}
            valueNow={navWidth}
            valueMin={navMin}
            valueMax={navMax}
            onResizeStart={() => {
              dragStart.current = navWidth;
            }}
            onResize={(delta) =>
              setDragWidth(settingsNavWidth(viewportWidth, dragStart.current + delta))
            }
            onResizeEnd={(delta) =>
              commitWidth(settingsNavWidth(viewportWidth, dragStart.current + delta))
            }
            onResizeCancel={() => setDragWidth(undefined)}
            onReset={() => commitWidth(LAYOUT.sidebarDefault)}
            className="absolute inset-y-0 z-(--layer-sticky)"
            style={{ left: navWidth }}
          />
        </>
      ) : (
        <Sheet open={overlayOpen} onOpenChange={setOverlayOpen}>
          <SheetContent
            side="left"
            showCloseButton={false}
            finalFocus={overlayToggleRef}
            className="gap-0 bg-sidebar text-sidebar-foreground data-[side=left]:w-(--overlay-width)"
            style={
              {
                '--overlay-width': `${Math.min(preferredWidth, viewportWidth - 48)}px`,
              } as CSSProperties
            }
          >
            <SheetTitle className="sr-only">{t('settings.title')}</SheetTitle>
            <nav
              data-app-sidebar=""
              aria-label={t('settings.title')}
              className="flex min-h-0 flex-1 flex-col"
            >
              {nav(
                <WindowControls
                  onBack={onBack}
                  sidebar={{ open: true, onToggle: () => setOverlayOpen(false) }}
                />,
              )}
            </nav>
          </SheetContent>
        </Sheet>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        {/* 内容区没有顶栏，留一条与左侧顶栏同高的空白作标题栏，窗口从这里也能拖动；左栏是浮层时这里放打开它的按钮。 */}
        {docked ? (
          <div className="app-drag h-11 shrink-0" />
        ) : (
          <div
            data-app-header=""
            className="app-drag flex h-11 shrink-0 items-center pl-[max(0.5rem,var(--traffic-lights-inset))]"
          >
            <WindowControls
              onBack={onBack}
              sidebar={{
                open: overlayOpen,
                onToggle: () => setOverlayOpen((open) => !open),
                ref: overlayToggleRef,
              }}
            />
          </div>
        )}
        {/* 内容是浮在壳上的卡片，同工作台的主窗格（index.css 的 surface-card）。 */}
        <div
          data-main-card=""
          className="surface-card mr-2 mb-2 ml-2 flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {mountedTabs.filter(visible).map((id) => (
            <ScrollArea key={id} hidden={id !== validTab} className="min-h-0 flex-1">
              <div
                data-settings-page={id === validTab ? '' : undefined}
                className={cn(
                  'mx-auto w-full px-4 pt-6 pb-16 sm:px-10',
                  id === 'routing' ? 'max-w-280' : 'max-w-180',
                  id === validTab && 'animate-in fade-in duration-200 ease-smooth',
                )}
              >
                <h2 className="mb-7 text-2xl font-semibold tracking-tight">{t(TABS[id].label)}</h2>
                <SettingsTabContent tab={id} />
              </div>
            </ScrollArea>
          ))}
          {validTab === undefined && (
            <NotFound message={t('notFound.settingsTab', { tab: tab ?? '' })} />
          )}
        </div>
      </main>
    </div>
  );
}

/** 设置的左栏：窗口按钮、“设置”标题、搜索框、分组的页面列表。停靠时与浮层里是同一份。 */
function SettingsNav({
  controls,
  query,
  onQuery,
  state,
}: {
  controls: ReactNode;
  query: string;
  onQuery: (query: string) => void;
  state: unknown;
}) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    onQuery('');
    input.current?.focus();
  };
  return (
    <>
      <div className="app-drag flex h-11 shrink-0 items-center pl-[max(0.5rem,var(--traffic-lights-inset))]">
        {controls}
      </div>
      <h1 className="px-4 pt-1 pb-3 text-2xl font-semibold tracking-tight">
        {t('settings.title')}
      </h1>
      <div className="px-2.5 pb-2">
        <label className="flex h-9 items-center gap-2 rounded-full bg-sidebar-accent/70 px-3 text-muted-foreground transition-colors focus-within:bg-sidebar-accent focus-within:focus-ring">
          <Search aria-hidden className="size-4 shrink-0" />
          <input
            ref={input}
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => event.key === 'Escape' && clear()}
            placeholder={t('settings.search')}
            aria-label={t('settings.search')}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              aria-label={t('settings.searchClear')}
              onClick={clear}
              className="-mr-1 flex size-6 items-center justify-center rounded-full outline-none hover:text-foreground focus-visible:focus-ring"
            >
              <X className="size-3.5" />
            </button>
          )}
        </label>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <TabList query={query} state={state} />
      </ScrollArea>
    </>
  );
}

function matches(tab: SettingsTab, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  const info = TABS[tab];
  return [info.label, ...info.keywords].some((key) => t(key).toLowerCase().includes(needle));
}

/** 这个外壳与这条连接用得上的分页（settings/settings-access.ts）。 */
function useTabVisible(): (tab: SettingsTab) => boolean {
  const { view } = useHostConnection();
  const can = (permission: Permission) =>
    view.status !== 'connected' || view.hello.permissions.includes(permission);
  return (tab) =>
    settingsTabVisible(tab, capabilities(), can) &&
    (tab !== 'privacy' ||
      (view.status === 'connected' && hostSupports(view.hello.features, 'gateway_privacy'))) &&
    (tab !== 'routing' ||
      (view.status === 'connected' && hostSupports(view.hello.features, 'usage_limit_routing')));
}

function TabList({ query, state }: { query: string; state: unknown }) {
  const visible = useTabVisible();
  const groups = GROUPS.map((group) => ({
    ...group,
    tabs: group.tabs.filter((tab) => visible(tab) && matches(tab, query)),
  })).filter((group) => group.tabs.length > 0);
  if (groups.length === 0) {
    return (
      <p role="status" className="px-4 py-2 text-sm text-muted-foreground">
        {t('settings.searchEmpty')}
      </p>
    );
  }
  return (
    <div className="px-2.5 pb-4">
      {groups.map((group) => (
        <section key={group.label} className="pt-2 first:pt-0">
          <h3 className="flex h-8 items-center px-2 text-xs text-muted-foreground">
            {t(group.label)}
          </h3>
          <ul className="space-y-0.5">
            {group.tabs.map((id) => {
              const { label, icon: Icon } = TABS[id];
              return (
                <li key={id}>
                  <NavLink
                    to={paths.settings(id)}
                    state={state}
                    replace
                    data-settings-tab={id}
                    className={({ isActive }) =>
                      cn(
                        'flex h-9 items-center gap-2.5 rounded-lg px-2 text-base text-soft-foreground outline-none transition-[background-color] duration-100 ease-smooth hover:bg-sidebar-accent/70 focus-visible:focus-ring [&_svg]:text-muted-foreground',
                        isActive &&
                          'bg-sidebar-accent/70 text-sidebar-accent-foreground ring-1 ring-selected-border ring-inset hover:bg-sidebar-accent/70 [&_svg]:text-sidebar-accent-foreground',
                      )
                    }
                  >
                    <Icon aria-hidden className="size-4 shrink-0" />
                    <span className="truncate">{t(label)}</span>
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function SettingsTabContent({ tab }: { tab: SettingsTab }) {
  switch (tab) {
    case 'privacy':
      return <PrivacySettings />;
    case 'general':
      return <GeneralSettings />;
    case 'appearance':
      return <AppearanceSettings />;
    case 'notifications':
      return <NotificationSettingsPage />;
    case 'devices':
      return <DevicesSettings />;
    case 'shortcuts':
      return <ShortcutsSettings />;
    case 'about':
      return <AboutSettings />;
    case 'providers':
      return <ProviderSettings />;
    case 'routing':
      return <RoutingSettingsPage />;
    case 'personalization':
      return <PersonalizationSettings />;
    case 'web':
      return <WebSettingsPage />;
    case 'computerUse':
      return <ComputerSettings />;
    case 'dictation':
      return <DictationSettings />;
    case 'memory':
      return <MemorySettings />;
    case 'approvalRules':
      return <ApprovalRuleSettings />;
    case 'import':
      return <ImportSettings />;
    case 'workspaces':
      return <WorkspaceSettings />;
    case 'archived':
      return <ArchivedSettings />;
    case 'storage':
      return <StorageSettings />;
  }
}

function AboutSettings() {
  const { view, hostStatus } = useHostConnection();
  const hello = view.status === 'connected' ? view.hello : undefined;
  const ownership = hostStatus?.phase === 'running' ? hostStatus.ownership : undefined;
  const rows: [string, string | undefined, string?][] = [
    [t('settings.about.status'), hostIndicator(view, hostStatus).text],
    [
      t('settings.about.process'),
      ownership &&
        t(ownership.kind === 'owned' ? 'settings.about.owned' : 'settings.about.attached', {
          pid: ownership.pid,
        }),
      'host-process',
    ],
    [t('settings.about.protocolVersion'), hello?.protocolVersion, 'protocol-version'],
    [t('settings.about.hostVersion'), hello?.hostVersion, 'host-version'],
    [t('settings.about.hostId'), hello?.hostId],
  ];
  return (
    <>
      <AppUpdateSettings />
      <SettingsSection title={t('settings.about.host')}>
        <dl className={LIST_CARD}>
          {rows.map(([label, value, testId]) => (
            <div key={label} className="flex min-h-11 items-center gap-6 px-4 py-2.5 text-sm">
              <dt className="shrink-0 font-medium">{label}</dt>
              <dd
                className="min-w-0 flex-1 truncate text-right font-mono text-xs text-muted-foreground"
                data-testid={testId}
              >
                {value ?? '—'}
              </dd>
            </div>
          ))}
        </dl>
      </SettingsSection>
    </>
  );
}
