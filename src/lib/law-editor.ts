import { renderLawSections, splitSections } from './laws-render';
import { sanitizeHtml } from './markdown';
import type { LawMode } from './types';

function directChild(element: Element, predicate: (child: Element) => boolean): Element | null {
  for (const child of Array.from(element.children)) {
    if (predicate(child)) return child;
  }
  return null;
}

function normalizeText(text: string): string {
  return text.replace(/\u00a0/g, ' ');
}

function headingText(node: Node): string {
  if (node.nodeType === 3) return normalizeText(node.textContent ?? '');
  if (node.nodeType !== 1) return '';
  const element = node as Element;
  if (
    element.classList.contains('law-meta') ||
    element.classList.contains('law-anchor') ||
    element.classList.contains('law-note-link')
  ) {
    return '';
  }
  return Array.from(element.childNodes).map(headingText).join('');
}

/**
 * 后台章节编辑器的「所见即所得」HTML：与章节页/预览使用同一套渲染结果，
 * 只去掉锚点 # 与「记这一节」链接，并把小节标题还原成可直接编辑的文本。
 */
export function renderLawEditorHtml(md: string, mode: LawMode, slug: string): string {
  const { intro, sections } = splitSections(md);
  const { html } = renderLawSections(intro, sections, mode, slug);
  return sanitizeHtml(html)
    .replace(/<a class="law-anchor"[^>]*>[\s\S]*?<\/a>/g, '')
    .replace(/<a class="law-note-link"[^>]*>[\s\S]*?<\/a>/g, '')
    .replace(/<span class="law-h2-text">([\s\S]*?)<\/span>/g, '$1');
}

function serializeInline(node: Node): string {
  if (node.nodeType === 3) return normalizeText(node.textContent ?? '');
  if (node.nodeType !== 1) return '';
  const element = node as HTMLElement;
  const tag = element.tagName;
  const inner = () => Array.from(element.childNodes).map(serializeInline).join('');
  if (tag === 'BR') return '\n';
  if (tag === 'STRONG' || tag === 'B') {
    const text = inner();
    return text.trim() ? `**${text}**` : text;
  }
  if (tag === 'EM' || tag === 'I') {
    const text = inner();
    return text.trim() ? `*${text}*` : text;
  }
  if (tag === 'CODE') return `\`${element.textContent ?? ''}\``;
  if (tag === 'A') {
    const href = element.getAttribute('href') ?? '';
    const text = inner();
    return href ? `[${text}](${href})` : text;
  }
  if (tag === 'IMG') {
    const src = element.getAttribute('src') ?? '';
    const alt = element.getAttribute('alt') ?? '';
    return `![${alt}](${src})`;
  }
  if (tag === 'SPAN') {
    const text = inner();
    const style = element.getAttribute('style') ?? '';
    if (text.trim() && /font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) return `**${text}**`;
    return text;
  }
  return inner();
}

function serializeTable(table: Element): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (!rows.length) return '';
  const matrix = rows.map((row) =>
    Array.from(row.children).map((cell) =>
      serializeInline(cell).replace(/\n/g, ' ').replace(/\|/g, '\\|').trim(),
    ),
  );
  const cols = Math.max(...matrix.map((row) => row.length));
  const pad = (row: string[]) => {
    const next = row.slice();
    while (next.length < cols) next.push('');
    return next;
  };
  const lines = matrix.map((row) => `| ${pad(row).join(' | ')} |`);
  const separator = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  return [lines[0], separator, ...lines.slice(1)].join('\n');
}

function serializeBlocks(container: Element): string {
  const parts: string[] = [];
  let buffer = '';
  const flush = () => {
    const text = buffer.trim();
    if (text) parts.push(text);
    buffer = '';
  };
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === 3) {
      buffer += normalizeText(child.textContent ?? '');
      continue;
    }
    if (child.nodeType !== 1) continue;
    const element = child as HTMLElement;
    const tag = element.tagName;
    if (tag === 'DIV' && element.classList.contains('law-table-scroll')) {
      flush();
      const table = directChild(element, (child) => child.tagName === 'TABLE');
      const markdown = table ? serializeTable(table) : '';
      if (markdown) parts.push(markdown);
    } else if (tag === 'P' || tag === 'DIV') {
      flush();
      const text = serializeInline(element).trim();
      if (text) parts.push(text);
    } else if (tag === 'H2' || tag === 'H3' || tag === 'H4') {
      flush();
      const text = serializeInline(element).trim();
      if (text) parts.push(`${'#'.repeat(tag === 'H2' ? 2 : tag === 'H3' ? 3 : 4)} ${text}`);
    } else if (tag === 'UL' || tag === 'OL') {
      flush();
      const items = Array.from(element.children).filter((item) => item.tagName === 'LI');
      const loose = items.some((item) =>
        Array.from(item.children).some((child) => child.tagName === 'P' || child.tagName === 'DIV'),
      );
      const startAttr = Number.parseInt(element.getAttribute('start') ?? '', 10);
      const start = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
      const lines = items
        .map((item, index) => {
          const text = serializeInline(item).trim().replace(/\n+/g, ' ');
          return (tag === 'UL' ? `- ${text}` : `${start + index}. ${text}`).trimEnd();
        })
        .filter((line) => line.trim() !== '-' && line.trim() !== '');
      if (lines.length) parts.push(lines.join(loose ? '\n\n' : '\n'));
    } else if (tag === 'BLOCKQUOTE') {
      flush();
      const inner = serializeBlocks(element);
      if (inner) {
        parts.push(
          inner
            .split('\n')
            .map((line) => (line ? `> ${line}` : '>'))
            .join('\n'),
        );
      }
    } else if (tag === 'TABLE') {
      flush();
      const table = serializeTable(element);
      if (table) parts.push(table);
    } else if (tag === 'PRE') {
      flush();
      parts.push('```\n' + normalizeText(element.textContent ?? '') + '\n```');
    } else if (tag === 'IMG') {
      flush();
      parts.push(serializeInline(element));
    } else if (tag === 'BR') {
      buffer += '\n';
    } else {
      buffer += serializeInline(element);
    }
  }
  flush();
  return parts.filter(Boolean).join('\n\n');
}

export function serializeLawEditor(root: Element): string {
  const blocks: string[] = [];
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === 3) {
      const text = normalizeText(node.textContent ?? '').trim();
      if (text) blocks.push(text);
      continue;
    }
    if (node.nodeType !== 1) continue;
    const element = node as HTMLElement;
    if (element.classList.contains('law-intro')) {
      blocks.push(serializeBlocks(element));
      continue;
    }
    if (element.tagName === 'SECTION' && element.classList.contains('law-section')) {
      const id = element.id || 'section';
      const heading = directChild(element, (child) => child.tagName === 'H2');
      const title = (heading ? headingText(heading) : '').replace(/\s+/g, ' ').trim() || id;
      blocks.push(`## ${title} {#${id}}`);
      const body = directChild(element, (child) => child.classList.contains('law-section-body'));
      if (body) blocks.push(serializeBlocks(body));
      continue;
    }
    blocks.push(serializeBlocks(element));
  }
  return blocks
    .filter(Boolean)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
