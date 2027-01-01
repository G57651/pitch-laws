import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INDEXNOW_KEY, SITE_KEYWORDS, buildWebsiteStructuredData } from '../src/lib/seo.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('site keywords include the brand and football laws search terms', () => {
  for (const term of ['执哨', '足球竞赛规则', '五人制足球竞赛规则', '越位规则', '手球规则']) {
    assert.ok(SITE_KEYWORDS.includes(term), `missing SEO keyword: ${term}`);
  }
});

test('website structured data exposes the canonical site identity', () => {
  const data = buildWebsiteStructuredData('https://lwas.pages.dev/');

  assert.equal(data['@type'], 'WebSite');
  assert.equal(data.name, '执哨 WHISTLE');
  assert.equal(data.url, 'https://lwas.pages.dev/');
  assert.ok(data.alternateName.includes('足球竞赛规则'));
  assert.equal(data.inLanguage, 'zh-CN');
});

test('robots.txt and the IndexNow key file expose the sitemap and verification key', () => {
  assert.match(INDEXNOW_KEY, /^[a-zA-Z0-9-]{8,128}$/);

  const robots = readFileSync(path.join(root, 'public', 'robots.txt'), 'utf8');
  assert.match(robots, /User-agent: \*/);
  assert.match(robots, /Sitemap: https:\/\/lwas\.pages\.dev\/sitemap-index\.xml/);

  const keyFile = readFileSync(path.join(root, 'public', `${INDEXNOW_KEY}.txt`), 'utf8').trim();
  assert.equal(keyFile, INDEXNOW_KEY);
});
