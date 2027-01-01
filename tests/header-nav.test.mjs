import test from 'node:test';
import assert from 'node:assert/strict';
import { getHeaderNav } from '../src/lib/header-nav.ts';

function itemFor(pathname, label) {
  return getHeaderNav(pathname).find((item) => item.label === label);
}

test('futsal figure pages link the figures entry to futsal figures and highlight the futsal theme', () => {
  assert.equal(itemFor('/figures/futsal/', '原书图示').href, '/figures/futsal');
  assert.equal(itemFor('/figures/futsal/', '原书图示').active, true);
  assert.equal(itemFor('/figures/futsal/', '五人制').active, true);
  assert.equal(itemFor('/figures/futsal/', '十一人制').active, false);
});

test('eleven-a-side figure pages keep the eleven-a-side figures entry', () => {
  assert.equal(itemFor('/figures/11/', '原书图示').href, '/figures/11');
  assert.equal(itemFor('/figures/11/', '原书图示').active, true);
  assert.equal(itemFor('/figures/11/', '十一人制').active, true);
  assert.equal(itemFor('/figures/11/', '五人制').active, false);
});

test('law and chapter pages link the figures entry to the matching mode', () => {
  assert.equal(itemFor('/laws/futsal/', '原书图示').href, '/figures/futsal');
  assert.equal(itemFor('/chapters/futsal/', '原书图示').href, '/figures/futsal');
  assert.equal(itemFor('/laws/11/', '原书图示').href, '/figures/11');
  assert.equal(itemFor('/laws/11/offside/', '原书图示').href, '/figures/11');
});

test('the tactics page is reachable from the primary navigation and highlighted', () => {
  assert.equal(itemFor('/tactics', '3D演示').href, '/tactics');
  assert.equal(itemFor('/tactics', '3D演示').active, true);
  assert.equal(itemFor('/', '3D演示').active, false);
});
