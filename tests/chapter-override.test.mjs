import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadChapterOverride() {
  const result = await build({
    entryPoints: [path.join(root, 'src', 'lib', 'chapter-override.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function createBadge() {
  const classes = new Set(['hidden', 'items-center', 'gap-1', 'chip', 'chip-on-dark', '!h-6']);
  const badge = {
    style: { display: 'none' },
    classList: {
      contains: (name) => classes.has(name),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
    },
    isVisible: () => classes.has('chip') && !classes.has('hidden') && badge.style.display !== 'none',
  };
  return badge;
}

test('a chapter with an admin override shows the admin-edited badge and status', async () => {
  const { applyChapterOverride } = await loadChapterOverride();
  const badge = createBadge();
  const status = { textContent: '内容状态：原书条款同步' };
  const tocNavs = [{ innerHTML: '' }, { innerHTML: '' }];
  const tocCounts = [{ textContent: '4' }];
  const article = {
    attrs: { 'data-law-mode': '11', 'data-law-slug': 'offside', 'data-law-book-pages': '55,57' },
    innerHTML: '<p>构建时正文</p>',
    getAttribute(name) {
      return this.attrs[name] ?? null;
    },
  };

  const previousDocument = globalThis.document;
  const previousFetch = globalThis.fetch;
  globalThis.document = {
    querySelectorAll(selector) {
      if (selector === '[data-law-toc]') return tocNavs;
      if (selector === '[data-law-toc-count]') return tocCounts;
      return [];
    },
    getElementById(id) {
      if (id === 'chapter-admin-edited') return badge;
      if (id === 'chapter-content-status') return status;
      return null;
    },
  };
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/chapters\/11\/offside$/);
    return new Response(
      JSON.stringify({
        chapter: {
          mode: '11',
          slug: 'offside',
          body: '## 后台小节 {#offside-position}\n\n后台覆盖正文。',
          updatedAt: '2027-01-01T00:00:00.000Z',
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  try {
    await applyChapterOverride(article);
  } finally {
    globalThis.document = previousDocument;
    globalThis.fetch = previousFetch;
  }

  assert.match(article.innerHTML, /后台覆盖正文/);
  assert.equal(status.textContent, '内容状态：后台编辑版');
  assert.ok(tocNavs.every((nav) => nav.innerHTML.includes('#offside-position')));
  assert.equal(tocCounts[0].textContent, '1');
  assert.equal(badge.isVisible(), true, 'badge should be visible after the override is applied');
});
