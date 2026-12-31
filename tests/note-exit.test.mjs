import test from 'node:test';
import assert from 'node:assert/strict';
import { flushNoteEditorBeforeLeaving } from '../src/lib/note-exit.ts';

test('leaving an existing note saves pending changes before continuing', async () => {
  let saves = 0;
  let drafts = 0;
  const allowed = await flushNoteEditorBeforeLeaving({
    editingId: 'note-1',
    hasUnsavedChanges: true,
    saveExisting: async () => {
      saves += 1;
      return true;
    },
    persistNewDraft: () => {
      drafts += 1;
    },
  });

  assert.equal(allowed, true);
  assert.equal(saves, 1);
  assert.equal(drafts, 0);
});

test('leaving stays blocked when saving pending changes fails', async () => {
  let saves = 0;
  const allowed = await flushNoteEditorBeforeLeaving({
    editingId: 'note-1',
    hasUnsavedChanges: true,
    saveExisting: async () => {
      saves += 1;
      return false;
    },
    persistNewDraft: () => {
      throw new Error('should not persist an existing note as a new draft');
    },
  });

  assert.equal(saves, 1);
  assert.equal(allowed, false);
});

test('leaving an already saved note does not issue another save', async () => {
  let saves = 0;
  const allowed = await flushNoteEditorBeforeLeaving({
    editingId: 'note-1',
    hasUnsavedChanges: false,
    saveExisting: async () => {
      saves += 1;
      return true;
    },
    persistNewDraft: () => {
      throw new Error('should not persist an existing note as a new draft');
    },
  });

  assert.equal(saves, 0);
  assert.equal(allowed, true);
});

test('leaving a new note persists its browser draft immediately', async () => {
  let drafts = 0;
  const allowed = await flushNoteEditorBeforeLeaving({
    editingId: null,
    hasUnsavedChanges: true,
    saveExisting: async () => {
      throw new Error('a new note cannot be saved through updateNote');
    },
    persistNewDraft: () => {
      drafts += 1;
    },
  });

  assert.equal(allowed, true);
  assert.equal(drafts, 1);
});
