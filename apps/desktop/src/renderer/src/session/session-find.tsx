import type { ChatMessage } from '@wevir/client-sdk';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '@/i18n';
import { getShortcut, matchesShortcut } from '@/lib/shortcuts';
import { setFolds } from './fold-state';
import { groupWork } from './tool-model';

interface Hit {
  index: number;
  id: string;
  folds: string[];
  ordinal: number;
  line?: string;
}
export function findHits(messages: readonly ChatMessage[], query: string) {
  const hits: Hit[] = [];
  if (!query) return hits;
  const needle = query.toLowerCase();
  for (const [index, message] of messages.entries()) {
    let ordinal = 0;
    const turn = message.role === 'system' ? [] : [`turn:${message.turnId}`];
    for (const item of groupWork(message.parts)) {
      for (const part of item.kind === 'work'
        ? item.entries
        : item.kind === 'part'
          ? [item.part]
          : []) {
        const line = item.kind === 'work' ? part.key : undefined;
        const folds = item.kind === 'work' ? [...turn, item.key, `line:${line}`] : turn;
        const text =
          (part.type === 'tool'
            ? [part.display.command, part.display.summary, part.output?.text].join('\n')
            : 'text' in part
              ? part.text
              : ''
          )?.toLowerCase() ?? '';
        let inner = 0;
        for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
          hits.push({
            index,
            id: message.id,
            folds,
            ordinal: line ? inner++ : ordinal++,
            ...(line && { line }),
          });
        }
      }
    }
  }
  return hits;
}

function ranges(root: Element, query: string, skipWork: boolean) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      node.parentElement?.closest(
        skipWork ? '[data-work-group], [aria-hidden="true"]' : '[aria-hidden="true"]',
      )
    )
      continue;
    nodes.push(node);
    text += node.textContent;
  }
  const out: Range[] = [];
  const lower = text.toLowerCase();
  let n = 0,
    offset = 0;
  function point(pos: number): [Node, number] {
    while (n < nodes.length - 1 && offset + (nodes[n]?.textContent?.length ?? 0) < pos)
      offset += nodes[n++]?.textContent?.length ?? 0;
    return [nodes[n] as Node, Math.min(pos - offset, nodes[n]?.textContent?.length ?? 0)];
  }
  for (let i = lower.indexOf(query); i >= 0; i = lower.indexOf(query, i + query.length)) {
    const range = new Range();
    range.setStart(...point(i));
    range.setEnd(...point(i + query.length));
    out.push(range);
  }
  return out;
}

export function SessionFind({
  sessionId,
  messages,
  container,
  claim,
  compact,
}: {
  sessionId: string;
  messages: readonly ChatMessage[];
  container: RefObject<HTMLElement | null>;
  claim: (index: number) => boolean;
  compact: boolean;
}) {
  const [query, setQuery] = useState<string>();
  const [position, setPosition] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => findHits(messages, query ?? ''), [messages, query]);
  const current = hits[position % hits.length];
  const target = current?.id,
    index = current?.index,
    line = current?.line,
    ordinal = current?.ordinal;
  const keys = current?.folds.join('\n');
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        !matchesShortcut(e, getShortcut('find')) ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const active = document.activeElement?.closest('[data-session-view]');
      if (active ? !active.contains(container.current) : compact) return;
      e.preventDefault();
      setQuery((q) => window.getSelection()?.toString().trim() || q || '');
      requestAnimationFrame(() => input.current?.select());
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [compact, container]);
  useEffect(() => {
    if (!query || target === undefined || index === undefined) return;
    const root = container.current;
    if (!root) return;
    setFolds(sessionId, keys?.split('\n') ?? [], true);
    claim(index);
    return showMatches(root, target, query, ordinal ?? 0, line);
  }, [query, sessionId, container, claim, target, index, keys, line, ordinal]);
  useEffect(() => {
    const jump = (event: Event) => {
      const { session, id, text, ordinal } = (event as CustomEvent).detail;
      if (session !== sessionId || !container.current) return;
      const index = messages.findIndex((m) => m.id === id);
      const msg = messages[index];
      if (!msg || !text) return;
      event.preventDefault();
      if (msg.role !== 'system') setFolds(sessionId, [`turn:${msg.turnId}`], true);
      setQuery(undefined);
      claim(index);
      const stop = showMatches(container.current, id, text, ordinal);
      window.setTimeout(stop, 2200);
    };
    window.addEventListener('wevir-citation', jump);
    return () => window.removeEventListener('wevir-citation', jump);
  }, [messages, claim, container, sessionId]);
  if (query === undefined) return null;
  const step = (by: number) =>
    setPosition((i) => (hits.length ? (i + by + hits.length) % hits.length : 0));
  return (
    <div className="absolute top-2 right-3 z-(--layer-sticky) flex max-w-[95%] items-center gap-2 rounded-xl border bg-popover px-3 py-2 text-xs shadow-md">
      <input
        className="min-w-0 outline-none"
        ref={input}
        placeholder={t('desk.find')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setPosition(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') setQuery(undefined);
          if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
        }}
      />
      <span className="tabular-nums">
        {hits.length ? (position % hits.length) + 1 : 0}/{hits.length}
      </span>
      <button type="button" onClick={() => step(-1)}>
        ↑
      </button>
      <button type="button" onClick={() => step(1)}>
        ↓
      </button>
      <button type="button" aria-label={t('common.close')} onClick={() => setQuery(undefined)}>
        ×
      </button>
    </div>
  );
}
function showMatches(root: HTMLElement, id: string, text: string, ordinal: number, line?: string) {
  const needle = text.toLowerCase();
  let timer = 0;
  let tries = 0;
  const paint = () => {
    const msg = root.querySelector(`[data-chat-message="${CSS.escape(id)}"]`);
    const scope = line ? msg?.querySelector(`[data-find-line="${CSS.escape(line)}"]`) : msg;
    if (line && !scope)
      msg?.dispatchEvent(new CustomEvent('wevir-find-line', { detail: line, bubbles: true }));
    const matches = scope ? ranges(scope, needle, !line) : [];
    const current = matches[ordinal] ?? matches[0];
    if (scope && !matches[ordinal])
      scope.querySelector<HTMLButtonElement>('[data-output-expand][aria-expanded=false]')?.click();
    if (current) {
      if (typeof Highlight !== 'undefined') {
        const highlights = new Highlight();
        for (const hit of matches) highlights.add(hit);
        CSS.highlights.set('wevir-find', highlights);
        CSS.highlights.set('wevir-hit', new Highlight(current));
      }
      current.startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest' });
      root.scrollTop +=
        current.getBoundingClientRect().top -
        root.getBoundingClientRect().top -
        root.clientHeight / 2;
    }
    if (++tries < (current ? 5 : 10)) timer = window.setTimeout(paint, 80);
  };
  timer = window.setTimeout(paint, 40);
  return () => {
    clearTimeout(timer);
    CSS.highlights?.delete('wevir-find');
    CSS.highlights?.delete('wevir-hit');
  };
}
