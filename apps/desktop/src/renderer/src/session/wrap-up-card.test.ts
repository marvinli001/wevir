import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WrapUpCard } from './wrap-up-card';

vi.mock('@/data/dismissed-wrap-ups', () => ({ useWrapUpDismissed: () => false }));

const recap = '保留原来的滚动位置。';
const choice = { ask: '提交改动吗？', actions: [{ label: '提交', message: '提交这些改动。' }] };
function render(wrapUp: Parameters<typeof WrapUpCard>[0]['wrapUp'], hasAnswer = true) {
  return renderToStaticMarkup(createElement(WrapUpCard, { turnId: 'trn_1', wrapUp, hasAnswer }));
}

it('只有回顾不占行，下一步按是否阻塞分层，有正文时不再附回顾', () => {
  const base = { seq: 1, recap };
  expect(render(base)).toBe('');
  const optional = render({ ...base, ...choice });
  expect(optional).toContain('wrap-up-actions');
  expect(optional).not.toContain(recap);
  const blocked = { ...base, ...choice, blocked: true } as const;
  expect(render(blocked)).toContain('wrap-up-card');
  expect(render(blocked)).toContain(choice.ask);
  expect(render(blocked)).not.toContain(recap);
  expect(render(blocked, false)).toContain(recap);
});
