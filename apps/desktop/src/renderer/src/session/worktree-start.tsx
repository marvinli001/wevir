import type { WevirClient } from '@wevir/client-sdk';
import type { Session, TerminalId, WorkspaceId } from '@wevir/protocol';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import parallelModels from '@/assets/parallel-models.svg';
import { ErrorNote } from '@/components/error-note';
import { IconButton } from '@/components/icon-button';
import { ProviderLogo } from '@/components/provider-logo';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isPickable, pickerOrder } from '@/data/sources';
import { useAccounts, useWorkbenchProviders, useWorkbenchStore } from '@/data/workbench-data';
import { describe, useCan, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { createStore } from '@/lib/store';
import { platformApi } from '@/platform/platform';
import { paths } from '@/routes/paths';
import { modelLogo } from '@/settings/model-logo';
import { currentComposerScope } from './composer-drafts';
import { type ModelChoice, ModelGroupHeader, modelGroups, modelsOf } from './model-picker';
import type { SessionStarts } from './start-session-model';

export const alternatives = createStore<{ id: WorkspaceId; models: ModelChoice[] } | undefined>(
  undefined,
);
export function WorktreeStart({
  id,
  local,
  className,
}: {
  id: WorkspaceId;
  local: () => void;
  className: string;
}) {
  const { client } = useHostConnection();
  const accounts = useAccounts();
  const providers = useWorkbenchProviders() ?? [];
  const listed = pickerOrder(providers.filter((provider) => isPickable(provider, accounts)));
  const selected = alternatives.use();
  const models = selected?.id === id ? selected.models : [];
  const [trees, setTrees] = useState<string[]>([]);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const store = useWorkbenchStore();
  const manage = useCan('workspace.write');
  async function reuse(rootPath: string) {
    if (!client) return;
    const { workspace } = await client.request('workspace.add', { rootPath });
    await store?.refresh();
    local();
    alternatives.set(undefined);
    navigate(paths.draft(workspace.id));
  }
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open || !client?.supports('workspace_tools') || !manage) return;
        setTrees([]);
        setError('');
        void client.request('git.worktrees', { workspaceId: id }).then(
          (r) => setTrees(r.paths),
          (e) => setError(describe(e)),
        );
      }}
    >
      <PopoverTrigger render={<Button variant="ghost" size="sm" />} className={className}>
        {models.length === 0 ? (
          <img src={parallelModels} alt="" className="size-3.5 shrink-0" />
        ) : (
          models.map(({ providerId, modelId }) => {
            const provider = providers.find((p) => p.id === providerId);
            const model = provider && modelsOf(provider).find((m) => m.id === modelId);
            return (
              <ProviderLogo
                key={JSON.stringify([providerId, modelId])}
                logo={modelLogo(provider, model ?? { id: modelId })}
                fallback={model?.displayName ?? modelId}
                className="size-3.5"
              />
            );
          })
        )}
        <span className="truncate">{t('desk.fan')}</span>
        {models.length > 0 && <span className="tabular-nums">+{models.length}</span>}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={6}
        align="start"
        className="block max-h-[min(50vh,var(--available-height))] w-72 overflow-y-auto p-1.5 text-xs"
      >
        {trees.length > 0 && <p className="p-1 font-medium">{t('env.worktree')}</p>}
        {trees.map((path) => (
          <button
            type="button"
            className="block w-full truncate rounded p-1 text-left hover:bg-muted"
            key={path}
            title={path}
            onClick={() => void reuse(path).catch((e) => setError(describe(e)))}
          >
            {path}
          </button>
        ))}
        {error && <ErrorNote>{error}</ErrorNote>}
        <p className="px-2 py-1 font-medium">{t('worktree.new')}</p>
        {modelGroups(listed, accounts).map((group) => {
          const { provider } = group;
          return (
            <section key={provider.id} className="pb-1 last:pb-0">
              <ModelGroupHeader group={group} />
              {group.models.map((model) => {
                const same = (item: ModelChoice) =>
                  item.providerId === provider.id && item.modelId === model.id;
                const checked = models.some(same);
                const name = model.displayName ?? model.id;
                return (
                  <label
                    className="flex h-8 items-center gap-2 rounded-lg px-2 text-sm hover:bg-muted"
                    key={model.id}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={!checked && models.length >= 2}
                      onCheckedChange={() =>
                        alternatives.set({
                          id,
                          models: checked
                            ? models.filter((c) => !same(c))
                            : [...models, { providerId: provider.id, modelId: model.id }],
                        })
                      }
                    />
                    <ProviderLogo
                      logo={modelLogo(provider, model)}
                      fallback={name}
                      className="size-3.5"
                    />
                    <span className="truncate">{name}</span>
                  </label>
                );
              })}
            </section>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}

export function StartProgress({ focus }: { focus(): void }) {
  const store = useWorkbenchStore();
  return store && <LaunchList starts={store.starts} focus={focus} />;
}

function LaunchList({ starts, focus }: { starts: SessionStarts; focus(): void }) {
  const jobs = starts.jobs.use();
  if (!jobs.length) return null;
  return (
    <div className="mb-1 max-h-[min(20vh,9rem)] overflow-y-auto px-2 text-xs">
      {jobs.map(({ id, title, model, failure }) => (
        <div key={id} className="flex items-center gap-2 py-1" data-start-model={model.modelId}>
          <span className="min-w-0 flex-1">
            <span className="block truncate" title={title}>
              {model.providerId} · {model.modelId} · {title}
            </span>
            {failure && <ErrorNote>{failure.reason}</ErrorNote>}
          </span>
          {failure ? (
            <>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  focus();
                  failure.retry();
                }}
              >
                {t('files.retry')}
              </Button>
              <IconButton
                label={t('common.close')}
                onClick={() => {
                  focus();
                  failure.dismiss();
                }}
              >
                <X />
              </IconButton>
            </>
          ) : (
            <span role="status" className="text-muted-foreground">
              {t('terminal.starting')}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function setupKey(id: WorkspaceId) {
  return `wevir.setup.${currentComposerScope()}.${id}`;
}
const settingUp = createStore<readonly { session: Session; terminalId: TerminalId }[]>([]);
export async function runSetup(client: WevirClient, session: Session, command: string) {
  if (!platformApi().openWindow || !command) return;
  try {
    const { terminal } = await client.request('terminal.create', {
      workspaceId: session.workspaceId,
      sessionId: session.id,
      cols: 100,
      rows: 28,
    });
    const terminalId = terminal.id;
    settingUp.set((list) => [...list, { session, terminalId }]);
    const windows = /powershell|pwsh|cmd\.exe/i.test(terminal.shell);
    const suffix = windows
      ? /cmd\.exe/i.test(terminal.shell)
        ? '\rexit\r'
        : '\rexit $LASTEXITCODE\r'
      : '; exit $?\r';
    await client.request('terminal.input', { terminalId, data: command + suffix });
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 700));
      const { terminals } = await client.request('terminal.list', { sessionId: session.id });
      const result = terminals.find((t) => t.id === terminalId);
      if (result?.status === 'running') continue;
      if (result?.exitCode !== 0)
        throw new Error(
          t('desk.setup') +
            ' · ' +
            session.cwd +
            ' · ' +
            (result?.error ?? result?.exitCode ?? '×'),
        );
      await client.request('terminal.close', { terminalId });
      break;
    }
  } finally {
    settingUp.set((list) => list.filter((s) => s.session.id !== session.id));
  }
}
export function SetupProgress() {
  const jobs = settingUp.use();
  const { client } = useHostConnection();
  return (
    <>
      {jobs.map(({ session: s, terminalId }) => (
        <p className="truncate px-2 py-1 text-xs" key={s.id}>
          {t('desk.setup')} · {s.modelId} · {t('processes.status.running')}{' '}
          <button
            type="button"
            onClick={() => void client?.request('terminal.close', { terminalId }).catch(() => {})}
          >
            {t('session.stop')}
          </button>
        </p>
      ))}
    </>
  );
}
