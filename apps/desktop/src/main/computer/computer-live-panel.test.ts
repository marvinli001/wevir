import type { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LivePanelEvent } from '../../shared/desktop-api.js';
import { ComputerPanel } from './computer-live-panel.js';
import { ComputerHelper } from './helper.js';
import { ComputerService } from './service.js';

const { opened, closed, events } = vi.hoisted(() => ({
  opened: vi.fn(),
  closed: vi.fn(),
  events: [] as LivePanelEvent[],
}));
vi.mock('@wevir/client-sdk', () => ({
  webSocketTransport: vi.fn(),
  WevirClient: {
    connect: async () => ({
      supports: () => true,
      request: async () => ({ enabled: true, providers: [], localSpeech: true }),
      onStateChange() {},
      close() {},
    }),
  },
  openComputerLive: opened,
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    screen: {
      getCursorScreenPoint() {},
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000 } }),
    },
    BrowserWindow: class extends EventEmitter {
      webContents = Object.assign(new EventEmitter(), {
        send: (_: string, event: LivePanelEvent) => events.push(event),
        setWindowOpenHandler() {},
      });
      async loadURL() {}
      setContentProtection() {}
      setVisibleOnAllWorkspaces() {}
      show() {}
      isDestroyed() {
        return false;
      }
      destroy() {}
    },
  };
});

const status = { live: 1, screenRecording: true, accessibility: true };
const grant = { mode: 'guide', calls: 5, audio: false, labels: false, image: false } as const;
const start = { type: 'start' as const, text: '圈出预览', grant, windows: [2] };
const helper = new ComputerHelper({ binary: () => undefined, log() {} });
const request = vi.spyOn(helper, 'request');
const permission = vi.fn(async () => ({ supported: true }));
let panel: ComputerPanel;
function enter() {
  (panel.window.webContents as EventEmitter).emit(
    'before-input-event',
    {},
    { type: 'keyDown', key: 'Enter' },
  );
}
beforeEach(() => {
  events.length = 0;
  vi.clearAllMocks();
  opened.mockResolvedValue({ close: closed, interrupt() {} });
  request.mockImplementation(async (op) => {
    if (op === 'status') return status;
    if (op === 'watch_escape') return { active: true };
    if (op === 'list_apps')
      return {
        apps: [
          {
            pid: 12,
            name: 'Fixture',
            bundleId: 'test.app',
            active: true,
            windows: [{ windowId: 2 }, { windowId: 1 }],
          },
        ],
      };
    if (op === 'resolve_apps') return { apps: [{ bundleId: 'test.app' }] };
    if (op === 'live_observe') return { state: 'marked' };
    return {};
  });
  const service = new ComputerService({
    helper,
    platform: 'darwin',
    darwinMajor: 24,
    overlay: { show() {}, hide() {}, windowIds: () => [] },
    onStopped() {},
  });
  panel = new ComputerPanel(
    helper,
    service,
    {
      url: 'ws://localhost',
      token: 'test',
      identity: { clientKind: 'desktop', deviceId: 'test', clientId: 'test' },
    },
    'wevir://app/index.html',
    '',
    () => undefined,
    permission,
    false,
    () => {},
  );
  return () => panel.close();
});

it('checks missing permissions before listing windows and refreshes after the system prompt', async () => {
  request.mockResolvedValueOnce({ ...status, accessibility: false });
  await panel.handle({ type: 'list' });
  expect(events.at(-1)).toMatchObject({ type: 'permissions', status: { accessibility: false } });
  expect(request).toHaveBeenCalledTimes(1);
  enter();
  await panel.handle({ type: 'permission', kind: 'accessibility' });
  expect(permission).toHaveBeenCalledWith('accessibility');
  await panel.handle({ type: 'list' });
  expect(events.at(-1)).toMatchObject({
    type: 'list',
    suggested: 0,
    windows: [{ windowId: 2 }, { windowId: 1 }],
  });
  expect(opened).not.toHaveBeenCalled();
});

it('requires a gesture and a supported instruction before reserving the desktop', async () => {
  await panel.handle({ type: 'list' });
  await panel.handle(start);
  expect(events.at(-1)).toMatchObject({ state: 'unavailable' });
  enter();
  await panel.handle({ ...start, text: '点击预览' });
  expect(events.at(-1)).toMatchObject({ state: 'needsControl' });
  enter();
  await panel.handle({ ...start, text: '介绍这个应用' });
  expect(events.at(-1)).toMatchObject({ state: 'localUnsupported' });
  expect(opened).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([op]) => op)).toEqual(['status', 'list_apps']);
});

it('runs the first instruction once and releases the grant before the next task', async () => {
  await panel.handle({ type: 'list' });
  for (const id of [2, 1]) {
    enter();
    await panel.handle({ ...start, windows: [id] });
    expect(events.at(-1)).toMatchObject({ state: 'marked' });
    await panel.handle({ type: 'stop' });
    expect(events.at(-1)?.type).toBe('list');
  }
  expect(
    request.mock.calls.filter(([op]) => op === 'live_begin').map(([, args]) => args?.windowId),
  ).toEqual([2, 1]);
  expect(closed).toHaveBeenCalledTimes(2);
});
