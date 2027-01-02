import { expect, it } from 'vitest';
import { PreviewGuard } from './preview-guard.js';

it('只允许分配给本窗口直接子框架的预览，取走后仍拦截导航', () => {
  const guard = new PreviewGuard();
  const url = guard.register(1, '<canvas>', []);
  guard.begin(2, 7, url);
  expect(guard.blocks(2, 7, url)).toBe(true);
  expect(guard.blocks(1, 8, url)).toBe(true);
  guard.begin(1, 7, url);
  expect(guard.blocks(1, 7, url)).toBe(false);
  expect(guard.take(url)).toBe('<canvas>');
  expect(guard.take(url)).toBeUndefined();
  const file = 'http://127.0.0.1:1234/files/token/page.html';
  const next = guard.register(1, 'other', [7]);
  guard.begin(1, 7, next);
  for (const target of [url, next, file, 'https://example.org', 'about:blank'])
    expect(guard.blocks(1, 7, target)).toBe(true);
  expect(guard.blocks(1, 8, file)).toBe(false);
  guard.forget(1);
  expect(guard.take(next)).toBeUndefined();
});
