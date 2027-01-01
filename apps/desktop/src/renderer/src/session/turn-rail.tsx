import type { ChatMessage } from '@wevir/client-sdk';
import { cn } from 'cn';
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Hint } from '@/components/hint';
import { t } from '@/i18n';
import { getShortcut, isComposingKey, matchesShortcut } from '@/lib/shortcuts';
import { turnPreview, turnStops } from './turn-model';

// 与 min-h-2 一致，长会话只为视口附近的刻度挂载提示浮层。
const MARK_HEIGHT = 8;
const OVERSCAN = 8;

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
  const [range, setRange] = useState({ start: 0, end: 0 });
  const jump = (index: number) => {
    const stop = stops[index];
    if (!stop) return;
    requested.current = stop.id;
    setCurrent(stop.id);
    onJump(stop.index);
  };
  const keydown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || isComposingKey(event) || event.repeat) return;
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
  const count = compact ? 0 : stops.length;
  const currentIndex = current ? stops.findIndex((stop) => stop.id === current) : count - 1;
  useLayoutEffect(() => {
    const list = rail.current;
    if (!list) return;
    const measure = () => {
      if (!list.clientHeight) return;
      const start = Math.max(0, Math.floor(list.scrollTop / MARK_HEIGHT) - OVERSCAN);
      const end = Math.min(
        count,
        Math.ceil((list.scrollTop + list.clientHeight) / MARK_HEIGHT) + OVERSCAN,
      );
      setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    const reveal = () => {
      const top = currentIndex * MARK_HEIGHT;
      if (
        currentIndex >= 0 &&
        list.clientHeight &&
        count * MARK_HEIGHT > list.clientHeight &&
        (top < list.scrollTop || top + MARK_HEIGHT > list.scrollTop + list.clientHeight)
      )
        list.scrollTop = top - list.clientHeight / 2;
      measure();
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    list.addEventListener('scroll', measure, { passive: true });
    reveal();
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', measure);
    };
  }, [currentIndex, count]);
  if (count < 5) return null;
  return (
    <nav
      ref={rail}
      aria-label={t('changes.scope.turns')}
      className="absolute top-14 right-1 bottom-14 flex w-5 flex-col overflow-y-auto overscroll-contain [scrollbar-width:none] @max-[42rem]/transcript:hidden"
    >
      {range.start > 0 && (
        <span aria-hidden className="shrink-0" style={{ height: range.start * MARK_HEIGHT }} />
      )}
      {stops.slice(range.start, range.end).map((stop, offset) => {
        const index = range.start + offset;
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
      {range.end < count && (
        <span
          aria-hidden
          className="shrink-0"
          style={{ height: (count - range.end) * MARK_HEIGHT }}
        />
      )}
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
