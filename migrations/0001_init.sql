PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 2 AND 24),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 200),
  avatar_seed TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 30000),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  tags TEXT NOT NULL DEFAULT '[]',
  law_mode TEXT CHECK (law_mode IS NULL OR law_mode IN ('11', 'futsal')),
  chapter_slug TEXT,
  section_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (law_mode IS NOT NULL OR (chapter_slug IS NULL AND section_id IS NULL)),
  CHECK (chapter_slug IS NOT NULL OR section_id IS NULL)
);

CREATE INDEX IF NOT EXISTS notes_public_idx ON notes (visibility, updated_at DESC);
CREATE INDEX IF NOT EXISTS notes_user_idx ON notes (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 120),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  law_mode TEXT CHECK (law_mode IS NULL OR law_mode IN ('11', 'futsal')),
  chapter_slug TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden')),
  reply_count INTEGER NOT NULL DEFAULT 0 CHECK (reply_count >= 0),
  like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
  last_activity_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((law_mode IS NULL AND chapter_slug IS NULL) OR law_mode IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS threads_activity_idx ON threads (status, last_activity_at DESC);
CREATE INDEX IF NOT EXISTS threads_new_idx ON threads (status, created_at DESC);
CREATE INDEX IF NOT EXISTS threads_chapter_idx ON threads (law_mode, chapter_slug);
CREATE INDEX IF NOT EXISTS threads_user_idx ON threads (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden')),
  like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS comments_thread_idx ON comments (thread_id, created_at ASC);
CREATE INDEX IF NOT EXISTS comments_user_idx ON comments (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('thread', 'comment')),
  target_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'like' CHECK (kind IN ('like')),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, target_type, target_id, kind)
);

CREATE INDEX IF NOT EXISTS reactions_target_idx ON reactions (target_type, target_id);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('thread', 'comment')),
  target_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 40),
  detail TEXT NOT NULL DEFAULT '' CHECK (length(detail) <= 500),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  UNIQUE (reporter_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS reports_status_idx ON reports (status, created_at DESC);

CREATE TRIGGER IF NOT EXISTS comments_after_insert
AFTER INSERT ON comments
BEGIN
  UPDATE threads
  SET reply_count = (
        SELECT COUNT(*) FROM comments c
        WHERE c.thread_id = NEW.thread_id AND c.status = 'visible'
      ),
      last_activity_at = MAX(last_activity_at, NEW.created_at)
  WHERE id = NEW.thread_id;
END;

CREATE TRIGGER IF NOT EXISTS comments_after_status
AFTER UPDATE OF status ON comments
BEGIN
  UPDATE threads
  SET reply_count = (
        SELECT COUNT(*) FROM comments c
        WHERE c.thread_id = NEW.thread_id AND c.status = 'visible'
      )
  WHERE id = NEW.thread_id;
END;

CREATE TRIGGER IF NOT EXISTS comments_after_delete
AFTER DELETE ON comments
BEGIN
  UPDATE threads
  SET reply_count = (
        SELECT COUNT(*) FROM comments c
        WHERE c.thread_id = OLD.thread_id AND c.status = 'visible'
      )
  WHERE id = OLD.thread_id;
END;

CREATE TRIGGER IF NOT EXISTS reactions_after_insert
AFTER INSERT ON reactions
BEGIN
  UPDATE threads
  SET like_count = (
        SELECT COUNT(*) FROM reactions r
        WHERE r.target_type = 'thread' AND r.target_id = NEW.target_id AND r.kind = 'like'
      )
  WHERE NEW.target_type = 'thread' AND id = NEW.target_id;

  UPDATE comments
  SET like_count = (
        SELECT COUNT(*) FROM reactions r
        WHERE r.target_type = 'comment' AND r.target_id = NEW.target_id AND r.kind = 'like'
      )
  WHERE NEW.target_type = 'comment' AND id = NEW.target_id;
END;

CREATE TRIGGER IF NOT EXISTS reactions_after_delete
AFTER DELETE ON reactions
BEGIN
  UPDATE threads
  SET like_count = (
        SELECT COUNT(*) FROM reactions r
        WHERE r.target_type = 'thread' AND r.target_id = OLD.target_id AND r.kind = 'like'
      )
  WHERE OLD.target_type = 'thread' AND id = OLD.target_id;

  UPDATE comments
  SET like_count = (
        SELECT COUNT(*) FROM reactions r
        WHERE r.target_type = 'comment' AND r.target_id = OLD.target_id AND r.kind = 'like'
      )
  WHERE OLD.target_type = 'comment' AND id = OLD.target_id;
END;
