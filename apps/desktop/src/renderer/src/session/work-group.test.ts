import type { EffectCallback } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { findElement, hooks } from '../test-hooks.test-utils';
import type { ToolPart } from './tool-model';
import { WorkGroup } from './work-group';

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('../test-hooks.test-utils')),
  useContext: () => undefined,
  useId: () => 'group',
  useEffect: () => {},
  useEffectEvent: (fn: unknown) => fn,
  useLayoutEffect: (effect: EffectCallback) => hooks.effects.push(effect),
}));
vi.mock('./fold-state', () => ({ useFold: () => [true], useTranscriptSessionId: () => undefined }));

afterEach(() => {
  hooks.reset();
  vi.unstubAllGlobals();
});

function render(count: number, live = true) {
  const entries = Array.from(
    { length: count },
    (_, i): ToolPart => ({
      type: 'tool',
      key: `t:${i}`,
      toolCallId: String(i),
      toolName: 'shell',
      display: { kind: 'shell', command: 'pwd' },
      status: 'completed',
      input: {},
      startedAt: '2026-12-31T00:00:00Z',
    }),
  );
  const tree = hooks.render(() =>
    WorkGroup({
      foldKey: 'group',
      entries,
      turnActive: true,
      tail: live,
      live: live ? 'running' : undefined,
    }),
  );
  return findElement(tree, (el) => el.type === 'ul');
}

it('超过 50 行后用样式类限制列表高度，接上正文仍显示末行', () => {
  expect(render(50).props['data-work-list']).toBe('clipped');
  const list = render(51);
  expect(list.props.className).toContain('max-h-[min(40dvh,360px)]');
  expect(list.props.className).toContain('overflow-y-auto');
  expect(findElement(render(85, false), (el) => el.key === 't:84')).toBeDefined();
});

it('上翻后重新挂载长列表，恢复与渲染窗口对应的滚动位置', () => {
  vi.stubGlobal('ResizeObserver', class {});
  const list = render(85);
  const position = { scrollTop: 1080, clientHeight: 331, scrollHeight: 2040 };
  const onScroll = list.props.onScroll as (e: { currentTarget: typeof position }) => void;
  onScroll({ currentTarget: position });
  const reopened = render(85);
  const node = { scrollTop: 0, children: [] };
  (reopened.props.ref as { current: typeof node }).current = node;
  for (const effect of hooks.effects) effect();
  expect(node.scrollTop).toBe(1080);
  expect(findElement(reopened, (el) => el.key === 't:45')).toBeDefined();
});
