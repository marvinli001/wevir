import type { Session, SessionId, WorkspaceEntry } from '@wevir/protocol';
import { t } from '@/i18n';
import { mentionText } from './composer-trigger';
import { sessionHrefId } from './session-link-model';

type MentionSession = Pick<Session, 'id' | 'title' | 'archivedAt' | 'parentSessionId' | 'side'>;
type Mention = WorkspaceEntry | { kind: 'session'; id: SessionId; label: string };

export function canMentionSession(session: MentionSession, current: SessionId | undefined) {
  return (
    session.id !== current &&
    session.archivedAt === undefined &&
    session.parentSessionId === undefined &&
    !session.side
  );
}

/** 工作台已按最近活动排序。会话先列，异步到达的文件不挤走当前选项。 */
export function mentionMatches(
  sessions: readonly MentionSession[],
  current: SessionId | undefined,
  query: string,
  files: readonly WorkspaceEntry[],
): Mention[] {
  const term = query.toLowerCase();
  const limit = term ? 6 : 3;
  const exact: Mention[] = [];
  const matches: Mention[] = [];
  for (const session of sessions) {
    if (!canMentionSession(session, current)) continue;
    const label = session.title.replace(/\s+/g, ' ').trim() || t('session.untitled');
    const title = label.toLowerCase();
    const id = session.id.toLowerCase();
    const byId =
      (term.startsWith('ses_') && id.startsWith(term)) || (term.length >= 4 && id.endsWith(term));
    if (!byId && !title.includes(term)) continue;
    const group = byId || title === term ? exact : matches;
    if (group.length < limit) group.push({ kind: 'session', id: session.id, label });
    if (exact.length === limit || (!term && matches.length === limit)) break;
  }
  return [...exact, ...matches.slice(0, limit - exact.length), ...files];
}

export function mentionReplacement(entry: Mention): string {
  if (entry.kind !== 'session') return mentionText(entry.path);
  const title = entry.label.replace(/[\\[\]`*_~<>]/g, '\\$&');
  return `[${title}](wevir://session/${entry.id})`;
}

/** 用户气泡保持纯文本，只识别输入框生成的会话引用。 */
export function sessionMentions(text: string) {
  const parts: (string | { id: SessionId; start: number; raw: string })[] = [];
  let offset = 0;
  for (const match of text.matchAll(/\[(?:\\.|[^[\]\\\r\n])+\]\((wevir:\/\/session\/\w+)\)/g)) {
    const id = sessionHrefId(match[1] ?? '');
    if (!id) continue;
    if (match.index > offset) parts.push(text.slice(offset, match.index));
    parts.push({ id, start: match.index, raw: match[0] });
    offset = match.index + match[0].length;
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}
