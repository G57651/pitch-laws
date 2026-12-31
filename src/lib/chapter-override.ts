import { escapeHtml, splitSections, renderLawSections } from './laws-render';
import type { LawMode } from './types';

export interface ChapterOverrideShape {
  mode: string;
  slug: string;
  body: string;
  updatedAt: string;
}

/**
 * 章节页加载后拉取后台编辑的章节正文覆盖；
 * 命中时替换正文与目录，并显示「后台编辑版已生效」标记。
 */
export async function applyChapterOverride(article: HTMLElement): Promise<void> {
  const mode = article.getAttribute('data-law-mode') as LawMode | null;
  const slug = article.getAttribute('data-law-slug');
  if (!mode || !slug) return;

  try {
    const response = await fetch(`/api/chapters/${encodeURIComponent(mode)}/${encodeURIComponent(slug)}`, {
      cache: 'no-store',
    });
    if (!response.ok) return;
    const data = (await response.json()) as { chapter: ChapterOverrideShape | null };
    const override = data.chapter;
    if (!override || typeof override.body !== 'string' || !override.body.trim()) return;

    const { intro, sections } = splitSections(override.body);
    if (!sections.length) return;
  const bookPages = Number(article.getAttribute('data-law-book-pages')?.split(',')[0]) || 0;
  const { html, toc } = renderLawSections(intro, sections, mode, slug, bookPages ? [bookPages] : []);
    article.innerHTML = html;

    for (const nav of document.querySelectorAll<HTMLElement>('[data-law-toc]')) {
      nav.innerHTML = toc
        .map(
          (item) =>
            `<a href="#${item.id}" class="toc-link rounded-r-lg" data-toc-link>${escapeHtml(item.title)}</a>`,
        )
        .join('');
    }
    for (const node of document.querySelectorAll('[data-law-toc-count]')) {
      node.textContent = String(toc.length);
    }
    const badge = document.getElementById('chapter-admin-edited');
    if (badge) {
      badge.classList.remove('hidden');
      badge.style.display = '';
    }
    const status = document.getElementById('chapter-content-status');
    if (status) status.textContent = '内容状态：后台编辑版';
  } catch {
    /* 覆盖加载失败时保留构建时的章节内容 */
  }
}
