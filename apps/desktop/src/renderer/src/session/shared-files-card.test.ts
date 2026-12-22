import type { SessionId } from '@wevir/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { downloadBlob, readSharedFile } from './download-file';
import { SharedFilesCard } from './shared-files-card';
import { WorkspaceRoot } from './work-group';

vi.mock('./work-group', async () => ({
  WorkspaceRoot: (await import('react')).createContext(undefined),
}));
vi.mock('./fold-state', () => ({ useTranscriptSessionId: () => 'ses_chat' }));
vi.mock('@/files/file-link-menu', () => ({ useFileContextMenu: () => undefined }));
vi.mock('@/files/files-data', () => ({ useSyncArtifactsSupported: () => false }));
vi.mock('@/layout/panes/files-pane', () => ({ fileIcon: () => () => null }));
vi.mock('@/platform/platform', () => ({ capabilities: () => ({ localFiles: false }) }));
const access = vi.hoisted(() => ({ readable: true, supported: true }));
vi.mock('@/host/host-connection', () => ({
  useCan: (permission: string) => permission === 'workspace.read' && access.readable,
  useHostConnection: () => ({
    client: { supports: (feature: string) => feature === 'files_read' && access.supported },
  }),
}));

const target = { sessionId: 'ses_chat' as SessionId, path: 'out/a.pdf' };
const chunk = {
  path: target.path,
  offset: 0,
  size: 3,
  mime: 'application/pdf',
  mtimeMs: 1,
  data: 'AP8=',
  eof: false,
};

describe('Web 无项目对话的交付文件', () => {
  it('只在有读取权限和分块能力时提供下载，不显示本机操作', () => {
    const render = () =>
      renderToStaticMarkup(
        createElement(
          WorkspaceRoot,
          { value: '/data/chats/ses_chat' },
          createElement(SharedFilesCard, {
            part: {
              type: 'files',
              key: 'f:7',
              files: [{ path: target.path, name: 'a.pdf', size: 3 }],
            },
          }),
        ),
      );
    const html = render();
    expect(html).toContain('save-shared-file');
    expect(html).not.toMatch(/(open|reveal)-shared-file/);
    access.readable = false;
    expect(render()).not.toContain('save-shared-file');
    access.readable = true;
    access.supported = false;
    expect(render()).not.toContain('save-shared-file');
    access.supported = true;
  });

  it('仅按会话与相对路径分块读二进制，下载使用文件名并释放 URL', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(chunk)
      .mockResolvedValueOnce({
        ...chunk,
        offset: 2,
        data: 'AQ==',
        eof: true,
      });
    const blob = await readSharedFile(read, target);
    expect(read.mock.calls).toEqual([[{ ...target, offset: 0 }], [{ ...target, offset: 2 }]]);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 255, 1]);
    const link = { click: vi.fn(), href: '', download: '' };
    vi.useFakeTimers();
    vi.stubGlobal('document', { createElement: () => link });
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    try {
      downloadBlob(blob, target.path);
      expect(link.download).toBe('a.pdf');
      expect(link.click).toHaveBeenCalledOnce();
      vi.runAllTimers();
      expect(revoke).toHaveBeenCalledWith(link.href);
    } finally {
      revoke.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('接受空文件，拒绝提前结束或读取中被替换的文件', async () => {
    const empty = { ...chunk, size: 0, data: '', eof: true };
    expect((await readSharedFile(async () => empty, target)).size).toBe(0);
    await expect(readSharedFile(async () => ({ ...chunk, eof: true }), target)).rejects.toThrow();
    await expect(
      readSharedFile(
        async ({ offset }) =>
          offset ? { ...chunk, offset, mtimeMs: 2, data: 'AQ==', eof: true } : chunk,
        target,
      ),
    ).rejects.toThrow();
  });
});
