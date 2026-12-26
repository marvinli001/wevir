import type { ChatMessage } from '@wevir/client-sdk';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { draftFor } from './composer-drafts';

export function citationOf(text: string) {
  const match = /^> \[↗\]\(wevir-cite:([^)\n]+):(\d+)\)\n((?:> [^\n]*\n)+)\n([\s\S]*)$/.exec(text);
  if (!match) return;
  return {
    id: match[1],
    ordinal: Number(match[2]),
    text: match[3]?.trimEnd().replace(/^> /gm, ''),
    comment: match[4],
  };
}
export interface Citation {
  id: string;
  text: string;
  ordinal: number;
  left: number;
  top: number;
}
export function CommentEditor({
  anchor,
  session,
  close,
}: {
  anchor: Citation;
  session: string;
  close: () => void;
}) {
  const [comment, setComment] = useState('');
  const save = () => {
    const text =
      '> [↗](wevir-cite:' +
      anchor.id +
      ':' +
      anchor.ordinal +
      ')\n> ' +
      anchor.text.replaceAll('\n', '\n> ') +
      '\n\n' +
      comment.trim();
    const paste = { key: crypto.randomUUID(), text };
    draftFor(session).edit((d) => ({ ...d, pastes: [...d.pastes, paste] }));
    close();
  };
  return (
    <div
      className="fixed z-(--layer-floating) w-72 rounded-xl border bg-popover p-2 shadow-md"
      style={{
        left: Math.max(4, Math.min(anchor.left, innerWidth - 300)),
        top: Math.max(4, Math.min(anchor.top, innerHeight - 160)),
      }}
    >
      <p className="truncate text-xs text-muted-foreground">{anchor.text}</p>
      <textarea
        className="w-full resize-none p-2 text-sm"
        ref={(node) => {
          node?.focus();
        }}
        value={comment}
        onChange={(e) => setComment(e.target.value)}
        aria-label={t('desk.comment')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save();
        }}
      />
      <div className="flex justify-end gap-1">
        <Button size="xs" variant="ghost" onClick={close}>
          {t('common.cancel')}
        </Button>
        <Button size="xs" onClick={save}>
          {t('selection.addToChat')}
        </Button>
      </div>
    </div>
  );
}

interface Reply {
  key: string;
  id: string;
  comment: string;
}
const Replies = createContext(new Map<string, Reply[]>());
export function CitationLinks({
  messages,
  children,
  jump,
}: {
  messages: readonly ChatMessage[];
  children: ReactNode;
  jump: (index: number) => boolean;
}) {
  const links = useMemo(() => {
    const byId = new Map<string, Reply[]>();
    for (const message of messages) {
      if (message.role !== 'user') continue;
      for (const [index, part] of (message.content ?? []).entries()) {
        if (part.type !== 'text' || !part.pasted) continue;
        const cite = citationOf(part.text);
        if (!cite?.id) continue;
        const replies = byId.get(cite.id) ?? [];
        replies.push({
          key: `${message.id}-${index}`,
          id: message.id,
          comment: cite.comment || cite.text || '',
        });
        byId.set(cite.id, replies);
      }
    }
    return byId;
  }, [messages]);
  return (
    <Replies value={links}>
      <Jump value={(id) => jump(messages.findIndex((m) => m.id === id))}>{children}</Jump>
    </Replies>
  );
}
const Jump = createContext<(id: string) => void>(() => {});
export function RepliesTo({ id }: { id: string }) {
  const replies = useContext(Replies).get(id);
  const jump = useContext(Jump);
  if (!replies?.length) return null;
  return (
    <div className="my-1 flex flex-wrap gap-1 text-xs">
      {replies.map(({ id, key, comment }) => (
        <button
          type="button"
          key={key}
          className="max-w-56 truncate rounded-md border px-2 py-1 hover:bg-muted"
          title={comment}
          onClick={() => jump(id)}
        >
          ↳ {comment}
        </button>
      ))}
    </div>
  );
}
