import raw from '../../scripts/pdf-sync/extracted/book-content.json?raw';
import type { LawMode } from './types';

export interface Figure {
  src: string;
  page: number;
  caption: string;
  width: number;
  height: number;
}

interface Catalog {
  '11': Record<string, Figure[]>;
  futsal: Record<string, Figure[]>;
  figures: {
    '11': Figure[];
    futsal: { signals: Figure[]; positioning: Figure[] };
  };
}

const catalog = (JSON.parse(raw) as { images: Catalog }).images;

export function getChapterFigures(mode: LawMode, chapter: number): Figure[] {
  return catalog[mode][String(chapter)] ?? [];
}

export function getChapterFigureCount(mode: LawMode): number {
  return Object.values(catalog[mode]).reduce((sum, list) => sum + list.length, 0);
}

export function getSharedFigures(mode: LawMode): { signals: Figure[]; positioning: Figure[] } {
  if (mode === 'futsal') return catalog.figures.futsal;
  return { signals: catalog.figures['11'], positioning: [] };
}

export function getFigureCount(mode: LawMode): number {
  const shared = getSharedFigures(mode);
  return getChapterFigureCount(mode) + shared.signals.length + shared.positioning.length;
}
