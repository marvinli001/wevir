import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dissolveThreadGroup,
  moveThread,
  threadGroups,
  updateThreadGroup,
} from './sidebar-thread-groups';

const a = { id: 'ses_a', workspaceId: 'ws_a' } as const;
const b = { id: 'ses_b', workspaceId: 'ws_a' } as const;

afterEach(() => {
  vi.unstubAllGlobals();
  threadGroups.set([]);
});

describe('本机会话分组', () => {
  it('移组后只在目标组，不能跨项目加入，移出最后一个成员时清空该组', () => {
    moveThread(a, { name: '一' });
    moveThread(b, { name: '二' });
    const [first, second] = threadGroups.get();
    if (!first || !second) throw new Error();
    updateThreadGroup(second.id, { collapsed: true });
    moveThread(a, { id: second.id });
    expect(threadGroups.get()).toEqual([{ ...second, sessionIds: [b.id, a.id] }]);
    moveThread(a, { id: first.id });
    moveThread({ id: 'ses_c', workspaceId: 'ws_c' }, { id: second.id });
    expect(threadGroups.get()[0]?.sessionIds).toEqual([b.id, a.id]);
    moveThread(a);
    expect(threadGroups.get()).toEqual([second]);
    moveThread(b);
    expect(threadGroups.get()).toEqual([]);
  });

  it('重启恢复名称、成员与折叠状态，解散仅移除指定分组', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: storage.set.bind(storage),
      },
    });
    moveThread(a, { name: '一' });
    moveThread(b, { name: '二' });
    const [first, second] = threadGroups.get();
    if (!first || !second) throw new Error();
    updateThreadGroup(first.id, { name: '新名' });
    updateThreadGroup(first.id, { collapsed: true });
    vi.resetModules();
    const restored = await import('./sidebar-thread-groups');
    expect(restored.threadGroups.get()).toEqual([
      { ...first, name: '新名', collapsed: true },
      second,
    ]);
    dissolveThreadGroup(first.id);
    expect(threadGroups.get()).toEqual([second]);
  });
});
