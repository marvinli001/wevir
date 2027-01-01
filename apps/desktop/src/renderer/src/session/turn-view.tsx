import type { ChatMessage } from '@wevir/client-sdk';
import type { PendingMessage, TurnId, TurnOutcome } from '@wevir/protocol';
import { cn } from 'cn';
import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileSymlink,
  PanelRightOpen,
} from 'lucide-react';
import { memo, useContext, useEffect, useId, useMemo, useRef } from 'react';
import type { OrbState } from 'thinking-orbs';
import { recordedChangePreviews, turnChangeStats } from '@/changes/changes-model';
import { Collapse } from '@/components/collapse';
import { GlideGroup } from '@/components/glide';
import { Hint } from '@/components/hint';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { OpenSessionFile } from '@/files/file-links';
import { t } from '@/i18n';
import { type ChangeKind, changeKind } from './change-kinds';
import { RepliesTo } from './citation';
import { CopyButton } from './copy-button';
import { Elapsed } from './elapsed';
import { FilePreviewBlock } from './file-preview';
import { FreezeFolds, useAllOpen, useFold, useFoldSetter } from './fold-state';
import { AWAITING_PILL, LiveIndicator, type LiveState, TurnOrb } from './live-indicator';
import { BranchButton, useMessageActions } from './message-actions';
import {
  PendingSteerMessage,
  RelativeTime,
  StreamItemView,
  streamItemKey,
  UserMessage,
} from './message-view';
import { PendingNoticeLine } from './pending-area';
import { visibleParts } from './subagent-model';
import { TurnTodoCard } from './todo-card';
import { TODO_FOLD_THRESHOLD, turnTodos } from './todo-model';
import { editStats, groupWork, type LineStats, relativeToRoot } from './tool-model';
import { OpenTurnChanges } from './turn-changes';
import {
  filesAfterAnswer,
  finalAnswer,
  foldItems,
  foldsAsProcess,
  foldTurn,
  type TurnFold,
  turnHeaderText,
  turnTail,
} from './turn-model';
import { TurnUsage } from './turn-usage';
import type { TurnChecks } from './verification-model';
import { TurnVerification } from './verification-output';
import { DiffStat, WorkspaceRoot } from './work-group';
import { WrapUpCard } from './wrap-up-card';
import { turnWrapUp } from './wrap-up-model';

const NO_STEERS: readonly PendingMessage[] = [];

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/**
 * 正常完成的回合收起过程和清单，保留正文、交付物及变更与检查入口。异常结束保留过程。
 * 消息按对象身份比较，流式更新只重绘当前回合，验证事件只更新对应的回合。
 */
export const TurnView = memo(
  function TurnView({
    turnId,
    checks,
    messages,
    turnActive,
    live,
    orb = 'working',
    hasSubagents,
    runningSubagents = 0,
    lastTurn = false,
    steers = NO_STEERS,
    notices = NO_STEERS,
  }: {
    turnId: TurnId;
    checks?: TurnChecks | undefined;
    messages: readonly ChatMessage[];
    turnActive: boolean;
    /** 会话正在进行这个回合时的状态。 */
    live?: LiveState;
    /** 进行中的回合的 thinking orb（fx/orb-state.ts 的 turnOrb）。 */
    orb?: OrbState;
    /** 会话派出过子会话：collab 工具调用不显示（subagent-model.ts 的 visibleParts）。 */
    hasSubagents: boolean;
    /** 进行中的子会话数：写在清单进行中那一项下面（todo-card.tsx）。 */
    runningSubagents?: number;
    /** 会话最后一个回合：回答下面的操作行一直显示（照 Codex 桌面端），别的回合悬停时才出现。 */
    lastTurn?: boolean;
    /** 进行中的回合：交给模型、还没插进来的插话，画在末尾（当前动作那一行之前）。 */
    steers?: readonly PendingMessage[];
    /** 进行中的回合：别的会话与后台进程发来、等回合结束再交给模型的消息，画在插话之后（pending-area.tsx）。 */
    notices?: readonly PendingMessage[];
  }) {
    const fold = foldTurn(messages, hasSubagents, turnActive);
    // 回合的清单画在回合末尾、当前动作那一行之前（照 Claude Code）；回合结束收起过程时一起收起。
    const todos = turnTodos(messages, turnId, turnActive);
    const { checkpoints } = useContext(OpenTurnChanges);
    const changes = turnChangeStats(
      checkpoints?.find((turn) => turn.turnId === turnId),
      fold.changes,
    );
    const { branch } = useMessageActions();
    const [open, setOpen] = useFold(`turn:${turnId}`, !fold.defaultFolded);
    const folded = fold.showHeader && !open;
    const id = useId();
    // 这个回合在本视图里刚结束（上一次画的时候还没有那一行）：过程先以展开的样子挂进分段，再收起，有收起的过渡。
    const hadHeader = useRef(fold.showHeader);
    const justFolded = !hadHeader.current && fold.showHeader;
    useEffect(() => {
      hadHeader.current = fold.showHeader;
    });
    const lead = messages[0]?.role === 'user' && !messages[0].steered ? 1 : 0;
    const processKeys: string[] = [];
    if (fold.showHeader && todos && todos.items.length > TODO_FOLD_THRESHOLD)
      processKeys.push(`todos:${turnId}`);
    const grouped = messages.map((message) => {
      if (message.role !== 'assistant') return [];
      const visible = visibleParts(message.parts, hasSubagents);
      // 清单不在它第一次出现的位置画，统一画在回合末尾（todo-card.tsx）。
      const parts = filesAfterAnswer<(typeof visible)[number]>(
        message.id,
        visible.filter((part) => part.type !== 'todo'),
        fold,
      );

      const items = foldItems(message.id, parts, fold);

      if (fold.showHeader)
        for (const { item } of items) {
          if (item.kind !== 'work') continue;
          processKeys.push(item.key);
          for (const entry of item.entries) {
            if (entry.type !== 'hook' && (entry.type !== 'reasoning' || entry.text.trim()))
              processKeys.push(`line:${entry.key}`);
          }
        }
      return items;
    });
    const last = messages.at(-1);
    // 进行中：最后一项是工作组（或进行中的压缩，0.24.0）时它显示当前动作，否则末尾另起“正在思考”一行；压缩上下文的回合
    // 在压缩开始之前那一行就写“正在压缩上下文”，计划写到一半时写“正在写计划”。
    const tail = turnTail(last, hasSubagents);
    const liveTail =
      live !== undefined &&
      (tail?.kind === 'work' ||
        // 正在重新连接（0.119.0）：那一行就是当前动作。
        (tail?.kind === 'part' && tail.part.type === 'retry') ||
        (live === 'running' &&
          tail?.kind === 'part' &&
          tail.part.type === 'compaction' &&
          tail.part.status === 'running'));
    const first = messages[0];
    const compacting = first?.role === 'user' && first.command?.kind === 'compact';
    // 计划写到一半（0.37.0）：那一行写“正在写计划”。
    const writingPlan =
      tail?.kind === 'part' && tail.part.type === 'plan' && tail.part.state === 'streaming';
    // 正文正在流式写出：那一行写“正在回复”，同侧栏的运行行（data/session-activity.ts）。
    const writingText =
      tail?.kind === 'part' && tail.part.type === 'text' && tail.part.state === 'streaming';
    // 回合结束后的回答（收起时留下的那段正文），悬停时下面出现“复制”（U36）。
    const answer = fold.finished ? finalAnswer(messages, fold) : '';
    const liveLine =
      live && !liveTail
        ? {
            live,
            startedAt: fold.startedAt,
            ...(writingText && { label: t('agentStatus.writing') }),
            ...(compacting && { label: t('compaction.running') }),
            ...(writingPlan && { label: t('plan.writing') }),
          }
        : undefined;
    // 上一次画出的当前动作那一行；回合不再进行（live 没了）时它还在，就拿它收起。回合中途换成工作组时直接换掉。
    const lastLive = useRef(liveLine);
    const leavingLive = useRef<typeof liveLine>(undefined);
    if (liveLine) {
      lastLive.current = liveLine;
      leavingLive.current = undefined;
    } else if (lastLive.current) {
      if (live === undefined) leavingLive.current = lastLive.current;
      lastLive.current = undefined;
    }
    // 回合末的下一步卡片（0.128.0）：agent 收尾时带了问题与按钮，画在回答与操作行下面。
    const wrapUp = turnWrapUp(messages);
    // 回答的时刻：回合开始加用时（插话分出的每条助手消息都带回合的开始与用时）。
    const answeredAt =
      fold.finished && last?.role === 'assistant' && last.startedAt && last.finished
        ? new Date(Date.parse(last.startedAt) + last.finished.durationMs).toISOString()
        : undefined;
    return (
      <TurnOrb value={orb}>
        <div data-turn={turnId} data-turn-folded={folded || undefined} className="group/turn">
          {messages.slice(0, lead).map((message) =>
            message.role === 'user' ? (
              // 搜索结果跳到这条（transcript-focus.ts）：只作标记，不占盒子。
              <div key={message.id} className="contents" data-chat-message={message.id}>
                <UserMessage message={message} />
              </div>
            ) : null,
          )}
          {/* 回合在眼前结束时“已处理”一行展开进来，与过程收起、操作行出现同时过渡，消息流的总高不在结束那一帧跳。 */}
          <Collapse open={fold.showHeader && fold.finished !== undefined} flow>
            {fold.finished && (
              <TurnHeader
                controls={id}
                turnKey={`turn:${turnId}`}
                processKeys={processKeys}
                hasProcess={fold.hasProcess}
                outcome={fold.finished.outcome}
                text={
                  fold.actions
                    ? `${turnHeaderText(fold.finished)} · ${t('turn.actions', { count: fold.actions })}`
                    : turnHeaderText(fold.finished)
                }
                open={open}
                onToggle={() => setOpen(!open)}
              />
            )}
          </Collapse>
          <div id={id}>
            {messages.slice(lead).map((message, indexInBody) => {
              if (message.role === 'user') {
                // 回合中途插进来的后台进程通知与别的会话发来的消息属于过程：随过程一起收进“已处理”，不堆在回答上面。进行中
                // 也包着，结束时不重新挂载。开启回合的那条（lead）仍留在上面，它是这个回合的起因。
                if (foldsAsProcess(message)) {
                  return (
                    <Collapse key={message.id} open={!folded} fromOpen={justFolded} flow>
                      <div className="mt-3" data-chat-message={message.id}>
                        <UserMessage message={message} />
                      </div>
                    </Collapse>
                  );
                }
                return (
                  <div key={message.id} className="mt-3" data-chat-message={message.id}>
                    <UserMessage message={message} />
                  </div>
                );
              }
              if (message.role !== 'assistant') return null;
              const items = grouped[indexInBody + lead];
              if (!items?.length) return null;
              // 整条都是过程：连同上边距一起收起（这时各项不再各自收起）。
              const whole = fold.showHeader && items.every(({ kept }) => !kept);
              // 进行中与结束后是同一棵树（消息与每一项都包着 Collapse，展开静止时是 display: contents）：回合结束时只有
              // open 变化，留下的回答不重新挂载。
              return (
                <Collapse key={message.id} open={!(folded && whole)} fromOpen={justFolded} flow>
                  <div
                    className="mt-3"
                    data-message-role="assistant"
                    data-chat-message={message.id}
                  >
                    <RepliesTo id={message.id} />
                    {items.map(({ item, kept }, index) => (
                      <Collapse
                        key={streamItemKey(item)}
                        open={!folded || kept || whole}
                        fromOpen={justFolded}
                        flow
                      >
                        <FreezeFolds value={folded && !kept}>
                          <StreamItemView
                            item={item}
                            tail={index === items.length - 1}
                            turnActive={turnActive}
                            {...(message === last && live && { live })}
                            {...(fold.startedAt !== undefined && { startedAt: fold.startedAt })}
                          />
                        </FreezeFolds>
                      </Collapse>
                    ))}
                  </div>
                </Collapse>
              );
            })}
          </div>
          {todos && (
            <Collapse open={!folded} fromOpen={justFolded} flow>
              <FreezeFolds value={folded}>
                <TurnTodoCard todos={todos} running={runningSubagents} />
              </FreezeFolds>
            </Collapse>
          )}
          {steers.map((message) => (
            <div key={message.id} className="mt-3">
              <PendingSteerMessage message={message} />
            </div>
          ))}
          {notices.map((message) => (
            <div key={message.id} className="mt-3">
              <PendingNoticeLine message={message} />
            </div>
          ))}
          {liveLine ? (
            <LiveLine {...liveLine} />
          ) : (
            // 回合在眼前结束：当前动作那一行随过程一起收起，不在结束那一帧消失（回合中途换成工作组时照旧直接换）。
            leavingLive.current && (
              <Collapse open={false} fromOpen flow>
                <LiveLine {...leavingLive.current} />
              </Collapse>
            )
          )}
          {/* 变更和验证共用一行，展开文件列表时移到两者下方。 */}
          <footer className="mt-3 flex flex-col items-start gap-2 empty:hidden">
            <Collapse
              open={fold.finished !== undefined && (changes.files > 0 || checks !== undefined)}
              flow
            >
              <div className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {changes.files > 0 && (
                  <ChangesChip
                    turnId={turnId}
                    messages={messages}
                    hasSubagents={hasSubagents}
                    changes={changes}
                  />
                )}
                {checks && <TurnVerification checks={checks} />}
              </div>
            </Collapse>
            <Collapse
              open={fold.finished !== undefined && (answer !== '' || branch !== undefined)}
              flow
            >
              {/* 回答下面的“复制”（U36）与“分支到新会话”（0.38.0）：最后一个回合的一直显示，别的悬停时出现。占一行高度：消息流的
                  每一块有 `content-visibility: auto`（绘制裁在块里），叠到块外面的按钮既看不见也点不着。 */}
              <GlideGroup
                className={cn(
                  'flex h-6 items-center gap-0.5',
                  !lastTurn &&
                    'opacity-0 transition-opacity duration-150 group-hover/turn:opacity-100 focus-within:opacity-100',
                )}
                data-message-actions
              >
                {answer !== '' && <CopyButton text={answer} className="text-muted-foreground" />}
                <BranchButton
                  turnId={turnId}
                  className={cn('text-muted-foreground', answer === '' && '-ml-1')}
                />
                <TurnUsage turnId={turnId} start={fold.startedAt} />
                {answeredAt !== undefined && <RelativeTime ts={answeredAt} />}
              </GlideGroup>
            </Collapse>
          </footer>
          {fold.finished && lastTurn && wrapUp !== undefined && (
            <WrapUpCard turnId={turnId} wrapUp={wrapUp} hasAnswer={answer !== ''} />
          )}
        </div>
      </TurnOrb>
    );
  },
  (prev, next) =>
    prev.turnId === next.turnId &&
    prev.checks?.status === next.checks?.status &&
    (!prev.checks || !next.checks || sameItems(prev.checks.runs, next.checks.runs)) &&
    prev.turnActive === next.turnActive &&
    prev.live === next.live &&
    prev.orb === next.orb &&
    prev.hasSubagents === next.hasSubagents &&
    prev.runningSubagents === next.runningSubagents &&
    prev.lastTurn === next.lastTurn &&
    sameItems(prev.steers ?? NO_STEERS, next.steers ?? NO_STEERS) &&
    sameItems(prev.notices ?? NO_STEERS, next.notices ?? NO_STEERS) &&
    prev.messages.length === next.messages.length &&
    prev.messages.every((message, index) => message === next.messages[index]),
);

/**
 * 用时与操作数合为一行，点它展开或收起整个过程。不标失败、被拒绝等计数
 * （失败的那一行在过程里自己用失败色的图标）。
 */
function TurnHeader({
  controls,
  turnKey,
  processKeys,
  hasProcess,
  outcome,
  text,
  open,
  onToggle,
}: {
  controls: string;
  turnKey: string;
  processKeys: string[];
  hasProcess: boolean;
  outcome: TurnOutcome;
  text: string;
  open: boolean;
  onToggle(): void;
}) {
  const setFolds = useFoldSetter();
  const detailsOpen = useAllOpen(processKeys);
  const allOpen = open && detailsOpen;
  const toggleAll = (button: HTMLElement) => {
    const scroll = button.closest<HTMLElement>('[data-message-scroll]');
    const top = button.getBoundingClientRect().top;
    setFolds([turnKey, ...processKeys], !allOpen);
    requestAnimationFrame(() => {
      if (scroll && button.isConnected)
        scroll.scrollTop += button.getBoundingClientRect().top - top;
    });
  };
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={controls}
          data-turn-header={outcome}
          onClick={onToggle}
          className="flex min-h-6 min-w-0 items-center gap-1.5 rounded-lg text-left text-sm text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:focus-ring"
        >
          <span className="min-w-0 truncate">{text}</span>
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 opacity-75 transition-transform duration-200 ease-expand',
              open && 'rotate-90',
            )}
          />
        </button>
        {hasProcess && (
          <IconButton
            size="icon-xs"
            label={allOpen ? t('changes.collapseAllFiles') : t('changes.expandAll')}
            aria-controls={controls}
            onClick={(event) => toggleAll(event.currentTarget)}
            className="text-muted-foreground opacity-0 group-hover/turn:opacity-100 focus-visible:opacity-100"
          >
            {allOpen ? <ChevronsDownUp aria-hidden /> : <ChevronsUpDown aria-hidden />}
          </IconButton>
        )}
      </div>
    </div>
  );
}

/** 进行中的回合末尾：状态图标位 +“正在思考 / 等待审批 / 正在停止” + 已用时间。`label` 换掉“正在思考”。 */
function LiveLine({
  live,
  startedAt,
  label,
}: {
  live: LiveState;
  startedAt: string | undefined;
  label?: string;
}) {
  const text =
    live === 'stopping'
      ? t('work.stopping')
      : live === 'awaiting'
        ? t('work.awaiting')
        : live === 'input'
          ? t('work.awaitingInput')
          : (label ?? t('work.thinking'));
  return (
    <div
      className="mt-3 flex min-h-6 items-center gap-2 text-sm text-muted-foreground"
      data-live-line={live}
    >
      <LiveIndicator state={live} />
      <span className={live === 'awaiting' || live === 'input' ? AWAITING_PILL : 'text-foreground'}>
        {text}
      </span>
      <Elapsed since={startedAt} className="tabular-nums" />
    </div>
  );
}

function ChangesChip({
  turnId,
  messages,
  hasSubagents,
  changes,
}: {
  turnId: TurnId;
  messages: readonly ChatMessage[];
  hasSubagents: boolean;
  changes: TurnFold['changes'];
}) {
  const setFolds = useFoldSetter();
  const { open: openTurn } = useContext(OpenTurnChanges);
  const root = useContext(WorkspaceRoot);
  const [open, setOpen] = useFold(`changes:${turnId}`, false);
  const [all, setAll] = useFold(`changes-all:${turnId}`, false);
  const { files, kinds, total } = useMemo(() => changeList(messages, root), [messages, root]);
  const expand = () => {
    if (files.length) {
      setOpen(!open);
      return;
    }
    if (openTurn) {
      openTurn(turnId);
      return;
    }
    const keys = [`turn:${turnId}`];
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      for (const item of groupWork(visibleParts(message.parts, hasSubagents))) {
        if (
          item.kind === 'work' &&
          item.entries.some((entry) => entry.type === 'tool' && editStats(entry))
        ) {
          keys.push(item.key);
        }
      }
    }
    setFolds(keys, true);
  };

  return (
    <>
      <div className="flex items-center gap-1">
        <Hint
          label={
            kinds.size >= 2 && (
              <span className="grid grid-cols-[1fr_auto_auto] items-center gap-x-3 font-mono text-xs tabular-nums">
                {[...kinds].map(([kind, stats]) => (
                  <ChangeCounts key={kind} label={t(`turn.kind.${kind}`)} stats={stats} />
                ))}
                <span className="col-span-3 my-1 border-t border-current opacity-25" />
                <ChangeCounts label={t('usage.tokens.total')} stats={total} />
              </span>
            )
          }
        >
          <Button
            size="xs"
            variant="ghost"
            type="button"
            onClick={expand}
            data-turn-changes
            aria-expanded={files.length ? open : undefined}
            className="-ml-1.5 gap-2 px-1.5 text-muted-foreground"
          >
            {t('turn.changes', { count: changes.files })}
            <DiffStat stats={changes} />
            {files.length > 0 && (
              <ChevronRight
                aria-hidden
                className={cn('size-3.5 transition-transform', open && 'rotate-90')}
              />
            )}
          </Button>
        </Hint>
        {files.length > 0 && openTurn && (
          <IconButton size="icon-xs" label={t('turn.openChanges')} onClick={() => openTurn(turnId)}>
            <PanelRightOpen aria-hidden />
          </IconButton>
        )}
      </div>
      <Collapse open={open && files.length > 0} className="order-last w-full min-w-0">
        <div className="mt-1">
          {(all ? files : files.slice(0, 6)).map((file) => (
            <ChangeRow key={file.key} file={file} />
          ))}
          {!all && files.length > 6 && (
            <Button variant="ghost" size="sm" onClick={() => setAll(true)}>
              {t('retro.moreFiles', { count: files.length - 6 })}
            </Button>
          )}
        </div>
      </Collapse>
    </>
  );
}

interface RecordedFile extends LineStats {
  key: string;
  path: string;
  previews: ReturnType<typeof recordedChangePreviews>;
}

function changeList(messages: readonly ChatMessage[], root: string | undefined) {
  const byPath = new Map<string, RecordedFile>();
  const kinds = new Map<ChangeKind, LineStats>();
  const total = { added: 0, removed: 0 };
  for (const item of recordedChangePreviews(messages)) {
    const path = relativeToRoot(item.preview.path, root).replaceAll('\\', '/');
    const key = path || item.key;
    const file: RecordedFile = byPath.get(key) ?? {
      key: item.key,
      path,
      previews: [],
      added: 0,
      removed: 0,
    };
    file.previews.push(item);
    byPath.set(key, file);
    const kind = changeKind(path);
    const stats = kinds.get(kind) ?? { added: 0, removed: 0 };
    kinds.set(kind, stats);
    for (const line of item.preview.lines) {
      if (line.kind === 'context') continue;
      const field = line.kind === 'add' ? 'added' : 'removed';
      file[field]++;
      stats[field]++;
      total[field]++;
    }
  }
  return { files: [...byPath.values()], kinds, total };
}

function ChangeCounts({ label, stats }: { label: string; stats: LineStats }) {
  return (
    <>
      <span>{label}</span>
      <span className={cn('text-right', !stats.added && 'opacity-50')}>+{stats.added}</span>
      <span className={cn('text-right', !stats.removed && 'opacity-50')}>−{stats.removed}</span>
    </>
  );
}

function ChangeRow({ file }: { file: RecordedFile }) {
  const root = useContext(WorkspaceRoot);
  const openFile = useContext(OpenSessionFile);
  const [open, setOpen] = useFold(`change:${file.key}`, false);
  const split = file.path.lastIndexOf('/');
  return (
    <>
      <div className="group/file flex min-w-0 items-center gap-1 rounded-md hover:bg-muted/60">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm outline-none focus-visible:focus-ring"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
            )}
          />
          <span className="truncate">{file.path.slice(split + 1) || '—'}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {split > 0 && file.path.slice(0, split)}
          </span>
          <DiffStat stats={file} />
        </button>
        {openFile && file.path && (
          <IconButton
            size="icon-xs"
            label={t('turn.openFile')}
            onClick={() => openFile(file.path)}
            className="opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100"
          >
            <FileSymlink aria-hidden />
          </IconButton>
        )}
      </div>
      <Collapse open={open}>
        <div className="space-y-1 p-1">
          {file.previews.map(({ key, preview }) => (
            <FilePreviewBlock key={key} preview={preview} root={root} />
          ))}
        </div>
      </Collapse>
    </>
  );
}
