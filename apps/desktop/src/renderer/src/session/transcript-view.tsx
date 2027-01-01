import type { ChatMessage, Transcript, TranscriptChapter } from '@wevir/client-sdk';
import { cn } from 'cn';
import { ArrowDown } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Hint } from '@/components/hint';
import { useScrollFade } from '@/components/scroll-fade';
import { Button } from '@/components/ui/button';
import { turnOrb } from '@/fx/orb-state';
import { t } from '@/i18n';
import { isComposingKey } from '@/lib/shortcuts';
import { RunClock } from './agent-status';
import { CHAPTER_NAV_MIN } from './chapter-model';
import { ChapterNav } from './chapter-nav';
import { CitationLinks } from './citation';
import { FoldScopeProvider, setFolds } from './fold-state';
import type { LiveState } from './live-indicator';
import { SystemMessage } from './message-view';
import { groupPending } from './pending-model';
import { useStickToBottom } from './scroll-controller';
import { scrollPositions } from './scroll-position';
import { type QuoteActions, SelectionToolbar } from './selection-toolbar';
import { SessionFind } from './session-find';
import {
  FOCUS_HIGHLIGHT,
  FOCUS_HIGHLIGHT_MS,
  findTextRange,
  transcriptFocus,
} from './transcript-focus';
import {
  earlierWindow,
  laterWindow,
  RENDER_WINDOW,
  type TranscriptWindow,
  transcriptWindowEnd,
} from './transcript-window';
import {
  adjoinsNotice,
  blockSeqRange,
  continuesAgent,
  firstUnreadBlock,
  groupTurns,
  isActiveTurn,
  isReportOnly,
  jumpProgress,
  messageIndexForSeq,
  turnStart,
} from './turn-model';
import { TurnRail } from './turn-rail';
import { TurnView } from './turn-view';
import { checksByTurn } from './verification-model';
import { WorkspaceRoot } from './work-group';

/** 一次渲染的消息条数；往上滚到顶时再多渲染这么多（分段渲染，长会话不一次铺满 DOM）。 */
export { RENDER_WINDOW } from './transcript-window';

export interface TranscriptViewHandle {
  jumpToLatest(behavior?: ScrollBehavior): void;
  browse(direction: -1 | 1): void;
  /** 滚到某个事件所在的消息并短暂高亮（任务回顾的出处，0.76.0）。消息流里找不到时返回 false。 */
  revealSeq(seq: number): boolean;
}

/** theme.css 的 block-enter 动画时长。 */
const BLOCK_ENTER_MS = 300;
/** 跳过去之后，所在的一块闪多久（styles/session.css 的 `seq-reveal`）。 */
const REVEAL_HIGHLIGHT_MS = 1600;
/** 顶部、底部哨兵提前多远开始翻页。 */
const EARLIER_MARGIN_PX = 800;
const LATER_MARGIN_PX = 400;
/** 翻页时只裁掉离视口比这更远的一头：裁完那一头的哨兵仍在触发范围之外，不会马上翻回来。 */
const TRIM_FACTOR = 2;

/**
 * 消息流：分段渲染（最后 `RENDER_WINDOW` 条起的一段，滚到顶部附近时向前扩展；起点挪到所在回合的开头），按回合成块
 * （turn-view.tsx：工作组与回合的折叠，U2），每块用 `content-visibility: auto` 跳过视口外的排版与绘制。贴底 / 手动
 * 两种滚动模式，离开底部较远时显示“跳到最新”；点开或收起一处时保持位置（fold-state.tsx）。
 */
export function TranscriptView({
  sessionId,
  transcript,
  cwd,
  onReady,
  compact = false,
  unreadAfterSeq,
  quote,
  footer,
}: {
  sessionId: string;
  transcript: Transcript;
  /** 会话的工作目录：工具的路径相对它显示。 */
  cwd?: string;
  /** 交出滚动控制（发送消息时回到贴底）。 */
  onReady?: (handle: TranscriptViewHandle) => void;
  /** 窗格里（U23.1 的支线）：左右内边距收成 16 px。 */
  compact?: boolean;
  unreadAfterSeq?: number | undefined;
  /** 选中消息里的文字时工具条的操作（只读的会话没有）。 */
  quote?: QuoteActions;
  /** 画在消息流末尾、随消息一起滚动的内容（待审批的卡片，照 Claude Code 放在消息里）。 */
  footer?: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const laterRef = useRef<HTMLDivElement>(null);
  const hasLaterRef = useRef(false);
  const {
    sticky,
    showJump,
    jumpToLatest: scrollLatest,
    holdPosition,
    release,
  } = useStickToBottom(containerRef, contentRef, sessionId, hasLaterRef);
  // 顶部（标题栏下方）与手动阅读时的底部渐隐；贴底时底部不渐隐。
  useScrollFade(containerRef, { bottom: !sticky });
  const { messages } = transcript;
  // 渲染从哪条消息开始。贴底时不固定：只渲染最后 RENDER_WINDOW 条，新消息进来时窗口随之后移，DOM 不随会话
  // 增长；手动阅读时固定起点并裁掉远处的底部，双向翻页保持当前可见回合。
  const [saved] = useState(() => scrollPositions.get(sessionId));
  const [pinnedStart, setPinnedStart] = useState(saved?.start);
  // 翻页后渲染到哪条消息之前（不含）；null 是一直到末尾，undefined 由起点算出（transcriptWindowEnd）。
  const [pinnedEnd, setPinnedEnd] = useState<string | null | undefined>(() => {
    // 折叠的回合很矮时窗口可能超过两页，只用起点重算会漏掉原来的锚点。
    if (!saved?.end) return;
    const last = messages.findIndex((m) => m.id === saved.end);
    return last < 0 || turnStart(messages, last + 1) !== last + 1
      ? undefined
      : messages[last + 1]?.id;
  });
  // 跳到搜索结果（transcript-focus.ts）：那条消息一直在渲染的一段里，直到回到贴底。
  const [focusPin, setFocusPin] = useState<string>();
  const pinnedIndex = pinnedStart ? messages.findIndex((m) => m.id === pinnedStart) : -1;
  const focusIndex = focusPin ? messages.findIndex((m) => m.id === focusPin) : -1;
  const baseIndex = pinnedIndex >= 0 ? pinnedIndex : Math.max(0, messages.length - RENDER_WINDOW);
  const start = turnStart(
    messages,
    focusIndex >= 0 ? Math.max(0, focusIndex - RENDER_WINDOW / 2) : baseIndex,
  );
  const pinnedEndIndex =
    pinnedEnd === null
      ? messages.length
      : pinnedEnd === undefined
        ? -1
        : messages.findIndex((m) => m.id === pinnedEnd);
  const end = sticky
    ? messages.length
    : focusIndex < 0 && pinnedEndIndex > start
      ? pinnedEndIndex
      : transcriptWindowEnd(messages, start);
  const hasLater = end < messages.length;
  hasLaterRef.current = hasLater;
  const hidden = start;
  const firstRendered = messages[start]?.id;
  const unreadKey = useMemo(
    () => (unreadAfterSeq === undefined ? undefined : firstUnreadBlock(messages, unreadAfterSeq)),
    [messages, unreadAfterSeq],
  );
  const blocks = groupTurns(messages.slice(start, end));
  // 最后一个回合之前的回合都“后面还有回合”：它们的下一步卡片不再画。
  const lastTurn = messages.findLast((message) => message.role !== 'system');
  const checks = useMemo(() => checksByTurn(transcript.verification), [transcript.verification]);

  useLayoutEffect(() => {
    if (sticky) {
      setPinnedStart(undefined);
      setPinnedEnd(undefined);
      setFocusPin(undefined);
    } else if (!pinnedStart) {
      setPinnedStart(firstRendered);
    }
  }, [sticky, firstRendered, pinnedStart]);

  // 跳到某个事件（任务回顾的出处 `revealSeq`，0.76.0；搜索结果 transcript-focus.ts，0.77.0）：转为手动阅读、把它所在的消息
  // 放进渲染的一段，下一帧起滚过去（scrollToFocus）。
  const focusTarget = useRef<FocusTarget>(undefined);
  // 跨段返回时旧窗口的底部不是会话末尾。先切回最后一段，布局后再按新高度贴底。
  const returning = useRef(false);
  const jumpToLatest = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      if (focusTarget.current) focusTarget.current.cancelled = true;
      returning.current = hasLaterRef.current;
      if (returning.current) {
        setPinnedStart(undefined);
        setPinnedEnd(undefined);
        setFocusPin(undefined);
      }
      scrollLatest(returning.current ? 'auto' : behavior);
    },
    [scrollLatest],
  );
  useLayoutEffect(() => {
    if (!returning.current || !sticky || hasLater) return;
    returning.current = false;
    scrollLatest('auto');
  }, [sticky, hasLater, scrollLatest]);

  const [focusTick, setFocusTick] = useState(0);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const sourceEventsRef = useRef(transcript.sourceEventMessages);
  sourceEventsRef.current = transcript.sourceEventMessages;
  const claim = useMemo(
    () =>
      (index: number, text?: string, anchor?: string, turnTop = false) => {
        const message = messagesRef.current[index];
        if (!message) return false;
        release();
        setFocusPin(message.id);
        setPinnedEnd(undefined);
        focusTarget.current = {
          messageId: message.id,
          turnTop,
          ...(message.role !== 'system' && { turnId: message.turnId }),
          ...(text !== undefined && { text }),
          ...(anchor !== undefined && { anchor }),
          tries: 0,
        };
        setFocusTick((tick) => tick + 1);
        return true;
      },
    [release],
  );
  const revealSeq = useMemo(
    () => (seq: number) =>
      claim(messageIndexForSeq(messagesRef.current, seq, sourceEventsRef.current)),
    [claim],
  );
  // 章节目录（0.82.0）：滚到那一章的分隔线。
  const jumpToChapter = useMemo(
    () => (chapter: TranscriptChapter) =>
      claim(
        messageIndexForSeq(messagesRef.current, chapter.seq, sourceEventsRef.current),
        undefined,
        chapter.key,
      ),
    [claim],
  );
  // 搜索结果：消息流追到那个事件之后认领。
  const focus = transcriptFocus.use();
  useEffect(() => {
    if (focus?.sessionId !== sessionId || transcript.lastSeq < focus.seq) return;
    transcriptFocus.set(undefined);
    claim(messageIndexForSeq(messages, focus.seq, transcript.sourceEventMessages), focus.text);
  }, [focus, sessionId, messages, transcript.lastSeq, transcript.sourceEventMessages, claim]);
  // 每次认领（focusTick）起一个逐帧的循环，直到位置稳定；用户自己滚动就停下。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在认领时开始。
  useEffect(() => {
    const target = focusTarget.current;
    const container = containerRef.current;
    if (!target || !container) return;
    const cancel = () => {
      target.cancelled = true;
    };
    const inputs = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const type of inputs) container.addEventListener(type, cancel, { passive: true });
    let frame = 0;
    const step = () => {
      if (scrollToFocus(container, sessionId, target) === 'retry') {
        frame = requestAnimationFrame(step);
      } else if (focusTarget.current === target) {
        focusTarget.current = undefined;
      }
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      for (const type of inputs) container.removeEventListener(type, cancel);
    };
  }, [focusTick]);
  useLayoutEffect(() => {
    onReady?.({
      jumpToLatest,
      revealSeq,
      browse(direction) {
        const stream = containerRef.current;
        if (!stream) return;
        if (focusTarget.current) focusTarget.current.cancelled = true;
        stream.focus({ preventScroll: true });
        if (direction === -1 && stream.scrollTop <= 0) return;
        release();
        stream.scrollTop += direction * stream.clientHeight * 0.9;
        if (
          direction === 1 &&
          !hasLaterRef.current &&
          stream.scrollHeight - stream.scrollTop - stream.clientHeight <= 2
        )
          jumpToLatest('auto');
      },
    });
  }, [onReady, jumpToLatest, revealSeq, release]);
  // 新到的块（U10）：贴底时末尾新出现的块淡入上移；首次渲染、向前展开的旧消息不动。在渲染时记下每块第一次出现的时刻，
  // 动画播完之前的重画（回合开始、第一段输出都在这 300 ms 里）留着 block-enter，去掉类名会把动画截断在半路。
  const seen = useRef<{ sessionId: string; keys: Map<string, number> }>(undefined);
  const firstRender = seen.current?.sessionId !== sessionId;
  if (firstRender) seen.current = { sessionId, keys: new Map() };
  const seenKeys = (seen.current as { keys: Map<string, number> }).keys;
  const renderedAt = performance.now();
  const page = (next: TranscriptWindow) => {
    release(true);
    setFocusPin(undefined);
    setPinnedStart(messages[next.start]?.id);
    setPinnedEnd(next.end >= messages.length ? null : messages[next.end]?.id);
  };
  // 只裁掉离视口足够远的一头（按渲染出的位置量）；回合折叠、一段很矮时两头都留着，一段只增不减直到哨兵离开触发范围。
  const farFromView = (side: 'above' | 'below', index: number) => {
    const container = containerRef.current;
    const top = container ? blockTop(container, messages, index, end) : undefined;
    if (!container || top === undefined) return false;
    const view = container.getBoundingClientRect();
    return side === 'below'
      ? top - view.bottom > LATER_MARGIN_PX * TRIM_FACTOR
      : view.top - top > EARLIER_MARGIN_PX * TRIM_FACTOR;
  };
  const showEarlier = () =>
    page(earlierWindow(messages, { start, end }, (index) => farFromView('below', index)));
  const showLater = () =>
    page(laterWindow(messages, { start, end }, (index) => farFromView('above', index)));
  const showLaterRef = useRef(showLater);
  showLaterRef.current = showLater;
  const showEarlierRef = useRef(showEarlier);
  showEarlierRef.current = showEarlier;

  // 顶部哨兵进入视口附近（上方 800px 内）时多渲染一段；手动模式下 overflow-anchor 让阅读位置不跳。
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const container = containerRef.current;
    if (!sentinel || !container || hidden === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) showEarlierRef.current();
      },
      { root: container, rootMargin: `${EARLIER_MARGIN_PX}px 0px 0px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hidden]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 窗口移动后重新核对仍在视口内的哨兵。
  useEffect(() => {
    const sentinel = laterRef.current;
    const container = containerRef.current;
    if (!sentinel || !container || !hasLater) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) showLaterRef.current();
      },
      { root: container, rootMargin: `0px 0px ${LATER_MARGIN_PX}px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasLater, start, end]);

  const baseline = useRef({ sessionId, seq: transcript.lastSeq });
  if (sticky || baseline.current.sessionId !== sessionId)
    baseline.current = { sessionId, seq: transcript.lastSeq };
  let unseenBelow = 0;
  for (let i = messages.length - 1; i >= 0 && unseenBelow < 100; i--) {
    const message = messages[i];
    if (!message || message.seqRange[0] <= baseline.current.seq) break;
    if (message.role === 'assistant') unseenBelow++;
  }
  const count = unseenBelow > 99 ? '99+' : String(unseenBelow);
  const running = transcript.state === 'running';
  const jumpLabel = unseenBelow
    ? t('transcript.jumpNew', { count })
    : running
      ? t('transcript.jumpRunning')
      : t('transcript.jumpToLatest');
  const progress =
    (showJump || hasLater) &&
    transcript.activeTurnId &&
    isActiveTurn(transcript.activeTurnId, transcript)
      ? jumpProgress(messages, transcript.activeTurnId, liveState(transcript))
      : undefined;
  const pill = Boolean(progress || unseenBelow || running);
  const jumpDescription = progress
    ? [jumpLabel, progress.label, progress.ratio].filter(Boolean).join(' · ')
    : jumpLabel;
  const showChapters = transcript.chapters.length >= CHAPTER_NAV_MIN;
  return (
    <div data-session-surface="" className="@container/transcript relative min-h-0 flex-1">
      <SessionFind
        sessionId={sessionId}
        messages={messages}
        container={containerRef}
        claim={claim}
        compact={compact}
      />
      <section
        ref={containerRef}
        data-message-scroll=""
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            event.defaultPrevented ||
            event.key !== 'Enter' ||
            event.shiftKey ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey ||
            isComposingKey(event.nativeEvent)
          )
            return;
          const input = event.currentTarget
            .closest('[data-session-view]')
            ?.querySelector<HTMLTextAreaElement>('[data-composer] textarea:enabled');
          if (input) {
            event.preventDefault();
            input.focus({ preventScroll: true });
          }
        }}
        aria-label={t('transcript.label')}
        // 可聚焦，键盘也能滚动（滚动控制器据此识别导航键）。
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动区域需要能用键盘滚动。
        tabIndex={0}
        className="transcript-scroll scroll-fade h-full overflow-y-auto outline-none [--scroll-fade-size:32px]"
      >
        <div
          ref={contentRef}
          data-render-start={firstRendered}
          data-render-end={messages[end - 1]?.id}
          data-session-id={sessionId}
          className={cn(
            'mx-auto w-full max-w-content pb-4',
            showChapters ? 'pt-12' : 'pt-6',
            compact ? 'px-4' : 'px-6 max-sm:px-3',
          )}
        >
          {hidden > 0 && (
            <div ref={sentinelRef} className="flex justify-center pb-2">
              <Button variant="ghost" size="xs" onClick={showEarlier} data-action="show-earlier">
                {t('transcript.showEarlier', { count: Math.min(hidden, RENDER_WINDOW) })}
              </Button>
            </div>
          )}
          <FoldScopeProvider sessionId={sessionId} onToggle={holdPosition}>
            <WorkspaceRoot value={cwd}>
              <CitationLinks messages={messages} jump={claim}>
                {blocks.map((block, index) => {
                  const active = block.kind === 'turn' && isActiveTurn(block.turnId, transcript);
                  if (!seenKeys.has(block.key))
                    seenKeys.set(block.key, !firstRender && sticky ? renderedAt : -Infinity);
                  const fresh =
                    renderedAt - (seenKeys.get(block.key) ?? -Infinity) < BLOCK_ENTER_MS;
                  const [seqFirst, seqLast] = blockSeqRange(block);
                  return (
                    <div
                      key={block.key}
                      className={cn(
                        'transcript-item first:pt-0',
                        isReportOnly(block) || adjoinsNotice(block, blocks[index - 1])
                          ? 'pt-2'
                          : continuesAgent(block)
                            ? 'pt-0'
                            : 'pt-6',
                        fresh && 'block-enter',
                        (index >= blocks.length - 2 || block.key === saved?.anchor?.id) &&
                          '[content-visibility:visible]',
                      )}
                      data-message-id={block.key}
                      data-seq-first={seqFirst}
                      data-seq-last={seqLast}
                    >
                      {block.key === unreadKey && (
                        <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
                          <span className="h-px flex-1 bg-border" />
                          {t('transcript.newMessages')}
                          <span className="h-px flex-1 bg-border" />
                        </div>
                      )}
                      {block.kind === 'turn' ? (
                        <TurnView
                          turnId={block.turnId}
                          messages={block.messages}
                          turnActive={active}
                          {...(active && {
                            live: liveState(transcript),
                            orb: turnOrb(sessionId, block.turnId),
                            // 交给模型、还没插进来的插话画在进行中的回合末尾（照 Claude 桌面端），不在输入框上方的待发区。
                            steers: groupPending(transcript.pendingMessages).steer,
                            // 别的会话与后台进程发来的消息不是用户写的，不进输入框上方的待发区，也不画成用户气泡。
                            notices: groupPending(transcript.pendingMessages).notices,
                            runningSubagents: transcript.subagents.filter(
                              (summary) => summary.status === 'running',
                            ).length,
                          })}
                          hasSubagents={transcript.subagents.length > 0}
                          checks={checks.get(block.turnId)}
                          lastTurn={block.turnId === lastTurn?.turnId}
                        />
                      ) : (
                        block.message.role === 'system' && <SystemMessage message={block.message} />
                      )}
                    </div>
                  );
                })}
              </CitationLinks>
            </WorkspaceRoot>
          </FoldScopeProvider>
          {hasLater && <div ref={laterRef} data-render-later className="h-4" />}
          {!hasLater && footer && <div className="pt-4 empty:hidden">{footer}</div>}
        </div>
      </section>
      {quote && (
        <SelectionToolbar containerRef={containerRef} sessionId={sessionId} actions={quote} />
      )}
      <TurnRail
        messages={messages}
        containerRef={containerRef}
        compact={compact}
        hasLater={hasLater}
        focusPin={focusPin}
        onJump={(index) => claim(index, undefined, undefined, true)}
      />
      {showChapters && (
        <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-end px-3">
          <ChapterNav
            chapters={transcript.chapters}
            containerRef={containerRef}
            onJump={jumpToChapter}
          />
        </div>
      )}
      {/* 一直挂着，出现与消失都过渡（出现走 reveal 弹簧，消失同弹层的 110 ms）；藏起时不接指针、不进 Tab 顺序。 */}
      <div
        data-shown={showJump || hasLater || undefined}
        aria-hidden={!(showJump || hasLater) || undefined}
        className="pointer-events-none absolute inset-x-0 bottom-3 flex translate-y-1 scale-90 justify-center opacity-0 transition-[opacity,translate,scale] duration-110 ease-smooth data-shown:translate-y-0 data-shown:scale-100 data-shown:opacity-100 data-shown:duration-(--spring-reveal-duration) data-shown:ease-spring-reveal"
      >
        <Hint label={jumpDescription}>
          <Button
            variant="outline"
            size={pill ? 'default' : 'icon'}
            type="button"
            aria-label={jumpDescription}
            tabIndex={showJump || hasLater ? undefined : -1}
            onClick={() => jumpToLatest('smooth')}
            data-action="jump-to-latest"
            className={cn(
              'gap-1.5 rounded-full shadow-md',
              progress ? 'max-w-5/6 px-3' : pill && 'px-2.5',
              (showJump || hasLater) && 'pointer-events-auto',
            )}
          >
            <ArrowDown aria-hidden className="size-4 shrink-0" />
            {unseenBelow > 0 ? (
              <span aria-hidden className="shrink-0 text-xs tabular-nums">
                {count}
              </span>
            ) : running ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-current/70"
              />
            ) : null}
            {progress && (
              <>
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {progress.label}
                </span>
                {progress.ratio ? (
                  <span className="shrink-0 text-xs tabular-nums">{progress.ratio}</span>
                ) : (
                  <RunClock
                    since={progress.startedAt}
                    className="shrink-0 text-xs text-muted-foreground"
                  />
                )}
              </>
            )}
          </Button>
        </Hint>
      </div>
    </div>
  );
}

/** 从 `index` 起（到 `end` 为止）第一个渲染出来的块的顶边在视口里的位置；找不到时 undefined（不裁）。 */
function blockTop(
  container: HTMLElement,
  messages: readonly ChatMessage[],
  index: number,
  end: number,
): number | undefined {
  for (let i = index; i < end; i++) {
    const id = messages[i]?.id;
    if (id === undefined) continue;
    const block = container.querySelector(`.transcript-item[data-message-id="${CSS.escape(id)}"]`);
    if (block) return block.getBoundingClientRect().top;
  }
  return undefined;
}

function liveState(transcript: Transcript): LiveState {
  const { state } = transcript;
  // 不挂起回合的提问（0.156.0）不算在等输入：引擎提完接着做。
  if (state === 'running' && transcript.pendingQuestions.some((question) => !question.async)) {
    return 'input';
  }
  return state === 'awaiting_approval'
    ? 'awaiting'
    : state === 'cancelling'
      ? 'stopping'
      : 'running';
}

interface FocusTarget {
  turnTop: boolean;
  messageId: string;
  turnId?: string;
  text?: string;
  /** 章节分隔线的 `data-chapter-anchor`（0.82.0）：滚到它，停在视口顶上，不闪。 */
  anchor?: string;
  tries: number;
  /** 收起的回合已经展开过。 */
  unfolded?: boolean;
  /** 第一次校正的时间。视口外的回合按估高排版（content-visibility），打开会话时侧栏展开又会改变行宽，滚到之后还要逐帧校正。 */
  startedAt?: number;
  /** 最近一次移动的时间。 */
  movedAt?: number;
  /** 已经标出命中的文字（或闪过所在的一块）。 */
  marked?: boolean;
  /** 用户动了滚动：不再校正。 */
  cancelled?: boolean;
}

/** 跳到章节时分隔线停在视口顶下多少（让开顶部的渐隐与目录按钮）。 */
const CHAPTER_TOP_PX = 40;

/** 最多等几帧让目标出现在 DOM 里。 */
const FOCUS_MAX_TRIES = 16;
/** 最多校正多久。 */
const FOCUS_MAX_MS = 1500;
/** 位置多久不变算稳定（侧栏展开的过渡在这之内）。 */
const FOCUS_SETTLE_MS = 300;

/**
 * 滚到目标，每帧调用一次：先在那条消息里找命中的文字，找不到而回合是收起的就展开再来；把目标放在视口上三分之一处，文字用
 * CSS Custom Highlight 标出（Range 随排版移动），没有或找不到文字时所在的一块闪一下；之后逐帧校正排版变化带来的偏差，位置稳定、
 * 超时或用户自己滚动时结束。
 */
function scrollToFocus(
  container: HTMLElement,
  sessionId: string,
  target: FocusTarget,
): 'retry' | 'done' {
  if (target.cancelled) return 'done';
  const message = container.querySelector(`[data-chat-message="${CSS.escape(target.messageId)}"]`);
  const turn =
    target.turnId === undefined
      ? null
      : container.querySelector(`[data-turn="${CSS.escape(target.turnId)}"]`);
  const anchor =
    target.anchor === undefined
      ? null
      : container.querySelector(`[data-chapter-anchor="${CSS.escape(target.anchor)}"]`);
  if (!message && !turn && !anchor) {
    target.tries += 1;
    return target.tries < FOCUS_MAX_TRIES ? 'retry' : 'done';
  }
  if (anchor) target.marked = true;
  const range =
    message && target.text !== undefined ? findTextRange(message, target.text) : undefined;
  if (
    !target.turnTop &&
    !range &&
    !target.unfolded &&
    target.turnId &&
    turn?.hasAttribute('data-turn-folded')
  ) {
    target.unfolded = true;
    setFolds(sessionId, [`turn:${target.turnId}`], true);
    return 'retry';
  }
  const box =
    (target.turnTop ? turn : null) ??
    anchor ??
    (message && getComputedStyle(message).display !== 'contents' ? message : (turn ?? message));
  const rect = (range ?? box)?.getBoundingClientRect();
  const offset = rect
    ? rect.top -
      container.getBoundingClientRect().top -
      (anchor || target.turnTop ? CHAPTER_TOP_PX : container.clientHeight / 3)
    : 0;
  const before = container.scrollTop;
  container.scrollTop += offset;
  const moved = Math.abs(container.scrollTop - before) > 1;
  const now = performance.now();
  target.startedAt ??= now;
  if (moved || target.movedAt === undefined) target.movedAt = now;
  const settled = now - target.movedAt >= FOCUS_SETTLE_MS || now - target.startedAt >= FOCUS_MAX_MS;
  if (!target.marked && (!moved || settled)) {
    target.marked = true;
    if (range && typeof Highlight !== 'undefined' && CSS.highlights) {
      CSS.highlights.set(FOCUS_HIGHLIGHT, new Highlight(range));
      window.setTimeout(() => CSS.highlights.delete(FOCUS_HIGHLIGHT), FOCUS_HIGHLIGHT_MS);
    } else {
      const block = box?.closest<HTMLElement>('.transcript-item');
      if (block) {
        block.dataset.revealed = 'true';
        window.setTimeout(() => {
          delete block.dataset.revealed;
        }, REVEAL_HIGHLIGHT_MS);
      }
    }
  }
  return settled ? 'done' : 'retry';
}
