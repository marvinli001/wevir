import { type CSSProperties, Fragment, type ReactNode, useContext, useEffect, useRef } from 'react';
import { OpenFileLink } from '@/files/file-links';
import { platformApi } from '@/platform/platform';
import { highlightCodeBlocks } from './markdown/highlight';
import { MarkdownView } from './markdown/markdown-view';
import { type ToolPart, toolParameters } from './tool-model';

const colors = [
  'var(--muted-foreground)',
  'light-dark(#b33035,#ff8589)',
  'light-dark(#287a3c,#72d993)',
  'light-dark(#876218,#dfc56b)',
  'light-dark(#2560ac,#83bfff)',
  'light-dark(#9442b6,#df93ff)',
  'light-dark(#11737f,#76d9e5)',
  'var(--foreground)',
];
function ansiColor(code: number) {
  if (code < 16) return colors[code % 8];
  if (code >= 232) return `hsl(0 0% ${(code - 232) * 4}%)`;
  const n = code - 16;
  return (
    'rgb(' +
    [Math.floor(n / 36), Math.floor(n / 6) % 6, n % 6].map((v) => (v ? 55 + 40 * v : 0)).join(' ') +
    ')'
  );
}
function links(text: string) {
  return text.split(/(https?:\/\/[^\s<>"']+)/g).map((s, i) =>
    i % 2 && URL.canParse(s) ? (
      <button
        type="button"
        className="underline"
        // biome-ignore lint/suspicious/noArrayIndexKey: URL 可以重复，按输出位置区分。
        key={i + s}
        onClick={() => void platformApi().openExternal(s)}
      >
        {s}
      </button>
    ) : (
      s
    ),
  );
}
export function ansi(text: string) {
  let color: string | undefined;
  let bold = false;
  const nodes: ReactNode[] = [];
  let start = 0;
  const emit = (end: number) => {
    if (start < end)
      nodes.push(
        <span
          key={start}
          className="ansi-output"
          style={{ '--ansi-ink': color, fontWeight: bold ? 700 : undefined } as CSSProperties}
        >
          {links(text.slice(start, end))}
        </span>,
      );
  };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 匹配终端 ANSI 转义序列的 ESC 字符。
  for (const m of text.matchAll(/\u001b\[([\d;]*)([a-zA-Z])/g)) {
    emit(m.index);
    start = m.index + m[0].length;
    if (m[2] !== 'm') continue;
    const codes = (m[1] ?? '').split(';').map(Number);
    while (codes.length) {
      const c = codes.shift() ?? 0;
      if (c === 0 || c === 39) color = undefined;
      if (c === 0 || c === 22) bold = false;
      if (c === 1) bold = true;
      if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) color = colors[c % 10];
      if (c === 38 || c === 48) {
        const mode = codes.shift();
        const value =
          mode === 5
            ? ansiColor(codes.shift() ?? 7)
            : mode === 2
              ? `rgb(${codes.splice(0, 3).join(' ')})`
              : undefined;
        if (c === 38) color = value;
      }
    }
  }
  emit(text.length);
  return nodes;
}
export function searchRows(text: string) {
  const groups = new Map<string, { line: number; text: string }[]>();
  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    const m = /^(.+?):(\d+)[:\t](.*)$/.exec(row);
    const path = m?.[1] ?? row.trim();
    if (!m && (!/[./\\]/.test(path) || path.length > 512)) return;
    const rows = groups.get(path) ?? [];
    if (m) rows.push({ line: Number(m[2]), text: m[3] ?? '' });
    groups.set(path, rows);
  }
  return groups;
}
export function markMatch(text: string, needle: string) {
  if (!needle) return text;
  const expr = new RegExp(needle.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&'), 'gi');
  let offset = 0;
  const parts: ReactNode[] = [];
  for (const hit of text.matchAll(expr)) {
    parts.push(text.slice(offset, hit.index), <mark key={hit.index}>{hit[0]}</mark>);
    offset = hit.index + hit[0].length;
  }
  return [...parts, text.slice(offset)];
}
export function ToolResult({ part, text }: { part: ToolPart; text: string }) {
  const open = useContext(OpenFileLink);
  const root = useRef<HTMLSpanElement>(null);
  const { kind, paths } = part.display;
  const input = toolParameters(part) as Record<string, unknown> | undefined;
  const path = paths?.[0] ?? String(input?.file_path ?? input?.path ?? '');
  useEffect(() => {
    if (kind === 'read' && root.current && text) void highlightCodeBlocks(root.current);
  }, [kind, text]);
  const go = (file: string, line: number) => open?.(`${file}#L${line}`);
  if (kind === 'read' && path && part.status !== 'failed') {
    const rows = text.trimEnd().split('\n');
    const first = Number(/^\s*(\d+)[→:|\t]/.exec(rows[0] ?? '')?.[1] ?? input?.offset ?? 1) || 1;
    const numbered = rows.every((row) => /^\s*\d+[→:|\t]/.test(row));
    const code = numbered ? rows.map((row) => row.replace(/^\s*\d+[→:|\t] ?/, '')) : rows;
    const chunks: { start: number; text: string }[] = [];
    for (let start = 0; start < code.length; start += 100)
      chunks.push({ start, text: code.slice(start, start + 100).join('\n') });
    return (
      <span ref={root} className="block">
        <button type="button" onClick={() => go(path, first)} className="underline">
          {path} · L{first}–{first + rows.length - 1}
        </button>
        <span className="flex gap-3 leading-4 whitespace-pre">
          <span className="flex flex-col text-right text-muted-foreground select-none">
            {rows
              .map((_, i) => first + i)
              .map((line) => (
                <button type="button" key={line} onClick={() => go(path, line)}>
                  {line}
                </button>
              ))}
          </span>
          <pre key={text} className="markdown font-mono text-xs leading-4">
            {chunks.map((chunk) => (
              <code key={chunk.start} className={`language-${path.split('.').pop()}`}>
                {chunk.text}
                {chunk.start + 100 < code.length ? '\n' : ''}
              </code>
            ))}
          </pre>
        </span>
      </span>
    );
  }
  if (kind === 'search') {
    const groups = searchRows(text);
    if (groups?.size)
      return [...groups].map(([file, rows]) => (
        <Fragment key={file}>
          <button
            type="button"
            className="block font-medium underline"
            onClick={() => go(file, rows[0]?.line ?? 1)}
          >
            {file}
          </button>
          {rows.map(({ line, text }, i) => (
            <button
              type="button"
              className="block text-left"
              // biome-ignore lint/suspicious/noArrayIndexKey: 同一行可以有多条命中。
              key={`${line}-${i}`}
              onClick={() => go(file, line)}
            >
              {line} {markMatch(text, String(input?.pattern ?? input?.query ?? ''))}
            </button>
          ))}
        </Fragment>
      ));
  }
  if (/^(?:load_)?skill$/i.test(part.toolName))
    return <MarkdownView text={text} streaming={false} />;
  return ansi(text);
}
