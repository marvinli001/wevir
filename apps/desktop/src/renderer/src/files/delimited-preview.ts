// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code packages/shared/src/delimitedPreview.ts
// 来源提交 7a9fc05c500bf296018d84ade8f2a51141e18bc8
// Copyright (c) 2026 T3 Tools Inc.
// 修改：按完整文本判别分隔符，保留固定预览上限，不处理分页与流式输入。
//
// CSV / TSV 的表格预览（文件窗格，0.32.0）：最多 100 行、30 列、每格 2000 个字符，多出的标 `truncated`。纯逻辑。

/** A table preview is bounded independently of the source preview's byte limit. */
export function filePreviewDelimiter(file: { name: string; mimeType?: string }): ',' | '\t' | null {
  const mime = file.mimeType?.split(';', 1)[0]?.trim().toLowerCase();
  if (
    mime === 'text/csv' ||
    ((mime === 'application/csv' || mime === 'application/vnd.ms-excel') &&
      /\.csv$/i.test(file.name))
  )
    return ',';
  if (mime === 'text/tab-separated-values') return '\t';
  if (mime && mime !== 'text/plain' && mime !== 'application/octet-stream') return null;
  if (/\.csv$/i.test(file.name)) return ',';
  if (/\.tsv$/i.test(file.name)) return '\t';
  return null;
}

/** 对照表头和数据行的分隔符数，带引号的字段能区分逗号小数与逗号分列。 */
function csvSeparator(text: string, start: number): ',' | ';' {
  if (/^(?:sep=;|"sep=;")[\r\n]/i.test(text.slice(start, start + 8))) return ';';
  let header: { commas: number; semicolons: number } | undefined;
  let commas = 0;
  let semicolons = 0;
  let quotedDelimiter: ',' | ';' | undefined;
  let rowStart = start;
  let hasData = false;
  for (let i = start; i <= text.length; i++) {
    const char = text[i];
    const before = text[i - 1];
    if (char === '"' && (i === rowStart || before === ',' || before === ';')) {
      i = text.indexOf('"', i + 1);
      while (i !== -1 && text[i + 1] === '"') i = text.indexOf('"', i + 2);
      if (i === -1) return quotedDelimiter ?? (header?.commas === 0 ? ';' : ',');
      const after = text[i + 1];
      if (before !== ',' && before !== ';') {
        if (after === ',' || after === ';') return after;
      } else if (after === before || after === '\n' || after === '\r' || after === undefined) {
        quotedDelimiter ??= before;
      }
      continue;
    }
    if (char === ',') commas++;
    if (char === ';') semicolons++;
    if (char !== '\r' && char !== '\n' && char !== undefined) continue;
    if (i !== rowStart) {
      if (!header) {
        if (semicolons === 0) return ',';
        header = { commas, semicolons };
      } else {
        hasData = true;
        if (semicolons !== header.semicolons) {
          return header.commas === 0 && commas === 0 && semicolons > 0 ? ';' : ',';
        }
        if (header.commas === 0 || commas !== header.commas) return ';';
      }
    }
    rowStart = i + 1;
    commas = semicolons = 0;
  }
  return quotedDelimiter ?? (!hasData && header && header.semicolons > header.commas ? ';' : ',');
}

/** Preserve quoted delimiters, escaped quotes and multiline cells; raw mode retains all text. */
export function parseDelimitedPreview(text: string, delimiter: ',' | '\t') {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let truncated = false;
  let rowStart = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (text[rowStart] === '\n' || text[rowStart] === '\r') rowStart++;
  const separator = delimiter === ',' ? csvSeparator(text, rowStart) : delimiter;
  const endCell = () => {
    if (cell.length > 2000) {
      const splitPair =
        cell.charCodeAt(1999) >= 0xd800 &&
        cell.charCodeAt(1999) <= 0xdbff &&
        cell.charCodeAt(2000) >= 0xdc00 &&
        cell.charCodeAt(2000) <= 0xdfff;
      cell = cell.slice(0, splitPair ? 1999 : 2000);
      truncated = true;
    }
    if (row.length < 30) row.push(cell);
    else truncated = true;
    cell = '';
  };
  for (let index = rowStart; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        if (cell.length <= 2000) cell += '"';
        else truncated = true;
        index++;
        continue;
      }
      if (quoted || cell === '') {
        quoted = !quoted;
        continue;
      }
    }
    if (!quoted && (char === separator || char === '\n' || char === '\r')) {
      endCell();
      if (char !== separator) {
        rows.push(row);
        row = [];
        if (char === '\r' && text[index + 1] === '\n') index++;
        rowStart = index + 1;
        if (rows.length === 100) return { rows, truncated: truncated || index < text.length - 1 };
      }
    } else if (cell.length <= 2000) cell += char;
    else truncated = true;
  }
  if (rowStart < text.length) {
    endCell();
    rows.push(row);
  }
  return { rows, truncated: truncated || quoted };
}
