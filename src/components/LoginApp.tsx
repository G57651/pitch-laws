import { useEffect, useState } from 'react';
import { ArrowRight, Check, Eye, EyeOff, Info, LogOut, Shield, Sparkles, User } from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { Avatar, BackendBadge, Spinner } from './ui';
import { backendMode, isDemoMode, signIn, signOut, signUp } from '@/lib/backend';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@/lib/demo-data';
import { errorMessage, safeNext } from '@/lib/format';
import PitchSvg from './PitchSvg';

type Mode = 'login' | 'register';

function LoginInner() {
  const { user, loading, refresh } = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [next, setNext] = useState('/notes');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const rawNext = safeNext(params.get('next'));
    if (rawNext && !rawNext.startsWith('/login')) setNext(rawNext);
    if (params.get('mode') === 'register') setMode('register');
  }, []);

  const redirect = (target: string) => {
    window.location.href = target;
  };

  const handleSubmit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setInfo('');

    const trimmedUsername = username.trim().normalize('NFKC');
    if (backendMode === 'supabase') {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedUsername)) {
        setError('请输入有效的邮箱地址');
        return;
      }
    } else {
      if (trimmedUsername.length < 2) {
        setError('用户名至少需要 2 个字符');
        return;
      }
      if (trimmedUsername.length > 24) {
        setError('用户名不能超过 24 个字符');
        return;
      }
      if (!/^[\p{L}\p{N}_-]+$/u.test(trimmedUsername)) {
        setError('用户名仅支持中文、字母、数字、下划线和短横线');
        return;
      }
    }
    if (password.length < 6) {
      setError('密码至少需要 6 位');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await signIn(trimmedUsername, password);
        redirect(next);
        return;
      }
      const result = await signUp(trimmedUsername, password);
      if (result.needsEmailConfirmation) {
        setInfo('注册成功！验证邮件已发送到你的邮箱，请完成验证后返回登录。');
        setMode('login');
        setPassword('');
        return;
      }
      redirect(next);
    } catch (err) {
      setError(errorMessage(err, mode === 'login' ? '登录失败，请稍后重试' : '注册失败，请稍后重试'));
    } finally {
      setSubmitting(false);
    }
  };

  const quickLogin = async (accountEmail: string) => {
    setError('');
    setInfo('');
    setSubmitting(true);
    try {
      await signIn(accountEmail, DEMO_PASSWORD);
      redirect(next);
    } catch (err) {
      setError(errorMessage(err, '登录失败，请稍后重试'));
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setSubmitting(true);
    try {
      await signOut();
      await refresh();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="shell py-9 sm:py-12">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_460px] lg:gap-8">
        {/* 左侧品牌区 */}
        <section className="hero-bg mood-11 order-2 hidden min-w-0 overflow-hidden rounded-[28px] p-7 text-cream lg:order-1 lg:block lg:p-9">
          <div className="relative">
            <p className="eyebrow text-card-yellow">Matchday Account</p>
            <h1 className="cn-title mt-3 max-w-lg text-[32px] leading-tight text-cream">
              登录后，把规则
              <br />
              读成自己的笔记
            </h1>
            <p className="mt-4 max-w-lg text-[14.5px] leading-relaxed text-cream/70">
              一个账号同时打通学习笔记、讨论区、个人主页与管理后台。写下的每一条笔记都可以关联赛制、章节与小节，也可以公开分享给其他球友。
            </p>

            <ul className="mt-7 space-y-3">
              {[
                ['学习笔记', 'Markdown 编辑、自动保存、本地草稿、导出 .md；公开或仅自己可见'],
                ['规则讨论', '围绕条款发帖、回复、点赞；可按赛制与章节筛选，支持举报'],
                ['个人主页', '展示公开笔记与讨论，管理员可处理举报与隐藏内容'],
              ].map(([title, desc], index) => (
                <li key={title} className="flex items-start gap-3">
                  <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cream/10 font-display text-[13px] font-bold text-card-yellow">
                    {index + 1}
                  </span>
                  <span className="text-[13.5px] leading-relaxed text-cream/80">
                    <strong className="font-semibold text-cream">{title}：</strong>
                    {desc}
                  </span>
                </li>
              ))}
            </ul>

            <div className="mt-8 max-w-md">
              <PitchSvg mode="11" showSpots={false} />
            </div>
            <p className="mt-3 text-[11.5px] text-cream/65">十一人制与五人制 · 2026/27 规则学习站 · 免费使用</p>
          </div>
        </section>

        {/* 右侧表单 */}
        <section className="order-1 min-w-0 lg:order-2">
          <div className="card p-5 sm:p-7">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="eyebrow text-grass">Account</p>
                <h2 className="cn-title mt-1.5 text-[24px] text-ink">
                  {user ? '你已登录' : mode === 'login' ? '登录执哨' : '创建新账号'}
                </h2>
              </div>
              <BackendBadge />
            </div>

            {loading ? (
              <div className="py-10 text-center">
                <Spinner label="正在读取登录状态…" />
              </div>
            ) : user ? (
              <div className="mt-6">
                <div className="flex items-center gap-3 rounded-2xl border border-line bg-[#f8faf5] p-4">
                  <Avatar name={user.displayName} seed={user.avatarSeed} size="lg" />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-[16px] font-bold text-ink">{user.displayName}</p>
                      <span className={`chip !h-5 !text-[11px] ${user.role === 'admin' ? 'chip-yellow' : ''}`}>
                        {user.role === 'admin' ? '管理员' : '成员'}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[13px] text-muted">@{user.username || user.email}</p>
                    {user.bio && <p className="mt-1 line-clamp-2 text-[12.5px] text-muted">{user.bio}</p>}
                  </div>
                </div>

                <div className="mt-5 grid gap-2 sm:grid-cols-2">
                  <a href={next} className="btn btn-primary btn-block">
                    继续前往
                    <ArrowRight size={15} />
                  </a>
                  <a href={`/u?id=${encodeURIComponent(user.id)}`} className="btn btn-outline btn-block">
                    <User size={15} />
                    我的主页
                  </a>
                  {user.role === 'admin' && (
                    <a href="/admin" className="btn btn-outline btn-block">
                      <Shield size={15} />
                      管理后台
                    </a>
                  )}
                  <button
                    type="button"
                    className="btn btn-outline btn-block !text-[#a3362d]"
                    onClick={() => void handleSignOut()}
                    disabled={submitting}
                  >
                    <LogOut size={15} />
                    {submitting ? '正在退出…' : '退出并切换账号'}
                  </button>
                </div>

                <p className="mt-4 text-center text-[12px] leading-relaxed text-muted">
                  {isDemoMode
                    ? '当前为本地演示模式：登录状态只保存在这个浏览器。'
                    : '你正在使用云端账号，笔记、讨论与资料会跨设备同步。'}
                </p>
              </div>
            ) : (
              <>
                <div className="mt-5 flex rounded-full border border-line bg-[#f6f8f3] p-1" role="tablist" aria-label="登录或注册">
                  {(
                    [
                      ['login', '登录'],
                      ['register', '注册'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={mode === key}
                      className={`h-9 flex-1 rounded-full text-[13.5px] font-semibold transition-colors ${
                        mode === key ? 'bg-forest text-cream shadow-sm' : 'text-muted hover:text-ink'
                      }`}
                      onClick={() => {
                        setMode(key);
                        setError('');
                        setInfo('');
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <form className="mt-5 space-y-4" onSubmit={handleSubmit} noValidate>
                  <div>
                    <label className="label" htmlFor="login-username">
                      {backendMode === 'supabase' ? '邮箱' : '用户名'}
                    </label>
                    <input
                      id="login-username"
                      type={backendMode === 'supabase' ? 'email' : 'text'}
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      placeholder={backendMode === 'supabase' ? 'you@example.com' : '2–24 位中文、字母、数字、下划线或短横线'}
                      className="input"
                      autoComplete={backendMode === 'supabase' ? 'email' : 'username'}
                      inputMode={backendMode === 'supabase' ? 'email' : 'text'}
                      maxLength={backendMode === 'supabase' ? undefined : 24}
                      required
                    />
                  </div>

                  <div>
                    <label className="label" htmlFor="login-password">
                      密码
                      {mode === 'register' && <span className="label-note">至少 6 位</span>}
                    </label>
                    <div className="relative">
                      <input
                        id="login-password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder={mode === 'register' ? '设置一个至少 6 位的密码' : '输入密码'}
                        className="input !pr-16"
                        autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                        required
                      />
                      <button
                        type="button"
                        className="absolute right-2 top-1/2 inline-flex h-11 -translate-y-1/2 items-center gap-1 rounded-lg px-2 text-[12px] text-muted transition-colors hover:bg-mist hover:text-ink sm:h-8"
                        onClick={() => setShowPassword((value) => !value)}
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      >
                        {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                        {showPassword ? '隐藏' : '显示'}
                      </button>
                    </div>
                  </div>

                  {error && (
                    <div className="notice notice-error" role="alert">
                      {error}
                    </div>
                  )}
                  {info && (
                    <div className="notice notice-success" role="status">
                      {info}
                    </div>
                  )}

                  <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={submitting}>
                    {submitting ? (
                      '处理中…'
                    ) : mode === 'login' ? (
                      <>
                        登录
                        <ArrowRight size={16} />
                      </>
                    ) : (
                      <>
                        <Check size={16} />
                        创建账号
                      </>
                    )}
                  </button>
                </form>

                {mode === 'login' ? (
                  <p className="mt-4 text-center text-[12.5px] text-muted">
                    还没有账号？
                    <button
                      type="button"
                      className="link-quiet ml-1"
                      onClick={() => {
                        setMode('register');
                        setError('');
                        setInfo('');
                      }}
                    >
                      立即注册
                    </button>
                  </p>
                ) : (
                  <p className="mt-4 text-center text-[12.5px] text-muted">
                    已有账号？
                    <button
                      type="button"
                      className="link-quiet ml-1"
                      onClick={() => {
                        setMode('login');
                        setError('');
                        setInfo('');
                      }}
                    >
                      直接登录
                    </button>
                  </p>
                )}

                {isDemoMode ? (
                  <div className="mt-6 rounded-2xl border border-[#f0dca6] bg-[#fdf8ea] p-4">
                    <p className="flex items-center gap-1.5 text-[13px] font-bold text-[#6b4a0d]">
                      <Sparkles size={14} />
                      本地演示模式提示
                    </p>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[#7a5a1e]">
                      数据只保存在当前浏览器。登录时输入新用户名会自动注册（密码至少 6 位）；也可以一键使用下面的演示账号体验不同身份（统一密码{' '}
                      <code className="rounded bg-black/5 px-1 font-mono">{DEMO_PASSWORD}</code>）。
                    </p>
                    <div className="mt-3 space-y-2">
                      {DEMO_ACCOUNTS.map((account) => (
                        <button
                          key={account.id}
                          type="button"
                          className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#ead9ab] bg-white/70 px-3 py-2.5 text-left transition-colors hover:border-[#d2b365] hover:bg-white disabled:opacity-60"
                          onClick={() => void quickLogin(account.email)}
                          disabled={submitting}
                        >
                          <span className="min-w-0">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-semibold text-ink">{account.displayName}</span>
                              <span className={`chip !h-4 !px-1.5 !text-[10px] ${account.role === 'admin' ? 'chip-yellow' : ''}`}>
                                {account.label}
                              </span>
                            </span>
                            <span className="mt-0.5 block truncate text-[11.5px] text-[#8a6a2a]">
                              {account.email} · {account.hint}
                            </span>
                          </span>
                          <span className="shrink-0 text-[12px] font-semibold text-[#8a5a0a]">一键登录 →</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="mt-6 flex items-start gap-2 rounded-2xl bg-mist p-3.5 text-[12px] leading-relaxed text-muted">
                    <Info size={14} className="mt-0.5 shrink-0" />
                    <span>
                      {backendMode === 'cloudflare'
                        ? '云端账号使用用户名 + 密码登录，数据会跨设备同步。所有注册用户均为普通成员，管理员从独立入口登录。'
                        : '账号使用邮箱 + 密码登录。如果站点开启了邮箱验证，注册后需要先查收验证邮件；请勿在公共设备勾选“记住我”类浏览器提示。'}
                    </span>
                  </div>
                )}
              </>
            )}
          </div>

          <p className="mt-4 flex items-start gap-2 px-2 text-[12px] leading-relaxed text-muted">
            <Info size={13} className="mt-0.5 shrink-0" />
            <span>
              继续即表示你同意：在笔记与讨论中遵守公序良俗，不发布广告、侵权或人身攻击内容。用户名仅用于登录与识别身份。
              <a href="/admin-login" className="ml-2 font-semibold text-grass hover:underline">
                管理员入口
              </a>
            </span>
          </p>
        </section>
      </div>
    </div>
  );
}

export default function LoginApp() {
  return (
    <AuthProvider>
      <LoginInner />
    </AuthProvider>
  );
}
