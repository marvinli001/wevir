-- 主键索引以 session_id 开头，供批读与会话级联删除共用。
CREATE TABLE work_group_summaries (
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  segment_key TEXT NOT NULL,
  summary TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, segment_key)
) STRICT, WITHOUT ROWID;

CREATE INDEX events_tool_call ON events (session_id, json_extract(payload, '$.toolCallId'), seq)
  WHERE type IN ('tool.started', 'tool.updated', 'tool.finished');
