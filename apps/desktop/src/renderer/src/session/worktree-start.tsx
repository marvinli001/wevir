import type { WevirClient } from '@wevir/client-sdk';
import type { Session, TerminalId, WorkspaceId } from '@wevir/protocol';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ErrorNote } from '@/components/error-note';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { isPickable } from '@/data/sources';
import { useAccounts, useWorkbenchProviders, useWorkbenchStore } from '@/data/workbench-data';
import { describe, useCan, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { createStore } from '@/lib/store';
import { platformApi } from '@/platform/platform';
import { paths } from '@/routes/paths';
import { currentComposerScope } from './composer-drafts';
import { type ModelChoice, modelsOf } from './model-picker';

export const alternatives = createStore<{ id: WorkspaceId; models: ModelChoice[] } | undefined>(
  undefined,
);
export function WorktreeStart({ id, local }: { id: WorkspaceId; local: () => void }) {
  const { client } = useHostConnection();
  const accounts = useAccounts();
  const providers = useWorkbenchProviders();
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
      <PopoverTrigger className="shrink-0 rounded px-2 py-1 text-xs hover:bg-muted">
        {t('desk.fan')}
        {models.length ? ` +${models.length}` : ''}
      </PopoverTrigger>
      <PopoverContent className="max-h-[50vh] w-72 overflow-auto p-2 text-xs">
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
        <p className="p-1 font-medium">
          {t('desk.fan')} · {t('worktree.new')}
        </p>
        {providers
          ?.filter((p) => isPickable(p, accounts))
          .map((p) => (
            <div key={p.id}>
              <p className="p-1 text-muted-foreground">{p.displayName}</p>
              {modelsOf(p).map((m) => {
                const same = (item: ModelChoice) =>
                  item.providerId === p.id && item.modelId === m.id;
                const checked = models.some(same);
                return (
                  <label className="flex gap-2 rounded p-1 hover:bg-muted" key={m.id}>
                    <Checkbox
                      checked={checked}
                      disabled={!checked && models.length >= 2}
                      onCheckedChange={() =>
                        alternatives.set({
                          id,
                          models: checked
                            ? models.filter((c) => !same(c))
                            : [...models, { providerId: p.id, modelId: m.id }],
                        })
                      }
                    />
                    {m.id}
                  </label>
                );
              })}
            </div>
          ))}
      </PopoverContent>
    </Popover>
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
