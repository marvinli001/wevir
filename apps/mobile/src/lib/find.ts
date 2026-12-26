import type { SessionItem } from './session-items';
import { toolDetail } from './tool-detail';

function searchable(item: SessionItem) {
  if (item.kind === 'tool') {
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
    return [item.verb, item.target, ...body].join('\n');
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
    ? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    : undefined;
  const results = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || (!pattern && item.kind !== 'user')) continue;
    const text = searchable(item);
    if (!text) continue;
    const match = pattern?.exec(normalize(text));
    if (pattern && !match) continue;
    const start = match?.index ?? 0;
    const end = start + (match?.[0].length ?? 0);
    results.push({
      item,
      before: text.slice(Math.max(0, start - 32), start),
      hit: text.slice(start, end),
      after: text.slice(end, end + 120),
    });
  }
  return results;
}
