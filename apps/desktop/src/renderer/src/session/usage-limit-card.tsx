// 用量上限的卡片（0.119.0）：回合因订阅账号的用量上限失败时代替错误部件，照 Claude Code 桌面版的会话上限卡片——哪个窗口用完了、
// 什么时候重置，“额度恢复后自动继续”默认勾着（Host 在回合失败时就排上，用户可以取消），Host 在重置之后替用户发一条继续消息（消息流
// 里不显示），卡片写出发出的时刻。每周额度等一天之后才重置的没有勾选。0.143.0 起还有“换模型继续”：点开是输入框模型菜单的列表，额度也用完的来源排在后面、标出来；选好后
// Host 换模型（别的来源时接力），替用户发一条继续消息。重连进度（`retry` 部件）也在这里：一行“正在重新连接 2/5”，点开是断开的原因。

import { type ChatPartOf, usageLimitState } from '@wevir/client-sdk';
import type { TurnId } from '@wevir/protocol';
import { cn } from 'cn';
import { ChevronRight, Gauge, RotateCw, Shuffle } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { Collapse } from '@/components/collapse';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAccounts, useWorkbenchProviders } from '@/data/workbench-data';
import { currentLocale, t } from '@/i18n';
import { paths } from '@/routes/paths';
import { resetLabel, windowName } from '@/settings/chatgpt-account-model';
import { modelLabel } from './handoff-model';
import { type MessageActions, useMessageActions } from './message-actions';
import { ModelList } from './model-picker';
import { switchTargets } from './usage-limit-model';

/** 回合因用量上限失败的错误部件（有 `usageLimit`）。 */
export function UsageLimitCard({ part }: { part: ChatPartOf<'error'> }) {
  const { autoContinue, switchModel, routing } = useMessageActions();
  const providers = useWorkbenchProviders();
  const accounts = useAccounts();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const limit = part.usageLimit;
  if (limit === undefined) return null;
  const title =
    limit.windowMinutes === undefined
      ? t('usageLimit.title')
      : t('usageLimit.titleWindow', {
          window: windowName({ usedPercent: 100, windowMinutes: limit.windowMinutes }),
        });
  const resets = resetLabel(limit.resetsAt);
  const { armed, toggleable } = usageLimitState(part, autoContinue);
  const toggle = (enabled: boolean) => {
    if (autoContinue === undefined || part.turnId === undefined) return;
    setBusy(true);
    void autoContinue.set(part.turnId, enabled).finally(() => setBusy(false));
  };
  return (
    <div
      role="note"
      className="my-2 flex gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5 text-sm shadow-xs"
      data-usage-limit={part.turnId}
      data-auto-continue={armed !== undefined || undefined}
    >
      <Gauge aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 font-medium">
            {title}
            {resets !== undefined && (
              <span className="font-normal text-muted-foreground"> · {resets}</span>
            )}
          </p>
          {switchModel !== undefined &&
            part.turnId !== undefined &&
            switchModel.lastTurnId === part.turnId &&
            part.resumedAt === undefined && (
              <SwitchModelButton switchModel={switchModel} turnId={part.turnId} />
            )}
        </div>
        {routing?.enabled && part.routedTo && (
          <p className="mt-2 text-xs text-foreground" data-testid="usage-limit-routed">
            {t('usageLimit.routed', {
              target: modelLabel(
                providers ?? [],
                part.routedTo.providerId,
                part.routedTo.modelId,
                accounts,
              ),
            })}
          </p>
        )}
        {(toggleable || armed !== undefined) && (
          <label className="mt-2 flex w-fit items-center gap-2 text-sm">
            <Checkbox
              size="sm"
              checked={armed !== undefined}
              disabled={busy || !toggleable}
              onCheckedChange={(checked) => toggle(checked)}
              data-testid="usage-limit-auto-continue"
            />
            {t('usageLimit.autoContinue')}
          </label>
        )}
        {armed !== undefined && (
          <p className="mt-1 text-xs text-muted-foreground" data-resume-at={armed.resumeAt}>
            {t('usageLimit.resumeAt', { time: clockLabel(armed.resumeAt) })}
          </p>
        )}
        {part.resumedAt !== undefined && (
          <p className="mt-1 text-xs text-muted-foreground" data-resumed-at={part.resumedAt}>
            {t('usageLimit.resumed', { time: clockLabel(part.resumedAt) })}
          </p>
        )}
        {routing !== undefined && (
          <Button
            variant="ghost"
            size="xs"
            className="mt-1 -ml-1.5"
            data-testid="usage-limit-routing"
            onClick={() => void navigate(paths.settings('routing'))}
          >
            {t('settings.tab.routing')}
          </Button>
        )}
        <p className="mt-1.5 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
          {part.message}
        </p>
      </div>
    </div>
  );
}

/**
 * “换模型继续”：标题行右侧的按钮，点开是模型列表，选了与碰到上限的不同的模型就换过去并继续；会话已经在输入框换成了选的模型时
 * Host 不再换，直接继续。
 */
function SwitchModelButton({
  switchModel,
  turnId,
}: {
  switchModel: NonNullable<MessageActions['switchModel']>;
  turnId: TurnId;
}) {
  const accounts = useAccounts();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const { value } = switchModel;
  const targets = switchTargets(switchModel.providers, accounts, value.providerId);
  const choose = (providerId: string, modelId: string) => {
    setOpen(false);
    if (providerId === value.providerId && modelId === value.modelId) return;
    setBusy(true);
    void switchModel.run(turnId, { providerId, modelId }).finally(() => setBusy(false));
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={busy}
        data-testid="usage-limit-switch-model"
        className={cn(buttonVariants({ size: 'xs', variant: 'outline' }), '-my-0.5 shrink-0')}
      >
        <Shuffle aria-hidden />
        {t('usageLimit.switchModel')}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={6} className="w-72 gap-0 p-0">
        <ModelList
          providers={targets.providers}
          exhausted={targets.exhausted}
          locked={(provider) => !switchModel.switchable(provider)}
          value={value}
          onChoose={(providerId, model) => choose(providerId, model.id)}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * 引擎在重连（`retry` 部件）：`active` 时是进行中的回合的最后一项，写“正在重新连接 2/5”并闪动，之后写“重新连接 2/5”。有原因时
 * 右边一个箭头，点开显示原文，同 Codex 桌面端。
 */
export function RetryRow({ part, active }: { part: ChatPartOf<'retry'>; active: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || !part.retryAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, part.retryAt]);
  const counted = part.attempt !== undefined && part.maxAttempts !== undefined;
  const label = counted
    ? t(active ? 'retry.active' : 'retry.done', {
        attempt: part.attempt ?? 0,
        max: part.maxAttempts ?? 0,
      })
    : t(active ? 'retry.activePlain' : 'retry.donePlain');
  return (
    <div className="my-1.5 text-sm text-muted-foreground" data-retry={active ? 'active' : 'done'}>
      <button
        type="button"
        className="flex items-center gap-1.5 rounded-md py-0.5 transition-colors hover:text-foreground outline-none focus-visible:focus-ring disabled:pointer-events-none"
        disabled={part.reason === undefined}
        aria-expanded={part.reason === undefined ? undefined : open}
        aria-controls={part.reason === undefined ? undefined : id}
        onClick={() => setOpen((value) => !value)}
      >
        <RotateCw aria-hidden className={cn('size-3.5', active && 'animate-spin')} />
        <span className={cn(active && 'shimmer')}>{label}</span>
        {active && part.reason?.match(/HTTP [45]\d\d/)?.[0]}
        {active && part.retryAt && part.retryAt > now && (
          <span>{Math.ceil((part.retryAt - now) / 1000)} s</span>
        )}
        {part.reason !== undefined && (
          <ChevronRight
            aria-hidden
            className={cn(
              'size-3.5 opacity-70 transition-transform duration-200 ease-expand',
              open && 'rotate-90',
            )}
          />
        )}
      </button>
      <Collapse open={open && part.reason !== undefined} id={id}>
        <p className="mt-1 ml-5 font-mono text-xs break-words whitespace-pre-wrap">{part.reason}</p>
      </Collapse>
    </div>
  );
}

/** 一个时刻：今天的只写时分，别的天带上月日。 */
function clockLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const time = at.toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === now.toDateString()) return time;
  const date = at.toLocaleDateString(currentLocale(), { month: 'short', day: 'numeric' });
  return `${date} ${time}`;
}
