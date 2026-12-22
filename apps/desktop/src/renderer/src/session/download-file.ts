import type { FilesReadParams, FilesReadResult, SessionId } from '@wevir/protocol';
import { t } from '@/i18n';

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = name.split(/[/\\]/).at(-1) || 'attachment';
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function readSharedFile(
  read: (params: FilesReadParams) => Promise<FilesReadResult>,
  target: { sessionId: SessionId; path: string; artifactSeq?: number },
): Promise<Blob> {
  const parts: ArrayBuffer[] = [];
  let offset = 0;
  let first: FilesReadResult | undefined;
  for (;;) {
    const chunk = await read({ ...target, offset });
    first ??= chunk;
    const bytes = Uint8Array.from(atob(chunk.data), (character) => character.charCodeAt(0));
    const end = offset + bytes.length;
    if (
      chunk.path !== target.path ||
      chunk.offset !== offset ||
      chunk.size !== first.size ||
      chunk.mtimeMs !== first.mtimeMs ||
      end > chunk.size ||
      chunk.eof !== (end === chunk.size) ||
      (!chunk.eof && bytes.length === 0)
    ) {
      throw new Error(t('message.fileIncomplete'));
    }
    parts.push(bytes.buffer);
    if (chunk.eof) return new Blob(parts, { type: 'application/octet-stream' });
    offset = end;
  }
}
