-- 只记待送的回合，正文从该回合的事件重建。交付或主动消费后删除。
CREATE TABLE session_reports (
  id INTEGER PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  UNIQUE (child_id, turn_id)
) STRICT;
CREATE INDEX session_reports_parent ON session_reports (parent_id);

CREATE TRIGGER session_reports_archive AFTER UPDATE OF archived_at ON sessions
WHEN NEW.archived_at IS NOT NULL BEGIN
  DELETE FROM session_reports WHERE parent_id = NEW.id;
END;
