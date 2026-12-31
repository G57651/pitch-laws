import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadLawEditor() {
  const result = await build({
    entryPoints: [path.join(root, 'src', 'lib', 'law-editor.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

class TextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = text;
  }
}

class ElementNode {
  constructor(tagName, attrs = {}, childNodes = []) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.attrs = attrs;
    this.childNodes = childNodes;
    this.children = childNodes.filter((node) => node.nodeType === 1);
    this.id = attrs.id ?? '';
    this._classes = (attrs.class ?? '').split(/\s+/).filter(Boolean);
  }

  getAttribute(name) {
    return this.attrs[name] ?? null;
  }

  get classList() {
    const classes = this._classes;
    return { contains: (name) => classes.includes(name) };
  }

  get textContent() {
    return this.childNodes.map((node) => node.textContent ?? '').join('');
  }

  querySelectorAll(selector) {
    const tag = selector.toUpperCase();
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.tagName === tag) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
}

test('saving an edited chapter keeps the section heading free of the displayed LAW chip', async () => {
  const { serializeLawEditor } = await loadLawEditor();
  const heading = new ElementNode('h2', { class: 'law-h2', id: 'h-11-c16-s01' }, [
    new TextNode('1. 程序'),
    new ElementNode('span', { class: 'law-meta' }, [
      new ElementNode('span', { class: 'law-meta-chip law-clause' }, [new TextNode('LAW 1')]),
    ]),
  ]);
  const rootNode = new ElementNode('div', {}, [
    new ElementNode('section', { class: 'law-section', id: '11-c16-s01' }, [
      heading,
      new ElementNode('div', { class: 'law-section-body' }, [
        new ElementNode('p', {}, [new TextNode('开球程序说明。')]),
      ]),
    ]),
  ]);

  assert.equal(serializeLawEditor(rootNode), '## 1. 程序 {#11-c16-s01}\n\n开球程序说明。');
});

test('saving a scroll-wrapped table keeps it as a Markdown table', async () => {
  const { serializeLawEditor } = await loadLawEditor();
  const table = new ElementNode('table', {}, [
    new ElementNode('tr', {}, [
      new ElementNode('th', {}, [new TextNode('项目')]),
      new ElementNode('th', {}, [new TextNode('说明')]),
    ]),
    new ElementNode('tr', {}, [
      new ElementNode('td', {}, [new TextNode('犯规')]),
      new ElementNode('td', {}, [new TextNode('示例')]),
    ]),
  ]);
  const rootNode = new ElementNode('div', {}, [
    new ElementNode('section', { class: 'law-section', id: '11-c12-s01' }, [
      new ElementNode('h2', { class: 'law-h2', id: 'h-11-c12-s01' }, [new TextNode('1. 表格')]),
      new ElementNode('div', { class: 'law-section-body' }, [
        new ElementNode('div', { class: 'law-table-scroll' }, [table]),
      ]),
    ]),
  ]);

  assert.equal(
    serializeLawEditor(rootNode),
    '## 1. 表格 {#11-c12-s01}\n\n| 项目 | 说明 |\n| --- | --- |\n| 犯规 | 示例 |',
  );
});
