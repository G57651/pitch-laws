import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import type {
  ChapterMeta,
  LawChapterFull,
  LawMode,
  LawTocItem,
  ModeChapters,
  SearchEntry,
} from './types';
import { MODE_META } from './chapters';
import { getFigureDims } from './figures';
import { htmlToText, renderLawMarkdown, splitSections, renderLawSections } from './laws-render';

const CONTENT_ROOT = path.join(process.cwd(), 'src', 'content', 'laws');

interface ParsedChapter {
  full: LawChapterFull;
  profiles: { meta: ChapterMeta; mode: LawMode };
}

let cache: ParsedChapter[] | null = null;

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
      const bookPages = Array.isArray(data.bookPages)
        ? data.bookPages.map(Number).filter((page): page is number => Number.isFinite(page))
        : [];
      const { html, plain } = renderLawSections(intro, sections, mode, slug, bookPages, getFigureDims());

      const full: LawChapterFull = {
        mode,
        number: Number(data.number ?? parsed.length + 1),
        slug,
        title: String(data.title ?? slug),
        summary: String(data.summary ?? ''),
        bookPages,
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
        bookPages,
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

export function getChaptersForClient(includeSections = true): ModeChapters[] {
  return (['11', 'futsal'] as LawMode[]).map((mode) => ({
    mode,
    label: MODE_META[mode].label,
    english: MODE_META[mode].english,
    tagline: MODE_META[mode].tagline,
    chapters: getChapterMetas(mode).map((chapter) =>
      includeSections ? chapter : { ...chapter, sections: [] },
    ),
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
          excerpt: htmlToText(renderLawMarkdown(intro)).slice(0, 160),
        tags: full.tags,
        href: base,
      });
    }
    for (const section of sections) {
      const text = htmlToText(renderLawMarkdown(section.markdown));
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
