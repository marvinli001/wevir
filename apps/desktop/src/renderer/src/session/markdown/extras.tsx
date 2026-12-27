import { Copy, Play } from 'lucide-react';
import { type RefObject, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Slider } from '@/components/ui/slider';
import { t } from '@/i18n';
import { platformApi } from '@/platform/platform';

export function serializeTable(rows: string[][], format: string) {
  if (format === 'Chat') {
    const [head, ...body] = rows;
    return body
      .map((row) => row.map((value, i) => [head?.[i], value].join(' · ')).join('\n'))
      .join('\n\n');
  }
  if (format === 'CSV')
    return rows.map((row) => row.map((v) => `"${v.replaceAll('"', '""')}"`).join(',')).join('\r\n');
  if (format === 'Markdown') {
    const lines = rows.map(
      (row) =>
        '| ' +
        row
          .map((v) => v.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\n', '<br>'))
          .join(' | ') +
        ' |',
    );
    lines.splice(1, 0, `| ${rows[0]?.map(() => '---').join(' | ')} |`);
    return lines.join('\n');
  }
  return rows.map((row) => row.join('\t')).join('\n');
}
function renderPng(table: HTMLTableElement) {
  const canvas = document.createElement('canvas');
  const box = table.getBoundingClientRect();
  const scale = Math.min(2, 8192 / box.width, 8192 / box.height);
  canvas.width = Math.ceil(box.width * scale);
  canvas.height = Math.ceil(box.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.scale(scale, scale);
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, box.width, box.height);
  for (const row of table.rows)
    for (const cell of row.cells) {
      const rect = cell.getBoundingClientRect();
      const x = rect.x - box.x,
        y = rect.y - box.y;
      ctx.strokeStyle = '#bbb';
      ctx.strokeRect(x, y, rect.width, rect.height);
      const style = getComputedStyle(cell);
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      ctx.fillStyle = '#222';
      ctx.textBaseline = 'middle';
      const lines: string[] = [];
      for (const para of cell.innerText.split('\n')) {
        let line = '';
        for (const char of para) {
          if (line && ctx.measureText(line + char).width > rect.width - 12) {
            lines.push(line);
            line = '';
          }
          line += char;
        }
        lines.push(line);
      }
      const h = Math.min(parseFloat(style.fontSize) * 1.35, rect.height / lines.length);
      for (const [i, line] of lines.entries())
        ctx.fillText(
          line,
          x + 6,
          y + rect.height / 2 + (i - (lines.length - 1) / 2) * h,
          rect.width - 10,
        );
    }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((data) => (data ? resolve(data) : reject())),
  );
}
function TableCopy({ table }: { table: HTMLTableElement }) {
  const [status, setStatus] = useState('');
  // 不需要横向滚动时让表头继续相对消息流或文件窗格吸顶。
  useEffect(() => {
    const viewport = table.parentElement;
    if (!viewport) return;
    const observer = new ResizeObserver(() => {
      viewport.classList.toggle('md-scroll', table.offsetWidth > viewport.clientWidth);
    });
    observer.observe(table);
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      viewport.classList.add('md-scroll');
    };
  }, [table]);

  async function copy(format: string) {
    const rows = Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.innerText));
    const plain = serializeTable(rows, format);
    try {
      if (format === 'PNG')
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': renderPng(table) })]);
      else if (format === 'HTML')
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([table.outerHTML], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' }),
          }),
        ]);
      else await platformApi().copyText(plain);
      setStatus(t('markdown.copied'));
    } catch {
      setStatus(t('desk.copyFailed'));
    }
  }
  return (
    <Popover onOpenChange={() => setStatus('')}>
      <PopoverTrigger
        aria-label={t('markdown.copyCode')}
        className="inline-flex size-6 items-center justify-center rounded-md border border-border bg-background/95 transition-colors hover:bg-background focus-visible:focus-ring"
      >
        <Copy className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-auto flex-col p-1 text-xs">
        {['Markdown', 'CSV', 'TSV', 'HTML', 'Chat', 'PNG'].map((f) => (
          <button
            key={f}
            type="button"
            className="rounded px-3 py-1 text-left hover:bg-muted"
            onClick={() => void copy(f)}
          >
            {f === 'Chat' ? t('sidebar.chats') : f}
          </button>
        ))}
        <span role="status">{status}</span>
      </PopoverContent>
    </Popover>
  );
}
export function HtmlPreview({ code }: { code: Element | string }) {
  const [src, setSrc] = useState('');
  const [scale, setScale] = useState(1);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="flex items-center gap-1"
        onClick={() =>
          void platformApi()
            .previewHtml?.(typeof code === 'string' ? code : (code.textContent ?? ''))
            .then(setSrc)
            .catch(() => setFailed(true))
        }
      >
        <Play className="size-3" />
        {failed ? t('image.unavailable') : 'HTML'}
      </button>
      <Dialog
        open={!!src}
        onOpenChange={(open) => {
          if (!open) setSrc('');
        }}
      >
        <DialogContent className="flex h-[84dvh] flex-col sm:max-w-[90vw]">
          <DialogTitle>HTML · {Math.round(scale * 100)}%</DialogTitle>
          <Slider
            min={0.5}
            max={2}
            step={0.1}
            value={scale}
            aria-label="Zoom"
            onValueChange={setScale}
          />
          <div className="min-h-0 flex-1 overflow-hidden">
            <iframe
              title="HTML"
              className="origin-top-left bg-background"
              style={{
                width: `${100 / scale}%`,
                height: `${100 / scale}%`,
                transform: `scale(${scale})`,
              }}
              src={src || undefined}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
export function MarkdownExtras({
  root,
  version,
}: {
  root: RefObject<HTMLDivElement | null>;
  version: unknown;
}) {
  const [items, setItems] = useState<{ slot: HTMLElement; node: Element }[]>();
  useEffect(() => {
    if (!version || !root.current) {
      setItems(undefined);
      return;
    }
    const items = Array.from(
      root.current.querySelectorAll(
        platformApi().previewHtml ? 'table, pre code.language-html' : 'table',
      ),
      (node) => {
        const slot = document.createElement('div');
        if (node instanceof HTMLTableElement) {
          slot.className = 'md-table-copy';
          slot.dataset.noQuote = '';
          node.closest('.md-table')?.append(slot);
        } else node.closest('[data-code-block]')?.querySelector('.md-code-header')?.append(slot);
        return { slot, node };
      },
    );
    setItems(items.length ? items : undefined);
    return () => {
      for (const { slot } of items) slot.remove();
    };
  }, [root, version]);
  return items?.map(({ node, slot }) =>
    createPortal(
      node instanceof HTMLTableElement ? <TableCopy table={node} /> : <HtmlPreview code={node} />,
      slot,
    ),
  );
}
