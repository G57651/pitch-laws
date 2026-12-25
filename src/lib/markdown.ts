import { marked } from 'marked';
import DOMPurify from 'dompurify';

export function renderMarkdown(md: string): string {
  if (!md.trim()) return '';
  const raw = marked.parse(md, { gfm: true, breaks: true, async: false }) as string;
  if (typeof window === 'undefined' || !DOMPurify.isSupported) return '';
  const clean = DOMPurify.sanitize(raw, {
    ADD_ATTR: ['target', 'rel'],
    FORBID_TAGS: ['style', 'form', 'input', 'iframe', 'object', 'embed'],
    FORBID_ATTR: ['style', 'onerror', 'onclick'],
  });
  return clean.replace(/<a href="(https?:\/\/[^"]+)"/g, '<a href="$1" target="_blank" rel="noopener noreferrer"');
}
