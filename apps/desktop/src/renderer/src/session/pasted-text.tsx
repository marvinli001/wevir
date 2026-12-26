import { citationOf } from './citation';
import { useTranscriptSessionId } from './fold-state';
// 粘贴的大段文字（0.90.0，规则在 composer-pastes.ts）的界面，照 Codex 桌面端：输入框上方附件条里的卡片（开头几个字与“粘贴的文本”），
// 消息上方的一行胶囊，点开看原文。附件条是一行，放不下时横向滚动，竖着的滚轮也能左右滑。

import { cn } from 'cn';
import { ScanText, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/i18n';
import { lineCount, pastePreview } from './composer-pastes';
import { CopyButton } from './copy-button';

/** 附件右上角的移除键（图片缩略图与粘贴卡片共用），照 Codex 一直显示。 */
export function RemoveAttachmentButton({
  label,
  name,
  onClick,
  action,
}: {
  label: string;
  name?: string | undefined;
  onClick: () => void;
  action: string;
}) {
  return (
    <Button
      size="icon-xs"
      type="button"
      onClick={onClick}
      aria-label={name ? `${label} · ${name}` : label}
      data-action={action}
      className="absolute -top-1.5 -right-1.5 rounded-full shadow-xs"
    >
      <X aria-hidden className="size-3" strokeWidth={2.5} />
    </Button>
  );
}

/**
 * 输入框上方的附件条：一行，放不下时横向滚动（不显示滚动条）；竖着的滚轮换成左右滑，新加的附件滚进视野。`count` 是附件个数。
 */
export function AttachmentStrip({ count, children }: { count: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 附件个数变化时重新挂监听并量一次渐隐。
  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const updateFade = () => {
      const left = strip.scrollLeft > 1;
      const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      setFade((current) =>
        current.left === left && current.right === right ? current : { left, right },
      );
    };
    updateFade();
    strip.addEventListener('scroll', updateFade, { passive: true });
    const resize = new ResizeObserver(updateFade);
    resize.observe(strip);
    for (const child of strip.children) resize.observe(child);
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;
      // 触控板的横向滑动浏览器自己处理。
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      strip.scrollLeft +=
        event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
    };
    strip.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      strip.removeEventListener('scroll', updateFade);
      strip.removeEventListener('wheel', onWheel);
      resize.disconnect();
    };
  }, [count]);
  const previous = useRef(count);
  useEffect(() => {
    const strip = ref.current;
    if (strip && count > previous.current) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      strip.scrollTo({ left: strip.scrollWidth, behavior: reduced ? 'auto' : 'smooth' });
    }
    previous.current = count;
  }, [count]);
  return (
    <div
      ref={ref}
      // 上与右留出移除键探出去的位置（滚动容器会裁掉溢出）。
      className="flex gap-2 overflow-x-auto overscroll-x-contain px-3.5 pt-3 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      style={
        fade.left && fade.right
          ? {
              maskImage:
                'linear-gradient(to right, transparent, black 16px, black calc(100% - 16px), transparent)',
            }
          : fade.left
            ? { maskImage: 'linear-gradient(to right, transparent, black 16px)' }
            : fade.right
              ? { maskImage: 'linear-gradient(to right, black calc(100% - 16px), transparent)' }
              : undefined
      }
      data-testid="composer-attachments"
    >
      {children}
    </div>
  );
}

/** 附件条里的一段粘贴：开头几个字与“粘贴的文本 · N 行”，点开看原文，右上角移除。 */
export function ComposerPasteChip({
  text,
  onOpen,
  onRemove,
}: {
  text: string;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const cite = citationOf(text);
  const label = cite
    ? cite.comment || t('desk.comment')
    : t('transcript.pastedText', { lines: lineCount(text) });
  return (
    <div className="relative h-14 w-56 shrink-0" data-testid="composer-paste">
      <Button
        size="default"
        variant="outline"
        type="button"
        onClick={onOpen}
        aria-label={label}
        className="size-full justify-start gap-2.5 px-2 text-left"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-background text-soft-foreground">
          <ScanText aria-hidden className="size-4.5" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-foreground">
            {pastePreview(cite?.text ?? text)}
          </span>
          <span className="truncate text-xs text-muted-foreground">{label}</span>
        </span>
      </Button>
      <RemoveAttachmentButton
        label={t('composer.removeAttachment')}
        action="remove-paste"
        onClick={onRemove}
      />
    </div>
  );
}

/** 消息上方的粘贴（照 Codex 发出去的附件）：一行胶囊，开头几个字，点开看原文。 */
export function MessagePastes({
  texts,
  className,
}: {
  texts: readonly string[];
  className?: string | undefined;
}) {
  const session = useTranscriptSessionId();
  const [open, setOpen] = useState<string>();
  return (
    <div
      className={cn('flex max-w-[85%] flex-wrap justify-end gap-1.5', className)}
      data-testid="message-pastes"
    >
      {texts.map((text, index) => (
        <Button
          size="sm"
          variant="outline"
          // biome-ignore lint/suspicious/noArrayIndexKey: 段落的顺序与内容不变
          key={index}
          type="button"
          onClick={() => {
            const cite = citationOf(text);
            if (!cite || !session) return setOpen(text);
            const handled = !window.dispatchEvent(
              new CustomEvent('wevir-citation', { cancelable: true, detail: { session, ...cite } }),
            );
            if (!handled) setOpen(text);
          }}
          title={text}
          aria-label={`${pastePreview(text)} · ${t('transcript.pastedText', { lines: lineCount(text) })}`}
          className="max-w-60 gap-1.5 px-2 text-xs"
          data-pasted-block=""
        >
          <ScanText aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">
            {citationOf(text)
              ? `↗ ${citationOf(text)?.comment || citationOf(text)?.text}`
              : pastePreview(text)}
          </span>
        </Button>
      ))}
      <PastedTextPreview text={open} onClose={() => setOpen(undefined)} />
    </div>
  );
}

/** 点开的粘贴原文。 */
export function PastedTextPreview({
  text,
  onClose,
}: {
  text: string | undefined;
  onClose: () => void;
}) {
  const bodyRef = useRef<HTMLPreElement>(null);
  if (text === undefined) return null;
  return (
    <Dialog defaultOpen onOpenChangeComplete={(open) => !open && onClose()}>
      <DialogContent
        showCloseButton={false}
        initialFocus={bodyRef}
        className="flex max-h-[85dvh] flex-col gap-3 overflow-hidden sm:max-w-2xl"
        data-testid="paste-preview"
      >
        <div className="flex shrink-0 items-center gap-1">
          <DialogTitle className="min-w-0 flex-1 text-sm">
            {t('transcript.pastedText', { lines: lineCount(text) })}
          </DialogTitle>
          <CopyButton text={text} size="icon-sm" />
          <DialogClose
            render={
              <IconButton label={t('common.close')}>
                <X />
              </IconButton>
            }
          />
        </div>
        <pre
          ref={bodyRef}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动的正文要能用键盘滚动。
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap outline-none focus-visible:focus-field"
        >
          {text}
        </pre>
      </DialogContent>
    </Dialog>
  );
}
