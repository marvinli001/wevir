import { MESSAGE_TEXT_MAX_LENGTH } from '@wevir/protocol';
import { expect, it } from 'vitest';
import { promptHistory, recalled, withInsertion } from './compose-text';
import type { SessionItem } from './session-items';

it('keeps drafts and blank lines, and never silently truncates a quote', () => {
  expect(withInsertion('draft', 'one\r\n\ntwo', true)).toBe('draft\n> one\n> \n> two\n\n');
  expect(withInsertion('draft\n', 'next', false)).toBe('draft\nnext');
  expect(withInsertion('x'.repeat(MESSAGE_TEXT_MAX_LENGTH), '!', false)).toBeUndefined();
});

it('recalls only own nonempty prompts, newest first, without replacing edits', () => {
  const items: SessionItem[] = ['one', 'two', '', 'one'].map((text, index) => ({
    kind: 'user',
    key: String(index),
    text,
  }));
  items.push({ kind: 'assistant', key: 'reply', text: 'done' });
  const history = promptHistory(items);
  expect(history).toEqual(['one', 'two']);
  expect(recalled(history, '', undefined, true)).toBe('one');
  expect(recalled(history, 'one', 'one', true)).toBe('two');
  expect(recalled(history, 'two', 'two', false)).toBe('one');
  expect(recalled(history, 'one', 'one', false)).toBe('');
  expect(recalled(history, 'edited', 'one', false)).toBeUndefined();
  expect(recalled(history, 'two', undefined, true)).toBeUndefined();
});
