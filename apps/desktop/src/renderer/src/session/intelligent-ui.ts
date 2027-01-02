import { readOpenLinkRequest } from '@/files/html-preview-link';
import bootstrap from './intelligent-ui-frame.js?raw';

const tokens = {
  '--background': 'color',
  '--foreground': 'color',
  '--card': 'color',
  '--primary': 'color',
  '--primary-foreground': 'color',
  '--muted': 'color',
  '--muted-foreground': 'color',
  '--border': 'color',
  '--link': 'color',
  '--radius-control': 'border-radius',
  '--radius-card': 'border-radius',
  '--font-ui': 'font-family',
  '--font-code': 'font-family',
  '--text-base': 'font-size',
};

export function uiTheme() {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const variables = Object.fromEntries(
    Object.entries(tokens).map(([key, property]) => {
      const value = style.getPropertyValue(key).trim();
      return [key, CSS.supports(property, value) ? value : ''];
    }),
  );
  return { theme: root.dataset.theme === 'dark' ? 'dark' : 'light', styles: { variables } };
}

export function uiDocument(html: string, theme: ReturnType<typeof uiTheme>): string {
  const initial = JSON.stringify(theme).replaceAll('<', '\\u003c');
  return `<!doctype html><meta charset="utf-8">
<style>
  * { box-sizing: border-box }
  body { margin: 0; padding: 12px; color: var(--foreground); background: var(--card); font: var(--text-base, 14px)/1.5 var(--font-ui); overflow-wrap: anywhere }
  button, input, select, textarea { font: inherit; color: inherit; accent-color: var(--primary) }
  button, input:not([type=range]), select, textarea { border: 1px solid var(--border); background: var(--background); border-radius: var(--radius-control); padding: 5px 10px }
  button { cursor: pointer }
  button:hover { background: var(--muted) }
  a { color: var(--link) }
  code, pre { font-family: var(--font-code) }
  canvas, svg, img { max-width: 100% }
</style>
<script type="application/json">${initial}</script><script>${bootstrap}</script>${html}`;
}

export type UiRequest =
  | { id: string | number; method: 'ui/message'; text: string }
  | { id: string | number; method: 'ui/open-link'; url: string };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readUiEvent(data: unknown): UiRequest | { height: number } | undefined {
  if (!record(data) || data.jsonrpc !== '2.0' || !record(data.params)) return;
  const { method, id, params } = data;
  if (method === 'ui/notifications/size-changed' && id === undefined) {
    const { height } = params;
    if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) return;
    return { height: Math.min(720, Math.max(48, Math.ceil(height))) };
  }
  if (
    !(typeof id === 'string' && id.length <= 128) &&
    !(typeof id === 'number' && Number.isSafeInteger(id))
  )
    return;
  if (method === 'ui/open-link') {
    const link = readOpenLinkRequest(data);
    if (!link || link.url.length > 2048) return;
    const url = URL.parse(link.url);
    if (!url || url.username || url.password) return;
    return { method, id, url: url.href };
  }
  if (method !== 'ui/message' || params.role !== 'user') return;
  const content = Array.isArray(params.content) ? params.content : [params.content];
  const block = content[0];
  if (content.length !== 1 || !record(block) || block.type !== 'text') return;
  const text = block.text;
  if (typeof text !== 'string' || text.length > 2000 || !text.trim()) return;
  return { method, id, text };
}
