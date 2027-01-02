import type { ProviderProfile, Session, SessionId } from '@wevir/protocol';
import { cn } from 'cn';
import { SquareMenu } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { changeFolders } from '@/changes/change-folders';
import { useMultiFolderChangesSupported } from '@/changes/changes-data';
import { Collapse } from '@/components/collapse';
import { IconButton } from '@/components/icon-button';
import { useTranscriptSelector, useWorkbenchProviders } from '@/data/workbench-data';
import type { WorkspaceEntry } from '@/data/workbench-model';
import {
  useWorkspaceGitFolders,
  type WorkspaceGitFolder,
  type WorkspaceGitState,
} from '@/data/workspace-git';
import { t } from '@/i18n';
import { layoutPrefs, OPTIONAL_RAIL_CARDS, toggleRailCard } from './layout-state';

/** 卡片拿到的上下文：当前会话、它的项目、Provider 列表、项目的 git 状态，与侧栏现在是否看得见。 */
export interface RailContext {
  sessionId: SessionId;
  session: Session;
  entry: WorkspaceEntry;
  providers: readonly ProviderProfile[];
  git: WorkspaceGitState;
  gitFolders: readonly WorkspaceGitFolder[];
  /** 收起着、浮层关着时为 false：卡片照样渲染，但不该去 Host 读东西。 */
  visible: boolean;
}

export interface RailCardContent {
  /** 收起时标题行右边的一句摘要。 */
  summary?: ReactNode;
  /** 展开的明细。 */
  details: ReactNode;
}

/**
 * 会话侧栏的一张卡片（desktop-layout.md §12，取代 R12 置顶摘要的 `registerSummarySection`）。`useCard` 是 React hook，
 * 返回 null 时这张卡片现在不显示。
 */
export interface RailCard {
  id: string;
  /** 从上到下：环境 10、变更 15、上下文 20、规则文件 22、用量 25、依赖 31、检查 32、预览 33、语言服务器 34、输出 35、任务清单 37、任务回顾 38、后台任务 40。 */
  order: number;
  title: () => string;
  useCard: (context: RailContext) => RailCardContent | null;
}

const cards: RailCard[] = [];

/**
 * 在模块加载时调用；渲染开始后再登记会打乱 hook 的调用顺序。同一个 `id` 再登记是替换（开发模式的热更新会重新执行
 * 登记它的模块），卡片数不变。
 */
export function registerRailCard(card: RailCard): void {
  const index = cards.findIndex((existing) => existing.id === card.id);
  if (index >= 0) cards[index] = card;
  else cards.push(card);
  cards.sort((a, b) => a.order - b.order);
}

const NO_PROVIDERS: readonly ProviderProfile[] = [];
const NO_CARDS: readonly string[] = [];

/**
 * 侧栏的内容：竖排的几节（照 Claude Code 桌面端，节间留白），多了在这一列里滚动。`visible` 为 false（收起着、
 * 浮层关着）时仍渲染（开合有宽度过渡），但不读 git 状态。
 */
export function SessionRail({
  sessionId,
  session,
  entry,
  visible,
}: {
  sessionId: SessionId;
  session: Session;
  entry: WorkspaceEntry;
  visible: boolean;
}) {
  const providers = useWorkbenchProviders() ?? NO_PROVIDERS;
  const { railOpen, railCards } = layoutPrefs.use();
  // 0.140.0：这个会话里 agent 请显示过的卡片，没在设置里打开也显示。
  const agentCards =
    useTranscriptSelector(sessionId, (state) => state?.transcript.railCards) ?? NO_CARDS;
  // 回合结束（离开 running）时重读一次，改动多半刚发生。
  // 环境会话新开了 worktree 时读它（0.15.0），否则读工作区目录。
  const multiple = useMultiFolderChangesSupported();
  const sources = useWorkspaceGitFolders(
    entry.workspace.id,
    changeFolders(entry.workspace, session),
    {
      active: visible,
      refreshKey: session.state,
      ...((multiple || session.worktrees !== undefined) && { sessionId }),
    },
  );
  const gitFolders = sources.folders;
  const git: WorkspaceGitState = { supported: sources.supported, status: gitFolders[0]?.status };
  const context: RailContext = {
    sessionId,
    session,
    entry,
    providers,
    git,
    gitFolders,
    visible,
  };
  const items: { card: RailCard; content: RailCardContent }[] = [];
  for (const card of cards) {
    // 设置里没打开的可选卡片照样调用 hook（个数与顺序不变），只是当作看不见，不去 Host 读。
    const enabled =
      !(OPTIONAL_RAIL_CARDS as readonly string[]).includes(card.id) ||
      railCards.includes(card.id) ||
      agentCards.includes(card.id);
    // biome-ignore lint/correctness/useHookAtTopLevel: 登记表在模块加载时就定了，每次渲染调用的 hook 个数与顺序都一样。
    const content = card.useCard(enabled ? context : { ...context, visible: false });
    if (content && enabled) items.push({ card, content });
  }
  return (
    <aside
      aria-label={t('rail.label')}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1.5 [scrollbar-width:thin]"
      data-testid="session-rail"
      data-session-rail=""
    >
      {items.map(({ card, content }) => (
        <RailCardView
          key={card.id}
          id={card.id}
          title={card.title()}
          content={content}
          open={railOpen.includes(card.id)}
        />
      ))}
    </aside>
  );
}

function RailCardView({
  id,
  title,
  content,
  open,
}: {
  id: string;
  title: string;
  content: RailCardContent;
  open: boolean;
}) {
  return (
    <section aria-label={title} className="mx-4 shrink-0 py-0.5" data-testid={`rail-card-${id}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => toggleRailCard(id)}
        className="-mx-1.5 flex h-8 w-[calc(100%+0.75rem)] items-center gap-1.5 rounded-md px-1.5 text-left text-sm outline-none hover:bg-muted/60 focus-visible:focus-ring"
      >
        <span className="shrink-0 font-medium">{title}</span>
        {/* 实心小三角（照 Claude Code 的侧栏卡片）：展开朝下，收起朝右。 */}
        <svg
          aria-hidden
          viewBox="0 0 8 8"
          className={cn(
            'size-2 shrink-0 text-muted-foreground transition-transform duration-200 ease-expand',
            !open && '-rotate-90',
          )}
        >
          <path d="M0.75 2.25h6.5L4 6.25z" fill="currentColor" />
        </svg>
        <span className="min-w-2 flex-1" />
        {!open && content.summary && (
          <span className="flex min-w-0 items-center gap-2 truncate text-xs text-muted-foreground">
            {content.summary}
          </span>
        )}
      </button>
      {/* 行按钮向两侧伸出，折叠层的裁剪边界要留出悬停底色和焦点环。 */}
      <Collapse open={open} className="-mx-3">
        <div className="px-3 pb-2 text-sm">{content.details}</div>
      </Collapse>
    </section>
  );
}

/** 顶栏的开关（截图 10、11 的“Hide session rail”）。 */
export function RailToggle({
  shown,
  onToggle,
  ref,
}: {
  shown: boolean;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <IconButton
      ref={ref}
      label={t(shown ? 'rail.hide' : 'rail.show')}
      aria-pressed={shown}
      className={cn(shown && 'bg-accent')}
      onClick={onToggle}
      tooltipSide="bottom"
      data-testid="rail-toggle"
    >
      <SquareMenu />
    </IconButton>
  );
}
