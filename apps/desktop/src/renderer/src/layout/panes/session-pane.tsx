import type { Session, SessionId } from '@wevir/protocol';
import { ListPlus, MessagesSquare } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import type { TranscriptState } from '@/data/transcript-store';
import { useTranscript, useTranscriptSelector } from '@/data/workbench-data';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { insertQuote } from '@/session/composer';
import { contextMergePair } from '@/session/context-merge';
import { ContextMergeDialog } from '@/session/context-merge-dialog';
import { SessionView } from '@/session/session-view';
import { sideReturnText } from '@/session/side-session';
import { PaneHeaderPortal } from '../pane-header';
import type { PaneContext } from '../pane-registry';
import type { PaneTab } from '../pane-state';

/** 并排会话与支线共用窗格。支线不在左栏列表里，经 `session.get` 读会话，标题与消息跟随事件流。 */
export function SessionPane({ tab, context }: { tab: PaneTab; context: PaneContext }) {
  const { client } = useHostConnection();
  const sessionId = tab.params?.sessionId as SessionId | undefined;
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!client || !sessionId) return;
    let stopped = false;
    client
      .request('session.get', { sessionId })
      .then((snapshot) => {
        if (!stopped) setSession(snapshot.session);
      })
      .catch((reason: unknown) => {
        if (!stopped) setError(describe(reason));
      });
    return () => {
      stopped = true;
    };
  }, [client, sessionId]);

  if (error) return <Note>{t('side.missing', { error })}</Note>;
  if (!session) return <Note>{t('side.loading')}</Note>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {session.side && session.forkedFrom && <ReturnToMain session={session} />}
      {!session.side && (
        <MergeContext key={context.sessionId} session={session} context={context} />
      )}
      <div className="min-h-0 flex-1">
        <SessionView session={session} variant="pane" />
      </div>
    </div>
  );
}

function mergeAccess(state: TranscriptState | undefined) {
  if (state?.error) return 'mergeContext.unavailable';
  if (!state?.caughtUp) return 'common.loading';
  return state.transcript.readOnly ? 'session.readOnlyComposer' : undefined;
}

function MergeContext({ session, context }: { session: Session; context: PaneContext }) {
  const { client, view } = useHostConnection();
  const [open, setOpen] = useState(false);
  const pair = contextMergePair(session, context);
  const sourceIssue = useTranscriptSelector(session.id, mergeAccess);
  const targetIssue = useTranscriptSelector(
    'target' in pair ? pair.target.id : undefined,
    mergeAccess,
  );
  const disabled =
    'disabled' in pair
      ? pair.disabled
      : view.status !== 'connected' || !client?.can('session.read') || !client.can('session.write')
        ? 'mergeContext.unavailable'
        : (sourceIssue ?? targetIssue);
  const label = t('mergeContext.title');
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  return (
    <>
      <PaneHeaderPortal slot="actions">
        <IconButton
          size="icon-xs"
          tooltipSide="bottom"
          label={disabled ? `${label} · ${t(disabled)}` : label}
          data-action="merge-context"
          disabled={!!disabled}
          onClick={() => setOpen(true)}
        >
          <ListPlus />
        </IconButton>
      </PaneHeaderPortal>
      {open && !disabled && 'target' in pair && (
        <ContextMergeDialog {...pair} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
      <MessagesSquare aria-hidden className="size-6 stroke-[1.5] text-muted-foreground" />
      <p className="max-w-64 text-sm text-muted-foreground">{children}</p>
    </div>
  );
}

function ReturnToMain({ session }: { session: Session }) {
  const transcript = useTranscript(session.id)?.transcript;
  const [returned, setReturned] = useState<string>();
  const text = transcript && sideReturnText(transcript);
  return (
    <div className="flex justify-end border-b border-border px-3 py-1">
      <Button
        variant="ghost"
        size="sm"
        disabled={!text || returned === text}
        data-action="return-side"
        onClick={() => {
          if (!text || !session.forkedFrom) return;
          insertQuote(session.forkedFrom.sessionId, text);
          setReturned(text);
        }}
      >
        {t(returned === text && text ? 'side.returned' : 'side.return')}
      </Button>
    </div>
  );
}
