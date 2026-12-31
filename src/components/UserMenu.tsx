import { useEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, LogOut, Settings, Shield, User } from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { Avatar } from './ui';
import { isDemoMode, signOut } from '@/lib/backend';

function UserMenuInner() {
  const { user, loading } = useAuth();
  const [open, setOpen] = useState(false);
  const [loginHref, setLoginHref] = useState('/login');
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const path = `${window.location.pathname}${window.location.search}`;
    if (path.startsWith('/login')) setLoginHref('/login');
    else setLoginHref(`/login?next=${encodeURIComponent(path)}`);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (loading) {
    return (
      <span className="btn btn-accent btn-sm pointer-events-none" role="status" aria-label="正在读取登录状态">
        <User size={15} />
        登录<span className="hidden sm:inline"> / 注册</span>
      </span>
    );
  }

  if (!user) {
    return (
      <a href={loginHref} className="btn btn-accent btn-sm">
        <User size={15} />
        登录<span className="hidden sm:inline"> / 注册</span>
      </a>
    );
  }

  const handleSignOut = async () => {
    setBusy(true);
    try {
      await signOut();
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative" ref={wrapRef}>
      <button
        type="button"
        className="inline-flex h-10 items-center gap-2 rounded-full border border-cream/20 bg-cream/5 pl-1 pr-2.5 text-cream transition-colors hover:bg-cream/15"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Avatar name={user.displayName} seed={user.avatarSeed} />
        <span className="hidden max-w-[96px] truncate text-[13.5px] font-semibold lg:inline">{user.displayName}</span>
        <ChevronDown size={15} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className="anim-pop absolute right-0 top-full z-50 mt-2 w-64 overflow-hidden rounded-2xl border border-line bg-white text-ink shadow-[0_18px_48px_-16px_rgba(6,37,28,0.4)]"
        >
          <div className="border-b border-line bg-[#f6f8f3] px-4 py-3">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-bold text-ink">{user.displayName}</p>
              <span className={`chip ${user.role === 'admin' ? 'chip-yellow' : ''} !h-5 !text-[11px]`}>
                {user.role === 'admin' ? '管理员' : '成员'}
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-muted">@{user.username || user.email}</p>
          </div>
          <div className="py-1.5">
            <a
              href="/notes"
              role="menuitem"
              className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-mist"
              onClick={() => setOpen(false)}
            >
              <BookOpen size={16} className="text-grass" />
              学习笔记
            </a>
            <a
              href={`/u?id=${encodeURIComponent(user.id)}`}
              role="menuitem"
              className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-mist"
              onClick={() => setOpen(false)}
            >
              <User size={16} className="text-grass" />
              我的主页
            </a>
            {user.role !== 'admin' && (
              <a
                href={`/u?id=${encodeURIComponent(user.id)}#account-danger`}
                role="menuitem"
                className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-mist"
                onClick={() => setOpen(false)}
              >
                <Settings size={16} className="text-grass" />
                账号注销
              </a>
            )}
            {user.role === 'admin' && (
              <a
                href="/admin"
                role="menuitem"
                className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:bg-mist"
                onClick={() => setOpen(false)}
              >
                <Shield size={16} className="text-grass" />
                管理后台
              </a>
            )}
          </div>
          <div className="border-t border-line py-1.5">
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm font-medium text-[#a3362d] transition-colors hover:bg-[#fceeed] disabled:opacity-60"
              onClick={handleSignOut}
              disabled={busy}
            >
              <LogOut size={16} />
              {busy ? '正在退出…' : '退出登录'}
            </button>
          </div>
          {isDemoMode && (
            <p className="border-t border-line bg-[#fbf7ea] px-4 py-2 text-[11.5px] leading-snug text-[#7a5210]">
              本地演示模式：数据仅保存在当前浏览器。
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function UserMenu() {
  return (
    <AuthProvider>
      <UserMenuInner />
    </AuthProvider>
  );
}
