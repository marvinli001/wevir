import { ArchiveRestore } from 'lucide-react';
import { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { t } from '@/i18n';
import { hasDraft, useComposerDraft } from './composer-drafts';

export function Stash({ id }: { id: string }) {
  const { store, draft, stash = [] } = useComposerDraft(id);
  const [open, setOpen] = useState(false);
  if (!stash.length && !hasDraft(draft)) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="flex items-center gap-1 rounded p-1 hover:bg-muted"
        aria-label={t('desk.stash')}
      >
        <ArchiveRestore className="size-4" />
        {stash.length || null}
      </PopoverTrigger>
      <PopoverContent className="max-h-72 w-64 overflow-auto p-1 text-xs">
        {hasDraft(draft) && (
          <button
            className="w-full rounded p-2 text-left hover:bg-muted"
            type="button"
            onClick={() => {
              store.exchange();
              setOpen(false);
            }}
          >
            {t('desk.stash')}
          </button>
        )}
        {stash.map((item, i) => (
          <button
            type="button"
            // biome-ignore lint/suspicious/noArrayIndexKey: 草稿可以完全相同，按暂存位置交换。
            key={i + item.text}
            className="block w-full truncate rounded p-2 text-left hover:bg-muted"
            onClick={() => {
              store.exchange(i);
              setOpen(false);
            }}
          >
            {item.text ||
              item.pastes[0]?.text ||
              item.attachments[0]?.name ||
              t('composer.attachFiles')}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
