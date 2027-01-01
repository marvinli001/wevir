import type { Transcript } from '@wevir/client-sdk';
import type { TodoItem } from '@wevir/protocol';
import { cn } from 'cn';
import { ChevronRight, CircleCheck, CircleDashed, CircleDot, LoaderCircle } from 'lucide-react';
import { useId } from 'react';
import { Collapse } from '@/components/collapse';
import { Hint } from '@/components/hint';
import { AnimatedHeight } from '@/components/transition-content';
import { t } from '@/i18n';
import { useFold } from './fold-state';
import {
  TODO_FOLD_THRESHOLD,
  type TodoStatus,
  type TurnTodos,
  todoProgress,
  todoRowState,
  turnRecap,
  visibleTodos,
} from './todo-model';

/**
 * 进行中只露出进度与当前项。结束后整份清单随过程收起，展开时短清单直接列出，长清单保留独立开关。
 */
export function TurnTodoCard({ todos, running }: { todos: TurnTodos; running: number }) {
  return <TodoCard key={todos.turnId} todos={todos} running={todos.active ? running : 0} />;
}

function TodoCard({ todos, running }: { todos: TurnTodos; running: number }) {
  const [open, setOpen] = useFold(`todos:${todos.turnId}`, false);
  const id = useId();
  const progress = todoProgress(todos.items, todos.finishedWell);
  return (
    <section aria-label={t('todo.title')} data-testid="todo-card" className="mt-2 min-w-0">
      {(todos.active || todos.items.length > TODO_FOLD_THRESHOLD) && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="mb-1 flex min-h-6 w-full items-center gap-2 rounded-md text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 shrink-0 transition-transform duration-200 ease-expand',
              open && 'rotate-90',
            )}
          />
          {t('todo.title')}
          <span className="tabular-nums">
            {progress.done}/{progress.total}
          </span>
          {todos.active && !open && progress.current && (
            <span className="truncate text-foreground">{progress.current.content}</span>
          )}
          {!open && running > 0 && (
            <span className="ml-auto truncate">{t('todo.runningTasks', { count: running })}</span>
          )}
        </button>
      )}
      <Collapse open={!todos.active || open} id={id}>
        <AnimatedHeight contentKey={String(open)}>
          <ul>
            {visibleTodos(todos, todos.active || open).map((item, index) => (
              <TodoRow
                // biome-ignore lint/suspicious/noArrayIndexKey: 清单整体替换，没有稳定 ID。
                key={index}
                item={item}
                turnActive={todos.active}
                finishedWell={todos.finishedWell}
                running={running}
              />
            ))}
          </ul>
        </AnimatedHeight>
      </Collapse>
    </section>
  );
}

function TodoRow({
  item,
  turnActive,
  finishedWell,
  running,
}: {
  item: TodoItem;
  turnActive: boolean;
  finishedWell: boolean;
  running: number;
}) {
  const state = todoRowState(item, turnActive, finishedWell);
  return (
    <li data-todo-status={state} className="text-sm">
      <TodoItemRow state={state} content={item.content} running={running} />
    </li>
  );
}

/** 清单里的一项：状态图标、文字与读屏用的状态；回合清单与消息流里的静态清单共用。 */
export function TodoItemRow({
  state,
  content,
  running = 0,
}: {
  state: TodoStatus | 'stalled' | 'settled';
  content: string;
  running?: number;
}) {
  return (
    <>
      <div className="flex min-h-6 items-start gap-2 py-0.5">
        <span className="mt-0.5 shrink-0" aria-hidden>
          {state === 'completed' ? (
            <CircleCheck className="size-4 fill-foreground text-background" />
          ) : state === 'settled' ? (
            <CircleCheck className="size-4 text-muted-foreground" />
          ) : state === 'in_progress' ? (
            <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
          ) : state === 'stalled' ? (
            <CircleDot className="size-4 text-muted-foreground" />
          ) : (
            <CircleDashed className="size-4 text-muted-foreground" />
          )}
        </span>
        <span
          className={cn(
            'min-w-0',
            (state === 'completed' || state === 'settled') && 'text-soft-foreground',
          )}
        >
          <span className="sr-only">
            {t(`todo.status.${state === 'settled' ? 'completed' : state}`)}
            {t('common.colon')}
          </span>
          {content}
        </span>
      </div>
      {state === 'in_progress' && running > 0 && (
        <p className="pb-0.5 pl-6 text-xs text-muted-foreground">
          {t('todo.runningTasks', { count: running })}
        </p>
      )}
    </>
  );
}

/**
 * 审批与提问卡片最上面的“这一轮”回顾（U20，D8）：有清单时写进度，没有时写最近一个工作组的摘要，都没有时不显示。不额外调
 * 模型。
 */
export function TurnRecap({ transcript }: { transcript: Transcript }) {
  const recap = turnRecap(transcript);
  if (!recap) return null;
  let text: string;
  if (recap.kind === 'work') {
    text = t('recap.work', { summary: recap.summary });
  } else {
    const { done, total, current } = recap.progress;
    const left = total - done - (current ? 1 : 0);
    text = [
      t('recap.done', { done, total }),
      current && t('recap.current', { step: current.content }),
      left > 0 && t('recap.left', { count: left }),
    ]
      .filter(Boolean)
      .join(t('recap.separator'));
  }
  return (
    <Hint label={text} whenClipped>
      <p
        data-testid="turn-recap"
        className="truncate border-b border-border px-4 py-2 text-xs text-muted-foreground"
      >
        {text}
      </p>
    </Hint>
  );
}
