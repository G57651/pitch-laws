import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLawMarkdown } from '../src/lib/laws-render.ts';

test('rendered rule tables are keyboard-focusable for horizontal scrolling', () => {
  const html = renderLawMarkdown('| 项目 | 说明 |\n| --- | --- |\n| 犯规 | 示例 |');

  assert.match(html, /<table\b[^>]*tabindex="0"/);
  assert.match(html, /<table\b[^>]*aria-label="规则表格"/);
});
