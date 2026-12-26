import type { ChatMessage } from '@wevir/client-sdk';
import { cn } from 'cn';
import { type RefObject, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Hint } from '@/components/hint';
import { t } from '@/i18n';
import { getShortcut, matchesShortcut } from '@/lib/shortcuts';
import { turnPreview, turnStops } from './turn-model';

export function TurnRail({
  messages,
  containerRef,
  compact,
  hasLater,
  focusPin,
  onJump,
}: {
  messages: readonly ChatMessage[];
  containerRef: RefObject<HTMLElement | null>;
  compact: boolean;
  hasLater: boolean;
  focusPin: string | undefined;
  onJump(index: number): void;
}) {
  const stops = useMemo(() => turnStops(messages), [messages]);
  const [current, setCurrent] = useState<string>();
  const requested = useRef<string | undefined>(undefined);
  const rail = useRef<HTMLElement>(null);
  const jump = (index: number) => {
    const stop = stops[index];
    if (!stop) return;
    requested.current = stop.id;
    setCurrent(stop.id);
    onJump(stop.index);
  };
  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const prev = matchesShortcut(event, getShortcut('previousTurn'));
    if (!prev && !matchesShortcut(event, getShortcut('nextTurn'))) return;
    const container = containerRef.current;
    if (
      !container?.getClientRects().length ||
      document.querySelector(
        '[role="dialog"]:not([hidden]),[role="alertdialog"]:not([hidden]),[role="menu"][data-open]',
      )
    )
      return;
    const scope =
      event.target instanceof Element ? event.target.closest('[data-session-view]') : null;
    if (scope ? !scope.contains(container) : compact) return;
    const index = stops.findIndex((stop) => stop.id === current);
    if (index < 0) return;
    event.preventDefault();
    jump(index + (prev ? -1 : 1));
  });
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!focusPin) requested.current = undefined;
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (requested.current) return;
      const turns = container.querySelectorAll<HTMLElement>('[data-turn]');
      const bottom =
        !hasLater && container.scrollHeight - container.scrollTop - container.clientHeight <= 2;
      const line = container.getBoundingClientRect().top + 48;
      let index = turns.length - 1;
      if (!bottom) {
        while (
          index > 0 &&
          (turns[index]?.closest('.transcript-item')?.getBoundingClientRect().top ?? 0) > line
        )
          index--;
      }
      setCurrent(turns[index]?.dataset.turn);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const release = () => {
      requested.current = undefined;
      schedule();
    };
    const onKey = (event: KeyboardEvent) => {
      keydown(event);
      if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey) release();
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(container);
    if (container.firstElementChild) observer.observe(container.firstElementChild);
    const inputs = ['wheel', 'touchmove', 'pointerdown'] as const;
    for (const type of inputs) container.addEventListener(type, release, { passive: true });
    container.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('keydown', onKey);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const type of inputs) container.removeEventListener(type, release);
      container.removeEventListener('scroll', schedule);
      window.removeEventListener('keydown', onKey);
    };
  }, [containerRef, hasLater, focusPin]);
  useEffect(() => {
    if (!current) return;
    const list = rail.current;
    const mark = list?.querySelector<HTMLElement>('[aria-current]');
    if (!list || !mark) return;
    if (
      mark.offsetTop < list.scrollTop ||
      mark.offsetTop + mark.offsetHeight > list.scrollTop + list.clientHeight
    )
      list.scrollTop = mark.offsetTop - list.clientHeight / 2;
  }, [current]);
  if (compact || stops.length < 5) return null;
  return (
    <nav
      ref={rail}
      aria-label={t('changes.scope.turns')}
      className="absolute top-14 right-1 bottom-14 flex w-5 flex-col overflow-y-auto overscroll-contain [scrollbar-width:none] @max-[42rem]/transcript:hidden"
    >
      {stops.map((stop, index) => {
        const label = t('changes.scope.turnN', { number: index + 1 });
        return (
          <Hint
            key={stop.id}
            side="left"
            label={
              <Preview
                messages={messages}
                start={stop.index}
                end={stops[index + 1]?.index}
                label={label}
              />
            }
          >
            <button
              type="button"
              aria-label={label}
              aria-current={stop.id === current ? 'location' : undefined}
              onClick={() => jump(index)}
              className={cn(
                'flex min-h-2 max-h-5 flex-1 items-center justify-end rounded-sm pr-1 outline-none first:mt-auto last:mb-auto hover:text-foreground focus-visible:focus-ring',
                stop.id === current ? 'text-foreground' : 'text-muted-foreground/40',
              )}
            >
              <span
                className={cn(
                  'rounded-full bg-current transition-colors',
                  stop.id === current ? 'h-0.5' : 'h-px',
                  stop.size > 100 ? 'w-4' : stop.size > 20 ? 'w-3' : 'w-2',
                )}
              />
            </button>
          </Hint>
        );
      })}
    </nav>
  );
}

function Preview({
  messages,
  start,
  end,
  label,
}: {
  messages: readonly ChatMessage[];
  start: number;
  end: number | undefined;
  label: string;
}) {
  const { text, files } = turnPreview(messages.slice(start, end));
  return (
    <span className="block max-w-64">
      <span className="block truncate font-medium">{text || label}</span>
      {files.length > 0 && (
        <span className="mt-1 flex flex-wrap gap-1">
          {files.slice(0, 6).map((path) => (
            <span
              className="max-w-full truncate rounded-sm border border-current/25 px-1 font-mono text-xs"
              key={path}
            >
              {path.split(/[\\/]/).at(-1)}
            </span>
          ))}
          {files.length > 6 && <span>+{files.length - 6}</span>}
        </span>
      )}
    </span>
  );
}
