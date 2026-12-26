import { expect, it } from 'vitest';
import { seedSession, useTempStorage } from './test-utils.js';

const { storage } = useTempStorage();
it('批读按会话隔离，覆盖和清理不改事件，删除会话级联清除', () => {
  const db = storage();
  const a = seedSession(db).id;
  const b = seedSession(db, { id: 'ses_02', engineSessionId: 'engine-2' }).id;
  const cache = db.workGroupSummaries;
  cache.put(a, 'x', 'old');
  cache.put(a, 'x', 'new');
  cache.put(a, 'y', 'more');
  cache.put(b, 'x', 'other');
  expect(cache.getMany(a, ['x', 'y', 'z'])).toEqual({ x: 'new', y: 'more' });
  expect(cache.getMany(a, [])).toEqual({});
  expect(db.events.lastSeq(a)).toBe(0);
  cache.deleteBySession(a);
  expect(cache.getMany(a, ['x', 'y'])).toEqual({});
  expect(cache.getMany(b, ['x'])).toEqual({ x: 'other' });
  db.sessions.remove([b]);
  expect(cache.getMany(b, ['x'])).toEqual({});
});
