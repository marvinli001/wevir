import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { colorContrast, DEFAULT_THEME_TOKENS, THEMABLE_TOKENS } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { THEME_BACKGROUND } from '../../../shared/theme.js';

// 设计 Token（U1「静器」）的自动校验：从 palette.css 与 tokens.css 读出浅色、深色两套变量，核对文字对各自背景的
// 对比度与几条结构约定。改色后跑 desktop 的测试即可。

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const PALETTE = read('./palette.css');
const TOKENS = read('./tokens.css');
const ARC = read('./arc-tokens.css');
const FONTS = read('./fonts.css');

interface Block {
  selector: string;
  vars: Map<string, string>;
}

/** CSS 里的顶层规则块（不含 @ 规则的嵌套），只取其中的自定义属性。 */
function blocks(css: string): Block[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
    selector: (match[1] ?? '').trim(),
    vars: new Map(
      [...(match[2] ?? '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((d) => [
        d[1] ?? '',
        (d[2] ?? '').trim().replace(/\s+/g, ' '),
      ]),
    ),
  }));
}

const LIGHT = ':root';
const DARK = ':root[data-theme="dark"]';

/** 某个主题在 <html> 上的变量：:root 的块按顺序合并，深色再盖上 data-theme 的块（它的优先级更高）。 */
function themeVars(theme: 'light' | 'dark'): Map<string, string> {
  const all = [...blocks(PALETTE), ...blocks(TOKENS), ...blocks(ARC)];
  const vars = new Map<string, string>();
  for (const selector of theme === 'dark' ? [LIGHT, DARK] : [LIGHT]) {
    for (const block of all.filter((candidate) => candidate.selector === selector)) {
      for (const [name, value] of block.vars) vars.set(name, value);
    }
  }
  return vars;
}

function rgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((i) => Number.parseInt(value.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
}
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encoded = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toHex(channels: number[]): string {
  return `#${channels
    .map((c) =>
      Math.round(Math.max(0, Math.min(1, c)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}
function oklab(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map(linear) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function mixOklab(a: string, b: string, weight: number): string {
  const from = oklab(a);
  const to = oklab(b);
  const [L, A, B] = from.map((v, i) => v * weight + (to[i] ?? 0) * (1 - weight)) as [
    number,
    number,
    number,
  ];
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return toHex(
    [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ].map(encoded),
  );
}

/** 展开 var() 与 color-mix(in oklab, …)，得到 #rrggbb；其他色值时报错，免得测了个空。 */
function resolve(vars: Map<string, string>, name: string, depth = 0): string {
  if (depth > 10) throw new Error(`循环引用：${name}`);
  const raw = vars.get(name);
  if (raw === undefined) throw new Error(`${name} 未定义`);
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  const variable = /^var\((--[\w-]+)\)$/.exec(raw.trim());
  if (variable?.[1]) return resolve(vars, variable[1], depth + 1);
  const mixed =
    /^color-mix\(in oklab,\s*([^,]+?)(?:\s+([\d.]+)%)?,\s*([^,]+?)(?:\s+([\d.]+)%)?\)$/.exec(
      raw.trim(),
    );
  if (mixed) {
    const left = mixed[1]?.trim() ?? '';
    const right = mixed[3]?.trim() ?? '';
    const leftColor = left.startsWith('var(')
      ? resolve(vars, left.slice(4, -1).trim(), depth + 1)
      : left;
    const rightColor = right.startsWith('var(')
      ? resolve(vars, right.slice(4, -1).trim(), depth + 1)
      : right;
    const weight = mixed[2] ? Number(mixed[2]) / 100 : 1 - Number(mixed[4] ?? 100) / 100;
    return mixOklab(leftColor, rightColor, weight);
  }
  throw new Error(`${name} 没有展开成 #rrggbb：${raw}`);
}

/** WCAG 2 的相对亮度与对比度。 */
function contrast(a: string, b: string): number {
  return colorContrast(a, b);
}

/** 文字（或图形）× 它会出现在上面的背景，以及最低对比度。 */
const PAIRS: { fg: string[]; bg: string[]; min: number }[] = [
  // 正文、次正文、说明文字：所有底色上都要能读（WCAG AA 正文 4.5:1）。
  {
    fg: ['--foreground', '--soft-foreground', '--muted-foreground'],
    bg: [
      '--background',
      '--sidebar',
      '--card',
      '--popover',
      '--muted',
      '--accent',
      '--secondary',
      '--sidebar-accent',
      '--code-background',
    ],
    min: 4.5,
  },
  { fg: ['--primary-foreground'], bg: ['--primary'], min: 4.5 },
  {
    fg: ['--effort-ultra-blue', '--effort-ultra-violet'],
    bg: ['--background', '--card', '--popover', '--muted'],
    min: 4.5,
  },
  // 状态色也用作文字（“待审批”“失败”等）。
  {
    fg: ['--running', '--link', '--success', '--warning', '--destructive'],
    bg: ['--background', '--sidebar', '--card', '--muted'],
    min: 4.5,
  },
  {
    fg: [
      '--code-keyword',
      '--code-string',
      '--code-number',
      '--code-title',
      '--code-comment',
      '--code-meta',
    ],
    bg: ['--code-background'],
    min: 4.5,
  },
  {
    fg: [
      '--foreground',
      '--muted-foreground',
      '--success',
      '--destructive',
      '--code-keyword',
      '--code-string',
      '--code-number',
      '--code-title',
    ],
    bg: ['--diff-added', '--diff-added-gutter', '--diff-removed', '--diff-removed-gutter'],
    min: 4.5,
  },
  {
    fg: [
      '--foreground',
      '--muted-foreground',
      '--success',
      '--destructive',
      '--code-keyword',
      '--code-string',
      '--code-number',
      '--code-title',
    ],
    bg: ['--diff-added-emphasis', '--diff-removed-emphasis'],
    min: 4,
  },
  // 焦点环（图形，WCAG 1.4.11 的 3:1）。
  {
    fg: ['--ring', '--ring-soft', '--arc-focus-outline'],
    bg: ['--background', '--card', '--popover', '--muted', '--accent'],
    min: 3,
  },
  // 品牌主标是图形，不是文字：WCAG 1.4.11 的 3:1。
  { fg: ['--brand'], bg: ['--background', '--sidebar', '--card'], min: 3 },
  // 认证徽章（插件市场）：徽章在列表、详情、悬停行与浮层的底色上，勾在徽章上，都是图形的 3:1。
  {
    fg: ['--verified', '--official'],
    bg: ['--background', '--sidebar', '--card', '--popover', '--muted', '--accent'],
    min: 3,
  },
  { fg: ['--verified-foreground'], bg: ['--verified'], min: 3 },
  { fg: ['--official-foreground'], bg: ['--official'], min: 3 },
];

describe.each(['light', 'dark'] as const)('设计 Token：%s', (theme) => {
  const vars = themeVars(theme);

  it('文字对各自的背景达到最低对比度', () => {
    const failures: string[] = [];
    for (const { fg, bg, min } of PAIRS) {
      for (const f of fg) {
        for (const b of bg) {
          const ratio = contrast(resolve(vars, f), resolve(vars, b));
          if (ratio < min) failures.push(`${f} 在 ${b} 上 ${ratio.toFixed(2)}:1，要 ≥ ${min}:1`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('--background 与主进程、首帧前脚本用的底色相同（shared/theme.ts 的 THEME_BACKGROUND）', () => {
    expect(resolve(vars, '--background')).toBe(THEME_BACKGROUND[theme]);
  });
  it('every themable token is defined in both mode blocks and shares the Host default', () => {
    const block = blocks(TOKENS).find(
      (block) => block.selector === (theme === 'light' ? LIGHT : DARK),
    );
    for (const name of THEMABLE_TOKENS) {
      expect(block?.vars.has(`--${name}`), name).toBe(true);
      const value = DEFAULT_THEME_TOKENS[theme][`--${name}`] ?? '';
      if (/^#[0-9a-f]{6}$/i.test(value)) expect(resolve(vars, `--${name}`), name).toBe(value);
    }
  });
});

describe('设计 Token 的结构', () => {
  it('palette.css 只有一个 :root 块，不随主题切换；每个原始色都被 tokens.css 用到', () => {
    const palette = blocks(PALETTE);
    expect(palette.map((block) => block.selector)).toEqual([LIGHT]);
    const unused = [...(palette[0]?.vars.keys() ?? [])].filter(
      (name) => !TOKENS.includes(`var(${name})`),
    );
    expect(unused).toEqual([]);
  });

  it('tokens.css 的浅色块与深色块定义同一组变量', () => {
    const tokens = blocks(TOKENS);
    const light = tokens.find((block) => block.selector === LIGHT);
    const dark = tokens.find((block) => block.selector === DARK);
    expect([...(dark?.vars.keys() ?? [])].sort()).toEqual([...(light?.vars.keys() ?? [])].sort());
  });

  it('--ring-soft 的混合比例足以通过焦点对比度', () => {
    for (const theme of ['light', 'dark'] as const) {
      const value = blocks(TOKENS)
        .filter((block) => block.selector === LIGHT || block.selector === DARK)
        .flatMap((block) => [...block.vars])
        .filter(([name]) => name === '--ring-soft')
        .at(theme === 'dark' ? -1 : 0)?.[1];
      expect(value).toMatch(/var\(--running\) (?:6[5-9]|[7-9]\d|100)%/);
    }
  });

  it('Arc 圆角映射到语义圆角，不再保留独立的面板与表面圆角', () => {
    const arc = blocks(ARC).find((block) => block.selector === LIGHT);
    expect(arc?.vars.has('--arc-radius-panel')).toBe(false);
    expect(arc?.vars.has('--arc-radius-surface')).toBe(false);
    expect(arc?.vars.get('--arc-radius-control')).toBe('var(--radius-control)');
    expect(arc?.vars.get('--arc-radius-menu-item')).toBe('var(--radius-control)');
    expect(arc?.vars.get('--arc-radius-popup')).toBe('var(--radius-popup)');
    expect(arc?.vars.get('--arc-radius-segment')).toBe('var(--radius-segment)');
    expect(arc?.vars.get('--arc-radius-pill')).toBe('var(--radius-pill)');
    for (const [name, value] of arc?.vars ?? []) {
      if (name.startsWith('--arc-radius-')) expect(value).toMatch(/^var\(--radius-[\w-]+\)$/);
    }
  });

  it('每个界面语言的字体分支同时定义 --font-ui 与 --font-code', () => {
    const langBlocks = blocks(TOKENS).filter((block) => block.selector.includes(':root:lang'));
    expect(langBlocks.length).toBeGreaterThan(0);
    for (const block of langBlocks) {
      expect(block.vars.has('--font-ui'), block.selector).toBe(true);
      expect(block.vars.has('--font-code'), block.selector).toBe(true);
    }
    const langs = new Set(
      langBlocks.flatMap((block) =>
        [...block.selector.matchAll(/:root:lang\(([^)]+)\)/g)].map((match) => match[1]),
      ),
    );
    for (const lang of ['zh-TW', 'ja', 'ko', 'en', 'fr', 'de', 'it', 'es', 'ru']) {
      expect(langs.has(lang), lang).toBe(true);
    }
  });

  it('fonts.css 引用的字体文件都在，assets/fonts 里的 woff2 都被引用', () => {
    const referenced = [...FONTS.matchAll(/url\("\.\.\/assets\/fonts\/([^"]+)"\)/g)].map(
      (match) => match[1] ?? '',
    );
    const dir = new URL('../assets/fonts/', import.meta.url);
    for (const file of referenced) expect(existsSync(new URL(file, dir)), file).toBe(true);
    const shipped = readdirSync(dir).filter((file) => file.endsWith('.woff2'));
    expect(shipped.sort()).toEqual([...new Set(referenced)].sort());
  });
});
