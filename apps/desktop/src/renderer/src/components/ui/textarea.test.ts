import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import field from './field.module.css';
import { Textarea } from './textarea';

it('多行文本框保留控制宽度和焦点的共享外框样式', () => {
  const html = renderToStaticMarkup(createElement(Textarea, { className: 'border-0' }));
  expect(html).toContain(field.field);
});
