import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLawMarkdown } from '../src/lib/laws-render.ts';

test('rendered rule tables are keyboard-focusable for horizontal scrolling', () => {
  const html = renderLawMarkdown('| 项目 | 说明 |\n| --- | --- |\n| 犯规 | 示例 |');

  assert.match(
    html,
    /<div class="law-table-scroll"[^>]*tabindex="0"[^>]*role="region"[^>]*aria-label="规则表格 1">/,
  );
  assert.match(html, /<\/table><\/div>/);
});

test('multiple scrollable tables receive unique region labels', () => {
  const html = renderLawMarkdown(
    '| 项目 | 说明 |\n| --- | --- |\n| 犯规 | 示例 |\n\n| 项目 | 说明 |\n| --- | --- |\n| 处罚 | 示例 |',
  );

  assert.match(html, /aria-label="规则表格 1"/);
  assert.match(html, /aria-label="规则表格 2"/);
});

test('empty rendered table headers still have an accessible name', () => {
  const html = renderLawMarkdown('| | 说明 |\n| --- | --- |\n| 犯规 | 示例 |');

  assert.match(html, /<th\b[^>]*><span class="sr-only">列标题<\/span><\/th>/);
});
