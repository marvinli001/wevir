import { describe, expect, it } from 'vitest';
import {
  formatShortcut,
  getShortcut,
  isComposingKey,
  matchesShortcut,
  menuAccelerator,
  SHORTCUTS,
  setShortcut,
  shortcutConflict,
  shortcutFromEvent,
  shortcutOverrides,
} from './shortcuts';

const key = (
  code: string,
  modifiers: Partial<Record<'meta' | 'ctrl' | 'alt' | 'shift', boolean>> = {},
) => ({
  code,
  metaKey: modifiers.meta === true,
  ctrlKey: modifiers.ctrl === true,
  altKey: modifiers.alt === true,
  shiftKey: modifiers.shift === true,
});

it('合成期间、选词以及合成刚结束的 229 都不交给快捷键', () => {
  const enter = { keyCode: 13, isComposing: false };
  expect(isComposingKey(enter, true)).toBe(true);
  expect(isComposingKey({ ...enter, isComposing: true })).toBe(true);
  expect(isComposingKey({ ...enter, keyCode: 229 })).toBe(true);
  expect(isComposingKey(enter)).toBe(false);
});

describe('matchesShortcut', () => {
  it('mod 在 macOS 是 ⌘，其他平台是 Ctrl；修饰键要完全一致', () => {
    expect(matchesShortcut(key('KeyB', { meta: true }), SHORTCUTS.toggleSidebar, true)).toBe(true);
    expect(matchesShortcut(key('KeyB', { ctrl: true }), SHORTCUTS.toggleSidebar, true)).toBe(false);
    expect(matchesShortcut(key('KeyB', { ctrl: true }), SHORTCUTS.toggleSidebar, false)).toBe(true);
    expect(
      matchesShortcut(key('KeyB', { meta: true, alt: true }), SHORTCUTS.toggleSidebar, true),
    ).toBe(false);
    expect(matchesShortcut(key('KeyB', { meta: true, alt: true }), SHORTCUTS.toggleAux, true)).toBe(
      true,
    );
  });

  it('会话跳转和回合跳转使用独立按键', () => {
    expect(formatShortcut(SHORTCUTS.previousTurn)).not.toBe(
      formatShortcut(SHORTCUTS.previousSession),
    );
    expect(formatShortcut(SHORTCUTS.nextTurn)).not.toBe(formatShortcut(SHORTCUTS.nextSession));
  });
  it.each([true, false])('连续派发和验收不占用普通发送或其他键位 (mac=%s)', (mac) => {
    const mod = mac ? { meta: true } : { ctrl: true };
    expect(matchesShortcut(key('Enter', mod), SHORTCUTS.sendNext, mac)).toBe(false);
    expect(matchesShortcut(key('Enter', { ...mod, shift: true }), SHORTCUTS.sendNext, mac)).toBe(
      true,
    );
    expect(matchesShortcut(key('KeyS', { ...mod, alt: true }), SHORTCUTS.settleNext, mac)).toBe(
      true,
    );
    for (const id of ['sendNext', 'settleNext'] as const)
      expect(shortcutConflict(id, SHORTCUTS[id], mac)).toBeUndefined();
  });

  it('⌃Tab 两个平台都是 Control', () => {
    expect(matchesShortcut(key('Tab', { ctrl: true }), SHORTCUTS.nextTab, true)).toBe(true);
    expect(matchesShortcut(key('Tab', { ctrl: true }), SHORTCUTS.nextTab, false)).toBe(true);
    expect(matchesShortcut(key('Tab', { ctrl: true, shift: true }), SHORTCUTS.nextTab, false)).toBe(
      false,
    );
  });
});

describe('formatShortcut', () => {
  it('记录按键、检查冲突并恢复当前设置，原生菜单使用同一按键', () => {
    const assigned = shortcutFromEvent(key('KeyL', { meta: true, alt: true }), true);
    expect(assigned).toEqual({ code: 'KeyL', mod: true, alt: true });
    expect(shortcutFromEvent(key('KeyL'), true)).toBeUndefined();
    expect(shortcutFromEvent(key('KeyQ', { meta: true }), true)).toBeUndefined();
    const initial = shortcutOverrides.get();
    try {
      if (!assigned) throw new Error('missing binding');
      setShortcut('previousSession', assigned);
      expect(shortcutConflict('nextSession', assigned, true)).toBe('previousSession');
      expect(menuAccelerator(getShortcut('previousSession'))).toBe('CommandOrControl+Alt+L');
      setShortcut('previousSession', SHORTCUTS.previousSession);
      expect(shortcutOverrides.get().previousSession).toBeUndefined();
    } finally {
      shortcutOverrides.set(initial);
    }
  });
  it.each([true, false])(
    'declares the native theme recovery shortcut without an application conflict (mac=%s)',
    (mac) => {
      const shortcut = formatShortcut(SHORTCUTS.restoreDefaultTheme, mac);
      expect(shortcut).toBe(mac ? '⌥⇧⌘0' : 'Ctrl+Alt+Shift+0');
      expect(
        Object.entries(SHORTCUTS)
          .filter(([name]) => name !== 'restoreDefaultTheme')
          .some(([, value]) => formatShortcut(value, mac) === shortcut),
      ).toBe(false);
    },
  );
  it('macOS 用符号，其他平台用 Ctrl+…', () => {
    expect(formatShortcut(SHORTCUTS.toggleAux, true)).toBe('⌥⌘B');
    expect(formatShortcut(SHORTCUTS.toggleAux, false)).toBe('Ctrl+Alt+B');
    expect(formatShortcut(SHORTCUTS.back, true)).toBe('⌘[');
    expect(formatShortcut(SHORTCUTS.forward, false)).toBe('Ctrl+]');
    expect(formatShortcut(SHORTCUTS.previousTab, true)).toBe('⌃⇧⇥');
    expect(formatShortcut(SHORTCUTS.splitRight, false)).toBe('Ctrl+\\');
  });
});
