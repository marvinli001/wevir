import type {
  MessageFrom,
  PendingDelivery,
  PendingMessage,
  SessionState,
  TurnId,
} from '@wevir/protocol';
import { t } from '@/i18n';
import { IS_MAC } from '@/lib/shortcuts';
import { isActiveTurn } from './turn-model';

// 回合进行中发消息（R11，domain-model §3.3.2、§4.6）的纯逻辑：待发区的分组、说法与输入框的按键。

export interface PendingGroups {
  /** 交给模型、等这一步结束插进本回合的插话：不能再改。 */
  steer: PendingMessage[];
  /** 回合结束后发出的排队消息。 */
  queue: PendingMessage[];
  /** 回合没有正常结束而暂停的，等用户继续发送。 */
  held: PendingMessage[];
  /**
   * 别的会话的 agent 发来的消息、回报，和后台进程的通知（`from` 不是空的）：不是用户写的，不能改，也不算用户的排队消息，
   * 单独成组、只显示一行说明。回合没有正常结束而暂停的仍在 `held` 里（那里有“继续发送”）。
   */
  notices: PendingMessage[];
}

/** 按 Codex 终端界面的三段分组（`bottom_pane/pending_input_preview.rs`），组内按加入的先后。 */
export function groupPending(pending: readonly PendingMessage[]): PendingGroups {
  const groups: PendingGroups = { steer: [], queue: [], held: [], notices: [] };
  for (const message of pending) {
    if (message.status === 'held') groups.held.push(message);
    else if (message.status === 'waiting') {
      // 选择结果已在原问题显示。暂停时仍要保留上面的“继续发送”入口。
      if (message.from?.question !== undefined) continue;
      if (message.from !== undefined) groups.notices.push(message);
      else (message.delivery === 'steer' ? groups.steer : groups.queue).push(message);
    }
  }
  return groups;
}

/** 后台进程的通知（0.47.0）的一行说明：退出（带退出码或信号）或输出匹配。 */
export function processNoticeLabel(process: NonNullable<MessageFrom['process']>): string {
  if (process.event !== 'exit') return t('transcript.processMatched', { name: process.name });
  if (process.signal !== undefined) {
    return t('transcript.processStopped', { name: process.name, signal: process.signal });
  }
  return t('transcript.processExited', {
    name: process.name,
    code: String(process.exitCode ?? '?'),
  });
}

/** 别的会话或 Host 发来的消息的一行说明；`title` 是发来的会话的标题。 */
export function noticeLabel(from: MessageFrom, title: string): string {
  if (from.process !== undefined) return processNoticeLabel(from.process);
  return t(from.kind === 'report' ? 'transcript.reportFrom' : 'transcript.fromSession', { title });
}

/**
 * 插话画在消息流里进行中的回合末尾（transcript-view.tsx），待发区不再列：有进行中的回合时为 true。没有时（理应不会，插话只在
 * 回合进行中才有）仍列在待发区，免得看不见。
 */
export function steersInline(transcript: {
  activeTurnId: TurnId | undefined;
  state: SessionState | undefined;
}): boolean {
  return transcript.activeTurnId !== undefined && isActiveTurn(transcript.activeTurnId, transcript);
}

export function otherDelivery(delivery: PendingDelivery): PendingDelivery {
  return delivery === 'steer' ? 'queue' : 'steer';
}

/** 回合进行中、能插话的状态（正在取消时插话也会转为排队）。 */
export function canSteerNow(state: SessionState | undefined): boolean {
  return state === 'running' || state === 'awaiting_approval';
}

/** “已转为排队”的说明；没有转过时为 undefined。 */
export function fallbackNote(message: PendingMessage): string | undefined {
  const reason = message.fallback?.reason;
  if (reason === undefined) return undefined;
  return t(`pending.fallback.${reason}`);
}

export function pendingText(message: PendingMessage): string {
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

/** 待发消息带的图片张数（0.28.0）。 */
export function pendingImageCount(message: PendingMessage): number {
  return message.content.filter((part) => part.type === 'image').length;
}

/** 输入框里一次按键要做的事（只看与发送有关的键）。 */
export type ComposerKeyAction = 'send' | 'send-other' | 'toggle-plan' | 'none';

export interface ComposerKey {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** 输入法合成中（含 Safari 合成结束时 keyCode 229）。 */
  composing: boolean;
}

/**
 * Enter 按默认方式发送（空闲时就是发送，回合进行中按“回合进行中按回车”的设置），Shift+Enter 换行；回合进行中、有内容时
 * Tab 用另一种方式发送（照 Codex：回车插话、Tab 排队，维护者 2026-10-14 定），其余时候 Tab 照常移动焦点。U35 起可以设成
 * ⌘ / Ctrl + Enter 发送（`sendShortcut: 'mod-enter'`），这时单按 Enter 换行。0.36.0 起有计划模式时（`planToggle`）Shift+Tab 开关它
 * （照 Codex）。
 */
export function composerKeyAction(
  key: ComposerKey,
  context: {
    busy: boolean;
    pendingEnabled: boolean;
    hasText: boolean;
    sendShortcut?: 'enter' | 'mod-enter';
    /** 能开关计划模式（0.36.0）。 */
    planToggle?: boolean;
  },
  mac = IS_MAC,
): ComposerKeyAction {
  if (key.composing) return 'none';
  if (
    key.key === 'Tab' &&
    key.shiftKey &&
    !key.altKey &&
    !key.ctrlKey &&
    !key.metaKey &&
    context.planToggle === true
  ) {
    return 'toggle-plan';
  }
  if (key.key === 'Enter' && !key.shiftKey && !key.altKey) {
    const mod = mac ? key.metaKey && !key.ctrlKey : key.ctrlKey && !key.metaKey;
    if (mod || (context.sendShortcut !== 'mod-enter' && !key.ctrlKey && !key.metaKey))
      return 'send';
  }
  const plain = !key.shiftKey && !key.altKey && !key.ctrlKey && !key.metaKey;
  if (key.key === 'Tab' && plain && context.busy && context.pendingEnabled && context.hasText) {
    return 'send-other';
  }
  return 'none';
}
