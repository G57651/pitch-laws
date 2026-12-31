export function timeAgo(iso: string, now = Date.now()): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return '';
  const diff = Math.max(0, now - time);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;

  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const month = date.getMonth() + 1;
  const dayOfMonth = date.getDate();
  return sameYear ? `${month} 月 ${dayOfMonth} 日` : `${date.getFullYear()} 年 ${month} 月 ${dayOfMonth} 日`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseTags(input: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of input.split(/[,，、;；]/)) {
    const tag = raw.trim().replace(/^#/, '').slice(0, 16);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 6) break;
  }
  return tags;
}

export function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '球';
  const first = Array.from(trimmed)[0];
  return /[a-zA-Z]/.test(first) ? first.toUpperCase() : first;
}

const AVATAR_COLORS = [
  '#0B3D2E',
  '#1C6B4D',
  '#0C2B45',
  '#8A4B1E',
  '#7A2E2A',
  '#2F5A6B',
  '#5B4A1F',
  '#3D3A6B',
];

export function avatarColor(seed: string): string {
  let sum = 0;
  for (let i = 0; i < seed.length; i += 1) sum = (sum * 31 + seed.charCodeAt(i)) % 9973;
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

export function excerpt(text: string, max = 140): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max).trim()}…`;
}

export function safeNext(input: string | null): string {
  if (!input) return '';
  if (/[\u0000-\u001f\u007f]/.test(input)) return '';
  if (!input.startsWith('/') || input.startsWith('//') || input.includes('\\')) return '';
  try {
    const base = 'https://lwas.invalid';
    const resolved = new URL(input, base);
    if (resolved.origin !== base) return '';
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return '';
  }
}

export function errorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
}
