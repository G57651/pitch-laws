import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { renderLawSections, splitSections } from './laws-render';
import type { LawMode } from './types';

export function sanitizeHtml(raw: string): string {
  if (typeof window === 'undefined' || !DOMPurify.isSupported) return '';
  const clean = DOMPurify.sanitize(raw, {
    ADD_ATTR: ['target', 'rel'],
    FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style', 'onerror', 'onclick'],
  });
  return clean.replace(/<a href="(https?:\/\/[^"]+)"/g, '<a href="$1" target="_blank" rel="noopener noreferrer"');
}

export function renderMarkdown(md: string): string {
  if (!md.trim()) return '';
  const raw = marked.parse(md, { gfm: true, breaks: true, async: false }) as string;
  return sanitizeHtml(raw);
}

export interface LawPreview {
  html: string;
  sectionCount: number;
  issues: string[];
}

/**
 * 后台「规则章节」预览：复用章节页同一套 splitSections + renderLawSections 渲染，
 * 让 `## 标题 {#锚点}` 小节、锚点与样式和线上章节页保持一致。
 */
export function renderLawPreview(md: string, mode: LawMode, slug: string): LawPreview {
  const { intro, sections } = splitSections(md);
  const issues: string[] = [];
  if (!sections.length) {
    issues.push('未检测到「## 标题 {#锚点}」形式的小节标题，保存后章节页不会应用这份编辑版');
  }
  const seen = new Set<string>();
  for (const section of sections) {
    if (seen.has(section.id)) issues.push(`小节锚点重复：${section.id}`);
    seen.add(section.id);
  }
  const { html } = renderLawSections(intro, sections, mode, slug);
  return { html: sanitizeHtml(html), sectionCount: sections.length, issues };
}
