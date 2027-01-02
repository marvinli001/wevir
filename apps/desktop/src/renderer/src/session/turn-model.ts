// 回合在消息流里的折叠（U2，照 Codex 桌面端 design-refs/10–12 与方向稿 A 静器）：正常完成的回合把用户消息到最后一段
// 助手正文之间的全部过程收进一行“已处理 2 分 31 秒”，只留最后的回答、错误与插话；回答下面是“N 个文件已更改 +a −d”。
// 出错、被停止、被中断的回合不自动折叠，那一行写“出错 · 用时”等。工作组（一串思考与工具调用）的分组在 tool-model.ts。

import {
  type ChatMessage,
  type ChatPart,
  type SessionNotice,
  type TranscriptEngineSegment,
  type TurnEngine,
  timelineNotice,
  type UserChatMessage,
} from '@wevir/client-sdk';
import type { ProviderProfile, SessionState, TurnId, TurnOutcome } from '@wevir/protocol';
import { sourceOf } from '@/data/sources';
import { t } from '@/i18n';
import { formatDuration } from './format';
import type { LiveState } from './live-indicator';
import { visibleParts } from './subagent-model';
import { todoProgress, turnTodos } from './todo-model';
import {
  changedPaths,
  editStats,
  groupWork,
  isImageTool,
  type LineStats,
  type StreamItem,
  toolLifecycle,
  toolLine,
} from './tool-model';

/** 消息流的一块：一个回合的全部消息（用户消息、助手消息、插话），或一条不属于回合的系统消息。 */
export type TranscriptBlock =
  | { kind: 'turn'; key: string; turnId: TurnId; messages: ChatMessage[]; engine?: TurnEngine }
  | { kind: 'message'; key: string; message: ChatMessage };

function hiddenMessage(message: ChatMessage): boolean {
  if (message.role === 'user') return message.steered === true && !!message.from?.question;
  return (
    message.role === 'system' &&
    message.parts.length > 0 &&
    message.parts.every((part) => part.type === 'notice' && !timelineNotice(part.notice))
  );
}

/**
 * 同一回合的消息合成一块；系统消息单独一块。块的 key 是第一条消息的 ID。回合进行中插进来的系统消息不把回合断成两块：
 * 后面同一回合的消息（插话、拒绝审批时附的话与之后的回答）仍并进前面那块。回合内的配置提示已由投影放进助手消息的部件列表。
 */
export function groupTurns(messages: readonly ChatMessage[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  let current: Extract<TranscriptBlock, { kind: 'turn' }> | undefined;
  for (const message of messages) {
    if (hiddenMessage(message)) continue;
    if (message.role === 'system') {
      blocks.push({ kind: 'message', key: message.id, message });
    } else if (current?.turnId === message.turnId) {
      current.messages.push(message);
    } else {
      current = {
        kind: 'turn',
        key: message.id,
        turnId: message.turnId,
        messages: [message],
        ...(message.engine !== undefined && { engine: message.engine }),
      };
      blocks.push(current);
    }
  }
  return blocks;
}

export function turnStops(messages: readonly ChatMessage[]) {
  const stops: Array<{ id: TurnId; index: number; size: number }> = [];
  for (const [index, message] of messages.entries()) {
    if (message.role === 'system') continue;
    let stop = stops.at(-1);
    if (!stop || stop.id !== message.turnId) {
      stop = { id: message.turnId, index, size: 0 };
      stops.push(stop);
    }
    stop.size += message.parts.length + message.seqRange[1] - message.seqRange[0];
  }
  return stops;
}

export function turnPreview(messages: readonly ChatMessage[]) {
  const paths = new Set<string>();
  const question = messages
    .find((message) => message.role === 'user')
    ?.parts.find((part) => part.type === 'text');
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if (
        part.type !== 'tool' ||
        part.status !== 'completed' ||
        (part.display.kind !== 'edit' && part.display.kind !== 'write')
      )
        continue;
      const { edit, create } = changedPaths(part);
      for (const path of [...edit, ...create]) if (path) paths.add(path);
    }
  }
  return { text: question?.text.trim().split('\n', 1)[0]?.slice(0, 120), files: [...paths] };
}

export function firstUnreadBlock(
  messages: readonly ChatMessage[],
  after: number,
): string | undefined {
  return groupTurns(messages).find((block, index) => {
    if (index === 0 || blockSeqRange(block)[1] <= after) return false;
    const first = block.kind === 'turn' ? block.messages[0] : block.message;
    return !(first?.role === 'user' && first.sentBy && first.seqRange[0] > after);
  })?.key;
}

/** 标题栏的来源：按首次进入顺序去重，同一订阅的多个账号共用一个图标。 */
export function engineSources(
  segments: readonly TranscriptEngineSegment[],
  providers: readonly Pick<ProviderProfile, 'id' | 'kind'>[],
): TranscriptEngineSegment[] {
  if (segments.length < 2) return [];
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const seen = new Set<string>();
  return segments.filter((segment) => {
    const provider = byId.get(segment.providerId);
    const key = (provider && sourceOf(provider)?.kind) ?? segment.providerId;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * 只含任务回报的系统消息：回报在回合结束后才到（`task.reported`），自成一块；它属于前面的内容，上方不按回合之间的间距隔开。
 */
export function isReportOnly(block: TranscriptBlock): boolean {
  return (
    block.kind === 'message' &&
    block.message.parts.length > 0 &&
    block.message.parts.every((part) => part.type === 'task_report')
  );
}

/** 只含提示行（关闭、恢复、只读、换来源等）的系统消息。 */
function isNoticeOnly(block: TranscriptBlock | undefined): boolean {
  return (
    block?.kind === 'message' &&
    block.message.parts.length > 0 &&
    block.message.parts.every((part) => part.type === 'notice')
  );
}

/** 提示行（例如“已切换到 …”）和它上下的内容挨着放：提示行本身与紧跟在提示行后面的块，上方都不按回合之间的间距隔开。 */
export function adjoinsNotice(
  block: TranscriptBlock,
  previous: TranscriptBlock | undefined,
): boolean {
  return isNoticeOnly(block) || isNoticeOnly(previous);
}

/**
 * 接着前面 agent 内容的回合：开头没有用户自己写的消息，而是 Host 替别人发的回报（子会话的回报、别的会话发来的消息、后台进程的
 * 通知、额度恢复后的继续等），或者干脆没有用户消息（引擎自己开的）。它和上一个回合是同一段 agent 的输出，上方不按回合之间的间距隔开。
 */
export function continuesAgent(block: TranscriptBlock): boolean {
  if (block.kind !== 'turn') return false;
  const first = block.messages[0];
  if (first === undefined) return false;
  if (first.role !== 'user') return first.role === 'assistant';
  // 别的会话发来的消息（左侧卡片）同回报；用户引用的第二意见也标成回报，但它是用户自己发的。
  if (first.from?.kind === 'message') return true;
  return first.from?.kind === 'report' && first.from.opinion === undefined;
}

/**
 * 某个事件在消息流里的位置（任务回顾跳到出处，0.76.0）：seq 范围包含它的那条消息；没有时取它之前最近的一条（事件没有
 * 自己的消息，例如审批、检查）。都没有时 -1。
 */
export function messageIndexForSeq(
  messages: readonly ChatMessage[],
  seq: number,
  sourceEvents?: ReadonlyMap<number, string>,
): number {
  const target = sourceEvents?.get(seq);
  // 自动继续会扩展旧额度卡片的范围；精确的消息起点仍属于接力芯片或新消息。
  const start = messages.findIndex((message) =>
    target === undefined ? message.seqRange[0] === seq : message.id === target,
  );
  if (start !== -1) {
    if (!hiddenMessage(messages[start] as ChatMessage)) return start;
    const next = messages.findIndex((message, i) => i > start && !hiddenMessage(message));
    return next === -1 ? messages.findLastIndex((message) => !hiddenMessage(message)) : next;
  }
  if (target !== undefined) return -1;
  let before = -1;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index] as ChatMessage;
    if (hiddenMessage(message)) continue;
    const [first, last] = message.seqRange;
    if (first <= seq && seq <= last) return index;
    if (first <= seq) before = index;
  }
  return before;
}

/** 一块（回合或系统消息）覆盖的 seq 范围。 */
export function blockSeqRange(block: TranscriptBlock): readonly [number, number] {
  const messages = block.kind === 'turn' ? block.messages : [block.message];
  let first = Number.POSITIVE_INFINITY;
  let last = 0;
  for (const message of messages) {
    first = Math.min(first, message.seqRange[0]);
    last = Math.max(last, message.seqRange[1]);
  }
  return [first, last];
}

/**
 * 分段渲染的起点往前挪到所在回合的第一条消息：一个回合不会只渲染后半截（折叠要看到整个回合）。起点落在系统消息上时按它
 * 后面第一条回合消息算；回合中途夹着的系统消息跳过（`groupTurns` 把两边并成一块）。
 */
export function turnStart(messages: readonly ChatMessage[], index: number): number {
  let next = index;
  while (messages[next]?.role === 'system') next += 1;
  const message = messages[next];
  if (message === undefined || message.role === 'system') return index;
  let start = index;
  for (let i = next - 1; i >= 0; i -= 1) {
    const earlier = messages[i] as ChatMessage;
    if (earlier.role === 'system') continue;
    if (earlier.turnId !== message.turnId) break;
    start = Math.min(start, i);
  }
  return start;
}

/** 会话正在进行的回合（运行中、等待审批、正在取消）。 */
export function isActiveTurn(
  turnId: TurnId,
  transcript: { activeTurnId: TurnId | undefined; state: SessionState | undefined },
): boolean {
  return (
    turnId === transcript.activeTurnId &&
    (transcript.state === 'running' ||
      transcript.state === 'awaiting_approval' ||
      transcript.state === 'cancelling')
  );
}

export function jumpProgress(messages: readonly ChatMessage[], turnId: TurnId, live: LiveState) {
  const last = messages.findLastIndex((m) => m.role === 'assistant' && m.turnId === turnId);
  const assistant = messages[last];
  if (assistant?.role !== 'assistant') return;
  // 离底窗口可能已裁掉正在运行的回合，只读完整投影中这一轮的消息。
  const turn = messages.slice(turnStart(messages, last), last + 1);
  const todos = turnTodos(turn, turnId, true);
  const progress = todos && todoProgress(todos.items);
  const tail = assistant.parts.findLast((part) => part.type !== 'todo');
  const tool = assistant.parts.findLast(
    (part) => part.type === 'tool' && part.status === 'running',
  );
  let label = t('work.thinking');
  if (live === 'awaiting') label = t('work.awaiting');
  else if (live === 'input') label = t('work.awaitingInput');
  else if (live === 'stopping') label = t('work.stopping');
  else if (tool?.type === 'tool') label = toolLine(tool, true).label;
  else if (tail?.type === 'text' && tail.state === 'streaming') label = t('agentStatus.writing');
  else if (tail?.type === 'plan' && tail.state === 'streaming') label = t('plan.writing');
  else if (tail?.type === 'compaction' && tail.status === 'running')
    label = t('compaction.running');
  return {
    label,
    startedAt: assistant.startedAt,
    ratio: progress && `${progress.done}/${progress.total}`,
  };
}

export interface TurnFold {
  /** 回合结束了才有：结果与用时（`turn.started` 到 `turn.finished`，Host 算的 `durationMs`）。 */
  finished?: { outcome: TurnOutcome; durationMs: number };
  /** 回合开始的时刻（进行中的计时）。 */
  startedAt?: string;
  /** 最后一段正文：`<消息 ID>/<部件 key>`。 */
  finalKey?: string;
  /** 除了最后一段正文、错误与插话，还有别的内容（思考、工具、子智能体、待办）。 */
  hasProcess: boolean;
  actions: number;
  /** 显示回合那一行（“已处理 …”“出错 · …”）。 */
  showHeader: boolean;
  /** 默认收起：正常完成且有过程。出错、被停止、被中断的不自动收起。 */
  defaultFolded: boolean;
  /** 成功的修改涉及的文件数与增删行数（回答下面的“N 个文件已更改”）。 */
  changes: { files: number } & LineStats;
}

/**
 * 插话（R11）、错误部件、建议的任务（U23：卡片与回报）、手动压缩上下文（0.24.0）、计划（0.36.0）、交给用户的文件（0.40.0）、第二意见（0.75.0）、
 * 审查发现（0.83.0）、护栏拦截（0.86.0）、生成的图片（0.118.0）与配置提示始终显示，收起的回合里也在。引擎自己做的自动压缩是过程，随过程收进“已处理”。
 */
export function alwaysShown(part: ChatPart): boolean {
  return (
    isImageTool(part) ||
    part.type === 'error' ||
    part.type === 'plan' ||
    part.type === 'tasks' ||
    part.type === 'task_report' ||
    part.type === 'opinion' ||
    part.type === 'files' ||
    part.type === 'ui' ||
    part.type === 'findings' ||
    part.type === 'guardrail' ||
    part.type === 'notice' ||
    (part.type === 'compaction' && part.trigger !== 'auto') ||
    part.type === 'chapter'
  );
}

/** 回合中途插进来时随过程收起的用户消息：后台进程通知与别的会话发来的消息。用户自己的插话与回报照样留下。 */
export function foldsAsProcess(message: UserChatMessage): boolean {
  return message.from?.process !== undefined || message.from?.kind === 'message';
}

/** `finalKey` 的格式。 */
export function partId(messageId: string, partKey: string): string {
  return `${messageId}/${partKey}`;
}

/**
 * 一个回合的折叠信息。`messages` 是 `groupTurns` 的一块；`hasSubagents` 同 `visibleParts`（派出过子会话时 collab
 * 调用不显示，也就不算过程）；`turnActive` 同 `toolLifecycle`。
 */
export function foldTurn(
  messages: readonly ChatMessage[],
  hasSubagents: boolean,
  turnActive: boolean,
): TurnFold {
  let finished: TurnFold['finished'];
  let startedAt: string | undefined;
  let finalKey: string | undefined;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    startedAt ??= message.startedAt;
    if (message.finished) finished = message.finished;
    for (const part of message.parts) {
      if (part.type === 'text') finalKey = partId(message.id, part.key);
    }
  }
  let hasProcess = false;
  let actions = 0;
  const paths = new Set<string>();
  let unnamed = 0;
  const changes = { files: 0, added: 0, removed: 0 };
  for (const [index, message] of messages.entries()) {
    // 回合中途插进来的后台进程通知与别的会话发来的消息算过程（turn-view.tsx 随过程收起）；开启回合的那条不算。
    if (message.role === 'user' && (index > 0 || message.steered) && foldsAsProcess(message)) {
      hasProcess = true;
    }
    if (message.role !== 'assistant') continue;
    for (const part of visibleParts(message.parts, hasSubagents)) {
      if (partId(message.id, part.key) === finalKey || alwaysShown(part)) continue;
      hasProcess = true;
      if (part.type !== 'tool') continue;
      actions++;
      if (toolLifecycle(part, turnActive) !== 'completed') continue;
      const stats = editStats(part);
      if (!stats) continue;
      if (part.display.paths?.length) for (const path of part.display.paths) paths.add(path);
      else unnamed += 1;
      changes.added += stats.added;
      changes.removed += stats.removed;
    }
  }
  changes.files = paths.size + unnamed;
  const showHeader = finished !== undefined && (finished.outcome !== 'completed' || hasProcess);
  return {
    ...(finished && { finished }),
    ...(startedAt !== undefined && { startedAt }),
    ...(finalKey !== undefined && { finalKey }),
    hasProcess,
    actions,
    showHeader,
    defaultFolded: finished?.outcome === 'completed' && hasProcess,
    changes,
  };
}

/**
 * 回答下面“复制”复制的文字：`finalKey` 那一段正文，收起时留下的就是它。之前的旁白（“我先运行…”）收在过程里，不算；
 * 回答在更早的一段（插话之后那段没有正文）时同样找得到。
 */
export function finalAnswer(messages: readonly ChatMessage[], fold: TurnFold): string {
  if (fold.finalKey === undefined) return '';
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if (part.type === 'text' && partId(message.id, part.key) === fold.finalKey) {
        return part.text.trim();
      }
    }
  }
  return '';
}

/** 收起时留在助手消息里的部件：最后一段正文与 `alwaysShown` 的那些。 */
function keptInFold(messageId: string, part: ChatPart, fold: TurnFold): boolean {
  return partId(messageId, part.key) === fold.finalKey || alwaysShown(part);
}

/** 收起时一条消息里留下的部件：最后一段正文与错误。用户消息与插话整条留下。 */
export function foldedParts(message: ChatMessage, fold: TurnFold): readonly ChatPart[] {
  if (message.role !== 'assistant') return message.parts;
  return message.parts.filter((part) => keptInFold(message.id, part, fold));
}

/**
 * 交给用户的文件（0.40.0）排到回答后面（照 Codex）：回合结束后，同一条消息里在最后一段正文之前的文件卡片挪到这段正文
 * 之后，彼此顺序不变。进行中的回合不挪（正文还在变，卡片会跳）；回答不在这条消息里时原样返回。
 */
export function filesAfterAnswer<T extends ChatPart>(
  messageId: string,
  parts: readonly T[],
  fold: TurnFold,
): readonly T[] {
  if (!fold.finished) return parts;
  const answer = parts.findIndex((part) => partId(messageId, part.key) === fold.finalKey);
  if (answer < 0) return parts;
  const before = parts.slice(0, answer);
  const files = before.filter((part) => part.type === 'files');
  if (files.length === 0) return parts;
  return [
    ...before.filter((part) => part.type !== 'files'),
    parts[answer] as T,
    ...files,
    ...parts.slice(answer + 1),
  ];
}

/** 助手消息的一项（`groupWork` 的结果）与它收起时留不留下（`kept`）。 */
export interface FoldItem {
  item: StreamItem;
  kept: boolean;
}

/**
 * 助手消息的各项按收起时留不留标好（`parts` 是这条消息要显示的部件，已按 `visibleParts` 筛过）。回合视图逐项包一层
 * Collapse，进行中与结束后是同一棵树：结束时只是过程那几项收起，留下的回答不重新挂载（高亮、图表、选区都不丢）。留下的
 * 部件不是思考、工具或子智能体，本来就断开工作组：工作组与子智能体行总是过程，其余按 `keptInFold`。
 */
export function foldItems(
  messageId: string,
  parts: readonly ChatPart[],
  fold: TurnFold,
): FoldItem[] {
  return groupWork(parts).map((item) => ({
    item,
    kept: item.kind === 'part' && keptInFold(messageId, item.part, fold),
  }));
}

/**
 * 回合最后一条消息画出来的最后一项（进行中时决定末尾要不要另起“正在思考”那一行）。与消息里画的一样不算清单：清单统一画在
 * 回合末尾，刚更新完清单时最后一项仍是前面的工作组，由它显示当前动作，不再另起一行。
 */
export function turnTail(
  last: ChatMessage | undefined,
  hasSubagents: boolean,
): StreamItem | undefined {
  if (last?.role !== 'assistant') return undefined;
  const parts = visibleParts(last.parts, hasSubagents).filter((part) => part.type !== 'todo');
  return groupWork(parts).at(-1);
}

/** 回合那一行的文字：“已处理 2 分 31 秒”“出错 · 12 秒”“已停止 · 3 秒”“已中断 · 1 分 2 秒”。 */
export function turnHeaderText(finished: { outcome: TurnOutcome; durationMs: number }): string {
  return t(`turn.header.${finished.outcome}`, { duration: formatDuration(finished.durationMs) });
}

/**
 * 最后一个回合之后的第一次接力（0.25.0）：那个回合跑在它的 `fromProviderId` / `fromModelId` 上，之后会话换了来源。最后一个回合
 * 之后没换过来源时 `undefined`。Host 不让编辑接力之前的回合，额度用完的卡片据此知道碰到上限的是哪个模型。
 */
export function handoffAfterLastTurn(transcript: {
  messages: readonly ChatMessage[];
}): Extract<SessionNotice, { kind: 'handoff' }> | undefined {
  // 倒着找到最后一个回合为止：越往前越早，最早那次的 `from` 才是那个回合用的。
  let earliest: Extract<SessionNotice, { kind: 'handoff' }> | undefined;
  for (let i = transcript.messages.length - 1; i >= 0; i--) {
    const message = transcript.messages[i];
    if (message === undefined) continue;
    if (message.role !== 'system') break;
    for (let j = message.parts.length - 1; j >= 0; j--) {
      const part = message.parts[j];
      if (part?.type === 'notice' && part.notice.kind === 'handoff') earliest = part.notice;
    }
  }
  return earliest;
}

/** 会话最后一个回合（0.38.0，编辑最后一条用户消息）：最后一条用户或助手消息所在的回合；没有回合时 `undefined`。 */
export function lastTurnId(transcript: { messages: readonly ChatMessage[] }): TurnId | undefined {
  for (let i = transcript.messages.length - 1; i >= 0; i--) {
    const message = transcript.messages[i];
    if (message !== undefined && message.role !== 'system') return message.turnId;
  }
  return undefined;
}
