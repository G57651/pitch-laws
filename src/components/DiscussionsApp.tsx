import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  ChevronLeft,
  Flag,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { Avatar, BackendBadge, DemoStrip, EmptyState, MarkdownView, Spinner } from './ui';
import type {
  Comment,
  ContentStatus,
  LawMode,
  ModeChapters,
  TargetType,
  Thread,
  ThreadSort,
} from '@/lib/types';
import {
  createComment,
  createReport,
  createThread,
  deleteComment,
  deleteThread,
  getThread,
  listComments,
  listThreads,
  setCommentStatus,
  setThreadStatus,
  toggleLike,
} from '@/lib/backend';
import { chapterHref, chapterLabel, findChapter, guessLawMode } from '@/lib/chapters';
import { errorMessage, excerpt, parseTags, timeAgo } from '@/lib/format';
import { useDialogFocus } from '@/lib/use-dialog-focus';

type Scope = 'all' | '11' | 'futsal' | 'general';

interface ChapterFilter {
  mode: LawMode;
  slug: string;
}

interface Notice {
  type: 'success' | 'error' | 'info';
  text: string;
}

interface ComposerForm {
  title: string;
  body: string;
  lawMode: '' | LawMode;
  chapterSlug: string;
  tagsInput: string;
}

interface ReportTarget {
  type: TargetType;
  id: string;
  label: string;
  preview: string;
}

const REPORT_REASONS = ['不友善或攻击性言论', '垃圾广告或灌水', '错误或危险引导', '侵权或抄袭', '其他'];

const EMPTY_FORM: ComposerForm = {
  title: '',
  body: '',
  lawMode: '',
  chapterSlug: '',
  tagsInput: '',
};

function replaceUrl(url: string) {
  window.history.replaceState(null, '', url);
}

function buildUrl(params: { id?: string | null; chapterFilter?: ChapterFilter | null; scope?: Scope }): string {
  const sp = new URLSearchParams();
  if (params.id) sp.set('id', params.id);
  if (params.chapterFilter) {
    sp.set('law', params.chapterFilter.mode);
    sp.set('chapter', params.chapterFilter.slug);
  } else if (params.scope && (params.scope === '11' || params.scope === 'futsal')) {
    sp.set('law', params.scope);
  }
  const qs = sp.toString();
  return qs ? `/discussions?${qs}` : '/discussions';
}

function modeChipClass(mode: LawMode | null): string {
  if (mode === 'futsal') return 'chip-teal';
  if (mode === '11') return 'chip-yellow';
  return '';
}

function DiscussionsInner({ modes }: { modes: ModeChapters[] }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? '';

  const [threads, setThreads] = useState<Thread[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [scope, setScope] = useState<Scope>('all');
  const [chapterFilter, setChapterFilter] = useState<ChapterFilter | null>(null);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [sort, setSort] = useState<ThreadSort>('active');
  const [search, setSearch] = useState('');

  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeThread, setActiveThread] = useState<Thread | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailReloadKey, setDetailReloadKey] = useState(0);

  const [composerOpen, setComposerOpen] = useState(false);
  const [pendingCompose, setPendingCompose] = useState(false);
  const [form, setForm] = useState<ComposerForm>(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [commentBody, setCommentBody] = useState('');
  const [commentError, setCommentError] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);

  const [likeBusy, setLikeBusy] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmThreadDelete, setConfirmThreadDelete] = useState(false);
  const [confirmCommentDelete, setConfirmCommentDelete] = useState<string | null>(null);

  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);
  const [reportDetail, setReportDetail] = useState('');
  const [reportError, setReportError] = useState('');
  const [reportBusy, setReportBusy] = useState(false);

  const [notice, setNotice] = useState<Notice | null>(null);
  const [loginHref, setLoginHref] = useState('/login');

  const detailRef = useRef<HTMLDivElement>(null);
  const initialHandled = useRef(false);
  const aliveRef = useRef(true);
  const composerDialogRef = useRef<HTMLDivElement>(null);
  const composerTitleRef = useRef<HTMLInputElement>(null);
  const reportDialogRef = useRef<HTMLDivElement>(null);
  const reportReasonRef = useRef<HTMLSelectElement>(null);

  useDialogFocus(composerOpen, composerDialogRef, composerTitleRef, () => {
    if (!submitting) setComposerOpen(false);
  });
  useDialogFocus(Boolean(reportTarget), reportDialogRef, reportReasonRef, () => {
    if (!reportBusy) setReportTarget(null);
  });

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    setLoginHref(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  /* ---------- URL 参数初始化 ---------- */
  useEffect(() => {
    if (initialHandled.current) return;
    initialHandled.current = true;
    const sp = new URLSearchParams(window.location.search);
    const law = guessLawMode(sp.get('law'));
    const chapterSlug = sp.get('chapter');
    if (law && chapterSlug && findChapter(modes, law, chapterSlug)) {
      setChapterFilter({ mode: law, slug: chapterSlug });
    } else if (law) {
      setScope(law);
    }
    const id = sp.get('id');
    if (id) setActiveId(id);
    if (sp.get('new') === '1') setPendingCompose(true);
  }, [modes]);

  /* ---------- 列表加载 ---------- */
  useEffect(() => {
    if (authLoading) return;
    let alive = true;
    setListLoading(true);
    setListError('');
    const filter: Parameters<typeof listThreads>[0] = { sort };
    if (chapterFilter) {
      filter.lawMode = chapterFilter.mode;
      filter.chapterSlug = chapterFilter.slug;
    } else if (scope === '11' || scope === 'futsal') {
      filter.lawMode = scope;
    } else if (scope === 'general') {
      filter.lawMode = null;
    }
    listThreads(filter)
      .then((data) => {
        if (!alive) return;
        setThreads(data);
      })
      .catch((err) => {
        if (alive) setListError(errorMessage(err, '加载讨论列表失败，请稍后重试'));
      })
      .finally(() => {
        if (alive) setListLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [authLoading, userId, scope, chapterFilter, sort, reloadKey]);

  /* ---------- 详情加载 ---------- */
  useEffect(() => {
    if (!activeId) {
      setActiveThread(null);
      setComments([]);
      setDetailError('');
      setDetailLoading(false);
      return;
    }
    let alive = true;
    setDetailLoading(true);
    setDetailError('');
    const run = async () => {
      try {
        const thread = await getThread(activeId);
        if (!alive) return;
        if (!thread) {
          setActiveThread(null);
          setComments([]);
          setDetailError('这条讨论不存在、已被删除，或者已被隐藏。');
          return;
        }
        const list = await listComments(activeId);
        if (!alive) return;
        setActiveThread(thread);
        setComments(list);
      } catch (err) {
        if (alive) setDetailError(errorMessage(err, '加载讨论详情失败，请稍后重试'));
      } finally {
        if (alive) setDetailLoading(false);
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [activeId, userId, detailReloadKey]);

  /* ---------- 弹窗滚动锁 ---------- */
  useEffect(() => {
    if (!composerOpen && !reportTarget) return;
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = previous;
    };
  }, [composerOpen, reportTarget]);

  const scrollToDetail = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(max-width: 1023px)').matches) {
      window.setTimeout(() => {
        const el = detailRef.current;
        if (!el) return;
        const top = el.getBoundingClientRect().top + window.scrollY - 80;
        window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' });
      }, 40);
    }
  }, []);

  /* ---------- 交互 ---------- */
  const selectThread = (thread: Thread) => {
    setActiveId(thread.id);
    setActiveThread(thread);
    setComments([]);
    setDetailError('');
    setConfirmThreadDelete(false);
    setConfirmCommentDelete(null);
    setCommentError('');
    setCommentBody('');
    setNotice(null);
    replaceUrl(buildUrl({ id: thread.id, chapterFilter, scope }));
    scrollToDetail();
  };

  const closeThread = () => {
    setActiveId(null);
    setActiveThread(null);
    setComments([]);
    setDetailError('');
    replaceUrl(buildUrl({ chapterFilter, scope }));
  };

  const changeScope = (next: Scope) => {
    setScope(next);
    setChapterFilter(null);
    setTagFilter(null);
    replaceUrl(buildUrl({ id: activeId, scope: next }));
  };

  const clearChapterFilter = () => {
    setChapterFilter(null);
    setScope('all');
    replaceUrl(buildUrl({ id: activeId, scope: 'all' }));
  };

  const clearAllFilters = () => {
    setChapterFilter(null);
    setTagFilter(null);
    setSearch('');
    setScope('all');
    replaceUrl(buildUrl({ id: activeId, scope: 'all' }));
  };

  const openComposer = useCallback(() => {
    if (!user) {
      window.location.href = loginHref;
      return;
    }
    setForm({
      ...EMPTY_FORM,
      lawMode: chapterFilter?.mode ?? '',
      chapterSlug: chapterFilter?.slug ?? '',
    });
    setFormError('');
    setComposerOpen(true);
  }, [user, loginHref, chapterFilter]);

  useEffect(() => {
    if (authLoading || !pendingCompose) return;
    setPendingCompose(false);
    if (user) openComposer();
    else setNotice({ type: 'info', text: '登录后才能发起讨论，请先登录。' });
  }, [authLoading, pendingCompose, user, openComposer]);

  const submitThread = async () => {
    if (!user) {
      window.location.href = loginHref;
      return;
    }
    const title = form.title.trim();
    const body = form.body.trim();
    if (title.length < 4) {
      setFormError('标题至少需要 4 个字，说清楚你想讨论的具体问题');
      return;
    }
    if (body.length < 10) {
      setFormError('正文至少写 10 个字，补充场景、条文依据或你的理解');
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      const created = await createThread({
        title,
        body,
        lawMode: form.lawMode || null,
        chapterSlug: form.lawMode && form.chapterSlug ? form.chapterSlug : null,
        tags: parseTags(form.tagsInput),
      });
      if (!aliveRef.current) return;
      setThreads((prev) => [created, ...prev]);
      setComposerOpen(false);
      setNotice({ type: 'success', text: '讨论已发布' });

      let nextChapterFilter: ChapterFilter | null = chapterFilter;
      let nextScope: Scope = scope;
      if (chapterFilter && (created.lawMode !== chapterFilter.mode || created.chapterSlug !== chapterFilter.slug)) {
        nextChapterFilter = null;
        nextScope = created.lawMode ?? 'general';
        setChapterFilter(null);
        setScope(nextScope);
      }
      setTagFilter(null);
      setSearch('');
      setActiveId(created.id);
      setActiveThread(created);
      setComments([]);
      setDetailError('');
      replaceUrl(buildUrl({ id: created.id, chapterFilter: nextChapterFilter, scope: nextScope }));
      setReloadKey((key) => key + 1);
      scrollToDetail();
    } catch (err) {
      if (!aliveRef.current) return;
      setFormError(errorMessage(err, '发布失败，请稍后重试'));
    } finally {
      if (aliveRef.current) setSubmitting(false);
    }
  };

  const submitComment = async () => {
    if (!activeThread) return;
    if (!user) {
      window.location.href = loginHref;
      return;
    }
    const body = commentBody.trim();
    if (!body) {
      setCommentError('回复内容不能为空');
      return;
    }
    setCommentBusy(true);
    setCommentError('');
    try {
      const created = await createComment(activeThread.id, body);
      if (!aliveRef.current) return;
      setComments((prev) => [...prev, created]);
      setCommentBody('');
      setActiveThread((prev) =>
        prev ? { ...prev, replyCount: prev.replyCount + 1, lastActivityAt: created.createdAt } : prev,
      );
      setThreads((prev) =>
        prev.map((item) =>
          item.id === activeThread.id
            ? { ...item, replyCount: item.replyCount + 1, lastActivityAt: created.createdAt }
            : item,
        ),
      );
    } catch (err) {
      if (!aliveRef.current) return;
      setCommentError(errorMessage(err, '发布回复失败，请稍后重试'));
    } finally {
      if (aliveRef.current) setCommentBusy(false);
    }
  };

  const handleLike = async (targetType: TargetType, targetId: string) => {
    if (!user) {
      window.location.href = loginHref;
      return;
    }
    const key = `${targetType}:${targetId}`;
    if (likeBusy === key) return;
    setLikeBusy(key);
    try {
      const result = await toggleLike(targetType, targetId);
      if (targetType === 'thread') {
        setActiveThread((prev) =>
          prev && prev.id === targetId ? { ...prev, likedByMe: result.liked, likeCount: result.count } : prev,
        );
        setThreads((prev) =>
          prev.map((item) =>
            item.id === targetId ? { ...item, likedByMe: result.liked, likeCount: result.count } : item,
          ),
        );
      } else {
        setComments((prev) =>
          prev.map((item) =>
            item.id === targetId ? { ...item, likedByMe: result.liked, likeCount: result.count } : item,
          ),
        );
      }
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '操作失败，请稍后重试') });
    } finally {
      setLikeBusy(null);
    }
  };

  const openReport = (type: TargetType, id: string, label: string, preview: string) => {
    if (!user) {
      window.location.href = loginHref;
      return;
    }
    setReportTarget({ type, id, label, preview });
    setReportReason(REPORT_REASONS[0]);
    setReportDetail('');
    setReportError('');
  };

  const submitReport = async () => {
    if (!reportTarget) return;
    setReportBusy(true);
    setReportError('');
    try {
      await createReport({
        targetType: reportTarget.type,
        targetId: reportTarget.id,
        reason: reportReason,
        detail: reportDetail,
      });
      setReportTarget(null);
      setNotice({ type: 'success', text: '举报已提交，管理员会尽快处理。' });
    } catch (err) {
      setReportError(errorMessage(err, '提交举报失败，请稍后重试'));
    } finally {
      setReportBusy(false);
    }
  };

  const handleDeleteThread = async () => {
    if (!activeThread) return;
    setActionBusy(true);
    try {
      await deleteThread(activeThread.id);
      setThreads((prev) => prev.filter((item) => item.id !== activeThread.id));
      setActiveId(null);
      setActiveThread(null);
      setComments([]);
      setConfirmThreadDelete(false);
      replaceUrl(buildUrl({ chapterFilter, scope }));
      setNotice({ type: 'success', text: '帖子已删除' });
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '删除失败，请稍后重试') });
    } finally {
      setActionBusy(false);
    }
  };

  const handleDeleteComment = async (comment: Comment) => {
    setActionBusy(true);
    try {
      await deleteComment(comment.id);
      setComments((prev) => prev.filter((item) => item.id !== comment.id));
      setConfirmCommentDelete(null);
      setActiveThread((prev) => (prev ? { ...prev, replyCount: Math.max(0, prev.replyCount - 1) } : prev));
      setThreads((prev) =>
        prev.map((item) =>
          item.id === comment.threadId ? { ...item, replyCount: Math.max(0, item.replyCount - 1) } : item,
        ),
      );
      setNotice({ type: 'success', text: '回复已删除' });
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '删除失败，请稍后重试') });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSetThreadStatus = async (status: ContentStatus) => {
    if (!activeThread) return;
    setActionBusy(true);
    try {
      await setThreadStatus(activeThread.id, status);
      setActiveThread((prev) => (prev ? { ...prev, status } : prev));
      if (status === 'hidden') {
        setThreads((prev) => prev.filter((item) => item.id !== activeThread.id));
      }
      setDetailReloadKey((key) => key + 1);
      setReloadKey((key) => key + 1);
      setNotice({ type: 'success', text: status === 'hidden' ? '帖子已隐藏，普通用户将看不到它' : '帖子已恢复显示' });
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '操作失败，请稍后重试') });
    } finally {
      setActionBusy(false);
    }
  };

  const handleSetCommentStatus = async (comment: Comment, status: ContentStatus) => {
    setActionBusy(true);
    try {
      await setCommentStatus(comment.id, status);
      setDetailReloadKey((key) => key + 1);
      setReloadKey((key) => key + 1);
      setNotice({ type: 'success', text: status === 'hidden' ? '回复已隐藏' : '回复已恢复显示' });
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '操作失败，请稍后重试') });
    } finally {
      setActionBusy(false);
    }
  };

  /* ---------- 派生数据 ---------- */
  const visibleThreads = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return threads.filter((thread) => {
      if (tagFilter && !thread.tags.includes(tagFilter)) return false;
      if (!keyword) return true;
      const haystack = `${thread.title} ${thread.body} ${thread.authorName} ${thread.tags.join(' ')}`.toLowerCase();
      return keyword.split(/\s+/).every((term) => haystack.includes(term));
    });
  }, [threads, search, tagFilter]);

  const filterChapter = chapterFilter ? findChapter(modes, chapterFilter.mode, chapterFilter.slug) : null;
  const composerChapters = form.lawMode ? modes.find((m) => m.mode === form.lawMode)?.chapters ?? [] : [];
  const visibleCommentCount = comments.filter((item) => item.status === 'visible').length;
  const panelActive = Boolean(activeId);
  const isAdmin = user?.role === 'admin';

  const scopeTabs: Array<[Scope, string]> = [
    ['all', '全部'],
    ['11', '十一人制'],
    ['futsal', '五人制'],
    ['general', '综合'],
  ];

  return (
    <div className="shell py-8 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow text-grass">Discussion Board</p>
          <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">规则讨论区</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            围绕具体规则条款发帖、回复和点赞：把看不懂的判罚、野球场上的争议、带队训练时的疑问都拿出来聊。对事不对人，引用条款，讲清场景。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BackendBadge />
          {isAdmin && (
            <a href="/admin" className="btn btn-outline btn-sm">
              <Shield size={14} />
              管理后台
            </a>
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={openComposer}>
            <Plus size={15} />
            发起讨论
          </button>
        </div>
      </div>

      <DemoStrip className="mt-5" />

      {notice && (
        <div
          className={`notice mt-5 ${notice.type === 'success' ? 'notice-success' : notice.type === 'error' ? 'notice-error' : 'notice-info'}`}
          role="status"
        >
          {notice.text}
        </div>
      )}

      {/* 工具栏 */}
      <div className="card mt-5 p-4 sm:p-5">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="按赛制筛选讨论">
            {scopeTabs.map(([key, label]) => {
              const active = !chapterFilter && scope === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`h-8 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${
                    active ? 'bg-forest text-cream' : 'text-muted hover:bg-mist hover:text-ink'
                  }`}
                  onClick={() => changeScope(key)}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="relative min-w-[170px] flex-1 sm:flex-none">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索标题、正文或作者"
                className="input !h-9 !pl-9 text-[13px]"
                aria-label="搜索讨论"
              />
            </label>
            <label className="sr-only" htmlFor="thread-sort">
              排序方式
            </label>
            <select
              id="thread-sort"
              className="select !h-9 !w-auto text-[13px]"
              value={sort}
              onChange={(event) => setSort(event.target.value as ThreadSort)}
            >
              <option value="active">最新活动</option>
              <option value="new">最新发布</option>
              <option value="replies">回复最多</option>
            </select>
          </div>
        </div>

        {(chapterFilter || tagFilter) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[12.5px]">
            <span className="text-muted">当前筛选</span>
            {chapterFilter && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-mist px-3 py-1 font-medium text-forest">
                {filterChapter
                  ? `${chapterFilter.mode === 'futsal' ? '五人制' : '十一人制'} · 第 ${filterChapter.number} 章 ${filterChapter.title}`
                  : chapterFilter.slug}
                <button type="button" onClick={clearChapterFilter} aria-label="清除章节筛选" className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-white/70">
                  <X size={13} />
                </button>
              </span>
            )}
            {tagFilter && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-mist px-3 py-1 font-medium text-forest">
                #{tagFilter}
                <button type="button" onClick={() => setTagFilter(null)} aria-label="清除标签筛选" className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-white/70">
                  <X size={13} />
                </button>
              </span>
            )}
            <button type="button" className="text-[12px] text-muted underline hover:text-grass" onClick={clearAllFilters}>
              清除全部筛选
            </button>
          </div>
        )}
      </div>

      {/* 主区域 */}
      <div className="mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,0.86fr)_minmax(0,1.14fr)]">
        {/* 列表 */}
        <div className={`${panelActive ? 'hidden lg:block' : 'block'} space-y-3`}>
          {listError && (
            <div className="notice notice-error flex-wrap items-center justify-between gap-2" role="alert">
              <span>{listError}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setReloadKey((key) => key + 1)}>
                <RefreshCw size={13} />
                重试
              </button>
            </div>
          )}

          {listLoading && (
            <div className="space-y-3">
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="card-flat space-y-2.5 p-4">
                  <span className="skeleton block h-3 w-1/3" />
                  <span className="skeleton block h-4 w-4/5" />
                  <span className="skeleton block h-3 w-full" />
                  <span className="skeleton block h-3 w-2/3" />
                </div>
              ))}
            </div>
          )}

          {!listLoading && !listError && visibleThreads.length === 0 && (
            <EmptyState
              icon={<MessageSquare size={30} />}
              title={search.trim() || tagFilter || chapterFilter ? '没有符合条件的讨论' : '这里还没有讨论'}
              desc={
                search.trim() || tagFilter || chapterFilter
                  ? '换一个筛选条件，或者直接针对这个章节发起第一帖。'
                  : '把你在看规则时遇到的疑问发出来，懂裁判、懂教练的球友通常很快就会回复。'
              }
              action={
                <button type="button" className="btn btn-primary btn-sm" onClick={openComposer}>
                  <Plus size={15} />
                  发起讨论
                </button>
              }
            />
          )}

          {!listLoading &&
            !listError &&
            visibleThreads.map((thread) => {
              const selected = activeId === thread.id;
              return (
                <button
                  key={thread.id}
                  type="button"
                  onClick={() => selectThread(thread)}
                  className={`block w-full rounded-2xl border bg-white p-4 text-left transition-all ${
                    selected
                      ? 'border-grass shadow-[0_12px_30px_-20px_rgba(11,61,46,0.55)]'
                      : 'border-line hover:border-grass/45 hover:shadow-[0_12px_30px_-22px_rgba(11,61,46,0.45)]'
                  }`}
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className={`chip !h-5 !text-[11px] ${modeChipClass(thread.lawMode)}`}>
                      {chapterLabel(modes, thread.lawMode, thread.chapterSlug)}
                    </span>
                    {thread.tags.slice(0, 2).map((tag) => (
                      <span key={tag} className="text-[11.5px] text-[#6f8077]">
                        #{tag}
                      </span>
                    ))}
                  </span>
                  <span className="mt-2 block text-[15px] font-bold leading-snug text-ink">{thread.title}</span>
                  <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-muted">
                    {excerpt(thread.body, 110)}
                  </span>
                  <span className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <Avatar name={thread.authorName} seed={thread.userId} size="sm" />
                      <span className="font-medium text-[#3f5348]">{thread.authorName}</span>
                    </span>
                    {thread.authorRole === 'admin' && <span className="chip chip-yellow !h-4 !px-1.5 !text-[10px]">管理员</span>}
                    <span className="divider-dot" aria-hidden="true" />
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare size={11} />
                      {thread.replyCount}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <ThumbsUp size={11} />
                      {thread.likeCount}
                    </span>
                    <span className="divider-dot" aria-hidden="true" />
                    <span>{timeAgo(thread.lastActivityAt)}</span>
                  </span>
                </button>
              );
            })}
        </div>

        {/* 详情 */}
        <div ref={detailRef} className={`${panelActive ? 'block' : 'hidden lg:block'} min-w-0`}>
          {!panelActive && (
            <div className="card p-6 sm:p-7">
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-mist text-forest">
                  <MessageSquare size={18} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-[16px] font-bold text-ink">怎么在讨论区高效提问？</h2>
                  <p className="text-[12.5px] text-muted">选左侧任意话题查看完整讨论与回复</p>
                </div>
              </div>
              <ul className="mt-4 space-y-3 text-[13.5px] leading-relaxed text-[#3b4e44]">
                <li className="flex gap-2.5">
                  <span className="w-5 shrink-0 font-display text-[15px] font-bold text-grass">01</span>
                  <span>
                    <strong className="font-semibold text-ink">讲清场景：</strong>
                    十一人制还是五人制？球在哪里？谁先触球？有没有裁判鸣哨？
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="w-5 shrink-0 font-display text-[15px] font-bold text-grass">02</span>
                  <span>
                    <strong className="font-semibold text-ink">贴上你的理解：</strong>
                    先说说你查到的条款和判断，别人更容易指出分歧在哪。
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="w-5 shrink-0 font-display text-[15px] font-bold text-grass">03</span>
                  <span>
                    <strong className="font-semibold text-ink">对事不对人：</strong>
                    可以质疑判罚、质疑条文理解，但不要攻击球友；广告、灌水与人身攻击会被隐藏。
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span className="w-5 shrink-0 font-display text-[15px] font-bold text-grass">04</span>
                  <span>
                    <strong className="font-semibold text-ink">善用举报：</strong>
                    看到不友善、广告或错误引导内容，点举报并写明原因，管理员会在后台处理。
                  </span>
                </li>
              </ul>
              <div className="mt-5 grid gap-2 sm:grid-cols-2">
                <a href="/laws/11/" className="card-flat group flex items-center justify-between px-3.5 py-3 text-[13px] font-semibold text-ink transition-colors hover:border-grass/50">
                  去十一人制找条款
                  <ArrowRight size={14} className="text-muted transition-transform group-hover:translate-x-0.5" />
                </a>
                <a href="/laws/futsal/" className="card-flat group flex items-center justify-between px-3.5 py-3 text-[13px] font-semibold text-ink transition-colors hover:border-grass/50">
                  去五人制找条款
                  <ArrowRight size={14} className="text-muted transition-transform group-hover:translate-x-0.5" />
                </a>
              </div>
            </div>
          )}

          {panelActive && detailLoading && !activeThread && (
            <div className="card space-y-3 p-6">
              <span className="skeleton block h-4 w-1/3" />
              <span className="skeleton block h-6 w-4/5" />
              <span className="skeleton block h-3 w-1/2" />
              <span className="skeleton block h-3 w-full" />
              <span className="skeleton block h-3 w-full" />
              <span className="skeleton block h-3 w-2/3" />
              <Spinner label="正在加载讨论…" />
            </div>
          )}

          {panelActive && !activeThread && !detailLoading && detailError && (
            <div className="card p-6">
              <div className="notice notice-warn">{detailError}</div>
              <button type="button" className="btn btn-outline btn-sm mt-4" onClick={closeThread}>
                <ChevronLeft size={14} />
                返回讨论列表
              </button>
            </div>
          )}

          {panelActive && activeThread && (
            <div className="space-y-4">
              <article className="card p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-[12.5px] font-medium text-muted transition-colors hover:text-grass lg:hidden"
                    onClick={closeThread}
                  >
                    <ChevronLeft size={15} />
                    返回讨论列表
                  </button>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeThread.lawMode && activeThread.chapterSlug ? (
                      <a
                        href={chapterHref(activeThread.lawMode, activeThread.chapterSlug)}
                        className={`chip transition-opacity hover:opacity-80 ${modeChipClass(activeThread.lawMode)}`}
                      >
                        <BookOpen size={11} />
                        {chapterLabel(modes, activeThread.lawMode, activeThread.chapterSlug)}
                      </a>
                    ) : (
                      <span className="chip">综合讨论</span>
                    )}
                    {activeThread.status === 'hidden' && (
                      <span className="chip chip-danger">已隐藏 · 仅管理员可见</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="icon-btn !hidden !h-8 !w-8 !text-muted hover:!bg-mist lg:!inline-flex"
                    onClick={closeThread}
                    aria-label="关闭讨论详情"
                  >
                    <X size={17} />
                  </button>
                </div>

                <h2 className="cn-title mt-3 text-[21px] leading-snug text-ink sm:text-[25px]">
                  {activeThread.title}
                </h2>

                <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
                  <Avatar name={activeThread.authorName} seed={activeThread.userId} size="sm" />
                  <span className="font-semibold text-[#3f5348]">{activeThread.authorName}</span>
                  {activeThread.authorRole === 'admin' && (
                    <span className="chip chip-yellow !h-4 !px-1.5 !text-[10px]">管理员</span>
                  )}
                  <span className="divider-dot" aria-hidden="true" />
                  <span>发布于 {timeAgo(activeThread.createdAt)}</span>
                  <span className="divider-dot" aria-hidden="true" />
                  <span>最后活动 {timeAgo(activeThread.lastActivityAt)}</span>
                </div>

                <div className="mt-4 border-t border-line pt-4">
                  <MarkdownView markdown={activeThread.body} />
                </div>

                {activeThread.tags.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-1.5">
                    {activeThread.tags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className={`tag-btn ${tagFilter === tag ? 'is-active' : ''}`}
                        onClick={() => {
                          setTagFilter(tagFilter === tag ? null : tag);
                          setNotice({ type: 'info', text: tagFilter === tag ? '已取消标签筛选' : `已按标签 #${tag} 筛选左侧列表` });
                        }}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>
                )}

                <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
                  <button
                    type="button"
                    className={`btn btn-sm ${activeThread.likedByMe ? 'btn-primary' : 'btn-outline'}`}
                    disabled={likeBusy === `thread:${activeThread.id}`}
                    onClick={() => void handleLike('thread', activeThread.id)}
                    aria-pressed={activeThread.likedByMe}
                  >
                    <ThumbsUp size={14} />
                    {activeThread.likedByMe ? '已赞' : '有帮助'} · {activeThread.likeCount}
                  </button>

                  {(!user || user.id !== activeThread.userId) && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        openReport('thread', activeThread.id, activeThread.title, excerpt(activeThread.body, 100))
                      }
                    >
                      <Flag size={14} />
                      举报
                    </button>
                  )}

                  {(isAdmin || (user && user.id === activeThread.userId)) &&
                    (confirmThreadDelete ? (
                      <span className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={actionBusy}
                          onClick={() => void handleDeleteThread()}
                        >
                          {actionBusy ? '处理中…' : '确认删除？'}
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmThreadDelete(false)}>
                          取消
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm !text-[#a3362d] hover:!bg-[#fceeed]"
                        onClick={() => setConfirmThreadDelete(true)}
                      >
                        <Trash2 size={14} />
                        删除
                      </button>
                    ))}

                  {isAdmin && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm ml-auto"
                      disabled={actionBusy}
                      onClick={() => void handleSetThreadStatus(activeThread.status === 'hidden' ? 'visible' : 'hidden')}
                    >
                      <Shield size={14} />
                      {activeThread.status === 'hidden' ? '恢复显示' : '隐藏帖子'}
                    </button>
                  )}
                </div>
              </article>

              {/* 回复区 */}
              <section className="card p-5 sm:p-6">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[16px] font-bold text-ink">
                    回复
                    <span className="ml-1.5 font-display text-[17px] font-semibold text-grass">
                      {activeThread.replyCount}
                    </span>
                  </h3>
                  {comments.length > visibleCommentCount && (
                    <span className="chip chip-danger !h-5 !text-[11px]">含已隐藏回复</span>
                  )}
                </div>

                <div className="mt-4 space-y-4">
                  {comments.length === 0 && !detailLoading && (
                    <p className="rounded-xl bg-mist px-4 py-5 text-center text-[13px] text-muted">
                      还没有回复，来写下第一条观点吧。
                    </p>
                  )}

                  {comments.map((comment, index) => {
                    const own = user && user.id === comment.userId;
                    const hidden = comment.status === 'hidden';
                    const collapsed = hidden && !isAdmin;
                    if (collapsed) return null;
                    return (
                      <div
                        key={comment.id}
                        className={`rounded-2xl border p-4 ${
                          hidden ? 'border-dashed border-line bg-[#f8f8f5]' : 'border-line bg-[#fbfbf8]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
                          <Avatar name={comment.authorName} seed={comment.userId} size="sm" />
                          <span className="font-semibold text-[#3f5348]">{comment.authorName}</span>
                          {comment.authorRole === 'admin' && (
                            <span className="chip chip-yellow !h-4 !px-1.5 !text-[10px]">管理员</span>
                          )}
                          <span className="divider-dot" aria-hidden="true" />
                          <span>{timeAgo(comment.createdAt)}</span>
                          <span className="font-display text-[11px] tracking-wider text-[#9aa79e]">#{index + 1}</span>
                          {hidden && <span className="chip chip-danger !h-4 !px-1.5 !text-[10px]">已隐藏</span>}
                        </div>

                        <p className="mt-2.5 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[#26362e]">
                          {comment.body}
                        </p>

                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            className={`btn btn-sm !h-8 ${comment.likedByMe ? 'btn-primary' : 'btn-ghost'}`}
                            disabled={likeBusy === `comment:${comment.id}`}
                            onClick={() => void handleLike('comment', comment.id)}
                            aria-pressed={comment.likedByMe}
                          >
                            <ThumbsUp size={13} />
                            {comment.likeCount > 0 ? comment.likeCount : '赞'}
                          </button>

                          {(!user || !own) && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm !h-8"
                              onClick={() =>
                                openReport('comment', comment.id, `${comment.authorName} 的回复`, excerpt(comment.body, 100))
                              }
                            >
                              <Flag size={13} />
                              举报
                            </button>
                          )}

                          {(isAdmin || own) &&
                            (confirmCommentDelete === comment.id ? (
                              <span className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm !h-8"
                                  disabled={actionBusy}
                                  onClick={() => void handleDeleteComment(comment)}
                                >
                                  确认删除？
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm !h-8"
                                  onClick={() => setConfirmCommentDelete(null)}
                                >
                                  取消
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm !h-8 !text-[#a3362d] hover:!bg-[#fceeed]"
                                onClick={() => setConfirmCommentDelete(comment.id)}
                              >
                                <Trash2 size={13} />
                                删除
                              </button>
                            ))}

                          {isAdmin && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm !h-8 ml-auto"
                              disabled={actionBusy}
                              onClick={() => void handleSetCommentStatus(comment, hidden ? 'visible' : 'hidden')}
                            >
                              <Shield size={13} />
                              {hidden ? '恢复显示' : '隐藏回复'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 回复输入 */}
                <div className="mt-5 border-t border-line pt-4">
                  {user ? (
                    <>
                      <label className="label" htmlFor="comment-body">
                        写下你的回复
                      </label>
                      <textarea
                        id="comment-body"
                        value={commentBody}
                        onChange={(event) => {
                          setCommentBody(event.target.value);
                          if (commentError) setCommentError('');
                        }}
                        placeholder="补充条文依据、比赛场景或你的判罚理解……"
                        className="textarea min-h-[96px]"
                        rows={3}
                        maxLength={2000}
                      />
                      {commentError && <p className="field-error">{commentError}</p>}
                      <div className="mt-2 flex items-center justify-between gap-3">
                        <span className="text-[11.5px] text-muted">{commentBody.length} / 2000</span>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={commentBusy}
                          onClick={() => void submitComment()}
                        >
                          <Send size={14} />
                          {commentBusy ? '发布中…' : '发布回复'}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-mist px-4 py-4">
                      <p className="text-[13px] text-[#3b4e44]">登录后即可回复、点赞和举报，一起把规则聊透。</p>
                      <a href={loginHref} className="btn btn-primary btn-sm">
                        登录 / 注册
                        <ArrowRight size={14} />
                      </a>
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      </div>

      {/* 发帖弹窗 */}
      {composerOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !submitting) setComposerOpen(false);
          }}
        >
          <div
            ref={composerDialogRef}
            className="modal-panel anim-pop"
            role="dialog"
            aria-modal="true"
            aria-labelledby="composer-title"
            tabIndex={-1}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
              <div>
                <p className="eyebrow text-grass">New Discussion</p>
                <h2 id="composer-title" className="cn-title mt-1 text-xl text-ink">
                  发起讨论
                </h2>
              </div>
              <button
                type="button"
                className="icon-btn !h-8 !w-8 !text-muted hover:!bg-mist"
                onClick={() => setComposerOpen(false)}
                aria-label="关闭发帖弹窗"
                disabled={submitting}
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 px-5 py-5 sm:px-6">
              <div>
                <label className="label" htmlFor="thread-title">
                  标题
                </label>
                <input
                  ref={composerTitleRef}
                  id="thread-title"
                  type="text"
                  value={form.title}
                  onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
                  placeholder="例如：五人制第 6 次累计犯规，门将站位有距离要求吗？"
                  className="input"
                  maxLength={120}
                  autoComplete="off"
                />
              </div>

              <div>
                <label className="label" htmlFor="thread-body">
                  正文<span className="label-note">支持 Markdown，讲清比赛场景与你的理解</span>
                </label>
                <textarea
                  id="thread-body"
                  value={form.body}
                  onChange={(event) => setForm((prev) => ({ ...prev, body: event.target.value }))}
                  placeholder={'发生了什么？涉及哪条规则？你的理解是什么？\n\n例如：\n- 赛制：五人制\n- 场景：对方第 6 次累计犯规……\n- 我的疑问：……'}
                  className="textarea min-h-[170px]"
                  rows={7}
                  maxLength={10000}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="thread-mode">
                    关联赛制
                  </label>
                  <select
                    id="thread-mode"
                    className="select"
                    value={form.lawMode}
                    onChange={(event) => {
                      const value = event.target.value as '' | LawMode;
                      setForm((prev) => ({ ...prev, lawMode: value, chapterSlug: '' }));
                    }}
                  >
                    <option value="">综合讨论（不关联）</option>
                    <option value="11">十一人制</option>
                    <option value="futsal">五人制</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="thread-chapter">
                    关联章节
                  </label>
                  <select
                    id="thread-chapter"
                    className="select"
                    value={form.chapterSlug}
                    disabled={!form.lawMode}
                    onChange={(event) => setForm((prev) => ({ ...prev, chapterSlug: event.target.value }))}
                  >
                    <option value="">{form.lawMode ? '不指定章节' : '请先选择赛制'}</option>
                    {composerChapters.map((chapter) => (
                      <option key={chapter.slug} value={chapter.slug}>
                        第 {chapter.number} 章 {chapter.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="label" htmlFor="thread-tags">
                  标签<span className="label-note">用逗号分隔，最多 6 个</span>
                </label>
                <input
                  id="thread-tags"
                  type="text"
                  value={form.tagsInput}
                  onChange={(event) => setForm((prev) => ({ ...prev, tagsInput: event.target.value }))}
                  placeholder="越位, 判罚, 野球场"
                  className="input"
                  autoComplete="off"
                />
              </div>

              {formError && (
                <div className="notice notice-error" role="alert">
                  {formError}
                </div>
              )}

              <p className="rounded-xl bg-mist px-3.5 py-2.5 text-[12px] leading-relaxed text-muted">
                发布即表示你同意：对事不对人、不发布广告与人身攻击内容。违规内容可能被管理员隐藏，并保留举报记录。
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-[#f8f9f5] px-5 py-4 sm:px-6">
              <span className="text-[12px] text-muted">将以「{user?.displayName}」身份发布</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setComposerOpen(false)}
                  disabled={submitting}
                >
                  取消
                </button>
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void submitThread()} disabled={submitting}>
                  <Send size={14} />
                  {submitting ? '发布中…' : '发布讨论'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 举报弹窗 */}
      {reportTarget && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !reportBusy) setReportTarget(null);
          }}
        >
          <div
            ref={reportDialogRef}
            className="modal-panel anim-pop max-w-lg"
            role="dialog"
            aria-modal="true"
            aria-labelledby="report-title"
            tabIndex={-1}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
              <div>
                <p className="eyebrow text-[#a3362d]">Report</p>
                <h2 id="report-title" className="cn-title mt-1 text-xl text-ink">
                  举报{reportTarget.type === 'thread' ? '帖子' : '回复'}
                </h2>
              </div>
              <button
                type="button"
                className="icon-btn !h-8 !w-8 !text-muted hover:!bg-mist"
                onClick={() => setReportTarget(null)}
                aria-label="关闭举报弹窗"
                disabled={reportBusy}
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-4 px-5 py-5">
              <div className="rounded-xl border border-line bg-[#fbfbf8] p-3.5">
                <p className="text-[12px] text-muted">被举报内容</p>
                <p className="mt-1 text-[13.5px] font-semibold text-ink">{reportTarget.label}</p>
                <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-muted">{reportTarget.preview}</p>
              </div>

              <div>
                <label className="label" htmlFor="report-reason">
                  举报原因
                </label>
                <select
                  ref={reportReasonRef}
                  id="report-reason"
                  className="select"
                  value={reportReason}
                  onChange={(event) => setReportReason(event.target.value)}
                >
                  {REPORT_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {reason}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="label" htmlFor="report-detail">
                  补充说明<span className="label-note">选填，最多 500 字</span>
                </label>
                <textarea
                  id="report-detail"
                  value={reportDetail}
                  onChange={(event) => setReportDetail(event.target.value)}
                  placeholder="请说明具体哪句话或哪个行为违反了讨论规范，方便管理员判断。"
                  className="textarea min-h-[96px]"
                  rows={3}
                  maxLength={500}
                />
              </div>

              {reportError && (
                <div className="notice notice-error" role="alert">
                  {reportError}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line bg-[#f8f9f5] px-5 py-4">
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setReportTarget(null)} disabled={reportBusy}>
                取消
              </button>
              <button type="button" className="btn btn-danger btn-sm" onClick={() => void submitReport()} disabled={reportBusy}>
                <Flag size={14} />
                {reportBusy ? '提交中…' : '提交举报'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DiscussionsApp({ modes }: { modes: ModeChapters[] }) {
  return (
    <AuthProvider>
      <DiscussionsInner modes={modes} />
    </AuthProvider>
  );
}
