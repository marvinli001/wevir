import { t } from '@/i18n';
import { SessionLink } from './session-link';
import { messageSourceId } from './session-message';

export function SessionMessageSource({ clientMessageId }: { clientMessageId: string | undefined }) {
  const id = messageSourceId(clientMessageId);
  if (!id) return null;
  return (
    <p className="flex max-w-full min-w-0 items-baseline gap-1 text-xs text-muted-foreground">
      <span className="shrink-0">{t('session.sendFrom')}</span>
      <SessionLink sessionId={id} className="min-w-0 truncate" fallback={id} />
    </p>
  );
}
