// 阻塞决定突出问题，可选操作平铺。没有最终正文时才补回顾。

import type { TranscriptWrapUp } from '@wevir/client-sdk';
import type { TurnId } from '@wevir/protocol';
import { cn } from 'cn';
import { X } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { dismissWrapUpCard, useWrapUpDismissed } from '@/data/dismissed-wrap-ups';
import { t } from '@/i18n';
import { useMessageActions } from './message-actions';
import { wrapUpCardOf } from './wrap-up-model';

export function WrapUpCard({
  turnId,
  wrapUp,
  hasAnswer,
}: {
  turnId: TurnId;
  wrapUp: TranscriptWrapUp;
  hasAnswer: boolean;
}) {
  const { wrapUp: actions } = useMessageActions();
  // 点过的按钮：新回合开始之前不能再点（发送失败时清掉）。
  const [sent, setSent] = useState<number>();
  const dismissed = useWrapUpDismissed(turnId);
  const card = wrapUpCardOf(wrapUp);
  if (card === undefined || dismissed) return null;
  const enabled = actions?.lastTurnId === turnId && sent === undefined;
  return (
    <section
      aria-label={t('wrapUp.title')}
      data-testid={wrapUp.blocked ? 'wrap-up-card' : 'wrap-up-actions'}
      className={cn(
        'relative mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 pr-7 text-sm',
        wrapUp.blocked && 'rounded-lg border border-border py-3 pr-8 pl-3',
      )}
    >
      <IconButton
        label={t('common.close')}
        size="icon-xs"
        className="absolute top-1.5 right-1.5"
        data-wrap-up-dismiss
        onClick={() => dismissWrapUpCard(turnId)}
      >
        <X />
      </IconButton>
      {!hasAnswer && <p className="w-full break-words text-muted-foreground">{card.recap}</p>}
      <p
        className={cn(
          'min-w-0 break-words',
          wrapUp.blocked ? 'w-full font-medium text-foreground' : 'text-muted-foreground',
        )}
      >
        {card.ask}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {card.actions.map((action, index) => (
          <Tooltip key={action.label}>
            <TooltipTrigger
              render={
                <Button
                  size={wrapUp.blocked ? 'sm' : 'xs'}
                  variant={wrapUp.blocked && index === 0 ? 'default' : 'secondary'}
                  disabled={!enabled}
                  data-wrap-up-action={index}
                  onClick={async () => {
                    if (!enabled || actions === undefined) return;
                    setSent(index);
                    if (!(await actions.send(action.message))) setSent(undefined);
                  }}
                />
              }
            >
              {action.label}
            </TooltipTrigger>
            <TooltipContent className="line-clamp-6 block whitespace-pre-wrap break-words">
              {action.message}
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
    </section>
  );
}
