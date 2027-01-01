import { describe, expect, it, vi } from 'vitest';
import {
  LiveExecutor,
  type LiveGrant,
  type LiveWindow,
  localProgram,
  localStep,
  policy,
} from './computer-live.js';
import { ComputerHelper, FrameDecoder, type HelperResult } from './helper.js';
import { ComputerService } from './service.js';

const grant: LiveGrant = { mode: 'operate', calls: 1, image: false, labels: false, audio: false };
const win: LiveWindow = {
  pid: 101,
  windowId: 50,
  bundleId: 'org.fixture',
  name: 'test',
  tier: 'full',
};
describe('computer-live', () => {
  it('treats questions about a control as guidance, never a click', () => {
    for (const input of ['预览在哪？', '帮我找到预览', '预览在哪里']) {
      expect(localStep(input)).toEqual({ action: 'mark', target: '预览' });
    }
    expect(localStep('Where is the Preview?')).toEqual({ action: 'mark', target: 'Preview' });
    expect(localStep('找到预览然后点击')).toBeUndefined();
  });
  it('accepts only complete instructions and inherits only the waiting condition on correction', () => {
    const waiting = localStep('等下载完成后点详情');
    expect(waiting).toEqual({ action: 'press', after: '下载完成', target: '详情' });
    expect(localStep('只圈出来', waiting)).toEqual({
      action: 'mark',
      after: '下载完成',
      target: '详情',
    });
    for (const input of [
      '不要点发送',
      '“向下滚动”',
      '点发送然后返回',
      '别点击',
      '不要点',
      'scroll down now',
    ])
      expect(localStep(input)).toBeUndefined();
  });
  it('requires a complete short program and rejects partial or repeated writes', () => {
    expect(localProgram('向下滚动，然后点击详情')?.map((s) => s.action)).toEqual([
      'scroll',
      'press',
    ]);
    expect(localProgram('向下滚动，然后不要点详情')).toBeUndefined();
    expect(localProgram('向下滚动，然后向下滚动，然后向下滚动，然后点详情')).toBeUndefined();
    expect(localProgram('把「文本」写入「草稿」，然后点发送')).toBeUndefined();
  });
  it('separates mode, tier, intent and confirmation', () => {
    const press = { action: 'press', target: '展开' } as const;
    expect(policy(press, grant, win, false)).toBe('confirm');
    expect(policy({ ...press, target: '发布' }, grant, win, true)).toBe('confirm');
    expect(policy({ ...press, target: '付款' }, grant, win, true)).toBe('deny');
    expect(policy(press, { ...grant, mode: 'guide' }, win, true)).toBe('deny');
    expect(policy(press, grant, { ...win, tier: 'read' }, true)).toBe('deny');
    expect(
      policy(
        { action: 'setValue', target: '草稿', value: 'abc' },
        grant,
        { ...win, tier: 'click' },
        true,
      ),
    ).toBe('deny');
  });
  it('frames split or concatenated binary messages and rejects oversize lengths', () => {
    const decoder = new FrameDecoder();
    const bytes = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 4]);
    const got: number[] = [];
    const take = (id: number, data: Buffer) => got.push(id, ...data);
    decoder.push(bytes.subarray(0, 5), take);
    decoder.push(Buffer.concat([bytes.subarray(5), bytes]), take);
    expect(got).toEqual([1, 4, 1, 4]);
    expect(() => decoder.push(Buffer.alloc(8, 255), take)).toThrow();
  });
});

function executor() {
  const helper = new ComputerHelper({ binary: () => undefined, log: () => {} });
  const service = new ComputerService({
    helper,
    platform: 'darwin',
    darwinMajor: 24,
    overlay: { show() {}, hide() {}, windowIds: () => [] },
    onStopped() {},
  });
  const live = new LiveExecutor(service, helper, () => live.cancel());
  return { helper, live, service };
}

it('does not arm a helper started on a locked desktop', async () => {
  const { helper, live, service } = executor();
  const request = vi.spyOn(helper, 'request').mockResolvedValue({
    live: 1,
    screenRecording: true,
    accessibility: true,
    desktopActive: false,
  });
  await expect(service.status()).resolves.toMatchObject({ supported: true, desktopActive: false });
  request.mockClear();
  await expect(live.open()).rejects.toThrow('Unavailable');
  expect(request).toHaveBeenCalledTimes(1);
  live.close();
});

it('only re-observes a local condition once when no approval or dispatch took place', async () => {
  const { helper, live } = executor();
  const condition = { action: 'press', target: 'Details', after: 'Ready' } as const;
  const changed = { state: 'scene_changed', dispatched: false };
  const log: unknown[] = [];
  let observations = 0;
  let results: HelperResult[] = [];
  vi.spyOn(helper, 'request').mockImplementation(async (op, args) => {
    if (op === 'status') return { live: 1, screenRecording: true, accessibility: true };
    if (op === 'watch_escape') return { active: true };
    if (op === 'live_observe') return { state: 'ready', id: String(++observations) };
    if (op === 'live_commit') {
      log.push(args?.id);
      return results.shift() ?? { state: 'verified' };
    }
    return {};
  });
  await live.open();
  const run = async (target = 'Details', local = true) =>
    live.execute(
      await live.begin(win, grant),
      win,
      grant,
      { ...condition, target },
      local,
      async () => true,
    );
  results = [changed];
  expect(await run()).toBe('verified');
  expect(log).toEqual(['1', '2']);
  results = [changed, changed];
  expect(await run()).toBe('rejected');
  results = [changed];
  expect(await run('Send')).toBe('rejected');
  results = [changed];
  expect(await run('Details', false)).toBe('rejected');
  results = [{ state: 'scene_changed' }];
  expect(await run()).toBe('unknown');
  expect(log).toHaveLength(7);
  live.close();
});

it('holds the writer through approval and discards late observations and approvals after takeover', async () => {
  const { helper, live, service } = executor();
  let commits = 0;
  let onObserve: () => Promise<HelperResult>;
  const request = vi.spyOn(helper, 'request').mockImplementation(async (op) => {
    if (op === 'status') return { live: 1, accessibility: true, screenRecording: true };
    if (op === 'watch_escape') return { active: true };
    if (op === 'live_observe') return onObserve();
    if (op === 'live_commit') {
      commits++;
      throw Error('Lost receipt');
    }
    return {};
  });
  await live.open();
  const proposal = { action: 'press', target: 'Send' } as const;
  const ready = { state: 'ready', id: 'once', fingerprint: 'initial' };
  for (let i = 0; i < 20; i++) {
    const token = await live.begin(win, grant);
    onObserve = async () => {
      live.cancel();
      return ready;
    };
    expect(await live.execute(token, win, grant, proposal, false, async () => true)).toBe(
      'cancelled',
    );
    const next = await live.begin(win, grant);
    onObserve = async () => ready;
    expect(
      await live.execute(next, win, grant, proposal, false, async () => {
        expect(() => service.reserveLive()).toThrow();
        expect(
          (
            await service.execute({
              sessionId: 'ses_other',
              command: { command: 'list_apps', args: {} },
            })
          ).ok,
        ).toBe(false);
        live.cancel();
        return true;
      }),
    ).toBe('cancelled');
    const changed = await live.begin(win, grant);
    expect(await live.execute(changed, win, grant, proposal, false, async () => true, 'old')).toBe(
      'rejected',
    );
  }
  expect(commits).toBe(0);
  const last = await live.begin(win, grant);
  expect(await live.execute(last, win, grant, proposal, false, async () => true)).toBe('unknown');
  expect(commits).toBe(1);
  live.close();
  request.mockRestore();
});
