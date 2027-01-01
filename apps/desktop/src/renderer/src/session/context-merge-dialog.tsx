import type { Session, TurnId } from '@wevir/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ErrorNote } from '@/components/error-note';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranscript } from '@/data/workbench-data';
import { t } from '@/i18n';
import { usePanes } from '@/layout/pane-controller';
import { PRIMARY } from '@/layout/pane-state';
import { insertQuote } from './composer';
import { useComposerDraft } from './composer-drafts';
import { mergedTurnIds, mergePreview, mergeTurns } from './context-merge';
import { sideTitle } from './side-session';

export function ContextMergeDialog({
  source,
  target,
  onClose,
}: {
  source: Session;
  target: Session;
  onClose: () => void;
}) {
  const panes = usePanes();
  const inserted = useRef(false);
  const messages = useTranscript(source.id)?.transcript.messages;
  const destination = useTranscript(target.id)?.transcript;
  const { draft, store } = useComposerDraft(target.id);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void store.loaded.then(() => setLoaded(true));
  }, [store]);
  const turns = useMemo(() => mergeTurns(messages ?? []), [messages]);
  const merged = useMemo(
    () => destination && mergedTurnIds(draft, destination),
    [draft, destination],
  );
  const [selected, setSelected] = useState(() => new Set(turns.slice(-1).map((turn) => turn.id)));
  const [answersOnly, setAnswersOnly] = useState(false);
  const chosen = turns.filter((turn) => selected.has(turn.id) && !merged?.has(turn.id));
  const preview = loaded && merged ? mergePreview(source, chosen, draft, answersOnly) : undefined;
  const toggle = (id: TurnId, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
  };
  const insert = () => {
    if (!preview?.text || preview.issue || store.get().draft !== draft) return;
    inserted.current = true;
    insertQuote(target.id, preview.text);
    if (panes?.maximized) panes.toggleMaximize(panes.maximized);
    // 窄窗让外层浮层连同对话框一起卸载，避免浮层随后把焦点从输入框抢回去。
    if (panes?.plan.mode === 'overlay') panes.toggleAux();
    else onClose();
    panes?.focus(PRIMARY);
  };
  return (
    <Dialog open onOpenChange={(value) => !value && onClose()}>
      <DialogContent
        className="grid-cols-[minmax(0,1fr)] sm:max-w-2xl"
        data-testid="context-merge"
        finalFocus={() =>
          inserted.current
            ? document.querySelector<HTMLTextAreaElement>('main [data-composer] textarea:enabled')
            : true
        }
      >
        <DialogHeader>
          <DialogTitle>{t('mergeContext.title')}</DialogTitle>
          <DialogDescription className="grid min-w-0 gap-0.5">
            {[source, target].map((session) => (
              <span key={session.id} className="truncate" title={session.id}>
                {t(session === source ? 'mergeContext.source' : 'mergeContext.target')} ·{' '}
                {session.title || t('session.untitled')}
                {source.title === target.title && ` · ${session.id.slice(-8)}`}
              </span>
            ))}
          </DialogDescription>
        </DialogHeader>
        {turns.length === 0 ? (
          <p className="text-muted-foreground">{t('mergeContext.empty')}</p>
        ) : (
          <>
            <div className="max-h-[24dvh] min-w-0 overflow-y-auto">
              {turns.toReversed().map((turn) => {
                const added = merged?.has(turn.id);
                return (
                  <label
                    key={turn.id}
                    className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted"
                  >
                    <Checkbox
                      checked={!added && selected.has(turn.id)}
                      disabled={added}
                      onCheckedChange={(value) => toggle(turn.id, value)}
                    />
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t('changes.scope.turnN', { number: turn.number })}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {sideTitle(turn.question || turn.answer)}
                    </span>
                    {added && (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t('mergeContext.added')}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                {t('approval.preview')} · {chosen.length}/{turns.length}
              </span>
              {preview?.truncated && (
                <ErrorNote tone="warning">{t('sync.truncatedFile')}</ErrorNote>
              )}
              <label className="ml-auto flex items-center gap-2">
                <Checkbox size="sm" checked={answersOnly} onCheckedChange={setAnswersOnly} />
                {t('mergeContext.answersOnly')}
              </label>
            </div>
            {preview?.issue ? (
              <ErrorNote>{preview.issue}</ErrorNote>
            ) : preview?.quote ? (
              <pre
                // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动的正文需要键盘访问。
                tabIndex={0}
                className="h-[min(34dvh,14rem)] overflow-auto rounded-lg border bg-muted/40 px-3 py-2 text-xs break-words whitespace-pre-wrap outline-none focus-visible:focus-field"
              >
                {preview.quote}
              </pre>
            ) : null}
          </>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!preview?.text || !!preview.issue} onClick={insert}>
            {t('mergeContext.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
