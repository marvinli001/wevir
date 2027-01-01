// 电脑操作（0.114.0）给 preload 的 IPC：只接受主窗口主框架的调用（同 index.ts 的 assertSender），参数逐个校验；Host 交来的
// 请求按协议的 schema 再解析一遍。授权框由渲染进程画，档位与能批准哪些应用由这里（service.ts）定。

import { existsSync } from 'node:fs';
import { ComputerRequestSchema } from '@wevir/protocol';
import {
  app,
  type BrowserWindow,
  globalShortcut,
  type IpcMainInvokeEvent,
  ipcMain,
  powerMonitor,
  screen,
  shell,
  type WebContents,
} from 'electron';
import { type HostConnection, IPC_CHANNELS } from '../../shared/desktop-api.js';
import type { Log } from '../host-lifecycle.js';
import type { ComputerPanel } from './computer-live-panel.js';

export interface ComputerIpcOptions {
  getWindow(): BrowserWindow | undefined;
  showMainWindow(): void;
  assertSender(event: IpcMainInvokeEvent): BrowserWindow;
  log: Log;
  endpoint(): Promise<HostConnection>;
  rendererUrl: string;
  preload: string;
  liveTab: import('../browser/browser-host.js').BrowserHost['liveTab'];
}

const SESSION_ID = /^ses_[0-9A-Za-z]{1,64}$/;
const SETTINGS_PANES = {
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
} as const;

async function requestPermission(service: import('./service.js').ComputerService, kind: unknown) {
  if (kind !== 'screen_recording' && kind !== 'accessibility') throw new Error('invalid kind');
  const status = await service.requestPermission(kind);
  if (status.supported && !status.windows) await shell.openExternal(SETTINGS_PANES[kind]);
  return status;
}

function sessionId(value: unknown): string {
  if (typeof value !== 'string' || !SESSION_ID.test(value)) throw new Error('invalid session id');
  return value;
}

function strings(value: unknown, max: number, limit = 200): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error('invalid list');
  return value.map((item) => {
    if (typeof item !== 'string' || item.length === 0 || item.length > limit) {
      throw new Error('invalid list item');
    }
    return item;
  });
}

export function registerComputerIpc(options: ComputerIpcOptions): {
  dispose(): void;
  isPanel(contents: WebContents | null): boolean;
} {
  let disposed = false;
  let resources: Awaited<ReturnType<typeof createResources>> | undefined;
  let loading: ReturnType<typeof createResources> | undefined;
  async function createResources() {
    const [
      { ComputerHelper, HelperError, resolveHelperBinary },
      { createComputerOverlay },
      { ComputerService },
    ] = await Promise.all([import('./helper.js'), import('./overlay.js'), import('./service.js')]);
    if (disposed) throw new Error('Computer service is closed');
    const binary = () =>
      resolveHelperBinary({
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      });
    const helper = new ComputerHelper({ binary, log: options.log });
    const overlay = createComputerOverlay();
    const service = new ComputerService({
      helper,
      overlay,
      hasHelper: () => binary() !== undefined,
      onStopped: (sessionIds) => {
        const window = options.getWindow();
        if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
        window.webContents.send(IPC_CHANNELS.computerStopped, sessionIds);
      },
    });
    const created = { helper, overlay, service, HelperError };
    resources = created;
    return created;
  }
  const getResources = () => {
    loading ??= createResources();
    return loading;
  };

  let panel: ComputerPanel | undefined;
  let opening = false;
  let mic: WebContents | undefined;
  const key = 'CommandOrControl+Alt+Shift+L';
  const supported = process.platform === 'darwin' || process.platform === 'win32';
  let registered = false;
  const stop = () => panel?.close();
  const launch = async (owner: BrowserWindow, handoff = false) => {
    if (disposed || opening || !supported) return;
    if (panel) {
      panel.window.show();
      return;
    }
    opening = true;
    try {
      const [{ ComputerPanel }, runtime, endpoint] = await Promise.all([
        import('./computer-live-panel.js'),
        getResources(),
        options.endpoint(),
      ]);
      if (owner.isDestroyed() || disposed) return;
      let finish!: (value: string | undefined) => void;
      const result = new Promise<string | undefined>((resolve) => {
        finish = resolve;
      });
      const created = new ComputerPanel(
        runtime.helper,
        runtime.service,
        endpoint,
        options.rendererUrl,
        options.preload,
        options.liveTab,
        (kind) => requestPermission(runtime.service, kind),
        handoff,
        (summary) => {
          finish(summary);
          owner.webContents?.removeListener('did-start-loading', stop);
          owner.removeListener('closed', stop);
          panel = undefined;
        },
      );
      panel = created;
      owner.webContents.once('did-start-loading', stop);
      owner.once('closed', stop);
      return result;
    } finally {
      opening = false;
    }
  };
  ipcMain.handle(IPC_CHANNELS.liveOpen, (event, handoff) =>
    launch(options.assertSender(event), handoff === true),
  );
  ipcMain.handle(IPC_CHANNELS.liveShortcut, (event, enabled) => {
    options.assertSender(event);
    if (!supported) return false;
    if (enabled !== true) {
      if (registered) globalShortcut.unregister(key);
      registered = false;
      return true;
    }
    if (!registered)
      registered = globalShortcut.register(key, () => {
        if (panel) return stop();
        const owner = options.getWindow();
        if (owner) void launch(owner).catch(stop);
      });
    return registered;
  });
  const trusted = (event: IpcMainInvokeEvent) =>
    !!panel &&
    !panel.window.isDestroyed() &&
    event.sender === panel.window.webContents &&
    event.senderFrame === event.sender.mainFrame;
  ipcMain.handle(IPC_CHANNELS.livePanel, (event, message) => {
    if (!trusted(event)) throw Error('Invalid sender');
    return panel?.handle(message);
  });
  ipcMain.handle(IPC_CHANNELS.computerMic, (event, acquire) => {
    if (!trusted(event)) options.assertSender(event);
    if (!acquire) {
      if (mic === event.sender) mic = undefined;
      return true;
    }
    if (mic && !mic.isDestroyed()) return false;
    mic = event.sender;
    return true;
  });
  app.whenReady().then(() => {
    powerMonitor.on('lock-screen', stop);
    powerMonitor.on('suspend', stop);
    powerMonitor.on('user-did-resign-active', stop);
    screen.on('display-removed', stop);
    screen.on('display-metrics-changed', stop);
  });
  const handle = (
    channel: string,
    listener: (runtime: Awaited<ReturnType<typeof createResources>>, ...args: unknown[]) => unknown,
  ) =>
    ipcMain.handle(channel, async (event, ...args) => {
      options.assertSender(event);
      return listener(await getResources(), ...args);
    });

  handle(IPC_CHANNELS.computerExecute, (_runtime, raw) => {
    const parsed = ComputerRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: 'computer_invalid_argument',
          message: 'The request does not match its schema.',
        },
      };
    }
    return _runtime.service.execute(parsed.data);
  });
  handle(IPC_CHANNELS.computerPrepareAccess, async (_runtime, id, apps, reason) => {
    if (typeof reason !== 'string' || reason.length > 500) throw new Error('invalid reason');
    try {
      const prepared = await _runtime.service.prepareAccess(
        sessionId(id),
        strings(apps, 10),
        reason,
      );
      if (prepared.candidates.some((candidate) => !candidate.granted)) options.showMainWindow();
      return prepared;
    } catch (error) {
      if (error instanceof _runtime.HelperError)
        return { error: { code: error.code, message: error.message } };
      throw error;
    }
  });
  handle(IPC_CHANNELS.computerGrant, (_runtime, accessId, bundleIds) => {
    if (typeof accessId !== 'string') throw new Error('invalid access id');
    return _runtime.service.grant(accessId, strings(bundleIds, 10, 300));
  });
  handle(IPC_CHANNELS.computerStatus, (_runtime) => _runtime.service.status());
  handle(IPC_CHANNELS.computerRequestPermission, (runtime, kind) =>
    requestPermission(runtime.service, kind),
  );
  handle(IPC_CHANNELS.computerSetActiveSessions, (_runtime, ids) => {
    _runtime.service.setActiveSessions(strings(ids, 1000, 80));
  });
  handle(IPC_CHANNELS.computerSetOverlayLabel, (_runtime, labels) => {
    const [act, read] = strings(labels, 2, 120);
    if (act === undefined || read === undefined) throw new Error('invalid overlay labels');
    _runtime.overlay.setLabels(act, read);
  });
  handle(IPC_CHANNELS.computerAppIcon, async (_runtime, path) => {
    if (typeof path !== 'string' || !path.endsWith('.app') || !existsSync(path)) return null;
    try {
      return (await app.getFileIcon(path, { size: 'normal' })).toDataURL();
    } catch {
      return null;
    }
  });

  return {
    isPanel: (contents) =>
      !!panel && !panel.window.isDestroyed() && contents === panel.window.webContents,
    dispose() {
      stop();
      if (registered) globalShortcut.unregister(key);
      disposed = true;
      resources?.helper.close();
      resources?.overlay.dispose();
    },
  };
}
