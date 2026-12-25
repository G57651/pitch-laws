-- 规则章节内容覆盖：管理员在后台编辑章节正文（Markdown）后，
-- 章节页加载时按 mode+slug 合并展示；删除覆盖后恢复构建时内容。
CREATE TABLE IF NOT EXISTS chapters (
  mode TEXT NOT NULL CHECK (mode IN ('11', 'futsal')),
  slug TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) >= 1),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (mode, slug)
);
