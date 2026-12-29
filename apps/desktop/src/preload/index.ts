// preload（T5.1）：只经 contextBridge 暴露 `window.wevir` 的几个方法，不把 ipcRenderer 或任何 Node / Electron
// 对象交给页面（Electron 安全清单第 3、20 条）。渲染进程开着 sandbox，这个文件由 electron-vite 打成单个
// CJS 文件（沙箱里的 preload 不能是 ESM），只能 import `electron`。

import { contextBridge, type IpcRendererEvent, ipcRenderer, webFrame, webUtils } from 'electron';
import {
  type BrowserReveal,
  type BrowserStatePayload,
  type DesktopApi,
  type HostProcessStatus,
  IPC_CHANNELS,
  type MenuSettingsTab,
  type UpdateState,
  type WindowChrome,
} from '../shared/desktop-api.js';
import { supportsWindowMaterial } from '../shared/theme.js';

// 窗口标题栏的形态要在首帧前就能同步读到（顶栏的左边距），所以按平台给出初值（窗口创建时不在全屏），之后由
// 主进程在进出全屏、页面加载完成时推送。沙箱里的 preload 也有 process.platform 与 process.getSystemVersion()。
let windowChrome: WindowChrome = {
  trafficLights: process.platform === 'darwin',
  captionButtons: process.platform === 'win32',
  material: supportsWindowMaterial(process.platform, process.getSystemVersion()),
};
const windowChromeListeners = new Set<(chrome: WindowChrome) => void>();
ipcRenderer.on(IPC_CHANNELS.windowChrome, (_event: IpcRendererEvent, chrome: WindowChrome) => {
  windowChrome = chrome;
  for (const listener of windowChromeListeners) listener(chrome);
});

// Windows：系统画的窗口按钮要和页面的顶栏一样高，界面缩放比例变了（菜单的放大、缩小快捷键）就通知主进程重设。
// 缩放会改变视口的 CSS 尺寸，所以借 resize 事件发现；只发通知，比例由主进程自己读。
if (process.platform === 'win32') {
  let zoom = webFrame.getZoomFactor();
  // preload 的 tsconfig 不带 DOM 类型，只声明用到的这一个方法。
  const page = globalThis as unknown as {
    addEventListener(type: 'resize', listener: () => void): void;
  };
  page.addEventListener('resize', () => {
    const next = webFrame.getZoomFactor();
    if (next === zoom) return;
    zoom = next;
    void ipcRenderer.invoke(IPC_CHANNELS.windowZoomChanged);
  });
}

const api: DesktopApi = {
  getHostConnection: () => ipcRenderer.invoke(IPC_CHANNELS.getHostConnection),
  getHostStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getHostStatus),
  onHostStatus: (listener) => {
    // 只把状态对象交给页面，不交出 IpcRendererEvent（它带着 sender）。
    const handler = (_event: IpcRendererEvent, status: HostProcessStatus) => listener(status);
    ipcRenderer.on(IPC_CHANNELS.hostStatus, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.hostStatus, handler);
    };
  },
  retryHost: () => ipcRenderer.invoke(IPC_CHANNELS.retryHost),
  selectFolder: () => ipcRenderer.invoke(IPC_CHANNELS.selectFolder),
  selectThemeSource: (kind) => ipcRenderer.invoke(IPC_CHANNELS.selectThemeSource, kind),
  selectPaths: (defaultPath) => ipcRenderer.invoke(IPC_CHANNELS.selectPaths, defaultPath),
  selectInstallSource: (kind) => ipcRenderer.invoke(IPC_CHANNELS.selectInstallSource, kind),
  inspectInstallSource: (path) => ipcRenderer.invoke(IPC_CHANNELS.inspectInstallSource, path),
  readSkillFile: (path) => ipcRenderer.invoke(IPC_CHANNELS.readSkillFile, path),
  // 拖放取路径：File 对象过 contextBridge，由 preload 里的 webUtils 换成本机路径。
  getPathForFile: (file) => webUtils.getPathForFile(file),
  openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.openExternal, url),
  openWindow: (route) => ipcRenderer.invoke(IPC_CHANNELS.openWindow, route),
  previewHtml: (html) => ipcRenderer.invoke(IPC_CHANNELS.previewHtml, html),
  windowPreferences: (hold, quick) =>
    ipcRenderer.invoke(IPC_CHANNELS.windowPreferences, hold, quick),
  quitAfterHold: () => ipcRenderer.invoke(IPC_CHANNELS.quitHold),
  pressure: (pids) => ipcRenderer.invoke(IPC_CHANNELS.pressure, pids),
  copyText: (text) => ipcRenderer.invoke(IPC_CHANNELS.copyText, text),
  setThemeSource: (mode) => ipcRenderer.invoke(IPC_CHANNELS.setThemeSource, mode),
  setWindowAppearance: (appearance) =>
    ipcRenderer.invoke(IPC_CHANNELS.setWindowAppearance, appearance),
  setThemeScene: (scene) => ipcRenderer.invoke(IPC_CHANNELS.setThemeScene, scene),
  onThemeSceneFailure: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, failure: { id: string; url: string }) =>
      listener(failure);
    ipcRenderer.on(IPC_CHANNELS.themeSceneFailure, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.themeSceneFailure, handler);
  },
  setPreventSleep: (active) => ipcRenderer.invoke(IPC_CHANNELS.setPreventSleep, active),
  getLowGpu: () => ipcRenderer.invoke(IPC_CHANNELS.getLowGpu),
  onLowGpu: (listener) => {
    const handler = (_event: IpcRendererEvent, lowGpu: boolean) => listener(lowGpu);
    ipcRenderer.on(IPC_CHANNELS.lowGpu, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.lowGpu, handler);
  },
  getWindowChrome: () => windowChrome,
  onWindowChrome: (listener) => {
    windowChromeListeners.add(listener);
    return () => {
      windowChromeListeners.delete(listener);
    };
  },
  notify: (notification) => ipcRenderer.invoke(IPC_CHANNELS.notify, notification),
  closeNotifications: (tag) => ipcRenderer.invoke(IPC_CHANNELS.closeNotifications, tag),
  setBadgeCount: (count) => ipcRenderer.invoke(IPC_CHANNELS.setBadgeCount, count),
  setTrayLabels: (labels) => ipcRenderer.invoke(IPC_CHANNELS.setTrayLabels, labels),
  setAppMenuLabels: (labels, shortcuts) =>
    ipcRenderer.invoke(IPC_CHANNELS.setAppMenuLabels, labels, shortcuts),
  onRestoreDefaultTheme: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IPC_CHANNELS.restoreDefaultTheme, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.restoreDefaultTheme, handler);
  },
  onOpenSettings: (listener) => {
    const handler = (_event: IpcRendererEvent, tab: MenuSettingsTab) => listener(tab);
    ipcRenderer.on(IPC_CHANNELS.openSettings, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.openSettings, handler);
    };
  },
  getStorageUsage: () => ipcRenderer.invoke(IPC_CHANNELS.getStorageUsage),
  cleanStorage: (categories) => ipcRenderer.invoke(IPC_CHANNELS.cleanStorage, categories),
  onNotificationClick: (listener) => {
    const handler = (_event: IpcRendererEvent, tag: string) => listener(tag);
    ipcRenderer.on(IPC_CHANNELS.notificationClick, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.notificationClick, handler);
    };
  },
  onScreenLock: (listener) => {
    const handler = (_event: IpcRendererEvent, locked: boolean) => listener(locked);
    ipcRenderer.on(IPC_CHANNELS.screenLock, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.screenLock, handler);
    };
  },
  listEditors: () => ipcRenderer.invoke(IPC_CHANNELS.listEditors),
  openInEditor: (editorId, path, line) =>
    ipcRenderer.invoke(IPC_CHANNELS.openInEditor, editorId, path, line),
  revealPath: (path) => ipcRenderer.invoke(IPC_CHANNELS.revealPath, path),
  previewFile: (path) => ipcRenderer.invoke(IPC_CHANNELS.previewFile, path),
  openPath: (path) => ipcRenderer.invoke(IPC_CHANNELS.openPath, path),
  saveFileAs: (path, name) => ipcRenderer.invoke(IPC_CHANNELS.saveFileAs, path, name),
  saveTextAs: (name, text) => ipcRenderer.invoke(IPC_CHANNELS.saveTextAs, name, text),
  saveImageAs: (name, data) => ipcRenderer.invoke(IPC_CHANNELS.saveImageAs, name, data),
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.getUpdateState),
  onUpdateState: (listener) => {
    const handler = (_event: IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on(IPC_CHANNELS.updateState, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.updateState, handler);
    };
  },
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.downloadUpdate),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.installUpdate),
  setUpdateChannel: (channel) => ipcRenderer.invoke(IPC_CHANNELS.setUpdateChannel, channel),
  moveToApplications: () => ipcRenderer.invoke(IPC_CHANNELS.moveToApplications),
  browser: {
    execute: (request) => ipcRenderer.invoke(IPC_CHANNELS.browserExecute, request),
    state: () => ipcRenderer.invoke(IPC_CHANNELS.browserGetState),
    onState: (listener) => {
      const handler = (_event: IpcRendererEvent, state: BrowserStatePayload) => listener(state);
      ipcRenderer.on(IPC_CHANNELS.browserState, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.browserState, handler);
      };
    },
    onReveal: (listener) => {
      const handler = (_event: IpcRendererEvent, reveal: BrowserReveal) => listener(reveal);
      ipcRenderer.on(IPC_CHANNELS.browserReveal, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.browserReveal, handler);
      };
    },
    setVisibleSession: (sessionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.browserSetVisibleSession, sessionId),
    show: (bounds, sessionId) => ipcRenderer.invoke(IPC_CHANNELS.browserShow, bounds, sessionId),
    hide: () => ipcRenderer.invoke(IPC_CHANNELS.browserHide),
    open: (sessionId, address) => ipcRenderer.invoke(IPC_CHANNELS.browserOpen, sessionId, address),
    close: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.browserClose, tabId),
    select: (tabId) => ipcRenderer.invoke(IPC_CHANNELS.browserSelect, tabId),
    navigate: (tabId, address) => ipcRenderer.invoke(IPC_CHANNELS.browserNavigate, tabId, address),
    history: (tabId, action) => ipcRenderer.invoke(IPC_CHANNELS.browserHistory, tabId, action),
    setController: (tabId, controller) =>
      ipcRenderer.invoke(IPC_CHANNELS.browserSetController, tabId, controller),
  },
  computer: {
    liveOpen: (handoff) => ipcRenderer.invoke(IPC_CHANNELS.liveOpen, handoff),
    liveShortcut: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.liveShortcut, enabled),
    live: (message) => ipcRenderer.invoke(IPC_CHANNELS.livePanel, message),
    microphone: (acquire) => ipcRenderer.invoke(IPC_CHANNELS.computerMic, acquire),
    onLive: (handler) => {
      const listener = (_event: IpcRendererEvent, value: Parameters<typeof handler>[0]) =>
        handler(value);
      ipcRenderer.on(IPC_CHANNELS.liveEvent, listener);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.liveEvent, listener);
      };
    },
    execute: (request) => ipcRenderer.invoke(IPC_CHANNELS.computerExecute, request),
    prepareAccess: (sessionId, apps, reason) =>
      ipcRenderer.invoke(IPC_CHANNELS.computerPrepareAccess, sessionId, apps, reason),
    grant: (accessId, bundleIds) =>
      ipcRenderer.invoke(IPC_CHANNELS.computerGrant, accessId, bundleIds),
    status: () => ipcRenderer.invoke(IPC_CHANNELS.computerStatus),
    requestPermission: (kind) => ipcRenderer.invoke(IPC_CHANNELS.computerRequestPermission, kind),
    setActiveSessions: (sessionIds) =>
      ipcRenderer.invoke(IPC_CHANNELS.computerSetActiveSessions, sessionIds),
    setOverlayLabels: (act, read) =>
      ipcRenderer.invoke(IPC_CHANNELS.computerSetOverlayLabel, [act, read]),
    appIcon: (path) => ipcRenderer.invoke(IPC_CHANNELS.computerAppIcon, path),
    onStopped: (listener) => {
      const handler = (_event: IpcRendererEvent, sessionIds: string[]) => listener(sessionIds);
      ipcRenderer.on(IPC_CHANNELS.computerStopped, handler);
      return () => {
        ipcRenderer.removeListener(IPC_CHANNELS.computerStopped, handler);
      };
    },
  },
};

contextBridge.exposeInMainWorld('wevir', api);
