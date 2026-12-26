// 原生应用菜单；macOS 另有 Wevir 菜单。显示菜单保留独立于主题 DOM 的恢复入口。
// 文字由渲染进程按界面语言送来（setAppMenuLabels），送来之前用英文。
//
// 只拼模板，不碰 Electron 的运行时（index.ts 用 Menu.buildFromTemplate 装上），单元测试直接检查模板。

import type { MenuItemConstructorOptions } from 'electron';
import {
  APP_MENU_LABEL_KEYS,
  type AppMenuLabels,
  type AppMenuShortcuts,
} from '../shared/desktop-api.js';

export const DEFAULT_APP_MENU_LABELS: AppMenuLabels = {
  about: 'About Wevir',
  settings: 'Settings…',
  checkForUpdates: 'Check for Updates…',
  services: 'Services',
  hide: 'Hide Wevir',
  hideOthers: 'Hide Others',
  showAll: 'Show All',
  quit: 'Quit Wevir',
  activeTurns: 'Work is in progress',
  background: 'Continue in Background',
  quitResume: 'Quit and Resume on Restart',
  quitResumeDetail:
    'Eligible turns resume on restart. Turns waiting for approval or input need to be continued manually.',
  quitStopsTurns: 'Quitting interrupts active turns.',
  quitManual:
    'Quitting interrupts active turns. Eligible turns can be continued manually after restart.',
  quitUnknown: 'Turn status is unavailable. Quitting may interrupt active turns.',
  cancelQuit: 'Cancel',
  quitFailed: 'Could not prepare the Host to quit',

  file: 'File',
  closeWindow: 'Close Window',
  edit: 'Edit',
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  copyImage: 'Copy Image',
  paste: 'Paste',
  pasteAndMatchStyle: 'Paste and Match Style',
  delete: 'Delete',
  selectAll: 'Select All',
  view: 'View',
  reload: 'Reload',
  forceReload: 'Force Reload',
  toggleDevTools: 'Toggle Developer Tools',
  resetZoom: 'Actual Size',
  zoomIn: 'Zoom In',
  zoomOut: 'Zoom Out',
  toggleFullScreen: 'Toggle Full Screen',
  restoreDefaultTheme: 'Restore Default Theme',
  window: 'Window',
  minimize: 'Minimize',
  zoom: 'Zoom',
  bringAllToFront: 'Bring All to Front',
};

const MAX_LABEL = 240;

export function parseAppMenuShortcuts(value: unknown): AppMenuShortcuts | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { settings, restoreDefaultTheme } = value as Partial<AppMenuShortcuts>;
  const valid = (key: unknown): key is string =>
    typeof key === 'string' &&
    key.length < 80 &&
    /^(?:(?:CommandOrControl|Control|Shift|Alt)\+){0,4}(?:[A-Z0-9,.;'=`/\\[\]-]|F(?:[1-9]|1[0-9]|2[0-4])|Up|Down|Left|Right|Tab|Space|Enter|Home|End|PageUp|PageDown|Backspace|Delete|Insert)$/.test(
      key,
    );
  return valid(settings) && valid(restoreDefaultTheme)
    ? { settings, restoreDefaultTheme }
    : undefined;
}

/** 渲染进程送来的菜单文字：每一项都是非空、不太长的字符串，多余的键不收。 */
export function parseAppMenuLabels(value: unknown): AppMenuLabels | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const input = value as Record<string, unknown>;
  const labels: Partial<AppMenuLabels> = {};
  for (const key of APP_MENU_LABEL_KEYS) {
    const text = input[key];
    if (
      typeof text !== 'string' ||
      text.trim() === '' ||
      text.length >
        (key === 'quitResumeDetail' || key === 'quitUnknown' || key === 'quitManual'
          ? MAX_LABEL
          : 100)
    )
      return undefined;
    labels[key] = text;
  }
  return labels as AppMenuLabels;
}

export interface AppMenuActions {
  openSettings(): void;
  checkForUpdates(): void;
  restoreDefaultTheme(): void;
}

export function appMenuTemplate(
  labels: AppMenuLabels,
  actions: AppMenuActions,
  platform: NodeJS.Platform = process.platform,
  shortcuts?: AppMenuShortcuts,
  guardedQuit?: () => void,
): MenuItemConstructorOptions[] {
  return [
    ...(platform === 'darwin'
      ? [
          {
            role: 'appMenu',
            submenu: [
              { role: 'about', label: labels.about },
              { type: 'separator' },
              // ⌘, 由渲染进程的快捷键处理（routes/router.tsx），菜单只显示它，不另外注册，免得同一次按键跳两次。
              {
                label: labels.settings,
                accelerator: shortcuts?.settings ?? 'Command+,',
                registerAccelerator: false,
                click: actions.openSettings,
              },
              { label: labels.checkForUpdates, click: actions.checkForUpdates },
              { type: 'separator' },
              { role: 'services', label: labels.services },
              { type: 'separator' },
              { role: 'hide', label: labels.hide },
              { role: 'hideOthers', label: labels.hideOthers },
              { role: 'unhide', label: labels.showAll },
              { type: 'separator' },
              guardedQuit
                ? { label: labels.quit, click: guardedQuit }
                : { role: 'quit', label: labels.quit },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      role: 'fileMenu',
      label: labels.file,
      submenu: [{ role: 'close', label: labels.closeWindow }],
    },
    {
      role: 'editMenu',
      label: labels.edit,
      submenu: [
        { role: 'undo', label: labels.undo },
        { role: 'redo', label: labels.redo },
        { type: 'separator' },
        { role: 'cut', label: labels.cut },
        { role: 'copy', label: labels.copy },
        { role: 'paste', label: labels.paste },
        { role: 'pasteAndMatchStyle', label: labels.pasteAndMatchStyle },
        { role: 'delete', label: labels.delete },
        { role: 'selectAll', label: labels.selectAll },
      ],
    },
    {
      role: 'viewMenu',
      label: labels.view,
      submenu: [
        {
          id: 'restore-default-theme',
          label: labels.restoreDefaultTheme,
          accelerator: shortcuts?.restoreDefaultTheme ?? 'CommandOrControl+Alt+Shift+0',
          click: actions.restoreDefaultTheme,
        },
        { type: 'separator' },
        { role: 'reload', label: labels.reload },
        { role: 'forceReload', label: labels.forceReload },
        { role: 'toggleDevTools', label: labels.toggleDevTools },
        { type: 'separator' },
        { role: 'resetZoom', label: labels.resetZoom },
        { role: 'zoomIn', label: labels.zoomIn },
        { role: 'zoomOut', label: labels.zoomOut },
        { type: 'separator' },
        { role: 'togglefullscreen', label: labels.toggleFullScreen },
      ],
    },
    {
      role: 'windowMenu',
      label: labels.window,
      submenu: [
        { role: 'minimize', label: labels.minimize },
        { role: 'zoom', label: labels.zoom },
        { type: 'separator' },
        { role: 'front', label: labels.bringAllToFront },
      ],
    },
  ];
}
