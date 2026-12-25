import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clock,
  ExternalLink,
  Flag,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ThumbsUp,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { Avatar, BackendBadge, DemoStrip, EmptyState, Spinner } from './ui';
import type { AdminOverview, ContentStatus, ModeChapters, Report, TargetType } from '@/lib/types';
import {
  getAdminOverview,
  resolveReport,
  setCommentStatus,
  setThreadStatus,
  signOut,
} from '@/lib/backend';
import { errorMessage, excerpt, timeAgo } from '@/lib/format';
import { isDemoMode } from '@/lib/backend';

interface Notice {
  type: 'success' | 'error' | 'info';
  text: string;
}

type ReportView = 'all' | 'open' | 'done';
type AdminTab = 'reports' | 'hidden';

function AdminInner({ modes }: { modes: ModeChapters[] }) {
  void modes;
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id ?? '';
  const isAdmin = user?.role === 'admin';

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [actionKey, setActionKey] = useState<string | null>(null);
  const [tab, setTab] = useState<AdminTab>('reports');
  const [reportView, setReportView] = useState<ReportView>('all');
  const [loginHref, setLoginHref] = useState('/login');
  const aliveRef = useRef(true);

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

  useEffect(() => {
    if (authLoading) return;
    if (!user || user.role !== 'admin') {
      setOverview(null);
      setLoading(false);
      setError('');
      return;
    }
    let alive = true;
    setLoading(true);
    setError('');
    getAdminOverview()
      .then((data) => {
        if (alive) setOverview(data);
      })
      .catch((err) => {
        if (alive) setError(errorMessage(err, '加载管理数据失败，请稍后重试'));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [authLoading, userId, isAdmin, reloadKey]);

  const runAction = async (key: string, task: () => Promise<void>, successText: string) => {
    if (actionKey) return;
    setActionKey(key);
    try {
      await task();
      if (!aliveRef.current) return;
      setNotice({ type: 'success', text: successText });
      setReloadKey((value) => value + 1);
    } catch (err) {
      if (!aliveRef.current) return;
      setNotice({ type: 'error', text: errorMessage(err, '操作失败，请稍后重试') });
    } finally {
      if (aliveRef.current) setActionKey(null);
    }
  };

  const changeTargetStatus = async (targetType: TargetType, targetId: string, status: ContentStatus) => {
    if (targetType === 'thread') await setThreadStatus(targetId, status);
    else await setCommentStatus(targetId, status);
  };

  const handleHideAndResolve = (report: Report) =>
    runAction(
      `${report.id}:resolve`,
      async () => {
        await changeTargetStatus(report.targetType, report.targetId, 'hidden');
        await resolveReport(report.id, 'resolved');
      },
      '已隐藏内容并结案，普通用户将看不到该内容',
    );

  const handleResolveKeepHidden = (report: Report) =>
    runAction(`${report.id}:resolve`, () => resolveReport(report.id, 'resolved'), '举报已结案，内容保持隐藏');

  const handleResolveDeleted = (report: Report) =>
    runAction(`${report.id}:resolve`, () => resolveReport(report.id, 'resolved'), '举报已结案');

  const handleRestoreAndResolve = (report: Report) =>
    runAction(
      `${report.id}:resolve`,
      async () => {
        await changeTargetStatus(report.targetType, report.targetId, 'visible');
        await resolveReport(report.id, 'resolved');
      },
      '已恢复内容显示并结案',
    );

  const handleDismiss = (report: Report) =>
    runAction(`${report.id}:dismiss`, () => resolveReport(report.id, 'dismissed'), '已驳回该举报');

  const handleRestoreTarget = (targetType: TargetType, targetId: string, key: string) =>
    runAction(key, () => changeTargetStatus(targetType, targetId, 'visible'), '内容已恢复显示');

  const handleHideTarget = (targetType: TargetType, targetId: string, key: string) =>
    runAction(key, () => changeTargetStatus(targetType, targetId, 'hidden'), '内容已隐藏');

  const reports = overview?.reports ?? [];
  const openReports = reports.filter((item) => item.status === 'open');
  const doneReports = reports.filter((item) => item.status !== 'open');
  const hiddenThreads = overview?.hiddenThreads ?? [];
  const hiddenComments = overview?.hiddenComments ?? [];

  const filteredReports = useMemo(() => {
    if (reportView === 'open') return openReports;
    if (reportView === 'done') return doneReports;
    return reports;
  }, [reports, reportView, openReports, doneReports]);

  const handleSwitchAccount = async () => {
    try {
      await signOut();
      window.location.href = '/login?next=%2Fadmin';
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '退出登录失败，请稍后重试') });
    }
  };

  return (
    <div className="shell py-8 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow text-grass">Moderation</p>
          <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">管理后台</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            处理讨论区举报：隐藏违规帖子或回复、恢复误判内容、结案或驳回举报。隐藏操作不会物理删除内容，处理记录会保留。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BackendBadge />
          <a href="/discussions" className="btn btn-outline btn-sm">
            <MessageSquare size={14} />
            返回讨论区
          </a>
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

      {authLoading ? (
        <div className="mt-8">
          <Spinner label="正在读取登录状态…" />
        </div>
      ) : !user ? (
        <div className="card mt-6 flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-mist text-forest">
              <Shield size={20} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-[16px] font-bold text-ink">请先登录管理员账号</h2>
              <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
                管理后台只对管理员开放。{
                  isDemoMode
                    ? '演示模式下可使用 admin@pitchlaws.local / demo1234 登录体验。'
                    : '请使用管理员账号登录；站点首次启用云端时，第一个注册的账号会自动成为管理员。'
                }
              </p>
            </div>
          </div>
          <a href={loginHref} className="btn btn-primary shrink-0">
            去登录
            <ArrowRight size={15} />
          </a>
        </div>
      ) : !isAdmin ? (
        <div className="card mt-6 p-6">
          <div className="flex items-start gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#fceeed] text-[#a3362d]">
              <ShieldAlert size={20} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-[16px] font-bold text-ink">当前账号没有管理员权限</h2>
              <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
                你正在以「{user.displayName}」（{user.email}）登录，角色为普通成员。{
                  isDemoMode
                    ? '可以退出后使用演示管理员账号 admin@pitchlaws.local 登录。'
                    : '如需管理权限，请退出后使用站点管理员账号登录。'
                }
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSwitchAccount()}>
                  切换账号
                </button>
                <a href="/discussions" className="btn btn-outline btn-sm">
                  返回讨论区
                </a>
              </div>
            </div>
          </div>
        </div>
      ) : loading && !overview ? (
        <div className="mt-8 space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            {[0, 1, 2, 3].map((item) => (
              <span key={item} className="skeleton block h-24 rounded-2xl" />
            ))}
          </div>
          <Spinner label="正在加载管理数据…" />
        </div>
      ) : error && !overview ? (
        <div className="card mt-6 p-6">
          <div className="notice notice-error flex-wrap items-center justify-between gap-2" role="alert">
            <span>{error}</span>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RefreshCw size={13} />
              重试
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-6 space-y-5">
          {/* 概览 */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {(
              [
                { label: '待处理举报', value: openReports.length, Icon: AlertTriangle, tone: 'text-[#8a5a0a] bg-[#fdf5e3]' },
                { label: '已处理举报', value: doneReports.length, Icon: Check, tone: 'text-[#14532d] bg-[#eaf5ec]' },
                { label: '已隐藏帖子', value: hiddenThreads.length, Icon: MessageSquare, tone: 'text-[#3f5348] bg-mist' },
                { label: '已隐藏回复', value: hiddenComments.length, Icon: Flag, tone: 'text-[#3f5348] bg-mist' },
              ] as const
            ).map(({ label, value, Icon, tone }) => (
              <div key={label} className="card flex items-center gap-3.5 p-4">
                <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${tone}`}>
                  <Icon size={19} aria-hidden="true" />
                </span>
                <div>
                  <p className="font-display text-[30px] font-bold leading-none text-ink">{value}</p>
                  <p className="mt-1 text-[12px] text-muted">{label}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex rounded-full border border-line bg-white p-1" role="tablist" aria-label="管理模块">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'reports'}
                className={`h-9 rounded-full px-4 text-[13.5px] font-semibold transition-colors ${
                  tab === 'reports' ? 'bg-forest text-cream' : 'text-muted hover:text-ink'
                }`}
                onClick={() => setTab('reports')}
              >
                举报处理（{reports.length}）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'hidden'}
                className={`h-9 rounded-full px-4 text-[13.5px] font-semibold transition-colors ${
                  tab === 'hidden' ? 'bg-forest text-cream' : 'text-muted hover:text-ink'
                }`}
                onClick={() => setTab('hidden')}
              >
                已隐藏内容（{hiddenThreads.length + hiddenComments.length}）
              </button>
            </div>

            {tab === 'reports' && (
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', `全部 ${reports.length}`],
                    ['open', `待处理 ${openReports.length}`],
                    ['done', `已处理 ${doneReports.length}`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`tag-btn ${reportView === key ? 'is-active' : ''}`}
                    onClick={() => setReportView(key)}
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setReloadKey((key) => key + 1)}
                  disabled={loading}
                  title="刷新数据"
                >
                  <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                  刷新
                </button>
              </div>
            )}
          </div>

          {/* 举报列表 */}
          {tab === 'reports' && (
            <div className="space-y-3">
              {filteredReports.length === 0 && (
                <EmptyState
                  icon={<Shield size={28} />}
                  title={reportView === 'open' ? '没有待处理的举报' : '还没有举报记录'}
                  desc="讨论区一切正常。有新举报时会出现在这里，并显示被举报内容与作者。"
                  action={
                    reportView !== 'all' ? (
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => setReportView('all')}>
                        查看全部
                      </button>
                    ) : undefined
                  }
                />
              )}

              {filteredReports.map((report) => {
                const busy = actionKey !== null;
                const statusChip =
                  report.status === 'open' ? (
                    <span className="chip chip-yellow !h-5 !text-[11px]">待处理</span>
                  ) : report.status === 'resolved' ? (
                    <span className="chip chip-teal !h-5 !text-[11px]">已结案</span>
                  ) : (
                    <span className="chip !h-5 !text-[11px]">已驳回</span>
                  );
                const targetChip =
                  report.targetStatus === 'hidden' ? (
                    <span className="chip chip-danger !h-5 !text-[11px]">内容已隐藏</span>
                  ) : report.targetStatus === 'deleted' ? (
                    <span className="chip !h-5 !text-[11px]">内容已删除</span>
                  ) : (
                    <span className="chip chip-outline !h-5 !text-[11px]">内容正常显示</span>
                  );

                return (
                  <article key={report.id} className="card p-5">
                    <div className="flex flex-wrap items-center gap-2">
                      {statusChip}
                      <span className="chip !h-5 !text-[11px]">
                        {report.targetType === 'thread' ? '举报帖子' : '举报回复'}
                      </span>
                      {targetChip}
                      <span className="ml-auto inline-flex items-center gap-1 text-[11.5px] text-muted">
                        <Clock size={11} />
                        {timeAgo(report.createdAt)}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <h2 className="text-[16px] font-bold text-ink">
                        <span className="mr-2 rounded-md bg-[#fceeed] px-2 py-0.5 text-[12.5px] font-semibold text-[#a3362d]">
                          {report.reason}
                        </span>
                      </h2>
                      <span className="text-[12.5px] text-muted">
                        举报人：
                        <span className="font-medium text-[#3f5348]">{report.reporterName}</span>
                      </span>
                    </div>

                    {report.detail && (
                      <p className="mt-2 rounded-xl bg-[#f8faf5] px-3.5 py-2.5 text-[13px] leading-relaxed text-[#3b4e44]">
                        “{report.detail}”
                      </p>
                    )}

                    <div className="mt-3 rounded-xl border border-line bg-white p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[12px] text-muted">
                          {report.targetType === 'thread' ? '被举报帖子' : '被举报回复（所属帖子）'}
                        </p>
                        {report.targetThreadId && report.targetStatus !== 'deleted' && (
                          <a
                            href={`/discussions?id=${encodeURIComponent(report.targetThreadId)}`}
                            className="inline-flex items-center gap-1 text-[12px] font-semibold text-grass hover:underline"
                          >
                            <ExternalLink size={12} />
                            查看原帖（管理员可见隐藏内容）
                          </a>
                        )}
                      </div>
                      <p className="mt-1.5 text-[14px] font-semibold leading-snug text-ink">
                        {report.targetTitle || '（内容已删除）'}
                      </p>
                      {report.targetExcerpt && (
                        <p className="mt-1 line-clamp-3 text-[13px] leading-relaxed text-muted">“{report.targetExcerpt}”</p>
                      )}
                      {report.targetAuthor && (
                        <p className="mt-2 text-[12px] text-muted">
                          内容作者：<span className="font-medium text-[#3f5348]">{report.targetAuthor}</span>
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
                      {report.status === 'open' ? (
                        <>
                          {report.targetStatus === 'visible' && (
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={busy}
                              onClick={() => void handleHideAndResolve(report)}
                            >
                              <Shield size={14} />
                              {actionKey === `${report.id}:resolve` ? '处理中…' : '隐藏内容并结案'}
                            </button>
                          )}
                          {report.targetStatus === 'hidden' && (
                            <>
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                disabled={busy}
                                onClick={() => void handleResolveKeepHidden(report)}
                              >
                                <Check size={14} />
                                {actionKey === `${report.id}:resolve` ? '处理中…' : '保持隐藏并结案'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                disabled={busy}
                                onClick={() => void handleRestoreAndResolve(report)}
                              >
                                <RotateCcw size={14} />
                                恢复显示并结案
                              </button>
                            </>
                          )}
                          {report.targetStatus === 'deleted' && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={busy}
                              onClick={() => void handleResolveDeleted(report)}
                            >
                              <Check size={14} />
                              {actionKey === `${report.id}:resolve` ? '处理中…' : '结案（内容已删除）'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm ml-auto"
                            disabled={busy}
                            onClick={() => void handleDismiss(report)}
                          >
                            <X size={14} />
                            {actionKey === `${report.id}:dismiss` ? '处理中…' : '驳回举报'}
                          </button>
                        </>
                      ) : (
                        <>
                          <span className="text-[12.5px] text-muted">
                            {report.status === 'resolved' ? '已结案' : '已驳回'}
                            {report.resolvedAt ? ` · ${timeAgo(report.resolvedAt)}` : ''}
                          </span>
                          {report.targetStatus === 'hidden' && (
                            <button
                              type="button"
                              className="btn btn-outline btn-sm ml-auto"
                              disabled={busy}
                              onClick={() =>
                                void handleRestoreTarget(
                                  report.targetType,
                                  report.targetId,
                                  `${report.id}:restore-target`,
                                )
                              }
                            >
                              <RotateCcw size={14} />
                              {actionKey === `${report.id}:restore-target` ? '处理中…' : '恢复显示该内容'}
                            </button>
                          )}
                          {report.status === 'dismissed' && report.targetStatus === 'visible' && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm ml-auto"
                              disabled={busy}
                              onClick={() =>
                                void handleHideTarget(report.targetType, report.targetId, `${report.id}:hide-target`)
                              }
                            >
                              <Shield size={14} />
                              {actionKey === `${report.id}:hide-target` ? '处理中…' : '隐藏该内容'}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* 已隐藏内容 */}
          {tab === 'hidden' && (
            <div className="space-y-5">
              {hiddenThreads.length === 0 && hiddenComments.length === 0 && (
                <EmptyState
                  icon={<Shield size={28} />}
                  title="没有被隐藏的内容"
                  desc="在「举报处理」中隐藏违规帖子或回复后，会出现在这里，随时可以恢复显示。"
                />
              )}

              {hiddenThreads.length > 0 && (
                <section className="card p-5">
                  <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
                    <MessageSquare size={17} className="text-grass" aria-hidden="true" />
                    已隐藏帖子
                    <span className="font-display text-[17px] font-semibold text-grass">{hiddenThreads.length}</span>
                  </h2>
                  <ul className="mt-4 space-y-3">
                    {hiddenThreads.map((thread) => (
                      <li key={thread.id} className="rounded-xl border border-dashed border-line bg-[#fafaf7] p-4">
                        <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                          <Avatar name={thread.authorName} seed={thread.userId} size="sm" />
                          <span className="font-medium text-[#3f5348]">{thread.authorName}</span>
                          <span className="divider-dot" aria-hidden="true" />
                          <span>{timeAgo(thread.createdAt)}</span>
                          <span className="divider-dot" aria-hidden="true" />
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare size={11} />
                            {thread.replyCount}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ThumbsUp size={11} />
                            {thread.likeCount}
                          </span>
                          <span className="chip chip-danger !h-5 !text-[11px]">已隐藏</span>
                        </div>
                        <p className="mt-2 text-[15px] font-bold leading-snug text-ink">{thread.title}</p>
                        <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">
                          {excerpt(thread.body, 140)}
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <a
                            href={`/discussions?id=${encodeURIComponent(thread.id)}`}
                            className="btn btn-outline btn-sm"
                          >
                            <ExternalLink size={13} />
                            查看原帖
                          </a>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={actionKey !== null}
                            onClick={() => void handleRestoreTarget('thread', thread.id, `hidden-thread:${thread.id}`)}
                          >
                            <RotateCcw size={13} />
                            {actionKey === `hidden-thread:${thread.id}` ? '处理中…' : '恢复显示'}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {hiddenComments.length > 0 && (
                <section className="card p-5">
                  <h2 className="flex items-center gap-2 text-[16px] font-bold text-ink">
                    <Flag size={16} className="text-grass" aria-hidden="true" />
                    已隐藏回复
                    <span className="font-display text-[17px] font-semibold text-grass">{hiddenComments.length}</span>
                  </h2>
                  <ul className="mt-4 space-y-3">
                    {hiddenComments.map((comment) => (
                      <li key={comment.id} className="rounded-xl border border-dashed border-line bg-[#fafaf7] p-4">
                        <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
                          <Avatar name={comment.authorName} seed={comment.userId} size="sm" />
                          <span className="font-medium text-[#3f5348]">{comment.authorName}</span>
                          <span className="divider-dot" aria-hidden="true" />
                          <span>{timeAgo(comment.createdAt)}</span>
                          <span className="chip chip-danger !h-5 !text-[11px]">已隐藏</span>
                        </div>
                        <p className="mt-2 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[#26362e]">
                          {comment.body}
                        </p>
                        <p className="mt-1.5 text-[12px] text-muted">所属帖子：{comment.threadTitle}</p>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {comment.threadId && (
                            <a
                              href={`/discussions?id=${encodeURIComponent(comment.threadId)}`}
                              className="btn btn-outline btn-sm"
                            >
                              <ExternalLink size={13} />
                              查看原帖
                            </a>
                          )}
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={actionKey !== null}
                            onClick={() =>
                              void handleRestoreTarget('comment', comment.id, `hidden-comment:${comment.id}`)
                            }
                          >
                            <RotateCcw size={13} />
                            {actionKey === `hidden-comment:${comment.id}` ? '处理中…' : '恢复显示'}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}

          <p className="px-1 text-[12px] leading-relaxed text-muted">
            说明：管理员可以在讨论详情页直接隐藏帖子或回复，也可以在举报卡片中一键「隐藏内容并结案」。隐藏内容不会出现在普通用户的列表与详情里，但管理员仍可通过原帖链接查看与恢复。
          </p>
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
