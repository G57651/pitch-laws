-- 登录用户保存的 3D 战术演示场景。
CREATE TABLE IF NOT EXISTS tactic_scenarios (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  mode TEXT NOT NULL CHECK (mode IN ('11', 'futsal')),
  data TEXT NOT NULL CHECK (length(data) BETWEEN 2 AND 200000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS tactic_scenarios_user_idx
  ON tactic_scenarios (user_id, updated_at DESC);
