import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../functions/api/[[path]].ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_PASSWORD = 'admin-secret-123';
const MEMBER_PASSWORD = 'secret123';

class Statement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (!row) return null;
    return column === undefined ? row : (row[column] ?? null);
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params), success: true };
  }

  async run() {
    this.db.prepare(this.sql).run(...this.params);
    return { success: true, results: [] };
  }
}

class D1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec('PRAGMA foreign_keys = ON');
    const migrations = path.join(root, 'migrations');
    for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      this.db.exec(readFileSync(path.join(migrations, file), 'utf8'));
    }
  }

  prepare(sql) {
    return new Statement(this.db, sql);
  }

  async batch(statements) {
    const results = [];
    this.db.exec('BEGIN');
    try {
      for (const statement of statements) results.push(await statement.run());
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return results;
  }

  get(sql, ...params) {
    return this.db.prepare(sql).get(...params);
  }

  run(sql, ...params) {
    this.db.prepare(sql).run(...params);
  }
}

function makeEnv() {
  return { DB: new D1(), ADMIN_USERNAME: 'admin', ADMIN_PASSWORD };
}

async function api(env, pathname, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const request = new Request(`https://lwas.test${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return onRequest({ request, env });
}

function cookieFrom(response) {
  return (response.headers.get('set-cookie') ?? '').split(';')[0];
}

async function register(env, username) {
  const response = await api(env, '/api/auth/register', {
    method: 'POST',
    body: { username, password: MEMBER_PASSWORD },
  });
  assert.equal(response.status, 201);
  return { user: (await response.json()).user, cookie: cookieFrom(response) };
}

async function adminCookie(env) {
  const response = await api(env, '/api/auth/admin/login', {
    method: 'POST',
    body: { username: 'admin', password: ADMIN_PASSWORD },
  });
  assert.equal(response.status, 200);
  return cookieFrom(response);
}

test('members can post discussions, reply, like and report; admins can moderate them', async () => {
  const env = makeEnv();
  const alice = await register(env, 'alice');
  const bob = await register(env, 'bob');

  const created = await api(env, '/api/threads', {
    method: 'POST',
    cookie: alice.cookie,
    body: { title: '越位判罚疑问', body: '传球瞬间处于越位位置，但没有触球，怎么判？', lawMode: '11', chapterSlug: 'offside', tags: ['越位'] },
  });
  assert.equal(created.status, 201);
  const thread = (await created.json()).thread;

  const feed = await api(env, '/api/threads?mode=11&chapter=offside&tag=' + encodeURIComponent('越位'));
  assert.equal(feed.status, 200);
  assert.ok((await feed.json()).threads.some((item) => item.id === thread.id));

  const replied = await api(env, `/api/threads/${thread.id}/comments`, {
    method: 'POST',
    cookie: bob.cookie,
    body: { body: '看是否干扰对手或获得利益。' },
  });
  assert.equal(replied.status, 201);
  const comment = (await replied.json()).comment;

  const like = await api(env, '/api/reactions/toggle', {
    method: 'POST',
    cookie: bob.cookie,
    body: { targetType: 'thread', targetId: thread.id },
  });
  assert.equal(like.status, 200);
  assert.deepEqual(await like.json(), { liked: true, count: 1 });
  const unlike = await api(env, '/api/reactions/toggle', {
    method: 'POST',
    cookie: bob.cookie,
    body: { targetType: 'thread', targetId: thread.id },
  });
  assert.deepEqual(await unlike.json(), { liked: false, count: 0 });

  const reported = await api(env, '/api/reports', {
    method: 'POST',
    cookie: bob.cookie,
    body: { targetType: 'comment', targetId: comment.id, reason: '广告或垃圾信息', detail: '' },
  });
  assert.equal(reported.status, 201);

  const forbidden = await api(env, '/api/admin/users', { cookie: bob.cookie });
  assert.equal(forbidden.status, 403);

  const admin = await adminCookie(env);
  const overview = await api(env, '/api/admin/overview', { cookie: admin });
  assert.equal(overview.status, 200);
  const data = (await overview.json()).overview;
  assert.ok(data.reports.some((item) => item.targetId === comment.id && item.status === 'open'));

  const hidden = await api(env, `/api/threads/${thread.id}/status`, {
    method: 'PATCH',
    cookie: admin,
    body: { status: 'hidden' },
  });
  assert.equal(hidden.status, 200);
  const publicFeed = await api(env, '/api/threads');
  assert.ok(!(await publicFeed.json()).threads.some((item) => item.id === thread.id));
  const adminFeed = await api(env, '/api/threads?includeHidden=1', { cookie: admin });
  assert.ok((await adminFeed.json()).threads.some((item) => item.id === thread.id));

  const resolved = await api(env, `/api/reports/${data.reports.find((item) => item.targetId === comment.id).id}`, {
    method: 'PATCH',
    cookie: admin,
    body: { status: 'resolved' },
  });
  assert.equal(resolved.status, 200);
});

test('members manage only their own notes and cannot edit chapters', async () => {
  const env = makeEnv();
  const alice = await register(env, 'alice');
  const bob = await register(env, 'bob');
  const admin = await adminCookie(env);

  const noteResponse = await api(env, '/api/notes', {
    method: 'POST',
    cookie: alice.cookie,
    body: { title: '越位笔记', body: '干扰对手的判断要点。', visibility: 'public', tags: ['越位'] },
  });
  assert.equal(noteResponse.status, 201);
  const note = (await noteResponse.json()).note;

  const publicNotes = await api(env, '/api/notes/public');
  assert.ok((await publicNotes.json()).notes.some((item) => item.id === note.id));
  const hijack = await api(env, `/api/notes/${note.id}`, {
    method: 'PATCH',
    cookie: bob.cookie,
    body: { title: '篡改' },
  });
  assert.equal(hijack.status, 403);

  const body = '## 越位位置 {#ov-1}\n\n后台修订后的正文内容。';
  const denied = await api(env, '/api/admin/chapters/11/offside', {
    method: 'PATCH',
    cookie: bob.cookie,
    body: { body },
  });
  assert.equal(denied.status, 403);
  const saved = await api(env, '/api/admin/chapters/11/offside', {
    method: 'PATCH',
    cookie: admin,
    body: { body },
  });
  assert.equal(saved.status, 201);
  const fetched = await api(env, '/api/chapters/11/offside');
  assert.equal((await fetched.json()).chapter.body, body);
  const removed = await api(env, '/api/admin/chapters/11/offside', { method: 'DELETE', cookie: admin });
  assert.equal(removed.status, 200);
  const after = await api(env, '/api/chapters/11/offside');
  assert.equal((await after.json()).chapter, null);
});

test('deleting an account removes its content and signs it out permanently', async () => {
  const env = makeEnv();
  const alice = await register(env, 'alice');
  const bob = await register(env, 'bob');

  const threadResponse = await api(env, '/api/threads', {
    method: 'POST',
    cookie: alice.cookie,
    body: { title: '待删除讨论', body: '这条讨论将被随账号删除。' },
  });
  const thread = (await threadResponse.json()).thread;
  const commentResponse = await api(env, `/api/threads/${thread.id}/comments`, {
    method: 'POST',
    cookie: bob.cookie,
    body: { body: '别人的回复也应随帖子一起清理。' },
  });
  const comment = (await commentResponse.json()).comment;
  await api(env, '/api/reactions/toggle', {
    method: 'POST',
    cookie: bob.cookie,
    body: { targetType: 'comment', targetId: comment.id },
  });

  const wrongName = await api(env, '/api/account/delete', {
    method: 'POST',
    cookie: alice.cookie,
    body: { confirmation: 'bob', password: MEMBER_PASSWORD },
  });
  assert.equal(wrongName.status, 400);
  const deleted = await api(env, '/api/account/delete', {
    method: 'POST',
    cookie: alice.cookie,
    body: { confirmation: 'alice', password: MEMBER_PASSWORD },
  });
  assert.equal(deleted.status, 200);

  const threadRow = env.DB.get('SELECT id FROM threads WHERE id = ?', thread.id);
  const commentRow = env.DB.get('SELECT id FROM comments WHERE id = ?', comment.id);
  const userRow = env.DB.get('SELECT id FROM users WHERE id = ?', alice.user.id);
  assert.equal(threadRow, undefined);
  assert.equal(commentRow, undefined);
  assert.equal(userRow, undefined);

  const me = await api(env, '/api/auth/me', { cookie: alice.cookie });
  assert.equal((await me.json()).user, null);
  const login = await api(env, '/api/auth/login', {
    method: 'POST',
    body: { username: 'alice', password: MEMBER_PASSWORD },
  });
  assert.equal(login.status, 401);
});
