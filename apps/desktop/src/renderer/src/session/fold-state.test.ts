import type { EffectCallback } from 'react';
import { expect, it, vi } from 'vitest';
import { hooks } from '../test-hooks.test-utils';
import { FreezeFolds, setFolds, useAllOpen, useFold, useFoldSetter } from './fold-state';

const scope = { sessionId: 'ses_folds', onToggle: vi.fn() };
let frozen = false;
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('../test-hooks.test-utils')),
  useContext: (context: unknown) => (context === FreezeFolds ? frozen : scope),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useCallback: (callback: unknown) => callback,
  useLayoutEffect: (effect: EffectCallback) => hooks.effects.push(effect),
}));

it('全部收起立即记住所有折叠状态，退出时保留组和行的高度，再打开回合时只显示组头', () => {
  const turn = 'turn:a';
  const details = ['w:one', 'line:one', 'line:two'];
  const keys = [turn, ...details];
  const render = () => {
    const open = hooks.render(() => details.map((key) => useFold(key, true)[0]));
    for (const effect of hooks.effects) effect();
    return open;
  };
  setFolds(scope.sessionId, keys, true);
  expect(render()).toEqual([true, true, true]);
  useFoldSetter()(keys, false);
  frozen = true;
  expect(useAllOpen(details)).toBe(false);
  expect(render()).toEqual([true, true, true]);
  expect(scope.onToggle).toHaveBeenCalledOnce();

  frozen = false;
  expect(hooks.render(() => useFold(turn, true)[0])).toBe(false);
  setFolds(scope.sessionId, [turn], true);
  hooks.reset();
  expect(render()).toEqual([false, false, false]);
  useFoldSetter()(keys, true);
  expect(render()).toEqual([true, true, true]);
});
