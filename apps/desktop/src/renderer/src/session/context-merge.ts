import type { ChatMessage, Transcript } from '@wevir/client-sdk';
import type { Session, TurnId } from '@wevir/protocol';
import { isChats } from '@/data/workbench-model';
import { type PlainMessageKey, t } from '@/i18n';
import type { PaneContext } from '@/layout/pane-registry';
import { type ComposerDraft, draftIssue } from './composer-drafts';
import { HISTORY_DIGEST_LIMIT } from './history-digest';
import { appendQuote } from './selection-model';
import { groupTurns } from './turn-model';

export function contextMergePair(
  session: Session,
  { entry, sessionId }: PaneContext,
): { source: Session; target: Session } | { disabled: PlainMessageKey } {
  const target = entry?.sessions.find((item) => item.id === sessionId);
  if (!entry || !target) return { disabled: 'mergeContext.noMain' };
  if (
    isChats(entry.workspace) ||
    session.workspaceId !== entry.workspace.id ||
    target.workspaceId !== entry.workspace.id
  ) {
    return { disabled: 'mergeContext.sameProject' };
  }
  const source = entry.sessions.find((item) => item.id === session.id);
  if (
    !source ||
    source.id === target.id ||
    [source, target].some(
      (item) =>
        item.side || item.parentSessionId || item.archivedAt || item.channel || item.subagent,
    )
  ) {
    return { disabled: 'mergeContext.unavailable' };
  }
  if (source.readOnly || target.readOnly) return { disabled: 'session.readOnlyComposer' };
  return { source, target };
}

export interface MergeTurn {
  id: TurnId;
  number: number;
  question: string;
  answer: string;
}

/** 只取用户自己输入的正文和完成时的最后一段回答。代发、审批附言与粘贴块可能包含日志。 */
export function mergeTurns(messages: readonly ChatMessage[]): MergeTurn[] {
  const turns: MergeTurn[] = [];
  let number = 0;
  for (const block of groupTurns(messages)) {
    if (block.kind !== 'turn') continue;
    number++;
    const reply = block.messages.findLast((message) => message.role === 'assistant');
    if (reply?.finished?.outcome !== 'completed') continue;
    const final = reply.parts.findLast((part) => part.type === 'text');
    if (final?.state === 'streaming') continue;
    const answer = final?.text.trim() || reply.wrapUp?.recap.trim();
    if (!answer) continue;
    const questions = block.messages.filter(
      (message) =>
        message.role === 'user' &&
        !message.from &&
        !message.fromParentAgent &&
        !message.command &&
        !message.trigger &&
        !message.declinedApproval,
    );
    if (!questions.length) continue;
    const question = questions
      .flatMap((message) =>
        message.parts.flatMap((part) => {
          if (part.type !== 'text' || part.state !== 'done') return [];
          if (!part.segments) return [part.text];
          return part.segments.flatMap((segment) => (segment.pasted ? [] : [segment.text]));
        }),
      )
      .join('\n\n')
      .trim();
    turns.push({ id: block.turnId, number, question, answer });
  }
  return turns;
}

/** 按引用里的回合 ID 去重，改名、切换语言或重开窗格后仍能识别。 */
export function mergedTurnIds(
  draft: ComposerDraft,
  target: Pick<Transcript, 'messages' | 'pendingMessages'>,
): Set<string> {
  const ids = new Set<string>();
  function collect(text: string) {
    for (const match of text.matchAll(/^> .+ · (trn_[A-Za-z0-9]+)$/gm)) {
      if (match[1]) ids.add(match[1]);
    }
  }
  collect(draft.text);
  for (const paste of draft.pastes) collect(paste.text);
  for (const message of target.messages) {
    if (message.role !== 'user') continue;
    ids.add(message.turnId);
    for (const part of message.parts) if (part.type === 'text') collect(part.text);
  }
  for (const message of target.pendingMessages) {
    for (const part of message.content) if (part.type === 'text') collect(part.text);
  }
  return ids;
}

export function mergePreview(
  source: Pick<Session, 'id' | 'title'>,
  turns: readonly MergeTurn[],
  draft: ComposerDraft,
  answersOnly: boolean,
) {
  if (!turns.length) return undefined;
  let truncated = false;
  function excerpt(text: string, limit: number) {
    if (text.length <= limit) return text;
    truncated = true;
    const half = limit / 2;
    const start = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, '');
    const end = text.slice(-half).replace(/^[\uDC00-\uDFFF]/, '');
    return `${start}…\n[${t('sync.truncatedFile')}]\n…${end}`;
  }
  const title = source.title.replace(/\s+/g, ' ').trim() || t('session.untitled');
  const blocks = [`${t('mergeContext.source')} · ${excerpt(title, 160)} #${source.id}`];
  let length = 0;
  for (const turn of turns) {
    const question = answersOnly ? '' : turn.question;
    const block = [
      `${t('changes.scope.turnN', { number: turn.number })} · ${turn.id}`,
      ...(question ? [t('history.user'), excerpt(question, 2000)] : []),
      t('history.assistant'),
      excerpt(turn.answer, 8000),
    ].join('\n');
    length += block.length;
    if (length > HISTORY_DIGEST_LIMIT) {
      return { issue: t('mergeContext.limit', { count: HISTORY_DIGEST_LIMIT }) };
    }
    blocks.push(block);
  }
  const text = blocks.join('\n\n');
  const quote = appendQuote('', text)?.text ?? '';
  if (quote.length > HISTORY_DIGEST_LIMIT) {
    return { issue: t('mergeContext.limit', { count: HISTORY_DIGEST_LIMIT }) };
  }
  const next = appendQuote(draft.text, text);
  const issue = next && draftIssue({ ...draft, text: next.text });
  return { text, quote, issue, truncated };
}
