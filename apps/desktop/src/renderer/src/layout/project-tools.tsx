import type { MethodResult, Session, WorkspaceId } from '@wevir/protocol';
import { GitCommitHorizontal, GitPullRequest, Play } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { changesPrefs, openChanges } from '@/changes/changes-store';
import { useGitStatus } from '@/changes/git-data';
import { GitWorkflowMenu } from '@/changes/git-workflow';
import { ErrorNote } from '@/components/error-note';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useWorkbenchStore } from '@/data/workbench-data';
import { describe, useCan, useHostConnection } from '@/host/host-connection';
import { t } from '@/i18n';
import { platformApi } from '@/platform/platform';
import { paths } from '@/routes/paths';
import { setDraft } from '@/session/composer';
import { runSetup, setupKey } from '@/session/worktree-start';
import { usePanes } from './pane-controller';

type Pull = MethodResult<'git.pullRequests'>['pulls'][number];
const button =
  'flex min-w-0 items-center gap-1 rounded-md p-1 text-xs hover:bg-muted disabled:opacity-50';

export function ProjectTools({
  workspaceId,
  session,
}: {
  workspaceId: WorkspaceId;
  session: Session | undefined;
}) {
  const { client } = useHostConnection();
  const panes = usePanes();
  const terminal = useCan('terminal.write');
  const publish = useCan('git.publish');
  const write = useCan('workspace.write');
  const [scripts, setScripts] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [setup, setSetup] = useState('');
  const scope = { workspaceId, ...(session && { sessionId: session.id }) };
  async function load() {
    setScripts([]);
    setSetup(localStorage.getItem(setupKey(workspaceId)) ?? '');
    setError('');
    const data = await client?.request('workspace.readFile', { ...scope, path: 'package.json' });
    if (!data?.text) return;
    const json = JSON.parse(data.text);
    const manager = /^(pnpm|yarn|bun|npm)@/.exec(json.packageManager)?.[1] ?? 'npm';
    setScripts(
      Object.keys(json.scripts ?? {})
        .filter((k) => /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(k))
        .map((k) => `${manager} run ${k}`),
    );
  }
  async function execute(command: string) {
    if (!client || !command.trim()) return;
    const { terminal } = await client.request('terminal.create', { ...scope, cols: 100, rows: 30 });
    panes?.open({ kind: 'terminal', params: { id: terminal.id, label: command } });
    await client.request('terminal.input', { terminalId: terminal.id, data: `${command}\r` });
  }
  return (
    <div className="flex min-w-0 items-center gap-1">
      {session && write && client?.supports('git_workflow') && <GitActions session={session} />}
      {terminal && client?.supports('user_terminal') && (
        <Popover
          onOpenChange={(open) => {
            if (open) void load().catch((e) => setError(describe(e)));
          }}
        >
          <PopoverTrigger
            className={button}
            aria-label={t('desk.scripts')}
            title={t('desk.scripts')}
          >
            <Play className="size-3.5" />
          </PopoverTrigger>
          <PopoverContent className="max-h-80 w-72 space-y-1 overflow-auto p-2 text-xs">
            <p className="p-1 font-medium">{t('desk.scripts')}</p>
            {scripts.map((script) => (
              <button
                key={script}
                type="button"
                className={`${button} w-full font-mono`}
                onClick={() => void execute(script).catch((e) => setError(describe(e)))}
              >
                <Play className="size-3.5" />
                {script}
              </button>
            ))}
            {platformApi().openWindow && (
              <form
                className="space-y-1 border-t p-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  localStorage.setItem(setupKey(workspaceId), setup.trim());
                }}
              >
                <label>
                  {t('desk.setup')}
                  <input
                    className="mt-1 w-full rounded border p-1 font-mono"
                    maxLength={1024}
                    value={setup}
                    onChange={(e) => setSetup(e.target.value)}
                  />
                </label>
                <div className="flex gap-2">
                  <button className={button} type="submit">
                    {t('env.save')}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={!setup}
                    onClick={() => void execute(setup).catch((e) => setError(describe(e)))}
                  >
                    {t('work.verb.shell')}
                  </button>
                </div>
              </form>
            )}
            {error && <ErrorNote>{error}</ErrorNote>}
          </PopoverContent>
        </Popover>
      )}
      {session && publish && client?.supports('workspace_tools') && (
        <Pulls session={session} checkout={terminal && !!platformApi().openWindow} />
      )}
    </div>
  );
}
function GitActions({ session }: { session: Session }) {
  const scope = { workspaceId: session.workspaceId, sessionId: session.id };
  const git = useGitStatus(scope.workspaceId, scope.sessionId, session.activeTurn?.turnId);
  const panes = usePanes();
  if (!git.status?.repo) return null;
  return (
    <div className="flex max-w-48 items-center max-lg:max-w-28">
      <GitWorkflowMenu scope={scope} status={git.status} refresh={git.refresh} />
      <button
        className={button}
        title={t('commit.title')}
        type="button"
        onClick={() => {
          changesPrefs.set((p) => ({ ...p, commit: true }));
          openChanges(panes, session.id, { kind: 'uncommitted' }, session.cwd);
        }}
      >
        <GitCommitHorizontal className="size-4" />
      </button>
    </div>
  );
}
function Pulls({ session, checkout }: { session: Session; checkout: boolean }) {
  const { client } = useHostConnection();
  const navigate = useNavigate();
  const store = useWorkbenchStore();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Pull[]>([]);
  const [detail, setDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const workspaceId = session.workspaceId;
  async function run(action: () => Promise<void>) {
    if (!client || busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(describe(e));
    } finally {
      setBusy(false);
    }
  }
  const load = (number?: number) =>
    run(async () => {
      if (!client) return;
      const { pulls } = await client.request('git.pullRequests', {
        workspaceId,
        sessionId: session.id,
        ...(number && { number }),
      });
      setItems(pulls);
      setDetail(!!number);
    });
  const start = (p: Pull) =>
    run(async () => {
      if (!client || !checkout) return;
      const { session: created } = await client.request('session.create', {
        workspaceId,
        worktree: 'new',
        providerId: session.providerId,
        modelId: session.modelId,
        permissionMode: session.permissionMode,
      });
      store?.upsertSession(created);
      if (!created.worktrees?.length) throw new Error(t('worktree.notRepo'));
      await runSetup(client, created, `gh pr checkout ${p.number} --detach`);
      setDraft(created.id, [p.url, ...p.checks, ...p.comments].join('\n'));
      setOpen(false);
      navigate(paths.session(workspaceId, created.id));
    });
  return (
    <>
      <button
        title="Pull Requests"
        className={button}
        type="button"
        onClick={() => {
          setOpen(true);
          void load();
        }}
      >
        <GitPullRequest className="size-4" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80dvh] overflow-y-auto">
          <DialogTitle>Pull Requests</DialogTitle>
          {busy && <p className="text-xs">{t('search.loading')}</p>}
          {error && <ErrorNote>{error}</ErrorNote>}
          {detail && (
            <button type="button" className={button} onClick={() => void load()}>
              ← Pull Requests
            </button>
          )}
          {!busy && !error && !items.length && <p>{t('search.empty')}</p>}
          {items.map((p) => (
            <div key={p.number} className="min-w-0 space-y-1 border-t py-2 text-xs">
              <button
                type="button"
                className={`${button} text-left font-medium`}
                disabled={busy}
                onClick={() => void load(p.number)}
              >
                #{p.number} · {p.title}
              </button>
              <button
                type="button"
                className="underline"
                onClick={() => void platformApi().openExternal(p.url)}
              >
                {p.branch}
              </button>
              <p className="break-words">{p.checks.join(' / ')}</p>
              {detail && checkout && (
                <button
                  type="button"
                  disabled={busy}
                  className={button}
                  onClick={() => void start(p)}
                >
                  {t('worktree.new')} · {t('sidebar.newSession')}
                </button>
              )}
              {p.comments.map((comment, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 同一条评论可以在不同审阅中重复出现。
                <p key={i + comment} className="border-l pl-2 whitespace-pre-wrap break-words">
                  {comment}
                </p>
              ))}
            </div>
          ))}
        </DialogContent>
      </Dialog>
    </>
  );
}
