import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CornerDownRight, FileText, Search, X } from 'lucide-react';
import type { SearchEntry } from '@/lib/types';

let indexCache: SearchEntry[] | null = null;

const QUICK_QUERIES = ['越位', '手球', '换人 10 秒', '累计犯规', '4 秒', '球门球', '点球', '角球'];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function Highlight({ text, query }: { text: string; query: string }) {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase());
  if (!terms.length) return <>{text}</>;
  const pattern = terms.map(escapeRegExp).join('|');
  const splitRegex = new RegExp(`(${pattern})`, 'gi');
  const testRegex = new RegExp(`^(${pattern})$`, 'i');
  const parts = text.split(splitRegex);
  return (
    <>
      {parts.map((part, index) =>
        testRegex.test(part) ? (
          <mark key={index} className="rounded bg-[#fbe9a8] px-0.5 text-forest-deep">
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

export default function SearchDialog() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<SearchEntry[] | null>(indexCache);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActiveIndex(0);
  }, []);

  useEffect(() => {
    const openHandler = () => setOpen(true);
    const inputHandler = (event: Event) => {
      const input = event.target as HTMLInputElement | null;
      const value = input?.value?.trim();
      if (!value) return;
      setQuery(value);
      setActiveIndex(0);
      setOpen(true);
      if (input) input.value = '';
    };
    const keyHandler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((value) => !value);
        return;
      }
      if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('pitchlaws:open-search', openHandler);
    window.addEventListener('pitchlaws:open-search-with-query', inputHandler);
    const heroForm = document.querySelector<HTMLFormElement>('[data-hero-search]');
    const heroInput = heroForm?.querySelector<HTMLInputElement>('input[type="search"]');
    const heroSubmit = (event: Event) => {
      const value = heroInput?.value?.trim();
      if (!value) {
        event.preventDefault();
        setOpen(true);
        return;
      }
      event.preventDefault();
      setQuery(value);
      setActiveIndex(0);
      setOpen(true);
      if (heroInput) heroInput.value = '';
    };
    heroForm?.addEventListener('submit', heroSubmit);
    heroInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });
    window.addEventListener('keydown', keyHandler);
    return () => {
      window.removeEventListener('pitchlaws:open-search', openHandler);
      window.removeEventListener('pitchlaws:open-search-with-query', inputHandler);
      heroForm?.removeEventListener('submit', heroSubmit);
      window.removeEventListener('keydown', keyHandler);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.documentElement.style.overflow = previous;
      window.clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  useEffect(() => {
    if (!open || index) return;
    let alive = true;
    setError('');
    fetch('/search-index.json')
      .then((response) => {
        if (!response.ok) throw new Error('bad status');
        return response.json() as Promise<SearchEntry[]>;
      })
      .then((data) => {
        indexCache = data;
        if (alive) setIndex(data);
      })
      .catch(() => {
        if (alive) setError('搜索索引加载失败，请检查网络后重试。');
      });
    return () => {
      alive = false;
    };
  }, [open, index]);

  const results = useMemo(() => {
    const raw = query.trim().toLowerCase();
    if (!raw || !index) return [];
    const terms = raw.split(/\s+/).filter(Boolean);
    const scored: Array<{ entry: SearchEntry; score: number }> = [];

    for (const entry of index) {
      const title = entry.title.toLowerCase();
      const chapter = entry.chapterTitle.toLowerCase();
      const tags = entry.tags.join(' ').toLowerCase();
      const excerptText = entry.excerpt.toLowerCase();
      const modeText = entry.mode === 'futsal' ? '五人制 futsal 5人制' : '十一人制 足球 11人制';
      const haystack = `${title} ${chapter} ${tags} ${excerptText} ${modeText}`;
      if (!terms.every((term) => haystack.includes(term))) continue;

      let score = 1;
      if (title === raw) score += 30;
      if (title.includes(raw)) score += 12;
      if (chapter.includes(raw)) score += 6;
      for (const term of terms) {
        if (title.includes(term)) score += 5;
        if (chapter.includes(term)) score += 3;
        if (tags.includes(term)) score += 2;
        if (excerptText.includes(term)) score += 1;
      }
      if (entry.sectionTitle) score += 1;
      scored.push({ entry, score });
    }

    scored.sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.chapterNumber - b.entry.chapterNumber ||
        (a.entry.mode === b.entry.mode ? 0 : a.entry.mode === '11' ? -1 : 1) ||
        (a.entry.sectionId === null ? -1 : 1) - (b.entry.sectionId === null ? -1 : 1),
    );
    return scored.slice(0, 24).map((item) => item.entry);
  }, [query, index]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((value) => (results.length ? (value + 1) % results.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((value) => (results.length ? (value - 1 + results.length) % results.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = results[activeIndex] ?? results[0];
      if (target) {
        close();
        window.location.assign(target.href);
      }
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="modal-panel anim-pop overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="search-dialog-title"
      >
        <h2 id="search-dialog-title" className="sr-only">
          搜索规则
        </h2>
        <div className="flex items-center gap-3 border-b border-line px-4 py-3 sm:px-5">
          <Search size={19} className="shrink-0 text-grass" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="搜索规则章节、条款关键词，如「越位 干扰」「累计犯规」"
            className="h-9 min-w-0 flex-1 border-0 bg-transparent text-base text-ink outline-none placeholder:text-[#5c6b62] sm:text-[15px]"
            aria-label="搜索规则关键词"
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="icon-btn shrink-0 !text-muted hover:!bg-mist sm:h-8 sm:w-8"
            onClick={close}
            aria-label="关闭搜索"
          >
            <X size={17} />
          </button>
        </div>

        <div className="max-h-[62vh] overflow-y-auto px-2 py-2 sm:px-3">
          {error && (
            <div className="notice notice-error mx-2 my-3" role="alert">
              {error}
            </div>
          )}

          {!error && !index && (
            <div className="space-y-3 px-3 py-5">
              {[0, 1, 2].map((item) => (
                <div key={item} className="flex gap-3">
                  <span className="skeleton h-10 w-10 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <span className="skeleton block h-4 w-2/3" />
                    <span className="skeleton block h-3 w-full" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {index && !query.trim() && (
            <div className="px-2 py-4 sm:px-3">
              <p className="eyebrow text-muted">试试这些关键词</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {QUICK_QUERIES.map((item) => (
                  <button key={item} type="button" className="tag-btn" onClick={() => setQuery(item)}>
                    {item}
                  </button>
                ))}
              </div>
              <div className="mt-6 rounded-xl bg-mist px-4 py-3 text-[13px] leading-relaxed text-muted">
                <p className="font-semibold text-ink">搜索小提示</p>
                <p className="mt-1">
                  支持多个关键词组合，例如「五人制 累计犯规」「换人 10 秒」；按{' '}
                  <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-display text-[12px]">Ctrl / ⌘ + K</kbd>{' '}
                  可随时唤起搜索，按 <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-display text-[12px]">/</kbd>{' '}
                  也可打开。
                </p>
              </div>
            </div>
          )}

          {index && query.trim() && results.length === 0 && (
            <div className="px-4 py-10 text-center">
              <p className="text-[15px] font-semibold text-ink">没有找到与「{query.trim()}」相关的内容</p>
              <p className="mt-1.5 text-sm text-muted">换个更短的关键词试试，或点击下面的建议。</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {QUICK_QUERIES.slice(0, 5).map((item) => (
                  <button key={item} type="button" className="tag-btn" onClick={() => setQuery(item)}>
                    {item}
                  </button>
                ))}
              </div>
            </div>
          )}

          {results.length > 0 && (
            <ul role="listbox" aria-label="搜索结果" className="space-y-0.5">
              {results.map((entry, position) => {
                const active = position === activeIndex;
                return (
                  <li key={`${entry.mode}-${entry.chapterSlug}-${entry.sectionId ?? 'chapter'}`} role="option" aria-selected={active}>
                    <a
                      href={entry.href}
                      className={`flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors ${
                        active ? 'bg-mist' : 'hover:bg-[#f5f7f2]'
                      }`}
                      onMouseEnter={() => setActiveIndex(position)}
                      onClick={close}
                    >
                      <span
                        className={`mt-0.5 flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg font-display leading-none ${
                          entry.mode === 'futsal' ? 'bg-[#e3f4f1] text-[#0d5f55]' : 'bg-[#fdf3d2] text-[#735509]'
                        }`}
                      >
                        <span className="text-[9.5px] font-semibold tracking-wider opacity-75">
                          {entry.mode === 'futsal' ? 'FUT' : 'LAW'}
                        </span>
                        <span className="text-[16px] font-bold">{String(entry.chapterNumber).padStart(2, '0')}</span>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted">
                          <span>{entry.mode === 'futsal' ? '五人制' : '十一人制'}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            第 {entry.chapterNumber} 章 {entry.chapterTitle}
                          </span>
                          {!entry.sectionTitle && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-grass">整章</span>
                            </>
                          )}
                        </span>
                        <span className="mt-0.5 block truncate text-[15px] font-semibold text-ink">
                          <Highlight text={entry.title} query={query} />
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-[12.5px] leading-relaxed text-muted">
                          <Highlight text={entry.excerpt} query={query} />
                        </span>
                      </span>
                      <CornerDownRight
                        size={15}
                        className={`mt-1.5 shrink-0 ${active ? 'text-grass' : 'text-transparent'}`}
                      />
                    </a>
                  </li>
                );
              })}
            </ul>
          )}

          {index && results.length > 0 && (
            <p className="flex items-center gap-1.5 px-3 pb-1 pt-2 text-[11.5px] text-muted">
              <FileText size={12} />
              共找到 {results.length} 条相关规则内容（最多展示 24 条）
            </p>
          )}
        </div>

        <div className="hidden items-center gap-4 border-t border-line bg-[#f8f9f5] px-4 py-2.5 text-[11.5px] text-muted sm:flex">
          <span>
            <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-display">↑</kbd>{' '}
            <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-display">↓</kbd> 选择
          </span>
          <span>
            <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-display">Enter</kbd> 打开
          </span>
          <span>
            <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-display">Esc</kbd> 关闭
          </span>
          <span className="ml-auto">规则速查 · 2026/27</span>
        </div>
      </div>
    </div>
  );
}
