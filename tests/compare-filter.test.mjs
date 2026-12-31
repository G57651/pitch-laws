import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCompareChapter } from '../src/lib/compare.ts';

test('compare page accepts only real chapter numbers and falls back to all chapters', () => {
  assert.equal(normalizeCompareChapter('1'), '1');
  assert.equal(normalizeCompareChapter('17'), '17');
  assert.equal(normalizeCompareChapter('01'), '1');
  assert.equal(normalizeCompareChapter(null), 'all');
  assert.equal(normalizeCompareChapter(''), 'all');
  assert.equal(normalizeCompareChapter('0'), 'all');
  assert.equal(normalizeCompareChapter('18'), 'all');
  assert.equal(normalizeCompareChapter('abc'), 'all');
  assert.equal(normalizeCompareChapter('1.5'), 'all');
});
