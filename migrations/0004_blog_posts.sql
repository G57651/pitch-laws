CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 140),
  summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 300),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 40000),
  cover_image TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS posts_status_idx ON posts (status, pinned DESC, published_at DESC);
CREATE INDEX IF NOT EXISTS posts_author_idx ON posts (author_id, updated_at DESC);
