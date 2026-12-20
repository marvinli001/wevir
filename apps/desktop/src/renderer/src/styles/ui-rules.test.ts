import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 控件一致性（desktop-tokens.md §62）：界面代码里的勾选框、单选与滑块只用 components/ui 的原语，不用浏览器原生的；
// 圆角、字号、颜色、层级与焦点只用设计 Token。components/ui 也纳入检查，CSS 模块检查字面圆角、颜色与裸层级。

const ROOT = fileURLToPath(new URL('..', import.meta.url));

type Source = { path: string; text: string; kind: 'tsx' | 'css' };

function sources(dir: string): Source[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (entry.name.endsWith('.test.tsx')) return [];
    if (entry.name.endsWith('.tsx')) {
      return [
        { path: relative(ROOT, path), text: readFileSync(path, 'utf8'), kind: 'tsx' as const },
      ];
    }
    if (entry.name.endsWith('.module.css')) {
      return [
        { path: relative(ROOT, path), text: readFileSync(path, 'utf8'), kind: 'css' as const },
      ];
    }
    return [];
  });
}

const FILES = sources(ROOT);
const TSX = FILES.filter((file) => file.kind === 'tsx');
const CSS = FILES.filter((file) => file.kind === 'css');

type Rule = {
  name: string;
  pattern: RegExp;
  kinds: Source['kind'][];
  multiline?: boolean;
};

const RULES: Rule[] = [
  {
    name: '原生勾选框、单选或滑块（用 Checkbox / Radio / Slider）',
    pattern: /type="(checkbox|radio|range)"/,
    kinds: ['tsx'],
  },
  {
    name: '原生控件的 accent-color（accent-*）',
    pattern: /(?<=[\s"'`])accent-(primary|foreground)\b/,
    kinds: ['tsx'],
  },
  { name: '阶梯外的圆角（rounded-[Npx]）', pattern: /rounded-\[\d/, kinds: ['tsx'] },
  {
    name: '粗焦点环（用 focus-ring / focus-field，§63）',
    pattern:
      /focus(-visible|-within)?:(ring-(2|3|\[)|ring-(sidebar-)?ring(\/|(?![\w-]))|outline-(\d|ring)|border-ring\b)/,
    kinds: ['tsx'],
  },
  {
    // 照 Codex app / Claude Code 桌面端：状态色只上图标（text-icon-*）、圆点与 diff 计数（text-diff-*），
    // 出错与提醒用 components/error-note.tsx，删除类动作用 Button / 菜单项的 destructive 变体。
    name: '状态色文字（text-destructive / text-warning / text-success / text-running）',
    pattern: /(?<![\w-])text-(destructive|warning|success|running)(?![\w-])/,
    kinds: ['tsx'],
  },
  {
    name: '状态色铺底或描边的提示框（bg-destructive/… 等）',
    pattern: /(?<![\w-])(bg|border)-(destructive|warning|success)\//,
    kinds: ['tsx'],
  },
  {
    name: '图标色用在文字上（text-icon-* 与字号、截断或 role="alert" 同在）',
    pattern:
      /text-icon-[\s\S]*(role="alert"|text-(xs|sm|base)\b|truncate|break-words|font-medium)|(role="alert"|text-(xs|sm|base)\b|truncate|break-words|font-medium)[\s\S]*text-icon-/,
    kinds: ['tsx'],
  },
  {
    name: '写死颜色的阴影（shadow-[…rgb / #…]）',
    pattern: /shadow-\[[^\]]*(rgb|hsl|#[0-9a-fA-F]{3})/,
    kinds: ['tsx'],
  },
  { name: '原生 <details>（用 components/disclosure）', pattern: /<details\b/, kinds: ['tsx'] },
  {
    name: '任意字号（text-[Npx/rem]，用字号阶梯）',
    pattern: /text-\[[^\]]+\]/,
    kinds: ['tsx'],
  },
  {
    name: '裸 z-*（用 --layer-*）',
    pattern: /(?<![\w-])z-(?:\d+|\[)/,
    kinds: ['tsx'],
  },
  {
    name: '硬编码颜色（text-white / bg-[#…] 等，用语义 Token）',
    pattern:
      /(?<![\w-])(?:bg|text|border|fill|stroke|ring|outline)-(?:white|black)(?![\w-])|(?<![\w-])(?:bg|text|border|fill|stroke|ring|outline|shadow)-\[(?:#|rgb|hsl|oklch)/,
    kinds: ['tsx'],
  },
  {
    name: '手写焦点 box-shadow（用 focus-ring / focus-field）',
    pattern: /focus-visible:(?:shadow-\[|ring-\[)/,
    kinds: ['tsx'],
  },
  {
    name: '按钮内嵌套 Tooltip（Tooltip 应包住按钮）',
    pattern: /<Button\b[^>]*?(?<!\/)>((?!<\/Button>)[\s\S])*?<Tooltip\b/,
    kinds: ['tsx'],
    multiline: true,
  },
  {
    name: 'style={{ color }}（颜色走 Token 类名）',
    pattern: /style=\{\{\s*(?:[^,}]*,\s*)*color\b/,
    kinds: ['tsx'],
  },
  {
    name: 'CSS 模块里的裸 z-index（用 --layer-*）',
    pattern: /z-index\s*:\s*(?!\s*var\(--layer-)/,
    kinds: ['css'],
  },
  {
    name: 'CSS 模块里的硬编码颜色（用语义 Token）',
    pattern: /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/,
    kinds: ['css'],
  },
  {
    name: 'CSS 模块里的字面圆角（用 --radius-* / --arc-radius-*）',
    pattern: /border-radius\s*:[^;]*\d+(?:\.\d+)?(?:px|rem|em|%)/,
    kinds: ['css'],
  },
  {
    name: 'CSS 模块里手写焦点 box-shadow（用焦点原语）',
    pattern:
      /:focus(?:-visible|-within)?[^{]*\{[^}]*box-shadow\s*:\s*(?!\s*var\(--focus-ring-shadow\)|\s*0 0 0 2px var\(--arc-focus-ring\))/,
    kinds: ['css'],
    multiline: true,
  },
];

function hits(rule: Rule): string[] {
  const result: string[] = [];
  for (const file of FILES) {
    if (!rule.kinds.includes(file.kind)) continue;
    if (rule.multiline) {
      const regex = new RegExp(rule.pattern.source, `${rule.pattern.flags.replace('g', '')}g`);
      for (const match of file.text.matchAll(regex)) {
        const line = file.text.slice(0, match.index ?? 0).split('\n').length;
        result.push(`${file.path}:${line}`);
      }
    } else {
      const lines = file.text.split('\n');
      for (let index = 0; index < lines.length; index++) {
        if (rule.pattern.test(lines[index] ?? '')) result.push(`${file.path}:${index + 1}`);
      }
    }
  }
  return result;
}

describe('控件一致性', () => {
  it('找得到界面源码与 CSS 模块', () => {
    expect(TSX.length).toBeGreaterThan(50);
    expect(CSS.length).toBeGreaterThan(5);
  });

  for (const rule of RULES) {
    it(`不用${rule.name}`, () => {
      expect(hits(rule)).toEqual([]);
    });
  }
});
