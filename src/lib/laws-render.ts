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

export function renderLawMarkdown(md: string): string {
  return marked.parse(md, { gfm: true, breaks: false, async: false }) as string;
}

export interface RawSection {
  id: string;
  title: string;
  markdown: string;
}

export function splitSections(body: string): { intro: string; sections: RawSection[] } {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const sections: RawSection[] = [];
  const introLines: string[] = [];
  let current: RawSection | null = null;

  for (const line of lines) {
    const match = LAW_HEADING_RE.exec(line);
    if (match) {
      current = { id: match[2], title: match[1].trim(), markdown: '' };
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
): { html: string; toc: LawTocItem[]; plain: string } {
  const parts: string[] = [];
  const plainParts: string[] = [];

  if (intro) {
    const introHtml = renderLawMarkdown(intro);
    parts.push(`<div class="law-intro">${introHtml}</div>`);
    plainParts.push(htmlToText(introHtml));
  }

  for (const section of sections) {
    const inner = renderLawMarkdown(section.markdown);
    const safeId = section.id.replace(/[^\w-]/g, '');
    const title = escapeHtml(section.title);
    const noteHref = `/notes?law=${mode}&chapter=${encodeURIComponent(slug)}&section=${encodeURIComponent(safeId)}`;
    parts.push(
      `<section class="law-section" id="${safeId}" aria-labelledby="h-${safeId}">` +
        `<h2 class="law-h2" id="h-${safeId}">` +
        `<span class="law-h2-text">${title}</span>` +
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
