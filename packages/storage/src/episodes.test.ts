import { describe, expect, it } from 'vitest';
import type { EpisodeRecord } from './episodes.js';
import { seedSession, T0, useTempStorage } from './test-utils.js';

describe('episode selection for new sessions', () => {
  const { storage } = useTempStorage();

  function put(id: string, extra: Partial<EpisodeRecord> = {}) {
    storage().episodes.put({
      id: `ep_${id}`,
      sessionId: id,
      rootSessionId: id,
      workspaceId: 'ws_01',
      schemaVersion: 1,
      throughSeq: 1,
      digest: '{"open":[]}',
      overrides: '{}',
      pinned: false,
      excluded: false,
      revision: id,
      createdAt: T0,
      updatedAt: T0,
      ...extra,
    });
  }

  it('filters before limiting, prefers user-edited open work, and counts recent pins once', () => {
    const db = storage();
    seedSession(db);
    seedSession(db, { id: 'other', workspaceId: 'ws_02', engineSessionId: 'other' });
    put('a', { pinned: true });
    put('b', { overrides: '{"open":[{}]}' });
    put('c', { digest: '{"open":[{}]}' });
    put('d', { pinned: true, digest: '{"open":[{}]}' });
    put('e', { digest: '{"open":[{}]}', overrides: '{"open":[]}' });
    put('f');
    put('g', { excluded: true, pinned: true });
    put('h', { deletedAt: T0, pinned: true });
    put('other', { workspaceId: 'ws_02', pinned: true });
    expect(db.episodes.contextIds('ws_01', 4)).toEqual(['ep_d', 'ep_a', 'ep_c', 'ep_b', 'ep_f']);
    expect(db.episodes.contextIds('ws_02', 4)).toEqual(['ep_other']);
  });

  it('selects idle stale sessions in workspace order using actual event positions', () => {
    const db = storage();
    for (const id of ['older', 'recent', 'current', 'stale', 'archived']) {
      seedSession(db, { id, engineSessionId: id, lastSeq: id === 'current' ? 2 : 0 });
    }
    db.sessions.setArchived('archived', T0);
    seedSession(db, { id: 'side', engineSessionId: 'side', side: true });
    seedSession(db, { id: 'other', engineSessionId: 'other', workspaceId: 'ws_02' });
    seedSession(db, {
      id: 'active',
      engineSessionId: 'active',
      activeTurn: { turnId: 'trn_1', startedAt: T0 },
    });
    seedSession(db, {
      id: 'auto',
      engineSessionId: 'auto',
      origin: { kind: 'automation', automationId: 'aut_1', runId: 'arn_1' },
    });
    put('current');
    put('stale');
    for (const seq of [1, 2])
      db.events.insert({
        sessionId: 'stale',
        seq,
        type: 'session.created',
        source: 'host',
        ts: T0,
        payload: {},
      });
    expect(db.episodes.catchUpCandidates('ws_01', 4)).toEqual([
      'stale',
      'recent',
      'older',
      'archived',
    ]);
    expect(db.episodes.catchUpCandidates('ws_01', 2)).toEqual(['stale', 'recent']);
    db.workspaces.markRemoved('ws_01', T0);
    expect(db.episodes.catchUpCandidates('ws_01', 5)).toEqual([]);
  });
});

describe('episode source deletion', () => {
  const { storage } = useTempStorage();

  it('atomically deletes ordinary records, tombstones, and cached bodies while retaining pins', () => {
    const db = storage();
    for (const id of ['ordinary', 'tombstone', 'pinned', 'unrelated']) {
      const session = seedSession(db, { id: `ses_${id}`, engineSessionId: id });
      const record: EpisodeRecord = {
        id: `ep_${id}`,
        sessionId: session.id,
        workspaceId: session.workspaceId,
        rootSessionId: session.id,
        schemaVersion: 1,
        throughSeq: 0,
        digest: '{}',
        overrides: '{"title":"User edit"}',
        pinned: id === 'pinned',
        excluded: false,
        revision: id,
        createdAt: T0,
        updatedAt: T0,
        ...(id === 'tombstone' && { deletedAt: T0 }),
      };
      db.episodes.put(record);
    }
    const pinned = db.episodes.get('ep_pinned');
    const unrelated = db.episodes.get('ep_unrelated');
    db.contextIndex.sync(
      'ws_01',
      ['ordinary', 'pinned', 'unrelated'].map((id) => ({
        ref: `ep:ep_${id}#open`,
        kind: 'episode',
        workspaceId: 'ws_01',
        title: id,
        body: `Cached ${id}`,
        revision: id,
        updatedAt: T0,
        state: 'active',
        paths: [],
      })),
    );
    const ids = ['ses_ordinary', 'ses_tombstone', 'ses_pinned'];
    expect(() =>
      db.transaction(() => {
        db.sessions.remove(ids);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(db.episodes.get('ep_ordinary')).toBeDefined();
    expect(db.episodes.get('ep_tombstone')).toBeDefined();
    expect(db.db.prepare('SELECT body FROM context_docs').all()).toHaveLength(3);

    db.transaction(() => db.sessions.remove(ids));
    expect(db.episodes.get('ep_ordinary')).toBeUndefined();
    expect(db.episodes.get('ep_tombstone')).toBeUndefined();
    expect(db.episodes.get('ep_pinned')).toEqual(pinned);
    expect(db.episodes.get('ep_unrelated')).toEqual(unrelated);
    expect(db.db.prepare('SELECT body FROM context_docs').all()).toEqual([
      { body: 'Cached unrelated' },
    ]);
  });
});
