import { describe, expect, it } from 'vitest';
import { type LiveGrant, type LiveWindow, localStep, policy } from './computer-live.js';
import { FrameDecoder } from './helper.js';

const grant: LiveGrant = { mode: 'operate', calls: 1, image: false, labels: false, audio: false };
const win: LiveWindow = {
  pid: 101,
  windowId: 50,
  bundleId: 'org.fixture',
  name: 'test',
  tier: 'full',
};
describe('computer-live', () => {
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
