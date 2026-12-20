// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code packages/shared/src/themeCss.ts
// 来源提交 78289b253a1248d57201ef14d4927acb95bb7f76
// Copyright (c) 2026 T3 Tools Inc.
// 修改：只保留 CSS 取文件检查；稳定选择器改为 Wevir 的界面与组件。

const FETCHES_BY_STRING = /image-set\(|\bsrc\(/i;
// 只接受 CSS 空白；不换行空格等字符会把 data: 变成相对地址。
const URL_NOT_LOCAL = /url\((?![ \t\n\f\r]*["']?(?:data:|#))/i;
// 按 CSS 的规则从左到右读 token：字符串里的 url( 或 /* 不取文件，未加引号的 url( 里的引号
// 或者在反斜杠后的引号也不是字符串。不是 data: 或 #id 的带引号 url() 保留 `url(` 供检查。
const ESCAPE = String.raw`\\(?:(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{1,5}(?![0-9a-fA-F]))(?:\r\n|[\n\r\f])?|\r\n|[^0-9a-fA-F])`;
const STRING = String.raw`"(?:${ESCAPE}|[^"\\\n\r\f])*"|'(?:${ESCAPE}|[^'\\\n\r\f])*'`;
const URL_OR_STRING = String.raw`url\((?![ \t\n\f\r]*["'])([^)]*)|url\([ \t\n\f\r]*(${STRING})|${STRING}|${ESCAPE}`;
const CSS_TOKENS = new RegExp(String.raw`\/\*[\s\S]*?\*\/|${URL_OR_STRING}`, "gi");

/**
 * 去掉字符串与注释后的代码，保留可能取文件的带引号 url() 的 `url(`。声明值保留含转义的注释。
 * 样式表里未加引号的 url() 也按地址判断。
 */
function withoutStrings(code: string, stylesheet: boolean): string {
  return code.replace(CSS_TOKENS, (token, address?: string, urlString?: string) => {
    const url = stylesheet ? (address ?? urlString) : urlString;
    if (url !== undefined) {
      return /^[ \t\n\f\r]*["']?(?:data:|#)/i.test(url) ? "" : "url(";
    }
    if (token.startsWith("/*")) {
      if (stylesheet) return "";
      return token.includes("\\") ? token : " ";
    }
    return /^["']/.test(token) ? "" : token;
  });
}

function fetchesOutsideStrings(code: string): boolean {
  return FETCHES_BY_STRING.test(code) || URL_NOT_LOCAL.test(code);
}

/**
 * 单个声明值是否会加载远程文件；客户端会删掉这类声明。含 var() 的值能保留拼出 `var` 或 `url`
 * 的转义，去掉普通字符串与本地的带引号 url() 后仍有转义的一律拒绝。
 */
export function themeCssValueFetches(value: string): boolean {
  const code = withoutStrings(value, false);
  return code.includes("\\") || fetchesOutsideStrings(code);
}

const WHITESPACE = String.raw`[ \t\n\f\r]`;
const NAME_ESCAPE = String.raw`\\(?:[0-9a-fA-F]{1,6}(?:\r\n|${WHITESPACE})?|[^\n\r\f0-9a-fA-F])`;
const NAME = String.raw`(?:${NAME_ESCAPE}|[-\w\u0080-\uffff])+`;
const BLOCK_TOKENS = new RegExp(
  String.raw`\/\*[\s\S]*?(?:\*\/|$)|${STRING}|(${NAME})(\()?|[()[\]{};]`,
  "g",
);
// 未加引号的 url() 是一个 token：里面的引号、注释与括号都属于地址。
const UNQUOTED_URL = new RegExp(String.raw`(?!${WHITESPACE}*["'])(?:${NAME_ESCAPE}|[^)])*\)?`, "y");
const NAME_ESCAPES = new RegExp(
  String.raw`\\(?:([0-9a-fA-F]{1,6})(?:\r\n|${WHITESPACE})?|([^]))`,
  "g",
);
const CLOSERS: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

const isUrlFunction = (name: string) =>
  name
    .replace(NAME_ESCAPES, (_, hex?: string, char?: string) =>
      hex ? String.fromCodePoint(Math.min(Number.parseInt(hex, 16), 0x10ffff)) : (char ?? ""),
    )
    .toLowerCase() === "url";

/**
 * 去掉 `drop` 拒绝的声明后的 CSS，只询问可能加载远程文件的文本。浏览器在后面的声明覆盖了某个
 * 简写属性的一项长属性后会隐藏该简写的文本，所以只有源文本里还看得到。括号按 CSS 解析器的
 * 方式跟踪；拆分不确定时整块留下，一个候选可能含多条声明或规则。
 */
export function themeCssWithoutDeclarations(
  css: string,
  drop: (candidate: string) => boolean,
): string {
  let kept = "";
  const open: string[] = [];
  let start = 0;
  const cut = (end: number) => {
    const text = css.slice(start, end);
    const candidate = text.includes("\\") || fetchesOutsideStrings(text);
    kept += (candidate && drop(text) ? "" : text) + css.slice(end, end + 1);
    start = end + 1;
  };
  BLOCK_TOKENS.lastIndex = 0;
  for (let match = BLOCK_TOKENS.exec(css); match; match = BLOCK_TOKENS.exec(css)) {
    const [token, name, paren] = match;
    if (name !== undefined) {
      if (!paren) continue;
      UNQUOTED_URL.lastIndex = BLOCK_TOKENS.lastIndex;
      const url = isUrlFunction(name) && UNQUOTED_URL.test(css);
      if (url) BLOCK_TOKENS.lastIndex = UNQUOTED_URL.lastIndex;
      else open.push(")");
    } else if (token && token in CLOSERS && (token !== "{" || open.length > 0)) {
      open.push(CLOSERS[token] ?? "");
    } else if (token === open.at(-1)) {
      open.pop();
    } else if (open.length === 0 && (token === ";" || token === "{" || token === "}")) {
      cut(match.index);
    }
  }
  cut(css.length);
  return kept;
}

/** 仅供尽早反馈的文本检查；CSS 转义能绕过，客户端检查才是守卫。 */
export function themeCssLoadsRemoteFiles(css: string): boolean {
  const code = withoutStrings(css, true);
  return /@import/i.test(code) || fetchesOutsideStrings(code);
}

/** 主题可依赖的选择器；theme-css-hooks.test.ts 锁定对应源码，工具指南复用此表。 */
export const THEME_CSS_HOOKS = [
  { selector: '[data-app-shell]', styles: 'application shell' },
  { selector: '[data-app-sidebar]', styles: 'application sidebar' },
  { selector: '[data-session-row]', styles: 'sidebar session row' },
  { selector: '[data-app-header]', styles: 'title bar' },
  { selector: '[data-main-card]', styles: 'main content card' },
  { selector: '[data-message-scroll]', styles: 'message scroller' },
  { selector: '[data-message-role="user"]', styles: 'user message row' },
  { selector: '[data-user-message-bubble]', styles: 'user message bubble' },
  { selector: '[data-message-role="assistant"]', styles: 'assistant message' },
  { selector: '[data-code-block]', styles: 'code block' },
  { selector: '[data-composer-box]', styles: 'composer surface' },
  { selector: '[data-aux-pane]', styles: 'auxiliary pane' },
  { selector: '[data-session-rail]', styles: 'session sidebar' },
  { selector: '[data-settings-page]', styles: 'settings page' },
  { selector: '[data-slot="button"]', styles: 'button' },
  { selector: '[data-slot="input"]', styles: 'text input' },
  { selector: '[data-slot="textarea"]', styles: 'multiline input' },
  { selector: '[data-slot="checkbox"]', styles: 'checkbox' },
  { selector: '[data-slot="radio"]', styles: 'radio button' },
  { selector: '[data-slot="slider"]', styles: 'slider' },
  { selector: '[data-slot="select-trigger"]', styles: 'select trigger' },
  { selector: '[data-slot="select-content"]', styles: 'select popup' },
  { selector: '[data-slot="select-item"]', styles: 'select item' },
  { selector: '[data-slot="dialog-overlay"]', styles: 'dialog overlay' },
  { selector: '[data-slot="dialog-content"]', styles: 'dialog' },
  { selector: '[data-slot="sheet-overlay"]', styles: 'sheet overlay' },
  { selector: '[data-slot="sheet-content"]', styles: 'sheet' },
  { selector: '[data-slot="popover-content"]', styles: 'popover' },
  { selector: '[data-slot="dropdown-menu-content"]', styles: 'menu' },
  { selector: '[data-slot="dropdown-menu-item"]', styles: 'menu item' },
  { selector: '[data-slot="context-menu-content"]', styles: 'context menu' },
  { selector: '[data-slot="tooltip-content"]', styles: 'tooltip' },
  { selector: '[data-slot="scroll-area-viewport"]', styles: 'scroll viewport' },
  { selector: '[data-slot="scroll-area-scrollbar"]', styles: 'overlay scrollbar' },
  { selector: '[data-slot="scroll-area-thumb"]', styles: 'overlay scrollbar thumb' },
] as const;
