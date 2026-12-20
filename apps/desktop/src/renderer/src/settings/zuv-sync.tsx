import type { WevirClient } from '@wevir/client-sdk';
import type {
  AccountState,
  MethodResult,
  SyncConfigureParams,
  SyncStatus,
  WorkspaceId,
} from '@wevir/protocol';
import { cn } from 'cn';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select } from '@/components/ui/select';
import { useWorkbenchSelector } from '@/data/workbench-data';
import { syncErrorText } from '@/host/error-text';
import { describe } from '@/host/host-connection';
import { type PlainMessageKey, t } from '@/i18n';
import { everyWhileVisible } from '@/lib/visible-interval';
import { LIST_CARD, NoticeBanner, SettingsRow } from './settings-ui';
import { useSyncPresentation } from './sync-presentation';
import { ZuvBundles } from './zuv-bundles';
import { ZuvMemoryConflicts } from './zuv-memory-conflicts';
import { ZuvOutbox } from './zuv-outbox';
import { ZuvRecoverySection } from './zuv-recovery';
import { ZuvSessionConflicts } from './zuv-session-conflicts';
import { ZuvSettingsConflicts } from './zuv-settings-conflicts';

const GROUPS: ReadonlyArray<{
  label: PlainMessageKey;
  categories: SyncConfigureParams['categories'];
}> = [
  { label: 'sync.sessions', categories: ['project', 'session', 'event-segment'] },
  { label: 'sync.memory', categories: ['memory'] },
  { label: 'sync.rules', categories: ['rule'] },
  { label: 'sync.skills', categories: ['skill-bundle'] },
  { label: 'sync.artifacts', categories: ['artifact'] },
  { label: 'sync.workspace', categories: ['workspace-snapshot'] },
  { label: 'sync.settings', categories: ['settings'] },
];
const STATES: Record<NonNullable<SyncStatus['state']>, PlainMessageKey> = {
  disabled: 'sync.disabled',
  configuring: 'sync.configuring',
  approval_required: 'sync.approvalRequired',
  pending: 'sync.pending',
  syncing: 'sync.syncing',
  idle: 'sync.saved',
  paused: 'sync.paused',
  attention: 'sync.attention',
  reset_required: 'sync.resetRequired',
  revoked: 'source.zuv.revoked',
};

export function ZuvSyncSection({
  client,
  account,
}: {
  client: WevirClient;
  account: AccountState;
}) {
  const workspaces = useWorkbenchSelector(
    (data) => (data.status === 'ready' ? data.workspaces.map((entry) => entry.workspace) : []),
    (left, right) =>
      left.length === right.length && left.every((value, index) => value === right[index]),
  );
  const generation = useRef(0);
  const refreshId = useRef(0);
  const [status, setStatus] = useState<SyncStatus>();
  const [editing, setEditing] = useState(false);
  const [categories, setCategories] = useState<SyncConfigureParams['categories']>([]);
  const [projects, setProjects] = useState<WorkspaceId[]>([]);
  const [history, setHistory] = useState(false);
  const [clouds, setClouds] = useState<MethodResult<'sync.projectCatalog'>['projects']>();
  const [projectChoices, setProjectChoices] = useState<Record<string, string>>({});
  const [versionChoices, setVersionChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [resetConfirm, setResetConfirm] = useState<'prepare' | 'apply' | 'restart'>();
  const [error, setError] = useState<string>();
  const [devices, setDevices] = useState<MethodResult<'sync.devices'>['devices']>();
  const [approving, setApproving] = useState<MethodResult<'sync.devices'>['devices'][number]>();
  const supported = client.supports('cloud_sync');
  const { versionLabel: versionText, projectLabel: projectText } = useSyncPresentation(
    client,
    editing,
  );
  useEffect(() => {
    if (account.status === 'signed_in') return;
    generation.current++;
    setClouds(undefined);
    setProjectChoices({});
    setVersionChoices({});
    setEditing(false);
    setStatus(undefined);
    setDevices(undefined);
    setApproving(undefined);
    setResetConfirm(undefined);
    setError(undefined);
    setBusy(false);
  }, [account.status]);
  const refresh = useCallback(async () => {
    const own = generation.current;
    const requestId = ++refreshId.current;
    const value = await client.request('sync.status', {});
    if (
      own === generation.current &&
      requestId === refreshId.current &&
      account.status === 'signed_in'
    )
      setStatus(value);
  }, [client, account.status]);
  const polling =
    !!status?.binding?.enabled ||
    !!status?.reset?.busy ||
    ['configuring', 'pending', 'syncing'].includes(status?.state ?? '');
  useEffect(() => {
    if (!supported || account.status !== 'signed_in') return;
    let disposed = false;
    const read = () =>
      refresh().catch((reason) => {
        if (!disposed) setError(describe(reason));
      });
    void read();
    const stop = polling ? everyWhileVisible(() => void read(), 5000) : undefined;
    return () => {
      disposed = true;
      refreshId.current++;
      stop?.();
    };
  }, [account.status, polling, refresh, supported]);
  if (!supported) return null;
  const active = account.zuv?.subscriptionState === 'active';
  const edit = () => {
    setCategories(status?.binding?.categories ?? []);
    setProjects(
      (status?.projects ?? [])
        .filter(
          (value) => value.workspaceId && status?.binding?.projectIds.includes(value.projectId),
        )
        .map((value) => value.workspaceId as WorkspaceId),
    );
    setProjectChoices(
      Object.fromEntries(
        (status?.projects ?? []).flatMap((value) =>
          value.workspaceId ? [[value.workspaceId, value.projectId]] : [],
        ),
      ),
    );
    setHistory(status?.includeHistory ?? false);
    setEditing(true);
  };
  const run = async (op: () => Promise<void>) => {
    const own = generation.current;
    setBusy(true);
    setError(undefined);
    try {
      await op();
    } catch (reason) {
      if (own === generation.current) setError(describe(reason));
    } finally {
      if (own === generation.current) setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const selected = [...new Set(categories)];
      if (projects.length && !selected.includes('project')) selected.push('project');
      if (
        selected.includes('rule') ||
        selected.includes('skill-bundle') ||
        selected.includes('workspace-snapshot')
      )
        if (!selected.includes('artifact')) selected.push('artifact');
      setStatus(
        await client.request('sync.configure', {
          enabled: true,
          categories: selected,
          includeHistory: history,
          ...(status?.binding && { expectedRevision: status.binding.revision }),
          projects: projects.map((workspaceId) => ({
            workspaceId,
            ...(projectChoices[workspaceId] && { projectId: projectChoices[workspaceId] }),
          })),
        }),
      );
      setEditing(false);
    });
  const readClouds = () =>
    run(async () => {
      setClouds((await client.request('sync.projectCatalog', {})).projects);
      setVersionChoices({});
    });
  const projectScope = status?.binding?.enabled && status.binding.categories.includes('project');
  const reset = status?.reset;
  const resetBusy = reset?.busy || status?.state === 'configuring';
  const resetReady =
    reset && ['staged', 'applying', 'applied', 'acknowledged'].includes(reset.phase);
  return (
    <div className="space-y-3 border-t border-border pt-3" data-zuv-sync>
      <ZuvRecoverySection client={client} account={account} onChanged={refresh} />
      <div className={cn(LIST_CARD, 'space-y-3 p-4')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{t('sync.title')}</span>
          <span className="text-xs text-muted-foreground" role="status">
            {status && t(STATES[status.state ?? 'disabled'])}
          </span>
        </div>
        {status?.pending ? (
          <p className="text-xs text-muted-foreground">
            {t('sync.pendingCount', { count: status.pending })}
          </p>
        ) : null}
        {error && <NoticeBanner notice={{ tone: 'error', text: error }} />}
        {status?.errorCode && !error && (
          <NoticeBanner notice={{ tone: 'error', text: syncErrorText(status.errorCode) }} />
        )}
        {status?.fileIssues?.map((issue) => (
          <NoticeBanner
            key={issue.path}
            notice={{ tone: 'error', text: `${issue.path} · ${syncErrorText(issue.code)}` }}
          />
        ))}
        {editing ? (
          <div className="space-y-3">
            <fieldset disabled={busy} className="space-y-2">
              <legend className="mb-2 text-xs text-muted-foreground">{t('sync.categories')}</legend>
              {GROUPS.map((group) => (
                <label key={group.label} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={group.categories.every((value) => categories.includes(value))}
                    onCheckedChange={(checked) =>
                      setCategories((current) =>
                        checked
                          ? [...new Set([...current, ...group.categories])]
                          : current.filter((value) => !group.categories.includes(value)),
                      )
                    }
                  />
                  {t(group.label)}
                </label>
              ))}
            </fieldset>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">{t('sync.projects')}</span>
              {client.supports('sync_project_catalog') && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !active || !projectScope}
                  onClick={() => void readClouds()}
                >
                  {t('sync.cloudProjects')}
                </Button>
              )}
            </div>
            <fieldset
              disabled={busy}
              className="max-h-48 space-y-3 overflow-y-auto"
              aria-label={t('sync.projects')}
            >
              {workspaces.map((workspace) => {
                const bound = status?.projects?.find((value) => value.workspaceId === workspace.id);
                const cloud =
                  bound && clouds?.find((project) => project.projectId === bound.projectId);
                const choice = projectChoices[workspace.id] ?? '';
                const options = [
                  { value: '', label: t('sync.newProject') },
                  ...(clouds ?? [])
                    .filter(
                      (project) =>
                        project.projectId === choice ||
                        (!Object.entries(projectChoices).some(
                          ([key, value]) => key !== workspace.id && value === project.projectId,
                        ) &&
                          !status?.projects?.some(
                            (value) =>
                              value.workspaceId &&
                              value.workspaceId !== workspace.id &&
                              value.projectId === project.projectId,
                          )),
                    )
                    .map((project, index) => ({
                      value: project.projectId,
                      label:
                        project.versions.length === 1
                          ? project.versions[0]?.displayName ||
                            projectText(project.projectId, index)
                          : `${projectText(project.projectId, index)} · ${t('sync.projectVersions', { count: project.versions.length })}`,
                    })),
                ];
                if (bound && !options.some((value) => value.value === bound.projectId))
                  options.push({ value: bound.projectId, label: bound.displayName });
                return (
                  <div key={workspace.id} className="space-y-1.5">
                    <label className="flex min-w-0 items-center gap-2 text-sm">
                      <Checkbox
                        checked={projects.includes(workspace.id)}
                        onCheckedChange={(checked) =>
                          setProjects((current) =>
                            checked
                              ? [...current, workspace.id]
                              : current.filter((value) => value !== workspace.id),
                          )
                        }
                      />
                      <span className="truncate">{workspace.displayName}</span>
                    </label>
                    {projects.includes(workspace.id) && (clouds || bound) && (
                      <Select
                        value={choice}
                        options={options}
                        disabled={busy || bound !== undefined}
                        aria-label={`${workspace.displayName} · ${t('sync.cloudProjects')}`}
                        className="w-full min-w-0"
                        onValueChange={(value) =>
                          setProjectChoices((current) => ({ ...current, [workspace.id]: value }))
                        }
                      />
                    )}
                    {projects.includes(workspace.id) &&
                      cloud &&
                      cloud.versions.length > 1 &&
                      client.supports('sync_project_conflicts') && (
                        <div className="space-y-2 rounded-lg border border-border p-2">
                          {cloud.versions
                            .filter((version) => version.deleted)
                            .map((version, index) => (
                              <p key={version.opId} className="text-xs text-muted-foreground">
                                {t('rail.outputs.kind.deleted')} ·{' '}
                                {versionText(version, undefined, index)}
                              </p>
                            ))}
                          <Select
                            value={versionChoices[cloud.projectId] ?? ''}
                            options={[
                              { value: '', label: t('sync.selectVersion') },
                              ...cloud.versions
                                .filter((version) => !version.deleted)
                                .map((version, index) => ({
                                  value: version.opId,
                                  label: `${version.displayName || projectText(cloud.projectId)} · ${versionText(version, undefined, index)}`,
                                })),
                            ]}
                            disabled={busy || !active}
                            aria-label={`${workspace.displayName} · ${t('sync.selectVersion')}`}
                            onValueChange={(value) =>
                              setVersionChoices((current) => ({
                                ...current,
                                [cloud.projectId]: value,
                              }))
                            }
                          />
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy || !active || !versionChoices[cloud.projectId]}
                            onClick={() =>
                              void run(async () => {
                                await client.request('sync.resolveProject', {
                                  projectId: cloud.projectId,
                                  expectedHeads: cloud.versions.map((version) => version.opId),
                                  selectedOpId: versionChoices[cloud.projectId] as string,
                                });
                                setClouds(undefined);
                                setVersionChoices({});
                                await refresh();
                              })
                            }
                          >
                            {t('sync.useVersion')}
                          </Button>
                        </div>
                      )}
                  </div>
                );
              })}
            </fieldset>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={history} disabled={busy} onCheckedChange={setHistory} />
              {t('sync.includeHistory')}
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy || !active || (!categories.length && !projects.length)}
                onClick={() => void save()}
              >
                {t('sync.saveScope')}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!reset || resetBusy || !active || !status}
              onClick={edit}
            >
              {t('sync.scope')}
            </Button>
            {status?.binding?.enabled && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || resetBusy}
                onClick={() =>
                  void run(async () => {
                    setStatus(
                      await client.request('sync.configure', {
                        enabled: false,
                        categories: [],
                        projects: [],
                      }),
                    );
                  })
                }
              >
                {t('sync.disable')}
              </Button>
            )}
            {status?.binding && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || resetBusy || !!reset}
                  onClick={() =>
                    void run(async () => {
                      setStatus(await client.request('sync.retry', {}));
                    })
                  }
                >
                  {t('source.recheck')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const own = generation.current;
                      const result = await client.request('sync.devices', {});
                      if (own === generation.current) setDevices(result.devices);
                    })
                  }
                >
                  {t('sync.devices')}
                </Button>
              </>
            )}
            {client.supports('sync_reset') && active && status?.binding?.enabled && !reset && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || resetBusy}
                onClick={() => setResetConfirm('prepare')}
              >
                {t('sync.rebuild')}
              </Button>
            )}
          </div>
        )}
      </div>
      {reset && (
        <div className={cn(LIST_CARD, 'space-y-2 p-4')}>
          <p className="text-xs text-muted-foreground" role="status">
            {t('sync.resetStaged', { done: reset.staged, total: reset.selected })}
            {' · '}
            {t('sync.resetApplied', { done: reset.applied, total: reset.selected })}
          </p>
          <div className="flex flex-wrap gap-2">
            {!resetBusy && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !active}
                onClick={() =>
                  resetReady || !status.binding?.enabled
                    ? setResetConfirm('apply')
                    : void run(async () => {
                        setStatus(await client.request('sync.resetPrepare', {}));
                      })
                }
              >
                {t(resetReady ? 'sync.applySnapshot' : 'source.recheck')}
              </Button>
            )}
            {(reset.phase === 'failed' || reset.errorCode) && !resetBusy && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setResetConfirm('restart')}
              >
                {t('sync.fetchAgain')}
              </Button>
            )}
            {(resetBusy || !['applying', 'applied', 'acknowledged'].includes(reset.phase)) && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    setStatus(await client.request('sync.resetCancel', { jobId: reset.jobId }));
                  })
                }
              >
                {t(resetBusy ? 'sync.pauseReset' : 'common.cancel')}
              </Button>
            )}
          </div>
        </div>
      )}
      {resetConfirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setResetConfirm(undefined);
          }}
          title={t(
            resetConfirm === 'apply'
              ? 'sync.applySnapshot'
              : resetConfirm === 'restart'
                ? 'sync.fetchAgain'
                : 'sync.rebuild',
          )}
          confirmLabel={t(
            resetConfirm === 'apply'
              ? 'sync.applySnapshot'
              : resetConfirm === 'restart'
                ? 'sync.fetchAgain'
                : 'sync.rebuild',
          )}
          failure={(value) => value}
          onConfirm={async () => {
            if (status?.binding && !status.binding.enabled && reset) {
              await client.request('sync.configure', {
                enabled: true,
                categories: status.binding.categories,
                projects: (status.projects ?? []).flatMap((project) =>
                  project.workspaceId && status.binding?.projectIds.includes(project.projectId)
                    ? [{ projectId: project.projectId, workspaceId: project.workspaceId }]
                    : [],
                ),
                includeHistory: status.includeHistory,
                expectedRevision: status.binding.revision,
              });
            }
            setStatus(
              resetConfirm === 'apply' && reset
                ? await client.request('sync.resetApply', { jobId: reset.jobId })
                : await client.request('sync.resetPrepare', {
                    restart: resetConfirm === 'restart',
                  }),
            );
            setEditing(false);
          }}
        >
          {resetConfirm === 'apply' && <p>{t('sync.resetApplyConsequences')}</p>}
        </ConfirmDialog>
      )}
      {client.supports('sync_session_conflicts') &&
        status?.binding?.categories.includes('session') && (
          <ZuvSessionConflicts
            client={client}
            disabled={busy || !!reset || resetBusy || !active || !status.binding.enabled}
            onResolved={refresh}
          />
        )}
      {client.supports('sync_bundles') && (
        <ZuvBundles
          client={client}
          currentVaultId={status?.binding?.vaultId}
          writable={
            account.status === 'signed_in' &&
            !!status?.binding?.enabled &&
            !busy &&
            !reset &&
            !resetBusy
          }
        />
      )}
      {status && (
        <ZuvOutbox
          client={client}
          status={status}
          disabled={
            busy ||
            resetBusy ||
            !active ||
            !status.binding?.enabled ||
            (!!reset && reset.phase !== 'acknowledged')
          }
          onRecovered={setStatus}
        />
      )}
      {client.supports('sync_settings_conflicts') &&
        status?.binding?.categories.includes('settings') && (
          <ZuvSettingsConflicts
            client={client}
            disabled={busy || !!reset || resetBusy || !active || !status.binding.enabled}
            onResolved={refresh}
          />
        )}
      {client.supports('sync_memory_conflicts') &&
        status?.binding?.categories.includes('memory') && (
          <ZuvMemoryConflicts
            client={client}
            disabled={busy || !!reset || resetBusy || !active || !status.binding.enabled}
            onResolved={refresh}
          />
        )}
      {devices && (
        <ul className={LIST_CARD}>
          {devices.map((device) => (
            <li key={device.deviceId} className="min-w-0">
              <SettingsRow
                title={device.name}
                description={<span className="font-mono break-all">{device.thumbprint}</span>}
                control={
                  device.revokedAt ? (
                    <span className="text-xs">{t('source.zuv.revoked')}</span>
                  ) : device.keyThroughEpoch === '0' &&
                    device.deviceId !== status?.binding?.deviceId ? (
                    <Button size="sm" variant="outline" onClick={() => setApproving(device)}>
                      {t('sync.approve')}
                    </Button>
                  ) : (
                    <span className="text-xs">{t('sync.trusted')}</span>
                  )
                }
              />
            </li>
          ))}
        </ul>
      )}
      {approving && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setApproving(undefined);
          }}
          title={t('sync.approve')}
          confirmLabel={t('sync.approve')}
          failure={(value) => value}
          onConfirm={async () => {
            await client.request('sync.approveDevice', { deviceId: approving.deviceId });
            const own = generation.current;
            const result = await client.request('sync.devices', {});
            if (own === generation.current) setDevices(result.devices);
            await refresh();
          }}
        >
          <p>{approving.name}</p>
          <p className="break-all font-mono text-xs">{approving.thumbprint}</p>
          <p>{t('sync.approveConsequence')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
