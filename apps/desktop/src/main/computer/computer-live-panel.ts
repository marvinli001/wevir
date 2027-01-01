import { randomUUID } from 'node:crypto';

import { openComputerLive, WevirClient, webSocketTransport } from '@wevir/client-sdk';
import { LiveOpenSchema, type LiveOutput, type LiveStep } from '@wevir/protocol';
import { BrowserWindow, screen } from 'electron';
import {
  type DesktopComputerApi,
  type HostConnection,
  IPC_CHANNELS,
  type LivePanelEvent,
  type LivePanelMessage,
} from '../../shared/desktop-api.js';
import { LiveExecutor, type LiveGrant, type LiveWindow, localProgram } from './computer-live.js';
import type { ComputerHelper } from './helper.js';
import type { ComputerService } from './service.js';
import { accessTier } from './tiers.js';

export class ComputerPanel {
  readonly window: BrowserWindow;
  #client: WevirClient | undefined;
  #channel: Awaited<ReturnType<typeof openComputerLive>> | undefined;
  #executor: LiveExecutor;
  #grant: LiveGrant | undefined;
  #windows: LiveWindow[] = [];
  #listing = false;
  #allowed: LiveWindow[] = [];
  #selected = 0;
  #epoch = 0;
  #speech = false;
  #token = '';
  #basis: unknown;
  #pending: { id: string; resolve: (yes: boolean) => void } | undefined;
  #previous: LiveStep | undefined;
  #gesture = 0;
  #closed = false;
  #timer: NodeJS.Timeout | undefined;

  #answered = false;
  #sequence: LiveStep[] = [];
  #goal = '';
  #receipts: string[] = [];
  #calls = 0;
  #sentAt = 0;
  constructor(
    private readonly helper: ComputerHelper,
    private readonly service: ComputerService,
    private readonly endpoint: HostConnection,
    rendererUrl: string,
    preload: string,
    private readonly liveTab: import('../browser/browser-host.js').BrowserHost['liveTab'],
    private readonly requestPermission: DesktopComputerApi['requestPermission'],
    private readonly handoff: boolean,
    private readonly finished: (summary?: string) => void,
  ) {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const width = Math.min(workArea.width, 510);
    const panel = new BrowserWindow({
      width,
      height: 136,
      x: Math.round(workArea.x + (workArea.width - width) / 2),
      y: workArea.y + 12,
      ...(process.platform === 'darwin' && { type: 'panel' as const }),
      alwaysOnTop: true,
      show: false,
      frame: false,
      resizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      webPreferences: {
        sandbox: true,
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    this.window = panel;
    this.#executor = new LiveExecutor(service, helper, (stop) =>
      stop ? this.close() : this.pause(),
    );
    if (process.platform === 'darwin')
      panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    panel.setContentProtection(true);
    panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    panel.webContents.on('will-navigate', (event) => event.preventDefault());
    panel.webContents.on('before-mouse-event', (_, event) => {
      if (event.type === 'mouseDown') this.#gesture = performance.now();
    });
    panel.webContents.on('before-input-event', (_, event) => {
      if (event.type === 'keyDown' && event.key === 'Escape') this.close();
      if (event.type === 'keyDown' && !event.isAutoRepeat && ['Enter', ' '].includes(event.key))
        this.#gesture = performance.now();
    });
    panel.webContents.once('render-process-gone', () => this.close());
    panel.webContents.once('unresponsive', () => this.close());
    panel.once('closed', () => this.close());
    panel.once('hide', () => this.close());
    void panel.loadURL(`${rendererUrl}#computer-live`).then(
      () => {
        if (!this.#closed) panel.webContents.once('did-start-loading', () => this.close());
      },
      () => this.close(),
    );
  }
  send(event: LivePanelEvent) {
    if (!this.#closed) this.window.webContents.send(IPC_CHANNELS.liveEvent, event);
  }
  close(summary?: string) {
    if (this.#closed) return;
    this.#closed = true;
    this.#executor.close();
    clearTimeout(this.#timer);
    this.#pending?.resolve(false);
    this.#channel?.close();
    this.#client?.close();
    if (!this.window.isDestroyed()) this.window.destroy();
    this.finished(summary);
  }
  pause() {
    if (this.#closed) return;
    this.#interrupt();
    this.send({ type: 'state', state: 'paused' });
  }
  #interrupt() {
    this.#executor.cancel();
    this.#speech = false;
    this.#token = '';
    this.#answered = false;
    this.#sequence = [];
    this.#receipts = [];
    this.#goal = '';
    this.#pending?.resolve(false);
    this.#pending = undefined;
    this.#epoch++;
    try {
      this.#channel?.interrupt(this.#epoch);
    } catch {
      this.close();
    }
  }
  async #connect() {
    if (this.#client) return this.#client;
    const client = await WevirClient.connect({
      endpoint: this.endpoint,
      identity: this.endpoint.identity,
      transport: webSocketTransport(WebSocket),
    });
    if (this.#closed) {
      client.close();
      return;
    }
    this.#client = client;
    client.onStateChange((view) => {
      if (view.status !== 'connected') this.close();
    });
    return client;
  }
  async #list(previous?: LiveWindow) {
    if (this.#listing || this.#grant) return;
    this.#listing = true;
    this.#windows = [];
    try {
      const permissions = await this.service.status();
      if (this.#closed) return;
      if (permissions.desktopActive === false) return this.close();
      if (!permissions.supported || !permissions.screenRecording || !permissions.accessibility) {
        this.send({ type: 'permissions', status: permissions });
        return;
      }
      // 先取前台应用再给浮条焦点。同一应用的窗口已按前后顺序排列。
      const listing = await this.helper.request('list_apps');
      if (this.#closed) return;
      const client = await this.#connect();
      if (!client?.supports('computer_live')) throw Error();
      const status = await client.request('computerLive.status', {});
      if (!status.enabled) throw Error();
      let suggested: number | undefined;
      for (const item of listing.apps as {
        pid: number;
        bundleId?: string;
        name: string;
        active: boolean;
        windows: { windowId: number; title?: string }[];
      }[]) {
        if (!item.bundleId || !item.windows.length || item.pid === process.pid) continue;
        for (const w of item.windows) {
          const tier = accessTier({ bundleId: item.bundleId });
          if (!tier) continue;
          if (item.active) suggested ??= this.#windows.length;
          this.#windows.push({
            pid: item.pid,
            windowId: w.windowId,
            bundleId: item.bundleId,
            tier,
            name: w.title ? `${item.name} — ${w.title}` : item.name,
          });
        }
      }
      if (previous && suggested === undefined) {
        const index = this.#windows.findIndex(
          (w) =>
            w.pid === previous.pid &&
            w.windowId === previous.windowId &&
            w.bundleId === previous.bundleId,
        );
        if (index >= 0) suggested = index;
      }
      if (this.#windows.length === 1) suggested = 0;
      const tab = this.liveTab();
      if (tab)
        this.#windows.push({
          pid: 0,
          windowId: 0,
          name: tab.name,
          tier: 'full',
          bundleId: 'browser',
          tab,
        });
      const names = new Set<string>();
      const duplicates = new Set<string>();
      for (const { name } of this.#windows) {
        if (names.has(name)) duplicates.add(name);
        names.add(name);
      }
      for (const w of this.#windows) {
        if (duplicates.has(w.name)) w.name += ` #${w.windowId}`;
      }
      this.send({
        type: 'list',
        handoff: this.handoff,
        windows: this.#windows.map((w) => ({
          name: w.name,
          windowId: w.windowId,
          readOnly: w.tier === 'read',
          tab: !!w.tab,
        })),
        ...(suggested !== undefined && { suggested }),
        status,
      });
    } finally {
      this.#listing = false;
      if (!this.#closed) this.window.show();
    }
  }
  async #stop() {
    clearTimeout(this.#timer);
    this.#interrupt();
    this.#channel?.close();
    this.#channel = undefined;
    this.#previous = undefined;
    this.#basis = undefined;
    this.#allowed = [];
    this.#selected = 0;
    this.#calls = 0;
    await this.#executor.release();
    this.#grant = undefined;
  }
  #program(text: string, grant: LiveGrant, spoken = false) {
    const steps = localProgram(text, this.#previous) ?? [];
    if (!steps.length && (!grant.providerId || spoken)) {
      this.send({ type: 'state', state: 'localUnsupported' });
      return;
    }
    if (grant.mode === 'guide' && steps.some((step) => !['mark', 'wait'].includes(step.action))) {
      this.send({ type: 'state', state: 'needsControl' });
      return;
    }
    return steps;
  }
  async #start(msg: Extract<LivePanelMessage, { type: 'start' }>) {
    if (
      !this.#client ||
      this.#listing ||
      this.#grant ||
      !Array.isArray(msg.windows) ||
      msg.windows.length < 1 ||
      msg.windows.length > 4 ||
      new Set(msg.windows).size !== msg.windows.length
    )
      throw Error();
    const grant = LiveOpenSchema.parse(msg.grant);
    if (
      msg.text === undefined
        ? !grant.audio
        : typeof msg.text !== 'string' || !msg.text.trim() || msg.text.length > 2000
    )
      throw Error();
    const text = msg.text?.trim();
    const steps = text ? this.#program(text, grant) : [];
    if (!steps) return;
    this.#grant = grant;
    for (const id of msg.windows) {
      const w = this.#windows.find((item) => item.windowId === id);
      if (!w) throw Error();
      if (w.tab) {
        if (grant.providerId || grant.audio || grant.mode !== 'operate') throw Error();
        this.#allowed.push(w);
        continue;
      }
      const info = await this.helper.request('resolve_apps', { names: [w.bundleId] });
      const resolved = (info.apps as { bundleId?: string; browser?: boolean }[])[0];
      if (!resolved || resolved.bundleId !== w.bundleId) throw Error();
      const tier = accessTier({ bundleId: w.bundleId, browser: resolved.browser === true });
      if (!tier) throw Error();
      this.#allowed.push({ ...w, tier });
    }
    if (this.#closed) return;
    await this.#executor.open();
    if (this.#closed) return;
    const stream = await openComputerLive(
      this.#client,
      this.endpoint.url,
      grant,
      (event) => {
        void this.#receive(event).catch(() => {
          if (event.epoch === this.#epoch) this.close();
        });
      },
      () => this.close(),
    );
    if (this.#closed) {
      stream.close();
      return;
    }
    this.#channel = stream;
    this.#timer = setTimeout(() => this.close(), 120000);
    this.send({ type: 'state', state: 'ready' });
    if (text) await this.#text(text, false, steps);
  }
  #target() {
    const target = this.#allowed[this.#selected];
    if (!target) throw Error();
    return target;
  }
  async #approve(step: LiveStep, window: LiveWindow) {
    await this.#executor.park(this.window.getBounds());
    const id = randomUUID();
    this.#gesture = 0;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(
        () => this.#pending?.id === id && this.#pending.resolve(false),
        10000,
      );
      this.#pending = {
        id,
        resolve: (yes) => {
          clearTimeout(timer);
          this.#pending = undefined;
          resolve(yes);
        },
      };
      this.send({ type: 'approval', id, step, window: window.name });
    });
  }
  async #execute(step: LiveStep, local: boolean, id?: number): Promise<void> {
    const epoch = this.#epoch,
      token = this.#token;
    if (!this.#grant || !this.#channel) return;
    if (step.action === 'ask' || step.action === 'finish') {
      if (step.target === 'STOP') return this.close();
      this.#channel.receipt(epoch, id ?? 0, 'rejected');
      this.#executor.cancel();
      this.send({ type: 'state', state: 'ready', answer: step.target });
      return;
    }
    const signature = JSON.stringify([step.action, step.target, step.value]);
    if (id && this.#receipts.includes(signature) && step.action !== 'scroll') {
      this.#channel.receipt(epoch, id, 'rejected');
      this.pause();
      return;
    }
    this.#previous = step;
    const outcome = await this.#executor.execute(
      token,
      this.#target(),
      this.#grant,
      step,
      local,
      (step, w) => this.#approve(step, w),
      id ? this.#basis : undefined,
    );
    if (epoch !== this.#epoch || this.#closed) return;
    if (id) this.#channel.receipt(epoch, id, outcome);
    if (outcome === 'verified') {
      const next = this.#sequence.shift();
      if (next) return await this.#execute(next, local);
      if (id && this.#goal && this.#calls < this.#grant.calls && this.#receipts.length < 5) {
        this.#receipts.push(signature);
        if (this.#grant.image)
          await new Promise((resolve) =>
            setTimeout(resolve, Math.max(0, 1100 - performance.now() + this.#sentAt)),
          );
        if (epoch !== this.#epoch || this.#closed) return;
        const ctx = await this.#executor.context(token, this.#grant).catch((error) => {
          if (epoch === this.#epoch) throw error;
          return undefined;
        });
        if (!ctx) return;
        if (epoch !== this.#epoch || this.#closed) return;
        if (ctx.fingerprint !== this.#basis) {
          this.#basis = ctx.fingerprint;
          this.#answered = false;
          this.#sentAt = performance.now();
          this.#channel.goal(
            epoch,
            JSON.stringify({ goal: this.#goal, verified: this.#receipts.slice(-3) }).slice(0, 2000),
            ctx.labels,
            ctx.image,
          );
          return;
        }
      }
    }
    if (outcome === 'marked')
      setTimeout(() => {
        if (this.#epoch === epoch && !this.#closed) this.#executor.cancel();
      }, 4000);
    else this.#executor.cancel();
    this.send({ type: 'state', state: outcome === 'cancelled' ? 'paused' : outcome });
  }
  async #receive(event: LiveOutput) {
    if (event.epoch !== this.#epoch || this.#closed) return;
    if (event.type === 'usage') {
      this.#calls = event.calls;
      return this.send({ type: 'usage', calls: event.calls, bytes: event.bytes });
    }
    if (event.type === 'error') {
      this.#interrupt();
      this.send({ type: 'state', state: 'error' });
      return;
    }
    if (this.#answered) return;
    this.#answered = true;
    if (event.type === 'caption') return this.#text(event.text, true);
    if (event.type === 'proposal') await this.#execute(event.step, false, event.id);
  }
  async #text(text: string, spoken = false, prepared?: LiveStep[]) {
    if (!this.#channel || !this.#grant || text.length > 2000) throw Error();
    if (/^(停|停止|取消|stop|cancel)[。.!！]?$/i.test(text)) return this.close();
    if (/^(暂停|pause|清除标记|clear marks)$/i.test(text)) return this.pause();
    this.#interrupt();
    const epoch = this.#epoch;
    const steps = prepared ?? this.#program(text, this.#grant, spoken);
    if (!steps) return;
    this.#sequence = steps;
    const step = this.#sequence.shift();
    this.#previous = step;
    this.send({ type: 'state', state: 'waiting' });
    const token = await this.#executor.begin(this.#target(), this.#grant).catch((error) => {
      if (epoch === this.#epoch) throw error;
      return '';
    });
    if (this.#closed || epoch !== this.#epoch) return;
    this.#token = token;
    if (step) return this.#execute(step, !spoken);
    const ctx = await this.#executor.context(token, this.#grant).catch((error) => {
      if (epoch === this.#epoch) throw error;
      return undefined;
    });
    if (!ctx) return;
    if (this.#closed || epoch !== this.#epoch) return;
    this.#basis = ctx.fingerprint;
    this.#goal = text;
    this.#sentAt = performance.now();
    const withPointer =
      ctx.pointer && /这里|这个|指针|鼠标|here|this one|cursor/i.test(text)
        ? JSON.stringify({ text, pointerPixels: ctx.pointer })
        : text;
    this.#channel.goal(epoch, withPointer, ctx.labels, ctx.image);
  }
  async handle(msg: LivePanelMessage) {
    if (this.#closed) return;
    if (msg.type === 'close') return this.close();
    if (msg.type === 'resize') {
      if (Number.isInteger(msg.height) && msg.height >= 48 && msg.height <= 440) {
        this.window.setContentSize(this.window.getContentBounds().width, msg.height);
        if (this.#pending) {
          const pending = this.#pending;
          await this.#executor.park(this.window.getBounds()).catch(() => {
            if (this.#pending === pending) pending.resolve(false);
          });
        }
      }
      return;
    }
    if (msg.type === 'stop') {
      if (!this.#channel) return this.close();
      const previous = this.#target();
      await this.#stop();
      if (!this.#closed)
        await this.#list(previous).catch(() => this.send({ type: 'state', state: 'unavailable' }));
      return;
    }
    if (msg.type === 'mute') {
      if (this.#speech) this.pause();
      return;
    }
    if (msg.type === 'pause') return this.pause();
    try {
      if (msg.type === 'list') return await this.#list();
      if (msg.type === 'speech') {
        if (!this.#grant?.audio || !this.#channel) throw Error();
        this.#interrupt();
        this.#speech = true;
        this.send({ type: 'state', state: 'waiting' });
        return;
      }
      if (msg.type === 'audio') {
        if (this.#speech && msg.pcm instanceof Uint8Array && msg.pcm.length === 640)
          this.#channel?.audio(this.#epoch, msg.pcm);
        return;
      }
      if (msg.type === 'endSpeech') {
        if (!this.#speech || !this.#grant) return;
        this.#speech = false;
        const epoch = this.#epoch;
        const token = await this.#executor.begin(this.#target(), this.#grant).catch((error) => {
          if (epoch === this.#epoch) throw error;
          return '';
        });
        if (this.#epoch !== epoch) return;
        this.#token = token;
        const ctx = await this.#executor.context(token, this.#grant).catch((error) => {
          if (epoch === this.#epoch) throw error;
          return undefined;
        });
        if (!ctx) return;
        if (this.#epoch !== epoch) return;
        this.#basis = ctx.fingerprint;
        this.#channel?.goal(
          epoch,
          ctx.pointer ? JSON.stringify({ pointerPixels: ctx.pointer }) : '',
          ctx.labels,
          ctx.image,
        );
        return;
      }
      if (!this.#gesture || performance.now() - this.#gesture > 1500) throw Error();
      this.#gesture = 0;
      switch (msg.type) {
        case 'permission':
          if (!this.#grant) await this.requestPermission(msg.kind);
          return;
        case 'handoff':
          if (
            this.handoff &&
            typeof msg.text === 'string' &&
            msg.text.trim() &&
            msg.text.length <= 500
          )
            this.close(msg.text);
          return;
        case 'start':
          return await this.#start(msg);
        case 'select':
          this.pause();
          this.#selected = msg.index;
          this.#previous = undefined;
          this.#target();
          break;
        case 'approve':
          if (msg.id === this.#pending?.id) this.#pending?.resolve(msg.yes === true);
          break;
        case 'text':
          if (typeof msg.text === 'string' && msg.text.trim()) await this.#text(msg.text.trim());
          break;
      }
    } catch {
      if (!this.#closed) {
        if (!this.#channel) {
          if (this.#grant) await this.#stop();
          this.send({ type: 'state', state: 'unavailable' });
        } else {
          this.#interrupt();
          this.send({ type: 'state', state: 'error' });
        }
      }
    }
  }
}
