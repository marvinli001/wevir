import type { SqliteDatabase } from './driver.js';
import { text } from './rows.js';

export function createWorkGroupSummaryRepository(db: SqliteDatabase) {
  const read = db.prepare(`SELECT segment_key, summary FROM work_group_summaries
    WHERE session_id = ? AND segment_key IN (SELECT value FROM json_each(?))`);
  const put =
    db.prepare(`INSERT INTO work_group_summaries (session_id, segment_key, summary, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (session_id, segment_key)
    DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at`);
  const remove = db.prepare('DELETE FROM work_group_summaries WHERE session_id = ?');
  return {
    getMany(sessionId: string, keys: readonly string[]): Record<string, string> {
      return Object.fromEntries(
        read
          .all(sessionId, JSON.stringify(keys))
          .map((row) => [text(row, 'segment_key'), text(row, 'summary')]),
      );
    },
    put(sessionId: string, segmentKey: string, summary: string) {
      put.run(sessionId, segmentKey, summary, new Date().toISOString());
    },
    deleteBySession(sessionId: string) {
      remove.run(sessionId);
    },
  };
}
