import type { ChapterMeta, LawMode, ModeChapters } from './types';

export const MODE_META: Record<LawMode, { label: string; short: string; english: string; tagline: string }> = {
  '11': {
    label: '十一人制',
    short: '11 人制',
    english: '11-A-SIDE FOOTBALL',
    tagline: '17 章 · 45 分钟毛时 · 越位与 11 米罚球点',
  },
  futsal: {
    label: '五人制',
    short: '五人制',
    english: 'FUTSAL',
    tagline: '17 章 · 20 分钟净时 · 4 秒发球与 10 米无墙任意球',
  },
};

export function isLawMode(value: unknown): value is LawMode {
  return value === '11' || value === 'futsal';
}

export function guessLawMode(value: unknown): LawMode | null {
  if (isLawMode(value)) return value;
  if (value === 'football' || value === 'eleven') return '11';
  return null;
}

export function chapterHref(mode: LawMode, slug: string, section?: string | null): string {
  const base = `/laws/${mode}/${slug}/`;
  return section ? `${base}#${section}` : base;
}

export function modeHref(mode: LawMode): string {
  return `/laws/${mode}/`;
}

export function findChapter(modes: ModeChapters[], mode: LawMode | null, slug: string | null): ChapterMeta | null {
  if (!mode || !slug) return null;
  const group = modes.find((m) => m.mode === mode);
  return group?.chapters.find((c) => c.slug === slug) ?? null;
}

export function modeLabel(mode: LawMode | null): string {
  if (!mode) return '综合';
  return MODE_META[mode].label;
}

export function findSectionTitle(
  modes: ModeChapters[],
  mode: LawMode | null,
  slug: string | null,
  sectionId: string | null,
): string | null {
  if (!sectionId) return null;
  const chapter = findChapter(modes, mode, slug);
  return chapter?.sections.find((section) => section.id === sectionId)?.title ?? null;
}

export function chapterLabel(modes: ModeChapters[], mode: LawMode | null, slug: string | null): string {
  const ch = findChapter(modes, mode, slug);
  if (ch && mode) return `${MODE_META[mode].label} · 第 ${ch.number} 章 ${ch.title}`;
  return mode ? `${MODE_META[mode].label} · 规则` : '综合';
}
