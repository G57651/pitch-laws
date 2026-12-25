ALTER TABLE users ADD COLUMN last_login_at TEXT;

UPDATE users
SET last_login_at = COALESCE(
  (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = users.id),
  created_at
)
WHERE last_login_at IS NULL;

CREATE INDEX IF NOT EXISTS users_last_login_idx
  ON users (last_login_at);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
