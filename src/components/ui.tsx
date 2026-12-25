import { useMemo, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { avatarColor, initials } from '@/lib/format';
import { renderMarkdown } from '@/lib/markdown';
import { backendLabel, isDemoMode } from '@/lib/backend';

export function Avatar({
  name,
  seed,
  size = 'md',
}: {
  name: string;
  seed?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const px = size === 'sm' ? 28 : size === 'lg' ? 68 : 38;
  const font = size === 'sm' ? 12 : size === 'lg' ? 24 : 14.5;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold leading-none text-cream"
      style={{ width: px, height: px, backgroundColor: avatarColor(seed ?? name), fontSize: font }}
    >
      {initials(name)}
    </span>
  );
}

export function MarkdownView({ markdown, className = '' }: { markdown: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(markdown), [markdown]);
  return <div className={`prose-user ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function DemoStrip({ className = '' }: { className?: string }) {
  if (!isDemoMode) return null;
  return (
    <div className={`notice notice-warn ${className}`} role="status">
      <Info size={16} className="mt-0.5 shrink-0" />
      <div>
        <strong className="font-semibold">当前为本地演示模式：</strong>
        账号、笔记、讨论与举报数据只保存在本浏览器（localStorage），换设备或清除站点数据后会重置。
        在构建环境配置 <code className="rounded bg-black/5 px-1">PUBLIC_SUPABASE_URL</code> 与{' '}
        <code className="rounded bg-black/5 px-1">PUBLIC_SUPABASE_ANON_KEY</code> 后重新部署，即可切换为真实多人云端模式。
      </div>
    </div>
  );
}

export function BackendBadge() {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-medium ${
        isDemoMode ? 'bg-[#fdf5e3] text-[#7a5210]' : 'bg-[#eaf5ec] text-[#14532d]'
      }`}
      title="数据存储模式"
    >
      <span className={`h-1.5 w-1.5 rounded-full ${isDemoMode ? 'bg-[#d99a1f]' : 'bg-[#2f9e58]'}`} />
      {backendLabel}
    </span>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  desc,
  action,
  light = false,
}: {
  eyebrow: string;
  title: string;
  desc?: string;
  action?: ReactNode;
  light?: boolean;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="max-w-2xl">
        <p className={`eyebrow mb-2 ${light ? 'text-cream/55' : 'text-grass'}`}>{eyebrow}</p>
        <h2 className={`cn-title text-2xl sm:text-[28px] ${light ? 'text-cream' : 'text-ink'}`}>{title}</h2>
        {desc && <p className={`mt-2 text-sm leading-relaxed ${light ? 'text-cream/70' : 'text-muted'}`}>{desc}</p>}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  desc,
  action,
}: {
  icon?: ReactNode;
  title: string;
  desc?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-white/60 px-6 py-12 text-center">
      {icon && <div className="mb-3 text-grass/70">{icon}</div>}
      <p className="text-[15px] font-semibold text-ink">{title}</p>
      {desc && <p className="mt-1.5 max-w-md text-sm leading-relaxed text-muted">{desc}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ label = '加载中…' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-grass" aria-hidden="true" />
      {label}
    </span>
  );
}
