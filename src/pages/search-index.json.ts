import type { APIRoute } from 'astro';
import { getSearchIndex } from '@/lib/laws';

export const GET: APIRoute = () => {
  return new Response(JSON.stringify(getSearchIndex()), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
