import { getAllChapters } from '@/lib/laws';
import type { LawMode } from '@/lib/types';

export async function GET() {
  const payload: Record<string, Record<string, { title: string; body: string; toc: Array<{ id: string; title: string }> }>> = {};
  for (const mode of ['11', 'futsal'] as LawMode[]) {
    const entry: Record<string, { title: string; body: string; toc: Array<{ id: string; title: string }> }> = {};
    for (const chapter of getAllChapters(mode)) {
      entry[chapter.slug] = { title: chapter.title, body: chapter.bodyMarkdown, toc: chapter.toc };
    }
    payload[mode] = entry;
  }
  return new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } });
}
