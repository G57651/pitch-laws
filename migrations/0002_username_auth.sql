ALTER TABLE users ADD COLUMN username TEXT;

UPDATE users
SET username = CASE
  WHEN instr(email, '@') > 0 THEN substr(email, 1, instr(email, '@') - 1)
  ELSE email
END
WHERE username IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique_idx
  ON users (username COLLATE NOCASE);
