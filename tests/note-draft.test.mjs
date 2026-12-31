import test from 'node:test';
import assert from 'node:assert/strict';
import { clearNoteDraft, loadNoteDraft, saveNoteDraft } from '../src/lib/note-draft.ts';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('an unsaved note draft is visible only to the account that created it', () => {
  const storage = memoryStorage();
  const aliceDraft = { draft: { title: '越位笔记', body: '只属于 alice 的内容' }, savedAt: '2027-01-01T00:00:00.000Z' };
  const bobDraft = { draft: { title: '手球笔记', body: '只属于 bob 的内容' }, savedAt: '2027-01-01T00:01:00.000Z' };

  saveNoteDraft(storage, 'alice-id', aliceDraft);
  saveNoteDraft(storage, 'bob-id', bobDraft);

  assert.deepEqual(loadNoteDraft(storage, 'alice-id'), aliceDraft);
  assert.deepEqual(loadNoteDraft(storage, 'bob-id'), bobDraft);
  assert.equal(loadNoteDraft(storage, 'charlie-id'), null);

  clearNoteDraft(storage, 'alice-id');
  assert.equal(loadNoteDraft(storage, 'alice-id'), null);
  assert.deepEqual(loadNoteDraft(storage, 'bob-id'), bobDraft);
});

test('anonymous visitors never read or persist note drafts', () => {
  const storage = memoryStorage();
  const value = { draft: { title: '匿名草稿' }, savedAt: '2027-01-01T00:00:00.000Z' };

  saveNoteDraft(storage, '', value);

  assert.equal(loadNoteDraft(storage, ''), null);
});
