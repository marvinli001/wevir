import type { ChatPartOf } from '@wevir/client-sdk';
import { cn } from 'cn';
import { ChevronRight } from 'lucide-react';
import { useContext } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '@/i18n';
import { paths } from '@/routes/paths';
import { RunClock } from './agent-status';
import { between, formatDuration } from './format';
import { SubagentAvatar } from './subagent-avatar';
import { markerText, subagentActivity, subagentTitle } from './subagent-model';
import { WorkspaceRoot } from './work-group';

export function SubagentRow({ parts }: { parts: readonly ChatPartOf<'subagent'>[] }) {
  return (
    <div className="my-2 flex flex-wrap items-center gap-2" data-subagent-row>
      {parts.map((part) => (
        <SubagentMarker key={part.key} part={part} />
      ))}
    </div>
  );
}

export function SubagentMarker({ part }: { part: ChatPartOf<'subagent'> }) {
  const { workspaceId, sessionId } = useParams();
  const { subagent, ended } = part;
  const running = ended === undefined && subagent.status === 'running';
  const waiting = running && subagent.pendingApprovals.length > 0;
  const root = useContext(WorkspaceRoot);
  const title = subagentTitle(subagent);
  const names = [...new Set([subagent.nickname, subagent.role])]
    .filter((name) => name && name !== title)
    .join(' · ');
  const activity = subagentActivity(subagent.currentActivity, root);
  const duration = ended && between(subagent.startedAt, subagent.endedAt);
  const className = cn(
    'inline-flex min-w-0 max-w-full items-center gap-2 border border-border bg-card text-sm text-soft-foreground',
    running ? 'flex-1 basis-72 rounded-xl px-3 py-2' : 'h-7 rounded-full pr-3 pl-1.5',
  );
  const content = (
    <>
      <SubagentAvatar
        sessionId={subagent.sessionId}
        status={ended ?? subagent.status}
        size={running ? 24 : 20}
        className="shrink-0"
      />
      {running ? (
        <>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate font-medium text-foreground">{title}</span>
              {names && (
                <span className="max-w-1/2 truncate text-xs text-muted-foreground">{names}</span>
              )}
            </span>
            <span className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">{activity.label}</span>
              {activity.target && (
                <span className="min-w-0 flex-1 truncate font-mono">{activity.target}</span>
              )}
            </span>
          </span>
          <span className="flex max-w-1/3 shrink-0 flex-col items-end gap-0.5 text-xs">
            <RunClock since={subagent.startedAt} className="text-muted-foreground" />
            {waiting && (
              <span className="max-w-full truncate rounded-md bg-muted px-1.5 font-medium text-foreground">
                {t('subagent.awaitingApproval')}
              </span>
            )}
          </span>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </>
      ) : (
        <>
          <span className="truncate">{markerText(subagent, ended)}</span>
          {duration !== undefined && (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatDuration(duration)}
            </span>
          )}
        </>
      )}
    </>
  );
  if (workspaceId === undefined || sessionId === undefined) {
    return <span className={className}>{content}</span>;
  }
  return (
    <Link
      to={paths.agent(workspaceId, sessionId, subagent.sessionId)}
      data-subagent-marker={ended ?? 'started'}
      className={cn(
        className,
        'outline-none hover:border-border-strong hover:text-foreground focus-visible:focus-field',
      )}
    >
      {content}
    </Link>
  );
}
