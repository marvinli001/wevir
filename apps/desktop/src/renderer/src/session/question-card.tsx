import type { Transcript, WevirClient } from '@wevir/client-sdk';
import type { QuestionRequest, UserQuestion } from '@wevir/protocol';
import { cn } from 'cn';
import { ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Collapse } from '@/components/collapse';
import { ErrorNote } from '@/components/error-note';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { describe } from '@/host/host-connection';
import { t } from '@/i18n';
import { IS_MAC, isComposingKey } from '@/lib/shortcuts';
import { formatDuration } from './format';
import { Kbd } from './kbd';

/** 输入框上方的提问（U11，照 Claude Code 的提问卡片）：一次一组，一题一页。 */
export function QuestionDock({
  transcript,
  client,
  recap,
}: {
  transcript: Transcript;
  client: WevirClient | undefined;
  /** 卡片最上面的“这一轮”回顾（U20，todo-card.tsx 的 TurnRecap）。 */
  recap?: ReactNode;
}) {
  const request = transcript.pendingQuestions[0];
  if (!request) return null;
  return <QuestionCard key={request.id} request={request} client={client} recap={recap} />;
}

/** “其他”在回答里的占位：选中了“其他”时这一题的回答是输入框里的文字。 */
const OTHER = '\u0000other';

/**
 * 一组问题（protocol 0.10.0 的 `QuestionRequest`）：顶上是“第几题 / 共几题”与题目，下面是选项（单选点一下即选中，多选是
 * 勾选框），允许时最后一项是“其他”加输入框；数字键选选项，⌘↵ 下一题，最后一题是提交；右上角的箭头或 ←/→ 在题目间
 * 来回切换，回答过的题可以回去改。跳过的题回答为空。推荐的选项
 * （0.72.0 的 `defaultOption`）带标记；无人值守的会话里底栏左边倒数到 `autoAnswerAt`，到时 Host 按推荐回答。
 */
function QuestionCard({
  request,
  client,
  recap,
}: {
  request: QuestionRequest;
  client: WevirClient | undefined;
  recap: ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cardRef = useRef<HTMLElement>(null);
  const otherRef = useRef<HTMLInputElement>(null);
  const total = request.questions.length;
  const question = request.questions[Math.min(index, total - 1)] as UserQuestion;
  const selected = chosen[question.id] ?? [];
  const last = index >= total - 1;

  // 换题时把焦点放回卡片，数字键与 ⌘↵ 照常可用。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在换题时。
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && active.value) return;
    if (!collapsed) cardRef.current?.focus({ preventScroll: true });
  }, [index]);

  const toggle = (value: string) => {
    setChosen((current) => {
      const list = current[question.id] ?? [];
      const next = question.multiSelect
        ? list.includes(value)
          ? list.filter((item) => item !== value)
          : [...list, value]
        : [value];
      return { ...current, [question.id]: next };
    });
    if (value === OTHER) requestAnimationFrame(() => otherRef.current?.focus());
  };

  const answersFor = (item: UserQuestion, picks: Record<string, string[]>): string[] =>
    (picks[item.id] ?? []).flatMap((value) => {
      if (value !== OTHER) return [value];
      const text = (other[item.id] ?? '').trim();
      return text === '' ? [] : [text];
    });

  const submit = async (picks: Record<string, string[]>) => {
    if (!client || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await client.request('question.respond', {
        questionId: request.id,
        answers: Object.fromEntries(
          request.questions.map((item) => [item.id, { answers: answersFor(item, picks) }]),
        ),
      });
    } catch (reason) {
      setError(t('question.failed', { error: describe(reason) }));
      setBusy(false);
    }
  };

  const next = (picks = chosen) => {
    if (last) void submit(picks);
    else setIndex((value) => value + 1);
  };
  const go = (step: number) => setIndex((value) => Math.min(total - 1, Math.max(0, value + step)));
  const skip = () => {
    const picks = { ...chosen, [question.id]: [] };
    setChosen(picks);
    next(picks);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (isComposingKey(event.nativeEvent)) return;
    const mod = IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.key === 'Enter' && mod && !event.shiftKey && !event.altKey && !event.repeat) {
      event.preventDefault();
      next();
      return;
    }
    if (event.target instanceof HTMLInputElement) return;
    const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !modified) {
      event.preventDefault();
      go(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    const digit = Number.parseInt(event.key, 10);
    const values = [
      ...question.options.map((option) => option.label),
      ...(question.allowOther ? [OTHER] : []),
    ];
    if (digit >= 1 && digit <= values.length && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      toggle(values[digit - 1] as string);
    }
  };

  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      aria-label={t('question.label')}
      data-testid="question-card"
      data-keyboard-scope
      className="mb-2 rounded-xl border border-border bg-card shadow-xs outline-none animate-in fade-in slide-in-from-bottom-2 duration-300 ease-smooth"
    >
      {recap}
      <header className={cn('flex items-start gap-2.5 px-3.5 pt-3', collapsed && 'pb-3')}>
        <span className="mt-px shrink-0 rounded-md bg-muted px-1.5 text-xs leading-5 font-medium text-foreground tabular-nums">
          {index + 1}/{total}
        </span>
        <div className="min-w-0 flex-1">
          {question.header && <p className="text-xs text-muted-foreground">{question.header}</p>}
          <h3 className="text-base leading-snug font-medium">{question.question}</h3>
        </div>
        {total > 1 && (
          <div className="flex items-center">
            <IconButton
              label={t('question.previous')}
              shortcut="←"
              size="icon-xs"
              className="text-muted-foreground"
              disabled={index === 0}
              onClick={() => go(-1)}
            >
              <ChevronLeft />
            </IconButton>
            <IconButton
              label={t('question.next')}
              shortcut="→"
              size="icon-xs"
              className="text-muted-foreground"
              disabled={last}
              onClick={() => go(1)}
            >
              <ChevronRight />
            </IconButton>
          </div>
        )}
        <IconButton
          label={t(collapsed ? 'question.expand' : 'question.collapse')}
          size="icon-xs"
          className="text-muted-foreground"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          <ChevronDown
            className={cn('transition-transform duration-200', collapsed && 'rotate-180')}
          />
        </IconButton>
        <IconButton
          label={t('question.skipAll')}
          size="icon-xs"
          className="text-muted-foreground"
          disabled={busy}
          onClick={() => void submit({})}
        >
          <X />
        </IconButton>
      </header>

      <Collapse open={!collapsed}>
        <div key={question.id} className="animate-in fade-in duration-200 ease-smooth">
          {question.multiSelect && (
            <p className="px-3.5 pt-1 pl-14 text-xs text-muted-foreground">{t('question.multi')}</p>
          )}
          <ul className="flex flex-col gap-1.5 px-3.5 pt-3" aria-label={question.question}>
            {question.options.map((option, optionIndex) => (
              <li key={option.label}>
                <OptionRow
                  label={option.label}
                  description={option.description}
                  number={optionIndex + 1}
                  multi={question.multiSelect === true}
                  recommended={option.label === question.defaultOption}
                  checked={selected.includes(option.label)}
                  onToggle={() => toggle(option.label)}
                />
              </li>
            ))}
            {question.allowOther && (
              <li>
                <OptionRow
                  label={t('question.other')}
                  number={question.options.length + 1}
                  multi={question.multiSelect === true}
                  checked={selected.includes(OTHER)}
                  onToggle={() => toggle(OTHER)}
                >
                  <Input
                    ref={otherRef}
                    value={other[question.id] ?? ''}
                    onChange={(event) => {
                      const text = event.target.value;
                      setOther((current) => ({ ...current, [question.id]: text }));
                      if (text !== '' && !selected.includes(OTHER)) toggle(OTHER);
                    }}
                    type={question.secret ? 'password' : 'text'}
                    placeholder={t('question.otherPlaceholder')}
                    aria-label={t('question.other')}
                  />
                </OptionRow>
              </li>
            )}
          </ul>
          {error && <ErrorNote className="px-3.5 pt-2 text-sm">{error}</ErrorNote>}
          <footer className="flex items-center justify-end gap-2 px-3.5 pt-3 pb-3">
            {request.autoAnswerAt && <AutoAnswerCountdown at={request.autoAnswerAt} />}
            <Button size="sm" variant="secondary" disabled={busy} onClick={skip}>
              {t('question.skip')}
            </Button>
            <Button
              size="sm"
              disabled={busy || !client}
              onClick={() => next()}
              data-action={last ? 'question-submit' : 'question-next'}
            >
              {t(last ? 'question.submit' : 'question.next')}
              <Kbd primary>{IS_MAC ? '⌘↵' : 'Ctrl+↵'}</Kbd>
            </Button>
          </footer>
        </div>
      </Collapse>
    </section>
  );
}

/** 离 Host 按推荐回答还有多久（0.72.0），每秒刷新。 */
function AutoAnswerCountdown({ at }: { at: string }) {
  const deadline = Date.parse(at);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const remaining = Math.ceil(Math.max(0, deadline - now) / 1000) * 1000;
  return (
    <p className="mr-auto text-xs text-muted-foreground tabular-nums" data-auto-answer={at}>
      {t('question.autoAnswer', { time: formatDuration(remaining) })}
    </p>
  );
}

function OptionRow({
  label,
  description,
  number,
  multi,
  recommended = false,
  checked,
  onToggle,
  children,
}: {
  label: string;
  description?: string | undefined;
  number: number;
  multi: boolean;
  recommended?: boolean;
  checked: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const content = (
    <>
      {multi && (
        <Checkbox id={id} checked={checked} onCheckedChange={onToggle} className="mt-0.5" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">
          {label}
          {recommended && (
            <span className="ml-1.5 rounded-sm bg-muted px-1 align-[1px] text-2xs leading-4 font-medium text-foreground">
              {t('question.recommended')}
            </span>
          )}
        </span>
        {description && (
          <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
        )}
      </span>
      <kbd
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border font-sans text-muted-foreground"
      >
        {number}
      </kbd>
    </>
  );
  return (
    <div
      data-option={label}
      className={cn(
        'rounded-lg transition-[background-color,box-shadow] duration-150 ease-smooth',
        checked
          ? 'bg-selected ring-1 ring-selected-border ring-inset'
          : 'bg-muted/50 hover:bg-muted',
      )}
    >
      {multi ? (
        <label
          htmlFor={id}
          className="flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2.5 text-left"
        >
          {content}
        </label>
      ) : (
        <button
          type="button"
          aria-pressed={checked}
          onClick={onToggle}
          className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:focus-ring"
        >
          {content}
        </button>
      )}
      {children && <div className="px-3 pb-2.5">{children}</div>}
    </div>
  );
}
