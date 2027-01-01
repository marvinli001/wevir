import { MESSAGE_TEXT_MAX_LENGTH, type Session, type SessionId } from '@wevir/protocol';
import { type FormEvent, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { ErrorNote } from '@/components/error-note';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useRouteTarget, useWorkbenchProviders } from '@/data/workbench-data';
import { useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { createStore } from '@/lib/store';
import { PERMISSION_META } from './permission-picker';
import { usePlanControl } from './plan-mode';
import { messagePair, sessionMessage } from './session-message';
import { sendError } from './start-session';

interface MessageRequest {
  hostId: string;
  source: Session;
  target: Session;
}

const request = createStore<MessageRequest | undefined>(undefined);

export function useSendToSession(targetId: SessionId) {
  const { workspaceId, sessionId } = useParams();
  const pair = messagePair(useRouteTarget(workspaceId, sessionId), targetId);
  const { view, client } = useHostConnection();
  if (!pair || view.status !== 'connected' || !client?.can('session.write')) return;
  return () => request.set({ ...pair, hostId: view.hello.hostId });
}

export function SessionMessageDialog() {
  const current = request.use();
  return current && <MessageForm current={current} />;
}

function MessageForm({ current }: { current: MessageRequest }) {
  const { workspaceId, sessionId } = useParams();
  const pair = messagePair(useRouteTarget(workspaceId, sessionId), current.target.id);
  const { view, client } = useHostConnection();
  const source = pair?.source.id === current.source.id ? pair.source : current.source;
  const target = pair?.target ?? current.target;
  const name = (session: Session) => {
    const title = session.title || t('session.untitled');
    return source.title === target.title ? `${session.id.slice(-6)} · ${title}` : title;
  };
  const plan = usePlanControl(
    target.id,
    useWorkbenchProviders() ?? [],
    target.providerId,
    target.collaborationMode === 'plan',
  );
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const attempt = useRef<ReturnType<typeof sessionMessage>>(undefined);
  const queue = client?.supports('pending_messages') === true;
  const waiting = target.state !== 'idle';
  const blocked =
    view.status !== 'connected' || !client
      ? t('settings.noHost')
      : !client.can('session.write')
        ? t('rpcError.DEVICE_FORBIDDEN')
        : view.hello.hostId !== current.hostId || pair?.source.id !== current.source.id
          ? t('rpcError.INVALID_STATE')
          : waiting && !queue
            ? t('session.busy')
            : undefined;
  const close = () => request.set(undefined);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!client || blocked || busy || !text.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      attempt.current = sessionMessage(
        source.id,
        target.id,
        text,
        queue,
        plan.mode,
        attempt.current,
      );
      await client.request('session.send', attempt.current);
      close();
    } catch (reason) {
      setError(sendError(reason));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <form className="contents" onSubmit={submit}>
          <DialogTitle>{t('session.sendMessage')}</DialogTitle>
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5">
            <dt className="text-muted-foreground">{t('session.sendFrom')}</dt>
            <dd className="truncate" title={source.title || source.id}>
              {name(source)}
            </dd>
            <dt className="text-muted-foreground">{t('session.sendTo')}</dt>
            <dd className="truncate font-medium" title={target.title || target.id}>
              {name(target)}
            </dd>
          </dl>
          <Textarea
            autoFocus
            aria-label={t('session.sendMessage')}
            className="max-h-60 min-h-24"
            maxLength={MESSAGE_TEXT_MAX_LENGTH}
            value={text}
            disabled={busy}
            onChange={(event) => {
              setText(event.target.value);
              setError(undefined);
            }}
          />
          {(blocked || error) && <ErrorNote>{blocked ?? error}</ErrorNote>}
          <DialogFooter>
            <span className="mr-auto self-center text-xs text-muted-foreground">
              {t(PERMISSION_META[target.permissionMode ?? 'on_request'].label)}
              {plan.active && ` · ${t('command.plan')}`}
            </span>
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || !!blocked || !text.trim()} data-confirm>
              {t(waiting && queue ? 'session.sendQueue' : 'session.send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
