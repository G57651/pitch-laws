import { useEffect, useState } from 'react';
import { ArrowRight, Clock, FileText, MessageSquare, RefreshCw, ThumbsUp } from 'lucide-react';
import { Avatar, MarkdownView } from './ui';
import type { ModeChapters, Note, Post, Thread } from '@/lib/types';
import { listPublicNotes, listThreads, listPublishedPosts } from '@/lib/backend';
import { chapterLabel } from '@/lib/chapters';
import { excerpt, timeAgo } from '@/lib/format';

export default function HomeActivity({ modes }: { modes: ModeChapters[] }) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [openPost, setOpenPost] = useState<Post | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    Promise.all([listThreads({ sort: 'active' }), listPublicNotes(), listPublishedPosts()])
      .then(([threadList, noteList, postList]) => {
        if (!alive) return;
        setThreads(threadList.slice(0, 4));
        setNotes(noteList.slice(0, 3));
        setPosts(postList.slice(0, 5));
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setError('暂时无法读取社区内容，可能是网络或数据配置问题。');
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
      <div className="card p-5 sm:p-6">
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <p className="eyebrow text-grass">Discussion Board</p>
            <h3 className="cn-title mt-1 text-xl text-ink">讨论区最新话题</h3>
          </div>
          <a href="/discussions" className="link-quiet inline-flex shrink-0 items-center gap-1 text-sm">
            全部讨论
            <ArrowRight size={14} />
          </a>
        </div>

        {loading && (
          <div className="space-y-4">
            {[0, 1, 2].map((item) => (
              <div key={item} className="flex gap-3">
                <span className="skeleton h-9 w-9 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <span className="skeleton block h-4 w-3/4" />
                  <span className="skeleton block h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && error && (
          <div className="notice notice-error items-center justify-between" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw size={14} />
              重试
            </button>
          </div>
        )}

        {!loading && !error && threads.length === 0 && (
          <p className="rounded-xl bg-mist px-4 py-6 text-center text-sm text-muted">
            还没有讨论，去发第一帖吧。
          </p>
        )}

        {!loading && !error && threads.length > 0 && (
          <ul className="divide-y divide-line">
            {threads.map((thread) => (
              <li key={thread.id} className="py-3.5 first:pt-0 last:pb-0">
                <a href={`/discussions?id=${encodeURIComponent(thread.id)}`} className="group flex gap-3">
                  <Avatar name={thread.authorName} seed={thread.userId} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold leading-snug text-ink transition-colors group-hover:text-grass">
                      {thread.title}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
                      <span className="font-medium text-[#3f5348]">{chapterLabel(modes, thread.lawMode, thread.chapterSlug)}</span>
                      <span className="divider-dot" aria-hidden="true" />
                      <span>{thread.authorName}</span>
                      <span className="divider-dot" aria-hidden="true" />
                      <span className="inline-flex items-center gap-1">
                        <MessageSquare size={12} />
                        {thread.replyCount}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <ThumbsUp size={12} />
                        {thread.likeCount}
                      </span>
                      <span className="divider-dot" aria-hidden="true" />
                      <span>{timeAgo(thread.lastActivityAt)}</span>
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card p-5 sm:p-6">
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <p className="eyebrow text-grass">Shared Notes</p>
            <h3 className="cn-title mt-1 text-xl text-ink">公开学习笔记</h3>
          </div>
          <a href="/notes?tab=public" className="link-quiet inline-flex shrink-0 items-center gap-1 text-sm">
            笔记广场
            <ArrowRight size={14} />
          </a>
        </div>

        {loading && (
          <div className="space-y-4">
            {[0, 1, 2].map((item) => (
              <div key={item} className="space-y-2">
                <span className="skeleton block h-4 w-5/6" />
                <span className="skeleton block h-3 w-full" />
                <span className="skeleton block h-3 w-2/3" />
              </div>
            ))}
          </div>
        )}

        {!loading && error && <p className="text-sm text-muted">社区内容加载失败。</p>}

        {!loading && !error && notes.length === 0 && (
          <p className="rounded-xl bg-mist px-4 py-6 text-center text-sm text-muted">
            还没有公开笔记，去「学习笔记」写下第一条吧。
          </p>
        )}

        {!loading && !error && notes.length > 0 && (
          <ul className="space-y-4">
            {notes.map((note) => (
              <li key={note.id}>
                <a
                  href={`/notes?id=${encodeURIComponent(note.id)}`}
                  className="group block rounded-xl border border-transparent p-2 -mx-2 transition-colors hover:border-line hover:bg-[#f8faf5]"
                >
                  <span className="flex items-center gap-2 text-[11.5px] text-muted">
                    <span
                      className={`chip !h-5 !text-[11px] ${
                        note.lawMode === 'futsal' ? 'chip-teal' : note.lawMode === '11' ? 'chip-yellow' : ''
                      }`}
                    >
                      {chapterLabel(modes, note.lawMode, note.chapterSlug)}
                    </span>
                  </span>
                  <span className="mt-1.5 block text-[15px] font-semibold leading-snug text-ink transition-colors group-hover:text-grass">
                    {note.title}
                  </span>
                  <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-muted">
                    {excerpt(note.body, 96)}
                  </span>
                  <span className="mt-1.5 flex items-center gap-2 text-[12px] text-muted">
                    <span>{note.authorName}</span>
                    <span className="divider-dot" aria-hidden="true" />
                    <span className="inline-flex items-center gap-1">
                      <Clock size={12} />
                      {timeAgo(note.updatedAt)}
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card p-5 sm:p-6 lg:col-span-2">
        <div className="mb-4 flex items-end justify-between gap-3">
          <div>
            <p className="eyebrow text-grass">Editorial Posts</p>
            <h3 className="cn-title mt-1 text-xl text-ink">最新文章</h3>
            <p className="mt-1 text-[13px] text-muted">由站方编辑部在后台撰写与发布的规则解读。</p>
          </div>
        </div>

        {loading && (
          <div className="space-y-4">
            {[0, 1].map((item) => (
              <div key={item} className="flex gap-3">
                <span className="skeleton h-9 w-9 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <span className="skeleton block h-4 w-3/4" />
                  <span className="skeleton block h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && posts.length === 0 && (
          <p className="rounded-xl bg-mist px-4 py-6 text-center text-sm text-muted">
            还没有发布文章，站方编辑正在赶稿中。
          </p>
        )}

        {!loading && posts.length > 0 && (
          <ul className="divide-y divide-line">
            {posts.map((post) => (
              <li key={post.id}>
                <button
                  type="button"
                  className="group flex w-full gap-3 py-3.5 text-left first:pt-0 last:pb-0"
                  onClick={() => setOpenPost(openPost?.id === post.id ? null : post)}
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-mist text-forest">
                    <FileText size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold text-ink transition-colors group-hover:text-grass">
                      {post.title}
                    </span>
                    <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-muted">
                      {post.summary || excerpt(post.body, 120)}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
                      {post.pinned && <span className="chip chip-yellow !h-5 !text-[11px]">置顶</span>}
                      <span>{post.authorName}</span>
                      <span className="divider-dot" aria-hidden="true" />
                      <span className="inline-flex items-center gap-1">
                        <Clock size={12} />
                        {timeAgo(post.publishedAt ?? post.updatedAt)}
                      </span>
                    </span>
                  </span>
                </button>
                {openPost?.id === post.id && (
                  <div className="border-t border-line pt-4">
                    <MarkdownView markdown={post.body} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
