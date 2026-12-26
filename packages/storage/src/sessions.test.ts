import { describe, expect, it } from 'vitest';
import { seedSession, session, T0, T1, T2, useTempStorage, workspace } from './test-utils.js';

describe('sessions', () => {
  const { storage } = useTempStorage();

  it('插入与读取，可选字段与 JSON 字段原样往返', () => {
    const s = storage();
    const full = seedSession(s, {
      reasoningEffort: 'high',
      title: '整理周报',
      state: 'running',
      activeTurn: { turnId: 'trn_01', startedAt: T1, clientMessageId: 'msg-1' },
      lastError: { category: 'provider', message: 'rate limited' },
      lastSeq: 7,
    });
    expect(s.sessions.get('ses_01')).toEqual(full);
    expect(s.sessions.get('ses_missing')).toBeUndefined();
  });

  it('按引擎会话 ID 查找', () => {
    const s = storage();
    const record = seedSession(s);
    expect(s.sessions.getByEngineSessionId('dsh', record.engineSessionId)).toEqual(record);
    expect(s.sessions.getByEngineSessionId('other', record.engineSessionId)).toBeUndefined();
  });

  it('(engine, engine_session_id) 唯一', () => {
    const s = storage();
    const record = seedSession(s);
    expect(() => s.sessions.insert({ ...record, id: 'ses_02' })).toThrow(
      /UNIQUE constraint failed: sessions\.engine, sessions\.engine_session_id/,
    );
    // 不同引擎种类可以有相同的会话 ID。
    s.sessions.insert({ ...record, id: 'ses_02', engine: 'other' });
  });

  it('id 唯一', () => {
    const s = storage();
    const record = seedSession(s);
    expect(() => s.sessions.insert({ ...record, engineSessionId: 'another' })).toThrow(
      /UNIQUE constraint failed: sessions\.id/,
    );
  });

  it('工作区必须存在', () => {
    expect(() => storage().sessions.insert(session({ workspaceId: 'ws_missing' }))).toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });

  it('更新缓存字段；null 清空 JSON 字段；未给的字段不变', () => {
    const s = storage();
    seedSession(s);
    const activeTurn = { turnId: 'trn_01', startedAt: T1 };
    expect(
      s.sessions.update('ses_01', { state: 'running', activeTurn, lastSeq: 3, updatedAt: T1 }),
    ).toBe(true);
    expect(s.sessions.get('ses_01')).toEqual(
      session({ state: 'running', activeTurn, lastSeq: 3, updatedAt: T1 }),
    );

    s.sessions.update('ses_01', {
      state: 'idle',
      activeTurn: null,
      title: '标题',
      titleSource: 'user',
      lastError: { category: 'unknown', message: 'x' },
    });
    expect(s.sessions.get('ses_01')).toEqual(
      session({
        title: '标题',
        titleSource: 'user',
        lastError: { category: 'unknown', message: 'x' },
        lastSeq: 3,
        updatedAt: T1,
      }),
    );
    expect(s.sessions.update('ses_missing', { state: 'idle' })).toBe(false);
    expect(() => s.sessions.update('ses_01', {})).toThrow(TypeError);
  });

  it('换模型与推理档位（0.9.0）：null 清掉推理档位', () => {
    const s = storage();
    seedSession(s);
    s.sessions.update('ses_01', { modelId: 'deepseek-v4-pro', reasoningEffort: 'high' });
    expect(s.sessions.get('ses_01')).toMatchObject({
      modelId: 'deepseek-v4-pro',
      reasoningEffort: 'high',
    });
    s.sessions.update('ses_01', { reasoningEffort: null });
    expect(s.sessions.get('ses_01')?.reasoningEffort).toBeUndefined();
  });

  it('快速模式（0029，0.148.0）：没写时省略；可由 session.configured 打开与清掉', () => {
    const s = storage();
    seedSession(s);
    expect(s.sessions.get('ses_01')?.fast).toBeUndefined();
    s.sessions.update('ses_01', { fast: true });
    expect(s.sessions.get('ses_01')?.fast).toBe(true);
    s.sessions.update('ses_01', { fast: null });
    expect(s.sessions.get('ses_01')?.fast).toBeUndefined();
  });

  it('权限模式（0.11.0）：没写时省略，表示 on_request；可由 session.configured 改', () => {
    const s = storage();
    seedSession(s);
    expect(s.sessions.get('ses_01')?.permissionMode).toBeUndefined();
    s.sessions.update('ses_01', { permissionMode: 'full_access' });
    expect(s.sessions.get('ses_01')?.permissionMode).toBe('full_access');
  });

  it('环境会话（0004）：环境、额外目录与 worktree 存取一致，普通会话没有', () => {
    const s = storage();
    seedSession(s);
    expect(s.sessions.get('ses_01')).not.toHaveProperty('environmentId');
    const worktrees = [{ workspaceId: 'ws_01', path: '/w/1-app', branch: 'wevir/abc' }];
    seedSession(s, {
      id: 'ses_02',
      engineSessionId: 'e2',
      environmentId: 'env_01',
      extraRoots: ['/home/u/api'],
      worktrees,
    });
    expect(s.sessions.get('ses_02')).toMatchObject({
      environmentId: 'env_01',
      extraRoots: ['/home/u/api'],
      worktrees,
    });
  });

  it('来源（0005）：从一项建议开出来的会话记下来源，普通会话没有', () => {
    const s = storage();
    seedSession(s);
    expect(s.sessions.get('ses_01')).not.toHaveProperty('origin');
    const origin = { kind: 'suggested_task' as const, sessionId: 'ses_01', taskId: 'tsk_01' };
    seedSession(s, { id: 'ses_02', engineSessionId: 'e2', origin });
    expect(s.sessions.get('ses_02')?.origin).toEqual(origin);
  });

  it('工具预设（0010）：存取一致；以前建的会话没有这一项', () => {
    const s = storage();
    seedSession(s);
    expect(s.sessions.get('ses_01')).not.toHaveProperty('toolPreset');
    const toolPreset = { id: 'core', groups: ['browser', 'lsp'] };
    seedSession(s, { id: 'ses_02', engineSessionId: 'e2', toolPreset });
    expect(s.sessions.get('ses_02')?.toolPreset).toEqual(toolPreset);
  });

  it('支线会话（0006）：来源与支线存取一致；默认不列出，也不算进挡移除的计数', () => {
    const s = storage();
    seedSession(s);
    const forkedFrom = { sessionId: 'ses_01', turnId: 'trn_01' };
    seedSession(s, { id: 'ses_02', engineSessionId: 'e2', forkedFrom, side: true });
    expect(s.sessions.get('ses_02')).toMatchObject({ forkedFrom, side: true });
    expect(s.sessions.get('ses_01')).not.toHaveProperty('side');
    expect(s.sessions.list().map((r) => r.id)).toEqual(['ses_01']);
    expect(
      s.sessions
        .list({ includeSide: true })
        .map((r) => r.id)
        .sort(),
    ).toEqual(['ses_01', 'ses_02']);
    expect(s.sessions.countOpenByWorkspace('ws_01')).toBe(1);
  });

  it('批量取各家与逐个取一致：保留顺序、递归支线与子会话，普通分支单列', () => {
    const s = storage();
    const main = seedSession(s);
    const forkedFrom = { sessionId: main.id };
    const branch = seedSession(s, { id: 'branch', engineSessionId: 'b', forkedFrom });
    const side = seedSession(s, { id: 'side', engineSessionId: 's', forkedFrom, side: true });
    const child = seedSession(s, { id: 'child', engineSessionId: 'c', parentSessionId: main.id });
    const nested = seedSession(s, { id: 'nested', engineSessionId: 'n', parentSessionId: side.id });
    const roots = [branch, main];
    const families = s.sessions.families(roots);
    expect(families).toEqual([[branch], [main, child, side, nested]]);
    expect(families).toEqual(roots.map(({ id }) => s.sessions.family(id)));
  });

  it('归档（0009）：默认不列已归档的，only 只列它们，include 都列；可取消归档', () => {
    const s = storage();
    seedSession(s);
    seedSession(s, { id: 'ses_02', engineSessionId: 'e2', state: 'closed' });
    expect(s.sessions.setArchived('ses_02', T2)).toBe(true);
    expect(s.sessions.get('ses_02')?.archivedAt).toBe(T2);
    expect(s.sessions.get('ses_01')).not.toHaveProperty('archivedAt');
    expect(s.sessions.list().map((r) => r.id)).toEqual(['ses_01']);
    expect(s.sessions.list({ archived: 'only' }).map((r) => r.id)).toEqual(['ses_02']);
    expect(
      s.sessions
        .list({ archived: 'include' })
        .map((r) => r.id)
        .sort(),
    ).toEqual(['ses_01', 'ses_02']);
    expect(s.sessions.setArchived('ses_02', undefined)).toBe(true);
    expect(s.sessions.get('ses_02')).not.toHaveProperty('archivedAt');
    expect(s.sessions.setArchived('ses_missing', T2)).toBe(false);
  });

  it('换目录（0.81.0）：改 cwd 与 worktrees，空数组清掉', () => {
    const s = storage();
    seedSession(s);
    const worktrees = [{ workspaceId: 'ws_01', path: '/wt/1-app', branch: 'wevir/a' }];
    expect(s.sessions.setLocation('ses_01', { cwd: '/wt/1-app', worktrees })).toBe(true);
    expect(s.sessions.get('ses_01')).toMatchObject({ cwd: '/wt/1-app', worktrees });
    expect(s.sessions.setLocation('ses_01', { cwd: '/app', worktrees: [] })).toBe(true);
    expect(s.sessions.get('ses_01')?.cwd).toBe('/app');
    expect(s.sessions.get('ses_01')).not.toHaveProperty('worktrees');
    expect(s.sessions.setLocation('ses_missing', { cwd: '/x', worktrees: [] })).toBe(false);
  });

  it('环境（0004）：增删改查，按创建时间', () => {
    const s = storage();
    const record = {
      id: 'env_01',
      name: '前后端',
      location: { kind: 'local' },
      folders: [{ workspaceId: 'ws_01', worktree: 'new' }],
      createdAt: T0,
      updatedAt: T0,
    };
    s.environments.insert(record);
    s.environments.insert({ ...record, id: 'env_02', createdAt: '2026-10-13T00:00:01.000Z' });
    expect(s.environments.list().map((e) => e.id)).toEqual(['env_01', 'env_02']);
    expect(
      s.environments.update({ ...record, name: '改名', updatedAt: '2026-10-14T00:00:00.000Z' }),
    ).toBe(true);
    expect(s.environments.get('env_01')).toMatchObject({ name: '改名', createdAt: T0 });
    expect(s.environments.remove('env_01')).toBe(true);
    expect(s.environments.get('env_01')).toBeUndefined();
    expect(s.environments.update(record)).toBe(false);
  });

  it('列表按更新时间倒序，默认隐藏已移除工作区的会话，可按工作区过滤', () => {
    const s = storage();
    s.workspaces.insert(workspace({ id: 'ws_a', rootPath: '/a' }));
    s.workspaces.insert(workspace({ id: 'ws_b', rootPath: '/b' }));
    seedSession(s, { id: 'ses_1', workspaceId: 'ws_a', engineSessionId: 'e1', updatedAt: T0 });
    seedSession(s, { id: 'ses_2', workspaceId: 'ws_a', engineSessionId: 'e2', updatedAt: T2 });
    seedSession(s, { id: 'ses_3', workspaceId: 'ws_b', engineSessionId: 'e3', updatedAt: T1 });

    const ids = (options?: Parameters<typeof s.sessions.list>[0]) =>
      s.sessions.list(options).map((x) => x.id);
    expect(ids()).toEqual(['ses_2', 'ses_3', 'ses_1']);
    expect(ids({ workspaceId: 'ws_a' })).toEqual(['ses_2', 'ses_1']);

    s.workspaces.markRemoved('ws_a', T2);
    expect(ids()).toEqual(['ses_3']);
    expect(ids({ workspaceId: 'ws_a' })).toEqual([]);
    expect(ids({ includeRemovedWorkspaces: true })).toEqual(['ses_2', 'ses_3', 'ses_1']);
  });

  it('子会话（R4）：父子关系原样往返；默认列表不含子会话，按 parentSessionId 列出，includeChildren 全列', () => {
    const s = storage();
    seedSession(s, { id: 'ses_p', engineSessionId: 'e-parent', updatedAt: T0 });
    const child = seedSession(s, {
      id: 'ses_c',
      engineSessionId: 'e-child',
      parentSessionId: 'ses_p',
      parentToolCallId: 'call_spawn_1',
      updatedAt: T2,
    });
    seedSession(s, { id: 'ses_q', engineSessionId: 'e-other', updatedAt: T1 });
    expect(s.sessions.get('ses_c')).toEqual(child);
    expect(s.sessions.get('ses_p')?.parentSessionId).toBeUndefined();

    const ids = (options?: Parameters<typeof s.sessions.list>[0]) =>
      s.sessions.list(options).map((x) => x.id);
    expect(ids()).toEqual(['ses_q', 'ses_p']);
    expect(ids({ parentSessionId: 'ses_p' })).toEqual(['ses_c']);
    expect(ids({ parentSessionId: 'ses_q' })).toEqual([]);
    expect(ids({ includeChildren: true })).toEqual(['ses_c', 'ses_q', 'ses_p']);
    // 子会话不算挡住工作区移除与 Provider 删除的未关闭会话。
    expect(s.sessions.countOpenByWorkspace('ws_01')).toBe(2);
    expect(s.sessions.countOpenByProvider('deepseek-official')).toBe(2);
    // 父会话必须存在。
    expect(() =>
      s.sessions.insert(
        session({ id: 'ses_x', engineSessionId: 'e-x', parentSessionId: 'ses_no' }),
      ),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });

  it('统计未关闭的会话', () => {
    const s = storage();
    seedSession(s, { id: 'ses_1', engineSessionId: 'e1', state: 'idle' });
    seedSession(s, { id: 'ses_2', engineSessionId: 'e2', state: 'closed' });
    seedSession(s, { id: 'ses_3', engineSessionId: 'e3', state: 'error', providerId: 'other' });
    expect(s.sessions.countOpenByWorkspace('ws_01')).toBe(2);
    expect(s.sessions.countOpenByWorkspace('ws_missing')).toBe(0);
    expect(s.sessions.countOpenByProvider('deepseek-official')).toBe(1);
    expect(s.sessions.countOpenByProvider('other')).toBe(1);
  });
});
