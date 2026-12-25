import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  ChevronLeft,
  Clock,
  Pin,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Avatar, EmptyState, MarkdownView, Spinner } from './ui';
import type { Post } from '@/lib/types';
import { getPublishedPost, listPublishedPosts } from '@/lib/backend';
import { errorMessage, excerpt, formatDate, timeAgo } from '@/lib/format';

export default function BlogApp() {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [posts, setPosts] = useState<Post[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [listReloadKey, setListReloadKey] = useState(0);
  const [post, setPost] = useState<Post | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailLoaded, setDetailLoaded] = useState(false);
  const [detailReloadKey, setDetailReloadKey] = useState(0);
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('');

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    setActiveId(sp.get('id'));
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready || activeId) return;
    let alive = true;
    setListLoading(true);
    setListError('');
    listPublishedPosts()
      .then((list) => {
        if (!alive) return;
        setPosts(list);
      })
      .catch((err) => {
        if (!alive) return;
        setListError(errorMessage(err, '加载文章失败，请稍后重试'));
      })
      .finally(() => {
        if (alive) setListLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [ready, activeId, listReloadKey]);

  useEffect(() => {
    if (!ready || !activeId) return;
    let alive = true;
    setDetailLoading(true);
    setDetailError('');
    setDetailLoaded(false);
    getPublishedPost(activeId)
      .then((item) => {
        if (!alive) return;
        setPost(item);
        setDetailLoaded(true);
      })
      .catch((err) => {
        if (!alive) return;
        setDetailError(errorMessage(err, '加载文章失败，请稍后重试'));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [ready, activeId, detailReloadKey]);

  const allTags = useMemo(() => {
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const item of posts) {
      for (const tag of item.tags) {
        if (seen.has(tag)) continue;
        seen.add(tag);
        tags.push(tag);
      }
    }
    return tags.slice(0, 12);
  }, [posts]);

  const visiblePosts = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return posts.filter((item) => {
      if (tagFilter && !item.tags.includes(tagFilter)) return false;
      if (!keyword) return true;
      const haystack = `${item.title} ${item.summary} ${item.body} ${item.tags.join(' ')} ${item.authorName}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }, [posts, query, tagFilter]);

  if (!ready) return null;

  if (activeId) {
    return (
      <div className="shell py-8 sm:py-10">
        <a href="/blog" className="link-quiet inline-flex items-center gap-1.5 text-[13.5px]">
          <ChevronLeft size={14} />
          返回规则博客
        </a>

        {detailLoading && !detailLoaded ? (
          <div className="card mt-5 p-8">
            <Spinner label="正在加载文章…" />
          </div>
        ) : detailError && !detailLoaded ? (
          <div className="card mt-5 p-6">
            <div className="notice notice-error flex-wrap items-center justify-between gap-2" role="alert">
              <span>{detailError}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setDetailReloadKey((key) => key + 1)}>
                <RefreshCw size={13} />
                重试
              </button>
            </div>
          </div>
        ) : !post ? (
          <div className="mt-5">
            <EmptyState
              icon={<BookOpen size={28} />}
              title="这篇文章不存在或尚未发布"
              desc="它可能已被作者下线或删除。回到规则博客看看其他文章吧。"
              action={
                <a href="/blog" className="btn btn-primary btn-sm">
                  浏览全部文章
                  <ArrowRight size={14} />
                </a>
              }
            />
          </div>
        ) : (
          <article className="mt-5">
            <header className="hero-bg mood-11 relative overflow-hidden rounded-[28px] px-6 py-9 text-cream sm:px-10 sm:py-11">
              <div className="relative max-w-3xl">
                <div className="flex flex-wrap items-center gap-2">
                  {post.pinned && (
                    <span className="chip chip-yellow !h-5 !text-[11px]">
                      <Pin size={11} />
                      置顶
                    </span>
                  )}
                  {post.tags.slice(0, 4).map((tag) => (
                    <span key={tag} className="chip chip-on-dark !h-5 !text-[11px]">#{tag}</span>
                  ))}
                </div>
                <h1 className="cn-title mt-4 text-[28px] leading-tight text-cream sm:text-[38px]">{post.title}</h1>
                {post.summary && (
                  <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-cream/78">{post.summary}</p>
                )}
                <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-cream/60">
                  <span className="inline-flex items-center gap-1.5">
                    <Avatar name={post.authorName} seed={post.authorId} size="sm" />
                    <span className="font-medium text-cream/85">{post.authorName}</span>
                  </span>
                  {post.authorRole === 'admin' && <span className="chip chip-on-dark !h-5 !text-[11px]">管理员</span>}
                  <span className="divider-dot" aria-hidden="true" />
                  <span>
                    <Clock size={12} aria-hidden="true" />
                    {formatDate(post.publishedAt ?? post.createdAt)}
                  </span>
                  {post.publishedAt && post.updatedAt !== post.publishedAt && (
                    <>
                      <span className="divider-dot" aria-hidden="true" />
                      <span>更新于 {timeAgo(post.updatedAt)}</span>
                    </>
                  )}
                </div>
              </div>
            </header>

            <div className="card mt-5 overflow-hidden p-5 sm:p-8">
              {post.coverImage && (
                <div className="mb-6 overflow-hidden rounded-2xl border border-line bg-white">
                  <img
                    src={post.coverImage}
                    alt={post.title}
                    loading="lazy"
                    style={{ display: 'block', width: '100%', height: 'auto' }}
                  />
                </div>
              )}
              <MarkdownView markdown={post.body} className="law-article" />
              {post.tags.length > 0 && (
                <div className="mt-7 flex flex-wrap items-center gap-2 border-t border-line pt-5">
                  <span className="text-[12px] text-muted">标签</span>
                  {post.tags.map((tag) => (
                    <span key={tag} className="chip">#{tag}</span>
                  ))}
                </div>
              )}
            </div>

            <nav className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <a href="/blog" className="btn btn-outline btn-sm">
                <ChevronLeft size={14} />
                全部文章
              </a>
              <div className="flex flex-wrap gap-2">
                <a href="/laws/11/" className="btn btn-ghost btn-sm">十一人制规则</a>
                <a href="/laws/futsal/" className="btn btn-ghost btn-sm">五人制规则</a>
              </div>
            </nav>
          </article>
        )}
      </div>
    );
  }

  return (
    <div className="shell py-8 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow text-grass">Blog · 2026/27</p>
          <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">规则博客</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            把规则书读成文章：条款解读、判罚场景与赛场观察。每篇都可以回到对应章节，对照原文与插图。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/laws/11/" className="btn btn-outline btn-sm">
            <BookOpen size={14} />
            读规则目录
          </a>
        </div>
      </div>

      {!listLoading && !listError && posts.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={`tag-btn ${tagFilter === '' ? 'is-active' : ''}`}
              onClick={() => setTagFilter('')}
            >
              全部 {posts.length}
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`tag-btn ${tagFilter === tag ? 'is-active' : ''}`}
                onClick={() => setTagFilter(tagFilter === tag ? '' : tag)}
              >
                #{tag}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input
              className="input !h-9 w-56 !pl-9 text-[13px]"
              placeholder="搜索文章标题或正文"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
      )}

      {listLoading && posts.length === 0 && (
        <div className="card mt-5 p-8">
          <Spinner label="正在加载文章…" />
        </div>
      )}

      {listError && (
        <div className="card mt-5 p-6">
          <div className="notice notice-error flex-wrap items-center justify-between gap-2" role="alert">
            <span>{listError}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setListReloadKey((key) => key + 1)}>
              <RefreshCw size={13} />
              重试
            </button>
          </div>
        </div>
      )}

      {!listLoading && !listError && posts.length === 0 && (
        <div className="mt-5">
          <EmptyState
            icon={<BookOpen size={28} />}
            title="还没有发布文章"
            desc="管理员在后台写完并发布文章后，会出现在这里。"
            action={
              <a href="/" className="btn btn-outline btn-sm">
                返回首页
                <ArrowRight size={14} />
              </a>
            }
          />
        </div>
      )}

      {!listLoading && !listError && posts.length > 0 && visiblePosts.length === 0 && (
        <div className="card mt-5 p-8 text-center">
          <p className="text-[14px] font-semibold text-ink">没有符合筛选条件的文章</p>
          <p className="mt-1 text-[13px] text-muted">换个关键字，或清除标签筛选再试。</p>
          <button
            type="button"
            className="btn btn-outline btn-sm mt-4"
            onClick={() => {
              setQuery('');
              setTagFilter('');
            }}
          >
            清除筛选
          </button>
        </div>
      )}

      {visiblePosts.length > 0 && (
        <div className="mt-5 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {visiblePosts.map((item) => (
            <a key={item.id} href={`/blog?id=${encodeURIComponent(item.id)}`} className="card group flex flex-col overflow-hidden transition-all hover:border-grass/50">
              <div className="overflow-hidden bg-mist" style={{ aspectRatio: '16 / 9' }}>
                {item.coverImage ? (
                  <img
                    src={item.coverImage}
                    alt={item.title}
                    loading="lazy"
                    style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[#8ea294]">
                    <BookOpen size={30} aria-hidden="true" />
                  </div>
                )}
              </div>
              <div className="flex flex-1 flex-col gap-2 p-5">
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.pinned && (
                    <span className="chip chip-yellow !h-5 !text-[11px]">
                      <Pin size={10} />
                      置顶
                    </span>
                  )}
                  {item.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="chip !h-5 !text-[11px]">#{tag}</span>
                  ))}
                </div>
                <h2 className="text-[17px] font-bold leading-snug text-ink transition-colors group-hover:text-grass">
                  {item.title}
                </h2>
                <p className="line-clamp-3 text-[13px] leading-relaxed text-muted">
                  {item.summary || excerpt(item.body, 110)}
                </p>
                <div className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line pt-3 text-[11.5px] text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <Avatar name={item.authorName} seed={item.authorId} size="sm" />
                    <span className="font-medium text-[#3f5348]">{item.authorName}</span>
                  </span>
                  <span className="divider-dot" aria-hidden="true" />
                  <span className="inline-flex items-center gap-1">
                    <Clock size={11} aria-hidden="true" />
                    {formatDate(item.publishedAt ?? item.createdAt)}
                  </span>
                </div>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
