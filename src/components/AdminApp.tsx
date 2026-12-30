import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Flag,
  LayoutDashboard,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Save,
  Search,
  Shield,
  ShieldAlert,
  ThumbsUp,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { Avatar, BackendBadge, DemoStrip, EmptyState, MarkdownView, Spinner } from './ui';
import type {
  Comment,
  AdminSummary,
  ContentStatus,
  LawMode,
  ModeChapters,
  Post,
  PostInput,
  PostStatus,
  Report,
  Role,
  TargetType,
  Thread,
} from '@/lib/types';
import {
  createPost,
  deleteChapterOverride,
  deleteComment,
  deleteThread,
  deleteNoteByAdmin,
  deletePost,
  deleteUserByAdmin,
  getAdminOverview,
  isDemoMode,
  listAdminChapterOverrides,
  listAdminPosts,
  listAdminNotes,
  listAdminUsers,
  listComments,
  listThreads,
  saveChapterOverride,
  updateCommentByAdmin,
  updateThreadByAdmin,
  resolveReport,
  setAdminNoteVisibility,
  setCommentStatus,
  setThreadStatus,
  signOut,
  updatePost,
} from '@/lib/backend';
import { chapterLabel } from '@/lib/chapters';
import { errorMessage, excerpt, formatDate, formatDateTime, parseTags, timeAgo } from '@/lib/format';
import { renderLawEditorHtml, serializeLawEditor } from '@/lib/law-editor';
import { renderLawPreview } from '@/lib/markdown';
import { DEMO_PASSWORD } from '@/lib/demo-data';

interface Notice {
  type: 'success' | 'error' | 'info';
  text: string;
}

type AdminTab = 'dashboard' | 'posts' | 'chapters' | 'notes' | 'users' | 'threads' | 'reports';
type ReportView = 'all' | 'open' | 'done';

const EMPTY_POST: PostInput = {
  title: '',
  summary: '',
  body: '',
  coverImage: '',
  tags: [],
  status: 'draft',
  pinned: false,
};

const TABS: Array<{ key: AdminTab; label: string; Icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', label: '总览', Icon: LayoutDashboard },
  { key: 'posts', label: '文章', Icon: FileText },
  { key: 'chapters', label: '规则章节', Icon: ScrollText },
  { key: 'notes', label: '笔记', Icon: BookOpen },
  { key: 'users', label: '注册用户', Icon: Users },
  { key: 'threads', label: '讨论与回复', Icon: MessageSquare },
  { key: 'reports', label: '举报', Icon: Flag },
];

function AdminInner({ modes }: { modes: ModeChapters[] }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? '';
  const isAdmin = user?.role === 'admin';

  const [tab, setTab] = useState<AdminTab>('dashboard');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const runAction = async (key: string, task: () => Promise<void>, successText: string) => {
    if (actionKey) return;
    setActionKey(key);
    try {
      await task();
      if (!aliveRef.current) return;
      setNotice({ type: 'success', text: successText });
    } catch (err) {
      if (!aliveRef.current) return;
      setNotice({ type: 'error', text: errorMessage(err, '操作失败，请稍后重试') });
    } finally {
      if (aliveRef.current) setActionKey(null);
    }
  };

  const handleSwitchAccount = async () => {
    try {
      await signOut();
      window.location.href = '/admin-login';
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '退出登录失败，请稍后重试') });
    }
  };

  if (authLoading) {
    return (
      <div className="shell py-16">
        <Spinner label="正在读取登录状态…" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="shell py-10 sm:py-14">
        <AdminGate
          title="请先登录管理员账号"
          desc={
            isDemoMode
              ? `演示模式下可在管理员入口使用 admin / ${DEMO_PASSWORD} 登录体验。`
              : '管理后台只对管理员开放，请从独立的“管理员入口”使用管理员凭据登录。'
          }
          tone="neutral"
          action={
            <a href="/admin-login" className="btn btn-primary shrink-0">
              前往管理员入口
              <ArrowRight size={15} />
            </a>
          }
        />
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="shell py-10 sm:py-14">
        <AdminGate
          title="当前账号没有管理员权限"
          desc={`你正在以「${user.displayName}」（@${user.username || user.email}）登录，角色为普通成员。请退出后从管理员入口使用管理员凭据登录。`}
          tone="danger"
          action={
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSwitchAccount()}>
                切换账号
              </button>
              <a href="/" className="btn btn-outline btn-sm">
                返回首页
              </a>
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="shell py-8 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow text-grass">Editorial Console</p>
          <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">管理后台</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            以博客后台的方式管理站点：撰写与发布文章、查看注册用户、维护讨论区内容，并处理举报。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BackendBadge />
          <a href="/" className="btn btn-outline btn-sm">
            <ExternalLink size={14} />
            查看站点
          </a>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleSwitchAccount()}>
            退出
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

      <nav className="mt-6 flex flex-wrap gap-1 rounded-2xl border border-line bg-white p-1.5" aria-label="后台模块">
        {TABS.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            aria-current={tab === key ? 'page' : undefined}
            className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[13.5px] font-semibold transition-colors ${
              tab === key ? 'bg-forest text-cream' : 'text-muted hover:bg-mist hover:text-ink'
            }`}
            onClick={() => setTab(key)}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>

      <div className="mt-5" key={userId}>
        {tab === 'dashboard' && <DashboardTab onJump={setTab} />}
        {tab === 'posts' && (
          <PostsTab runAction={runAction} actionKey={actionKey} notice={setNotice} />
        )}
        {tab === 'chapters' && (
          <ChaptersTab runAction={runAction} actionKey={actionKey} modes={modes} />
        )}
        {tab === 'notes' && <NotesTab runAction={runAction} actionKey={actionKey} modes={modes} />}
        {tab === 'users' && (
          <UsersTab runAction={runAction} actionKey={actionKey} currentUserId={userId} />
        )}
        {tab === 'threads' && <ThreadsTab runAction={runAction} actionKey={actionKey} />}
        {tab === 'reports' && <ReportsTab runAction={runAction} actionKey={actionKey} />}
      </div>
    </div>
  );
}

function AdminGate({
  title,
  desc,
  tone,
  action,
}: {
  title: string;
  desc: string;
  tone: 'neutral' | 'danger';
  action: React.ReactNode;
}) {
  const danger = tone === 'danger';
  return (
    <div className="card flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
      <div className="flex items-start gap-3">
        <span
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${danger ? 'bg-[#fceeed] text-[#a3362d]' : 'bg-mist text-forest'}`}
        >
          {danger ? <ShieldAlert size={20} aria-hidden="true" /> : <Shield size={20} aria-hidden="true" />}
        </span>
        <div>
          <h2 className="text-[16px] font-bold text-ink">{title}</h2>
          <p className="mt-1 text-[13.5px] leading-relaxed text-muted">{desc}</p>
        </div>
      </div>
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 总览                                                                 */
/* ------------------------------------------------------------------ */

function useAdminData<T>(loader: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    loader()
      .then((next) => {
        if (alive) setData(next);
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err, '加载数据失败，请稍后重试'));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, reloadKey]);

  return { data, loading, error, reload: () => setReloadKey((value) => value + 1) };
}

function LoadingCard({ label }: { label: string }) {
  return (
    <div className="card mt-5 p-8">
      <Spinner label={label} />
    </div>
  );
}

function ErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="card mt-5 p-6">
      <div className="notice notice-error flex-wrap items-center justify-between gap-2" role="alert">
        <span>{message}</span>
        <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
          <RefreshCw size={13} />
          重试
        </button>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  hint,
  Icon,
  tone,
  onClick,
}: {
  label: string;
  value: number;
  hint?: string;
  Icon: typeof LayoutDashboard;
  tone: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tone}`}>
        <Icon size={19} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="font-display text-[28px] font-bold leading-none text-ink">{value}</p>
        <p className="mt-1 text-[12px] text-muted">{label}</p>
        {hint && <p className="mt-0.5 truncate text-[11.5px] text-[#7c8a80]">{hint}</p>}
      </div>
    </>
  );
  const className = 'card flex items-center gap-3.5 p-4 text-left transition-colors';
  return onClick ? (
    <button type="button" className={`${className} hover:border-grass/50`} onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
}

function DashboardTab({ onJump }: { onJump: (tab: AdminTab) => void }) {
  const { data, loading, error, reload } = useAdminData(
    () => listAdminUsers(),
    [],
  );
  const overview = useAdminData(() => getAdminOverview(), []);

  if (loading && !data) return <LoadingCard label="正在加载站点概览…" />;
  if (error && !data) return <ErrorCard message={error} onRetry={reload} />;
  const summary: AdminSummary | undefined = data?.summary;
  const openReports = (overview.data?.reports ?? []).filter((report) => report.status === 'open');

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="注册用户" value={summary?.users ?? 0} hint={`管理员 ${summary?.admins ?? 0} 人`} Icon={Users} tone="text-[#14532d] bg-[#eaf5ec]" onClick={() => onJump('users')} />
        <StatCard label="已发布文章" value={summary?.publishedPosts ?? 0} hint={`草稿 ${(summary?.posts ?? 0) - (summary?.publishedPosts ?? 0)} 篇`} Icon={FileText} tone="text-[#735509] bg-[#fdf3d2]" onClick={() => onJump('posts')} />
        <StatCard label="讨论帖" value={summary?.threads ?? 0} hint={`隐藏 ${summary?.hiddenThreads ?? 0} · 回复 ${summary?.comments ?? 0}`} Icon={MessageSquare} tone="text-[#0d5f55] bg-[#e3f4f1]" onClick={() => onJump('threads')} />
        <StatCard label="章节编辑" value={overview.data?.editedChapters ?? 0} hint="后台已覆盖的章节数" Icon={ScrollText} tone="text-[#3d3358] bg-[#f1edf8]" onClick={() => onJump('chapters')} />
        <StatCard label="待处理举报" value={summary?.openReports ?? openReports.length} hint="点击处理" Icon={Flag} tone="text-[#8a5a0a] bg-[#fdf5e3]" onClick={() => onJump('reports')} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <section className="card p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
              <FileText size={17} className="text-grass" aria-hidden="true" />
              最近文章
            </h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onJump('posts')}>
              全部文章
              <ArrowRight size={13} />
            </button>
          </div>
          <RecentPosts onJump={onJump} />
        </section>

        <section className="card p-5">
          <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
            <Clock size={16} className="text-grass" aria-hidden="true" />
            账号健康
          </h2>
          <dl className="mt-4 space-y-3 text-[13px]">
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#f8faf5] px-3.5 py-2.5">
              <dt className="text-muted">超过 90 天未登录</dt>
              <dd className="font-display text-[17px] font-bold text-ink">{summary?.inactiveUsers ?? 0}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#f8faf5] px-3.5 py-2.5">
              <dt className="text-muted">已隐藏帖子 / 回复</dt>
              <dd className="font-display text-[17px] font-bold text-ink">
                {summary?.hiddenThreads ?? 0} / {summary?.hiddenComments ?? 0}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#f8faf5] px-3.5 py-2.5">
              <dt className="text-muted">全部文章</dt>
              <dd className="font-display text-[17px] font-bold text-ink">{summary?.posts ?? 0}</dd>
            </div>
          </dl>
          <p className="mt-4 text-[12px] leading-relaxed text-muted">
            普通账号连续 90 天未登录会被自动清理，管理员账号不参与清理。
          </p>
        </section>
      </div>
    </div>
  );
}

function RecentPosts({ onJump }: { onJump: (tab: AdminTab) => void }) {
  const { data, loading, error } = useAdminData(() => listAdminPosts(), []);
  if (loading && !data) return <p className="mt-4 text-[13px] text-muted">正在加载…</p>;
  if (error) return <p className="mt-4 text-[13px] text-[#a3362d]">{error}</p>;
  const posts = (data ?? []).slice(0, 5);
  if (!posts.length) {
    return (
      <div className="mt-4 rounded-xl border border-dashed border-line px-4 py-6 text-center">
        <p className="text-[13px] text-muted">还没有文章。</p>
        <button type="button" className="btn btn-primary btn-sm mt-3" onClick={() => onJump('posts')}>
          <Plus size={14} />
          写第一篇文章
        </button>
      </div>
    );
  }
  return (
    <ul className="mt-4 divide-y divide-line">
      {posts.map((post) => (
        <li key={post.id} className="flex items-start gap-3 py-3">
          <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: post.status === 'published' ? 'var(--color-grass)' : '#c9a227' }} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-semibold text-ink">{post.title}</p>
            <p className="mt-0.5 text-[12px] text-muted">
              {post.status === 'published' ? '已发布' : '草稿'} · {timeAgo(post.updatedAt)} · {post.authorName}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* 文章管理                                                             */
/* ------------------------------------------------------------------ */

function PostsTab({
  runAction,
  actionKey,
  notice,
}: {
  runAction: (key: string, task: () => Promise<void>, successText: string) => Promise<void>;
  actionKey: string | null;
  notice: (value: Notice | null) => void;
}) {
  const { data, loading, error, reload } = useAdminData(() => listAdminPosts(), []);
  const [statusFilter, setStatusFilter] = useState<'all' | PostStatus>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Post | null>(null);
  const [draft, setDraft] = useState<PostInput>(EMPTY_POST);
  const [tagText, setTagText] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [preview, setPreview] = useState(false);

  const posts = useMemo(() => {
    const list = data ?? [];
    const keyword = query.trim().toLowerCase();
    return list.filter((post) => {
      if (statusFilter !== 'all' && post.status !== statusFilter) return false;
      if (!keyword) return true;
      return `${post.title} ${post.summary} ${post.tags.join(' ')}`.toLowerCase().includes(keyword);
    });
  }, [data, statusFilter, query]);

  const openNew = () => {
    setEditing(null);
    setDraft(EMPTY_POST);
    setTagText('');
    setFormError('');
    setPreview(false);
  };

  const openEdit = (post: Post) => {
    setEditing(post);
    setDraft({
      title: post.title,
      summary: post.summary,
      body: post.body,
      coverImage: post.coverImage,
      tags: post.tags,
      status: post.status,
      pinned: post.pinned,
    });
    setTagText(post.tags.join('，'));
    setFormError('');
    setPreview(false);
    window.scrollTo({ top: 0 });
  };

  const save = async (nextStatus?: PostStatus) => {
    setFormError('');
    const payload: PostInput = {
      ...draft,
      title: draft.title.trim(),
      summary: draft.summary.trim(),
      body: draft.body.trim(),
      coverImage: draft.coverImage.trim(),
      tags: parseTags(tagText),
      status: nextStatus ?? draft.status,
    };
    if (payload.title.length < 2) return setFormError('标题至少需要 2 个字');
    if (!payload.body) return setFormError('正文不能为空');
    setSaving(true);
    try {
      if (editing) await updatePost(editing.id, payload);
      else await createPost(payload);
      notice({
        type: 'success',
        text: payload.status === 'published' ? '文章已发布' : '草稿已保存',
      });
      setEditing(null);
      setDraft(EMPTY_POST);
      setTagText('');
      reload();
    } catch (err) {
      setFormError(errorMessage(err, '保存文章失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const editingOpen = editing !== null || draft.title || draft.body;

  return (
    <div className="space-y-5">
      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-bold text-ink">{editing ? '编辑文章' : '写新文章'}</h2>
            <p className="mt-1 text-[12.5px] text-muted">
              支持 Markdown 正文。发布后文章会出现在首页「最新文章」卡片，并可在后台随时下线或删除。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {editingOpen && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={openNew}>
                <X size={14} />
                清空
              </button>
            )}
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setPreview((value) => !value)} disabled={!draft.body.trim()}>
              {preview ? <EyeOff size={14} /> : <Eye size={14} />}
              {preview ? '返回编辑' : '预览'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" disabled={saving} onClick={() => void save('draft')}>
              <Save size={14} />
              {saving ? '保存中…' : '存为草稿'}
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => void save('published')}>
              <Check size={14} />
              {saving ? '发布中…' : '发布'}
            </button>
          </div>
        </div>

        {formError && <div className="notice notice-error mt-4" role="alert">{formError}</div>}

        {preview ? (
          <article className="mt-5 rounded-2xl border border-line bg-white p-5 sm:p-7">
            <p className="eyebrow text-grass">预览</p>
            <h3 className="cn-title mt-2 text-[26px] text-ink">{draft.title || '未命名文章'}</h3>
            {draft.summary && <p className="mt-2 text-[14px] leading-relaxed text-muted">{draft.summary}</p>}
            <div className="mt-5">
              <MarkdownView markdown={draft.body} className="text-[15px] leading-relaxed text-[#2a3a31]" />
            </div>
          </article>
        ) : (
          <div className="mt-4 grid gap-3">
            <div>
              <label className="label" htmlFor="post-title">标题</label>
              <input
                id="post-title"
                className="input"
                value={draft.title}
                maxLength={140}
                placeholder="例如：2026/27 手球规则到底改了什么？"
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-[1.2fr_1fr]">
              <div>
                <label className="label" htmlFor="post-tags">标签（逗号分隔，最多 6 个）</label>
                <input
                  id="post-tags"
                  className="input"
                  value={tagText}
                  placeholder="手球，越位，五人制"
                  onChange={(event) => setTagText(event.target.value)}
                />
              </div>
              <div>
                <label className="label" htmlFor="post-cover">封面图地址（可选）</label>
                <input
                  id="post-cover"
                  className="input"
                  value={draft.coverImage}
                  placeholder="/book/11-p059.webp 或 https://…"
                  onChange={(event) => setDraft({ ...draft, coverImage: event.target.value })}
                />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="post-summary">摘要（可选，列表页展示）</label>
              <textarea
                id="post-summary"
                className="input min-h-[72px] resize-y"
                value={draft.summary}
                maxLength={300}
                placeholder="一句话说明这篇讲什么"
                onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
              />
            </div>
            <div>
              <label className="label" htmlFor="post-body">正文（Markdown）</label>
              <textarea
                id="post-body"
                className="input min-h-[320px] resize-y font-mono text-[13.5px] leading-relaxed"
                value={draft.body}
                maxLength={40000}
                placeholder={'## 小标题\n\n正文段落，支持 **加粗**、列表和 [链接](/laws/11/offside/)。'}
                onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              />
            </div>
            <label className="inline-flex w-fit items-center gap-2 text-[13px] text-[#3b4e44]">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--color-grass)]"
                checked={draft.pinned}
                onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })}
              />
              <Pin size={13} />
              在博客列表置顶
            </label>
          </div>
        )}
      </section>

      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
            <FileText size={17} className="text-grass" aria-hidden="true" />
            全部文章
            <span className="font-display text-[15px] font-semibold text-grass">{(data ?? []).length}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', '全部'],
                ['published', '已发布'],
                ['draft', '草稿'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`tag-btn ${statusFilter === key ? 'is-active' : ''}`}
                onClick={() => setStatusFilter(key)}
              >
                {label}
              </button>
            ))}
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                className="input !h-9 w-52 !pl-9 text-[13px]"
                placeholder="搜索标题或标签"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>
        </div>

        {loading && !data ? (
          <div className="py-8"><Spinner label="正在加载文章…" /></div>
        ) : error ? (
          <div className="notice notice-error mt-4" role="alert">{error}</div>
        ) : posts.length === 0 ? (
          <EmptyState
            icon={<FileText size={28} />}
            title={query || statusFilter !== 'all' ? '没有符合条件的文章' : '还没有文章'}
            desc="在上方写第一篇，发布后会出现在博客列表。"
          />
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {posts.map((post) => {
              const busy = actionKey !== null;
              return (
                <li key={post.id} className="flex flex-wrap items-start gap-3 py-4">
                  {post.coverImage ? (
                    <img src={post.coverImage} alt="" className="h-16 w-24 shrink-0 rounded-lg object-cover" loading="lazy" />
                  ) : (
                    <span className="flex h-16 w-24 shrink-0 items-center justify-center rounded-lg bg-mist text-[#9aab9f]">
                      <FileText size={20} aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-[15px] font-bold text-ink">{post.title}</p>
                      {post.pinned && <span className="chip chip-yellow !h-5 !text-[11px]">置顶</span>}
                      <span className={`chip !h-5 !text-[11px] ${post.status === 'published' ? 'chip-teal' : ''}`}>
                        {post.status === 'published' ? '已发布' : '草稿'}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">
                      {post.summary || excerpt(post.body, 120)}
                    </p>
                    <p className="mt-1 text-[12px] text-muted">
                      {post.authorName} · 更新于 {formatDateTime(post.updatedAt)}
                      {post.status === 'published' && post.publishedAt ? ` · 发布于 ${formatDate(post.publishedAt)}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => openEdit(post)}>
                      <Pencil size={13} />
                      编辑
                    </button>
                    {post.status === 'published' ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy}
                        onClick={() => void runAction(`post-hide:${post.id}`, () => updatePost(post.id, { status: 'draft' }).then(() => undefined), '已转为草稿，站点不再显示').then(reload)}
                      >
                        <EyeOff size={13} />
                        下线
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy}
                        onClick={() => void runAction(`post-pub:${post.id}`, () => updatePost(post.id, { status: 'published' }).then(() => undefined), '文章已发布').then(reload)}
                      >
                        <Check size={13} />
                        发布
                      </button>
                    )}
                    {post.status === 'published' && (
                      <a href="/" className="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer">
                        <ExternalLink size={13} />
                        首页查看
                      </a>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm text-[#a3362d]"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`确定删除《${post.title}》？删除后无法恢复。`)) return;
                        void runAction(`post-del:${post.id}`, () => deletePost(post.id), '文章已删除').then(reload);
                      }}
                    >
                      <Trash2 size={13} />
                      删除
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 规则章节内容管理（博客式 CMS：直接管理各章正文）                       */
/* ------------------------------------------------------------------ */

interface ChaptersTabProps {
  runAction: (key: string, task: () => Promise<void>, successText: string) => Promise<void>;
  actionKey: string | null;
  modes: ModeChapters[];
}

function ChaptersTab({ runAction, actionKey, modes }: ChaptersTabProps) {
  const { data: overrides, loading, error, reload } = useAdminData(
    () => listAdminChapterOverrides(),
    [],
  );
  const [modeFilter, setModeFilter] = useState<'all' | '11' | 'futsal'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{ mode: LawMode; slug: string } | null>(null);
  const [draftBody, setDraftBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [preview, setPreview] = useState(false);
  const busy = actionKey !== null;
  const editorRef = useRef<HTMLElement | null>(null);
  const editorBoxRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const pendingScroll = useRef<{ sectionId: string | null } | null>(null);
  const pendingEditorTarget = useRef<string | null>(null);
  const [editorNonce, setEditorNonce] = useState(0);

  const chapters = useMemo(() => {
    const all = modes.flatMap((group) =>
      group.chapters.map((chapter) => ({
        mode: group.mode,
        number: chapter.number,
        slug: chapter.slug,
        title: chapter.title,
        summary: chapter.summary,
        sections: chapter.sections.length,
      })),
    );
    const keyword = query.trim().toLowerCase();
    return all.filter((chapter) => {
      if (modeFilter !== 'all' && chapter.mode !== modeFilter) return false;
      if (!keyword) return true;
      return `${chapter.title} ${chapter.slug} ${chapter.summary}`.toLowerCase().includes(keyword);
    });
  }, [modes, modeFilter, query]);

  const overrideMap = useMemo(() => new Map((overrides ?? []).map((item) => [`${item.mode}:${item.slug}`, item])), [overrides]);
  const overriddenCount = overrideMap.size;

  const openChapter = async (
    chapter: { mode: '11' | 'futsal'; slug: string },
    source: 'saved' | 'base' = 'saved',
  ) => {
    const saved = source === 'saved' ? overrideMap.get(`${chapter.mode}:${chapter.slug}`) : undefined;
    const body = saved?.body ?? (await fetchChapterMarkdown(chapter.mode, chapter.slug));
    setEditing({ mode: chapter.mode, slug: chapter.slug });
    setDraftBody(body);
    setPreview(false);
    setFormError('');
    setEditorNonce((value) => value + 1);
  };

  const previewData = useMemo(
    () =>
      editing
        ? renderLawPreview(draftBody, editing.mode, editing.slug)
        : { html: '', sectionCount: 0, issues: [] as string[] },
    [draftBody, editing],
  );

  useEffect(() => {
    if (!editing) return;
    const node = editorRef.current;
    if (!node) return;
    const frame = window.requestAnimationFrame(() => {
      node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editing]);

  useEffect(() => {
    if (preview) return;
    const box = editorBoxRef.current;
    if (!box) return;
    box.innerHTML = renderLawEditorHtml(draftBody, editing?.mode ?? '11', editing?.slug ?? '');
    for (const host of Array.from(box.querySelectorAll<HTMLElement>('.law-intro, .law-h2, .law-section-body'))) {
      host.setAttribute('contenteditable', 'true');
      if (!host.textContent?.trim() && !host.querySelector('img')) host.innerHTML = '<p><br></p>';
    }
    const targetId = pendingEditorTarget.current;
    if (targetId) {
      pendingEditorTarget.current = null;
      const target = Array.from(box.querySelectorAll<HTMLElement>('.law-section')).find((section) => section.id === targetId);
      if (target) instantWindowScroll(Math.max(0, target.getBoundingClientRect().top + window.scrollY - 96));
    }
  }, [preview, editorNonce, editing]);

  const findVisibleSectionId = (container: HTMLElement | null): string | null => {
    if (!container) return null;
    const sections = Array.from(container.querySelectorAll<HTMLElement>('.law-section'));
    let sectionId: string | null = null;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= 160) sectionId = section.id;
      else break;
    }
    if (!sectionId) {
      const firstVisible = sections.find((section) => section.getBoundingClientRect().bottom > 160);
      if (firstVisible) sectionId = firstVisible.id;
    }
    return sectionId;
  };

  const togglePreview = () => {
    const container = preview ? previewRef.current : editorBoxRef.current;
    pendingScroll.current = { sectionId: findVisibleSectionId(container) };
    setPreview((value) => !value);
  };

  useEffect(() => {
    const pending = pendingScroll.current;
    if (!pending) return;
    pendingScroll.current = null;
    const container = preview ? previewRef.current : editorBoxRef.current;
    if (!container) return;
    const sections = Array.from(container.querySelectorAll<HTMLElement>('.law-section'));
    const target = pending.sectionId ? sections.find((section) => section.id === pending.sectionId) ?? null : null;
    if (target) instantWindowScroll(Math.max(0, target.getBoundingClientRect().top + window.scrollY - 96));
  }, [preview]);

  const handleEditorInput = () => {
    const box = editorBoxRef.current;
    if (!box) return;
    setDraftBody(serializeLawEditor(box));
  };

  const handleEditorPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    handleEditorInput();
  };

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (event.key === 'Enter' && target?.closest('h2.law-h2')) event.preventDefault();
  };

  const addSection = () => {
    const headings = collectLawHeadings(draftBody);
    const used = new Set(headings.map((heading) => heading.id));
    let index = headings.length + 1;
    let id = `section-${index}`;
    while (used.has(id)) {
      index += 1;
      id = `section-${index}`;
    }
    pendingEditorTarget.current = id;
    setDraftBody(`${draftBody.trimEnd()}\n\n## 新小节 {#${id}}\n\n在这里输入正文。`);
    setEditorNonce((value) => value + 1);
  };

  const save = async (restore: boolean) => {
    if (!editing) return;
    setFormError('');
    if (!restore) {
      if (draftBody.trim().length < 10) {
        setFormError('章节正文不能为空，至少需要 10 个字符');
        return;
      }
      if (previewData.sectionCount === 0) {
        setFormError('正文至少需要一个「## 标题 {#锚点}」形式的小节标题，否则章节页不会应用这份编辑版');
        return;
      }
      const duplicate = previewData.issues.find((item) => item.startsWith('小节锚点重复'));
      if (duplicate) {
        setFormError(duplicate);
        return;
      }
    }
    setSaving(true);
    const key = `chapter-${editing.mode}-${editing.slug}-${restore ? 'restore' : 'save'}`;
    try {
      if (restore) {
        await runAction(key, async () => {
          await deleteChapterOverride(editing.mode, editing.slug);
        }, '已恢复该章节的原始内容');
      } else {
        await runAction(key, async () => {
          await saveChapterOverride({ mode: editing.mode, slug: editing.slug, body: draftBody });
        }, '章节内容已保存，章节页将显示后台编辑版');
      }
      setEditing(null);
      setPreview(false);
      void reload();
    } catch (err) {
      setFormError(errorMessage(err, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="card p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-bold text-ink">规则章节正文管理</h2>
            <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-muted">
              直接编辑 34 个章节（十一人制 / 五人制各 17 章）的 Markdown 正文，保存后章节页立即显示后台编辑版；「恢复原内容」可删掉修改、回到构建时的原书同步版本。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索章节标题…"
              className="input h-9 w-48 text-[13px]"
              aria-label="搜索章节"
            />
            {(['all', '11', 'futsal'] as const).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setModeFilter(key)}
                className={`chip !h-9 px-3 text-[12.5px] ${modeFilter === key ? 'chip-teal' : ''}`}
              >
                {key === 'all' ? '全部赛制' : key === '11' ? '十一人制' : '五人制'}
              </button>
            ))}
          </div>
        </div>
        {overriddenCount > 0 && (
          <p className="mt-3 text-[12px] font-medium text-[#7a5210]">
            当前有 {overriddenCount} 个章节正在使用后台编辑版内容。
          </p>
        )}
      </section>

      <section className="card p-5">
        <h2 className="text-[16px] font-bold text-ink">
          全部章节 <span className="ml-1 text-[12px] font-normal text-muted">{chapters.length} / 34</span>
        </h2>
        {loading && !overrides ? (
          <p className="mt-4 text-[13px] text-muted">正在加载…</p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {chapters.map((chapter) => {
              const override = overrideMap.get(`${chapter.mode}:${chapter.slug}`);
              return (
                <li key={`${chapter.mode}-${chapter.slug}`} className="flex flex-wrap items-center gap-3 py-3">
                  <span className="font-display w-9 shrink-0 text-[15px] font-bold text-muted">
                    {String(chapter.number).padStart(2, '0')}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-[14px] font-bold text-ink">{chapter.title}</p>
                      <span className="chip !h-5 !text-[11px]">{chapter.mode === '11' ? '十一人制' : '五人制'}</span>
                      <span className="text-[11.5px] text-muted">{chapter.sections} 个小节</span>
                      {override ? (
                        <span className="chip chip-teal !h-5 !text-[11px]">后台编辑版 · {formatDateTime(override.updatedAt)}</span>
                      ) : (
                        <span className="text-[11.5px] text-muted">原书内容</span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[12px] text-muted">{chapter.summary}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => void openChapter(chapter)}>
                      <Pencil size={13} />
                      编辑
                    </button>
                    <a
                      href={`/laws/${chapter.mode}/${chapter.slug}/`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-ghost btn-sm"
                    >
                      <ExternalLink size={13} />
                      查看
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {error && !overrides && (
          <ErrorCard message={error} onRetry={() => void reload()} />
        )}
      </section>

      {editing && (
        <section className="card p-5" ref={editorRef}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[15px] font-bold text-ink">
                {editing.mode === '11' ? '十一人制' : '五人制'} · {findChapterLabel(modes, editing.mode, editing.slug)}
              </h3>
              <p className="mt-0.5 text-[12px] text-muted">
                编辑区与预览显示效果一致，可直接修改文字、标题、列表、图片与表格；保存时同步为章节 Markdown 正文，小节标题保留 <code className="rounded bg-mist px-1">{'{#锚点}'}</code> 目录锚点。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={togglePreview}
                disabled={!draftBody.trim()}
              >
                {preview ? <EyeOff size={13} /> : <Eye size={13} />}
                {preview ? '返回编辑' : '预览'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void openChapter({ mode: editing.mode, slug: editing.slug }, 'base')}
              >
                <RotateCcw size={13} />
                载入原书内容
              </button>
            </div>
          </div>

          {preview ? (
            <div className="mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-mist/60 px-4 py-2.5 text-[12px] text-muted">
                <span>预览 · 按章节页样式渲染 · 共 {previewData.sectionCount} 个小节</span>
                <span>预览不会自动保存</span>
              </div>
              {previewData.issues.length > 0 && (
                <div className="notice notice-warn mt-3" role="alert">
                  <div>
                    {previewData.issues.map((issue) => (
                      <p key={issue}>{issue}</p>
                    ))}
                  </div>
                </div>
              )}
              {previewData.html ? (
                <div
                  ref={previewRef}
                  className="law-article mt-3 rounded-xl border border-line bg-white p-5 sm:p-7"
                  onClick={(event) => {
                    const link = (event.target as HTMLElement | null)?.closest('a');
                    const href = link?.getAttribute('href') ?? '';
                    if (link && !href.startsWith('#') && link.target !== '_blank') event.preventDefault();
                  }}
                  dangerouslySetInnerHTML={{ __html: previewData.html }}
                />
              ) : (
                <div className="mt-3 rounded-xl border border-line bg-white p-5 sm:p-7">
                  <p className="text-[13px] text-muted">正文为空，暂无可预览内容。</p>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-mist/60 px-4 py-2.5 text-[12px] text-muted">
                <span>编辑 · 所见即所得，显示效果与预览一致（可直接修改文字、标题、列表、图片与表格）</span>
                <button type="button" className="btn btn-ghost btn-sm" onClick={addSection}>
                  <Plus size={13} />
                  新增小节
                </button>
              </div>
              <div
                ref={editorBoxRef}
                contentEditable={false}
                spellCheck={false}
                role="textbox"
                aria-multiline="true"
                aria-label="章节正文编辑器"
                onInput={handleEditorInput}
                onPaste={handleEditorPaste}
                onKeyDown={handleEditorKeyDown}
                data-placeholder="该章节尚未载入内容，点击上方「载入原书内容」获取默认正文"
                className="law-editor law-article mt-3 min-h-[60vh] rounded-xl border border-line bg-white p-5 outline-none focus:border-grass sm:p-7"
              />
            </div>
          )}
          {formError && <p className="mt-2 text-[12.5px] text-[#a3362d]">{formError}</p>}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {preview && (
              <button type="button" className="btn btn-outline btn-sm" onClick={togglePreview}>
                <EyeOff size={13} />
                返回编辑
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={saving || busy}
              onClick={() => void save(false)}
            >
              <Save size={13} />
              {saving ? '保存中…' : '保存章节内容'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={saving || busy}
              onClick={() => void save(true)}
            >
              <RotateCcw size={13} />
              恢复原内容
            </button>
            <a
              href={`/laws/${editing.mode}/${editing.slug}/`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm"
            >
              <ExternalLink size={13} />
              查看章节页
            </a>
          </div>
          {preview && (
            <button
              type="button"
              onClick={togglePreview}
              className="btn btn-primary btn-sm fixed bottom-6 right-6 z-40 shadow-lg"
            >
              <EyeOff size={13} />
              返回编辑
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function findChapterLabel(modes: ModeChapters[], mode: LawMode, slug: string): string {
  const group = modes.find((item) => item.mode === mode);
  return group?.chapters.find((chapter) => chapter.slug === slug)?.title ?? slug;
}

function collectLawHeadings(markdown: string): Array<{ id: string; offset: number }> {
  const headings: Array<{ id: string; offset: number }> = [];
  let offset = 0;
  for (const line of markdown.split('\n')) {
    const match = /^##\s+(.+?)\s*\{#([\w-]+)\}\s*$/.exec(line);
    if (match) headings.push({ id: match[2], offset });
    offset += line.length + 1;
  }
  return headings;
}

function instantWindowScroll(top: number) {
  const root = document.documentElement;
  const previous = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  window.scrollTo(0, top);
  root.style.scrollBehavior = previous;
}

let chapterSourceCache: Record<string, Record<string, { title: string; body: string }>> | null = null;

async function fetchChapterMarkdown(mode: LawMode, slug: string): Promise<string> {
  if (!chapterSourceCache) {
    try {
      const response = await fetch('/data/chapter-source.json');
      chapterSourceCache = (await response.json()) as Record<string, Record<string, { title: string; body: string }>>;
    } catch {
      chapterSourceCache = {};
    }
  }
  return chapterSourceCache?.[mode]?.[slug]?.body ?? '';
}

/* ------------------------------------------------------------------ */
/* 注册用户管理                                                         */
/* ------------------------------------------------------------------ */

function NotesTab({
  runAction,
  actionKey,
  modes,
}: {
  runAction: (key: string, task: () => Promise<void>, successText: string) => Promise<void>;
  actionKey: string | null;
  modes: ModeChapters[];
}) {
  const [query, setQuery] = useState('');
  const [visibility, setVisibility] = useState<'all' | 'public' | 'private'>('all');
  const [applied, setApplied] = useState({ query: '', visibility: 'all' as 'all' | 'public' | 'private' });
  const { data, loading, error, reload } = useAdminData(
    () => listAdminNotes(applied.query, applied.visibility),
    [applied.query, applied.visibility],
  );
  const notes = data ?? [];

  const apply = (nextQuery = query, nextVisibility = visibility) => {
    setApplied({ query: nextQuery.trim(), visibility: nextVisibility });
  };

  return (
    <div className="space-y-5">
      <section className="card p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
              <BookOpen size={17} className="text-grass" aria-hidden="true" />
              学习笔记
              <span className="font-display text-[15px] font-semibold text-grass">{notes.length}</span>
            </h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              查看所有用户的学习笔记（含私有）。可将某条笔记的公开/私有状态切换，或删除违规笔记；删除后无法恢复。
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={loading}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>

        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <div className="min-w-[220px] flex-1">
            <label className="label" htmlFor="note-search">搜索标题、正文或作者</label>
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                id="note-search"
                className="input !pl-9"
                value={query}
                placeholder="输入关键字后回车"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="note-visibility">可见性</label>
            <select
              id="note-visibility"
              className="input w-32"
              value={visibility}
              onChange={(event) => {
                const next = event.target.value as 'all' | 'public' | 'private';
                setVisibility(next);
                apply(query, next);
              }}
            >
              <option value="all">全部</option>
              <option value="public">公开</option>
              <option value="private">私有</option>
            </select>
          </div>
          <button type="submit" className="btn btn-primary btn-sm">
            <Search size={14} />
            筛选
          </button>
        </form>

        {loading && !data ? (
          <div className="py-8"><Spinner label="正在加载笔记…" /></div>
        ) : error ? (
          <div className="notice notice-error mt-4" role="alert">{error}</div>
        ) : notes.length === 0 ? (
          <EmptyState
            icon={<BookOpen size={28} />}
            title={applied.query || applied.visibility !== 'all' ? '没有符合条件的笔记' : '还没有学习笔记'}
            desc="用户在任何章节写下的笔记都会出现在这里。"
          />
        ) : (
          <ul className="mt-4 space-y-3">
            {notes.map((note) => {
              const busy = actionKey !== null;
              return (
                <li key={note.id} className="rounded-xl border border-line bg-white p-4">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                    <Avatar name={note.authorName} seed={note.authorAvatarSeed ?? note.userId} size="sm" />
                    <span className="font-medium text-[#3f5348]">{note.authorName}</span>
                    <span className="divider-dot" aria-hidden="true" />
                    <span>{timeAgo(note.updatedAt)}</span>
                    <span
                      className={`chip !h-5 !text-[11px] ${note.visibility === 'public' ? 'chip-teal' : ''}`}
                    >
                      {note.visibility === 'public' ? '公开' : '私有'}
                    </span>
                    <span className="chip !h-5 !text-[11px]">
                      {chapterLabel(modes, note.lawMode, note.chapterSlug)}
                    </span>
                  </div>
                  <p className="mt-2 text-[15px] font-bold leading-snug text-ink">{note.title}</p>
                  <p className="mt-1 line-clamp-3 text-[13px] leading-relaxed text-muted">
                    {excerpt(note.body, 220)}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      disabled={busy}
                      onClick={() => {
                        const next = note.visibility === 'public' ? 'private' : 'public';
                        void runAction(
                          `note-vis:${note.id}`,
                          () => setAdminNoteVisibility(note.id, next).then(() => undefined),
                          next === 'public' ? '笔记已设为公开' : '笔记已设为私有，公开广场不再显示',
                        ).then(reload);
                      }}
                    >
                      {note.visibility === 'public' ? <EyeOff size={13} /> : <Eye size={13} />}
                      {note.visibility === 'public' ? '设为私有' : '设为公开'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm text-[#a3362d]"
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm(`确定删除笔记《${note.title}》？删除后无法恢复。`)) return;
                        void runAction(`note-del:${note.id}`, () => deleteNoteByAdmin(note.id), '笔记已删除').then(reload);
                      }}
                    >
                      <Trash2 size={13} />
                      删除
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function UsersTab({
  runAction,
  actionKey,
  currentUserId,
}: {
  runAction: (key: string, task: () => Promise<void>, successText: string) => Promise<void>;
  actionKey: string | null;
  currentUserId: string;
}) {
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<Role | 'all'>('all');
  const [inactiveOnly, setInactiveOnly] = useState(false);
  const [applied, setApplied] = useState({ query: '', role: 'all' as Role | 'all', inactive: false });
  const { data, loading, error, reload } = useAdminData(
    () => listAdminUsers(applied),
    [applied.query, applied.role, applied.inactive],
  );

  const cutoff = data?.cutoff ? formatDate(data.cutoff) : '';
  const users = data?.users ?? [];

  const apply = () => setApplied({ query: query.trim(), role, inactive: inactiveOnly });

  return (
    <div className="space-y-5">
      <section className="card p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
              <Users size={17} className="text-grass" aria-hidden="true" />
              注册用户
              <span className="font-display text-[15px] font-semibold text-grass">{users.length}</span>
            </h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
              可查看每个账号的注册时间、最近登录与内容数量。超过 90 天未登录（{cutoff} 之前）的普通账号会自动清理。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={`tag-btn ${inactiveOnly ? 'is-active' : ''}`}
              onClick={() => {
                const next = !inactiveOnly;
                setInactiveOnly(next);
                setApplied((prev) => ({ ...prev, inactive: next }));
              }}
            >
              只看 90 天未登录
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              刷新
            </button>
          </div>
        </div>

        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <div className="min-w-[200px] flex-1">
            <label className="label" htmlFor="user-search">搜索用户名或昵称</label>
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                id="user-search"
                className="input !pl-9"
                value={query}
                placeholder="输入关键字后回车"
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="user-role">角色</label>
            <select
              id="user-role"
              className="input w-32"
              value={role}
              onChange={(event) => setRole(event.target.value as Role | 'all')}
            >
              <option value="all">全部</option>
              <option value="member">普通成员</option>
              <option value="admin">管理员</option>
            </select>
          </div>
          <button type="submit" className="btn btn-primary btn-sm">
            <Search size={14} />
            筛选
          </button>
        </form>

        {loading && !data ? (
          <div className="py-8"><Spinner label="正在加载用户…" /></div>
        ) : error ? (
          <div className="notice notice-error mt-4" role="alert">{error}</div>
        ) : users.length === 0 ? (
          <EmptyState icon={<Users size={28} />} title="没有符合条件的用户" desc="换个关键字或清空筛选试试。" />
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-[12px] text-muted">
                  <th className="py-2.5 pr-3 font-semibold">用户</th>
                  <th className="px-3 py-2.5 font-semibold">角色</th>
                  <th className="px-3 py-2.5 font-semibold">注册</th>
                  <th className="px-3 py-2.5 font-semibold">最近登录</th>
                  <th className="px-3 py-2.5 font-semibold">笔记 / 帖 / 回复</th>
                  <th className="py-2.5 pl-3 text-right font-semibold">操作</th>
                </tr>
              </thead>
              <tbody>
                {users.map((item) => {
                  const inactive = item.role !== 'admin' && !!data?.cutoff && item.lastLoginAt <= data.cutoff;
                  const busy = actionKey !== null;
                  return (
                    <tr key={item.id} className="border-b border-line last:border-b-0 align-top">
                      <td className="py-3 pr-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={item.displayName} seed={item.avatarSeed || item.id} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-ink">
                              {item.displayName}
                              {item.id === currentUserId && <span className="ml-1.5 text-[11px] text-grass">（你）</span>}
                            </p>
                            <p className="truncate text-[12px] text-muted">@{item.username}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`chip !h-5 !text-[11px] ${item.role === 'admin' ? 'chip-yellow' : ''}`}>
                          {item.role === 'admin' ? '管理员' : '成员'}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-muted">{formatDate(item.createdAt)}</td>
                      <td className="px-3 py-3 text-muted">
                        {timeAgo(item.lastLoginAt)}
                        {inactive && <span className="ml-1.5 chip chip-danger !h-5 !text-[11px]">待清理</span>}
                      </td>
                      <td className="px-3 py-3 text-muted">
                        {item.notes} / {item.threads} / {item.comments}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        {item.role === 'admin' ? (
                          <span className="text-[12px] text-muted">管理员账号</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm text-[#a3362d]"
                            disabled={busy || item.id === currentUserId}
                            onClick={() => {
                              if (!window.confirm(`确定删除用户「${item.displayName}」？其笔记、帖子、回复与举报记录会一并删除，且无法恢复。`)) return;
                              void runAction(`user-del:${item.id}`, () => deleteUserByAdmin(item.id), '用户已删除').then(reload);
                            }}
                          >
                            <Trash2 size={13} />
                            删除
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 讨论区管理                                                           */
/* ------------------------------------------------------------------ */

function ThreadsTab({
  runAction,
  actionKey,
}: {
  runAction: (key: string, task: () => Promise<void>, successText: string) => Promise<void>;
  actionKey: string | null;
}) {
  const [view, setView] = useState<'visible' | 'hidden' | 'all'>('all');
  const [keyword, setKeyword] = useState('');
  const [section, setSection] = useState<'threads' | 'comments'>('threads');
  const [editingThread, setEditingThread] = useState<Thread | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editingComment, setEditingComment] = useState<Comment | null>(null);
  const [editCommentBody, setEditCommentBody] = useState('');
  const { data, loading, error, reload } = useAdminData(
    () => listThreads({ includeHidden: true, sort: 'new' }),
    [],
  );
  const threadComments = useAdminData(() => Promise.all((data ?? []).map((t) => listComments(t.id))), [data]);
  const allComments = useMemo(() => {
    const map = new Map<string, string>();
    (data ?? []).forEach((thread, idx) => {
      (threadComments.data?.[idx] ?? []).forEach((comment) => map.set(comment.id, thread.title));
    });
    return Array.from(map.entries()).flatMap(([id, title]) => {
      const comment = (threadComments.data ?? []).flat().find((item) => item.id === id);
      return comment ? [{ ...comment, threadTitle: title }] : [];
    });
  }, [data, threadComments.data]);

  const threads = useMemo(() => {
    const list = data ?? [];
    if (view === 'visible') return list.filter((thread) => thread.status === 'visible');
    if (view === 'hidden') return list.filter((thread) => thread.status === 'hidden');
    return list;
  }, [data, view]);
  const filtered = threads.filter((thread) => {
    if (!keyword.trim()) return true;
    const k = keyword.trim().toLowerCase();
    return `${thread.title} ${thread.body} ${thread.authorName}`.toLowerCase().includes(k);
  });
  const filteredComments = allComments.filter((comment) => {
    if (view === 'visible' && comment.status !== 'visible') return false;
    if (view === 'hidden' && comment.status !== 'hidden') return false;
    if (!keyword.trim()) return true;
    const k = keyword.trim().toLowerCase();
    return `${comment.body} ${comment.authorName} ${comment.threadTitle}`.toLowerCase().includes(k);
  });

  const toggle = (thread: Thread) =>
    runAction(
      `thread:${thread.id}`,
      () => setThreadStatus(thread.id, thread.status === 'visible' ? 'hidden' : 'visible'),
      thread.status === 'visible' ? '帖子已隐藏，普通用户不可见' : '帖子已恢复显示',
    ).then(reload);

  const toggleComment = (comment: Comment) =>
    runAction(
      `comment:${comment.id}`,
      () => setCommentStatus(comment.id, comment.status === 'visible' ? 'hidden' : 'visible'),
      comment.status === 'visible' ? '回复已隐藏' : '回复已恢复显示',
    ).then(threadComments.reload);

  const saveThread = () =>
    editingThread &&
    runAction(`thread-edit:${editingThread.id}`, async () => {
      await updateThreadByAdmin(editingThread.id, { title: editTitle.trim(), body: editBody.trim() });
    }, '帖子已更新').then(() => {
      setEditingThread(null);
      reload();
    });

  const saveComment = () =>
    editingComment &&
    runAction(`comment-edit:${editingComment.id}`, async () => {
      await updateCommentByAdmin(editingComment.id, editCommentBody.trim());
    }, '回复已更新').then(() => {
      setEditingComment(null);
      threadComments.reload();
    });

  return (
    <div className="space-y-5">
      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
            <MessageSquare size={17} className="text-grass" aria-hidden="true" />
            讨论与回复
            <span className="font-display text-[15px] font-semibold text-grass">{threads.length + allComments.length}</span>
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" className={`tag-btn ${section === 'threads' ? 'is-active' : ''}`} onClick={() => setSection('threads')}>
              讨论帖 {threads.length}
            </button>
            <button type="button" className={`tag-btn ${section === 'comments' ? 'is-active' : ''}`} onClick={() => setSection('comments')}>
              回复 {allComments.length}
            </button>
            {(
              [
                ['all', '全部'],
                ['visible', '显示中'],
                ['hidden', '已隐藏'],
              ] as const
            ).map(([key, label]) => (
              <button key={key} type="button" className={`tag-btn ${view === key ? 'is-active' : ''}`} onClick={() => setView(key)}>
                {label}
              </button>
            ))}
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
              <input
                className="input !h-9 w-48 !pl-9 text-[13px]"
                placeholder="搜索标题、正文、作者"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </div>
          </div>
        </div>

        {loading && !data ? (
          <div className="py-8"><Spinner label="正在加载讨论…" /></div>
        ) : error ? (
          <div className="notice notice-error mt-4" role="alert">{error}</div>
        ) : section === 'threads' ? (
          filtered.length === 0 ? (
            <EmptyState icon={<MessageSquare size={28} />} title="没有讨论帖" desc="讨论区还没有内容，或当前筛选没有结果。" />
          ) : (
            <ul className="mt-4 space-y-3">
              {filtered.map((thread) => (
                <li key={thread.id} className="rounded-xl border border-line bg-white p-4">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                    <Avatar name={thread.authorName} seed={thread.userId} size="sm" />
                    <span className="font-medium text-[#3f5348]">{thread.authorName}</span>
                    <span className="divider-dot" aria-hidden="true" />
                    <span>{timeAgo(thread.createdAt)}</span>
                    <span className="divider-dot" aria-hidden="true" />
                    <span className="inline-flex items-center gap-1"><MessageSquare size={11} />{thread.replyCount}</span>
                    <span className="inline-flex items-center gap-1"><ThumbsUp size={11} />{thread.likeCount}</span>
                    {thread.status === 'hidden' && <span className="chip chip-danger !h-5 !text-[11px]">已隐藏</span>}
                    {thread.lawMode && (
                      <span className="chip !h-5 !text-[11px]">{thread.lawMode === '11' ? '十一人制' : '五人制'}</span>
                    )}
                  </div>
                  <p className="mt-2 text-[15px] font-bold leading-snug text-ink">{thread.title}</p>
                  <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">{excerpt(thread.body, 160)}</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <a href={`/discussions?id=${encodeURIComponent(thread.id)}`} className="btn btn-outline btn-sm" target="_blank" rel="noopener noreferrer">
                      <ExternalLink size={13} />
                      查看原帖
                    </a>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={actionKey !== null} onClick={() => {
                      setEditingThread(thread); setEditTitle(thread.title); setEditBody(thread.body);
                    }}>
                      <Pencil size={13} />
                      编辑
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={actionKey !== null} onClick={() => void toggle(thread)}>
                      {thread.status === 'visible' ? <><EyeOff size={13} />隐藏</> : <><RotateCcw size={13} />恢复</>}
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm text-[#a3362d]" disabled={actionKey !== null}
                      onClick={() => {
                        if (!window.confirm(`确定删除帖子《${thread.title}》及其全部回复？删除后无法恢复。`)) return;
                        void runAction(`thread-del:${thread.id}`, () => deleteThread(thread.id), '帖子已删除').then(reload);
                      }}>
                      <Trash2 size={13} />
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : filteredComments.length === 0 ? (
          <EmptyState icon={<MessageSquare size={28} />} title="没有回复" desc="讨论区还没有回复，或当前筛选没有结果。" />
        ) : (
          <ul className="mt-4 space-y-3">
            {filteredComments.map((comment) => (
              <li key={comment.id} className="rounded-xl border border-line bg-white p-4">
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                  <Avatar name={comment.authorName} seed={comment.userId} size="sm" />
                  <span className="font-medium text-[#3f5348]">{comment.authorName}</span>
                  <span className="divider-dot" aria-hidden="true" />
                  <span>{timeAgo(comment.createdAt)}</span>
                  <span className="divider-dot" aria-hidden="true" />
                  <span className="truncate">所属帖子：{comment.threadTitle}</span>
                  {comment.status === 'hidden' && <span className="chip chip-danger !h-5 !text-[11px]">已隐藏</span>}
                </div>
                <p className="mt-2 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[#26362e]">{comment.body}</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button type="button" className="btn btn-ghost btn-sm" disabled={actionKey !== null} onClick={() => {
                    setEditingComment(comment); setEditCommentBody(comment.body);
                  }}>
                    <Pencil size={13} />
                    编辑
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={actionKey !== null} onClick={() => void toggleComment(comment)}>
                    {comment.status === 'visible' ? <><EyeOff size={13} />隐藏</> : <><RotateCcw size={13} />恢复</>}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm text-[#a3362d]" disabled={actionKey !== null}
                    onClick={() => {
                      if (!window.confirm('确定删除这条回复？删除后无法恢复。')) return;
                      void runAction(`comment-del:${comment.id}`, () => deleteComment(comment.id), '回复已删除').then(threadComments.reload);
                    }}>
                    <Trash2 size={13} />
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {editingThread && (
        <section className="card p-5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[15px] font-bold text-ink">编辑讨论帖</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingThread(null)}><X size={13} />取消</button>
          </div>
          <div className="mt-3 space-y-3">
            <div>
              <label className="label" htmlFor="edit-thread-title">标题</label>
              <input id="edit-thread-title" className="input" value={editTitle} maxLength={120} onChange={(e) => setEditTitle(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="edit-thread-body">正文</label>
              <textarea id="edit-thread-body" className="input min-h-[220px] resize-y" value={editBody} maxLength={10000} onChange={(e) => setEditBody(e.target.value)} />
            </div>
            <button type="button" className="btn btn-primary btn-sm" disabled={actionKey !== null} onClick={() => void saveThread()}>
              <Save size={13} />
              保存修改
            </button>
          </div>
        </section>
      )}

      {editingComment && (
        <section className="card p-5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[15px] font-bold text-ink">编辑回复</h3>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingComment(null)}><X size={13} />取消</button>
          </div>
          <div className="mt-3 space-y-3">
            <div>
              <label className="label" htmlFor="edit-comment-body">回复正文</label>
              <textarea id="edit-comment-body" className="input min-h-[160px] resize-y" value={editCommentBody} maxLength={2000} onChange={(e) => setEditCommentBody(e.target.value)} />
            </div>
            <button type="button" className="btn btn-primary btn-sm" disabled={actionKey !== null} onClick={() => void saveComment()}>
              <Save size={13} />
              保存修改
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 举报处理                                                             */
/* ------------------------------------------------------------------ */

function ReportsTab({
  runAction,
  actionKey,
}: {
  runAction: (key: string, task: () => Promise<void>, successText: string) => Promise<void>;
  actionKey: string | null;
}) {
  const { data, loading, error, reload } = useAdminData(() => getAdminOverview(), []);
  const [reportView, setReportView] = useState<ReportView>('open');
  const reports = data?.reports ?? [];
  const open = reports.filter((item) => item.status === 'open');
  const done = reports.filter((item) => item.status !== 'open');
  const filtered = reportView === 'open' ? open : reportView === 'done' ? done : reports;

  const changeTargetStatus = async (targetType: TargetType, targetId: string, status: ContentStatus) => {
    if (targetType === 'thread') await setThreadStatus(targetId, status);
    else await setCommentStatus(targetId, status);
  };

  const act = (report: Report, kind: 'hide' | 'keep' | 'restore' | 'dismiss') => {
    const key = `${report.id}:${kind}`;
    const map: Record<typeof kind, { task: () => Promise<void>; text: string }> = {
      hide: {
        task: async () => {
          await changeTargetStatus(report.targetType, report.targetId, 'hidden');
          await resolveReport(report.id, 'resolved');
        },
        text: '已隐藏内容并结案',
      },
      keep: { task: () => resolveReport(report.id, 'resolved'), text: '举报已结案' },
      restore: {
        task: async () => {
          await changeTargetStatus(report.targetType, report.targetId, 'visible');
          await resolveReport(report.id, 'resolved');
        },
        text: '已恢复内容显示并结案',
      },
      dismiss: { task: () => resolveReport(report.id, 'dismissed'), text: '已驳回该举报' },
    };
    return runAction(key, map[kind].task, map[kind].text).then(reload);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ['open', `待处理 ${open.length}`],
            ['done', `已处理 ${done.length}`],
            ['all', `全部 ${reports.length}`],
          ] as const
        ).map(([key, label]) => (
          <button key={key} type="button" className={`tag-btn ${reportView === key ? 'is-active' : ''}`} onClick={() => setReportView(key)}>
            {label}
          </button>
        ))}
        <button type="button" className="btn btn-ghost btn-sm" onClick={reload} disabled={loading}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          刷新
        </button>
      </div>

      {loading && !data ? (
        <LoadingCard label="正在加载举报…" />
      ) : error ? (
        <ErrorCard message={error} onRetry={reload} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Shield size={28} />}
          title={reportView === 'open' ? '没有待处理的举报' : '还没有举报记录'}
          desc="讨论区一切正常。有新举报时会出现在这里。"
        />
      ) : (
        <div className="space-y-3">
          {filtered.map((report) => {
            const busy = actionKey !== null;
            return (
              <article key={report.id} className="card p-5">
                <div className="flex flex-wrap items-center gap-2">
                  {report.status === 'open' ? (
                    <span className="chip chip-yellow !h-5 !text-[11px]">待处理</span>
                  ) : report.status === 'resolved' ? (
                    <span className="chip chip-teal !h-5 !text-[11px]">已结案</span>
                  ) : (
                    <span className="chip !h-5 !text-[11px]">已驳回</span>
                  )}
                  <span className="chip !h-5 !text-[11px]">{report.targetType === 'thread' ? '举报帖子' : '举报回复'}</span>
                  {report.targetStatus === 'hidden' ? (
                    <span className="chip chip-danger !h-5 !text-[11px]">内容已隐藏</span>
                  ) : report.targetStatus === 'deleted' ? (
                    <span className="chip !h-5 !text-[11px]">内容已删除</span>
                  ) : (
                    <span className="chip chip-outline !h-5 !text-[11px]">内容正常显示</span>
                  )}
                  <span className="ml-auto text-[11.5px] text-muted">{timeAgo(report.createdAt)}</span>
                </div>
                <p className="mt-3 text-[15px] font-bold text-ink">
                  <span className="mr-2 rounded-md bg-[#fceeed] px-2 py-0.5 text-[12.5px] font-semibold text-[#a3362d]">{report.reason}</span>
                  {report.targetTitle || '（内容已删除）'}
                </p>
                {report.detail && (
                  <p className="mt-2 rounded-xl bg-[#f8faf5] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#3b4e44]">“{report.detail}”</p>
                )}
                <p className="mt-2 text-[12px] text-muted">
                  举报人：{report.reporterName}
                  {report.targetAuthor ? ` · 内容作者：${report.targetAuthor}` : ''}
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
                  {report.targetThreadId && report.targetStatus !== 'deleted' && (
                    <a href={`/discussions?id=${encodeURIComponent(report.targetThreadId)}`} className="btn btn-outline btn-sm" target="_blank" rel="noopener noreferrer">
                      <ExternalLink size={13} />
                      查看原帖
                    </a>
                  )}
                  {report.status === 'open' ? (
                    <>
                      {report.targetStatus === 'visible' && (
                        <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void act(report, 'hide')}>
                          <Shield size={14} />
                          隐藏并结案
                        </button>
                      )}
                      {report.targetStatus === 'hidden' && (
                        <>
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void act(report, 'keep')}>
                            <Check size={14} />
                            保持隐藏并结案
                          </button>
                          <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void act(report, 'restore')}>
                            <RotateCcw size={14} />
                            恢复并结案
                          </button>
                        </>
                      )}
                      {report.targetStatus === 'deleted' && (
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void act(report, 'keep')}>
                          <Check size={14} />
                          结案
                        </button>
                      )}
                      <button type="button" className="btn btn-ghost btn-sm ml-auto" disabled={busy} onClick={() => void act(report, 'dismiss')}>
                        <X size={14} />
                        驳回
                      </button>
                    </>
                  ) : (
                    <span className="text-[12.5px] text-muted">
                      {report.status === 'resolved' ? '已结案' : '已驳回'}
                      {report.resolvedAt ? ` · ${timeAgo(report.resolvedAt)}` : ''}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function AdminApp({ modes }: { modes: ModeChapters[] }) {
  return (
    <AuthProvider>
      <AdminInner modes={modes} />
    </AuthProvider>
  );
}
