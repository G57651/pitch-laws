export const COMPARE_CHAPTER_COUNT = 17;

export function normalizeCompareChapter(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim();
  if (!/^\d{1,2}$/.test(value)) return 'all';
  const chapter = Number(value);
  if (!Number.isInteger(chapter) || chapter < 1 || chapter > COMPARE_CHAPTER_COUNT) return 'all';
  return String(chapter);
}
