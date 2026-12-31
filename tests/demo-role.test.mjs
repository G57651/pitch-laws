import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { loadNoteDraft, saveNoteDraft } from '../src/lib/note-draft.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    keys: () => [...values.keys()],
  };
}

async function loadDemoBackend(storage) {
  const result = await build({
    entryPoints: [path.join(root, 'src', 'lib', 'backend.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    define: {
      'import.meta.env.PUBLIC_BACKEND_MODE': JSON.stringify('demo'),
      'import.meta.env.PUBLIC_SUPABASE_URL': JSON.stringify(''),
      'import.meta.env.PUBLIC_SUPABASE_ANON_KEY': JSON.stringify(''),
      'import.meta.env.PUBLIC_API_BASE': JSON.stringify('/api'),
      'import.meta.env.PROD': 'false',
    },
  });
  globalThis.window = { localStorage: storage };
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function findDemoDbKey(storage) {
  return storage.keys().find((key) => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? 'null');
      return value && value.version === 1 && Array.isArray(value.users);
    } catch {
      return false;
    }
  });
}

test('registering with an empty demo database never grants admin', async () => {
  const storage = memoryStorage();
  const backend = await loadDemoBackend(storage);
  try {
    await backend.getSession();
    const key = findDemoDbKey(storage);
    assert.ok(key, 'demo seed data should be stored');
    const db = JSON.parse(storage.getItem(key));
    db.users = [];
    db.sessionUserId = null;
    storage.setItem(key, JSON.stringify(db));

    const { user } = await backend.signUp('firstplayer', 'secret123');
    assert.equal(user.role, 'member');

    db.users = [];
    db.sessionUserId = null;
    storage.setItem(key, JSON.stringify(db));
    const auto = await backend.signIn('secondplayer', 'secret123');
    assert.equal(auto.role, 'member');
  } finally {
    delete globalThis.window;
  }
});

test('demo account deletion honors the blank password the dialog allows', async () => {
  const storage = memoryStorage();
  const backend = await loadDemoBackend(storage);
  try {
    const username = `dl_${Date.now().toString().slice(-8)}`;
    const { user } = await backend.signUp(username, 'demo-delete-pass');
    assert.ok(user);
    const key = findDemoDbKey(storage);
    assert.ok(key);
    saveNoteDraft(storage, user.id, {
      draft: { title: '注销前未保存的笔记', body: '不应继续留在浏览器里' },
      savedAt: '2027-01-01T00:00:00.000Z',
    });

    await assert.rejects(() =>
      backend.deleteAccount({ confirmation: user.username, password: 'wrong-password' }),
    );
    assert.equal((await backend.getSession())?.id, user.id, 'wrong password must keep the session');

    await backend.deleteAccount({ confirmation: user.username, password: '' });

    assert.equal(await backend.getSession(), null);
    const db = JSON.parse(storage.getItem(key));
    assert.equal(db.users.some((item) => item.id === user.id), false);
    assert.equal(loadNoteDraft(storage, user.id), null, 'account deletion must clear its local draft');
  } finally {
    delete globalThis.window;
  }
});
