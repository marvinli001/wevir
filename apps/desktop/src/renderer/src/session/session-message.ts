import type { MethodParams, Session, SessionId } from '@wevir/protocol';
import type { RouteTarget } from '@/data/workbench-model';
import { sessionHrefId } from './session-link-model';

function ordinary(session: Session) {
  return (
    !session.parentSessionId &&
    !session.side &&
    !session.archivedAt &&
    !session.readOnly &&
    !session.opinionOf &&
    !session.automation &&
    !session.channel
  );
}

export function messagePair(route: RouteTarget | undefined, targetId: SessionId) {
  if (route?.kind !== 'session' || route.entry.workspace.kind !== undefined) return;
  const source = route.session;
  const target = route.entry.sessions.find((session) => session.id === targetId);
  if (
    !target ||
    target.id === source.id ||
    !ordinary(source) ||
    !ordinary(target) ||
    target.state === 'closed' ||
    target.state === 'error'
  )
    return;
  return { source, target };
}

// Host 在排队和投影时原样保留幂等键。来源只作导航，不写进正文，也不用 Agent 间的 from。
export function messageSourceId(clientMessageId: string | undefined): SessionId | undefined {
  const match = clientMessageId && /^wevir:from:([^:]+):[0-9a-f-]{36}$/.exec(clientMessageId);
  return match ? sessionHrefId(`#${match[1]}`) : undefined;
}

type Send = MethodParams<'session.send'>;

export function sessionMessage(
  source: SessionId,
  target: SessionId,
  text: string,
  queue: boolean,
  mode: 'plan' | undefined,
  previous?: Send,
): Send {
  const part = previous?.content[0];
  const retry =
    previous?.sessionId === target &&
    messageSourceId(previous.clientMessageId) === source &&
    part?.type === 'text' &&
    part.text === text &&
    previous.collaborationMode === mode;
  return {
    sessionId: target,
    content: [{ type: 'text', text }],
    clientMessageId: retry
      ? previous.clientMessageId
      : `wevir:from:${source}:${crypto.randomUUID()}`,
    ...(queue && { delivery: 'queue' }),
    ...(mode && { collaborationMode: mode }),
  };
}
