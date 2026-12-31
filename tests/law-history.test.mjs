import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAW_HISTORY_LIMIT,
  currentLawHistory,
  initLawHistory,
  pushLawHistory,
  undoLawHistory,
} from '../src/lib/law-history.ts';

test('adding a section flushes pending typing so undo returns to the typed draft first', () => {
  const scope = '11/offside';
  let state = initLawHistory(scope, '原正文');
  state = pushLawHistory(state, '原正文 + 新输入', scope);
  state = pushLawHistory(state, '原正文 + 新输入\n\n## 新小节 {#section-1}', scope);
  assert.equal(state.index, 2);

  const first = undoLawHistory(state);
  assert.equal(first?.value, '原正文 + 新输入');
  assert.equal(first?.state.index, 1);

  const second = undoLawHistory(first.state);
  assert.equal(second?.value, '原正文');
  assert.equal(second?.state.index, 0);
  assert.equal(undoLawHistory(second.state), null);
});

test('a late commit from the previous chapter is rejected after switching editors', () => {
  const state = initLawHistory('futsal/the-pitch', '新章节正文');
  const next = pushLawHistory(state, '上一章未提交的内容', '11/offside');
  assert.equal(next, state);
  assert.equal(currentLawHistory(next), '新章节正文');
  assert.equal(undoLawHistory(next), null);
});

test('history ignores identical content and trims to the limit', () => {
  const scope = '11/offside';
  let state = initLawHistory(scope, 'v0');
  state = pushLawHistory(state, 'v0', scope);
  assert.equal(state.entries.length, 1);
  for (let i = 1; i <= LAW_HISTORY_LIMIT + 5; i += 1) {
    state = pushLawHistory(state, `v${i}`, scope);
  }
  assert.equal(state.entries.length, LAW_HISTORY_LIMIT);
  assert.equal(state.index, LAW_HISTORY_LIMIT - 1);
  assert.equal(state.entries[0], 'v6');
  assert.equal(currentLawHistory(state), `v${LAW_HISTORY_LIMIT + 5}`);
});
