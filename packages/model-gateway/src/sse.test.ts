import { describe, expect, it } from 'vitest';
import { SseParser, sseEvent } from './sse.js';

describe('SseParser', () => {
  it('按空行分事件；data: 后的一个空格去掉；没有空格也行；注释与 id 行忽略', () => {
    const p = new SseParser();
    expect(p.push('event: a\ndata: {"x":1}\n\n: keep-alive\n\ndata:{"y":2}\nid: 3\n\n')).toEqual([
      { event: 'a', data: '{"x":1}' },
      { data: '{"y":2}' },
    ]);
  });

  it('分块边界落在字段、CRLF 或多字节字符中时，保留跨行数据和尾部事件', () => {
    const bytes = new TextEncoder().encode('event: a\r\ndata: 甲\r\ndata: 乙\r\n\r\ndata: 末尾');
    for (let size = 1; size <= bytes.length; size++) {
      const parser = new SseParser();
      const events = [];
      for (let i = 0; i < bytes.length; i += size) {
        events.push(...parser.push(bytes.subarray(i, i + size)));
      }
      expect(events).toEqual([{ event: 'a', data: '甲\n乙' }]);
      expect(parser.end()).toEqual([{ data: '末尾' }]);
    }
  });

  it('同一事件的多行 data 用换行拼接；流结束时没有空行收尾的最后一个事件也交出', () => {
    const p = new SseParser();
    expect(p.push('data: a\ndata: b\n')).toEqual([]);
    expect(p.end()).toEqual([{ data: 'a\nb' }]);
    const q = new SseParser();
    expect([...q.push('data: [DONE]'), ...q.end()]).toEqual([{ data: '[DONE]' }]);
  });

  it('sseEvent 带 event 行', () => {
    expect(sseEvent({ type: 'response.created', response: { id: 'r' } })).toBe(
      'event: response.created\ndata: {"type":"response.created","response":{"id":"r"}}\n\n',
    );
  });

  it('长行跨多个chunk后继续解析后续行与最后事件', () => {
    const parser = new SseParser();
    const text = 'x'.repeat(1024);
    parser.push('data: ');
    for (let i = 0; i < 100; i++) expect(parser.push(text)).toEqual([]);
    expect(parser.push('\r\n\r\ndata: end')).toEqual([{ data: text.repeat(100) }]);
    expect(parser.end()).toEqual([{ data: 'end' }]);
  });
});
