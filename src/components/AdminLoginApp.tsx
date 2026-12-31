import { useState } from 'react';
import { ArrowRight, Eye, EyeOff, KeyRound, LogOut, Shield, ShieldAlert } from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { BackendBadge, Spinner } from './ui';
import { adminSignIn, isDemoMode, signOut } from '@/lib/backend';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@/lib/demo-data';
import { errorMessage } from '@/lib/format';

function AdminLoginInner() {
  const { user, loading, refresh } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (!username.trim()) {
      setError('请输入管理员用户名');
      return;
    }
    if (!password) {
      setError('请输入管理员密码');
      return;
    }
    setSubmitting(true);
    try {
      await adminSignIn(username, password);
      window.location.href = '/admin';
    } catch (err) {
      setError(errorMessage(err, '管理员登录失败，请稍后重试'));
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setSubmitting(true);
    try {
      await signOut();
      await refresh();
      setError('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="shell py-10 sm:py-14">
      <div className="mx-auto max-w-xl">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <p className="eyebrow text-grass">Restricted Access</p>
            <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">管理员入口</h1>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              管理后台使用独立凭据登录，普通注册账号不会自动获得管理权限。
            </p>
          </div>
          <BackendBadge />
        </div>

        <section className="card overflow-hidden">
          <div className="hero-bg px-6 py-7 text-cream sm:px-8">
            <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-cream/10 text-card-yellow">
              <Shield size={22} aria-hidden="true" />
            </span>
            <h2 className="cn-title mt-4 text-[23px] text-cream">后台管理验证</h2>
            <p className="mt-2 text-[13px] leading-relaxed text-cream/65">
              验证通过后可处理举报、隐藏或恢复讨论内容，并保留完整处理记录。
            </p>
          </div>

          <div className="p-5 sm:p-8">
            {loading ? (
              <Spinner label="正在读取登录状态…" />
            ) : user?.role === 'admin' ? (
              <div>
                <div className="notice notice-success" role="status">
                  管理员身份已验证：{user.displayName}（@{user.username || user.email}）
                </div>
                <div className="mt-5 grid gap-2 sm:grid-cols-2">
                  <a href="/admin" className="btn btn-primary btn-block">
                    进入管理后台
                    <ArrowRight size={15} />
                  </a>
                  <button
                    type="button"
                    className="btn btn-outline btn-block"
                    onClick={() => void handleSignOut()}
                    disabled={submitting}
                  >
                    <LogOut size={15} />
                    {submitting ? '正在退出…' : '退出管理员账号'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {user && (
                  <div className="notice notice-warn mb-5" role="status">
                    <ShieldAlert size={16} className="mt-0.5 shrink-0" />
                    <span>
                      当前登录的是普通账号「{user.displayName}」。输入管理员凭据后会切换为管理员会话。
                    </span>
                  </div>
                )}

                <form className="space-y-4" onSubmit={handleSubmit} noValidate>
                  <div>
                    <label className="label" htmlFor="admin-username">
                      管理员用户名
                    </label>
                    <input
                      id="admin-username"
                      type="text"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      placeholder="输入管理员用户名"
                      className="input"
                      autoComplete="username"
                      maxLength={24}
                      required
                    />
                  </div>

                  <div>
                    <label className="label" htmlFor="admin-password">
                      管理员密码
                    </label>
                    <div className="relative">
                      <input
                        id="admin-password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        placeholder="输入管理员密码"
                        className="input !pr-16"
                        autoComplete="current-password"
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

                  <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={submitting}>
                    <KeyRound size={16} />
                    {submitting ? '正在验证…' : '验证并进入管理后台'}
                  </button>
                </form>

                {isDemoMode ? (
                  <div className="mt-5 rounded-2xl border border-[#f0dca6] bg-[#fdf8ea] p-4 text-[12px] leading-relaxed text-[#7a5a1e]">
                    本地演示模式可使用管理员用户名{' '}
                    <code className="rounded bg-black/5 px-1">{DEMO_ACCOUNTS[0].email.split('@')[0]}</code> 和密码{' '}
                    <code className="rounded bg-black/5 px-1">{DEMO_PASSWORD}</code>。
                  </div>
                ) : (
                  <p className="mt-5 text-[12px] leading-relaxed text-muted">
                    管理员用户名和密码由 Cloudflare Pages 的 <code>ADMIN_USERNAME</code> 与{' '}
                    <code>ADMIN_PASSWORD</code> 环境变量独立配置。
                  </p>
                )}
              </>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4 text-[12.5px] text-muted">
              <a href="/login" className="link-quiet">
                普通用户登录 / 注册
              </a>
              <a href="/" className="link-quiet">
                返回首页
              </a>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default function AdminLoginApp() {
  return (
    <AuthProvider>
      <AdminLoginInner />
    </AuthProvider>
  );
}
