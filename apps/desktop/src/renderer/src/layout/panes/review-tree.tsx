import { Copy, ExternalLink } from 'lucide-react';
import { Disclosure } from '@/components/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { toAbsolutePath } from '@/files/file-path';
import { filePrefs, openInEditor, preferredEditor, useEditors } from '@/files/files-store';
import { t } from '@/i18n';
import { createPersistedStore } from '@/lib/store';
import { capabilities, platformApi } from '@/platform/platform';

export const reviewPrefs = createPersistedStore(
  'wevir.review.tree',
  { tree: false, tests: false, whitespace: false },
  (v) =>
    v && typeof v === 'object' && 'tree' in v
      ? (v as { tree: boolean; tests: boolean; whitespace: boolean })
      : undefined,
);
const viewed = createPersistedStore<Record<string, string>>('wevir.review.viewed', {}, (v) =>
  v && typeof v === 'object' ? (v as Record<string, string>) : undefined,
);
export function testPath(path: string) {
  return /(^|\/)(__tests__|tests?|specs?)\/|(?:\.test|\.spec|_test)\.[^/]+$|(^|\/)test_[^/]+\.py$/i.test(
    path,
  );
}
interface Entry {
  path: string;
  fileVersion: unknown;
  fileKey: string;
}
export function ReviewTree({
  files,
  scope,
  cwd,
  jump,
}: {
  files: Entry[];
  scope: string;
  cwd: string;
  jump: (key: string) => void;
}) {
  const editor = preferredEditor(useEditors(), filePrefs.use().editor);
  const marks = viewed.use();
  const key = (e: Entry) => `${scope}\n${e.path}`;
  const done = (e: Entry) => marks[key(e)] === String(e.fileVersion);
  function tree(entries: Entry[], prefix: string): React.ReactNode {
    const folders = new Map<string, Entry[]>();
    for (const entry of entries) {
      const path = entry.path.slice(prefix.length);
      const dir = path.slice(0, path.indexOf('/') + 1);
      const group = folders.get(dir) ?? [];
      group.push(entry);
      folders.set(dir, group);
    }
    return [...folders].map(([dir, group]) =>
      dir ? (
        <Disclosure key={dir} defaultOpen summary={dir} summaryClassName="truncate py-1">
          <div className="ml-2 border-l pl-1">{tree(group, prefix + dir)}</div>
        </Disclosure>
      ) : (
        group.map((e) => (
          <div key={e.fileKey} className="group flex items-center gap-1 py-1">
            <Checkbox
              aria-label={t('desk.viewed')}
              checked={done(e)}
              onCheckedChange={() => {
                const next = { ...marks };
                delete next[key(e)];
                if (!done(e)) next[key(e)] = String(e.fileVersion);
                viewed.set(Object.fromEntries(Object.entries(next).slice(-1000)));
              }}
            />
            <button
              type="button"
              title={e.path}
              className="min-w-0 flex-1 truncate text-left"
              onClick={() => jump(e.fileKey)}
            >
              {e.path.slice(prefix.length)}
            </button>
            <button
              className="opacity-0 group-hover:opacity-100 focus:opacity-100"
              type="button"
              title={t('markdown.copyCode')}
              onClick={() => void platformApi().copyText(e.path)}
            >
              <Copy className="size-3" />
            </button>
            {editor && capabilities().localFiles && (
              <button
                type="button"
                title={t('files.openIn', { editor: editor.name })}
                onClick={() => openInEditor(editor.id, toAbsolutePath(e.path, cwd))}
              >
                <ExternalLink className="size-3" />
              </button>
            )}
          </div>
        ))
      ),
    );
  }
  return (
    <aside className="w-[32%] max-w-64 overflow-auto border-r p-2 text-xs">
      <div className="mb-2 text-muted-foreground">
        {t('desk.viewed')} · {files.filter(done).length}/{files.length}
      </div>
      {tree(files, '')}
    </aside>
  );
}
