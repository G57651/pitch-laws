import { marked } from 'marked';
import type { LawMode, LawTocItem } from './types';

export const LAW_HEADING_RE = /^##\s+(.+?)\s*\{#([\w-]+)\}\s*$/;

export function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function enhanceFigures(html: string, dims: Record<string, { width: number; height: number }>): string {
  return html.replace(/<img\s+([^>]+)>/g, (_full: string, attrs: string) => {
    const srcMatch = /src="([^"]+)"/.exec(attrs);
    const dim = srcMatch ? dims[srcMatch[1]] : null;
    let next = attrs;
    if (!next.includes('loading=')) next += ' loading="lazy"';
    if (!next.includes('decoding=')) next += ' decoding="async"';
    if (dim) {
      if (!next.includes('width=')) next += ` width="${dim.width}"`;
      if (!next.includes('height=')) next += ` height="${dim.height}"`;
    }
    return `<img ${next}>`;
  });
}

function enhanceTables(html: string): string {
  const accessibleHeaders = html.replace(/<th\b([^>]*)>\s*<\/th>/g, (_full: string, attributes: string) => {
    let next = attributes;
    if (!/\bscope=/.test(next)) next += ' scope="col"';
    return `<th${next}><span class="sr-only">列标题</span></th>`;
  });
  let tableIndex = 0;
  return accessibleHeaders.replace(
    /<table\b([^>]*)>([\s\S]*?)<\/table>/g,
    (_full: string, attributes: string, body: string) => {
      tableIndex += 1;
      return `<div class="law-table-scroll" tabindex="0" role="region" aria-label="规则表格 ${tableIndex}"><table${attributes}>${body}</table></div>`;
    },
  );
}

export function renderLawMarkdown(
  md: string,
  dims: Record<string, { width: number; height: number }> = {},
): string {
  const html = marked.parse(md, { gfm: true, breaks: false, async: false }) as string;
  return enhanceTables(enhanceFigures(html, dims));
}

export interface RawSection {
  id: string;
  title: string;
  markdown: string;
  clauseNumber?: string;
}

export function splitSections(body: string): { intro: string; sections: RawSection[] } {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const sections: RawSection[] = [];
  const introLines: string[] = [];
  let current: RawSection | null = null;

  for (const line of lines) {
    const match = LAW_HEADING_RE.exec(line);
    if (match) {
      const title = match[1].trim();
      const clauseMatch = /^(\d+)\.\s*/.exec(title);
      current = {
        id: match[2],
        title,
        markdown: '',
        clauseNumber: clauseMatch ? clauseMatch[1] : undefined,
      };
      sections.push(current);
      continue;
    }
    if (current) current.markdown += `${line}\n`;
    else introLines.push(line);
  }

  return { intro: introLines.join('\n').trim(), sections };
}

export function renderLawSections(
  intro: string,
  sections: RawSection[],
  mode: LawMode,
  slug: string,
  bookPages: number[] = [],
  dims: Record<string, { width: number; height: number }> = {},
): { html: string; toc: LawTocItem[]; plain: string } {
  const parts: string[] = [];
  const plainParts: string[] = [];

  if (intro) {
    const introHtml = renderLawMarkdown(intro, dims);
    parts.push(`<div class="law-intro">${introHtml}</div>`);
    plainParts.push(htmlToText(introHtml));
  }

  for (const section of sections) {
    const inner = renderLawMarkdown(section.markdown, dims);
    const safeId = section.id.replace(/[^\w-]/g, '');
    const title = escapeHtml(section.title);
    const noteHref = `/notes?law=${mode}&chapter=${encodeURIComponent(slug)}&section=${encodeURIComponent(safeId)}`;
    const bookPage = section.clauseNumber && bookPages.length ? bookPages[0] : null;
    const metaParts: string[] = [];
    if (section.clauseNumber) metaParts.push(`<span class="law-meta-chip law-clause">LAW ${section.clauseNumber}</span>`);
    if (bookPage) metaParts.push(`<span class="law-meta-chip">原书 P${bookPage}</span>`);
    parts.push(
      `<section class="law-section" id="${safeId}" aria-labelledby="h-${safeId}">` +
        `<h2 class="law-h2" id="h-${safeId}">` +
        `<span class="law-h2-text">${title}</span>` +
        (metaParts.length ? `<span class="law-meta">${metaParts.join('')}</span>` : '') +
        `<a class="law-anchor" href="#${safeId}" aria-label="复制“${title}”小节的链接">#</a>` +
        `<a class="law-note-link" href="${noteHref}" aria-label="为“${title}”小节记笔记">记这一节</a>` +
        `</h2>` +
        `<div class="law-section-body">${inner}</div>` +
        `</section>`,
    );
    plainParts.push(`${section.title}。${htmlToText(inner)}`);
  }

  return {
    html: parts.join('\n'),
    toc: sections.map((s) => ({ id: s.id, title: s.title })),
    plain: plainParts.join(' '),
  };
}
