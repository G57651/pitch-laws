import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../functions/api/[[path]].ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

  exec(sql) {
    this.db.exec(sql);
  }

  get(sql, ...params) {
    return this.db.prepare(sql).get(...params);
  }

  run(sql, ...params) {
    this.db.prepare(sql).run(...params);
  }
}

function makeEnv(overrides = {}) {
  return {
    DB: new D1(),
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'admin-secret-123',
    ...overrides,
  };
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

async function register(env, username, password = 'secret123') {
  const response = await api(env, '/api/auth/register', {
    method: 'POST',
    body: { username, password },
  });
  assert.equal(response.status, 201);
  return (await response.json()).user;
}

test('a member returning after a long absence can still sign in and keeps the account', async () => {
  const env = makeEnv();
  const user = await register(env, 'returning');
  env.DB.run(`UPDATE users SET last_login_at = datetime('now', '-120 days') WHERE id = ?`, user.id);
  env.DB.run(`UPDATE app_meta SET value = datetime('now', '-2 days') WHERE key = 'inactive_cleanup_at'`);

  const login = await api(env, '/api/auth/login', {
    method: 'POST',
    body: { username: 'returning', password: 'secret123' },
  });
  assert.equal(login.status, 200);

  const me = await api(env, '/api/auth/me', { cookie: cookieFrom(login) });
  assert.equal((await me.json()).user?.username, 'returning');
  assert.ok(env.DB.get('SELECT id FROM users WHERE id = ?', user.id));
});

test('ACCOUNT_RETENTION_DAYS governs session expiry and admin inactive classification', async () => {
  const env = makeEnv({ ACCOUNT_RETENTION_DAYS: '30' });
  const user = await register(env, 'dormant');
  const registeredCookie = cookieFrom(
    await api(env, '/api/auth/login', {
      method: 'POST',
      body: { username: 'dormant', password: 'secret123' },
    }),
  );
  env.DB.run(`UPDATE users SET last_login_at = datetime('now', '-45 days') WHERE id = ?`, user.id);

  const me = await api(env, '/api/auth/me', { cookie: registeredCookie });
  assert.equal((await me.json()).user, null);

  const adminLogin = await api(env, '/api/auth/admin/login', {
    method: 'POST',
    body: { username: 'admin', password: 'admin-secret-123' },
  });
  assert.equal(adminLogin.status, 200);
  const listing = await api(env, '/api/admin/users?inactive=1', { cookie: cookieFrom(adminLogin) });
  const data = await listing.json();
  assert.equal(data.inactiveDays, 30);
  const age = Date.now() - Date.parse(data.cutoff);
  assert.ok(Math.abs(age - 30 * 24 * 60 * 60 * 1000) < 5 * 60 * 1000);
  assert.ok(data.users.some((item) => item.id === user.id));
});

test('signed-in members can create, list, update and delete their own tactic scenarios', async () => {
  const env = makeEnv();
  await register(env, 'coach');
  const login = await api(env, '/api/auth/login', {
    method: 'POST',
    body: { username: 'coach', password: 'secret123' },
  });
  const cookie = cookieFrom(login);
  const scenario = {
    schemaVersion: 1,
    title: '越位瞬间复盘',
    note: '观察进攻球员前插的时机',
    mode: '11',
    duration: 8,
    actors: [
      {
        id: 'sample-attack-9',
        kind: 'player',
        team: 'attack',
        number: 9,
        waypoints: [
          { t: 0, x: -10, y: 0 },
          { t: 4, x: 8, y: 2 },
        ],
      },
      {
        id: 'sample-defense-1',
        kind: 'player',
        team: 'defense',
        number: 1,
        isGoalkeeper: true,
        waypoints: [{ t: 0, x: 44, y: 0 }],
      },
      {
        id: 'sample-ball',
        kind: 'ball',
        team: 'ball',
        number: 0,
        waypoints: [{ t: 0, x: -10, y: 0 }],
      },
    ],
  };

  const created = await api(env, '/api/tactic-scenarios', {
    method: 'POST',
    body: { scenario },
    cookie,
  });
  assert.equal(created.status, 201);
  const createdScenario = (await created.json()).scenario;
  assert.ok(createdScenario.id);
  assert.equal(createdScenario.title, '越位瞬间复盘');
  assert.equal(createdScenario.actors.find((actor) => actor.id === 'sample-attack-9').isGoalkeeper, false, '旧客户端不带字段时默认非门将');
  assert.equal(createdScenario.actors.find((actor) => actor.id === 'sample-defense-1').isGoalkeeper, true, '云端规范化保留门将标记');

  const listed = await api(env, '/api/tactic-scenarios/mine', { cookie });
  assert.equal(listed.status, 200);
  const list = await listed.json();
  assert.equal(list.scenarios.length, 1);
  assert.equal(list.scenarios[0].actors.length, 3);
  assert.equal(list.scenarios[0].actors.find((actor) => actor.id === 'sample-defense-1').isGoalkeeper, true);

  const updated = await api(env, `/api/tactic-scenarios/${createdScenario.id}`, {
    method: 'PATCH',
    cookie,
    body: { scenario: { ...scenario, title: '更新后的复盘', duration: 12 } },
  });
  assert.equal(updated.status, 200);
  const updatedScenario = (await updated.json()).scenario;
  assert.equal(updatedScenario.title, '更新后的复盘');
  assert.equal(updatedScenario.duration, 12);

  await register(env, 'othercoach');
  const otherLogin = await api(env, '/api/auth/login', {
    method: 'POST',
    body: { username: 'othercoach', password: 'secret123' },
  });
  const forbidden = await api(env, `/api/tactic-scenarios/${createdScenario.id}`, {
    method: 'PATCH',
    cookie: cookieFrom(otherLogin),
    body: { scenario },
  });
  assert.equal(forbidden.status, 403);

  const deleted = await api(env, `/api/tactic-scenarios/${createdScenario.id}`, {
    method: 'DELETE',
    cookie,
  });
  assert.equal(deleted.status, 200);
  const afterDelete = await api(env, '/api/tactic-scenarios/mine', { cookie });
  assert.equal((await afterDelete.json()).scenarios.length, 0);
});
