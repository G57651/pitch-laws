import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import type {
  AdminOverview,
  AdminSummary,
  AdminUser,
  AdminUserFilter,
  AuthUser,
  ChapterOverride,
  ChapterOverrideInput,
  Comment,
  ContentStatus,
  LawMode,
  Note,
  NoteInput,
  Post,
  PostInput,
  PostStatus,
  ProfileData,
  ProfileSummary,
  Report,
  ReportStatus,
  Role,
  TargetType,
  Thread,
  ThreadFilter,
  ThreadInput,
} from './types';
import {
  createSeed,
  hashPassword,
  type DemoDB,
  type DemoUser,
  type StoredComment,
  type StoredNote,
  type StoredPost,
  type StoredThread,
} from './demo-data';
import { excerpt } from './format';
import { clearNoteDraft } from './note-draft';
import * as cloudflare from './backend-cloudflare';

const SUPABASE_URL = (import.meta.env.PUBLIC_SUPABASE_URL ?? '').trim();
const SUPABASE_ANON_KEY = (import.meta.env.PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
const REQUESTED_BACKEND = (import.meta.env.PUBLIC_BACKEND_MODE ?? '').trim().toLowerCase();

export type BackendMode = 'demo' | 'supabase' | 'cloudflare';

export const backendMode: BackendMode =
  REQUESTED_BACKEND === 'demo'
    ? 'demo'
    : SUPABASE_URL && SUPABASE_ANON_KEY
      ? 'supabase'
      : REQUESTED_BACKEND === 'supabase'
        ? 'supabase'
        : REQUESTED_BACKEND === 'cloudflare' || import.meta.env.PROD
          ? 'cloudflare'
          : 'demo';
export const isDemoMode = backendMode === 'demo';
export const backendLabel =
  backendMode === 'demo'
    ? '本地演示模式'
    : backendMode === 'cloudflare'
      ? 'Cloudflare 云端模式'
      : 'Supabase 云端模式';

type Row = Record<string, any>;
type AuthListener = (user: AuthUser | null) => void;

/* ------------------------------------------------------------------ */
/* 通用工具                                                             */
/* ------------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[\p{L}\p{N}_-]{2,24}$/u;
const DEMO_KEY = 'pitchlaws_demo_v1';

function uid(prefix: string): string {
  const raw =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${raw}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeUsername(username: string): string {
  return username.trim().normalize('NFKC');
}

function usernameFromEmail(email: string): string {
  return email.includes('@') ? email.split('@')[0] : email;
}

function withProfileIdentity(
  profile: ProfileSummary,
  email: string,
): AuthUser {
  return {
    ...profile,
    username: usernameFromEmail(email),
    email,
  };
}

function sanitizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of tags) {
    const tag = String(item).trim().replace(/^#/, '').slice(0, 16);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= 6) break;
  }
  return out;
}

function validateEmail(email: string): void {
  if (!EMAIL_RE.test(email)) throw new Error('请输入有效的邮箱地址');
}

function validateUsername(username: string): string {
  const value = normalizeUsername(username);
  if (value.length < 2) throw new Error('用户名至少需要 2 个字符');
  if (value.length > 24) throw new Error('用户名不能超过 24 个字符');
  if (!USERNAME_RE.test(value)) throw new Error('用户名仅支持中文、字母、数字、下划线和短横线');
  return value;
}

function validateTitle(title: string, label = '标题'): string {
  const value = title.trim();
  if (value.length < 2) throw new Error(`${label}至少需要 2 个字`);
  if (value.length > 120) throw new Error(`${label}不能超过 120 个字`);
  return value;
}

function validateBody(body: string, label = '正文', max = 20000): string {
  const value = body.trim();
  if (value.length < 1) throw new Error(`${label}不能为空`);
  if (value.length > max) throw new Error(`${label}不能超过 ${max} 个字`);
  return value;
}

/* ------------------------------------------------------------------ */
/* Supabase 客户端与错误处理                                             */
/* ------------------------------------------------------------------ */

let supaClient: SupabaseClient | null = null;

function sb(): SupabaseClient {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error('尚未配置 Supabase 环境变量');
  }
  if (!supaClient) {
    supaClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  }
  return supaClient;
}

function failSupabase(error: unknown, fallback: string): never {
  const message = String((error as { message?: string } | null)?.message ?? '');
  if (/invalid login credentials/i.test(message)) throw new Error('邮箱或密码不正确');
  if (/email not confirmed/i.test(message)) throw new Error('邮箱尚未验证，请先查收验证邮件');
  if (/user already registered|already been registered|already exists/i.test(message)) {
    throw new Error('该邮箱已注册，请直接登录');
  }
  if (/password should be at least/i.test(message)) throw new Error('密码至少需要 6 位');
  if (/rate limit|too many/i.test(message)) throw new Error('操作过于频繁，请稍后再试');
  if (/duplicate key|unique constraint/i.test(message)) throw new Error('请勿重复提交');
  if (/permission denied|row-level security/i.test(message)) throw new Error('没有执行该操作的权限');
  if (/failed to fetch|networkerror|network request failed/i.test(message)) {
    throw new Error('网络连接失败，请检查网络后重试');
  }
  throw new Error(fallback);
}

/* ------------------------------------------------------------------ */
/* Demo 存储                                                            */
/* ------------------------------------------------------------------ */

let demoSeedPromise: Promise<DemoDB> | null = null;
const demoListeners = new Set<AuthListener>();
let demoStorageBound = false;

function demoStorage(): Storage {
  return window.localStorage;
}

async function readDemoDB(): Promise<DemoDB> {
  if (typeof window === 'undefined') throw new Error('演示模式数据只能在浏览器中读取');
  const raw = demoStorage().getItem(DEMO_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as DemoDB;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.users) && Array.isArray(parsed.threads)) {
        if (!Array.isArray(parsed.posts)) {
          const seed = await (demoSeedPromise ?? createSeed());
          demoSeedPromise = null;
          parsed.posts = seed.posts ?? [];
          demoStorage().setItem(DEMO_KEY, JSON.stringify(parsed));
        }
        return parsed;
      }
    } catch {
      /* 数据损坏时重新生成示例数据 */
    }
  }
  if (!demoSeedPromise) demoSeedPromise = createSeed();
  const seed = await demoSeedPromise;
  demoStorage().setItem(DEMO_KEY, JSON.stringify(seed));
  demoSeedPromise = null;
  return seed;
}

function writeDemoDB(db: DemoDB): void {
  demoStorage().setItem(DEMO_KEY, JSON.stringify(db));
}

function mapDemoUser(user: DemoUser): AuthUser {
  return {
    id: user.id,
    username: usernameFromEmail(user.email),
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    bio: user.bio,
    avatarSeed: user.avatarSeed,
    createdAt: user.createdAt,
  };
}

function notifyDemoAuth(db: DemoDB): void {
  const current = db.users.find((u) => u.id === db.sessionUserId);
  const mapped = current ? mapDemoUser(current) : null;
  demoListeners.forEach((listener) => listener(mapped));
}

function ensureDemoStorageSync(): void {
  if (demoStorageBound || typeof window === 'undefined') return;
  demoStorageBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== DEMO_KEY) return;
    void readDemoDB().then((db) => notifyDemoAuth(db));
  });
}

/* ------------------------------------------------------------------ */
/* Auth                                                                 */
/* ------------------------------------------------------------------ */

let cachedUser: AuthUser | null = null;
const supaListeners = new Set<AuthListener>();
let supaAuthStarted = false;

function notifyCloudAuth(user: AuthUser | null): void {
  cachedUser = user;
  supaListeners.forEach((listener) => listener(user));
}

function fallbackAuthUser(user: User): AuthUser {
  const metaName = typeof user.user_metadata?.display_name === 'string' ? user.user_metadata.display_name : '';
  const email = user.email ?? '';
  return {
    id: user.id,
    username: email.split('@')[0] || '球员',
    email,
    displayName: metaName || email.split('@')[0] || '球员',
    role: 'member',
    bio: '',
    avatarSeed: user.id,
    createdAt: user.created_at ?? new Date().toISOString(),
  };
}

function startSupaAuth(): void {
  if (supaAuthStarted) return;
  supaAuthStarted = true;
  sb().auth.onAuthStateChange((_event, session) => {
    const user = session?.user ?? null;
    if (!user) {
      cachedUser = null;
      supaListeners.forEach((listener) => listener(null));
      return;
    }
    void fetchProfileById(user.id).then((profile) => {
      cachedUser = profile ? withProfileIdentity(profile, user.email ?? '') : fallbackAuthUser(user);
      supaListeners.forEach((listener) => listener(cachedUser));
    });
  });
}

export function onAuthChange(listener: AuthListener): () => void {
  if (backendMode === 'demo') {
    ensureDemoStorageSync();
    demoListeners.add(listener);
    void readDemoDB().then((db) => {
      const current = db.users.find((u) => u.id === db.sessionUserId);
      listener(current ? mapDemoUser(current) : null);
    });
    return () => {
      demoListeners.delete(listener);
    };
  }

  if (backendMode === 'cloudflare') {
    if (typeof window === 'undefined') return () => undefined;
    supaListeners.add(listener);
    void cloudflare
      .getSession()
      .then((user) => {
        cachedUser = user;
        listener(user);
      })
      .catch(() => {
        cachedUser = null;
        listener(null);
      });
    return () => {
      supaListeners.delete(listener);
    };
  }

  if (typeof window === 'undefined') return () => undefined;
  supaListeners.add(listener);
  startSupaAuth();
  return () => {
    supaListeners.delete(listener);
  };
}

async function currentUser(): Promise<AuthUser | null> {
  if (backendMode === 'demo') {
    if (typeof window === 'undefined') return null;
    const db = await readDemoDB();
    const found = db.users.find((u) => u.id === db.sessionUserId);
    return found ? mapDemoUser(found) : null;
  }
  if (backendMode === 'cloudflare') {
    if (typeof window === 'undefined') return null;
    try {
      cachedUser = await cloudflare.getSession();
    } catch {
      cachedUser = null;
    }
    return cachedUser;
  }
  if (typeof window === 'undefined') return null;
  const { data } = await sb().auth.getSession();
  const authUser = data.session?.user;
  if (!authUser) return null;
  if (cachedUser && cachedUser.id === authUser.id) return cachedUser;
  const profile = await fetchProfileById(authUser.id);
  cachedUser = profile ? withProfileIdentity(profile, authUser.email ?? '') : fallbackAuthUser(authUser);
  return cachedUser;
}

async function requireUser(): Promise<AuthUser> {
  const user = await currentUser();
  if (!user) throw new Error('请先登录后再操作');
  return user;
}

async function requireAdmin(): Promise<AuthUser> {
  const user = await requireUser();
  if (user.role !== 'admin') throw new Error('需要管理员权限');
  return user;
}

export async function getSession(): Promise<AuthUser | null> {
  if (backendMode === 'demo') return currentUser();
  if (backendMode === 'cloudflare') {
    if (typeof window === 'undefined') return null;
    cachedUser = await cloudflare.getSession();
    return cachedUser;
  }
  if (typeof window === 'undefined') return null;
  const { data } = await sb().auth.getSession();
  const authUser = data.session?.user;
  if (!authUser) return null;
  if (cachedUser && cachedUser.id === authUser.id) return cachedUser;
  const profile = await fetchProfileById(authUser.id);
  cachedUser = profile ? withProfileIdentity(profile, authUser.email ?? '') : fallbackAuthUser(authUser);
  return cachedUser;
}

export async function signUp(
  identifierInput: string,
  password: string,
  displayNameInput = '',
): Promise<{ user: AuthUser | null; needsEmailConfirmation: boolean }> {
  if (password.length < 6) throw new Error('密码至少需要 6 位');

  if (backendMode === 'demo') {
    const username = validateUsername(identifierInput);
    const key = username.toLowerCase();
    const db = await readDemoDB();
    if (
      db.users.some(
        (u) =>
          u.email.toLowerCase() === key ||
          usernameFromEmail(u.email).toLowerCase() === key ||
          u.displayName.toLowerCase() === key,
      )
    ) {
      throw new Error('该用户名已被使用，请换一个');
    }
    const email = `local:${key}`;
    const user: DemoUser = {
      id: uid('u'),
      email,
      passwordHash: await hashPassword(email, password),
      displayName: username,
      role: 'member',
      bio: '',
      avatarSeed: email,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user);
    db.sessionUserId = user.id;
    writeDemoDB(db);
    notifyDemoAuth(db);
    return { user: mapDemoUser(user), needsEmailConfirmation: false };
  }

  if (backendMode === 'cloudflare') {
    const username = validateUsername(identifierInput);
    const user = await cloudflare.signUp(username, password);
    notifyCloudAuth(user);
    return { user, needsEmailConfirmation: false };
  }

  const email = normalizeEmail(identifierInput);
  validateEmail(email);
  const displayName = (displayNameInput || usernameFromEmail(email)).trim().slice(0, 24);
  if (!displayName) throw new Error('请填写昵称');
  const { data, error } = await sb().auth.signUp({
    email,
    password,
    options: { data: { display_name: displayName } },
  });
  if (error) failSupabase(error, '注册失败，请稍后重试');
  if (!data.user) throw new Error('注册失败，请稍后重试');
  if (!data.session) return { user: null, needsEmailConfirmation: true };
  const profile = await fetchProfileById(data.user.id);
  const user = profile ? withProfileIdentity(profile, data.user.email ?? email) : fallbackAuthUser(data.user);
  cachedUser = user;
  return { user, needsEmailConfirmation: false };
}

export async function signIn(identifierInput: string, password: string): Promise<AuthUser> {
  if (!password) throw new Error('请输入密码');

  if (backendMode === 'demo') {
    const identifier = normalizeUsername(identifierInput).toLowerCase();
    if (!identifier) throw new Error('请输入用户名');
    const db = await readDemoDB();
    const existing = db.users.find(
      (u) =>
        u.email.toLowerCase() === identifier ||
        usernameFromEmail(u.email).toLowerCase() === identifier ||
        u.displayName.toLowerCase() === identifier,
    );
    if (existing) {
      const hash = await hashPassword(existing.email, password);
      if (hash !== existing.passwordHash) throw new Error('密码不正确，请重试');
      db.sessionUserId = existing.id;
      writeDemoDB(db);
      notifyDemoAuth(db);
      return mapDemoUser(existing);
    }
    if (password.length < 6) throw new Error('演示模式下，新用户名会自动注册，密码至少需要 6 位');
    const username = validateUsername(identifierInput);
    const email = `local:${username.toLowerCase()}`;
    const user: DemoUser = {
      id: uid('u'),
      email,
      passwordHash: await hashPassword(email, password),
      displayName: username,
      role: 'member',
      bio: '',
      avatarSeed: email,
      createdAt: new Date().toISOString(),
    };
    db.users.push(user);
    db.sessionUserId = user.id;
    writeDemoDB(db);
    notifyDemoAuth(db);
    return mapDemoUser(user);
  }

  if (backendMode === 'cloudflare') {
    const username = normalizeUsername(identifierInput);
    if (!username) throw new Error('请输入用户名');
    const user = await cloudflare.signIn(username, password);
    notifyCloudAuth(user);
    return user;
  }

  const email = normalizeEmail(identifierInput);
  validateEmail(email);
  const { data, error } = await sb().auth.signInWithPassword({ email, password });
  if (error) failSupabase(error, '登录失败，请检查邮箱和密码');
  if (!data.user) throw new Error('登录失败，请检查邮箱和密码');
  const profile = await fetchProfileById(data.user.id);
  const user = profile ? withProfileIdentity(profile, data.user.email ?? email) : fallbackAuthUser(data.user);
  cachedUser = user;
  return user;
}

export async function adminSignIn(usernameInput: string, password: string): Promise<AuthUser> {
  const username = normalizeUsername(usernameInput);
  if (!username) throw new Error('请输入管理员用户名');
  if (!password) throw new Error('请输入管理员密码');
  if (backendMode === 'cloudflare') {
    const user = await cloudflare.adminSignIn(username, password);
    notifyCloudAuth(user);
    return user;
  }
  const user = await signIn(username, password);
  if (user.role !== 'admin') {
    await signOut();
    throw new Error('该账号没有管理员权限，请使用管理员入口凭据登录');
  }
  return user;
}

export async function signOut(): Promise<void> {
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    db.sessionUserId = null;
    writeDemoDB(db);
    notifyDemoAuth(db);
    return;
  }
  if (backendMode === 'cloudflare') {
    await cloudflare.signOut();
    notifyCloudAuth(null);
    return;
  }
  const { error } = await sb().auth.signOut();
  cachedUser = null;
  if (error) failSupabase(error, '退出登录失败，请稍后重试');
}

export async function getAccountRetentionDays(): Promise<number> {
  if (backendMode === 'cloudflare') return cloudflare.getAccountRetentionDays();
  return 90;
}

export async function deleteAccount(input: {
  confirmation: string;
  password?: string;
}): Promise<void> {
  const user = await requireUser();
  const confirmation = normalizeUsername(input.confirmation || '');
  if (!confirmation || confirmation.toLowerCase() !== user.username.toLowerCase()) {
    throw new Error('确认用户名与当前账号不一致');
  }
  if (backendMode === 'cloudflare') {
    await cloudflare.deleteAccount({ confirmation: user.username, password: input.password ?? '' });
    clearLocalNoteDraft(user.id);
    notifyCloudAuth(null);
    return;
  }
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const existing = db.users.find((u) => u.id === user.id);
    if (!existing) throw new Error('账号不存在，请重新登录');
    const password = input.password ?? '';
    if (password && (await hashPassword(existing.email, password)) !== existing.passwordHash) {
      throw new Error('密码不正确，请确认后重试');
    }
    const commentIds = new Set(db.comments.filter((c) => c.userId === user.id).map((c) => c.id));
    const threadIds = new Set(db.threads.filter((t) => t.userId === user.id).map((t) => t.id));
    db.users = db.users.filter((u) => u.id !== user.id);
    db.notes = db.notes.filter((n) => n.userId !== user.id);
    db.threads = db.threads.filter((t) => t.userId !== user.id);
    db.comments = db.comments.filter((c) => c.userId !== user.id && !threadIds.has(c.threadId));
    db.reactions = db.reactions.filter(
      (r) =>
        r.userId !== user.id &&
        !(r.targetType === 'thread' && threadIds.has(r.targetId)) &&
        !(r.targetType === 'comment' && commentIds.has(r.targetId)),
    );
    db.reports = db.reports.filter(
      (r) =>
        r.reporterId !== user.id &&
        !(r.targetType === 'thread' && threadIds.has(r.targetId)) &&
        !(r.targetType === 'comment' && commentIds.has(r.targetId)),
    );
    db.sessionUserId = null;
    writeDemoDB(db);
    clearLocalNoteDraft(user.id);
    notifyDemoAuth(db);
    return;
  }
  throw new Error('当前后端暂不支持账号自助注销');
}

function clearLocalNoteDraft(userId: string): void {
  if (typeof window === 'undefined') return;
  try {
    clearNoteDraft(window.localStorage, userId);
  } catch {
    /* 浏览器存储不可用时忽略，注销本身仍应完成 */
  }
}

export async function updateProfile(patch: { displayName?: string; bio?: string }): Promise<AuthUser> {
  const user = await requireUser();
  const displayName =
    patch.displayName !== undefined ? patch.displayName.trim().slice(0, 24) : user.displayName;
  const bio = patch.bio !== undefined ? patch.bio.trim().slice(0, 200) : user.bio;
  if (!displayName) throw new Error('昵称不能为空');
  if (displayName.length < 2) throw new Error('昵称至少需要 2 个字');

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const found = db.users.find((u) => u.id === user.id);
    if (!found) throw new Error('账号不存在，请重新登录');
    found.displayName = displayName;
    found.bio = bio;
    writeDemoDB(db);
    notifyDemoAuth(db);
    return mapDemoUser(found);
  }

  if (backendMode === 'cloudflare') {
    const updated = await cloudflare.updateProfile({ displayName, bio });
    notifyCloudAuth(updated);
    return updated;
  }

  const { data, error } = await sb()
    .from('profiles')
    .update({ display_name: displayName, bio })
    .eq('id', user.id)
    .select('id, display_name, role, bio, avatar_seed, created_at')
    .single();
  if (error || !data) failSupabase(error, '保存资料失败，请稍后重试');
  const mapped = mapProfileRow(data as Row);
  cachedUser = withProfileIdentity(mapped, user.email);
  return cachedUser;
}

/* ------------------------------------------------------------------ */
/* Supabase 数据映射与辅助                                               */
/* ------------------------------------------------------------------ */

function mapProfileRow(row: Row): ProfileSummary {
  return {
    id: row.id,
    displayName: row.display_name ?? '用户',
    role: row.role === 'admin' ? 'admin' : 'member',
    bio: row.bio ?? '',
    avatarSeed: row.avatar_seed ?? row.id ?? 'seed',
    createdAt: row.created_at ?? new Date().toISOString(),
  };
}

async function fetchProfileById(id: string): Promise<ProfileSummary | null> {
  const { data, error } = await sb()
    .from('profiles')
    .select('id, display_name, role, bio, avatar_seed, created_at')
    .eq('id', id)
    .maybeSingle();
  if (error || !data) return null;
  return mapProfileRow(data as Row);
}

async function profileMap(ids: string[]): Promise<Map<string, { displayName: string; role: Role }>> {
  const result = new Map<string, { displayName: string; role: Role }>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return result;
  const { data, error } = await sb().from('profiles').select('id, display_name, role').in('id', unique);
  if (error) return result;
  for (const row of (data ?? []) as Row[]) {
    result.set(row.id, {
      displayName: row.display_name ?? '用户',
      role: row.role === 'admin' ? 'admin' : 'member',
    });
  }
  return result;
}

async function likedSet(userId: string | undefined, targetType: TargetType, ids: string[]): Promise<Set<string>> {
  if (!userId || !ids.length) return new Set();
  const { data, error } = await sb()
    .from('reactions')
    .select('target_id')
    .eq('user_id', userId)
    .eq('target_type', targetType)
    .eq('kind', 'like')
    .in('target_id', ids);
  if (error) return new Set();
  return new Set(((data ?? []) as Row[]).map((r) => String(r.target_id)));
}

function mapNoteRow(row: Row, authorName: string, avatarSeed?: string): Note {
  return {
    id: row.id,
    userId: row.user_id,
    authorName,
    authorUsername: '',
    authorAvatarSeed: avatarSeed ?? String(row.user_id ?? ''),
    title: row.title ?? '',
    body: row.body ?? '',
    visibility: row.visibility === 'public' ? 'public' : 'private',
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    lawMode: row.law_mode === '11' || row.law_mode === 'futsal' ? (row.law_mode as LawMode) : null,
    chapterSlug: row.chapter_slug ?? null,
    sectionId: row.section_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

function mapPostRow(row: Row, author: { displayName: string; role: Role }): Post {
  const status: PostStatus = row.status === 'published' ? 'published' : 'draft';
  return {
    id: String(row.id),
    authorId: String(row.author_id),
    authorName: author.displayName,
    authorRole: author.role,
    title: String(row.title ?? ''),
    summary: String(row.summary ?? ''),
    body: String(row.body ?? ''),
    coverImage: String(row.cover_image ?? ''),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    status,
    pinned: row.pinned === true || Number(row.pinned ?? 0) === 1,
    publishedAt: row.published_at ?? null,
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? row.created_at ?? ''),
  };
}

function mapThreadRow(
  row: Row,
  author: { displayName: string; role: Role },
  likedByMe: boolean,
): Thread {
  return {
    id: row.id,
    userId: row.user_id,
    authorName: author.displayName,
    authorRole: author.role,
    title: row.title ?? '',
    body: row.body ?? '',
    lawMode: row.law_mode === '11' || row.law_mode === 'futsal' ? (row.law_mode as LawMode) : null,
    chapterSlug: row.chapter_slug ?? null,
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    status: row.status === 'hidden' ? 'hidden' : 'visible',
    replyCount: Number(row.reply_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    likedByMe,
    lastActivityAt: row.last_activity_at ?? row.created_at,
    createdAt: row.created_at,
  };
}

function mapCommentRow(
  row: Row,
  author: { displayName: string; role: Role },
  likedByMe: boolean,
): Comment {
  return {
    id: row.id,
    threadId: row.thread_id,
    userId: row.user_id,
    authorName: author.displayName,
    authorRole: author.role,
    body: row.body ?? '',
    status: row.status === 'hidden' ? 'hidden' : 'visible',
    likeCount: Number(row.like_count ?? 0),
    likedByMe,
    createdAt: row.created_at,
  };
}

/* ------------------------------------------------------------------ */
/* 学习笔记                                                             */
/* ------------------------------------------------------------------ */

function demoNote(db: DemoDB, note: StoredNote): Note {
  const author = db.users.find((u) => u.id === note.userId);
  return {
    ...note,
    authorName: author?.displayName ?? '未知用户',
    authorUsername: author ? usernameFromEmail(author.email) : '',
    authorAvatarSeed: author?.avatarSeed ?? note.userId,
  };
}

export async function listPublicNotes(): Promise<Note[]> {
  if (backendMode === 'cloudflare') return cloudflare.listPublicNotes();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    return db.notes
      .filter((n) => n.visibility === 'public')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((n) => demoNote(db, n));
  }
  const { data, error } = await sb()
    .from('notes')
    .select('*')
    .eq('visibility', 'public')
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error) failSupabase(error, '加载公开笔记失败，请稍后重试');
  const rows = (data ?? []) as Row[];
  const authors = await profileMap(rows.map((r) => r.user_id));
  return rows.map((row) => mapNoteRow(row, authors.get(row.user_id)?.displayName ?? '未知用户'));
}

export async function listMyNotes(): Promise<Note[]> {
  if (backendMode === 'cloudflare') return cloudflare.listMyNotes();
  const user = await requireUser();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    return db.notes
      .filter((n) => n.userId === user.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((n) => demoNote(db, n));
  }
  const { data, error } = await sb()
    .from('notes')
    .select('*')
    .eq('user_id', user.id)
    .order('updated_at', { ascending: false });
  if (error) failSupabase(error, '加载我的笔记失败，请稍后重试');
  return ((data ?? []) as Row[]).map((row) => mapNoteRow(row, user.displayName));
}

export async function getNote(id: string): Promise<Note | null> {
  if (backendMode === 'cloudflare') return cloudflare.getNote(id);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const note = db.notes.find((n) => n.id === id);
    if (!note) return null;
    if (note.visibility === 'private' && note.userId !== db.sessionUserId) return null;
    return demoNote(db, note);
  }
  const { data, error } = await sb().from('notes').select('*').eq('id', id).maybeSingle();
  if (error || !data) return null;
  const row = data as Row;
  const authors = await profileMap([row.user_id]);
  return mapNoteRow(row, authors.get(row.user_id)?.displayName ?? '未知用户');
}

export async function createNote(input: NoteInput): Promise<Note> {
  if (backendMode === 'cloudflare') return cloudflare.createNote(input);
  const user = await requireUser();
  const title = validateTitle(input.title, '笔记标题');
  const body = validateBody(input.body, '笔记正文', 30000);
  const visibility = input.visibility === 'public' ? 'public' : 'private';
  const tags = sanitizeTags(input.tags);
  const lawMode = input.lawMode === '11' || input.lawMode === 'futsal' ? input.lawMode : null;
  const chapterSlug = lawMode && input.chapterSlug ? input.chapterSlug : null;
  const sectionId = chapterSlug && input.sectionId ? input.sectionId : null;

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const now = new Date().toISOString();
    const note: StoredNote = {
      id: uid('note'),
      userId: user.id,
      title,
      body,
      visibility,
      tags,
      lawMode,
      chapterSlug,
      sectionId,
      createdAt: now,
      updatedAt: now,
    };
    db.notes.unshift(note);
    writeDemoDB(db);
    return { ...note, authorName: user.displayName };
  }

  const { data, error } = await sb()
    .from('notes')
    .insert({
      user_id: user.id,
      title,
      body,
      visibility,
      tags,
      law_mode: lawMode,
      chapter_slug: chapterSlug,
      section_id: sectionId,
    })
    .select('*')
    .single();
  if (error || !data) failSupabase(error, '保存笔记失败，请稍后重试');
  return mapNoteRow(data as Row, user.displayName);
}

export async function updateNote(id: string, patch: Partial<NoteInput>): Promise<Note> {
  if (backendMode === 'cloudflare') return cloudflare.updateNote(id, patch);
  const user = await requireUser();

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const note = db.notes.find((n) => n.id === id);
    if (!note) throw new Error('笔记不存在或已被删除');
    if (note.userId !== user.id) throw new Error('无权修改他人的笔记');
    if (patch.title !== undefined) note.title = validateTitle(patch.title, '笔记标题');
    if (patch.body !== undefined) note.body = validateBody(patch.body, '笔记正文', 30000);
    if (patch.visibility !== undefined) note.visibility = patch.visibility === 'public' ? 'public' : 'private';
    if (patch.tags !== undefined) note.tags = sanitizeTags(patch.tags);
    if (patch.lawMode !== undefined) {
      note.lawMode = patch.lawMode === '11' || patch.lawMode === 'futsal' ? patch.lawMode : null;
      if (!note.lawMode) {
        note.chapterSlug = null;
        note.sectionId = null;
      }
    }
    if (patch.chapterSlug !== undefined) {
      note.chapterSlug = note.lawMode && patch.chapterSlug ? patch.chapterSlug : null;
      if (!note.chapterSlug) note.sectionId = null;
    }
    if (patch.sectionId !== undefined) {
      note.sectionId = note.chapterSlug && patch.sectionId ? patch.sectionId : null;
    }
    note.updatedAt = new Date().toISOString();
    writeDemoDB(db);
    return demoNote(db, note);
  }

  const update: Row = {};
  if (patch.title !== undefined) update.title = validateTitle(patch.title, '笔记标题');
  if (patch.body !== undefined) update.body = validateBody(patch.body, '笔记正文', 30000);
  if (patch.visibility !== undefined) update.visibility = patch.visibility === 'public' ? 'public' : 'private';
  if (patch.tags !== undefined) update.tags = sanitizeTags(patch.tags);
  const existing = await getNote(id);
  if (!existing) throw new Error('笔记不存在或已被删除');
  if (existing.userId !== user.id) throw new Error('无权修改他人的笔记');
  if (patch.lawMode !== undefined) {
    update.law_mode = patch.lawMode === '11' || patch.lawMode === 'futsal' ? patch.lawMode : null;
    if (!update.law_mode) {
      update.chapter_slug = null;
      update.section_id = null;
    }
  }
  if (patch.chapterSlug !== undefined) {
    const mode = patch.lawMode !== undefined ? update.law_mode : existing.lawMode;
    update.chapter_slug = mode && patch.chapterSlug ? patch.chapterSlug : null;
    if (!update.chapter_slug) update.section_id = null;
  }
  if (patch.sectionId !== undefined) {
    const slug = patch.chapterSlug !== undefined ? update.chapter_slug : existing.chapterSlug;
    update.section_id = slug && patch.sectionId ? patch.sectionId : null;
  }
  update.updated_at = new Date().toISOString();

  const { data, error } = await sb()
    .from('notes')
    .update(update)
    .eq('id', id)
    .eq('user_id', user.id)
    .select('*')
    .single();
  if (error || !data) failSupabase(error, '保存笔记失败，请稍后重试');
  return mapNoteRow(data as Row, user.displayName);
}

export async function deleteNote(id: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deleteNote(id);
  const user = await requireUser();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const note = db.notes.find((n) => n.id === id);
    if (!note) return;
    if (note.userId !== user.id) throw new Error('无权删除他人的笔记');
    db.notes = db.notes.filter((n) => n.id !== id);
    writeDemoDB(db);
    return;
  }
  const { error } = await sb().from('notes').delete().eq('id', id).eq('user_id', user.id);
  if (error) failSupabase(error, '删除笔记失败，请稍后重试');
}

/* ------------------------------------------------------------------ */
/* 讨论区：帖子                                                          */
/* ------------------------------------------------------------------ */

function demoThread(db: DemoDB, thread: StoredThread, viewerId: string | null, isAdmin = false): Thread {
  const author = db.users.find((u) => u.id === thread.userId);
  return {
    ...thread,
    authorName: author?.displayName ?? '未知用户',
    authorRole: author?.role ?? 'member',
    likedByMe: Boolean(
      viewerId &&
        db.reactions.some(
          (r) => r.userId === viewerId && r.targetType === 'thread' && r.targetId === thread.id && r.kind === 'like',
        ),
    ),
    status: thread.status === 'hidden' && !isAdmin ? 'hidden' : thread.status,
  };
}

export async function listThreads(filter: ThreadFilter = {}): Promise<Thread[]> {
  if (backendMode === 'cloudflare') return cloudflare.listThreads(filter);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const viewer = db.users.find((u) => u.id === db.sessionUserId) ?? null;
    const isAdmin = viewer?.role === 'admin';
    const includeHidden = Boolean(filter.includeHidden && isAdmin);
    let rows = db.threads.slice();
    if (!includeHidden) rows = rows.filter((t) => t.status === 'visible');
    if (filter.lawMode !== undefined) {
      rows = rows.filter((t) => t.lawMode === filter.lawMode);
    }
    if (filter.chapterSlug) rows = rows.filter((t) => t.chapterSlug === filter.chapterSlug);
    if (filter.tag) rows = rows.filter((t) => t.tags.includes(filter.tag as string));
    if (filter.userId) rows = rows.filter((t) => t.userId === filter.userId);

    const sort = filter.sort ?? 'active';
    rows.sort((a, b) => {
      if (sort === 'new') return b.createdAt.localeCompare(a.createdAt);
      if (sort === 'replies') return b.replyCount - a.replyCount || b.lastActivityAt.localeCompare(a.lastActivityAt);
      return b.lastActivityAt.localeCompare(a.lastActivityAt);
    });
    return rows.map((t) => demoThread(db, t, viewer?.id ?? null, isAdmin));
  }

  const user = await currentUser();
  const isAdmin = user?.role === 'admin';
  let query = sb().from('threads').select('*');
  if (!(filter.includeHidden && isAdmin)) query = query.eq('status', 'visible');
  if (filter.lawMode !== undefined) {
    if (filter.lawMode === null) query = query.is('law_mode', null);
    else query = query.eq('law_mode', filter.lawMode);
  }
  if (filter.chapterSlug) query = query.eq('chapter_slug', filter.chapterSlug);
  if (filter.tag) query = query.contains('tags', [filter.tag]);
  if (filter.userId) query = query.eq('user_id', filter.userId);

  const sort = filter.sort ?? 'active';
  const orderColumn = sort === 'new' ? 'created_at' : sort === 'replies' ? 'reply_count' : 'last_activity_at';
  const { data, error } = await query.order(orderColumn, { ascending: false }).limit(200);
  if (error) failSupabase(error, '加载讨论列表失败，请稍后重试');
  const rows = (data ?? []) as Row[];
  const authors = await profileMap(rows.map((r) => r.user_id));
  const liked = await likedSet(user?.id, 'thread', rows.map((r) => r.id));
  return rows.map((row) =>
    mapThreadRow(row, authors.get(row.user_id) ?? { displayName: '未知用户', role: 'member' }, liked.has(row.id)),
  );
}

export async function getThread(id: string): Promise<Thread | null> {
  if (backendMode === 'cloudflare') return cloudflare.getThread(id);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const viewer = db.users.find((u) => u.id === db.sessionUserId) ?? null;
    const thread = db.threads.find((t) => t.id === id);
    if (!thread) return null;
    if (thread.status === 'hidden' && viewer?.role !== 'admin') return null;
    return demoThread(db, thread, viewer?.id ?? null, viewer?.role === 'admin');
  }
  const user = await currentUser();
  const { data, error } = await sb().from('threads').select('*').eq('id', id).maybeSingle();
  if (error || !data) return null;
  const row = data as Row;
  const authors = await profileMap([row.user_id]);
  const liked = await likedSet(user?.id, 'thread', [row.id]);
  return mapThreadRow(
    row,
    authors.get(row.user_id) ?? { displayName: '未知用户', role: 'member' },
    liked.has(row.id),
  );
}

export async function createThread(input: ThreadInput): Promise<Thread> {
  if (backendMode === 'cloudflare') return cloudflare.createThread(input);
  const user = await requireUser();
  const title = validateTitle(input.title, '帖子标题');
  const body = validateBody(input.body, '帖子正文', 10000);
  const tags = sanitizeTags(input.tags);
  const lawMode = input.lawMode === '11' || input.lawMode === 'futsal' ? input.lawMode : null;
  const chapterSlug = lawMode && input.chapterSlug ? input.chapterSlug : null;

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const now = new Date().toISOString();
    const thread: StoredThread = {
      id: uid('thread'),
      userId: user.id,
      title,
      body,
      lawMode,
      chapterSlug,
      tags,
      status: 'visible',
      replyCount: 0,
      likeCount: 0,
      createdAt: now,
      lastActivityAt: now,
    };
    db.threads.unshift(thread);
    writeDemoDB(db);
    return demoThread(db, thread, user.id, user.role === 'admin');
  }

  const { data, error } = await sb()
    .from('threads')
    .insert({
      user_id: user.id,
      title,
      body,
      law_mode: lawMode,
      chapter_slug: chapterSlug,
      tags,
      status: 'visible',
    })
    .select('*')
    .single();
  if (error || !data) failSupabase(error, '发布讨论失败，请稍后重试');
  return mapThreadRow(data as Row, { displayName: user.displayName, role: user.role }, false);
}

export async function deleteThread(id: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deleteThread(id);
  if (backendMode === 'demo') {
    const user = await requireUser();
    const db = await readDemoDB();
    const thread = db.threads.find((t) => t.id === id);
    if (!thread) return;
    if (thread.userId !== user.id && user.role !== 'admin') throw new Error('无权删除他人的帖子');
    const commentIds = new Set(db.comments.filter((c) => c.threadId === id).map((c) => c.id));
    db.threads = db.threads.filter((t) => t.id !== id);
    db.comments = db.comments.filter((c) => c.threadId !== id);
    db.reactions = db.reactions.filter(
      (r) => !(r.targetType === 'thread' && r.targetId === id) && !(r.targetType === 'comment' && commentIds.has(r.targetId)),
    );
    db.reports = db.reports.filter(
      (r) => !(r.targetType === 'thread' && r.targetId === id) && !(r.targetType === 'comment' && commentIds.has(r.targetId)),
    );
    writeDemoDB(db);
    return;
  }
  await requireUser();
  const { error } = await sb().from('threads').delete().eq('id', id);
  if (error) failSupabase(error, '删除帖子失败，请稍后重试');
}

export async function setThreadStatus(id: string, status: ContentStatus): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.setThreadStatus(id, status);
  const admin = await requireAdmin();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const thread = db.threads.find((t) => t.id === id);
    if (!thread) throw new Error('帖子不存在或已被删除');
    thread.status = status;
    writeDemoDB(db);
    return;
  }
  void admin;
  const { error } = await sb().from('threads').update({ status }).eq('id', id);
  if (error) failSupabase(error, '更新帖子状态失败');
}

/* ------------------------------------------------------------------ */
/* 讨论区：回复                                                          */
/* ------------------------------------------------------------------ */

function recomputeDemoThread(db: DemoDB, threadId: string): void {
  const thread = db.threads.find((t) => t.id === threadId);
  if (!thread) return;
  thread.replyCount = db.comments.filter((c) => c.threadId === threadId && c.status === 'visible').length;
}

function demoComment(db: DemoDB, comment: StoredComment, viewerId: string | null): Comment {
  const author = db.users.find((u) => u.id === comment.userId);
  return {
    ...comment,
    authorName: author?.displayName ?? '未知用户',
    authorRole: author?.role ?? 'member',
    likedByMe: Boolean(
      viewerId &&
        db.reactions.some(
          (r) => r.userId === viewerId && r.targetType === 'comment' && r.targetId === comment.id && r.kind === 'like',
        ),
    ),
  };
}

export async function listComments(threadId: string): Promise<Comment[]> {
  if (backendMode === 'cloudflare') return cloudflare.listComments(threadId);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const viewer = db.users.find((u) => u.id === db.sessionUserId) ?? null;
    const isAdmin = viewer?.role === 'admin';
    const thread = db.threads.find((t) => t.id === threadId);
    if (!thread) return [];
    if (thread.status === 'hidden' && !isAdmin) return [];
    return db.comments
      .filter((c) => c.threadId === threadId && (isAdmin || c.status === 'visible'))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((c) => demoComment(db, c, viewer?.id ?? null));
  }
  const user = await currentUser();
  const { data, error } = await sb()
    .from('comments')
    .select('*')
    .eq('thread_id', threadId)
    .order('created_at', { ascending: true })
    .limit(500);
  if (error) failSupabase(error, '加载回复失败，请稍后重试');
  const rows = (data ?? []) as Row[];
  const authors = await profileMap(rows.map((r) => r.user_id));
  const liked = await likedSet(user?.id, 'comment', rows.map((r) => r.id));
  return rows.map((row) =>
    mapCommentRow(row, authors.get(row.user_id) ?? { displayName: '未知用户', role: 'member' }, liked.has(row.id)),
  );
}

export async function createComment(threadId: string, bodyInput: string): Promise<Comment> {
  if (backendMode === 'cloudflare') return cloudflare.createComment(threadId, bodyInput);
  const user = await requireUser();
  const body = validateBody(bodyInput, '回复内容', 2000);

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const thread = db.threads.find((t) => t.id === threadId);
    if (!thread) throw new Error('帖子不存在或已被删除');
    if (thread.status === 'hidden' && user.role !== 'admin') throw new Error('该讨论已被隐藏，无法回复');
    const now = new Date().toISOString();
    const comment: StoredComment = {
      id: uid('comment'),
      threadId,
      userId: user.id,
      body,
      status: 'visible',
      likeCount: 0,
      createdAt: now,
    };
    db.comments.push(comment);
    thread.lastActivityAt = now;
    recomputeDemoThread(db, threadId);
    writeDemoDB(db);
    return demoComment(db, comment, user.id);
  }

  const thread = await getThread(threadId);
  if (!thread) throw new Error('帖子不存在或已被删除');
  if (thread.status === 'hidden' && user.role !== 'admin') throw new Error('该讨论已被隐藏，无法回复');
  const { data, error } = await sb()
    .from('comments')
    .insert({ thread_id: threadId, user_id: user.id, body, status: 'visible' })
    .select('*')
    .single();
  if (error || !data) failSupabase(error, '发布回复失败，请稍后重试');
  return mapCommentRow(data as Row, { displayName: user.displayName, role: user.role }, false);
}

export async function deleteComment(id: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deleteComment(id);
  if (backendMode === 'demo') {
    const user = await requireUser();
    const db = await readDemoDB();
    const comment = db.comments.find((c) => c.id === id);
    if (!comment) return;
    if (comment.userId !== user.id && user.role !== 'admin') throw new Error('无权删除他人的回复');
    db.comments = db.comments.filter((c) => c.id !== id);
    db.reactions = db.reactions.filter((r) => !(r.targetType === 'comment' && r.targetId === id));
    db.reports = db.reports.filter((r) => !(r.targetType === 'comment' && r.targetId === id));
    recomputeDemoThread(db, comment.threadId);
    writeDemoDB(db);
    return;
  }
  await requireUser();
  const { error } = await sb().from('comments').delete().eq('id', id);
  if (error) failSupabase(error, '删除回复失败，请稍后重试');
}

export async function setCommentStatus(id: string, status: ContentStatus): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.setCommentStatus(id, status);
  await requireAdmin();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const comment = db.comments.find((c) => c.id === id);
    if (!comment) throw new Error('回复不存在或已被删除');
    comment.status = status;
    recomputeDemoThread(db, comment.threadId);
    writeDemoDB(db);
    return;
  }
  const { error } = await sb().from('comments').update({ status }).eq('id', id);
  if (error) failSupabase(error, '更新回复状态失败');
}

/* ------------------------------------------------------------------ */
/* 点赞                                                                 */
/* ------------------------------------------------------------------ */

export async function toggleLike(
  targetType: TargetType,
  targetId: string,
): Promise<{ liked: boolean; count: number }> {
  if (backendMode === 'cloudflare') return cloudflare.toggleLike(targetType, targetId);
  const user = await requireUser();

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    if (targetType === 'thread') {
      const thread = db.threads.find((t) => t.id === targetId);
      if (!thread) throw new Error('内容不存在或已被删除');
      if (thread.status === 'hidden' && user.role !== 'admin') throw new Error('内容已被隐藏，无法点赞');
    } else {
      const comment = db.comments.find((c) => c.id === targetId);
      if (!comment) throw new Error('内容不存在或已被删除');
      if (comment.status === 'hidden' && user.role !== 'admin') throw new Error('内容已被隐藏，无法点赞');
    }
    const existing = db.reactions.find(
      (r) => r.userId === user.id && r.targetType === targetType && r.targetId === targetId && r.kind === 'like',
    );
    let liked: boolean;
    if (existing) {
      db.reactions = db.reactions.filter((r) => r.id !== existing.id);
      liked = false;
    } else {
      db.reactions.push({
        id: uid('reaction'),
        userId: user.id,
        targetType,
        targetId,
        kind: 'like',
        createdAt: new Date().toISOString(),
      });
      liked = true;
    }
    const count = db.reactions.filter((r) => r.targetType === targetType && r.targetId === targetId && r.kind === 'like').length;
    if (targetType === 'thread') {
      const thread = db.threads.find((t) => t.id === targetId);
      if (thread) thread.likeCount = count;
    } else {
      const comment = db.comments.find((c) => c.id === targetId);
      if (comment) comment.likeCount = count;
    }
    writeDemoDB(db);
    return { liked, count };
  }

  const table = targetType === 'thread' ? 'threads' : 'comments';
  const { data: target, error: targetError } = await sb()
    .from(table)
    .select('id, like_count')
    .eq('id', targetId)
    .maybeSingle();
  if (targetError || !target) throw new Error('内容不存在或已被隐藏');

  const { data: existing } = await sb()
    .from('reactions')
    .select('id')
    .eq('user_id', user.id)
    .eq('target_type', targetType)
    .eq('target_id', targetId)
    .eq('kind', 'like')
    .maybeSingle();

  let liked: boolean;
  if (existing) {
    const { error } = await sb().from('reactions').delete().eq('id', existing.id);
    if (error) failSupabase(error, '取消点赞失败，请稍后重试');
    liked = false;
  } else {
    const { error } = await sb()
      .from('reactions')
      .insert({ user_id: user.id, target_type: targetType, target_id: targetId, kind: 'like' });
    if (error && (error as { code?: string }).code !== '23505') failSupabase(error, '点赞失败，请稍后重试');
    liked = true;
  }

  const { data: fresh } = await sb().from(table).select('like_count').eq('id', targetId).maybeSingle();
  const fallback = Number((target as Row).like_count ?? 0) + (liked ? 1 : -1);
  return { liked, count: Math.max(0, Number(fresh?.like_count ?? fallback)) };
}

/* ------------------------------------------------------------------ */
/* 举报与管理                                                            */
/* ------------------------------------------------------------------ */

export async function createReport(input: {
  targetType: TargetType;
  targetId: string;
  reason: string;
  detail?: string;
}): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.createReport(input);
  const user = await requireUser();
  const reason = input.reason.trim().slice(0, 40);
  const detail = (input.detail ?? '').trim().slice(0, 500);
  if (!reason) throw new Error('请选择举报原因');

  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const exists =
      input.targetType === 'thread'
        ? db.threads.some((t) => t.id === input.targetId)
        : db.comments.some((c) => c.id === input.targetId);
    if (!exists) throw new Error('举报的内容不存在或已被删除');
    const duplicate = db.reports.some(
      (r) => r.reporterId === user.id && r.targetType === input.targetType && r.targetId === input.targetId,
    );
    if (duplicate) throw new Error('你已经举报过这条内容，我们正在处理');
    db.reports.push({
      id: uid('report'),
      targetType: input.targetType,
      targetId: input.targetId,
      reporterId: user.id,
      reason,
      detail,
      status: 'open',
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    });
    writeDemoDB(db);
    return;
  }

  const { error } = await sb().from('reports').insert({
    target_type: input.targetType,
    target_id: input.targetId,
    reporter_id: user.id,
    reason,
    detail,
  });
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new Error('你已经举报过这条内容，我们正在处理');
    }
    failSupabase(error, '提交举报失败，请稍后重试');
  }
}

interface ReportTargetInfo {
  title: string;
  excerptText: string;
  author: string;
  status: 'visible' | 'hidden' | 'deleted';
  threadId: string | null;
}

function buildReportDemo(db: DemoDB, report: DemoDB['reports'][number]): Report {
  let info: ReportTargetInfo = {
    title: '',
    excerptText: '',
    author: '',
    status: 'deleted',
    threadId: null,
  };
  if (report.targetType === 'thread') {
    const thread = db.threads.find((t) => t.id === report.targetId);
    if (thread) {
      const author = db.users.find((u) => u.id === thread.userId);
      info = {
        title: thread.title,
        excerptText: excerpt(thread.body, 120),
        author: author?.displayName ?? '未知用户',
        status: thread.status,
        threadId: thread.id,
      };
    }
  } else {
    const comment = db.comments.find((c) => c.id === report.targetId);
    if (comment) {
      const author = db.users.find((u) => u.id === comment.userId);
      const parent = db.threads.find((t) => t.id === comment.threadId);
      info = {
        title: parent?.title ?? '回复',
        excerptText: excerpt(comment.body, 120),
        author: author?.displayName ?? '未知用户',
        status: comment.status,
        threadId: comment.threadId,
      };
    }
  }
  const reporter = db.users.find((u) => u.id === report.reporterId);
  return {
    ...report,
    targetTitle: info.title,
    targetExcerpt: info.excerptText,
    targetAuthor: info.author,
    targetStatus: info.status,
    targetThreadId: info.threadId,
    reporterName: reporter?.displayName ?? '未知用户',
  };
}

export async function listReports(): Promise<Report[]> {
  if (backendMode === 'cloudflare') return cloudflare.listReports();
  if (backendMode === 'demo') {
    const user = await requireAdmin();
    void user;
    const db = await readDemoDB();
    return db.reports
      .map((r) => buildReportDemo(db, r))
      .sort((a, b) => {
        const rank = (s: ReportStatus) => (s === 'open' ? 0 : 1);
        return rank(a.status) - rank(b.status) || b.createdAt.localeCompare(a.createdAt);
      });
  }

  await requireAdmin();
  const { data, error } = await sb().from('reports').select('*').order('created_at', { ascending: false }).limit(200);
  if (error) failSupabase(error, '加载举报列表失败，请稍后重试');
  const rows = (data ?? []) as Row[];
  if (!rows.length) return [];

  const threadIds = Array.from(
    new Set(rows.filter((r) => r.target_type === 'thread').map((r) => String(r.target_id))),
  );
  const commentIds = Array.from(
    new Set(rows.filter((r) => r.target_type === 'comment').map((r) => String(r.target_id))),
  );

  const threadRows: Row[] = threadIds.length
    ? (((await sb().from('threads').select('id, title, body, user_id, status').in('id', threadIds)).data ?? []) as Row[])
    : [];
  const commentRows: Row[] = commentIds.length
    ? (((await sb().from('comments').select('id, thread_id, body, user_id, status').in('id', commentIds)).data ??
        []) as Row[])
    : [];
  const parentIds = Array.from(new Set(commentRows.map((c) => String(c.thread_id)).filter(Boolean)));
  const parentRows: Row[] = parentIds.length
    ? (((await sb().from('threads').select('id, title').in('id', parentIds)).data ?? []) as Row[])
    : [];

  const threadMap = new Map(threadRows.map((t) => [String(t.id), t]));
  const commentMap = new Map(commentRows.map((c) => [String(c.id), c]));
  const parentMap = new Map(parentRows.map((t) => [String(t.id), t]));

  const profileIds = rows.map((r) => String(r.reporter_id));
  for (const t of threadRows) profileIds.push(String(t.user_id));
  for (const c of commentRows) profileIds.push(String(c.user_id));
  const profiles = await profileMap(profileIds);

  const reports: Report[] = rows.map((row) => {
    const targetType: TargetType = row.target_type === 'comment' ? 'comment' : 'thread';
    let info: ReportTargetInfo = { title: '', excerptText: '', author: '', status: 'deleted', threadId: null };
    if (targetType === 'thread') {
      const t = threadMap.get(String(row.target_id));
      if (t) {
        info = {
          title: String(t.title ?? ''),
          excerptText: excerpt(String(t.body ?? ''), 120),
          author: profiles.get(String(t.user_id))?.displayName ?? '未知用户',
          status: t.status === 'hidden' ? 'hidden' : 'visible',
          threadId: String(t.id),
        };
      }
    } else {
      const c = commentMap.get(String(row.target_id));
      if (c) {
        info = {
          title: String(parentMap.get(String(c.thread_id))?.title ?? '回复'),
          excerptText: excerpt(String(c.body ?? ''), 120),
          author: profiles.get(String(c.user_id))?.displayName ?? '未知用户',
          status: c.status === 'hidden' ? 'hidden' : 'visible',
          threadId: c.thread_id ? String(c.thread_id) : null,
        };
      }
    }
    return {
      id: row.id,
      targetType,
      targetId: row.target_id,
      targetTitle: info.title,
      targetExcerpt: info.excerptText,
      targetAuthor: info.author,
      targetStatus: info.status,
      targetThreadId: info.threadId,
      reporterId: row.reporter_id,
      reporterName: profiles.get(String(row.reporter_id))?.displayName ?? '未知用户',
      reason: row.reason ?? '',
      detail: row.detail ?? '',
      status: row.status === 'resolved' || row.status === 'dismissed' ? row.status : 'open',
      createdAt: row.created_at,
      resolvedAt: row.resolved_at ?? null,
    };
  });
  return reports.sort((a, b) => {
    const rank = (s: ReportStatus) => (s === 'open' ? 0 : 1);
    return rank(a.status) - rank(b.status) || b.createdAt.localeCompare(a.createdAt);
  });
}

export async function resolveReport(id: string, status: Exclude<ReportStatus, 'open'>): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.resolveReport(id, status);
  await requireAdmin();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const report = db.reports.find((r) => r.id === id);
    if (!report) throw new Error('举报记录不存在');
    report.status = status;
    report.resolvedAt = new Date().toISOString();
    writeDemoDB(db);
    return;
  }
  const { error } = await sb()
    .from('reports')
    .update({ status, resolved_at: new Date().toISOString() })
    .eq('id', id);
  if (error) failSupabase(error, '处理举报失败，请稍后重试');
}

export async function getAdminOverview(): Promise<AdminOverview> {
  if (backendMode === 'cloudflare') return cloudflare.getAdminOverview();
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const viewerId = db.sessionUserId;
    return {
      reports: await listReports(),
      hiddenThreads: db.threads.filter((t) => t.status === 'hidden').map((t) => demoThread(db, t, viewerId, true)),
      hiddenComments: db.comments
        .filter((c) => c.status === 'hidden')
        .map((c) => ({
          ...demoComment(db, c, viewerId),
          threadTitle: db.threads.find((t) => t.id === c.threadId)?.title ?? '已删除的帖子',
        })),
    };
  }

  const admin = await requireAdmin();
  const reports = await listReports();

  const hiddenThreadRows = (
    (await sb().from('threads').select('*').eq('status', 'hidden').order('created_at', { ascending: false })).data ?? []
  ) as Row[];
  const hiddenThreadProfiles = await profileMap(hiddenThreadRows.map((r) => r.user_id));
  const hiddenThreadLikes = await likedSet(admin.id, 'thread', hiddenThreadRows.map((r) => r.id));
  const hiddenThreads = hiddenThreadRows.map((row) =>
    mapThreadRow(
      row,
      hiddenThreadProfiles.get(row.user_id) ?? { displayName: '未知用户', role: 'member' },
      hiddenThreadLikes.has(row.id),
    ),
  );

  const hiddenCommentRows = (
    (await sb().from('comments').select('*').eq('status', 'hidden').order('created_at', { ascending: false })).data ?? []
  ) as Row[];
  const hiddenProfiles = await profileMap(hiddenCommentRows.map((r) => r.user_id));
  const hiddenCommentLikes = await likedSet(admin.id, 'comment', hiddenCommentRows.map((r) => r.id));
  const parentIds = Array.from(new Set(hiddenCommentRows.map((r) => String(r.thread_id))));
  const parentRows: Row[] = parentIds.length
    ? (((await sb().from('threads').select('id, title').in('id', parentIds)).data ?? []) as Row[])
    : [];
  const parentMap = new Map(parentRows.map((t) => [String(t.id), String(t.title ?? '')]));
  const hiddenComments = hiddenCommentRows.map((row) => ({
    ...mapCommentRow(
      row,
      hiddenProfiles.get(row.user_id) ?? { displayName: '未知用户', role: 'member' },
      hiddenCommentLikes.has(row.id),
    ),
    threadTitle: parentMap.get(String(row.thread_id)) ?? '已删除的帖子',
  }));

  return { reports, hiddenThreads, hiddenComments };
}

/* ------------------------------------------------------------------ */
/* 个人主页                                                              */
/* ------------------------------------------------------------------ */

export async function getProfile(id: string): Promise<ProfileData | null> {
  if (backendMode === 'cloudflare') return cloudflare.getProfile(id);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const user = db.users.find((u) => u.id === id);
    if (!user) return null;
    const viewerId = db.sessionUserId;
    const visibleThreads = db.threads.filter((t) => t.userId === id && t.status === 'visible');
    const visibleThreadIds = new Set(visibleThreads.map((t) => t.id));
    const visibleComments = db.comments.filter(
      (c) => c.userId === id && c.status === 'visible' && visibleThreadIds.has(c.threadId),
    );
    const threadIdSet = new Set(visibleThreads.map((t) => t.id));
    const commentIdSet = new Set(visibleComments.map((c) => c.id));
    const likesReceived = db.reactions.filter(
      (r) =>
        r.kind === 'like' &&
        ((r.targetType === 'thread' && threadIdSet.has(r.targetId)) ||
          (r.targetType === 'comment' && commentIdSet.has(r.targetId))),
    ).length;
    const notes = db.notes
      .filter((n) => n.userId === id && (n.visibility === 'public' || viewerId === id))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((n) => demoNote(db, n));
    const threads = visibleThreads
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((t) => demoThread(db, t, viewerId, false));
    return {
      profile: {
        id: user.id,
        displayName: user.displayName,
        role: user.role,
        bio: user.bio,
        avatarSeed: user.avatarSeed,
        createdAt: user.createdAt,
      },
      stats: {
        publicNotes: notes.filter((n) => n.visibility === 'public').length,
        threads: visibleThreads.length,
        comments: visibleComments.length,
        likesReceived,
      },
      notes,
      threads,
    };
  }

  const viewer = await currentUser();
  const profile = await fetchProfileById(id);
  if (!profile) return null;

  const { data: noteRows } = await sb()
    .from('notes')
    .select('*')
    .eq('user_id', id)
    .order('updated_at', { ascending: false });
  const notes = ((noteRows ?? []) as Row[]).map((row) => mapNoteRow(row, profile.displayName));

  const { data: threadRows, error: threadError } = await sb()
    .from('threads')
    .select('*')
    .eq('user_id', id)
    .eq('status', 'visible')
    .order('created_at', { ascending: false });
  if (threadError) failSupabase(threadError, '加载用户资料失败，请稍后重试');
  const threadList = (threadRows ?? []) as Row[];
  const liked = await likedSet(viewer?.id, 'thread', threadList.map((r) => r.id));
  const threads = threadList.map((row) =>
    mapThreadRow(row, { displayName: profile.displayName, role: profile.role }, liked.has(row.id)),
  );

  const { count: commentCount } = await sb()
    .from('comments')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', id)
    .eq('status', 'visible');

  const { data: commentLikeRows } = await sb()
    .from('comments')
    .select('like_count')
    .eq('user_id', id)
    .eq('status', 'visible');
  const likesReceived =
    threadList.reduce((sum, row) => sum + Number(row.like_count ?? 0), 0) +
    ((commentLikeRows ?? []) as Row[]).reduce((sum, row) => sum + Number(row.like_count ?? 0), 0);

  return {
    profile,
    stats: {
      publicNotes: notes.filter((n) => n.visibility === 'public').length,
      threads: threads.length,
      comments: commentCount ?? 0,
      likesReceived,
    },
    notes,
    threads,
  };
}

/* ------------------------------------------------------------------ */
/* 博客文章                                                             */
/* ------------------------------------------------------------------ */

function demoPost(db: DemoDB, post: StoredPost): Post {
  const author = db.users.find((user) => user.id === post.authorId);
  return {
    ...post,
    authorName: author?.displayName ?? '未知作者',
    authorRole: author?.role ?? 'member',
  };
}

function sortDemoPosts(list: StoredPost[]): StoredPost[] {
  return [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.publishedAt ?? b.updatedAt).localeCompare(a.publishedAt ?? a.updatedAt);
  });
}

export async function listPublishedPosts(): Promise<Post[]> {
  if (backendMode === 'cloudflare') return cloudflare.listPublishedPosts();
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    return sortDemoPosts((db.posts ?? []).filter((post) => post.status === 'published')).map((post) =>
      demoPost(db, post),
    );
  }
  const { data } = await sb()
    .from('posts')
    .select('*')
    .eq('status', 'published')
    .order('pinned', { ascending: false })
    .order('published_at', { ascending: false });
  const rows = (data ?? []) as Row[];
  const profiles = await profileMap(rows.map((row) => String(row.author_id)));
  return rows.map((row) =>
    mapPostRow(row, profiles.get(String(row.author_id)) ?? { displayName: '未知作者', role: 'member' }),
  );
}

export async function getPublishedPost(id: string): Promise<Post | null> {
  if (backendMode === 'cloudflare') return cloudflare.getPublishedPost(id);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const post = (db.posts ?? []).find((item) => item.id === id && item.status === 'published');
    return post ? demoPost(db, post) : null;
  }
  const { data } = await sb().from('posts').select('*').eq('id', id).eq('status', 'published').maybeSingle();
  if (!data) return null;
  const row = data as Row;
  const profiles = await profileMap([String(row.author_id)]);
  return mapPostRow(row, profiles.get(String(row.author_id)) ?? { displayName: '未知作者', role: 'member' });
}

export async function listAdminPosts(): Promise<Post[]> {
  if (backendMode === 'cloudflare') return cloudflare.listAdminPosts();
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    return [...(db.posts ?? [])]
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .map((post) => demoPost(db, post));
  }
  await requireAdmin();
  const { data } = await sb().from('posts').select('*').order('updated_at', { ascending: false });
  const rows = (data ?? []) as Row[];
  const profiles = await profileMap(rows.map((row) => String(row.author_id)));
  return rows.map((row) =>
    mapPostRow(row, profiles.get(String(row.author_id)) ?? { displayName: '未知作者', role: 'member' }),
  );
}

export async function createPost(input: PostInput): Promise<Post> {
  if (backendMode === 'cloudflare') return cloudflare.createPost(input);
  if (backendMode === 'demo') {
    const admin = await requireAdmin();
    const db = await readDemoDB();
    const now = new Date().toISOString();
    const post: StoredPost = {
      id: crypto.randomUUID(),
      authorId: admin.id,
      title: input.title.trim(),
      summary: input.summary.trim(),
      body: input.body.trim(),
      coverImage: input.coverImage.trim(),
      tags: input.tags,
      status: input.status,
      pinned: input.pinned,
      publishedAt: input.status === 'published' ? now : null,
      createdAt: now,
      updatedAt: now,
    };
    db.posts = [...(db.posts ?? []), post];
    writeDemoDB(db);
    return demoPost(db, post);
  }
  const admin = await requireAdmin();
  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(),
    author_id: admin.id,
    title: input.title.trim(),
    summary: input.summary.trim(),
    body: input.body.trim(),
    cover_image: input.coverImage.trim(),
    tags: input.tags,
    status: input.status,
    pinned: input.pinned,
    published_at: input.status === 'published' ? now : null,
    created_at: now,
    updated_at: now,
  };
  const { error } = await sb().from('posts').insert(row);
  if (error) throw new Error(error.message);
  return mapPostRow(row as Row, { displayName: admin.displayName, role: admin.role });
}

export async function updatePost(id: string, patch: Partial<PostInput>): Promise<Post> {
  if (backendMode === 'cloudflare') return cloudflare.updatePost(id, patch);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const list = db.posts ?? [];
    const current = list.find((item) => item.id === id);
    if (!current) throw new Error('文章不存在或已被删除');
    const now = new Date().toISOString();
    const nextStatus = patch.status ?? current.status;
    const next: StoredPost = {
      ...current,
      title: patch.title !== undefined ? patch.title.trim() : current.title,
      summary: patch.summary !== undefined ? patch.summary.trim() : current.summary,
      body: patch.body !== undefined ? patch.body.trim() : current.body,
      coverImage: patch.coverImage !== undefined ? patch.coverImage.trim() : current.coverImage,
      tags: patch.tags ?? current.tags,
      status: nextStatus,
      pinned: patch.pinned ?? current.pinned,
      publishedAt:
        nextStatus === 'published'
          ? current.publishedAt ?? now
          : null,
      updatedAt: now,
    };
    db.posts = list.map((item) => (item.id === id ? next : item));
    writeDemoDB(db);
    return demoPost(db, next);
  }
  await requireAdmin();
  const { data: current, error: readError } = await sb().from('posts').select('*').eq('id', id).maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!current) throw new Error('文章不存在或已被删除');
  const row = current as Row;
  const nextStatus = patch.status ?? row.status;
  const update: Row = { updated_at: new Date().toISOString() };
  if (patch.title !== undefined) update.title = patch.title.trim();
  if (patch.summary !== undefined) update.summary = patch.summary.trim();
  if (patch.body !== undefined) update.body = patch.body.trim();
  if (patch.coverImage !== undefined) update.cover_image = patch.coverImage.trim();
  if (patch.tags !== undefined) update.tags = patch.tags;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.pinned !== undefined) update.pinned = patch.pinned;
  if (nextStatus === 'published' && !row.published_at) update.published_at = new Date().toISOString();
  if (nextStatus === 'draft') update.published_at = null;
  const { data, error } = await sb().from('posts').update(update).eq('id', id).select('*').single();
  if (error) throw new Error(error.message);
  const saved = data as Row;
  const profiles = await profileMap([String(saved.author_id)]);
  return mapPostRow(saved, profiles.get(String(saved.author_id)) ?? { displayName: '未知作者', role: 'member' });
}

export async function deletePost(id: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deletePost(id);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    db.posts = (db.posts ?? []).filter((post) => post.id !== id);
    writeDemoDB(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb().from('posts').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

/* ------------------------------------------------------------------ */
/* 管理员：注册用户管理                                                  */
/* ------------------------------------------------------------------ */

const INACTIVE_DAYS = 90;

function demoAdminUsers(db: DemoDB, filter: AdminUserFilter): { users: AdminUser[]; summary: AdminSummary } {
  const cutoff = new Date(Date.now() - INACTIVE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const users = db.users
    .map((user) => ({
      id: user.id,
      username: usernameFromEmail(user.email),
      displayName: user.displayName,
      role: user.role,
      bio: user.bio,
      avatarSeed: user.avatarSeed,
      createdAt: user.createdAt,
      lastLoginAt: user.createdAt,
      notes: db.notes.filter((n) => n.userId === user.id).length,
      threads: db.threads.filter((t) => t.userId === user.id).length,
      comments: db.comments.filter((c) => c.userId === user.id).length,
      reportsFiled: db.reports.filter((r) => r.reporterId === user.id).length,
      posts: (db.posts ?? []).filter((p) => p.authorId === user.id).length,
    }))
    .filter((user) => {
      if (filter.role && filter.role !== 'all' && user.role !== filter.role) return false;
      if (filter.inactive && (user.role === 'admin' || user.lastLoginAt > cutoff)) return false;
      if (!filter.query) return true;
      return `${user.username} ${user.displayName}`.toLowerCase().includes(filter.query.toLowerCase());
    });
  const summary: AdminSummary = {
    users: db.users.length,
    admins: db.users.filter((u) => u.role === 'admin').length,
    posts: (db.posts ?? []).length,
    publishedPosts: (db.posts ?? []).filter((p) => p.status === 'published').length,
    threads: db.threads.length,
    hiddenThreads: db.threads.filter((t) => t.status === 'hidden').length,
    comments: db.comments.length,
    hiddenComments: db.comments.filter((c) => c.status === 'hidden').length,
    openReports: db.reports.filter((r) => r.status === 'open').length,
    inactiveUsers: users.filter((u) => u.role !== 'admin' && u.lastLoginAt <= cutoff).length,
  };
  return { users, summary };
}

export async function listAdminUsers(
  filter: AdminUserFilter = {},
): Promise<{ users: AdminUser[]; summary: AdminSummary; cutoff: string; inactiveDays: number }> {
  const cutoff = new Date(Date.now() - INACTIVE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  if (backendMode === 'cloudflare') return cloudflare.listAdminUsers(filter);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const { users, summary } = demoAdminUsers(db, filter);
    return { users, summary, cutoff, inactiveDays: INACTIVE_DAYS };
  }
  await requireAdmin();
  const { data } = await sb()
    .from('users')
    .select('id, display_name, role, bio, avatar_seed, created_at')
    .order('created_at', { ascending: false })
    .limit(500);
  const rows = (data ?? []) as Row[];
  const users: AdminUser[] = rows.map((row) => ({
    id: String(row.id),
    username: usernameFromEmail(String(row.id)),
    displayName: String(row.display_name ?? ''),
    role: row.role === 'admin' ? 'admin' : 'member',
    bio: String(row.bio ?? ''),
    avatarSeed: String(row.avatar_seed ?? row.id),
    createdAt: String(row.created_at ?? ''),
    lastLoginAt: String(row.created_at ?? ''),
    notes: 0,
    threads: 0,
    comments: 0,
    reportsFiled: 0,
    posts: 0,
  }));
  const summary: AdminSummary = {
    users: users.length,
    admins: users.filter((user) => user.role === 'admin').length,
    posts: 0,
    publishedPosts: 0,
    threads: 0,
    hiddenThreads: 0,
    comments: 0,
    hiddenComments: 0,
    openReports: 0,
    inactiveUsers: users.filter((user) => user.role !== 'admin' && user.lastLoginAt <= cutoff).length,
  };
  return { users, summary, cutoff, inactiveDays: INACTIVE_DAYS };
}

export async function deleteUserByAdmin(id: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deleteUserByAdmin(id);
  if (backendMode === 'demo') {
    const admin = await requireAdmin();
    if (admin.id === id) throw new Error('不能删除当前登录的管理员账号');
    const db = await readDemoDB();
    const target = db.users.find((user) => user.id === id);
    if (!target) return;
    if (target.role === 'admin') throw new Error('管理员账号不能在这里删除');
    db.users = db.users.filter((user) => user.id !== id);
    db.notes = db.notes.filter((note) => note.userId !== id);
    db.threads = db.threads.filter((thread) => thread.userId !== id);
    db.comments = db.comments.filter((comment) => comment.userId !== id);
    db.reports = db.reports.filter((report) => report.reporterId !== id);
    db.posts = (db.posts ?? []).filter((post) => post.authorId !== id);
    writeDemoDB(db);
    notifyDemoAuth(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb().from('users').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

/* ------------------------------------------------------------------ */
/* 管理员：笔记管理                                                      */
/* ------------------------------------------------------------------ */

export async function listAdminNotes(query = '', visibility = 'all'): Promise<Note[]> {
  if (backendMode === 'cloudflare') return cloudflare.listAdminNotes(query, visibility);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const keyword = query.trim().toLowerCase();
    return db.notes
      .filter((note) => {
        if (visibility !== 'all' && note.visibility !== visibility) return false;
        if (!keyword) return true;
        return `${note.title} ${note.body}`.toLowerCase().includes(keyword);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((note) => demoNote(db, note));
  }
  await requireAdmin();
  const { data } = await sb()
    .from('notes')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(300);
  const rows = (data ?? []) as Row[];
  const profiles = await profileMap(rows.map((row) => String(row.user_id)));
  return rows
    .map((row) => mapNoteRow(row, profiles.get(String(row.user_id))?.displayName ?? '未知用户'))
    .filter((note) => {
      if (visibility !== 'all' && note.visibility !== visibility) return false;
      if (!query.trim()) return true;
      return `${note.title} ${note.body}`
        .toLowerCase()
        .includes(query.trim().toLowerCase());
    });
}

export async function setAdminNoteVisibility(id: string, visibility: 'public' | 'private'): Promise<Note> {
  if (backendMode === 'cloudflare') return cloudflare.setAdminNoteVisibility(id, visibility);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const current = db.notes.find((note) => note.id === id);
    if (!current) throw new Error('笔记不存在或已被删除');
    const next: StoredNote = { ...current, visibility, updatedAt: new Date().toISOString() };
    db.notes = db.notes.map((note) => (note.id === id ? next : note));
    writeDemoDB(db);
    return demoNote(db, next);
  }
  await requireAdmin();
  const { data, error } = await sb()
    .from('notes')
    .update({ visibility, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  const row = data as Row;
  const profiles = await profileMap([String(row.user_id)]);
  return mapNoteRow(row, profiles.get(String(row.user_id))?.displayName ?? '未知用户');
}

export async function deleteNoteByAdmin(id: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deleteNoteByAdmin(id);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    db.notes = db.notes.filter((note) => note.id !== id);
    writeDemoDB(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb().from('notes').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

export async function updateThreadByAdmin(
  id: string,
  patch: { title?: string; body?: string; status?: ContentStatus },
): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.updateThreadByAdmin(id, patch);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const target = db.threads.find((item) => item.id === id);
    if (!target) throw new Error('帖子不存在或已被删除');
    if (patch.title !== undefined) target.title = patch.title.trim();
    if (patch.body !== undefined) target.body = patch.body.trim();
    if (patch.status !== undefined) target.status = patch.status;
    writeDemoDB(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb()
    .from('threads')
    .update({
      ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
      ...(patch.body !== undefined ? { body: patch.body.trim() } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
    })
    .eq('id', id);
  if (error) throw new Error(error.message);
}

export async function updateCommentByAdmin(id: string, body: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.updateCommentByAdmin(id, body);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    const target = db.comments.find((item) => item.id === id);
    if (!target) throw new Error('回复不存在或已被删除');
    target.body = body.trim();
    writeDemoDB(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb().from('comments').update({ body: body.trim() }).eq('id', id);
  if (error) throw new Error(error.message);
}

/* ------------------------------------------------------------------ */
/* 规则章节内容（博客式内容管理）                                         */
/* ------------------------------------------------------------------ */

export async function getChapterOverride(mode: LawMode, slug: string): Promise<ChapterOverride | null> {
  if (backendMode === 'cloudflare') return cloudflare.getChapterOverride(mode, slug);
  if (backendMode === 'demo') {
    const db = await readDemoDB();
    const key = `${mode}:${slug}`;
    const override = db.chapterOverrides?.[key];
    return override
      ? { mode, slug, body: override.body, updatedAt: override.updatedAt }
      : null;
  }
  const { data } = await sb()
    .from('chapters')
    .select('*')
    .eq('mode', mode)
    .eq('slug', slug)
    .maybeSingle();
  const row = (data ?? null) as (Row & ChapterOverride | null) | null;
  if (!row) return null;
  return {
    mode: String(row.mode) as LawMode,
    slug: String(row.slug),
    body: String(row.body),
    updatedAt: String(row.updated_at ?? ''),
  };
}

export async function listAdminChapterOverrides(): Promise<ChapterOverride[]> {
  if (backendMode === 'cloudflare') return cloudflare.listAdminChapterOverrides();
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    return Object.entries(db.chapterOverrides ?? {}).map(([key, value]) => {
      const [mode, slug] = key.split(':');
      return { mode: mode as LawMode, slug, body: value.body, updatedAt: value.updatedAt };
    });
  }
  await requireAdmin();
  const { data } = await sb().from('chapters').select('*').order('mode').order('slug');
  return ((data ?? []) as Row[]).map((row) => ({
    mode: String(row.mode) as LawMode,
    slug: String(row.slug),
    body: String(row.body),
    updatedAt: String(row.updated_at ?? ''),
  }));
}

export async function saveChapterOverride(input: ChapterOverrideInput): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.saveChapterOverride(input);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    if (!db.chapterOverrides) db.chapterOverrides = {};
    db.chapterOverrides[`${input.mode}:${input.slug}`] = {
      body: input.body.trim(),
      updatedAt: new Date().toISOString(),
    };
    writeDemoDB(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb()
    .from('chapters')
    .upsert({
      mode: input.mode,
      slug: input.slug,
      body: input.body.trim(),
      updated_by: (await getSession())?.id ?? null,
      updated_at: new Date().toISOString(),
    });
  if (error) throw new Error(error.message);
}

export async function deleteChapterOverride(mode: LawMode, slug: string): Promise<void> {
  if (backendMode === 'cloudflare') return cloudflare.deleteChapterOverride(mode, slug);
  if (backendMode === 'demo') {
    await requireAdmin();
    const db = await readDemoDB();
    if (db.chapterOverrides) delete db.chapterOverrides[`${mode}:${slug}`];
    writeDemoDB(db);
    return;
  }
  await requireAdmin();
  const { error } = await sb()
    .from('chapters')
    .delete()
    .eq('mode', mode)
    .eq('slug', slug);
  if (error) throw new Error(error.message);
}
