import type { SessionItem } from './session-items';
import { toolDetail } from './tool-detail';

const toolText = new WeakMap<SessionItem, string>();
export function searchable(item: SessionItem) {
  if (item.kind === 'tool') {
    const cached = toolText.get(item);
    if (cached !== undefined) return cached;
    const detail = toolDetail(item.part);
    const body =
      detail.kind === 'io'
        ? [detail.input.text, detail.showOutput ? detail.output?.text : undefined]
        : [
            ...detail.previews.map((file) =>
              [file.path, ...file.lines.map((l) => l.text)].join('\n'),
            ),
            detail.output,
          ];
    const text = [item.verb, item.target, ...body].join('\n');
    toolText.set(item, text);
    return text;
  }
  if (item.kind === 'answers')
    return item.rows.map((r) => [r.question, r.answer].join(' ')).join('\n');
  if (item.kind === 'todo') return item.items.map((todo) => todo.content).join('\n');
  if (item.kind === 'wrap-up') return `${item.recap}\n${item.ask}`;
  if (item.kind === 'line') return [item.text, item.target, item.detail].join(' ');
  return 'text' in item ? item.text : '';
}

function normalize(text: string) {
  return text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
}

// 空查询直接充当提问目录，含收起过程的匹配按最新优先。
export function findItems(items: readonly SessionItem[], query: string) {
  const needle = normalize(query.trim());
  const pattern = needle
    ? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    : undefined;
  const results = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || (!pattern && item.kind !== 'user')) continue;
    const text = searchable(item);
    if (!text) continue;
    if (!pattern) {
      results.push({ item, start: 0, hit: '' });
      continue;
    }
    for (const match of normalize(text).matchAll(pattern)) {
      results.push({
        item,
        start: match.index,
        hit: text.slice(match.index, match.index + match[0].length),
      });
    }
  }
  return results;
}

export type FindResult = ReturnType<typeof findItems>[number];
