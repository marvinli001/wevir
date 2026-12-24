// 改写自 kuratlielia/uiarc registry/components/button/button.tsx 与 button.module.css
// 来源提交 869eddfb43d9ceb2f51a32478e909944ad494e8b · MIT License · Copyright (c) 2026 Elia Kuratli
// 圆形主按钮沿用 Wevir 的 Button，图标在同一格里换场。

import { cn } from 'cn';
import { ArrowUp, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { t } from '@/i18n';
import { composerPrefs, sendKeyLabel } from './composer-prefs';

export type ComposerAction = 'send' | 'refine' | 'stop' | 'steer' | 'queue' | 'redirect';

const ACTION_LABELS = {
  send: 'session.send',
  refine: 'plan.refine',
  stop: 'session.stop',
  steer: 'session.sendSteer',
  queue: 'session.sendQueue',
  redirect: 'session.sendRedirect',
} as const;

type Glyph = 'send' | 'stop' | 'loading';

/** 叠在同一格里的一个图标：进入时从 85% 放大，离开时快速淡出。 */
function Phase({ on, children }: { on: boolean; children: React.ReactNode }) {
  return (
    <span
      aria-hidden
      data-on={on || undefined}
      className={cn(
        'flex items-center justify-center transition-[opacity,scale]',
        on
          ? 'duration-(--arc-duration-press) ease-(--arc-ease-press)'
          : 'scale-85 opacity-0 duration-(--arc-duration-instant) ease-smooth',
      )}
    >
      {children}
    </span>
  );
}

/** 等待 Host 接收消息时保留焦点，阻止重复发送。 */
export function ComposerButton({
  action,
  loading = false,
  disabled,
  onClick,
}: {
  action: ComposerAction;
  loading?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const label = t(ACTION_LABELS[action]);
  const glyph: Glyph = loading ? 'loading' : action === 'stop' ? 'stop' : 'send';
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon"
            type="button"
            aria-label={label}
            aria-busy={loading || undefined}
            aria-disabled={loading || undefined}
            disabled={disabled}
            data-composer-action={action}
            onClick={loading ? undefined : onClick}
            className="rounded-full max-sm:min-h-9 max-sm:min-w-9"
          />
        }
      >
        <span className="grid place-items-center *:[grid-area:1/1]">
          <Phase on={glyph === 'send'}>
            <ArrowUp className="size-4" strokeWidth={2.25} />
          </Phase>
          <Phase on={glyph === 'stop'}>
            <Square className="size-3 fill-current" />
          </Phase>
          <Phase on={glyph === 'loading'}>
            {glyph === 'loading' && (
              <span className="size-3.5 animate-[spin_0.7s_linear_infinite] rounded-full border-[1.5px] border-current border-r-transparent" />
            )}
          </Phase>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        <kbd className="ml-1.5 font-sans opacity-70">
          {action === 'stop' ? 'Esc' : sendKeyLabel(composerPrefs.get().sendShortcut)}
        </kbd>
      </TooltipContent>
    </Tooltip>
  );
}
