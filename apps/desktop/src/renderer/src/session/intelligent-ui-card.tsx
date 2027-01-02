import type { ChatPartOf } from '@wevir/client-sdk';
import { PanelsTopLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ErrorNote } from '@/components/error-note';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { describe } from '@/host/host-connection';
import { t } from '@/i18n';
import { platformApi } from '@/platform/platform';
import { readUiEvent, type UiRequest, uiDocument, uiTheme } from './intelligent-ui';
import { useMessageActions } from './message-actions';

function reply(target: Window, id: UiRequest['id'], accepted: boolean) {
  target.postMessage(
    {
      jsonrpc: '2.0',
      id,
      ...(accepted ? { result: {} } : { error: { code: -32000, message: 'Request denied' } }),
    },
    '*',
  );
}

function UiConfirmation({ request, finish }: { request: UiRequest; finish(ok: boolean): void }) {
  const { ui } = useMessageActions();
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const link = request.method === 'ui/open-link';
  const blocked = link
    ? undefined
    : !ui
      ? t('session.readOnlyComposer')
      : ui.busy
        ? t('session.busy')
        : undefined;
  const confirm = async () => {
    if (busy || blocked) return;
    setBusy(true);
    try {
      if (link) await platformApi().openExternal(request.url);
      else if (ui) await ui.send(request.text);
      finish(true);
    } catch (reason) {
      setBusy(false);
      setError(describe(reason));
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && finish(false)}>
      <DialogContent initialFocus={cancel} className="sm:max-w-md" showCloseButton={false}>
        <DialogTitle>{t(link ? 'approval.title.openLink' : 'session.sendMessage')}</DialogTitle>
        <div className="max-h-60 overflow-auto whitespace-pre-wrap break-words text-sm">
          {link ? request.url : request.text}
        </div>
        {(blocked || error) && <ErrorNote>{blocked ?? error}</ErrorNote>}
        <DialogFooter>
          <Button ref={cancel} variant="outline" onClick={() => finish(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!!blocked} loading={busy} onClick={confirm} data-confirm>
            {t(link ? 'browser.openExternal' : 'session.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function IntelligentUiCard({ part }: { part: ChatPartOf<'ui'> }) {
  const card = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState<UiRequest>();
  const preview = platformApi().previewHtml;
  useEffect(() => {
    if (!card.current || !preview) return;
    let disposed = false;
    let timeout: number | undefined;
    // 预览地址只有 30 秒有效，历史卡片接近视口才申请。
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void preview(uiDocument(part.html, uiTheme())).then(
          (url) => {
            if (disposed) return;
            setSrc(url);
            timeout = window.setTimeout(() => setFailed(true), 10_000);
          },
          () => !disposed && setFailed(true),
        );
      },
      { rootMargin: '300px' },
    );
    observer.observe(card.current);

    const onMessage = (event: MessageEvent) => {
      const iframe = frame.current;
      if (
        !iframe?.contentWindow ||
        event.source !== iframe.contentWindow ||
        event.origin !== 'null'
      )
        return;
      const request = readUiEvent(event.data);
      if (!request) return;
      if ('height' in request) {
        window.clearTimeout(timeout);
        iframe.style.height = `${request.height}px`;
        return;
      }
      if (document.activeElement !== iframe || !navigator.userActivation?.isActive) {
        reply(iframe.contentWindow, request.id, false);
        return;
      }
      setPending((current) => current ?? request);
    };
    window.addEventListener('message', onMessage);
    const theme = new MutationObserver(() => updateTheme(frame.current));
    theme.observe(document.documentElement, { attributeFilter: ['style', 'data-theme', 'lang'] });
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
      theme.disconnect();
      observer.disconnect();
    };
  }, [preview, part.html]);

  return (
    <section
      ref={card}
      aria-label={part.title}
      className="my-2 min-w-0 overflow-hidden rounded-lg border border-border bg-card"
    >
      <div className="flex items-center gap-2 border-border border-b px-3 py-2 text-sm font-medium">
        <PanelsTopLeft className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate" title={part.title}>
          {part.title}
        </span>
      </div>
      {!preview || failed ? (
        <ErrorNote className="p-3 text-sm">{t('files.unavailable')}</ErrorNote>
      ) : src ? (
        <iframe
          ref={frame}
          title={part.title}
          className="block w-full border-0"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          src={src}
          onLoad={(event) => updateTheme(event.currentTarget)}
        />
      ) : (
        <div className="p-3 text-sm text-muted-foreground">{t('common.loading')}</div>
      )}
      {pending && (
        <UiConfirmation
          request={pending}
          finish={(ok) => {
            if (frame.current?.contentWindow) reply(frame.current.contentWindow, pending.id, ok);
            setPending(undefined);
          }}
        />
      )}
    </section>
  );
}

function updateTheme(frame: HTMLIFrameElement | null) {
  frame?.contentWindow?.postMessage(
    { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: uiTheme() },
    '*',
  );
}
