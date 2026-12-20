/** 读取 :root 上设计 Token 的当前值（Canvas / WebGL 等拿不到 CSS 变量的地方用）。 */
export function cssToken(name: string): string {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
