import type { Session, Workspace } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { taskStatus } from '@/data/workbench-model';
import { adjacentSession, sidebarModel } from './sidebar-model';
import type { ThreadGroup } from './sidebar-thread-groups';

const at = '2026-10-13T00:00:00.000Z';
function project(id: Workspace['id'], kind?: Workspace['kind']): Workspace {
  return {
    id,
    displayName: id,
    rootPath: '/tmp',
    createdAt: at,
    updatedAt: at,
    ...(kind && { kind }),
  };
}
function session(id: Session['id'], extra: Partial<Session> = {}): Session {
  return {
    id,
    workspaceId: 'ws_a',
    cwd: '/tmp',
    providerId: 'mock',
    modelId: 'mock',
    engine: { kind: 'echo', sessionId: id },
    state: 'idle',
    title: id,
    titleSource: 'user',
    updatedAt: at,
    createdAt: at,
    lastSeq: 1,
    ...extra,
  };
}
const options = {
  activeId: undefined,
  sidebarView: 'status' as const,
  projectsCollapsed: false,
  collapsedWorkspaces: [],
  collapsedThreads: [],
  threadGroups: [],
  pinned: [],
  pinnedProjects: [],
  projectOrder: [],
  shown: {},
  reviews: {},
};

describe('侧栏可见顺序', () => {
  const group: ThreadGroup = {
    id: 'release',
    workspaceId: 'ws_a',
    name: '发布',
    sessionIds: ['ses_a', 'ses_b', 'ses_c'],
    collapsed: false,
  };

  it('同组线程按状态列出，置顶和已收起仍各占一行，折叠不影响批量收起', () => {
    const a = session('ses_a');
    const b = session('ses_b', { state: 'running' });
    const c = session('ses_c', { lastSeq: 3 });
    const other = session('ses_other');
    const data = [{ workspace: project('ws_a'), sessions: [a, other, b, c] }];
    const prefs = { ...options, threadGroups: [group] };
    const model = sidebarModel(data, prefs);
    expect(model.groups?.active.items).toContainEqual(expect.objectContaining({ group }));
    expect(model.groups?.running.items[0]).toMatchObject({
      group,
      list: { id: 'running:release' },
    });
    expect(model.groups?.needsYou.items).toEqual([]);
    expect(model.visible).toEqual([b, other, c, a]);
    const collapsed = { ...prefs, threadGroups: [{ ...group, collapsed: true }] };
    const folded = sidebarModel(data, collapsed);
    expect(folded.visible).toEqual([other]);
    expect(folded.reviewable.map((row) => row.session)).toEqual([c]);
    expect(
      sidebarModel(data, {
        ...collapsed,
        pinned: [b.id],
        reviews: { [c.id]: { seq: 3, settled: true } },
        shown: { settled: 5 },
      }).visible,
    ).toEqual([b, other, c]);
  });

  it('项目内整条线程跟随根会话，分组排在首个成员处，巡检跳过折叠项', () => {
    const a = session('ses_a');
    const child = session('ses_child', { openedBy: { sessionId: a.id } });
    const other = session('ses_other');
    const b = session('ses_b');
    const c = session('ses_c', { workspaceId: 'ws_c' });
    const data = [
      { workspace: project('ws_a'), sessions: [child, a, other, b] },
      { workspace: project('ws_c'), sessions: [c] },
    ];
    const prefs = { ...options, sidebarView: 'project' as const, threadGroups: [group] };
    const expanded = sidebarModel(data, prefs);
    expect(expanded.visible).toEqual([a, child, b, other, c]);
    expect(adjacentSession(expanded.visible, child.id, 1)).toBe(b);
    const folded = { ...prefs, collapsedThreads: [a.id] };
    expect(sidebarModel(data, folded).visible).toEqual([a, b, other, c]);
    expect(sidebarModel(data, { ...folded, activeId: child.id }).visible).toEqual(expanded.visible);
    expect(sidebarModel(data, { ...prefs, collapsedWorkspaces: ['ws_a'] }).visible).toEqual([c]);
    const hidden = sidebarModel(data, {
      ...prefs,
      activeId: child.id,
      threadGroups: [{ ...group, collapsed: true }],
    });
    expect(hidden.projects[0]?.list.items[0]).toMatchObject({ list: { active: true } });
    expect(hidden.visible).toEqual([other, c]);
  });

  it('组内外各自分页，当前线程在第二页时两层都列到它所在的页', () => {
    const before = Array.from({ length: 5 }, (_, i) => session(`ses_pre${i}`));
    const members = Array.from({ length: 7 }, (_, i) => session(`ses_member${i}`));
    const data = [{ workspace: project('ws_a'), sessions: [...before, ...members] }];
    const prefs = {
      ...options,
      sidebarView: 'project' as const,
      threadGroups: [{ ...group, sessionIds: members.map((s) => s.id) }],
    };
    expect(sidebarModel(data, prefs).visible).toEqual(before);
    expect(sidebarModel(data, { ...prefs, shown: { ws_a: 10 } }).visible).toEqual([
      ...before,
      ...members.slice(0, 5),
    ]);
    const all = [...before, ...members];
    expect(
      sidebarModel(data, { ...prefs, shown: { ws_a: 10, 'ws_a:release': 10 } }).visible,
    ).toEqual(all);
    expect(sidebarModel(data, { ...prefs, activeId: 'ses_member6' }).visible).toEqual(all);
  });

  it('状态列表保留同名会话的项目，项目分组不重复，置顶仍有归属', () => {
    const a = session('ses_a', { title: '发布', state: 'running' });
    const b = session('ses_b', { title: '发布', workspaceId: 'ws_b', state: 'running' });
    const data = [
      { workspace: project('ws_a'), sessions: [a] },
      { workspace: project('ws_b'), sessions: [b] },
    ];
    const groups = sidebarModel(data, options).groups;
    expect(groups?.running.items).toHaveLength(2);
    for (const row of groups?.running.items ?? []) {
      if ('group' in row) throw new Error('Unexpected thread group');
      expect(row.workspace?.id).toBe(row.session.workspaceId);
    }
    const model = sidebarModel(data, { ...options, sidebarView: 'project', pinned: [a.id] });
    expect(model.pins[0]?.workspace.id).toBe('ws_a');
    expect(model.projects[1]?.list.items[0]).toMatchObject({ session: b });
    expect(model.projects[1]?.list.items[0]?.workspace).toBeUndefined();
  });

  it('待审批子会话可见，收起跳转跳过已完成的置顶会话并回绕', () => {
    const pin = session('ses_pin', { lastSeq: 5 });
    const parent = session('ses_parent');
    const child = session('ses_child', {
      openedBy: { sessionId: parent.id },
      state: 'awaiting_approval',
    });
    const ask = session('ses_ask', { state: 'running', awaitingInput: true });
    const run = session('ses_run', { state: 'running' });
    const active = session('ses_empty');
    const model = sidebarModel(
      [{ workspace: project('ws_a'), sessions: [active, pin, ask, run, child, parent] }],
      { ...options, pinned: [pin.id], collapsedThreads: [parent.id] },
    );
    expect(model.visible).toEqual([pin, parent, child, ask, run, active]);
    expect(model.groups?.needsYou.items.map((row) => row.workspace?.id)).toEqual(['ws_a', 'ws_a']);
    expect(model.groups?.running.items[0]?.workspace?.id).toBe('ws_a');
    const needsYou = (s: Session) => taskStatus(s, {}) === 'needsYou';
    expect(adjacentSession(model.visible, pin.id, 1, needsYou)).toBe(child);
    expect(adjacentSession(model.visible, ask.id, 1, needsYou)).toBe(child);
    expect(adjacentSession([ask, run, pin], ask.id, 1, needsYou)).toBeUndefined();
    expect(model.reviewable.map((row) => row.session)).toEqual([pin]);
  });

  it('项目顺序、置顶去重、分段、当前子会话和对话都与实际展开状态一致', () => {
    const pin = session('ses_pin');
    const parent = session('ses_parent');
    const child = session('ses_child', { openedBy: { sessionId: parent.id } });
    const hidden = session('ses_hidden', { openedBy: { sessionId: parent.id } });
    const manual = session('ses_manual', { workspaceId: 'ws_b' });
    const top = session('ses_top', { workspaceId: 'ws_c' });
    const chat = session('ses_chat', { workspaceId: 'ws_chat' });
    const more = Array.from({ length: 6 }, (_, i) => session(`ses_more${i}`));
    const entries = [
      { workspace: project('ws_chat', 'chats'), sessions: [chat] },
      { workspace: project('ws_a'), sessions: [pin, parent, hidden, child, ...more] },
      { workspace: project('ws_b'), sessions: [manual] },
      { workspace: project('ws_c'), sessions: [top] },
    ];
    const prefs = {
      ...options,
      sidebarView: 'project' as const,
      pinned: [pin.id],
      pinnedProjects: ['ws_c'],
      projectOrder: ['ws_b'],
      collapsedThreads: [parent.id],
      activeId: child.id,
    };
    const { visible } = sidebarModel(entries, prefs);
    expect(visible).toEqual([pin, top, manual, parent, child, ...more.slice(0, 4), chat]);
    expect(adjacentSession(visible, pin.id, -1)).toBe(chat);
    expect(adjacentSession(visible, undefined, 1)).toBe(pin);
    expect(adjacentSession(visible, undefined, -1)).toBe(chat);
    expect(sidebarModel(entries, { ...prefs, collapsedWorkspaces: ['ws_a'] }).visible).toEqual([
      pin,
      top,
      manual,
      chat,
    ]);
    expect(sidebarModel(entries, { ...prefs, shown: { ws_a: 10 } }).visible).toContain(more[5]);
    expect(sidebarModel(entries, { ...prefs, projectsCollapsed: true }).visible).toEqual([]);
  });

  it.each(['status', 'project'] as const)(
    '%s 下已收起不连带隐藏其他任务，不出现归档、助理、引擎子会话或支线',
    (sidebarView) => {
      const parent = session('ses_parent', { lastSeq: 4 });
      const child = session('ses_child', { openedBy: { sessionId: parent.id }, lastSeq: 3 });
      const entries = [
        {
          workspace: project('ws_a'),
          sessions: [
            parent,
            child,
            session('ses_arch', { archivedAt: at }),
            session('ses_agent', { parentSessionId: parent.id }),
            session('ses_side', { side: true }),
          ],
        },
        { workspace: project('ws_assist', 'assistant'), sessions: [session('ses_assist')] },
      ];
      const prefs = {
        ...options,
        sidebarView,
        pinned: [parent.id],
        reviews: { [parent.id]: { seq: 4, settled: true } },
      };
      expect(sidebarModel(entries, prefs).visible).toEqual([child]);
      expect(sidebarModel(entries, { ...prefs, shown: { settled: 5 } }).visible).toEqual([
        child,
        parent,
      ]);
      expect(sidebarModel(entries, { ...prefs, reviews: {} }).visible).toEqual([parent, child]);
    },
  );
});
