import { hostSupports } from '@wevir/client-sdk';
import { DEFAULT_HOST_SETTINGS, type RoutingSettings } from '@wevir/protocol';
import { cn } from 'cn';
import { ArrowDown, ArrowRight, GripVertical, Plus, Trash2 } from 'lucide-react';
import { Fragment, useState } from 'react';
import { IconButton } from '@/components/icon-button';
import { QuotaNode } from '@/components/quota-node';
import { Switch } from '@/components/switch';
import { buttonVariants } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useHostSettings } from '@/data/host-settings';
import { pickerOrder } from '@/data/sources';
import { useAccounts, useWorkbenchData } from '@/data/workbench-data';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { ModelList } from '@/session/model-picker';
import { lastChoice, resolveChoice } from '@/session/start-session';
import { useNow } from '@/session/use-now';
import {
  moveRoutingNode,
  type RoutingNode,
  routingMenuProviders,
  routingNodes,
} from './routing-model';
import {
  LIST_CARD,
  NoticeBanner,
  SettingsPlaceholder,
  SettingsRow,
  SettingsSection,
} from './settings-ui';

export function RoutingSettingsPage() {
  const { view } = useHostConnection();
  const host = useHostSettings();
  const data = useWorkbenchData();
  const accounts = useAccounts();
  const stored = lastChoice.use();
  const now = useNow(15_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [dragged, setDragged] = useState<number>();
  const [drop, setDrop] = useState<number>();
  const routing = host.settings.routing ?? (DEFAULT_HOST_SETTINGS.routing as RoutingSettings);
  const supported =
    view.status === 'connected' && hostSupports(view.hello.features, 'usage_limit_routing');
  const profiles = data.status === 'ready' ? data.providers : [];
  const providers = pickerOrder(profiles);
  const pickable = routingMenuProviders(providers, accounts);
  const current = resolveChoice(pickable, stored);
  // 同订阅段的顺序以 Host 的 provider.list 为准，模型菜单的品牌排序只用于选择。
  const nodes = routingNodes(profiles, accounts, current, routing, now);
  const next = routing.enabled
    ? nodes.findIndex((node) => node.section !== 'current' && !node.reason)
    : -1;
  const editable = supported && host.editable && !busy;
  const save = async (patch: Partial<RoutingSettings>) => {
    setBusy(true);
    setError(undefined);
    try {
      await host.update({ routing: { ...routing, ...patch } });
    } catch (reason) {
      setError(t('routing.failed', { error: describe(reason) }));
    } finally {
      setBusy(false);
    }
  };
  const updateNode = (node: RoutingNode, patch: Partial<RoutingSettings['chain'][number]>) => {
    const chain =
      node.chainIndex === undefined
        ? [...routing.chain, { providerId: node.providerId, ...patch }]
        : routing.chain.map((entry, index) =>
            index === node.chainIndex ? { ...entry, ...patch } : entry,
          );
    void save({ chain });
  };
  const move = (from: number, to: number) => {
    setDragged(undefined);
    setDrop(undefined);
    const chain = moveRoutingNode(routing.chain, from, to);
    if (chain !== routing.chain) void save({ chain });
  };
  const backups = nodes.filter((node) => node.section === 'backup');
  return (
    <div data-testid="routing-settings" data-enabled={routing.enabled}>
      <NoticeBanner notice={error ? { tone: 'error', text: error } : undefined} className="mb-3" />
      <SettingsSection>
        <div className={LIST_CARD}>
          <SettingsRow
            title={t('routing.enabled')}
            control={
              <Switch
                label={t('routing.enabled')}
                checked={routing.enabled}
                disabled={!editable}
                onChange={(enabled) => void save({ enabled })}
                data-action="routing-toggle"
              />
            }
          />
          <SettingsRow
            title={t('routing.preferReset')}
            control={
              <Switch
                label={t('routing.preferReset')}
                checked={routing.preferSoonestReset}
                disabled={!editable}
                onChange={(preferSoonestReset) => void save({ preferSoonestReset })}
                data-action="routing-reset"
              />
            }
          />
        </div>
      </SettingsSection>
      <SettingsSection
        title={t('routing.chain')}
        action={
          <RoutingModelMenu
            providers={pickable}
            value={current}
            disabled={!editable}
            label={t('routing.add')}
            onChoose={(providerId, modelId) => {
              const existing = routing.chain.findIndex(
                (node) => node.providerId === providerId && node.modelId === modelId,
              );
              if (existing < 0) void save({ chain: [...routing.chain, { providerId, modelId }] });
            }}
            add
          />
        }
      >
        {data.status === 'loading' ? (
          <SettingsPlaceholder className="min-h-32 max-w-56" />
        ) : data.status === 'error' ? (
          <NoticeBanner notice={{ tone: 'error', text: data.error }} />
        ) : (
          <div className="@container">
            <ol
              className="flex flex-col pb-2 [scrollbar-color:var(--scrollbar-thumb)_var(--scrollbar-track)] [scrollbar-width:thin] @min-[42rem]:flex-row @min-[42rem]:items-start @min-[42rem]:overflow-x-auto"
              aria-label={t('routing.chain')}
              data-testid="routing-chain"
            >
              {nodes.map((node, index) => {
                const backupIndex = backups.indexOf(node);
                const canDrag = editable && node.section === 'backup';
                return (
                  <Fragment key={node.key}>
                    {index > 0 && (
                      <li
                        aria-hidden
                        className={cn(
                          'flex shrink-0 items-center justify-center gap-1 py-2 text-muted-foreground @min-[42rem]:w-12 @min-[42rem]:flex-col @min-[42rem]:self-stretch @min-[42rem]:px-1',
                          next > 0 &&
                            index <= next &&
                            nodes.slice(0, index).some((node) => node.reason === 'exhausted') &&
                            'text-foreground',
                        )}
                        data-next-hop={index === next || undefined}
                      >
                        <ArrowDown className="size-4 @min-[42rem]:hidden" />
                        <ArrowRight className="hidden size-4 @min-[42rem]:block" />
                        {index === next && (
                          <span className="text-center text-2xs leading-tight">
                            {t('routing.next')}
                          </span>
                        )}
                      </li>
                    )}
                    <li
                      className={cn(
                        'min-w-0 rounded-xl transition-[opacity,box-shadow] duration-150 @min-[42rem]:w-56 @min-[42rem]:shrink-0',
                        dragged === node.chainIndex && dragged !== undefined && 'opacity-50',
                        drop === node.chainIndex && drop !== undefined && 'ring-1 ring-running',
                      )}
                      data-routing-node={node.providerId}
                      data-chain-index={node.chainIndex}
                      data-section={node.section}
                      onDragOver={(event) => {
                        if (!canDrag || dragged === undefined) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = 'move';
                        setDrop(node.chainIndex);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (canDrag && dragged !== undefined && node.chainIndex !== undefined)
                          move(dragged, node.chainIndex);
                      }}
                    >
                      <QuotaNode
                        provider={node.provider}
                        providerId={node.providerId}
                        modelId={node.modelId}
                        accounts={accounts}
                        now={now}
                        reason={node.reason}
                        heading={
                          <>
                            <span>
                              {t(
                                node.section === 'current'
                                  ? 'routing.current'
                                  : node.section === 'account'
                                    ? 'routing.account'
                                    : 'routing.backup',
                              )}
                            </span>
                            {node.section === 'backup' && (
                              <button
                                type="button"
                                aria-label={t('routing.reorder')}
                                disabled={!editable}
                                draggable={canDrag}
                                data-action="routing-drag"
                                className="cursor-grab rounded-sm p-1 outline-none hover:bg-muted focus-visible:focus-ring active:cursor-grabbing disabled:opacity-50"
                                onDragStart={(event) => {
                                  event.dataTransfer.setData(
                                    'application/x-wevir-routing-node',
                                    String(node.chainIndex),
                                  );
                                  event.dataTransfer.effectAllowed = 'move';
                                  setDragged(node.chainIndex);
                                }}
                                onDragEnd={() => {
                                  setDragged(undefined);
                                  setDrop(undefined);
                                }}
                                onKeyDown={(event) => {
                                  const delta =
                                    event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                                      ? -1
                                      : event.key === 'ArrowRight' || event.key === 'ArrowDown'
                                        ? 1
                                        : 0;
                                  if (!delta) return;
                                  event.preventDefault();
                                  const target = backups[backupIndex + delta];
                                  if (
                                    node.chainIndex !== undefined &&
                                    target?.chainIndex !== undefined
                                  )
                                    move(node.chainIndex, target.chainIndex);
                                }}
                              >
                                <GripVertical aria-hidden className="size-3.5" />
                              </button>
                            )}
                          </>
                        }
                        controls={
                          <>
                            <RoutingModelMenu
                              providers={
                                node.section === 'current'
                                  ? routingMenuProviders(providers, accounts, node.providerId)
                                  : providers.filter((provider) => provider.id === node.providerId)
                              }
                              value={node}
                              disabled={!editable || !node.provider}
                              label={t('routing.model')}
                              onChoose={(providerId, modelId) => {
                                if (node.section === 'current')
                                  lastChoice.set({ providerId, modelId });
                                else updateNode(node, { modelId });
                              }}
                            />
                            {node.section !== 'current' && (
                              <>
                                <Switch
                                  label={t('routing.node.enabled')}
                                  checked={node.enabled}
                                  disabled={!editable}
                                  onChange={(enabled) => updateNode(node, { enabled })}
                                  data-action="routing-node-toggle"
                                />
                                {node.section === 'backup' && (
                                  <IconButton
                                    label={t('routing.remove')}
                                    size="icon-xs"
                                    disabled={!editable}
                                    data-action="routing-remove"
                                    onClick={() =>
                                      void save({
                                        chain: routing.chain.filter(
                                          (_, index) => index !== node.chainIndex,
                                        ),
                                      })
                                    }
                                  >
                                    <Trash2 />
                                  </IconButton>
                                )}
                              </>
                            )}
                          </>
                        }
                      />
                    </li>
                  </Fragment>
                );
              })}
            </ol>
            {nodes.length === 0 && (
              <p className="py-6 text-sm text-muted-foreground">{t('routing.empty')}</p>
            )}
          </div>
        )}
      </SettingsSection>
    </div>
  );
}

function RoutingModelMenu({
  providers,
  value,
  disabled,
  label,
  onChoose,
  add,
}: {
  providers: Parameters<typeof ModelList>[0]['providers'];
  value: Parameters<typeof ModelList>[0]['value'] | undefined;
  disabled: boolean;
  label: string;
  onChoose(providerId: string, modelId: string): void;
  add?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        className={buttonVariants({ size: 'xs', variant: 'ghost' })}
        data-action={add ? 'routing-add' : 'routing-model'}
      >
        {add && <Plus aria-hidden />}
        {label}
      </PopoverTrigger>
      <PopoverContent className="w-72 gap-0 p-0" align="end" sideOffset={6}>
        <ModelList
          providers={providers}
          locked={() => false}
          value={value ?? { providerId: '', modelId: '' }}
          onChoose={(providerId, model) => {
            setOpen(false);
            onChoose(providerId, model.id);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
