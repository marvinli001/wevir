import type { Session, Workspace } from '@wevir/protocol';
import { describe, expect, it } from 'vitest';
import { dismissWrapUpCard } from './dismissed-wrap-ups';
import { markSeen, markUnread } from './seen-sessions';
import { initializeReviews, reviewSessions, sessionReviews } from './session-review';
import {
  canSettle,
  chatsOf,
  groupByStatus,
  groupSessions,
  inOrder,
  mergeSessions,
  onlyProgressed,
  projectsOf,
  recentWorkspaces,
  resolveRoute,
  sessionMarker,
  shareEntries,
  taskStatus,
  type WorkbenchData,
  type WorkspaceEntry,
} from './workbench-model';

const NOW = '2026-10-13T00:00:00.000Z';

function workspace(id: `ws_${string}`): Workspace {
  return { id, rootPath: `/tmp/${id}`, displayName: id, createdAt: NOW, updatedAt: NOW };
}

function session(id: `ses_${string}`, workspaceId: `ws_${string}`, extra: Partial<Session> = {}) {
  return {
    id,
    workspaceId,
    cwd: `/tmp/${workspaceId}`,
    engine: { kind: 'dsh', sessionId: id },
    providerId: 'mock',
    modelId: 'mock-model',
    title: '',
    titleSource: 'first_prompt',
    state: 'idle',
    createdAt: NOW,
    updatedAt: NOW,
    lastSeq: 1,
    ...extra,
  } satisfies Session;
}

describe('groupSessions', () => {
  it('会话归到各自的工作区下，按最近活动从新到旧；未知工作区的会话不显示', () => {
    const later = '2026-10-13T00:00:05.000Z';
    const entries = groupSessions(
      [workspace('ws_a'), workspace('ws_b')],
      [
        session('ses_1', 'ws_a'),
        session('ses_3', 'ws_x'),
        session('ses_2', 'ws_a'),
        session('ses_0', 'ws_a', { updatedAt: later }),
      ],
    );
    expect(entries.map((entry) => [entry.workspace.id, entry.sessions.map((s) => s.id)])).toEqual([
      ['ws_a', ['ses_0', 'ses_2', 'ses_1']],
      ['ws_b', []],
    ]);
  });
});

describe('shareEntries', () => {
  it('工作区与会话都没换的条目沿用上一次的对象，换了的用新的', () => {
    const workspaces = [workspace('ws_a'), workspace('ws_b')];
    const a = session('ses_a', 'ws_a');
    const b = session('ses_b', 'ws_b');
    const previous = groupSessions(workspaces, [a, b]);
    const b2 = { ...b, state: 'running' as const };
    const next = shareEntries(previous, groupSessions(workspaces, [a, b2]));
    expect(next[0]).toBe(previous[0]);
    expect(next[1]).not.toBe(previous[1]);
    expect(next[1]?.sessions).toEqual([b2]);
    // 会话被移走、顺序变了也算换了。
    const a2 = session('ses_a2', 'ws_a', { updatedAt: '2026-10-13T00:00:05.000Z' });
    expect(shareEntries(previous, groupSessions(workspaces, [a, a2, b]))[0]).not.toBe(previous[0]);
  });
});

describe('onlyProgressed', () => {
  const at = '2026-10-13T00:00:05.000Z';
  it('回合进行中只推进 lastSeq 与 updatedAt 算只推进', () => {
    const running = session('ses_a', 'ws_a', {
      state: 'running',
      activeTurn: { turnId: 'trn_1', startedAt: NOW },
    });
    expect(onlyProgressed(running, { ...running, lastSeq: 9, updatedAt: at })).toBe(true);
  });

  it('别的字段变了、或没有回合时 updatedAt 变了（影响排序）都不算', () => {
    const idle = session('ses_a', 'ws_a');
    expect(onlyProgressed(idle, { ...idle, lastSeq: 2, updatedAt: at })).toBe(false);
    expect(onlyProgressed(idle, { ...idle, lastSeq: 2, title: 'x' })).toBe(false);
    expect(onlyProgressed(idle, { ...idle, lastSeq: 2, awaitingInput: true })).toBe(false);
    const { titleSource: _source, ...rest } = idle;
    expect(onlyProgressed(idle, { ...rest, lastSeq: 2 } as Session)).toBe(false);
  });
});

describe('projectsOf / chatsOf（0.39.0）', () => {
  it('“对话”工作区不算项目，单独取出来', () => {
    const chats: Workspace = { ...workspace('ws_c'), kind: 'chats' };
    const entries = groupSessions([workspace('ws_a'), chats], [session('ses_1', 'ws_c')]);
    expect(projectsOf(entries).map((entry) => entry.workspace.id)).toEqual(['ws_a']);
    expect(chatsOf(entries)?.sessions.map((s) => s.id)).toEqual(['ses_1']);
    expect(chatsOf(groupSessions([workspace('ws_a')], []))).toBeUndefined();
  });
});

describe('mergeSessions', () => {
  it('两边都有时取 lastSeq 大的；列表里没有的会话去掉', () => {
    const liveNewer = session('ses_1', 'ws_a', { lastSeq: 9, state: 'running' });
    const liveOlder = session('ses_2', 'ws_a', { lastSeq: 2 });
    const gone = session('ses_3', 'ws_a');
    const live = new Map([liveNewer, liveOlder, gone].map((s) => [s.id, s] as const));
    const fetchedNewer = session('ses_2', 'ws_a', { lastSeq: 5, title: '新' });
    const added = session('ses_4', 'ws_b');
    const merged = mergeSessions(live, [
      session('ses_1', 'ws_a', { lastSeq: 3 }),
      fetchedNewer,
      added,
    ]);
    expect([...merged.values()]).toEqual([liveNewer, fetchedNewer, added]);
  });
});

describe('sessionMarker', () => {
  it('运行中（含正在取消）、待审批、出错', () => {
    expect(sessionMarker(session('ses_1', 'ws_a', { state: 'running' }))).toBe('running');
    expect(sessionMarker(session('ses_1', 'ws_a', { state: 'cancelling' }))).toBe('running');
    expect(sessionMarker(session('ses_1', 'ws_a', { state: 'awaiting_approval' }))).toBe(
      'awaiting_approval',
    );
    expect(sessionMarker(session('ses_1', 'ws_a', { state: 'error' }))).toBe('error');
  });

  it('空闲时上一回合失败或只读也算出错；正常空闲与已关闭没有标记', () => {
    const lastError = { category: 'provider', message: '401' } as const;
    const readOnly = { reason: 'engine_session_not_found', message: 'gone', since: NOW } as const;
    expect(sessionMarker(session('ses_1', 'ws_a', { lastError }))).toBe('error');
    expect(sessionMarker(session('ses_1', 'ws_a', { readOnly }))).toBe('error');
    expect(sessionMarker(session('ses_1', 'ws_a'))).toBeUndefined();
    expect(sessionMarker(session('ses_1', 'ws_a', { state: 'closed' }))).toBeUndefined();
    expect(
      sessionMarker(
        session('ses_imported', 'ws_a', {
          state: 'closed',
          readOnly: { reason: 'imported', message: '', since: NOW },
        }),
      ),
    ).toBeUndefined();
  });
});

describe('等决定（0.128.0）', () => {
  const wrapUp = { turnId: 'trn_1', recap: '还没提交。', ask: '要提交吗？' } as const;

  it('空闲时 agent 收尾说做不下去是等决定，归“需要你”；只问不卡、出错与运行中照旧', () => {
    const blocked = session('ses_blocked', 'ws_a', {
      wrapUp: { ...wrapUp, blocked: true },
      updatedAt: NOW,
    });
    expect(sessionMarker(blocked)).toBe('awaiting_decision');
    expect(sessionMarker(session('ses_1', 'ws_a', { wrapUp }))).toBeUndefined();
    expect(
      sessionMarker(
        session('ses_1', 'ws_a', {
          wrapUp: { ...wrapUp, blocked: true },
          lastError: { category: 'unknown', message: 'x' },
        }),
      ),
    ).toBe('error');
    expect(
      sessionMarker(
        session('ses_1', 'ws_a', { state: 'running', wrapUp: { ...wrapUp, blocked: true } }),
      ),
    ).toBe('running');
    const groups = groupByStatus(
      groupSessions(
        [workspace('ws_a')],
        [blocked, session('ses_done', 'ws_a', { updatedAt: NOW })],
      ),
      {},
    );
    expect(groups.needsYou.map((row) => row.session.id)).toEqual(['ses_blocked']);
    expect(groups.active.map((row) => row.session.id)).toEqual(['ses_done']);
  });

  it('本机关掉了那个回合的下一步卡片后不再算等决定，归回活跃', () => {
    const blocked = session('ses_dismissed', 'ws_a', {
      wrapUp: { ...wrapUp, turnId: 'trn_dismissed', blocked: true },
      updatedAt: NOW,
    });
    expect(sessionMarker(blocked)).toBe('awaiting_decision');
    dismissWrapUpCard('trn_dismissed');
    expect(sessionMarker(blocked)).toBeUndefined();
    const groups = groupByStatus(groupSessions([workspace('ws_a')], [blocked]), {});
    expect(groups.needsYou).toEqual([]);
    expect(groups.active.map((row) => row.session.id)).toEqual(['ses_dismissed']);
    // 别的回合又卡住时照样标。
    expect(
      sessionMarker(
        session('ses_dismissed', 'ws_a', {
          wrapUp: { ...wrapUp, turnId: 'trn_next', blocked: true },
        }),
      ),
    ).toBe('awaiting_decision');
  });
});

describe('最近活动的顺序', () => {
  it('回合进行中按回合开始的时刻排，流式输出的事件不让它们互换位置', () => {
    const turn = (turnId: `trn_${string}`, startedAt: string) => ({ turnId, startedAt });
    const [entry] = groupSessions(
      [workspace('ws_a')],
      [
        session('ses_early', 'ws_a', {
          state: 'running',
          activeTurn: turn('trn_1', '2026-10-13T00:00:01.000Z'),
          updatedAt: '2026-10-13T00:00:09.000Z',
        }),
        session('ses_late', 'ws_a', {
          state: 'running',
          activeTurn: turn('trn_2', '2026-10-13T00:00:05.000Z'),
          updatedAt: '2026-10-13T00:00:06.000Z',
        }),
        session('ses_idle', 'ws_a', { updatedAt: '2026-10-13T00:00:03.000Z' }),
      ],
    );
    expect(entry?.sessions.map((s) => s.id)).toEqual(['ses_late', 'ses_idle', 'ses_early']);
  });

  it('空闲的按最近活动排（0.147.0）：一起被关闭、引擎重启过的旧会话不排到新会话前面；旧 Host 没有时用 updatedAt', () => {
    const closedAt = '2026-11-02T05:26:38.371Z';
    const [entry] = groupSessions(
      [workspace('ws_a')],
      [
        session('ses_old', 'ws_a', { updatedAt: closedAt, activityAt: '2026-10-29T10:00:00.000Z' }),
        session('ses_new', 'ws_a', {
          updatedAt: '2026-11-02T03:10:42.212Z',
          activityAt: '2026-11-02T03:10:42.212Z',
        }),
        session('ses_mid', 'ws_a', { updatedAt: closedAt, activityAt: '2026-10-31T10:48:21.839Z' }),
        session('ses_legacy', 'ws_a', { updatedAt: '2026-11-01T00:00:00.000Z' }),
      ],
    );
    expect(entry?.sessions.map((s) => s.id)).toEqual([
      'ses_new',
      'ses_legacy',
      'ses_mid',
      'ses_old',
    ]);
  });
});

describe('recentWorkspaces', () => {
  it('按项目里最近的会话活动排，没有会话的按项目的更新时间，最多 5 个', () => {
    const entries = groupSessions(
      ['ws_a', 'ws_b', 'ws_c', 'ws_d', 'ws_e', 'ws_f'].map((id, index) => ({
        ...workspace(id as `ws_${string}`),
        updatedAt: `2026-10-1${index}T00:00:00.000Z`,
      })),
      [session('ses_1', 'ws_a', { updatedAt: '2026-10-20T00:00:00.000Z' })],
    );
    expect(recentWorkspaces(entries).map((entry) => entry.workspace.id)).toEqual([
      'ws_a',
      'ws_f',
      'ws_e',
      'ws_d',
      'ws_c',
    ]);
  });
});

describe('session-review', () => {
  it('旧已读留在活跃，旧未读和新结果不会因阅读、重连或时间流逝而离开待处理', () => {
    const read = session('ses_read', 'ws_a', { activitySeq: 5, lastSeq: 8 });
    const result = session('ses_result', 'ws_a', { activitySeq: 7, lastSeq: 8 });
    markSeen(read);
    markUnread(result);
    initializeReviews([read, result]);
    const status = (s: Session) => taskStatus(s, sessionReviews.get());
    expect(status(read)).toBe('active');
    expect(status(result)).toBe('needsYou');
    markSeen(result);
    initializeReviews([result]);
    expect(status(result)).toBe('needsYou');
    const next = { ...read, lastSeq: 15, activitySeq: 14 };
    markSeen(next);
    expect(status(next)).toBe('needsYou');
    reviewSessions([result, next], true);
    expect(status({ ...result, lastSeq: 40 })).toBe('settled');
    expect(status({ ...result, state: 'running' })).toBe('running');
    expect(status({ ...result, lastSeq: 50, activitySeq: 49 })).toBe('needsYou');
    reviewSessions([next], false);
    expect(status(next)).toBe('active');
    expect(status(session('ses_new', 'ws_a', { lastSeq: 6 }))).toBe('needsYou');
  });

  it('运行、等审批、等回答和待决定不能收起', () => {
    for (const extra of [
      { state: 'running' },
      { state: 'cancelling' },
      { state: 'awaiting_approval' },
      { state: 'running', awaitingInput: true },
      { pendingApprovalCount: 1 },
      { pendingQuestionCount: 1 },
      { wrapUp: { turnId: 'trn_decide', recap: '', blocked: true } },
    ] as const)
      expect(canSettle(session('ses_busy', 'ws_a', extra))).toBe(false);
  });
});

describe('groupByStatus', () => {
  const day = 24 * 60 * 60 * 1000;
  const at = (daysAgo: number) => new Date(Date.parse(NOW) - daysAgo * day).toISOString();
  const ids = (rows: { session: Session }[]) => rows.map((row) => row.session.id);

  it('待处理、进行中、活跃不按时间过期；关闭了的不出现；组内按最近活动，跨工作区', () => {
    const groups = groupByStatus(
      groupSessions(
        [workspace('ws_a'), workspace('ws_b')],
        [
          session('ses_approve', 'ws_a', { state: 'awaiting_approval', updatedAt: at(0.2) }),
          session('ses_ask', 'ws_b', { state: 'running', awaitingInput: true, updatedAt: at(0.1) }),
          session('ses_failed', 'ws_a', {
            lastError: { category: 'unknown', message: 'x' },
            updatedAt: at(3),
          }),
          session('ses_run', 'ws_b', { state: 'running', updatedAt: at(0.3) }),
          session('ses_stop', 'ws_a', { state: 'cancelling', updatedAt: at(0.4) }),
          session('ses_done', 'ws_b', { updatedAt: at(1) }),
          session('ses_done2', 'ws_a', { updatedAt: at(6.9) }),
          session('ses_old', 'ws_a', { updatedAt: at(8) }),
          session('ses_closed', 'ws_b', { state: 'closed', updatedAt: at(0) }),
          session('ses_closed_ro', 'ws_b', {
            state: 'closed',
            readOnly: { reason: 'engine_session_not_found', message: 'x', since: NOW },
            updatedAt: at(0),
          }),
        ],
      ),
      {},
    );
    expect(ids(groups.needsYou)).toEqual(['ses_ask', 'ses_approve', 'ses_failed']);
    expect(ids(groups.running)).toEqual(['ses_run', 'ses_stop']);
    expect(ids(groups.active)).toEqual(['ses_done', 'ses_done2', 'ses_old']);
    expect(groups.needsYou[0]?.workspace.id).toBe('ws_b');
  });

  it('线程按里面最紧急的会话归组、按里面最近的活动排序；上级不在列表中时子会话单独成行', () => {
    const opened = (by: `ses_${string}`) => ({ openedBy: { sessionId: by } });
    const groups = groupByStatus(
      groupSessions(
        [workspace('ws_a')],
        [
          session('ses_parent', 'ws_a', { updatedAt: at(10) }),
          session('ses_child_run', 'ws_a', {
            state: 'running',
            updatedAt: at(0.5),
            ...opened('ses_parent'),
          }),
          session('ses_child_ask', 'ws_a', {
            state: 'awaiting_approval',
            updatedAt: at(0.1),
            ...opened('ses_parent'),
          }),
          session('ses_lead', 'ws_a', { updatedAt: at(9) }),
          session('ses_lead_child', 'ws_a', {
            state: 'running',
            updatedAt: at(0.2),
            ...opened('ses_lead'),
          }),
          session('ses_pinned_child', 'ws_a', { updatedAt: at(2), ...opened('ses_pinned') }),
          session('ses_stale', 'ws_a', { updatedAt: at(20) }),
          session('ses_stale_child', 'ws_a', { updatedAt: at(30), ...opened('ses_stale') }),
        ],
      ),
      {},
    );
    expect(groups.needsYou.map((row) => [row.session.id, row.children.map((c) => c.id)])).toEqual([
      ['ses_parent', ['ses_child_ask', 'ses_child_run']],
    ]);
    expect(ids(groups.running)).toEqual(['ses_lead']);
    expect(ids(groups.active)).toEqual(['ses_pinned_child', 'ses_stale']);
  });
});

describe('resolveRoute', () => {
  const ready: WorkbenchData = {
    status: 'ready',
    workspaces: groupSessions(
      [workspace('ws_a'), workspace('ws_b')],
      [session('ses_1', 'ws_a'), session('ses_2', 'ws_b')],
    ),
    providers: [],
  };

  it('数据没到之前不判未找到', () => {
    expect(resolveRoute({ status: 'loading' }, 'ws_a', 'ses_1')).toEqual({ kind: 'loading' });
    expect(resolveRoute({ status: 'error', error: 'boom' }, 'ws_a')).toEqual({
      kind: 'unavailable',
      error: 'boom',
    });
  });

  it('按 URL 找到会话或草稿', () => {
    expect(resolveRoute(ready, 'ws_a', 'ses_1')).toMatchObject({
      kind: 'session',
      session: { id: 'ses_1' },
    });
    expect(resolveRoute(ready, 'ws_b')).toMatchObject({
      kind: 'draft',
      entry: { workspace: { id: 'ws_b' } },
    });
  });

  it('工作区不存在时是未找到，不回落到第一个工作区', () => {
    expect(resolveRoute(ready, 'ws_gone', 'ses_1')).toEqual({
      kind: 'workspace-not-found',
      workspaceId: 'ws_gone',
    });
    expect(resolveRoute(ready, 'ws_gone')).toEqual({
      kind: 'workspace-not-found',
      workspaceId: 'ws_gone',
    });
  });

  it('会话属于别的工作区也是未找到，不改写 URL 里的工作区', () => {
    expect(resolveRoute(ready, 'ws_a', 'ses_2')).toMatchObject({
      kind: 'session-not-found',
      sessionId: 'ses_2',
      entry: { workspace: { id: 'ws_a' } },
    });
  });
});

describe('inOrder', () => {
  const entries: WorkspaceEntry[] = ['ws_a', 'ws_b', 'ws_c', 'ws_d'].map((id) => ({
    workspace: workspace(id as `ws_${string}`),
    sessions: [],
  }));
  const ids = (list: WorkspaceEntry[]) => list.map((entry) => entry.workspace.id);

  it('没有排过时顺序不变，且不是同一个数组', () => {
    expect(ids(inOrder(entries, []))).toEqual(['ws_a', 'ws_b', 'ws_c', 'ws_d']);
    expect(inOrder(entries, [])).not.toBe(entries);
  });

  it('列出的排在前面、按列出的先后，其余保持原来的顺序', () => {
    expect(ids(inOrder(entries, ['ws_c', 'ws_b']))).toEqual(['ws_c', 'ws_b', 'ws_a', 'ws_d']);
  });

  it('列出了但已经不在列表里的项目忽略', () => {
    expect(ids(inOrder(entries, ['ws_gone', 'ws_d']))).toEqual(['ws_d', 'ws_a', 'ws_b', 'ws_c']);
  });

  it('先按手动的顺序、再把置顶的提前：新添加的项目在最后', () => {
    const withNew = [...entries, { workspace: workspace('ws_new'), sessions: [] }];
    const ordered = inOrder(withNew, ['ws_d', 'ws_c', 'ws_b', 'ws_a']);
    expect(ids(inOrder(ordered, ['ws_b']))).toEqual(['ws_b', 'ws_d', 'ws_c', 'ws_a', 'ws_new']);
  });
});
