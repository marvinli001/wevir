import { MESSAGE_TEXT_MAX_LENGTH } from '@wevir/protocol';
import type { SessionItem } from './session-items';

export function withInsertion(draft: string, text: string, quote: boolean) {
  const addition = quote
    ? `${text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')}\n\n`
    : text;
  const next = draft + (draft && !draft.endsWith('\n') ? '\n' : '') + addition;
  return next.length <= MESSAGE_TEXT_MAX_LENGTH ? next : undefined;
}

export function promptHistory(items: readonly SessionItem[]) {
  const seen = new Set<string>();
  for (let i = items.length - 1; i >= 0 && seen.size < 100; i--) {
    const item = items[i];
    if (item?.kind === 'user' && item.text.trim() && item.text.length <= MESSAGE_TEXT_MAX_LENGTH)
      seen.add(item.text);
  }
  return [...seen];
}

export function recalled(
  history: readonly string[],
  current: string,
  previous: string | undefined,
  up: boolean,
) {
  if (current && (current !== previous || !history.includes(current))) return;
  const index = current ? history.indexOf(current) : -1;
  return up ? history[index + 1] : index === 0 ? '' : history[index - 1];
}
