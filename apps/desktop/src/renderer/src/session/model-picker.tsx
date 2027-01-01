import {
  type AccountState,
  type ProviderModel,
  type ProviderProfile,
  resolveProviderModels,
} from '@wevir/protocol';
import { cn } from 'cn';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Search,
  Zap,
} from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react';
import { AccountBadge } from '@/components/account-badge';
import { IconButton } from '@/components/icon-button';
import { ProviderLogo } from '@/components/provider-logo';
import { ScrollFade } from '@/components/scroll-fade';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  accountOfProvider,
  hasSiblingAccounts,
  isPickable,
  pickerOrder,
  sourceOf,
  sourceTitle,
} from '@/data/sources';
import { useAccounts } from '@/data/workbench-data';
import { ParticleFlow } from '@/fx/particle-flow';
import { type PlainMessageKey, t } from '@/i18n';
import { modelLogo } from '@/settings/model-logo';
import { providerLogo } from '@/settings/provider-catalog';
import { DEEPSEEK_DEFAULT_MODELS } from '@/settings/provider-presets';
import { carryEffort } from './effort';
import { isFast, supportsFast } from './fast-mode';
import { useEffortShortcuts } from './use-effort-shortcuts';

/**
 * 选中的模型：哪个 Provider 的哪个模型，推理档位（省略表示模型的默认档位），快速模式（0.148.0，省略表示模型的默认，见
 * fast-mode.ts）。
 */
export interface ModelChoice {
  providerId: string;
  modelId: string;
  reasoningEffort?: string;
  fast?: boolean;
}

/** Provider 能选的模型：DeepSeek 官方没列模型时是默认模型（providers.md §2.2）。 */
export function modelsOf(provider: ProviderProfile): ProviderModel[] {
  if (provider.models.length > 0) return resolveProviderModels(provider);
  return DEEPSEEK_DEFAULT_MODELS.map((id) => ({ id }));
}

function modelName(model: ProviderModel | undefined, fallback: string): string {
  return model?.displayName ?? model?.id ?? fallback;
}

const EFFORT_LABELS: Record<string, PlainMessageKey> = {
  off: 'subagent.effort.off',
  minimal: 'subagent.effort.minimal',
  low: 'subagent.effort.low',
  medium: 'subagent.effort.medium',
  high: 'subagent.effort.high',
  xhigh: 'subagent.effort.xhigh',
  max: 'subagent.effort.max',
  ultra: 'subagent.effort.ultra',
};

export function effortLabel(effort: string | undefined): string {
  if (effort === undefined) return t('model.effort.default');
  const key = EFFORT_LABELS[effort];
  return key ? t(key) : effort;
}

/**
 * 输入框右下角的模型选择（U8，照 Codex 桌面端）：芯片写着模型与思考力度；点开是思考力度的滑块，点模型名换到模型列表。
 * 新会话（首页、草稿页）能在全部 Provider 的模型里选；已有会话 `lockProvider`，在它的 Provider 里换（协议 0.9.0 的
 * `session.configure`，Host 不支持时 `readOnly`，只显示），0.25.0 起 `switchable` 认可的别的来源也能选（接力，Host 新开或接着
 * 用那个来源的引擎会话），其余置灰。0.19.0 起来自订阅的模型在芯片与列表里带软件标志（data/sources.ts），停用的 Provider 与没
 * 登录的订阅不列出。
 */
export function ModelPicker({
  providers,
  value,
  lockProvider = false,
  switchable,
  readOnly = false,
  effortShortcuts = false,
  onChange,
  onPreview,
}: {
  providers: readonly ProviderProfile[];
  value: ModelChoice;
  lockProvider?: boolean;
  /** 已有会话（`lockProvider`）能接力过去的别的 Provider（0.25.0）；省略时都不能。 */
  switchable?: (provider: ProviderProfile) => boolean;
  readOnly?: boolean;
  effortShortcuts?: boolean;
  onChange: (next: ModelChoice) => void;
  onPreview?: (next: ModelChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'effort' | 'models'>('effort');
  const returnToComposer = useRef(false);
  const accounts = useAccounts();
  const provider = providers.find((candidate) => candidate.id === value.providerId);
  const model = provider && modelsOf(provider).find((candidate) => candidate.id === value.modelId);
  const logo = modelLogo(provider, model ?? { id: value.modelId });
  const efforts = model?.reasoningEfforts ?? [];
  const effectiveEffort = value.reasoningEffort ?? model?.defaultReasoningEffort;
  useEffortShortcuts(effortShortcuts && !readOnly, efforts, effectiveEffort, (reasoningEffort) =>
    onChange({ ...value, reasoningEffort }),
  );
  const fastAvailable = supportsFast(provider, value.modelId);
  const fast = isFast(provider, value);
  const name = modelName(model, value.modelId);
  const source = provider && sourceOf(provider);
  // 同一来源有多个账号时（0.63.0）芯片在标志后面带账号的角标；没设标签时与只有一个账号一样。
  const account = provider && accountOfProvider(provider, accounts);

  // 快速模式的闪电在芯片最前面；弹层定位到闪电之后的部分（anchorRef）。芯片都靠右放，开关快速模式时这部分不动，弹层与滑块
  // 也就不跟着芯片变宽而平移。
  const anchorRef = useRef<HTMLSpanElement>(null);
  const openingWidth = useRef(0);
  const chip = (trailing?: ReactNode) => (
    <>
      {fast && (
        <Zap
          aria-hidden
          className="size-3 shrink-0 fill-current text-foreground"
          data-testid="model-picker-fast"
        />
      )}
      <span
        ref={anchorRef}
        className="inline-flex min-w-0 items-center gap-1.5 self-stretch overflow-hidden @max-[30rem]/composer:gap-1"
      >
        {logo && <ProviderLogo logo={logo} className="size-3.5 shrink-0" />}
        <AccountBadge label={account?.label} size="sm" />
        <span className="truncate">{name}</span>
        {(efforts.length > 0 || effectiveEffort !== undefined) && (
          <span
            className={cn(
              'shrink-0 text-muted-foreground @max-[16rem]/actions:hidden',
              effectiveEffort === 'ultra' && 'effort-ultra',
            )}
          >
            {effortLabel(effectiveEffort)}
          </span>
        )}
        {trailing}
      </span>
    </>
  );
  const chipClass =
    'inline-flex h-6 max-w-64 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs text-soft-foreground outline-none transition-colors duration-150';

  if (readOnly) {
    return (
      <span className={chipClass} data-testid="model-picker" data-source={source?.kind ?? 'api'}>
        {chip()}
      </span>
    );
  }

  const choose = (providerId: string, next: ProviderModel, preview: boolean) => {
    setOpen(false);
    const showPreview = preview && onPreview && providerId !== value.providerId;
    returnToComposer.current = !showPreview;
    if (providerId === value.providerId && next.id === value.modelId) return;
    const effort = carryEffort(value.reasoningEffort, next.reasoningEfforts);
    const choice = {
      providerId,
      modelId: next.id,
      ...(effort !== undefined && { reasoningEffort: effort }),
      ...(fast && next.supportsFast && { fast: true }),
    };
    if (showPreview) onPreview(choice);
    else onChange(choice);
  };

  return (
    <Popover
      open={open}
      onOpenChangeComplete={(open) => !open && setView('effort')}
      onOpenChange={(open) => {
        if (open) {
          returnToComposer.current = false;
          if (anchorRef.current)
            openingWidth.current = anchorRef.current.getBoundingClientRect().width;
        }
        setOpen(open);
      }}
    >
      <PopoverTrigger
        data-testid="model-picker"
        data-source={source?.kind ?? 'api'}
        aria-label={t('model.picker.label', { model: name })}
        render={
          <Button
            variant="ghost"
            size="xs"
            className="max-w-64 shrink gap-1.5 @max-[30rem]/composer:gap-1 @max-[30rem]/composer:px-1"
          />
        }
      >
        {chip(
          <ChevronDown
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground @max-[14rem]/actions:hidden"
          />,
        )}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        anchor={anchorRef}
        finalFocus={() =>
          returnToComposer.current
            ? (anchorRef.current?.closest('[data-composer]')?.querySelector('textarea') ?? true)
            : true
        }
        // 按钮靠右，换档时补偿中心点的偏移，避免滑块在指针下移动。
        alignOffset={({ anchor }) => (anchor.width - openingWidth.current) / 2}
        className="w-72 gap-0 p-0"
      >
        {view === 'effort' ? (
          <div className="flex flex-col gap-3 p-3 animate-in duration-150 fade-in">
            <div className="flex items-center gap-1">
              {fastAvailable ? (
                <FastToggle on={fast} onChange={(next) => onChange({ ...value, fast: next })} />
              ) : (
                <span aria-hidden className="size-6 shrink-0" />
              )}
              <button
                type="button"
                onClick={() => setView('models')}
                className="inline-flex min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-0.5 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:focus-ring"
                data-action="choose-model"
              >
                <span className="truncate">{name}</span>
                <span
                  className={cn(
                    'shrink-0 font-normal',
                    effectiveEffort === 'ultra' ? 'effort-ultra' : 'text-muted-foreground',
                  )}
                  data-testid="model-picker-effort"
                >
                  {efforts.length > 0 || effectiveEffort !== undefined
                    ? effortLabel(effectiveEffort)
                    : t('model.effort.fixed')}
                </span>
                <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
              <IconButton
                label={t('model.effort.reset')}
                size="icon-xs"
                className="text-muted-foreground"
                disabled={value.reasoningEffort === undefined}
                onClick={() => {
                  const { reasoningEffort: _cleared, ...rest } = value;
                  onChange(rest);
                }}
              >
                <RotateCcw />
              </IconButton>
            </div>
            {efforts.length > 0 && (
              <EffortSlider
                efforts={efforts}
                value={effectiveEffort}
                onChange={(effort) => onChange({ ...value, reasoningEffort: effort })}
              />
            )}
          </div>
        ) : (
          <ModelList
            providers={pickerOrder(
              providers.filter(
                (candidate) => candidate.id === value.providerId || isPickable(candidate, accounts),
              ),
            )}
            locked={(candidate) =>
              lockProvider &&
              candidate.id !== value.providerId &&
              !(switchable?.(candidate) ?? false)
            }
            value={value}
            onBack={() => setView('effort')}
            onChoose={choose}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

export function modelGroups(
  providers: readonly ProviderProfile[],
  accounts: readonly AccountState[] | undefined,
  needle = '',
) {
  return providers
    .map((provider) => {
      const source = sourceOf(provider);
      // 同一来源的多个账号（0.63.0）：组头写账号的角标与邮箱；没设标签的添加的账号组名带序号（“Claude 2”）。
      const account = accountOfProvider(provider, accounts);
      const label = !source
        ? provider.displayName
        : account?.label !== undefined
          ? t(source.name)
          : sourceTitle(provider, accounts, t(source.name));
      const email = hasSiblingAccounts(provider, accounts) ? account?.email : undefined;
      const models = modelsOf(provider).filter(
        (model) =>
          needle === '' ||
          modelName(model, model.id).toLowerCase().includes(needle) ||
          model.id.toLowerCase().includes(needle) ||
          label.toLowerCase().includes(needle) ||
          (account?.label?.toLowerCase().includes(needle) ?? false) ||
          (email?.toLowerCase().includes(needle) ?? false),
      );
      return { provider, source, label, badge: account?.label, email, models };
    })
    .filter((group) => group.models.length > 0);
}

export function ModelGroupHeader({
  group: { provider, source, label, badge, email },
  locked,
  exhausted,
}: {
  group: ReturnType<typeof modelGroups>[number];
  locked?: boolean;
  exhausted?: boolean | undefined;
}) {
  return (
    <h3 className="flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
      <ProviderLogo
        logo={source?.logo ?? providerLogo(provider)}
        fallback={label}
        className={cn('size-3.5', locked && 'opacity-50')}
      />
      <span className={cn('min-w-0 truncate', email !== undefined && 'shrink-0')}>{label}</span>
      <AccountBadge label={badge} size="sm" />
      {email !== undefined && (
        <span className="min-w-0 truncate text-muted-foreground/80" data-account-email>
          {email}
        </span>
      )}
      {exhausted && (
        <span className="ml-auto shrink-0 text-2xs leading-4" data-exhausted>
          {t('model.picker.exhausted')}
        </span>
      )}
      <span
        className={cn(
          'shrink-0 rounded-sm border border-border px-1 text-2xs leading-4 tracking-wide',
          !exhausted && 'ml-auto',
        )}
      >
        {t(source ? 'model.picker.subscription' : 'model.picker.api')}
      </span>
    </h3>
  );
}

/**
 * 模型列表（0.19.0 起混合全部来源）：顶上是搜索；按 Provider 分组，订阅来源在前、组头写软件名与“订阅”，每行左边是软件标志；
 * API 的组头是服务的标志与“API”，每行按型号识别厂商。已有会话里不能接力过去的来源（`locked`）置灰。额度用完的卡片（0.143.0）也用它：
 * `exhausted` 里的来源组头标“已用完”，没有 `onBack` 时不带返回。
 */
export function ModelList({
  providers,
  locked: isLocked,
  exhausted,
  value,
  onBack,
  onChoose,
}: {
  providers: readonly ProviderProfile[];
  locked: (provider: ProviderProfile) => boolean;
  exhausted?: ReadonlySet<string>;
  value: ModelChoice;
  onBack?: () => void;
  onChoose: (providerId: string, model: ProviderModel, preview: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const accounts = useAccounts();
  const needle = query.trim().toLowerCase();
  const groups = modelGroups(providers, accounts, needle);

  return (
    <div className="flex max-h-[26rem] flex-col animate-in duration-150 fade-in slide-in-from-right-2">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-1.5">
        {onBack !== undefined && (
          <IconButton label={t('model.picker.back')} size="icon-xs" onClick={onBack}>
            <ChevronLeft />
          </IconButton>
        )}
        <Search
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground',
            onBack === undefined ? 'ml-1.5' : 'ml-0.5',
          )}
        />
        <input
          // biome-ignore lint/a11y/noAutofocus: 打开模型列表就是要找模型。
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            if (
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.repeat ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            ) {
              event.stopPropagation();
              return;
            }
            // 额度卡片复用列表，选择会直接发送继续消息，须明确点选。
            if (event.key !== 'Enter' || !needle || !onBack) return;
            event.preventDefault();
            const matches = groups.filter(({ provider }) => !isLocked(provider));
            const [group] = matches;
            if (matches.length === 1 && group?.models.length === 1 && group.models[0])
              onChoose(group.provider.id, group.models[0], false);
          }}
          placeholder={t('model.picker.search')}
          aria-label={t('model.picker.search')}
          className="h-8 min-w-0 flex-1 bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground"
          data-testid="model-search"
        />
      </div>
      <ScrollFade className="overflow-y-auto p-1.5 [--scroll-fade-size:16px]">
        {groups.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            {t('model.picker.empty')}
          </p>
        )}
        {groups.map((group) => {
          const { provider, source, models } = group;
          const locked = isLocked(provider);
          return (
            <section
              key={provider.id}
              className="pb-1 last:pb-0"
              data-provider-group={provider.id}
              data-source={source?.kind ?? 'api'}
            >
              <ModelGroupHeader
                group={group}
                locked={locked}
                exhausted={exhausted?.has(provider.id)}
              />
              <ul>
                {models.map((model) => {
                  const selected = provider.id === value.providerId && model.id === value.modelId;
                  return (
                    <li key={model.id}>
                      <Button
                        variant="ghost"
                        type="button"
                        aria-pressed={selected}
                        disabled={locked}
                        data-model-id={model.id}
                        onClick={(event) => onChoose(provider.id, model, event.shiftKey)}
                        className={cn(
                          'h-8 w-full justify-start gap-2 px-2 text-left',
                          selected && 'font-medium',
                        )}
                      >
                        <ProviderLogo
                          logo={modelLogo(provider, model)}
                          fallback={modelName(model, model.id)}
                          className={cn('size-3.5 shrink-0', locked && 'opacity-50 grayscale')}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {modelName(model, model.id)}
                        </span>
                        {selected && <Check aria-hidden className="size-4 shrink-0" />}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </ScrollFade>
    </div>
  );
}

/**
 * 快速模式的开关（0.148.0，照 Codex 桌面端）：弹层左上角的闪电，开着时是滑块的蓝、实心；提示写速度与用量的取舍。只在模型
 * `supportsFast` 时出现（fast-mode.ts）。
 */
function FastToggle({ on, onChange }: { on: boolean; onChange: (next: boolean) => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('model.fast.label')}
            aria-pressed={on}
            data-testid="fast-toggle"
            className={cn(
              'shrink-0',
              on ? 'text-effort-fill hover:text-effort-fill' : 'text-muted-foreground',
            )}
            onClick={() => onChange(!on)}
          />
        }
      >
        <Zap className={cn('transition-[fill] duration-150', on && 'fill-current')} />
      </TooltipTrigger>
      <TooltipContent side="top" className="flex-col items-start gap-0">
        <span>{t('model.fast.label')}</span>
        <span className="opacity-70">{t('model.fast.tradeoff')}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * 思考力度的滑块（照 Codex 桌面端）：胶囊轨道，每一档是一个停靠点；已选的一段是蓝色，里面有流动的白色粒子（fx/particle-flow.tsx）；
 * 白色圆钮停在当前档（没选时在最左、填充为空）。点、拖与方向键都能换；填充按裁剪露出，粒子层不随档位重排。
 */
function EffortSlider({
  efforts,
  value,
  onChange,
}: {
  efforts: readonly string[];
  value: string | undefined;
  onChange: (effort: string) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const index = value === undefined ? -1 : efforts.indexOf(value);
  const last = Math.max(1, efforts.length - 1);
  const position = index < 0 ? 0 : index / last;

  const pick = (clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left - 12) / (rect.width - 24)));
    const next = efforts[Math.round(ratio * (efforts.length - 1))];
    if (next !== undefined && next !== value) onChange(next);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pick(event.clientX);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? -1
          : 0;
    if (step === 0) return;
    event.preventDefault();
    const next =
      efforts[Math.min(efforts.length - 1, Math.max(0, (index < 0 ? -1 : index) + step))];
    if (next !== undefined && next !== value) onChange(next);
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={t('model.effort.label')}
      aria-valuemin={0}
      aria-valuemax={efforts.length - 1}
      aria-valuenow={Math.max(0, index)}
      aria-valuetext={effortLabel(value)}
      data-testid="effort-slider"
      onPointerDown={onPointerDown}
      onPointerMove={(event) => event.buttons === 1 && pick(event.clientX)}
      onKeyDown={onKeyDown}
      className="group relative h-7 cursor-pointer touch-none rounded-full bg-muted ring-1 ring-border/60 ring-inset outline-none focus-visible:focus-ring"
    >
      <span
        aria-hidden
        className="absolute inset-0 overflow-hidden rounded-full bg-effort-fill transition-[clip-path] duration-(--spring-snap-duration) ease-spring-snap"
        style={{
          // 默认档留 0.01px 而不是整段裁掉：刚挂上、从没画过的元素裁成空区域时，Chromium 不过渡第一次的 clip-path，
          // 蓝底会一下跳到位、滑块随后才跟上（换模型后最常见）。
          clipPath:
            index < 0
              ? 'inset(0 calc(100% - 0.01px) 0 0 round 9999px)'
              : `inset(0 calc(100% - (${position} * (100% - 1.75rem) + 1.75rem)) 0 0 round 9999px)`,
        }}
      >
        <ParticleFlow active={index >= 0} />
      </span>
      {efforts.map((effort, stop) => (
        <span
          key={effort}
          aria-hidden
          className={cn(
            'absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors',
            stop <= index ? 'bg-effort-thumb/75' : 'bg-muted-foreground/50',
          )}
          style={{ left: `calc(${stop / last} * (100% - 1.75rem) + 0.875rem)` }}
        />
      ))}
      <span
        aria-hidden
        className="absolute top-0.5 size-6 rounded-full bg-effort-thumb shadow-sm ring-1 ring-foreground/8 transition-[left,scale] duration-(--spring-snap-duration) ease-spring-snap group-active:scale-105"
        style={{ left: `calc(${position} * (100% - 1.75rem) + 0.125rem)` }}
      />
    </div>
  );
}
