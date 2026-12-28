import { expect, it } from 'vitest';
import { findItems } from './find';
import type { SessionItem } from './session-items';

const items: SessionItem[] = [
  { kind: 'user', key: 'first', text: 'test' },
  { kind: 'thought', key: 'folded', fold: 'turn:1', text: 'A[0] isn’t set' },
  { kind: 'assistant', key: 'reply', text: 'A[0] is defined' },
  { kind: 'user', key: 'second', text: 'why?' },
];

it('shows a reverse prompt index before typing', () => {
  expect(findItems(items, ' ').map((r) => r.item.key)).toEqual(['second', 'first']);
});
it('matches literal syntax, hidden steps and curly quotes, preserving original text', () => {
  expect(findItems(items, 'a[0]').map((r) => r.item.key)).toEqual(['reply', 'folded']);
  expect(findItems(items, "isn't")[0]).toMatchObject({ hit: 'isn’t', item: { fold: 'turn:1' } });
  expect(findItems(items, '.*')).toHaveLength(0);
});

it('keeps offsets for every literal match within a message', () => {
  const results = findItems([{ kind: 'assistant', key: 'multi', text: '😀 A[0] a[0]' }], 'a[0]');
  expect(results.map((r) => [r.start, r.hit])).toEqual([
    [3, 'A[0]'],
    [8, 'a[0]'],
  ]);
});
