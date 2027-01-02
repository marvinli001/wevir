import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { SessionStarts } from './start-session-model';
import { StartProgress } from './worktree-start';

const jobs = vi.fn<SessionStarts['jobs']['use']>();
vi.mock('@/data/workbench-data', () => ({
  useWorkbenchStore: () => ({ starts: { jobs: { use: jobs } } }),
}));

it('首条消息发送时不占行，多模型并行时只显示失败项', () => {
  const render = () => renderToStaticMarkup(createElement(StartProgress, { focus: vi.fn() }));
  const pending = { id: '1', model: { providerId: 'p', modelId: 'a' }, title: '待发送内容' };
  jobs.mockReturnValue([pending]);
  expect(render()).toBe('');

  jobs.mockReturnValue([
    pending,
    {
      id: '2',
      model: { providerId: 'p', modelId: 'b' },
      title: '失败内容',
      failure: { reason: '连接失败', retry: vi.fn(), dismiss: vi.fn() },
    },
  ]);
  const html = render();
  expect(html).not.toContain(pending.title);
  expect(html).toContain('data-start-model="b"');
  expect(html).toContain('连接失败');
  expect(html).toContain('重试');
  expect(html).toContain('aria-label="关闭"');
});
