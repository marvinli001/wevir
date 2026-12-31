import type { SessionId, ToolDisplayKind } from '@wevir/protocol';
import { cn } from 'cn';
import {
  Bot,
  Bug,
  ChevronRight,
  Clock3,
  Eye,
  FilePen,
  FileText,
  Globe,
  Image as ImageIcon,
  Lightbulb,
  ListTodo,
  type LucideIcon,
  MessageSquarePlus,
  Search,
  Send,
  SquareTerminal,
  Wrench,
} from 'lucide-react';
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Collapse } from '@/components/collapse';
import { Hint } from '@/components/hint';
import { Spinner } from '@/components/spinner';
import { useFileContextMenu } from '@/files/file-link-menu';
import { t } from '@/i18n';
import { Elapsed } from './elapsed';
import { livePreviewKey } from './file-preview-model';
import { useFold } from './fold-state';
import { formatDuration, formatJson } from './format';
import { HookPart } from './hook-part';
import { AWAITING_PILL, LiveIndicator, type LiveState } from './live-indicator';
import { MarkdownView } from './markdown/markdown-view';
import { SessionLink, useSessionEntry } from './session-link';
import { ToolDetails } from './tool-details';
import { ToolImageList, ToolThumb } from './tool-images';
import {
  currentAction,
  editStats,
  isLiveEntry,
  isWebSearch,
  type LineStats,
  outputSummary,
  rawLine,
  type SessionToolKind,
  sessionToolKind,
  tallyWork,
  thoughtLine,
  toolLifecycle,
  toolLine,
  toolThumbnail,
  type WorkEntry,
  type WorkLineView,
  workSpanMs,
  workSummary,
  workSummaryParts,
} from './tool-model';
import { useWorkGroupSummary } from './work-group-summary-store';

const KIND_ICONS: Record<ToolDisplayKind, LucideIcon> = {
  shell: SquareTerminal,
  read: FileText,
  edit: FilePen,
  write: FilePen,
  search: Search,
  fetch: Globe,
  plan: ListTodo,
  sub_agent: Bot,
  image: ImageIcon,
  unknown: Wrench,
};

const SESSION_ICONS: Record<SessionToolKind, LucideIcon> = {
  session_send: Send,
  session_create: MessageSquarePlus,
  session_read: Eye,
};

const LINE_LABEL = 'min-w-0 truncate font-medium text-foreground/85';
const LINE_ARROW =
  'size-3 shrink-0 transition-[opacity,transform] duration-200 ease-expand opacity-0 group-hover/line:opacity-75 group-focus-visible/line:opacity-75 group-focus-within/line:opacity-75';

const ICON_TONES: Partial<Record<WorkLineView['tone'], string>> = {
  awaiting: 'text-icon-warning',
  failed: 'text-icon-danger',
  unknown: 'text-icon-warning',
};

/** 会话的工作目录：逐条里的路径相对它显示（transcript-view.tsx 提供）。 */
export const WorkspaceRoot = createContext<string | undefined>(undefined);

/** 增删行数的小标签：“+12 −3”。 */
export function DiffStat({ stats, className }: { stats: LineStats; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 overflow-hidden rounded-sm font-mono text-xs leading-[18px] tabular-nums',
        className,
      )}
    >
      <span className="bg-diff-added px-1.5 text-diff-plus">+{stats.added}</span>
      <span className="bg-diff-removed px-1.5 text-diff-minus">−{stats.removed}</span>
    </span>
  );
}

/** 进行中的列表最多露出的行数；更早的往上推出去，顶上渐隐（照 Codex 的进行中列表）。 */
const LIVE_ROWS = 6;
/** 用户点开了详情的一行（WorkLine 的 data-line-open，默认展开的预览不算）：进行中的列表不再往上推（useTailClip）。 */
const OPEN_LINE = 'data-line-open';

export function WorkGroup({
  foldKey,
  entries,
  turnActive,
  tail,
  live,
  startedAt,
}: {
  /** 展开状态的 key（fold-state.tsx）。 */
  foldKey: string;
  entries: readonly WorkEntry[];
  turnActive: boolean;
  /** 是消息里的最后一项：最后一条思考可能还在流出。 */
  tail: boolean;
  /** 进行中的回合里正在执行的这一组：显示当前动作。 */
  live?: LiveState;
  /** 回合开始的时刻（当前动作后面的已用时间）。 */
  startedAt?: string;
}) {
  const hasTool = entries.some((entry) => entry.type === 'tool');
  const [expanded, setOpen] = useFold(foldKey, hasTool ? turnActive : live !== undefined);
  const pinned = entries.some(
    (entry) => entry.type === 'tool' && toolLifecycle(entry, turnActive) === 'awaiting_approval',
  );
  const open = pinned || expanded;
  const summary = useWorkGroupSummary(
    !open && !live && !turnActive && hasTool ? entries : undefined,
  );
  const id = useId();
  const pure = entries.every((entry) => entry.type === 'reasoning');
  const Guide = pure ? Lightbulb : Wrench;
  const span = !open && !pure ? workSpanMs(entries) : undefined;
  const tally = tallyWork(entries, turnActive);
  const root = useContext(WorkspaceRoot);
  const action = live || pinned ? currentAction(entries, root) : undefined;
  const indicator: LiveState | undefined =
    live === 'stopping' ? 'stopping' : action?.tone === 'awaiting' ? 'awaiting' : live;
  const shown = live
    ? entries.filter((entry, index) => !isLiveEntry(entry, index === entries.length - 1, tail))
    : entries;
  // 已经列过的行：之后新列进来的才上浮进入（第一次画、收起再展开的不动）。
  const listed = useRef<Set<string> | undefined>(undefined);
  const fresh = (key: string) =>
    live !== undefined && listed.current !== undefined && !listed.current.has(key);
  useEffect(() => {
    listed.current ??= new Set();
    for (const entry of shown) listed.current.add(entry.key);
  });
  const long = shown.length > 50 && !pinned;
  // undefined 表示贴底。组后面接上正文时保留原来的窗口，只有新打开的历史组从头看。
  const [start, setStart] = useState<number | undefined>(live ? undefined : 0);
  const from = long ? Math.min(start ?? shown.length, shown.length - 30) : 0;
  const rows = long ? shown.slice(from, from + 30) : shown;
  const scroll = useRef<HTMLUListElement>(null);
  const scrollTop = useRef(0);
  const heights = useRef(new Map<string, number>());
  const offsets = [0];
  if (long) {
    let height = 0;
    for (const entry of shown) {
      height += heights.current.get(entry.key) ?? 24;
      offsets.push(height);
    }
  }
  // 收起会卸载列表，重新挂载时滚动位置要和保留下来的渲染窗口一起恢复。
  useLayoutEffect(() => {
    if (long && open && scroll.current) scroll.current.scrollTop = scrollTop.current;
  }, [long, open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 渲染窗口或条数变化后要重新观察实际挂载的行。
  useLayoutEffect(() => {
    const list = scroll.current;
    if (!list || !long || !open) return;
    if (start === undefined) list.scrollTop = list.scrollHeight;
    const observer = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        const row = target as HTMLElement;
        if (row.dataset.findLine && row.offsetHeight)
          heights.current.set(row.dataset.findLine, row.offsetHeight);
      }
      if (live && start === undefined) list.scrollTop = list.scrollHeight;
    });
    for (const row of list.children) if (row.hasAttribute('data-find-line')) observer.observe(row);
    return () => observer.disconnect();
  }, [open, long, from, live, start, shown.length]);

  const find = useEffectEvent((event: Event) => {
    const list = scroll.current;
    const i = shown.findIndex((entry) => entry.key === (event as CustomEvent).detail);
    if (!list || i < 0) return;
    // 先把窗口和滚动位置一起移到命中行，等正文挂载后再由会话查找精确居中。
    list.scrollTop = offsets[i] ?? 0;
    setStart(Math.max(0, i - 12));
  });
  useEffect(() => {
    if (!long || !open) return;
    const parent = scroll.current?.closest('[data-chat-message]');
    parent?.addEventListener('wevir-find-line', find);
    return () => parent?.removeEventListener('wevir-find-line', find);
  }, [open, long]);
  const images = !open
    ? entries.flatMap((item) => (item.type === 'tool' ? (item.images ?? []) : []))
    : [];
  const clipped = !long && !pinned && live !== undefined && shown.length > LIVE_ROWS;
  const list = useTailClip(clipped);
  const previewKey = live ? livePreviewKey(shown) : undefined;
  // 收起的组头在行尾带组里最后一张读到的图片（照 Claude Code）；展开后由那一行带。
  const thumb = !open && !action ? toolThumbnail(entries) : undefined;
  return (
    <div className="my-1.5" data-work-group={live ? 'live' : 'done'}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          disabled={pinned}
          onClick={() => setOpen(!open)}
          className={cn(
            'flex max-w-full min-h-6 min-w-0 items-center gap-2 rounded-lg text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring',
            open && 'text-foreground',
          )}
        >
          {action && indicator ? (
            <>
              <LiveIndicator state={indicator} />
              {/* 当前动作换了一句时新的一句上浮进入（按文字作 key 重新挂上）；上浮在外层，闪光的动画在里层，互不覆盖。 */}
              <span
                key={live === 'stopping' ? 'stopping' : action.text}
                className="min-w-0 rise-in"
              >
                <span
                  className={cn(
                    'block truncate',
                    action.tone === 'awaiting' ? AWAITING_PILL : 'shimmer',
                  )}
                >
                  {live === 'stopping' ? t('work.stopping') : action.text}
                </span>
              </span>
              <Elapsed since={startedAt} className="shrink-0 tabular-nums" />
            </>
          ) : (
            <>
              {!open && <Guide aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
              {summary ? (
                <Hint label={workSummary(tally)}>
                  <span className="min-w-0 truncate">{summary}</span>
                </Hint>
              ) : (
                <SummaryText tally={tally} />
              )}
              {tally.lines && <DiffStat stats={tally.lines} />}
              {span !== undefined && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatDuration(span)}
                </span>
              )}
            </>
          )}
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 opacity-75 transition-transform duration-200 ease-expand',
              open && 'rotate-90',
            )}
          />
        </button>
        {thumb && <ToolThumb image={thumb} className="ml-auto" />}
      </div>
      <Collapse open={open} id={id}>
        <ul
          ref={long ? scroll : list}
          onScroll={
            long
              ? (e) => {
                  const el = e.currentTarget;
                  scrollTop.current = el.scrollTop;
                  if (live && el.scrollTop + el.clientHeight >= el.scrollHeight - 4)
                    setStart(undefined);
                  else setStart(Math.max(0, offsets.findLastIndex((y) => y <= el.scrollTop) - 6));
                }
              : undefined
          }
          className={cn(
            'mt-0.5 ml-2.5 flex flex-col border-l border-border pl-3 [&>li]:shrink-0',
            // 两种列表共用节点，退出裁切时 useTailClip 会清掉内联 maxHeight。
            long && 'max-h-[min(40dvh,360px)] overflow-y-auto',
            clipped &&
              'max-h-36 justify-end overflow-hidden [mask-image:linear-gradient(to_bottom,transparent,black_3rem)]',
          )}
          data-work-list={clipped ? 'clipped' : undefined}
        >
          {long && <li aria-hidden className="shrink-0" style={{ height: offsets[from] }} />}
          {rows.map((entry) =>
            entry.type === 'hook' ? (
              <li key={entry.key} className={cn('shrink-0', fresh(entry.key) && 'rise-in')}>
                <HookPart part={entry} />
              </li>
            ) : (
              <WorkLine
                key={entry.key}
                entry={entry}
                turnActive={turnActive}
                settled={entry !== entries.at(-1) || !tail}
                enter={fresh(entry.key)}
                preview={entry.key === previewKey}
              />
            ),
          )}
          {long && (
            <li
              aria-hidden
              className="shrink-0"
              style={{ height: (offsets[shown.length] ?? 0) - (offsets[from + rows.length] ?? 0) }}
            />
          )}
        </ul>
      </Collapse>
      {images.length > 0 && <ToolImageList images={images} compact />}
    </div>
  );
}

/**
 * 进行中列表只露出最后 LIVE_ROWS 行：高度取这几行的实际高度（有展开的预览时连预览一起，§56），行与预览的高度变化（展开
 * 收起的过渡）、新列进来的行随时跟上；量不到时（没有布局）用 className 里的 max-h-36（每行 24 px）。只在开始或结束裁切、
 * 列表重新挂上时装卸：每次渲染都先清掉高度再量，量的那一下按 max-h-36 排版，有预览时消息流一下子矮下去，贴底的滚动位置被
 * 钳到上面，再长回来也回不到底部。露出的行里有用户点开的一行（OPEN_LINE）时，露出的第一行不再跟着往后移，列表往下长：
 * 否则每进来一行，点开的详情就往上推一行，推出这几行时整组一下子矮下去。收起后回到只露出最后几行。返回给列表的 ref。
 */
function useTailClip(clipped: boolean): (list: HTMLUListElement | null) => void {
  const [list, setList] = useState<HTMLUListElement | null>(null);
  useLayoutEffect(() => {
    if (!list || !clipped || typeof ResizeObserver === 'undefined') return;
    /** 点开一行时露出的第一行；没有点开的行时跟着最后几行。 */
    let pinned: number | undefined;
    const fit = () => {
      const all = [...list.children] as HTMLElement[];
      const from = pinned ?? Math.max(0, all.length - LIVE_ROWS);
      const opened = all.slice(from).some((row) => row.hasAttribute(OPEN_LINE));
      pinned = opened ? from : undefined;
      const rows = opened ? all.slice(from) : all.slice(-LIVE_ROWS);
      const height = rows.reduce((sum, row) => sum + row.offsetHeight, 0);
      list.style.maxHeight = height > 0 ? `${height}px` : '';
    };
    const resize = new ResizeObserver(fit);
    const observeRows = () => {
      resize.disconnect();
      for (const row of list.children) resize.observe(row);
    };
    const mutation = new MutationObserver(() => {
      observeRows();
      fit();
    });
    observeRows();
    mutation.observe(list, { childList: true });
    fit();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      list.style.maxHeight = '';
    };
  }, [list, clipped]);
  return setList;
}

/** 摘要：说明文字色，只涉及一个文件时文件名用正文色（照 Claude Code 的“created style-nonce.ts”）。 */
function SummaryText({ tally }: { tally: ReturnType<typeof tallyWork> }) {
  return (
    <span className="min-w-0 truncate">
      {workSummaryParts(tally).map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 摘要的几段只按位置区分，内容变了整行重画。
        <Fragment key={index}>
          {index > 0 && t('work.separator')}
          {part.text}
          {part.file && (
            <>
              {part.text && ' '}
              <SummaryFile name={part.file} path={part.path} />
              {part.after && ` ${part.after}`}
            </>
          )}
          {part.session && (
            <>
              {part.text && ' '}
              <SummarySession {...part.session} />
              {part.after && ` ${part.after}`}
            </>
          )}
        </Fragment>
      ))}
    </span>
  );
}

/** 摘要里的文件名：右键弹文件菜单（files/file-link-menu.tsx）。 */
function SummaryFile({ name, path }: { name: string; path: string | undefined }) {
  const onContextMenu = useFileContextMenu(path);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 右键菜单只是鼠标的便捷操作，菜单里的事都有别的入口。
    <span className="text-foreground" data-summary-file onContextMenu={onContextMenu}>
      {name}
    </span>
  );
}

/** 摘要里的会话：在按钮里，不是链接，写会话列表里的标题（找不到时用工具输入里的标题）。 */
function SummarySession({ sessionId, title }: { sessionId: string; title?: string }) {
  const session = useSessionEntry(sessionId as SessionId)?.session;
  return (
    <span className="text-foreground" data-summary-session={sessionId}>
      {session?.title || title || t('session.untitled')}
    </span>
  );
}

/** 展开后的一行：图标、“已读取 / 已运行 / 运行失败…”、等宽的目标；有详情时可以再单独展开。 */
function WorkLine({
  entry,
  turnActive,
  settled,
  enter = false,
  preview = false,
}: {
  entry: Exclude<WorkEntry, { type: 'hook' }>;
  turnActive: boolean;
  settled: boolean;
  /** 进行中新列进来的一行：挂上时上浮进入（只看挂上那一刻的值）。 */
  enter?: boolean;
  /** 进行中的这一组里最近写完的文件：默认展开预览（§56）。 */
  preview?: boolean;
}) {
  const [entering] = useState(enter);
  const [open, setOpen] = useFold(`line:${entry.key}`, preview);
  const id = useId();
  const root = useContext(WorkspaceRoot);
  const view =
    entry.type === 'reasoning'
      ? thoughtLine(entry, settled)
      : entry.type === 'raw'
        ? rawLine(entry)
        : toolLine(entry, turnActive, root);
  const Icon =
    entry.type === 'reasoning'
      ? Lightbulb
      : entry.type === 'raw'
        ? Bug
        : isWebSearch(entry)
          ? Globe
          : (SESSION_ICONS[sessionToolKind(entry) as SessionToolKind] ??
            KIND_ICONS[entry.display.kind]);
  const targetRef = useRef<HTMLElement>(null);
  const [visibleTarget, setVisibleTarget] = useState<string>();
  useLayoutEffect(() => {
    const node = targetRef.current;
    if (!open || !node || !view.target) return;
    const measure = () =>
      setVisibleTarget(
        node.clientWidth > 0 && node.scrollWidth <= node.clientWidth ? view.target : undefined,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, view.target]);
  const stats = entry.type === 'tool' && view.tone === 'done' ? editStats(entry) : undefined;
  const hasDetail = entry.type !== 'reasoning' || entry.text.trim() !== '';
  // 失败与被拒绝的那条醒目标出：图标用失败色，下面带结果的第一行。
  const problem =
    entry.type === 'tool' && view.tone === 'failed' ? outputSummary(entry) : undefined;
  // 只涉及一个文件的那行，右键弹文件菜单。
  const onContextMenu = useFileContextMenu(view.filePath);
  const thumb = entry.type === 'tool' && !open ? entry.images?.at(-1) : undefined;
  return (
    <li
      data-find-line={entry.key}
      data-work-line={view.tone}
      data-line-open={open && hasDetail && !preview ? '' : undefined}
      className={cn('shrink-0', entering && 'rise-in')}
    >
      {view.session ? (
        <SessionWorkLine
          view={view}
          icon={Icon}
          open={open}
          hasDetail={hasDetail}
          detailId={id}
          onToggle={() => setOpen(!open)}
        />
      ) : (
        <Hint label={view.targetTitle}>
          <button
            type="button"
            aria-expanded={hasDetail ? open : undefined}
            aria-controls={hasDetail ? id : undefined}
            disabled={!hasDetail}
            onClick={() => setOpen(!open)}
            onContextMenu={onContextMenu}
            className="group/line -mx-1.5 flex min-h-6 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-sm text-muted-foreground outline-none transition-colors enabled:hover:bg-muted/60 focus-visible:focus-ring"
          >
            <Icon
              aria-hidden
              className={cn('size-3.5 shrink-0', ICON_TONES[view.tone] ?? 'opacity-85')}
            />
            <span className={cn(LINE_LABEL, 'shrink-0')}>{view.label}</span>
            {view.target && (
              <code
                ref={targetRef}
                className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
              >
                {view.target}
              </code>
            )}
            {!view.target && <span className="ml-auto" />}
            {stats && <DiffStat stats={stats} />}
            {view.duration && (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {view.duration}
              </span>
            )}
            <LineState tone={view.tone} />
            {hasDetail && (
              <ChevronRight
                aria-hidden
                className={cn(LINE_ARROW, open && 'rotate-90 opacity-75')}
              />
            )}
            {thumb && <ToolThumb image={thumb} />}
          </button>
        </Hint>
      )}
      {problem && !open && (
        <p className="ml-5.5 truncate font-mono text-xs text-muted-foreground">{problem}</p>
      )}
      <Collapse open={open && hasDetail} id={id}>
        <div className="mt-1 mb-2 ml-5.5">
          {entry.type === 'reasoning' ? (
            // 思考过程也按 Markdown 显示（Claude 等模型的思考常带标题与列表），收着看的不缓冲放字。
            <MarkdownView
              cacheKey={entry}
              text={entry.text}
              streaming={entry.state === 'streaming'}
              smooth={false}
              className="text-sm text-muted-foreground"
            />
          ) : entry.type === 'raw' ? (
            <pre className="max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap text-muted-foreground">
              {formatJson(entry.params).text}
            </pre>
          ) : (
            <ToolDetails part={entry} root={root} visibleTarget={visibleTarget} />
          )}
        </div>
      </Collapse>
    </li>
  );
}

/**
 * 会话工具的一行（照 Claude Code 的“已发消息 〈会话〉 ▸”）：目标是会话胶囊，能悬停看卡片、点开会话，所以放在展开按钮外面；
 * 后面的箭头是同一个展开按钮的一部分（读屏只读前面那个）。
 */
function SessionWorkLine({
  view,
  icon: Icon,
  open,
  hasDetail,
  detailId,
  onToggle,
}: {
  view: WorkLineView;
  icon: LucideIcon;
  open: boolean;
  hasDetail: boolean;
  detailId: string;
  onToggle: () => void;
}) {
  const session = view.session;
  return (
    <div className="group/line -mx-1.5 flex min-h-6 min-w-0 items-center gap-2 rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted/60">
      <button
        type="button"
        aria-expanded={hasDetail ? open : undefined}
        aria-controls={hasDetail ? detailId : undefined}
        disabled={!hasDetail}
        onClick={onToggle}
        className="flex shrink-0 items-center gap-2 rounded-lg text-left outline-none enabled:hover:text-foreground focus-visible:focus-ring"
      >
        <Icon
          aria-hidden
          className={cn('size-3.5 shrink-0', ICON_TONES[view.tone] ?? 'opacity-85')}
        />
        <span className={LINE_LABEL}>{view.label}</span>
      </button>
      {session && (
        <SessionLink
          sessionId={session.sessionId as SessionId}
          fallback={view.target}
          className="min-w-0 truncate text-xs"
        />
      )}
      <span className="ml-auto" />
      <LineState tone={view.tone} />
      {hasDetail && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={onToggle}
          className="flex size-4 shrink-0 items-center justify-center rounded-sm outline-none hover:text-foreground"
        >
          <ChevronRight className={cn(LINE_ARROW, open && 'rotate-90 opacity-75')} />
        </button>
      )}
    </div>
  );
}

function LineState({ tone }: { tone: WorkLineView['tone'] }) {
  if (tone === 'running') return <Spinner className="size-3 shrink-0" />;
  if (tone === 'awaiting')
    return (
      <Clock3 aria-label={t('work.awaiting')} className="size-3.5 shrink-0 text-icon-warning" />
    );
  return null;
}
