const LIST = /^([ \t]*(?:>[ \t]*)*)([-+*]|(\d{1,9})[.)])([ \t]+)(\[[ xX]\][ \t]+)?/;
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;

function nextFence(line: string, open: string | undefined) {
  const match = FENCE.exec(line);
  const marker = match?.[1];
  if (!marker) return open;
  if (!open) return marker;
  return marker.startsWith(open) && !match?.[2]?.trim() ? undefined : open;
}

/** 只接管有结构的换行。普通换行、选区替换都留给文本框。 */
export function markdownBreak(text: string, caret: number) {
  const lines = text.slice(0, caret).split('\n');
  const line = lines.pop() ?? '';
  let fence: string | undefined;
  for (const previous of lines) fence = nextFence(previous, fence);
  if (nextFence(line, fence)) {
    const indent = /^[ \t]*/.exec(line)?.[0] ?? '';
    const extra = fence && /[({[]\s*$/.test(line) ? (indent.includes('\t') ? '\t' : '  ') : '';
    return { start: caret, insert: `\n${indent}${extra}` };
  }
  const item = LIST.exec(line);
  if (!item) return;
  const [prefix, indent, bullet, number, space, task] = item;
  if (!line.slice(prefix.length).trim() && !text.slice(caret).split('\n', 1)[0]?.trim())
    return { start: caret - line.length, insert: '' };
  const next = number ? String(Number(number) + 1) + bullet?.slice(-1) : bullet;
  return { start: caret, insert: `\n${indent}${next}${space}${task ? '[ ] ' : ''}` };
}

type Mark = 'code' | 'reference' | 'heading' | 'strong' | 'list' | 'link';
interface Segment {
  start: number;
  text: string;
  mark?: Mark;
}

// 不生成 HTML，不改字符和字宽。限制装饰数量，超长草稿保留其余原文。
export function markdownSegments(text: string): Segment[] {
  const segments: Segment[] = [];
  let end = 0;
  function mark(start: number, value: string, mark: Mark) {
    if (start > end) segments.push({ start: end, text: text.slice(end, start) });
    segments.push({ start, text: value, mark });
    end = start + value.length;
  }
  let offset = 0;
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    if (segments.length >= 512) break;
    const next = nextFence(line, fence);
    if (fence || next) {
      if (line) mark(offset, line, 'code');
    } else if (/^ {0,3}>($|\s)/.test(line)) {
      mark(offset, line, 'reference');
    } else if (/^ {0,3}#{1,6}\s/.test(line)) {
      mark(offset, line, 'heading');
    } else {
      const prefix = LIST.exec(line)?.[0];
      if (prefix) mark(offset, prefix.trimEnd(), 'list');
      const inline =
        /(?<!\S)(?:@(?:`[^`]+`|\S+)|\$[\p{L}\d_-]+)|`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^[\]]+\]\([^()]+\)/gu;
      for (const match of line.matchAll(inline)) {
        if (segments.length >= 512) break;
        const value = match[0];
        const start = offset + match.index;
        if (start < end) continue;
        const kind = value[0];
        mark(
          start,
          value,
          kind === '@' || kind === '$'
            ? 'reference'
            : kind === '`'
              ? 'code'
              : kind === '['
                ? 'link'
                : 'strong',
        );
      }
    }
    fence = next;
    offset += line.length + 1;
  }
  if (end < text.length) segments.push({ start: end, text: text.slice(end) });
  return segments;
}
