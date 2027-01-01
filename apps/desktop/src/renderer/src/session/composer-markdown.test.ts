import { describe, expect, it } from 'vitest';
import { markdownBreak, markdownSegments } from './composer-markdown';

describe('Markdown 换行', () => {
  it.each([
    ['- 事项', '\n- '],
    ['  9) 事项', '\n  10) '],
    ['> 42. [x] 完成', '\n> 43. [ ] '],
    ['* [ ] 待办', '\n* [ ] '],
    ['```ts\n  if (a) {', '\n    '],
    ['~~~\n\tcode', '\n\t'],
    ['````\n```\n  - 普通代码', '\n  '],
  ])('延续 %s', (text, insert) => {
    expect(markdownBreak(text, text.length)).toEqual({ start: text.length, insert });
  });

  it('空项退出列表，行中换行不删除后文，闭合围栏后使用普通换行', () => {
    expect(markdownBreak('abc\n- [ ] ', 10)).toEqual({ start: 4, insert: '' });
    expect(markdownBreak('- 保留', 2)).toEqual({ start: 2, insert: '\n- ' });
    const text = '```js\n  x\n```\n普通';
    expect(markdownBreak(text, text.length)).toBeUndefined();
  });
});

it('装饰不改变原文，文件、技能、引用和代码相互区分', () => {
  const text = '# 标题\n> 引用\n- **重点** @`a b.ts` $skill `@code` a@b.co\n~~~\n@code\n~~~';
  const parts = markdownSegments(text);
  expect(parts.map((part) => part.text).join('')).toBe(text);
  expect(parts.filter((part) => part.mark === 'reference').map((part) => part.text)).toEqual([
    '> 引用',
    '@`a b.ts`',
    '$skill',
  ]);
  expect(parts.map((part) => part.mark)).toEqual(
    expect.arrayContaining(['heading', 'list', 'strong', 'code']),
  );
  const long = '@ref '.repeat(20000);
  const limited = markdownSegments(long);
  expect(limited.length).toBeLessThan(520);
  expect(limited.map((part) => part.text).join('')).toBe(long);
});
