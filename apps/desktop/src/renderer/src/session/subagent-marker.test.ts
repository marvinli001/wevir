import type { SubagentSummary } from '@wevir/protocol';
import { createContext, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SubagentRow } from './subagent-marker';

vi.mock('./subagent-avatar', () => ({ SubagentAvatar: () => null }));
vi.mock('./work-group', () => ({ WorkspaceRoot: createContext('/repo') }));

it('运行卡显示标题、角色与活动，结束标记紧凑显示总用时', () => {
  const subagent: SubagentSummary = {
    sessionId: 'ses_child',
    parentToolCallId: 'spawn',
    title: '检查登录',
    role: 'worker',
    nickname: '检查登录',
    modelId: 'test',
    status: 'running',
    startedAt: new Date(Date.now() - 5000).toISOString(),
    currentActivity: { kind: 'read', target: '/repo/auth.ts' },
    pendingApprovals: [],
  };
  const render = (ended?: 'completed') =>
    renderToStaticMarkup(
      createElement(SubagentRow, {
        parts: [
          {
            type: 'subagent',
            key: 'key',
            subagent: ended
              ? {
                  ...subagent,
                  status: ended,
                  endedAt: new Date(Date.parse(subagent.startedAt) + 3000).toISOString(),
                }
              : subagent,
            ended,
          },
        ],
      }),
    );
  const card = render();
  expect(card.match(/检查登录/g)).toHaveLength(1);
  expect(card).toContain('worker');
  expect(card).toContain('正在读取');
  expect(card).toContain('auth.ts');
  expect(card).not.toContain('/repo/');
  expect(card).toMatch(/0:0\d/);
  expect(card).not.toContain('shimmer');
  const done = render('completed');
  expect(done).toContain('检查登录已完成');
  expect(done).toContain('3 秒');
  expect(done).not.toContain('正在读取');
});
