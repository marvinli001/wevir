import type { Session, Workspace } from '@wevir/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { WorkbenchData } from '@/data/workbench-model';
import { homeWorkspace, parseLastLocation, rememberWorkspace } from './last-location';

const NOW = '2026-10-14T00:00:00.000Z';
const workspace: Workspace = {
  id: 'ws_a',
  rootPath: '/tmp/a',
  displayName: 'a',
  createdAt: NOW,
  updatedAt: NOW,
};
const session = {
  id: 'ses_1',
  workspaceId: 'ws_a',
  cwd: '/tmp/a',
  engine: { kind: 'dsh', sessionId: 'e1' },
  providerId: 'mock',
  modelId: 'mock-model',
  title: '',
  titleSource: 'first_prompt',
  state: 'idle',
  createdAt: NOW,
  updatedAt: NOW,
  lastSeq: 1,
} satisfies Session;
const other: Workspace = { ...workspace, id: 'ws_b', rootPath: '/tmp/b', displayName: 'b' };
const empty: Workspace = { ...workspace, id: 'ws_c', rootPath: '/tmp/c', displayName: 'c' };
const ready = (
  workspaces: { workspace: Workspace; sessions: Session[] }[],
): Extract<WorkbenchData, { status: 'ready' }> => ({ status: 'ready', workspaces, providers: [] });

const selected = (workspaceId: string | null) => ({
  workspaceId,
  newSessionWorkspaceId: workspaceId,
});

describe('homeWorkspace', () => {
  const data = ready([
    { workspace: empty, sessions: [] },
    { workspace, sessions: [session] },
    {
      workspace: other,
      sessions: [
        { ...session, id: 'ses_2', workspaceId: 'ws_b', updatedAt: '2026-10-14T01:00:00.000Z' },
      ],
    },
  ]);

  it('上次所在的工作区还在：用它', () => {
    expect(homeWorkspace(data, selected('ws_a'))?.workspace.id).toBe('ws_a');
    expect(homeWorkspace(data, selected('ws_c'))?.workspace.id).toBe('ws_c');
  });

  it('没有记录或已经不在了：用最近有活动的会话所在的工作区', () => {
    expect(homeWorkspace(data, null)?.workspace.id).toBe('ws_b');
    expect(homeWorkspace(data, selected('ws_gone'))?.workspace.id).toBe('ws_b');
  });

  it('都没有会话时用第一个；没有工作区时没有', () => {
    expect(
      homeWorkspace(
        ready([
          { workspace: empty, sessions: [] },
          { workspace, sessions: [] },
        ]),
        null,
      )?.workspace.id,
    ).toBe('ws_c');
    expect(homeWorkspace(ready([]), selected('ws_a'))).toBeUndefined();
  });
});

describe('homeWorkspace：Host 能建对话（0.39.0）', () => {
  const chats: Workspace = {
    ...workspace,
    id: 'ws_chats',
    rootPath: '/data/chats',
    displayName: 'Chats',
    kind: 'chats',
  };
  const data = ready([
    { workspace, sessions: [session] },
    {
      workspace: chats,
      sessions: [
        { ...session, id: 'ses_9', workspaceId: 'ws_chats', updatedAt: '2026-10-14T05:00:00.000Z' },
      ],
    },
  ]);

  it('浏览对话后按状态新建仍用原项目；明确选无目录后也会记住', () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { setItem: storage.set.bind(storage) } });
    const saved = () =>
      parseLastLocation(JSON.parse(storage.get('wevir.last-location.v1') ?? 'null')) ?? null;
    try {
      rememberWorkspace('ws_a');
      rememberWorkspace('ws_chats', 'visit');
      expect(homeWorkspace(data, saved(), true, 'status')?.workspace.id).toBe('ws_a');
      expect(homeWorkspace(data, saved(), true, 'project')).toBeUndefined();

      rememberWorkspace(null);
      rememberWorkspace('ws_a', 'visit');
      expect(homeWorkspace(data, saved(), true, 'status')).toBeUndefined();
      expect(homeWorkspace(data, saved(), true, 'project')?.workspace.id).toBe('ws_a');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('记下的项目还在就用它', () => {
    expect(homeWorkspace(data, selected('ws_a'), true)?.workspace.id).toBe('ws_a');
  });

  it('选了不在目录中工作、在对话里、项目不在了或从没选过：不在项目里', () => {
    expect(homeWorkspace(data, selected(null), true)).toBeUndefined();
    expect(homeWorkspace(data, selected('ws_chats'), true)).toBeUndefined();
    expect(homeWorkspace(data, selected('ws_gone'), true)).toBeUndefined();
    expect(homeWorkspace(data, null, true)).toBeUndefined();
  });

  it('Host 不能建对话时照旧退回最近的项目，不会落到“对话”工作区', () => {
    expect(homeWorkspace(data, selected(null))?.workspace.id).toBe('ws_a');
    expect(homeWorkspace(data, selected('ws_chats'))?.workspace.id).toBe('ws_a');
  });
});

describe('parseLastLocation', () => {
  it('旧记录沿用原目录，忽略旧会话 ID', () => {
    expect(parseLastLocation({ workspaceId: 'ws_a', sessionId: 'ses_1' })).toEqual(
      selected('ws_a'),
    );
    expect(parseLastLocation({ workspaceId: 'ws_a' })).toEqual(selected('ws_a'));
    expect(parseLastLocation(null)).toBeNull();
    expect(parseLastLocation({ workspaceId: null })).toEqual(selected(null));
    expect(parseLastLocation({ workspaceId: '' })).toBeUndefined();
    expect(parseLastLocation(['ws_a'])).toBeUndefined();
  });
});
