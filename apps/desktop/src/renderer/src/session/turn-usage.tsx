import type { SessionId, UsageRecord } from '@wevir/protocol';
import { Gauge } from 'lucide-react';
import { useState } from 'react';
import { ErrorNote } from '@/components/error-note';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { useTranscriptSessionId } from './fold-state';

export function TurnUsage({ turnId, start }: { turnId: string; start: string | undefined }) {
  const { client } = useHostConnection();
  const sessionId = useTranscriptSessionId() as SessionId;
  const [records, setRecords] = useState<UsageRecord[]>();
  const [error, setError] = useState<string>();
  async function load() {
    if (!client || !sessionId) return;
    setError(undefined);
    const from = start ? Date.parse(start) : 0;
    const to = Date.now() + 1;
    const rows: UsageRecord[] = [];
    let offset = 0;
    for (;;) {
      const page = await client.request('usage.records', {
        from,
        to,
        offset,
        filter: { sessionId },
      });
      rows.push(...page.records.filter((r) => r.turnId === turnId));
      offset += page.records.length;
      if (!page.records.length || offset >= page.total) break;
    }
    setRecords(rows);
  }
  const sum = (read: (r: UsageRecord) => number) => records?.reduce((v, r) => v + read(r), 0) ?? 0;
  const hit = sum((r) => r.tokens.cacheRead);
  const input = hit + sum((r) => r.tokens.input + r.tokens.cacheWrite);
  const ms = sum((r) => r.durationMs ?? 0);
  const times =
    records?.flatMap((r) => (r.firstTokenMs === undefined ? [] : [r.firstTokenMs])) ?? [];
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) void load().catch((reason) => setError(describe(reason)));
      }}
    >
      <PopoverTrigger
        aria-label={t('usage.cost')}
        className="rounded p-1 text-muted-foreground hover:bg-muted"
      >
        <Gauge className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent className="w-auto space-y-1 p-3 text-xs tabular-nums">
        {error ? (
          <ErrorNote>{error}</ErrorNote>
        ) : !records ? (
          '…'
        ) : !records.length ? (
          '—'
        ) : (
          <>
            <p>
              ↑ {input.toLocaleString()} · ↓ {sum((r) => r.tokens.output).toLocaleString()}
            </p>
            {!!input && (
              <p>
                {t('usage.cacheHitRate')} · {Math.round((hit / input) * 100)}%
              </p>
            )}
            {!!times.length && (
              <p>TTFT · {Math.round(times.reduce((a, b) => a + b, 0) / times.length)} ms</p>
            )}
            {!!ms && (
              <p>
                {((sum((r) => (r.durationMs ? r.tokens.output : 0)) * 1000) / ms).toFixed(1)} tok/s
              </p>
            )}
            {records.every((r) => r.cost) && (
              <p>
                {t('usage.cost')} · USD {sum((r) => r.cost?.total ?? 0).toFixed(4)}
              </p>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
