import type { ChatMessage } from '@wevir/client-sdk';
import { describe, expect, it } from 'vitest';
import { citationOf } from './citation';
import { serializeTable } from './markdown/extras';
import { findHits } from './session-find';
import { searchRows } from './tool-result';

describe('conversation reading', () => {
  it('includes offscreen work and distinguishes repeated hits', () => {
    const messages: ChatMessage[] = [
      {
        id: 'a',
        turnId: 'trn_a',
        seqRange: [1, 2],
        role: 'assistant',
        parts: [
          {
            type: 'tool',
            key: 'one',
            toolName: 'read',
            toolCallId: 'file',
            display: { kind: 'read' },
            input: {},
            status: 'completed',
            startedAt: '2026-10-10T00:00:00Z',
            output: { text: 'Foo foo', truncated: false },
          },
        ],
      },
    ];
    const hits = findHits(messages, 'foo');
    expect(hits.map((h) => h.ordinal)).toEqual([0, 1]);
    expect(hits[0]?.folds).toEqual(['turn:trn_a', 'w:one', 'line:one']);
    expect(findHits(messages, '.*')).toHaveLength(0);
  });
  it('parses only structured remarks', () => {
    expect(citationOf('> [↗](wevir-cite:a:9:2)\n> line\n> next\n\nnote')).toEqual({
      id: 'a:9',
      ordinal: 2,
      text: 'line\nnext',
      comment: 'note',
    });
    expect(citationOf('> ordinary quote')).toBeUndefined();
  });
  it('preserves table separators, quotes and newlines', () => {
    const rows = [
      ['a', 'b'],
      ['x|y', 'x"y\n'],
    ];
    expect(serializeTable(rows, 'CSV')).toBe('"a","b"\r\n"x|y","x""y\n"');
    expect(serializeTable(rows, 'Markdown')).toContain('| x\\|y | x"y<br> |');
  });
  it('keeps drive letters, repeated paths and colons in results', () => {
    expect(searchRows('C:\\x.ts:3:a:b\nC:\\x.ts:4:d')?.get('C:\\x.ts')).toEqual([
      { line: 3, text: 'a:b' },
      { line: 4, text: 'd' },
    ]);
  });
});
