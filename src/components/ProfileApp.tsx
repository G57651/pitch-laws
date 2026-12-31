import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Clock,
  FileText,
  Globe,
  Lock,
  LogOut,
  MessageSquare,
  PenLine,
  RefreshCw,
  Shield,
  ThumbsUp,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { Avatar, BackendBadge, DemoStrip, EmptyState, Spinner } from './ui';
import type { ModeChapters, ProfileData } from '@/lib/types';
import { deleteAccount, getAccountRetentionDays, getProfile, isDemoMode, signOut, updateProfile } from '@/lib/backend';
import { chapterLabel } from '@/lib/chapters';
import { errorMessage, excerpt, formatDate, timeAgo } from '@/lib/format';
import { useDialogFocus } from '@/lib/use-dialog-focus';

interface Notice {
  type: 'success' | 'error' | 'info';
  text: string;
}

function ProfileInner({ modes }: { modes: ModeChapters[] }) {
  const { user, loading: authLoading } = useAuth();
  const [paramId, setParamId] = useState<string | null>(null);
  const [queryReady, setQueryReady] = useState(false);
  const [data, setData] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editing, setEditing] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [bioInput, setBioInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [loginHref, setLoginHref] = useState('/login');
  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const deleteDialogRef = useRef<HTMLElement>(null);
  const deleteNameRef = useRef<HTMLInputElement>(null);
  const deleteTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    setParamId(sp.get('id'));
    setQueryReady(true);
    setLoginHref(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }, []);

  useEffect(() => {
    if (isDemoMode) return;
    let alive = true;
    getAccountRetentionDays()
      .then((days) => {
        if (alive) setRetentionDays(days);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const targetId = paramId || user?.id || null;
  const isSelf = Boolean(user && targetId && targetId === user.id);
  const userId = user?.id ?? '';

  useEffect(() => {
    if (authLoading || !queryReady) return;
    if (!targetId) {
      setData(null);
      setLoading(false);
      setError('');
      return;
    }
    let alive = true;
    setLoading(true);
    setError('');
    getProfile(targetId)
      .then((result) => {
        if (!alive) return;
        if (!result) {
          setData(null);
          setError('没有找到这位用户，可能链接有误，或者账号已不存在。');
          return;
        }
        setData(result);
        if (user && targetId === user.id) {
          setNameInput(result.profile.displayName);
          setBioInput(result.profile.bio);
        }
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err, '加载个人资料失败，请稍后重试'));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, queryReady, targetId, userId, reloadKey]);

  const handleSave = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaveError('');
    if (nameInput.trim().length < 2) {
      setSaveError('昵称至少需要 2 个字');
      return;
    }
    setSaving(true);
    try {
      const updated = await updateProfile({ displayName: nameInput, bio: bioInput });
      setData((prev) =>
        prev
          ? {
              ...prev,
              profile: { ...prev.profile, displayName: updated.displayName, bio: updated.bio },
            }
          : prev,
      );
      setEditing(false);
      setNotice({ type: 'success', text: '个人资料已保存' });
    } catch (err) {
      setSaveError(errorMessage(err, '保存失败，请稍后重试'));
    } finally {
      setSaving(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOut();
      window.location.href = '/';
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '退出登录失败，请稍后重试') });
    }
  };

  useEffect(() => {
    if (!deleteOpen) return;
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = previous;
    };
  }, [deleteOpen]);

  useDialogFocus(deleteOpen, deleteDialogRef, deleteNameRef, () => {
    if (!deleting) setDeleteOpen(false);
  }, deleteTriggerRef);

  const handleDeleteAccount = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user) return;
    const targetUsername = user.username || data?.profile.displayName || user.displayName;
    setDeleteError('');
    if (deleteConfirm.trim() !== targetUsername) {
      setDeleteError(`请输入当前账号用户名「${targetUsername}」以确认注销`);
      return;
    }
    setDeleting(true);
    try {
      await deleteAccount({ confirmation: targetUsername, password: deletePassword });
      window.location.href = '/?account_deleted=1';
    } catch (err) {
      setDeleteError(errorMessage(err, '注销失败，请稍后重试'));
      setDeleting(false);
    }
  };

  return (
    <div className="shell py-8 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow text-grass">Profile</p>
          <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">{isSelf ? '我的主页' : '个人主页'}</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            展示公开笔记与参与过的讨论。{isSelf ? '私有笔记只有你自己能看到，也会显示在下方列表里（带「私有」标记）。' : '只有公开内容会出现在这里。'}
          </p>
        </div>
        <BackendBadge />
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

      {authLoading || !queryReady ? (
        <div className="mt-8">
          <Spinner label="正在读取登录状态…" />
        </div>
      ) : !targetId ? (
        <div className="card mt-6 flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-mist text-forest">
              <User size={20} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-[16px] font-bold text-ink">登录后查看你的个人主页</h2>
              <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
                登录后可以编辑昵称与简介，并查看自己发布的公开笔记、私有笔记和讨论记录。
              </p>
            </div>
          </div>
          <a href={loginHref} className="btn btn-primary shrink-0">
            登录 / 注册
            <ArrowRight size={15} />
          </a>
        </div>
      ) : loading ? (
        <div className="card mt-6 space-y-4 p-6">
          <div className="flex items-center gap-4">
            <span className="skeleton h-[68px] w-[68px] rounded-full" />
            <div className="flex-1 space-y-2">
              <span className="skeleton block h-5 w-40" />
              <span className="skeleton block h-3 w-56" />
            </div>
          </div>
          <span className="skeleton block h-3 w-full" />
          <Spinner label="正在加载个人资料…" />
        </div>
      ) : error || !data ? (
        <div className="card mt-6 p-6">
          <div className="notice notice-warn">{error || '没有找到这位用户。'}</div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RefreshCw size={14} />
              重试
            </button>
            <a href="/" className="btn btn-outline btn-sm">
              返回首页
            </a>
          </div>
        </div>
      ) : (
        <div className="mt-6 space-y-5">
          {/* 资料卡 */}
          <section className="card overflow-hidden">
            <div className="h-24 hero-bg mood-11" style={{ backgroundColor: 'var(--color-forest-deep)' }} aria-hidden="true"></div>
            <div className="relative z-10 px-5 pb-5 sm:px-7 sm:pb-6">
              <div className="relative z-20 -mt-10 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <span className="relative z-10 rounded-full border-4 border-white bg-white leading-none shadow-sm">
                    <Avatar name={data.profile.displayName} seed={data.profile.avatarSeed} size="lg" />
                  </span>
                  <div className="rounded-xl bg-white/95 px-2.5 py-1.5 shadow-sm backdrop-blur-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[21px] font-extrabold leading-tight text-ink sm:text-[24px]">
                        {data.profile.displayName}
                      </h2>
                      <span className={`chip ${data.profile.role === 'admin' ? 'chip-yellow' : ''}`}>
                        {data.profile.role === 'admin' ? (
                          <>
                            <Shield size={12} />
                            管理员
                          </>
                        ) : (
                          '成员'
                        )}
                      </span>
                      {isSelf && <span className="chip chip-teal">这是你</span>}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted">
                      <span className="inline-flex items-center gap-1">
                        <Clock size={12} />
                        {formatDate(data.profile.createdAt)} 加入
                      </span>
                      {isSelf && user && (
                        <>
                          <span className="divider-dot" aria-hidden="true" />
                          <span>@{user.username || user.email}</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>

                {isSelf && !editing && (
                  <div className="relative z-10 flex flex-wrap gap-2">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing(true)}>
                      <PenLine size={14} />
                      编辑资料
                    </button>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => void handleSignOut()}>
                      <LogOut size={14} />
                      退出登录
                    </button>
                  </div>
                )}
              </div>

              {!editing && (
                <p className="mt-4 max-w-3xl text-[14px] leading-relaxed text-[#3b4e44]">
                  {data.profile.bio || (isSelf ? '还没有填写个人简介，点击「编辑资料」介绍一下自己吧。' : '这位球友还没有填写简介。')}
                </p>
              )}

              {isSelf && editing && (
                <form className="mt-5 rounded-2xl border border-line bg-[#f8faf5] p-4 sm:p-5" onSubmit={handleSave}>
                  <p className="text-[14px] font-bold text-ink">编辑个人资料</p>
                  <div className="mt-3 grid gap-4">
                    <div>
                      <label className="label" htmlFor="profile-name">
                        昵称
                      </label>
                      <input
                        id="profile-name"
                        type="text"
                        value={nameInput}
                        onChange={(event) => setNameInput(event.target.value)}
                        className="input max-w-sm"
                        maxLength={24}
                        autoComplete="nickname"
                      />
                    </div>
                    <div>
                      <label className="label" htmlFor="profile-bio">
                        个人简介<span className="label-note">最多 200 字，会公开展示</span>
                      </label>
                      <textarea
                        id="profile-bio"
                        value={bioInput}
                        onChange={(event) => setBioInput(event.target.value)}
                        className="textarea min-h-[90px]"
                        rows={3}
                        maxLength={200}
                        placeholder="例如：基层裁判 / 五人制教练 / 正在系统补规则的边锋……"
                      />
                      <p className="field-hint">{bioInput.length} / 200</p>
                    </div>
                  </div>
                  {saveError && <p className="field-error">{saveError}</p>}
                  <div className="mt-3 flex gap-2">
                    <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                      <Check size={14} />
                      {saving ? '保存中…' : '保存资料'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => {
                        setEditing(false);
                        setSaveError('');
                        setNameInput(data.profile.displayName);
                        setBioInput(data.profile.bio);
                      }}
                      disabled={saving}
                    >
                      取消
                    </button>
                  </div>
                </form>
              )}

              <div className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-5 sm:grid-cols-4">
                {(
                  [
                    { label: '公开笔记', value: data.stats.publicNotes, Icon: BookOpen },
                    { label: '讨论帖', value: data.stats.threads, Icon: MessageSquare },
                    { label: '回复', value: data.stats.comments, Icon: FileText },
                    { label: '获赞', value: data.stats.likesReceived, Icon: ThumbsUp },
                  ] as const
                ).map(({ label, value, Icon }) => (
                  <div key={label} className="rounded-xl bg-[#f6f8f3] px-4 py-3">
                    <p className="flex items-center gap-1.5 text-[12px] text-muted">
                      <Icon size={13} aria-hidden="true" />
                      {label}
                    </p>
                    <p className="mt-1 font-display text-[28px] font-bold leading-none text-ink">{value}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <div className="grid items-start gap-5 lg:grid-cols-2">
            {/* 笔记 */}
            <section className="card p-5 sm:p-6">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
                  <BookOpen size={17} className="text-grass" aria-hidden="true" />
                  {isSelf ? '我的笔记' : '公开笔记'}
                  <span className="font-display text-[17px] font-semibold text-grass">{data.notes.length}</span>
                </h2>
                {isSelf && (
                  <a href="/notes?new=1" className="link-quiet inline-flex items-center gap-1 text-[13px]">
                    <PenLine size={13} />
                    写笔记
                  </a>
                )}
              </div>

              {data.notes.length === 0 ? (
                <EmptyState
                  icon={<FileText size={26} />}
                  title={isSelf ? '还没有笔记' : '还没有公开笔记'}
                  desc={isSelf ? '去学习笔记里写下第一条吧。' : '这位球友还没有公开分享笔记。'}
                />
              ) : (
                <ul className="space-y-2.5">
                  {data.notes.map((note) => (
                    <li key={note.id}>
                      <a
                        href={`/notes?id=${encodeURIComponent(note.id)}`}
                        className="block rounded-xl border border-line bg-white p-3.5 transition-colors hover:border-grass/50 hover:bg-[#fbfcf9]"
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          {isSelf && (
                            <span className={`chip !h-5 !text-[11px] ${note.visibility === 'public' ? 'chip-teal' : ''}`}>
                              {note.visibility === 'public' ? <Globe size={10} /> : <Lock size={10} />}
                              {note.visibility === 'public' ? '公开' : '私有'}
                            </span>
                          )}
                          <span
                            className={`chip !h-5 !text-[11px] ${
                              note.lawMode === 'futsal' ? 'chip-teal' : note.lawMode === '11' ? 'chip-yellow' : ''
                            }`}
                          >
                            {chapterLabel(modes, note.lawMode, note.chapterSlug)}
                          </span>
                        </span>
                        <span className="mt-1.5 block text-[14.5px] font-semibold leading-snug text-ink">
                          {note.title}
                        </span>
                        <span className="mt-1 line-clamp-2 block text-[12.5px] leading-relaxed text-muted">
                          {excerpt(note.body, 96)}
                        </span>
                        <span className="mt-2 flex items-center gap-1 text-[11.5px] text-muted">
                          <Clock size={11} />
                          {timeAgo(note.updatedAt)}更新
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 讨论 */}
            <section className="card p-5 sm:p-6">
              <div className="mb-4 flex items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
                  <MessageSquare size={17} className="text-grass" aria-hidden="true" />
                  参与讨论
                  <span className="font-display text-[17px] font-semibold text-grass">{data.threads.length}</span>
                </h2>
                <a href="/discussions" className="link-quiet inline-flex items-center gap-1 text-[13px]">
                  去讨论区
                  <ArrowRight size={13} />
                </a>
              </div>

              {data.threads.length === 0 ? (
                <EmptyState
                  icon={<MessageSquare size={26} />}
                  title="还没有发起讨论"
                  desc="把规则里的疑问发到讨论区，和球友一起聊透。"
                />
              ) : (
                <ul className="space-y-2.5">
                  {data.threads.map((thread) => (
                    <li key={thread.id}>
                      <a
                        href={`/discussions?id=${encodeURIComponent(thread.id)}`}
                        className="block rounded-xl border border-line bg-white p-3.5 transition-colors hover:border-grass/50 hover:bg-[#fbfcf9]"
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`chip !h-5 !text-[11px] ${
                              thread.lawMode === 'futsal' ? 'chip-teal' : thread.lawMode === '11' ? 'chip-yellow' : ''
                            }`}
                          >
                            {chapterLabel(modes, thread.lawMode, thread.chapterSlug)}
                          </span>
                          {thread.status === 'hidden' && <span className="chip chip-danger !h-5 !text-[11px]">已隐藏</span>}
                        </span>
                        <span className="mt-1.5 block text-[14.5px] font-semibold leading-snug text-ink">
                          {thread.title}
                        </span>
                        <span className="mt-1 line-clamp-2 block text-[12.5px] leading-relaxed text-muted">
                          {excerpt(thread.body, 96)}
                        </span>
                        <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted">
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare size={11} />
                            {thread.replyCount} 回复
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ThumbsUp size={11} />
                            {thread.likeCount} 赞
                          </span>
                          <span>{timeAgo(thread.createdAt)}</span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {isSelf && user && user.role !== 'admin' && (
            <section
              id="account-danger"
              className="scroll-mt-24 rounded-2xl border border-[#efcfcb] bg-[#fffafa] p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="max-w-2xl">
                  <h2 className="flex items-center gap-2 text-[16px] font-bold text-[#8f2d25]">
                    <Trash2 size={17} aria-hidden="true" />
                    注销账号
                  </h2>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                    注销后，你的个人资料、笔记、讨论、回复、点赞、举报记录与登录状态都会被永久清除，无法恢复。
                    {!isDemoMode && retentionDays ? ` ${retentionDays} 天未登录或未活跃使用的普通账号也会被系统自动清理。` : ''}
                  </p>
                </div>
                <button
                  ref={deleteTriggerRef}
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    setDeleteConfirm('');
                    setDeletePassword('');
                    setDeleteError('');
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 size={14} />
                  注销我的账号
                </button>
              </div>
            </section>
          )}
        </div>
      )}

      {deleteOpen && user && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleting) setDeleteOpen(false);
          }}
        >
          <section
            ref={deleteDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-account-title"
            tabIndex={-1}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-[#9f3027]">
                <Trash2 size={20} aria-hidden="true" />
                <h2 id="delete-account-title" className="text-lg font-bold">
                  确认注销账号
                </h2>
              </div>
              <button
                type="button"
                className="rounded-lg p-1 text-muted hover:bg-mist hover:text-ink disabled:opacity-50"
                onClick={() => setDeleteOpen(false)}
                disabled={deleting}
                aria-label="关闭注销确认"
              >
                <X size={18} />
              </button>
            </div>

            <p className="mt-3 text-[13px] leading-relaxed text-muted">
              此操作不可撤销。注销后，你的账号、笔记、讨论、回复、点赞、举报记录和全部登录会话都会被永久删除。
            </p>

            <form className="mt-4 space-y-3.5" onSubmit={handleDeleteAccount}>
              <div>
                <label className="label" htmlFor="delete-confirm-name">
                  请输入当前用户名确认
                  <span className="label-note">@{user.username || user.displayName}</span>
                </label>
                <input
                  ref={deleteNameRef}
                  id="delete-confirm-name"
                  type="text"
                  value={deleteConfirm}
                  onChange={(event) => setDeleteConfirm(event.target.value)}
                  className="input"
                  autoComplete="off"
                  maxLength={24}
                  disabled={deleting}
                />
              </div>

              <div>
                <label className="label" htmlFor="delete-confirm-password">
                  输入当前密码
                  {isDemoMode && <span className="label-note">演示账号可留空</span>}
                </label>
                <input
                  id="delete-confirm-password"
                  type="password"
                  value={deletePassword}
                  onChange={(event) => setDeletePassword(event.target.value)}
                  className="input"
                  autoComplete="current-password"
                  disabled={deleting}
                  required={!isDemoMode}
                />
              </div>

              {deleteError && (
                <div className="notice notice-error" role="alert">
                  {deleteError}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setDeleteOpen(false)}
                  disabled={deleting}
                >
                  取消
                </button>
                <button type="submit" className="btn btn-danger btn-sm" disabled={deleting}>
                  <Trash2 size={14} />
                  {deleting ? '正在注销…' : '永久注销账号'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

export default function ProfileApp({ modes }: { modes: ModeChapters[] }) {
  return (
    <AuthProvider>
      <ProfileInner modes={modes} />
    </AuthProvider>
  );
}
