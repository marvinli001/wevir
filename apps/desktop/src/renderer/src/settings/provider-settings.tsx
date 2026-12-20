import type { WevirClient } from '@wevir/client-sdk';
import { type ProviderProfile, ZUV_API_PROVIDER_ID } from '@wevir/protocol';
import { cn } from 'cn';
import {
  ChevronDown,
  CircleCheck,
  CircleX,
  LoaderCircle,
  Pencil,
  Plug,
  Plus,
  Trash2,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatedRows } from '@/components/animated-rows';
import { Collapse } from '@/components/collapse';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { IconButton } from '@/components/icon-button';
import { ProviderLogo } from '@/components/provider-logo';
import { StatusDot } from '@/components/status-dot';
import { Switch } from '@/components/switch';
import { Button } from '@/components/ui/button';
import {
  useWorkbenchProviders,
  useWorkbenchSelector,
  useWorkbenchStore,
} from '@/data/workbench-data';
import { describe, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { ProviderCatalogDialog } from '@/onboarding/provider-catalog-dialog';
import { type CatalogEntry, catalogEntry, providerLogo } from './provider-catalog';
import { loadProviderCatalog } from './provider-catalog-form';
import { ProviderEditor, type SaveOutcome } from './provider-editor';
import {
  type EditableProvider,
  editForm,
  isEditableProvider,
  newDeepSeekForm,
  newOpenAIForm,
  type ProviderForm,
} from './provider-form';
import { DEEPSEEK_OFFICIAL_ID } from './provider-presets';
import { presentTestError, presentTestResult, type TestPresentation } from './provider-test-result';
import { openSessions, removeClosingSessions } from './remove';
import {
  EmptyList,
  LIST_CARD,
  type Notice,
  NoticeBanner,
  SettingsPlaceholder,
  SettingsSection,
} from './settings-ui';
import { SubscriptionSources } from './subscription-sources';
import { ZuvApiConnectionPanel } from './zuv-api-connection';
import { ZuvStrip } from './zuv-strip';

type View = { kind: 'list' } | { kind: 'form'; form: ProviderForm };

/** 列表里就地展开的详情：某个 Provider（ZUV API 的登录连接），或新增 ZUV API 时的连接面板。 */
type Expanded = { kind: 'provider'; id: string } | { kind: 'zuv-add' } | undefined;

type TestState = { status: 'running' } | { status: 'done'; result: TestPresentation };

/**
 * 设置 → 模型服务（T5.4，U7 改样式）：列表、新增（在与首次引导相同的“模型服务”对话框里选，再填表单）、编辑、删除、测试连接。
 * Key 只在表单里输入一次，之后只显示“已设置”。有 Key、且新建或改了影响连接的字段时，保存后自动测一次连接。
 * 0.19.0 起上面是“订阅”（subscription-sources.tsx：Codex 与五种订阅的格子与详情，ChatGPT 账号也在里面），下面是“API Key”的
 * 列表，每行有在模型选择里显示的开关。ZUV API 的登录连接在列表里就地展开
 * （zuv-api-connection.tsx），新增时也在列表上方展开，不另开页面。
 */
export function ProviderSettings() {
  const profiles = useWorkbenchProviders();
  const listError = useWorkbenchSelector((data) =>
    data.status === 'error' ? data.error : undefined,
  );
  const store = useWorkbenchStore();
  const { client, view: connection } = useHostConnection();
  const vertexAvailable =
    connection.status === 'connected' && connection.hello.features.google_vertex === true;
  const [view, setView] = useState<View>({ kind: 'list' });
  const [notice, setNotice] = useState<Notice>();
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [removing, setRemoving] = useState<ProviderProfile>();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [expanded, setExpanded] = useState<Expanded>();
  const zuvConnection = client?.supports('zuv_api_connection') === true;
  const zuvProvider = profiles?.find((provider) => provider.id === ZUV_API_PROVIDER_ID);
  // 新增时登录成功、ZUV API 出现在列表里：收起新增面板，展开它那一行。
  useEffect(() => {
    if (expanded?.kind === 'zuv-add' && zuvProvider?.hasSecret)
      setExpanded({ kind: 'provider', id: ZUV_API_PROVIDER_ID });
  }, [expanded, zuvProvider?.hasSecret]);

  const runTest = useCallback(
    async (providerId: string) => {
      if (!client) return;
      setTests((current) => ({ ...current, [providerId]: { status: 'running' } }));
      let result: TestPresentation;
      try {
        result = presentTestResult(await client.request('provider.test', { providerId }));
      } catch (error) {
        result = presentTestError(error);
      }
      setTests((current) => ({ ...current, [providerId]: { status: 'done', result } }));
    },
    [client],
  );

  const providers = useMemo(() => profiles?.filter(isEditableProvider), [profiles]);
  const takenIds = profiles?.map((provider) => provider.id) ?? [];
  const editing = view.kind === 'form' && client !== undefined;

  const saved = async (outcome: SaveOutcome) => {
    setView({ kind: 'list' });
    await store?.refresh();
    if (outcome.connectionChanged) setTests(({ [outcome.id]: _stale, ...rest }) => rest);
    if (outcome.engineError !== undefined) {
      setNotice({
        tone: 'warning',
        text: t('provider.engineNotApplied', {
          name: outcome.displayName,
          error: outcome.engineError,
        }),
      });
    } else if (outcome.hasSecret) {
      setNotice({ tone: 'success', text: t('provider.saved', { name: outcome.displayName }) });
    } else {
      setNotice({ tone: 'warning', text: t('provider.savedNoKey', { name: outcome.displayName }) });
    }
    // 只在新建或改了 Key、地址、协议、默认模型时自动测一次（一次最小请求）；只改名称不发请求。
    if (outcome.hasSecret && outcome.connectionChanged) void runTest(outcome.id);
  };

  /** 在“模型服务”对话框里选了一项：DeepSeek 官方只能有一个，已有就编辑它。 */
  const pick = async (entry: CatalogEntry) => {
    if (!client || catalogLoading) return;
    setCatalogOpen(false);
    const source = entry.source;
    if (!source || (entry.id === 'google-vertex' && !vertexAvailable)) return;
    if (source.kind === 'deepseek-official') {
      const existing = providers?.find((provider) => provider.id === DEEPSEEK_OFFICIAL_ID);
      setView({ kind: 'form', form: existing ? editForm(existing) : newDeepSeekForm() });
      return;
    }
    if (entry.id === 'zuv' && zuvConnection) {
      setNotice(undefined);
      setExpanded(zuvProvider ? { kind: 'provider', id: zuvProvider.id } : { kind: 'zuv-add' });
      return;
    }
    await openForm(source.kind === 'preset' ? source.preset : undefined);
  };

  /** 填 Key 的表单：先读这一家的模型目录。 */
  const openForm = async (preset?: Parameters<typeof newOpenAIForm>[0]) => {
    if (!client) return;
    setCatalogLoading(true);
    setNotice(undefined);
    try {
      const form = await loadProviderCatalog(client, newOpenAIForm(preset, takenIds));
      setView({ kind: 'form', form });
    } catch {
      setNotice({ tone: 'error', text: t('provider.models.loadFailed') });
    } finally {
      setCatalogLoading(false);
    }
  };

  return (
    <>
      {editing && (
        <ProviderEditor
          client={client}
          initial={view.form}
          takenIds={takenIds}
          onSaved={saved}
          onCancel={() => setView({ kind: 'list' })}
        />
      )}
      <div hidden={editing}>
        <NoticeBanner
          notice={!client ? { tone: 'info', text: t('settings.noHost') } : undefined}
          className="mb-6"
        />
        <Collapse open={catalogLoading} motion="height">
          <p role="status" className="mb-3 text-sm text-muted-foreground">
            {t('provider.models.loading')}
          </p>
        </Collapse>
        <SettingsSection title={t('provider.section.subscriptions')}>
          <SubscriptionSources client={client} providers={profiles ?? []} />
        </SettingsSection>
        <SettingsSection
          title={t('provider.section.keyed')}
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setNotice(undefined);
                setCatalogOpen(true);
              }}
              disabled={!client || catalogLoading || providers === undefined}
              data-action="add-provider"
            >
              <Plus data-icon="inline-start" />
              {t('provider.add')}
            </Button>
          }
        >
          <NoticeBanner
            notice={
              notice ?? (listError !== undefined ? { tone: 'error', text: listError } : undefined)
            }
            className="mb-3"
          />
          {providers &&
            !providers.some(
              (provider) =>
                /^zuv-api(?:-\d+)?$/.test(provider.id) || providerLogo(provider) === 'zuv',
            ) && (
              <ZuvStrip
                disabled={!client || catalogLoading}
                expanded={expanded?.kind === 'zuv-add'}
                onAdd={() => {
                  if (zuvConnection) {
                    setNotice(undefined);
                    setExpanded((value) =>
                      value?.kind === 'zuv-add' ? undefined : { kind: 'zuv-add' },
                    );
                    return;
                  }
                  const entry = catalogEntry('zuv');
                  if (entry) void pick(entry);
                }}
              >
                {client && zuvConnection && (
                  <ZuvApiConnectionPanel
                    client={client}
                    onManual={() => {
                      setExpanded(undefined);
                      const preset = catalogEntry('zuv')?.source;
                      void openForm(preset?.kind === 'preset' ? preset.preset : undefined);
                    }}
                  />
                )}
              </ZuvStrip>
            )}
          <AnimatedRows
            items={providers}
            keyOf={(provider) => provider.id}
            className={cn(LIST_CARD, 'overflow-hidden')}
            empty={
              profiles === undefined && listError === undefined ? (
                <SettingsPlaceholder className="min-h-[5.375rem]" />
              ) : profiles !== undefined ? (
                <EmptyList>{t('provider.emptyKeyed')}</EmptyList>
              ) : undefined
            }
          >
            {(provider) => (
              <ProviderCard
                provider={provider}
                test={tests[provider.id]}
                disabled={!client}
                canToggle={client?.supports('provider_enabled') === true}
                onToggle={async (enabled) => {
                  if (!client) return;
                  try {
                    await client.request('provider.setEnabled', {
                      providerId: provider.id,
                      enabled,
                    });
                    await store?.refresh();
                  } catch (error) {
                    setNotice({ tone: 'error', text: describe(error) });
                  }
                }}
                onTest={() => void runTest(provider.id)}
                expanded={expanded?.kind === 'provider' && expanded.id === provider.id}
                detail={
                  client && zuvConnection && provider.id === ZUV_API_PROVIDER_ID ? (
                    <ZuvApiConnectionPanel client={client} />
                  ) : undefined
                }
                onEdit={() => {
                  setNotice(undefined);
                  if (client && zuvConnection && provider.id === ZUV_API_PROVIDER_ID) {
                    setExpanded((value) =>
                      value?.kind === 'provider' && value.id === provider.id
                        ? undefined
                        : { kind: 'provider', id: provider.id },
                    );
                    return;
                  }
                  setView({ kind: 'form', form: editForm(provider) });
                }}
                onRemove={() => setRemoving(provider)}
              />
            )}
          </AnimatedRows>
        </SettingsSection>
        <ProviderCatalogDialog
          vertexAvailable={vertexAvailable}
          open={catalogOpen}
          onOpenChange={setCatalogOpen}
          onSelect={pick}
        />
        {removing && client && (
          <RemoveProviderDialog
            provider={removing}
            onClose={() => setRemoving(undefined)}
            onConfirm={async () => {
              await removeProvider(client, removing.id);
              await store?.refresh();
              setTests(({ [removing.id]: _gone, ...rest }) => rest);
            }}
          />
        )}
      </div>
    </>
  );
}

async function removeProvider(client: WevirClient, providerId: string): Promise<void> {
  await removeClosingSessions(client, () => client.request('provider.remove', { providerId }));
}

function ProviderCard({
  provider,
  test,
  disabled,
  canToggle,
  onToggle,
  onTest,
  onEdit,
  onRemove,
  expanded = false,
  detail,
}: {
  provider: EditableProvider;
  test: TestState | undefined;
  /** 有详情时这一行点开就地展开（ZUV API 的登录连接），编辑按钮换成展开。 */
  expanded?: boolean;
  detail?: ReactNode;
  disabled: boolean;
  canToggle: boolean;
  onToggle: (enabled: boolean) => Promise<void>;
  onTest: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const expandable = detail !== undefined;
  const running = test?.status === 'running';
  const result = test?.status === 'done' ? test.result : undefined;
  const [shownResult, setShownResult] = useState(result);
  if (result && result !== shownResult) setShownResult(result);
  const [toggling, setToggling] = useState(false);
  const enabled = provider.enabled !== false;
  const host =
    provider.kind === 'google-vertex'
      ? `${provider.vertex?.project ?? ''} / ${provider.vertex?.location ?? 'global'}`
      : provider.baseURL
        ? safeHost(provider.baseURL)
        : t('provider.baseURLOfficial');
  const summary = (
    <>
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background inset-well transition-opacity duration-150',
          !enabled && 'opacity-50',
        )}
      >
        <ProviderLogo logo={providerLogo(provider)} fallback={provider.displayName} />
      </span>
      <div
        className={cn('min-w-0 flex-1 transition-opacity duration-150', !enabled && 'opacity-60')}
      >
        <div className="flex items-center gap-2">
          <h3 className="truncate text-sm font-medium" title={provider.displayName}>
            {provider.displayName}
          </h3>
          <span
            className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"
            data-key-status
          >
            <StatusDot tone={provider.hasSecret ? 'success' : 'warning'} className="size-1.5" />
            {expandable
              ? t(provider.hasSecret ? 'provider.zuvApi.connected' : 'provider.zuvApi.disconnected')
              : provider.hasSecret
                ? t('provider.key.set')
                : t('provider.key.unset')}
          </span>
        </div>
        <p className="mt-0.5 flex min-w-0 gap-1 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">
            <span className="font-mono">{provider.defaultModelId}</span>
            {provider.models.length > 1 &&
              ` · ${t('provider.modelCount', { count: provider.models.length })}`}
          </span>
          <span className="max-w-full shrink-0 truncate" title={host}>
            {` · ${host}`}
          </span>
        </p>
      </div>
    </>
  );
  return (
    <div className="group/provider @container" data-provider-id={provider.id}>
      <div
        className={cn(
          'relative flex items-center gap-3.5 px-4 py-3',
          expandable && 'transition-colors duration-150 hover:bg-muted/40',
          expandable && expanded && 'bg-muted/40',
        )}
      >
        {expandable ? (
          // 整行可点：按钮铺满这一行，右边的操作按钮叠在它上面。
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={provider.displayName}
            onClick={onEdit}
            disabled={disabled}
            className="absolute inset-0 cursor-pointer outline-none focus-visible:focus-field disabled:cursor-default"
            data-action="expand-provider"
          />
        ) : null}
        <div
          className={cn(
            'relative flex min-w-0 flex-1 items-center gap-3.5',
            expandable && 'pointer-events-none',
          )}
        >
          {summary}
        </div>
        <div className="relative flex shrink-0 items-center gap-0.5">
          <Button
            className="hidden @min-[28rem]:inline-flex"
            variant="ghost"
            size="sm"
            onClick={onTest}
            disabled={disabled || running}
            data-action="test-provider"
          >
            {running && <LoaderCircle className="animate-spin" data-icon="inline-start" />}
            {running ? t('provider.testing') : t('provider.test')}
          </Button>
          <IconButton
            className="@min-[28rem]:hidden"
            label={running ? t('provider.testing') : t('provider.test')}
            onClick={onTest}
            disabled={disabled || running}
            data-action="test-provider-compact"
          >
            {running ? <LoaderCircle className="animate-spin" /> : <Plug />}
          </IconButton>
          {expandable ? (
            <IconButton
              label={t(expanded ? 'message.collapse' : 'message.expand')}
              onClick={onEdit}
              disabled={disabled}
              aria-expanded={expanded}
            >
              <ChevronDown
                className={cn(
                  'transition-transform duration-200 ease-smooth',
                  expanded && 'rotate-180',
                )}
              />
            </IconButton>
          ) : (
            <IconButton label={t('provider.edit')} onClick={onEdit} disabled={disabled}>
              <Pencil />
            </IconButton>
          )}
          <IconButton label={t('provider.remove')} onClick={onRemove} disabled={disabled}>
            <Trash2 />
          </IconButton>
          {canToggle && (
            <Switch
              className="ml-2"
              checked={enabled}
              label={t('provider.enabled', { name: provider.displayName })}
              disabled={disabled || toggling}
              onChange={(next) => {
                setToggling(true);
                void onToggle(next).finally(() => setToggling(false));
              }}
              data-action="toggle-provider"
            />
          )}
        </div>
      </div>
      <Collapse open={result !== undefined} motion="height">
        {shownResult && (
          <div className="px-4 pb-3">
            <TestResultView result={shownResult} />
          </div>
        )}
      </Collapse>
      {expandable && (
        <Collapse open={expanded} motion="height">
          <div
            className="border-t border-border bg-background/40 px-5 py-4"
            data-provider-detail={provider.id}
          >
            {detail}
          </div>
        </Collapse>
      )}
    </div>
  );
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function TestResultView({ result }: { result: TestPresentation }) {
  const Icon = result.ok ? CircleCheck : CircleX;
  return (
    <div
      role="status"
      data-test-result={result.ok ? 'ok' : 'failed'}
      className="grid grid-cols-[auto_1fr] items-start gap-2 px-4 text-sm"
    >
      <Icon
        className={cn(
          'mt-0.5 size-4 shrink-0',
          result.ok ? 'text-icon-success' : 'text-icon-danger',
        )}
        aria-hidden
      />
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{result.title}</p>
        {result.hint && <p className="text-foreground">{result.hint}</p>}
        {result.detail && (
          <p className="font-mono text-xs break-all text-muted-foreground">{result.detail}</p>
        )}
      </div>
    </div>
  );
}

function RemoveProviderDialog({
  provider,
  onClose,
  onConfirm,
}: {
  provider: ProviderProfile;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const count = useWorkbenchSelector((data) =>
    data.status === 'ready'
      ? openSessions(
          data.workspaces.flatMap((entry) =>
            entry.sessions.filter((session) => session.providerId === provider.id),
          ),
        ).length
      : 0,
  );
  return (
    <ConfirmDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t('provider.remove.title', { name: provider.displayName })}
      confirmLabel={t('provider.remove.confirm')}
      onConfirm={onConfirm}
      failure={(error) => t('provider.remove.failed', { error })}
    >
      <p>{t('provider.remove.body', { id: provider.id })}</p>
      {count > 0 && <p>{t('provider.remove.openSessions', { count })}</p>}
    </ConfirmDialog>
  );
}
