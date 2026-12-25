import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolDetails } from './tool-details';
import type { ToolPart } from './tool-model';

function command(extra: Partial<ToolPart> = {}): ToolPart {
  return {
    type: 'tool',
    key: 't:exec-1',
    toolCallId: 'exec-1',
    toolName: 'commandExecution',
    display: { kind: 'shell', command: 'rg match present missing' },
    status: 'failed',
    input: {
      type: 'commandExecution',
      command: 'rg match present missing',
      cwd: '/tmp',
      status: 'inProgress',
      aggregatedOutput: null,
      exitCode: null,
      processId: '123',
    },
    startedAt: '2026-11-01T10:00:00.000Z',
    ...extra,
  };
}

describe('ToolDetails', () => {
  it('部分输出后失败：展示最终退出码、匹配内容与错误，参数中不展示启动状态', () => {
    const html = renderToStaticMarkup(
      createElement(ToolDetails, {
        part: command({
          exitCode: 2,
          output: {
            text: 'present:1:match\nrg: missing: No such file or directory (os error 2)',
            truncated: false,
          },
        }),
      }),
    );
    expect(html).toContain('退出码 2');
    expect(html).toContain('data-shell-exit="2"');
    expect(html).toContain('lucide-circle-alert');
    expect(html).toMatch(/<pre[^>]*tabindex="0"/i);
    expect(html.match(/data-action="copy-message"/g)).toHaveLength(2);
    expect(html).toContain('present:1:match');
    expect(html).toContain('No such file or directory');
    expect(html).toContain('/tmp');
    for (const field of ['inProgress', 'aggregatedOutput', 'exitCode', 'processId']) {
      expect(html).not.toContain(field);
    }
  });

  it('无输出的成功命令仍展示退出码 0；旧记录不推测最终退出码', () => {
    const success = renderToStaticMarkup(
      createElement(ToolDetails, { part: command({ status: 'completed', exitCode: 0 }) }),
    );
    expect(success).toContain('退出码 0');
    expect(success).toContain('无输出');
    expect(success.match(/data-action="copy-message"/g)).toHaveLength(1);
    const historical = renderToStaticMarkup(createElement(ToolDetails, { part: command() }));
    expect(historical).not.toContain('退出码');
    expect(historical).not.toContain('inProgress');
  });

  it('命令摘要不能代替多行命令，归类为搜索的命令仍保留退出码', () => {
    const shell = renderToStaticMarkup(
      createElement(ToolDetails, {
        part: command({
          display: { kind: 'shell', summary: 'run checks' },
          input: { cwd: '/project', command: 'pwd\nls' },
        }),
      }),
    );
    expect(shell).toContain('pwd\nls');
    expect(shell).toContain('/project');
    const search = renderToStaticMarkup(
      createElement(ToolDetails, {
        part: command({ display: { kind: 'search', query: 'match' }, exitCode: 1 }),
      }),
    );
    expect(search).toContain('退出码 1');
  });

  it('Codex 托管的网页搜索没有结果时不写“无输出”，有结果时照常展示', () => {
    const search = (extra: Partial<ToolPart> = {}): ToolPart => ({
      ...command(),
      toolName: 'webSearch',
      display: { kind: 'search', summary: 'uiarc tabs', query: 'uiarc tabs' },
      status: 'completed',
      input: { type: 'webSearch', id: 'exec-1', query: 'uiarc tabs', action: null },
      ...extra,
    });
    const hosted = renderToStaticMarkup(createElement(ToolDetails, { part: search() }));
    expect(hosted).toContain('uiarc tabs');
    expect(hosted).not.toContain('无输出');
    const standalone = renderToStaticMarkup(
      createElement(ToolDetails, {
        part: search({ output: { text: 'Tabs\nhttps://uiarc.dev/tabs', truncated: false } }),
      }),
    );
    expect(standalone).toContain('https://uiarc.dev/tabs');
  });
});

it('结构化参数只省略完整可见的单行目标，链接仅限网页', () => {
  const show = (input: unknown) =>
    renderToStaticMarkup(
      createElement(ToolDetails, {
        visibleTarget: 'match',
        part: command({ toolName: 'find', display: { kind: 'search' }, input }),
      }),
    );
  const html = show({
    query: 'match',
    url: 'https://example.com',
    path: 'file:///tmp',
    nested: [1, 2],
    body: 'match\nmore',
  });
  expect(html).not.toContain('>query<');
  expect(html).toContain('[1,2]');
  expect(html).toContain('match\nmore');
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(show({ $truncated: true, preview: 'raw', originalLength: 80 })).toContain('<pre');
  expect(show('raw')).toContain('<pre');
});

it('大输出按字符折叠，保留复制按钮并标注字节和超大警示', () => {
  const show = (text: string) =>
    renderToStaticMarkup(
      createElement(ToolDetails, { part: command({ output: { text, truncated: false } }) }),
    );
  expect(show('x'.repeat(7999) + '尾')).toContain('尾');
  const html = show('😀'.repeat(2000) + 'x'.repeat(6001));
  expect(html).toContain('😀'.repeat(2000));
  expect(html).not.toContain('xxx');
  expect(html).toContain('14 KB');
  expect(html.match(/data-action="copy-message"/g)).toHaveLength(2);
  expect(show('x'.repeat(50000))).not.toContain('lucide-triangle-alert');
  expect(show('x'.repeat(50001))).toContain('lucide-triangle-alert');
});
