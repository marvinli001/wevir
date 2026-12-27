import type { SqliteDatabase } from './driver.js';
import { text } from './rows.js';

export function createSessionReportRepository(db: SqliteDatabase) {
  const add = db.prepare(`INSERT INTO session_reports (parent_id, child_id, turn_id, outcome)
    SELECT id, ?, ?, ? FROM sessions WHERE id = ? AND archived_at IS NULL`);
  const list = db.prepare('SELECT * FROM session_reports ORDER BY id');
  const remove = db.prepare(`DELETE FROM session_reports WHERE parent_id = ?
    AND child_id || ':' || turn_id IN (SELECT value FROM json_each(?))`);
  return {
    add(parentId: string, childId: string, turnId: string, outcome: string) {
      add.run(childId, turnId, outcome, parentId);
    },
    list() {
      return list.all().map((row) => ({
        parentId: text(row, 'parent_id'),
        childId: text(row, 'child_id'),
        turnId: text(row, 'turn_id'),
        outcome: text(row, 'outcome'),
      }));
    },
    remove(parentId: string, keys: readonly string[]) {
      remove.run(parentId, JSON.stringify(keys));
    },
  };
}
