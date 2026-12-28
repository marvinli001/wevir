import type { DiffRow } from './diff';

export function codePreview(text: string) {
  const lines = text.split('\n');
  const folded = lines.length > 40 || text.length > 3000;
  const preview = folded ? lines.slice(0, 16).join('\n').slice(0, 2000) : text;
  return {
    folded,
    count: lines.length,
    preview: folded ? `${preview.replace(/[\uD800-\uDBFF]$/, '')}…` : text,
  };
}

// 压成一行的文件也要切开，避免全屏列表退化成单个超大的 Text。
export function codeRows(text: string) {
  const rows: { number?: number; text: string }[] = [];
  text.split('\n').forEach((line, index) => {
    let start = 0;
    do {
      let end = Math.min(start + 2000, line.length);
      if (end < line.length && /[\uD800-\uDBFF]/.test(line[end - 1] ?? '')) end--;
      rows.push({ ...(start === 0 && { number: index + 1 }), text: line.slice(start, end) });
      start = end;
    } while (start < line.length);
  });
  return rows;
}

const languages =
  /^(?:[cm]?[jt]sx?|javascript|typescript|java|kt|kotlin|go|rs|rust|swift|c|cpp|c\+\+|h|cs|c#|dart|php|py|python|rb|ruby|jsonc?|sh|bash|zsh|shell|ya?ml|sql)$/;
const keywords = new Set(
  'as async await break case catch class const continue def default do else enum export extends false final finally fn for from func function go if import in interface is let match new nil none null of package private public return static struct switch this throw throws true try type typeof undefined use var void while yield select where join insert update into values order by and or not then fi done echo exit set'.split(
    ' ',
  ),
);

export interface Token {
  start: number;
  text: string;
  color?: 'mutedForeground' | 'running' | 'success' | 'warning';
}

// 只处理常见语法，长行和未知语言整段显示，避免产生大量 Text 节点。
export function highlight(text: string, language: string): Token[] {
  const lang = language.toLowerCase();
  const raw = [{ start: 0, text }];
  if (!languages.test(lang)) return raw;
  if (text.includes('\n')) {
    let offset = 0;
    return text.split('\n').flatMap((value, index, lines) => {
      const line = index === lines.length - 1 ? value : `${value}\n`;
      const start = offset;
      offset += line.length;
      return highlightLine(line, lang).map((token) => ({ ...token, start: token.start + start }));
    });
  }
  return highlightLine(text, lang);
}

function highlightLine(text: string, lang: string): Token[] {
  if (text.length > 3000) return [{ start: 0, text }];
  const hash = /^(?:py|python|rb|ruby|sh|bash|zsh|shell|ya?ml)$/.test(lang);
  const pattern =
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`|\/\/|#|--|\b(?:[a-zA-Z_]\w*|\d+(?:\.\d+)?)\b/g;
  const tokens: Token[] = [];
  let offset = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const start = match.index;
    let word = match[0];
    let color: Token['color'];
    if (word === (hash ? '#' : lang === 'sql' ? '--' : '//')) {
      const end = text.indexOf('\n', start);
      pattern.lastIndex = end < 0 ? text.length : end;
      word = text.slice(start, pattern.lastIndex);
      color = 'mutedForeground';
    } else if (/^['"`]/.test(word)) color = 'success';
    else if (/^\d/.test(word)) color = 'warning';
    else if (keywords.has(word.toLowerCase())) color = 'running';
    else continue;
    if (start > offset) tokens.push({ start: offset, text: text.slice(offset, start) });
    tokens.push({ start, text: word, color });
    offset = pattern.lastIndex;
    if (tokens.length > 250) break;
  }
  if (offset < text.length) tokens.push({ start: offset, text: text.slice(offset) });
  return tokens;
}

export interface CodeSource {
  path: string;
  previousPath?: string;
  side?: 'old' | 'new';
}

export function lineQuote(
  source: CodeSource,
  rows: readonly DiffRow[],
  anchor: number,
  end: number,
) {
  const first = Math.min(anchor, end);
  const last = Math.max(anchor, end);
  const old =
    source.side === 'old' || rows[anchor]?.kind === 'remove' || rows[end]?.kind === 'remove';
  const path = old ? (source.previousPath ?? source.path) : source.path;
  const lines: string[] = [];
  let start: number | undefined;
  for (let i = first; i <= last; i++) {
    const row = rows[i];
    if (!row || row.kind === 'hunk' || row.kind === 'note') return;
    const n = old && source.side !== 'old' ? row.oldLine : row.newLine;
    if (n === undefined) return;
    start ??= n;
    if (n !== start + i - first) return;
    lines.push(row.text);
  }
  if (start === undefined) return;
  const range = `L${start}${first === last ? '' : `-L${start + last - first}`}`;
  const label = `${old ? 'a/' : ''}${path}:${range}`;
  return { label, text: lines.join('\n') };
}
