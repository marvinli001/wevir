import { describe, expect, it } from 'vitest';
import { codePreview, codeRows, highlight, lineQuote } from './code';
import { parseFilePatch } from './diff';
import { parseMarkdown, tableTSV } from './markdown';

it('bounds both tall and unbroken code previews without losing the line count', () => {
  const small = Array(40).fill('a').join('\n');
  expect(codePreview(small)).toEqual({ preview: small, count: 40, folded: false });
  const long = codePreview(`${small}\nb`);
  expect(long.count).toBe(41);
  expect(long.preview.split('\n')).toHaveLength(16);
  const input = `${'a'.repeat(1999)}😀${'0'.repeat(5000)}\n\nlast`;
  const rows = codeRows(input);
  expect(rows.map((row) => row.number)).toEqual([1, undefined, undefined, undefined, 2, 3]);
  expect(rows[1]?.text.startsWith('😀')).toBe(true);
  expect(rows.map((row) => row.text).join('')).toBe(input.replaceAll('\n', ''));
  const huge = codePreview(`${'a'.repeat(1999)}😀${'0'.repeat(5000)}`);
  expect(huge.preview).toBe(`${'a'.repeat(1999)}…`);
});

it('highlights only bounded inputs and keeps strings and comments intact', () => {
  const text = 'const url = "https://app"; // 123\nreturn 42;';
  const tokens = highlight(text, 'TS');
  expect(tokens.map((t) => t.text).join('')).toBe(text);
  expect(tokens.filter((t) => t.color).map((t) => t.text)).toEqual([
    'const',
    '"https://app"',
    '// 123',
    'return',
    '42',
  ]);
  expect(highlight(text, 'text')).toHaveLength(1);
  const dense = '1 '.repeat(1000);
  const bounded = highlight(dense, 'js');
  expect(bounded.length).toBeLessThan(260);
  expect(bounded.map((token) => token.text).join('')).toBe(dense);
  const code = `${text}\n`.repeat(100);
  const many = highlight(code, 'ts');
  expect(many.map((token) => token.text).join('')).toBe(code);
  expect(many.filter((token) => token.color)).toHaveLength(500);
  expect(many.every((token) => code.startsWith(token.text, token.start))).toBe(true);
  expect(highlight('print(1) # hi', 'py').at(-1)?.text).toBe('# hi');
});

it('copies plain aligned cells including empty cells as TSV', () => {
  const table = parseMarkdown('|a|b|\n|---|---|\n|**one**|\n|two|3|')[0];
  if (table?.kind !== 'table') throw Error('expected a table');
  expect(tableTSV(table)).toBe('a\tb\none\t\ntwo\t3');
});

describe('lineQuote', () => {
  const source = { path: 'new.ts', previousPath: 'old.ts' };
  const rows = parseFilePatch(
    '@@ -2,3 +5,3 @@\n context\n-before\n+\tafter\n end\n@@ -9 +10 @@\n another',
  );
  it('uses original text, honours direction and the correct side of a rename', () => {
    expect(lineQuote(source, rows, 3, 4)).toMatchObject({
      label: 'new.ts:L6-L7',
      text: '\tafter\nend',
    });
    expect(lineQuote(source, rows, 2, 1)).toMatchObject({
      label: 'a/old.ts:L2-L3',
      text: 'context\nbefore',
    });
    expect(
      lineQuote({ ...source, side: 'old' }, [{ kind: 'context', newLine: 9, text: 'gone' }], 0, 0)
        ?.label,
    ).toBe('a/old.ts:L9');
  });
  it('does not invent a continuous range across sides or hunks', () => {
    expect(lineQuote(source, rows, 0, 0)).toBeUndefined();
    expect(lineQuote(source, rows, 2, 3)).toBeUndefined();
    expect(lineQuote(source, rows, 4, 6)).toBeUndefined();
  });
});
