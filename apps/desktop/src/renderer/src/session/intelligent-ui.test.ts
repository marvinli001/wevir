import { describe, expect, it } from 'vitest';
import { readUiEvent, uiDocument } from './intelligent-ui';

describe('IntelligentUI', () => {
  const rpc = { jsonrpc: '2.0', id: 3 };
  const message = { ...rpc, method: 'ui/message' };
  const text = { type: 'text', text: '增长率 5%' };

  it('只接受一段由用户确认的纯文本', () => {
    for (const content of [text, [text]]) {
      expect(readUiEvent({ ...message, params: { role: 'user', content } })).toEqual({
        method: message.method,
        id: 3,
        text: text.text,
      });
    }
    for (const content of [
      [],
      [text, text],
      { type: 'image' },
      { ...text, text: '  ' },
      { ...text, text: 'x'.repeat(2001) },
    ]) {
      expect(readUiEvent({ ...message, params: { role: 'user', content } })).toBeUndefined();
    }
    const params = { role: 'user', content: text };
    for (const override of [
      { jsonrpc: '1.0' },
      { id: null },
      { id: Number.NaN },
      { method: 'session.send' },
      { params: { ...params, role: 'assistant' } },
    ])
      expect(readUiEvent({ ...message, params, ...override })).toBeUndefined();
  });

  it('链接只接受无凭据的 HTTP(S) 地址', () => {
    const open = (url: string) => readUiEvent({ ...rpc, method: 'ui/open-link', params: { url } });
    expect(open('https://example.org')).toMatchObject({ url: 'https://example.org/' });
    for (const url of [
      'file:///tmp/a',
      'wevir://app',
      'javascript:alert(1)',
      'http://',
      'https://u:p@example.org/',
    ])
      expect(open(url)).toBeUndefined();
  });

  it('只按有效的尺寸通知更新高度，不能改变宽度或无限撑高消息流', () => {
    const size = (height: number) =>
      readUiEvent({
        jsonrpc: '2.0',
        method: 'ui/notifications/size-changed',
        params: { width: 9000, height },
      });
    expect(size(160.2)).toEqual({ height: 161 });
    expect(size(0)).toEqual({ height: 48 });
    expect(size(9000)).toEqual({ height: 720 });
    expect(size(-1)).toBeUndefined();
    expect(size(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it('首帧主题不能提前关闭脚本，页面脚本在桥之后执行', () => {
    const html = '<button>ok</button><script>run()</script>';
    const doc = uiDocument(html, {
      theme: 'dark',
      styles: { variables: { '--font-ui': '</script><script>bad()</script>' } },
    });
    expect(doc).not.toContain('<script>bad()');
    expect(doc.indexOf('window.wevirUI')).toBeGreaterThan(0);
    expect(doc.endsWith(html)).toBe(true);
  });
});
