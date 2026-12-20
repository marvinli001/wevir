import { describe, expect, it } from 'vitest';
import { isCommentSubmitShortcut } from './diff-comment';

describe('isCommentSubmitShortcut', () => {
  const shortcut = {
    key: 'Enter',
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  it('⌘/Ctrl+Enter 提交；带 Shift 或 Alt 的组合键不提交', () => {
    expect(isCommentSubmitShortcut(shortcut, '改一下', false)).toBe(true);
    expect(
      isCommentSubmitShortcut({ ...shortcut, metaKey: false, ctrlKey: true }, '改一下', false),
    ).toBe(true);
    expect(isCommentSubmitShortcut({ ...shortcut, shiftKey: true }, '改一下', false)).toBe(false);
    expect(isCommentSubmitShortcut({ ...shortcut, altKey: true }, '改一下', false)).toBe(false);
    expect(isCommentSubmitShortcut(shortcut, '改一下', true)).toBe(false);
    expect(isCommentSubmitShortcut(shortcut, '  ', false)).toBe(false);
    expect(isCommentSubmitShortcut({ ...shortcut, key: 'a' }, '改一下', false)).toBe(false);
  });
});
