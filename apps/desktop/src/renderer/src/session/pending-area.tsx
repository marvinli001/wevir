import type { WevirClient } from '@wevir/client-sdk';
import type { PendingMessage, SessionId, SessionState, UserContentPart } from '@wevir/protocol';
import { cn } from 'cn';
import {
  CornerDownRight,
  ListPlus,
  Lock,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Reply,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { ErrorNote } from '@/components/error-note';
import { Hint } from '@/components/hint';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { useSession } from '@/data/workbench-data';
import { describe as describeError, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { restoreDraft } from './composer';
import { EditContent } from './edit-content';
import { useTranscriptSessionId } from './fold-state';
import { MessageFiles } from './message-files';
import {
  canSteerNow,
  fallbackNote,
  groupPending,
  noticeLabel,
  pendingImageCount,
  pendingText,
} from './pending-model';
import { SessionMessageSource } from './session-message-source';

/**
 * 输入框上方的待发区（R11，domain-model §3.3.2）：插话（等这一步结束；有进行中的回合时画在消息流里，见 `steerInline`）、排队
 * （回合结束后）、已暂停三组。排队的与暂停的
 * 可以编辑、删除（删除时文字放回输入框），排队的在回合进行中可以改为插话；交给模型的插话只能看。暂停的有“继续发送”。别的会话的 agent 发来的回报与
 * 消息、后台进程的通知（`from` 不是空的）不是用户写的：有进行中的回合时画在消息流里回合末尾（`PendingNoticeLine`），没有时
 * 才在这里单独一行说明，不能编辑。没有待发消息时不显示。
 */
export function PendingArea({
  sessionId,
  pending,
  state,
  client,
  onError,
  steerInline = false,
  noticesInline = false,
}: {
  sessionId: SessionId;
  pending: readonly PendingMessage[];
  state: SessionState | undefined;
  /** 插话画在消息流里（pending-model.ts 的 steersInline），这里不列。 */
  steerInline?: boolean;
  /** 别的会话与后台进程发来的消息画在消息流里进行中的回合末尾（同插话），这里不列。 */
  noticesInline?: boolean;
  client: WevirClient | undefined;
  onError: (message: string) => void;
}) {
  const [editing, setEditing] = useState<string>();
  const groups = groupPending(pending);
  if (steerInline) groups.steer = [];
  if (noticesInline) groups.notices = [];
  if (
    groups.notices.length + groups.steer.length + groups.queue.length + groups.held.length ===
    0
  ) {
    return null;
  }

  const run = async (op: (client: WevirClient) => Promise<unknown>) => {
    if (!client) return;
    try {
      await op(client);
    } catch (error) {
      onError(t('pending.failed', { error: describeError(error) }));
    }
  };
  const remove = (message: PendingMessage) => (
    <IconButton
      label={t('pending.remove')}
      size="icon-xs"
      onClick={() => run((c) => c.request('pending.cancel', { sessionId, pendingId: message.id }))}
    >
      <Trash2 />
    </IconButton>
  );
  const item = (message: PendingMessage, actions: ReactNode) =>
    message.from !== undefined ? (
      <PendingNotice key={message.id} message={message} actions={remove(message)} />
    ) : editing === message.id ? (
      <PendingEditor
        key={message.id}
        message={message}
        onCancel={() => setEditing(undefined)}
        onSave={(content) =>
          run(async (c) => {
            // 保留原消息里的附件。
            await c.request('pending.update', {
              sessionId,
              pendingId: message.id,
              content,
            });
            setEditing(undefined);
          })
        }
      />
    ) : (
      <PendingRow key={message.id} message={message} actions={actions} />
    );
  const editable = (message: PendingMessage, toSteer: boolean) => (
    <>
      {toSteer && (
        <IconButton
          label={t('pending.toSteer')}
          size="icon-xs"
          onClick={() =>
            run((c) =>
              c.request('pending.update', { sessionId, pendingId: message.id, delivery: 'steer' }),
            )
          }
        >
          <CornerDownRight />
        </IconButton>
      )}
      <IconButton label={t('pending.edit')} size="icon-xs" onClick={() => setEditing(message.id)}>
        <Pencil />
      </IconButton>
      <IconButton
        label={t('pending.remove')}
        size="icon-xs"
        onClick={() =>
          run(async (c) => {
            await c.request('pending.cancel', { sessionId, pendingId: message.id });
            const text = message.content
              .flatMap((part) => (part.type === 'text' && !part.pasted ? [part.text] : []))
              .join('\n');
            const pastes = message.content.flatMap((part) =>
              part.type === 'text' && part.pasted ? [part.text] : [],
            );
            const attachments = message.content.filter((part) => part.type !== 'text');
            if (text || attachments.length || pastes.length)
              restoreDraft(sessionId, text, true, attachments, pastes);
          })
        }
      >
        <Trash2 />
      </IconButton>
    </>
  );

  return (
    <section
      aria-label={t('pending.label')}
      className="mb-2 space-y-2 rounded-xl border border-border bg-card px-3 py-2 animate-in fade-in slide-in-from-bottom-2 duration-300 ease-smooth"
      data-testid="pending-area"
    >
      {groups.notices.length > 0 && (
        <ul className="space-y-1" data-pending-group="notice">
          {groups.notices.map((message) => item(message, null))}
        </ul>
      )}
      {groups.steer.length > 0 && (
        <PendingGroup icon={<CornerDownRight />} title={t('pending.group.steer')} delivery="steer">
          {groups.steer.map((message) =>
            item(
              message,
              <Hint label={t('pending.steerLocked')}>
                <span className="text-muted-foreground">
                  <Lock className="size-3.5" aria-label={t('pending.steerLocked')} />
                </span>
              </Hint>,
            ),
          )}
        </PendingGroup>
      )}
      {groups.queue.length > 0 && (
        <PendingGroup icon={<ListPlus />} title={t('pending.group.queue')} delivery="queue">
          {groups.queue.map((message) => item(message, editable(message, canSteerNow(state))))}
        </PendingGroup>
      )}
      {groups.held.length > 0 && (
        <PendingGroup
          icon={<Pause />}
          title={t('pending.group.held')}
          delivery="held"
          action={
            <Button
              size="xs"
              variant="outline"
              disabled={!client || state === 'error' || state === 'closed'}
              onClick={() => run((c) => c.request('pending.resume', { sessionId }))}
            >
              <Play data-icon="inline-start" />
              {t('pending.resume')}
            </Button>
          }
          hint={t('pending.heldHint')}
        >
          {groups.held.map((message) => item(message, editable(message, false)))}
        </PendingGroup>
      )}
    </section>
  );
}

function PendingGroup({
  icon,
  title,
  delivery,
  action,
  hint,
  children,
}: {
  icon: ReactNode;
  title: string;
  delivery: 'steer' | 'queue' | 'held';
  action?: ReactNode;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div data-pending-group={delivery}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground [&_svg]:size-3.5">
        {icon}
        <span className="flex-1">{title}</span>
        {action}
      </div>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      <ul className="mt-1 space-y-1">{children}</ul>
    </div>
  );
}

/** 别的会话或后台进程发来的、还没交给模型的消息：一行说明（同消息流里的回报标记），悬停看全文。 */
function PendingNotice({ message, actions }: { message: PendingMessage; actions: ReactNode }) {
  const from = message.from;
  const sender = useSession(from?.sessionId);
  if (from === undefined) return null;
  const title = sender?.title || t('session.untitled');
  const Icon =
    from.process !== undefined ? SquareTerminal : from.kind === 'report' ? Reply : MessageSquare;
  return (
    <Hint label={pendingText(message)}>
      <li
        className="group flex items-center gap-2 rounded-lg bg-background/70 px-2.5 py-1 animate-in fade-in slide-in-from-bottom-1 duration-200 ease-smooth"
        data-pending-id={message.id}
        data-pending-notice={from.process !== undefined ? 'process' : from.kind}
      >
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm text-soft-foreground">
          {noticeLabel(from, title)}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      </li>
    </Hint>
  );
}

function PendingRow({ message, actions }: { message: PendingMessage; actions: ReactNode }) {
  const note = fallbackNote(message);
  const images = pendingImageCount(message);
  return (
    <li
      className="group flex items-start gap-2 rounded-lg bg-background/70 px-2.5 py-1.5 animate-in fade-in slide-in-from-bottom-1 duration-200 ease-smooth"
      data-pending-id={message.id}
    >
      <div className="min-w-0 flex-1">
        <SessionMessageSource clientMessageId={message.clientMessageId} />
        <p className="line-clamp-3 text-sm whitespace-pre-wrap break-words">
          {pendingText(message)}
        </p>
        <MessageFiles
          files={message.content.filter((part) => part.type === 'file')}
          className="mt-0.5"
        />
        {images > 0 && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t('pending.images', { count: images })}
          </p>
        )}
        {note && (
          <Hint label={message.fallback?.message}>
            <ErrorNote tone="warning" className="mt-0.5 text-xs">
              {note}
            </ErrorNote>
          </Hint>
        )}
      </div>
      <div className={cn('flex shrink-0 items-center gap-0.5')}>{actions}</div>
    </li>
  );
}

function PendingEditor({
  message,
  onSave,
  onCancel,
}: {
  message: PendingMessage;
  onSave: (content: UserContentPart[]) => Promise<void>;
  onCancel: () => void;
}) {
  const appendText = !message.content.some((part) => part.type === 'text' && !part.pasted);
  const [content, setContent] = useState<UserContentPart[]>(() =>
    appendText ? [...message.content, { type: 'text', text: '' }] : message.content,
  );
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus();
  }, []);
  const [saving, setSaving] = useState(false);
  const empty = !content.some((part) => part.type !== 'text' || part.text.trim());
  const save = async () => {
    if (empty || saving) return;
    setSaving(true);
    try {
      const last = content.at(-1);
      await onSave(
        appendText && last?.type === 'text' && !last.text ? content.slice(0, -1) : content,
      );
    } finally {
      setSaving(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // Esc 只取消编辑，不停止回合（输入框的 Esc 看 defaultPrevented）。
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void save();
    }
  };
  return (
    <li
      className="rounded-lg border border-transparent bg-background px-2.5 py-1.5 focus-within:border-input"
      data-pending-id={message.id}
    >
      <EditContent
        content={content}
        editor={{
          first: ref,
          disabled: saving,
          keyDown: onKeyDown,
          change: (index, text) =>
            setContent((current) =>
              current.map((part, i) => (i === index ? { type: 'text', text } : part)),
            ),
        }}
      />
      <div className="mt-1 flex items-center justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={onCancel}>
          {t('pending.cancelEdit')}
        </Button>
        <Button size="xs" disabled={empty || saving} onClick={() => void save()}>
          {t('pending.save')}
        </Button>
      </div>
    </li>
  );
}

/**
 * 别的会话或后台进程发来、等这个回合结束再交给模型的消息，画在消息流里进行中的回合末尾（2026-11-02 起，不在输入框上方的
 * 待发区）：不是用户写的，所以不画成用户气泡，是一行淡色说明，同送达后的回报卡片头部；悬停看全文，悬停时可以删除。
 */
export function PendingNoticeLine({ message }: { message: PendingMessage }) {
  const { client } = useHostConnection();
  const sessionId = useTranscriptSessionId() as SessionId | undefined;
  const from = message.from;
  const sender = useSession(from?.sessionId);
  if (from === undefined) return null;
  const title = sender?.title || t('session.untitled');
  const Icon =
    from.process !== undefined ? SquareTerminal : from.kind === 'report' ? Reply : MessageSquare;
  return (
    <div
      className="group/notice flex h-8 max-w-[85%] items-center gap-1.5 rounded-xl border border-dashed border-border px-3 text-sm text-muted-foreground animate-in fade-in slide-in-from-bottom-1 duration-200 ease-smooth"
      data-pending-id={message.id}
      data-pending-notice={from.process !== undefined ? 'process' : from.kind}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <Hint label={pendingText(message)}>
        <span className="min-w-0 truncate">{noticeLabel(from, title)}</span>
      </Hint>
      <span className="shrink-0 text-xs">· {t('pending.noticeWaiting')}</span>
      {client && sessionId && (
        <IconButton
          label={t('pending.remove')}
          size="icon-xs"
          className="-mr-1.5 ml-auto opacity-0 transition-opacity group-hover/notice:opacity-100 focus-visible:opacity-100"
          onClick={() =>
            void client
              .request('pending.cancel', { sessionId, pendingId: message.id })
              .catch(() => undefined)
          }
        >
          <Trash2 />
        </IconButton>
      )}
    </div>
  );
}
