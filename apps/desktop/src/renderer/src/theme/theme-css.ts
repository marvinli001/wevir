// SPDX-License-Identifier: MIT
// 移植自 pingdotgg/t3code apps/web/src/themeCss.ts
// 来源提交 78289b253a1248d57201ef14d4927acb95bb7f76
// Copyright (c) 2026 T3 Tools Inc.
// 修改：脱离文档剥离后安装；按已审查规则类型允许表拒绝未知规则；保留其它表与减弱动效偏好。

import { themeCssValueFetches, themeCssWithoutDeclarations } from '@wevir/protocol';

type RuleParent = Pick<CSSStyleSheet, 'cssRules' | 'deleteRule'>;

let themeSheet: CSSStyleSheet | undefined;
let appliedCss = '';
let appliedReducedMotion = false;

const motionProperty = /^(?:all|(?:-webkit-)?(?:animation|transition)(?:-.+)?|scroll-behavior)$/;
const isRuleParent = (rule: CSSRule): rule is CSSRule & RuleParent =>
  rule instanceof CSSStyleRule ||
  rule instanceof CSSMediaRule ||
  rule instanceof CSSSupportsRule ||
  rule instanceof CSSLayerBlockRule ||
  rule instanceof CSSContainerRule ||
  rule instanceof CSSScopeRule ||
  rule instanceof CSSStartingStyleRule ||
  rule instanceof CSSPageRule;

// 含 var() 的简写属性在替换前长属性读作空串。
// 用 item() 而不是下标：Chromium 的 CSSPositionTryDescriptors 按下标取会得到 undefined。
function pendingLonghands(style: CSSStyleDeclaration): string[] {
  return Array.from({ length: style.length }, (_, index) => style.item(index)).filter(
    (property) => !property.startsWith('--') && style.getPropertyValue(property) === '',
  );
}

/** 浏览器在 `text` 里找到的每个声明块，与主题表分开解析。 */
function parsedStyles(text: string): CSSStyleDeclaration[] {
  const styles: CSSStyleDeclaration[] = [];
  const collect = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if ('style' in rule && rule.style instanceof CSSStyleDeclaration) styles.push(rule.style);
      if ('cssRules' in rule && rule.cssRules instanceof CSSRuleList) collect(rule.cssRules);
    }
  };
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  collect(sheet.cssRules);
  return styles;
}

/**
 * `style` 留下的待定简写属性是否会取文件。后面的声明覆盖其中一项长属性后 cssText 就不再显示
 * 它的文本；`hiddenFetches` 决定解析 cssText 后回不来的长属性怎么看。
 */
function pendingShorthandFetches(style: CSSStyleDeclaration, hiddenFetches: boolean): boolean {
  const pending = pendingLonghands(style);
  if (pending.length === 0) return false;
  const text = style.cssText;
  if (themeCssValueFetches(text)) return true;
  if (!hiddenFetches) return false;
  const shown = new Set(parsedStyles(`x{${text}}`).flatMap(pendingLonghands));
  return pending.some((longhand) => !shown.has(longhand));
}

/**
 * 去掉主题源文本里会取文件的 var() 简写属性，免得被后面的声明藏起来。每个候选由浏览器单独
 * 按规则和按声明块解析，转义按浏览器的结果展开。
 */
function withoutFetchingShorthands(css: string): string {
  return themeCssWithoutDeclarations(css, (candidate) =>
    [...parsedStyles(candidate), ...parsedStyles(`x{${candidate}}`)].some((style) =>
      pendingShorthandFetches(style, true),
    ),
  );
}

const hasReviewedDeclarations = (rule: CSSRule): boolean =>
  rule instanceof CSSStyleRule ||
  rule instanceof CSSNestedDeclarations ||
  rule instanceof CSSFontFaceRule ||
  rule instanceof CSSPageRule;

function stripDeclarations(rule: CSSRule, reducedMotion: boolean): boolean {
  if (!('style' in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
  for (let item = rule.style.length - 1; item >= 0; item--) {
    const property = rule.style.item(item);
    if (
      themeCssValueFetches(rule.style.getPropertyValue(property)) ||
      (reducedMotion && motionProperty.test(property))
    )
      rule.style.removeProperty(property);
  }
  if (pendingShorthandFetches(rule.style, false)) {
    for (const longhand of pendingLonghands(rule.style)) rule.style.removeProperty(longhand);
  }
  return true;
}

/** 未知规则的头部也可能取文件（如 @function 默认参数），不能按容器或 style 形状推断安全。 */
function stripFetches(parent: RuleParent, reducedMotion: boolean): void {
  for (let index = parent.cssRules.length - 1; index >= 0; index--) {
    const rule = parent.cssRules[index];
    if (!rule) continue;
    const hasStyle = hasReviewedDeclarations(rule) && stripDeclarations(rule, reducedMotion);
    if (rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) stripDeclarations(frame, reducedMotion);
    } else if (isRuleParent(rule)) {
      stripFetches(rule, reducedMotion);
    } else if (rule instanceof CSSPropertyRule) {
      if (themeCssValueFetches(rule.initialValue ?? '')) parent.deleteRule(index);
    } else if (
      !hasStyle &&
      !(rule instanceof CSSLayerStatementRule) &&
      // namespaceURI 不取文件，且存在样式规则时 CSSOM 不允许删除命名空间。
      !(rule instanceof CSSNamespaceRule)
    ) {
      parent.deleteRule(index);
    }
  }
}

export function applyThemeCss(css: string | undefined, reducedMotion: boolean): void {
  const next = css ?? '';
  if (next === appliedCss && reducedMotion === appliedReducedMotion) return;
  let sheet: CSSStyleSheet | undefined;
  if (next) {
    // replaceSync 不加载 @import；其它取文件声明在接触文档之前全部剥离，更新也不复用已安装的表。
    sheet = new CSSStyleSheet();
    sheet.replaceSync(withoutFetchingShorthands(next));
    stripFetches(sheet, reducedMotion);
  }
  const others = document.adoptedStyleSheets.filter((existing) => existing !== themeSheet);
  document.adoptedStyleSheets = sheet ? [...others, sheet] : others;
  themeSheet = sheet;
  appliedCss = next;
  appliedReducedMotion = reducedMotion;
}
