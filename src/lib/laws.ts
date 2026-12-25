import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { marked } from 'marked';
import type {
  ChapterMeta,
  LawChapterFull,
  LawMode,
  LawTocItem,
  ModeChapters,
  SearchEntry,
} from './types';
import { MODE_META } from './chapters';

const CONTENT_ROOT = path.join(process.cwd(), 'src', 'content', 'laws');
const HEADING_RE = /^##\s+(.+?)\s*\{#([\w-]+)\}\s*$/;

interface ParsedChapter {
  full: LawChapterFull;
  profiles: { meta: ChapterMeta; mode: LawMode };
}

let cache: ParsedChapter[] | null = null;

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMarkdown(md: string): string {
  return marked.parse(md, { gfm: true, breaks: false, async: false }) as string;
}

interface RawSection {
  id: string;
  title: string;
  markdown: string;
}

function splitSections(body: string): { intro: string; sections: RawSection[] } {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const sections: RawSection[] = [];
  const introLines: string[] = [];
  let current: RawSection | null = null;

  for (const line of lines) {
    const match = HEADING_RE.exec(line);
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

function renderSections(
  intro: string,
  sections: RawSection[],
  mode: LawMode,
  slug: string,
): { html: string; plain: string } {
  const parts: string[] = [];
  const plainParts: string[] = [];

  if (intro) {
    const introHtml = renderMarkdown(intro);
    parts.push(`<div class="law-intro">${introHtml}</div>`);
    plainParts.push(htmlToText(introHtml));
  }

  for (const section of sections) {
    const inner = renderMarkdown(section.markdown);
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

  return { html: parts.join('\n'), plain: plainParts.join(' ') };
}

function loadAll(): ParsedChapter[] {
  if (cache) return cache;
  const result: ParsedChapter[] = [];

  for (const mode of ['11', 'futsal'] as LawMode[]) {
    const dir = path.join(CONTENT_ROOT, mode);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort();

    const parsed: ParsedChapter[] = [];
    for (const file of files) {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      const { data, content } = matter(raw);
      const slug = String(data.slug ?? file.replace(/\.md$/, ''));
      const { intro, sections } = splitSections(content);
      const toc: LawTocItem[] = sections.map((s) => ({ id: s.id, title: s.title }));
      const { html, plain } = renderSections(intro, sections, mode, slug);

      const full: LawChapterFull = {
        mode,
        number: Number(data.number ?? parsed.length + 1),
        slug,
        title: String(data.title ?? slug),
        summary: String(data.summary ?? ''),
        keyPoints: Array.isArray(data.keyPoints) ? data.keyPoints.map(String) : [],
        newRules: Array.isArray(data.newRules) ? data.newRules.map(String) : [],
        compare: String(data.compare ?? ''),
        tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
        readMinutes: Number(data.readMinutes ?? Math.max(1, Math.round(plain.length / 350))),
        edition: String(data.edition ?? '2026/27'),
        updatedAt: data.updatedAt ? String(data.updatedAt) : '',
        status: String(data.status ?? 'summary'),
        officialUrl: String(data.officialUrl ?? ''),
        toc,
        html,
        bodyMarkdown: content.trim(),
      };

      const meta: ChapterMeta = {
        slug,
        number: full.number,
        title: full.title,
        summary: full.summary,
        tags: full.tags,
        readMinutes: full.readMinutes,
        newRulesCount: full.newRules.length,
        firstSectionId: toc[0]?.id ?? null,
        sections: toc.map((item) => ({ id: item.id, title: item.title })),
      };

      parsed.push({ full, profiles: { meta, mode } });
      result.push({ full, profiles: { meta, mode } });
    }

    parsed.sort((a, b) => a.full.number - b.full.number);
  }

  result.sort((a, b) => {
    if (a.full.mode !== b.full.mode) return a.full.mode === '11' ? -1 : 1;
    return a.full.number - b.full.number;
  });
  cache = result;
  return result;
}

export function getAllChapters(mode: LawMode): LawChapterFull[] {
  return loadAll()
    .filter((c) => c.full.mode === mode)
    .sort((a, b) => a.full.number - b.full.number)
    .map((c) => c.full);
}

export function getChapter(mode: LawMode, slug: string): LawChapterFull | null {
  return loadAll().find((c) => c.full.mode === mode && c.full.slug === slug)?.full ?? null;
}

export function getAdjacentChapters(
  mode: LawMode,
  slug: string,
): { prev: LawChapterFull | null; next: LawChapterFull | null } {
  const all = getAllChapters(mode);
  const index = all.findIndex((c) => c.slug === slug);
  if (index < 0) return { prev: null, next: null };
  return { prev: all[index - 1] ?? null, next: all[index + 1] ?? null };
}

export function getChapterMetas(mode: LawMode): ChapterMeta[] {
  return loadAll()
    .filter((c) => c.full.mode === mode)
    .map((c) => c.profiles.meta);
}

export function getChaptersForClient(): ModeChapters[] {
  return (['11', 'futsal'] as LawMode[]).map((mode) => ({
    mode,
    label: MODE_META[mode].label,
    english: MODE_META[mode].english,
    tagline: MODE_META[mode].tagline,
    chapters: getChapterMetas(mode),
  }));
}

export function getSectionTitle(mode: LawMode, slug: string, sectionId: string | null): string | null {
  if (!sectionId) return null;
  const chapter = getChapter(mode, slug);
  return chapter?.toc.find((t) => t.id === sectionId)?.title ?? null;
}

let searchCache: SearchEntry[] | null = null;

export function getSearchIndex(): SearchEntry[] {
  if (searchCache) return searchCache;
  const entries: SearchEntry[] = [];

  for (const { full } of loadAll()) {
    const base = `/laws/${full.mode}/${full.slug}/`;
    entries.push({
      mode: full.mode,
      chapterSlug: full.slug,
      chapterNumber: full.number,
      chapterTitle: full.title,
      sectionId: null,
      sectionTitle: null,
      title: full.title,
      excerpt: full.summary,
      tags: full.tags,
      href: base,
    });

    const { intro, sections } = splitSections(full.bodyMarkdown);
    if (intro) {
      entries.push({
        mode: full.mode,
        chapterSlug: full.slug,
        chapterNumber: full.number,
        chapterTitle: full.title,
        sectionId: 'intro',
        sectionTitle: '导读',
        title: `${full.title} · 导读`,
        excerpt: htmlToText(renderMarkdown(intro)).slice(0, 160),
        tags: full.tags,
        href: base,
      });
    }
    for (const section of sections) {
      const text = htmlToText(renderMarkdown(section.markdown));
      entries.push({
        mode: full.mode,
        chapterSlug: full.slug,
        chapterNumber: full.number,
        chapterTitle: full.title,
        sectionId: section.id,
        sectionTitle: section.title,
        title: `${full.title} · ${section.title}`,
        excerpt: text.slice(0, 170),
        tags: full.tags,
        href: `${base}#${section.id}`,
      });
    }
  }

  searchCache = entries;
  return entries;
}

export function getChapterCount(): { '11': number; futsal: number } {
  return {
    '11': getAllChapters('11').length,
    futsal: getAllChapters('futsal').length,
  };
}

export function getNewRuleChapters(mode: LawMode): LawChapterFull[] {
  return getAllChapters(mode).filter((c) => c.newRules.length > 0);
}
