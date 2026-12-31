import test from 'node:test';
import assert from 'node:assert/strict';
import { safeNext } from '../src/lib/format.ts';

const BASE = 'https://lwas.pages.dev';

test('login redirect keeps same-site paths with query and hash intact', () => {
  assert.equal(safeNext('/notes'), '/notes');
  assert.equal(safeNext('/notes?tab=public'), '/notes?tab=public');
  assert.equal(safeNext('/laws/11/offside/#offside-position'), '/laws/11/offside/#offside-position');
});

test('login redirect rejects control characters that resolve off-site', () => {
  for (const hostile of ['/\t/evil.com', '/\n/evil.com', '/\r/evil.com', '/\u0000/evil.com', '/\u007f/evil.com']) {
    assert.equal(safeNext(hostile), '', JSON.stringify(hostile));
  }
});

test('login redirect rejects protocol-relative, backslash and absolute URLs', () => {
  for (const hostile of ['//evil.com', '/\\evil.com', '\\/evil.com', 'https://evil.com', 'javascript:alert(1)', 'http:/evil.com']) {
    assert.equal(safeNext(hostile), '', JSON.stringify(hostile));
  }
});

test('login redirect never resolves to a different origin', () => {
  const inputs = [
    '/notes',
    '/laws/futsal/the-pitch/?x=1#top',
    '/\t/evil.com',
    '//evil.com',
    '/\\evil.com',
    'https://evil.com/path',
    '/%09/evil.com',
  ];
  for (const input of inputs) {
    const out = safeNext(input);
    if (!out) continue;
    const resolved = new URL(out, BASE);
    assert.equal(resolved.origin, BASE, JSON.stringify(input));
  }
});
