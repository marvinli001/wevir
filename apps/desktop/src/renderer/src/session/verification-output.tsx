// 一条验证记录的完整输出（0.65.0，`verification.output`）：对话框里分页读，读到的接在后面，“加载更多”读下一页。

import type { SessionId, VerificationRun } from '@wevir/protocol';
import { cn } from 'cn';
import { useEffect, useState } from 'react';
import { ErrorNote } from '@/components/error-note';
import { StatusDot, type StatusTone } from '@/components/status-dot';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { useTranscriptSessionId } from './fold-state';
import { formatDuration } from './format';
import {
  isQueued,
  RUN_LABELS,
  reasonLabel,
  type TurnChecks,
  testCount,
} from './verification-model';

const RUN_TONES: Record<VerificationRun['status'], StatusTone> = {
  not_run: 'neutral',
  running: 'accent',
  passed: 'success',
  failed: 'danger',
  timed_out: 'danger',
  cancelled: 'neutral',
  environment_unavailable: 'warning',
  stale: 'warning',
};

export function TurnVerification({ checks }: { checks: TurnChecks }) {
  const sessionId = useTranscriptSessionId() as SessionId;
  const { status, runs } = checks;
  const passed = runs.filter((run) => run.status === 'passed').length;
  return (
    <Popover>
      <PopoverTrigger
        className="flex min-h-6 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground tabular-nums hover:bg-muted focus-visible:focus-ring"
        data-turn-verification={status}
      >
        <StatusDot tone={status === 'unverified' ? 'neutral' : RUN_TONES[status]} />
        {t('rail.checks')}{' '}
        {status === 'unverified' ? t('verification.acceptance.unverified') : t(RUN_LABELS[status])}
        {status !== 'unverified' && status !== 'stale' && (
          <span>
            {passed}/{runs.length}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-h-[45vh] overflow-y-auto p-3 text-sm">
        <VerificationRuns runs={runs} sessionId={sessionId} />
      </PopoverContent>
    </Popover>
  );
}

export function VerificationRuns({
  sessionId,
  runs,
}: {
  sessionId: SessionId;
  runs: readonly VerificationRun[];
}) {
  const [viewing, setViewing] = useState<VerificationRun>();
  return (
    <>
      <ul className="space-y-0.5">
        {runs.map((run) => (
          <RunRow key={run.id} run={run} onOpen={() => setViewing(run)} />
        ))}
      </ul>
      {viewing && (
        <VerificationOutputDialog
          sessionId={sessionId}
          run={viewing}
          onClose={() => setViewing(undefined)}
        />
      )}
    </>
  );
}

function RunRow({ run, onOpen }: { run: VerificationRun; onOpen: () => void }) {
  const queued = isQueued(run);
  const count = testCount(run);
  const reason = reasonLabel(run.reason);
  const status = queued ? t('verification.status.queued') : t(RUN_LABELS[run.status]);
  const detail =
    count !== undefined && count.total > 0
      ? t('verification.tests', count)
      : run.durationMs !== undefined
        ? formatDuration(run.durationMs)
        : undefined;
  const hasOutput = run.output !== undefined && run.output.bytes > 0;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        disabled={!hasOutput}
        title={reason ? `${status} · ${t(reason)}` : status}
        data-run-status={run.status}
        className={cn(
          '-mx-1.5 flex h-7 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2.5 rounded-md px-1.5 text-left outline-none transition-colors focus-visible:focus-ring',
          hasOutput && 'hover:bg-muted',
        )}
      >
        <StatusDot
          tone={queued ? 'neutral' : RUN_TONES[run.status]}
          pulse={run.status === 'running' && !queued}
          label={status}
        />
        <span className="min-w-0 flex-1 truncate">{run.name}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {detail ?? status}
        </span>
      </button>
    </li>
  );
}

interface Page {
  text: string;
  next: number;
  more: boolean;
  dropped: boolean;
  outputAvailable?: boolean;
}

export function VerificationOutputDialog({
  sessionId,
  run,
  onClose,
}: {
  sessionId: SessionId;
  run: VerificationRun;
  onClose: () => void;
}) {
  const { client } = useHostConnection();
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const load = async (offset: number, previous?: Page) => {
    if (!client) return;
    setLoading(true);
    try {
      const result = await client.request('verification.output', {
        sessionId,
        runId: run.id,
        offset,
      });
      setPage({
        text: (previous?.text ?? '') + result.text,
        next: result.next,
        more: result.more,
        dropped: previous?.dropped ?? result.from > offset,
        outputAvailable: result.outputAvailable,
      });
    } catch (reason) {
      setError(t('verification.failed', { error: describe(reason) }));
    } finally {
      setLoading(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: 换记录时从头读。
  useEffect(() => {
    setPage(undefined);
    setError(undefined);
    void load(0);
  }, [client, sessionId, run.id]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl" data-testid="verification-output">
        <DialogHeader>
          <DialogTitle>{run.name}</DialogTitle>
          <DialogDescription>
            <span className="font-mono">{run.command}</span> · {t(RUN_LABELS[run.status])}
            {run.exitCode !== undefined && run.exitCode !== null && ` · exit ${run.exitCode}`}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <ErrorNote className="text-sm">{error}</ErrorNote>
        ) : page === undefined ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : (
          <div className="min-w-0 space-y-2">
            {page.dropped && (
              <p className="text-xs text-muted-foreground">{t('verification.output.dropped')}</p>
            )}
            <pre className="max-h-[60vh] overflow-auto rounded-lg bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-words">
              {page.text !== ''
                ? page.text
                : page.outputAvailable === false
                  ? t('verification.output.cleaned')
                  : t('verification.output.empty')}
            </pre>
            {page.more && (
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => void load(page.next, page)}
              >
                {t('verification.output.more')}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
