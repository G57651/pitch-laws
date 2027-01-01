import type {
  AdminOverview,
  AuthUser,
  Comment,
  ContentStatus,
  LawMode,
  Note,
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
  ThreadSort,
} from '../../src/lib/types';
import {
  normalizeTacticScenario,
  TACTIC_LIMITS,
  type StoredTacticScenario,
  type TacticScenario,
} from '../../src/lib/tactics.ts';

interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(column?: string): Promise<T | null>;
  all<T = unknown>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

interface Env {
  DB: D1Database;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  ACCOUNT_RETENTION_DAYS?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
  waitUntil?: (promise: Promise<unknown>) => void;
}

interface UserRow {
  id: string;
  email: string;
  username: string | null;
  password_hash: string;
  last_login_at?: string | null;
  display_name: string;
  role: Role;
  bio: string;
  avatar_seed: string;
  created_at: string;
}

interface NoteRow {
  id: string;
  user_id: string;
  author_name?: string;
  author_username?: string | null;
  author_avatar_seed?: string | null;
  title: string;
  body: string;
  visibility: 'private' | 'public';
  tags: string;
  law_mode: LawMode | null;
  chapter_slug: string | null;
  section_id: string | null;
  created_at: string;
  updated_at: string;
}

interface ThreadRow {
  id: string;
  user_id: string;
  author_name?: string;
  author_role?: Role;
  title: string;
  body: string;
  law_mode: LawMode | null;
  chapter_slug: string | null;
  tags: string;
  status: ContentStatus;
  reply_count: number;
  like_count: number;
  liked_by_me?: number;
  last_activity_at: string;
  created_at: string;
}

interface CommentRow {
  id: string;
  thread_id: string;
  thread_title?: string;
  user_id: string;
  author_name?: string;
  author_role?: Role;
  body: string;
  status: ContentStatus;
  like_count: number;
  liked_by_me?: number;
  created_at: string;
}

interface ReportRow {
  id: string;
  target_type: TargetType;
  target_id: string;
  reporter_id: string;
  reason: string;
  detail: string;
  status: ReportStatus;
  created_at: string;
  resolved_at: string | null;
}

interface PostRow {
  id: string;
  author_id: string;
  author_name?: string;
  author_role?: Role;
  title: string;
  summary: string;
  body: string;
  cover_image: string;
  tags: string;
  status: PostStatus;
  pinned: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TacticScenarioRow {
  id: string;
  user_id: string;
  title: string;
  mode: LawMode;
  data: string;
  created_at: string;
  updated_at: string;
}

interface AdminUserRow extends UserRow {
  notes: number;
  threads: number;
  comments: number;
  reports_filed: number;
  posts: number;
}

type JsonRecord = Record<string, unknown>;

const SESSION_COOKIE = 'lwas_session';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const ACCOUNT_RETENTION_DAYS = 90;
const retentionByDatabase = new WeakMap<D1Database, number>();
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const LAST_ACTIVE_TOUCH_MS = 15 * 60 * 1000;
const PASSWORD_ITERATIONS = 50_000;
const USERNAME_RE = /^[\p{L}\p{N}_-]{2,24}$/u;
const REPORT_STATUSES = new Set<ReportStatus>(['resolved', 'dismissed']);
const SORTS = new Set<ThreadSort>(['active', 'new', 'replies']);

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

function methodNotAllowed(): never {
  fail(405, '不支持的请求方法');
}

function normalizeUsername(value: unknown): string {
  return String(value ?? '').trim().normalize('NFKC');
}

function readString(body: JsonRecord, key: string, fallback = ''): string {
  const value = body[key];
  return typeof value === 'string' ? value : fallback;
}

function sanitizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const tag = String(item).trim().replace(/^#/, '').slice(0, 16);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= 6) break;
  }
  return tags;
}

function parseTagColumn(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return sanitizeTags(parsed);
  } catch {
    return [];
  }
}

function validateUsername(value: unknown): string {
  const username = normalizeUsername(value);
  if (username.length < 2) fail(400, '用户名至少需要 2 个字符');
  if (username.length > 24) fail(400, '用户名不能超过 24 个字符');
  if (!USERNAME_RE.test(username)) fail(400, '用户名仅支持中文、字母、数字、下划线和短横线');
  return username;
}

function usernameFromRow(row: Pick<UserRow, 'username' | 'email'>): string {
  if (row.username) return row.username;
  const email = row.email ?? '';
  return email.includes('@') ? email.split('@')[0] : email;
}

function publicEmail(row: Pick<UserRow, 'email'>): string {
  return row.email.startsWith('local:') ? '' : row.email;
}

function validatePassword(password: string): void {
  if (password.length < 6) fail(400, '密码至少需要 6 位');
  if (password.length > 128) fail(400, '密码不能超过 128 位');
}

function validateDisplayName(value: string): string {
  const name = value.trim();
  if (name.length < 2) fail(400, '昵称至少需要 2 个字');
  if (name.length > 24) fail(400, '昵称不能超过 24 个字');
  return name;
}

function validateTitle(value: string, label: string): string {
  const title = value.trim();
  if (title.length < 2) fail(400, `${label}至少需要 2 个字`);
  if (title.length > 120) fail(400, `${label}不能超过 120 个字`);
  return title;
}

function validateBody(value: string, label: string, max: number): string {
  const body = value.trim();
  if (!body) fail(400, `${label}不能为空`);
  if (body.length > max) fail(400, `${label}不能超过 ${max} 个字`);
  return body;
}

function parseMode(value: unknown): LawMode | null {
  return value === '11' || value === 'futsal' ? value : null;
}

function parseStatus(value: unknown): ContentStatus {
  if (value === 'visible' || value === 'hidden') return value;
  fail(400, '内容状态无效');
}

async function readBody(request: Request): Promise<JsonRecord> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    fail(415, '请求格式不受支持');
  }
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    fail(400, '请求内容不是有效的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, '请求内容格式错误');
  return parsed as JsonRecord;
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return base64Url(new Uint8Array(digest));
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PASSWORD_ITERATIONS, hash: 'SHA-256' },
    material,
    256,
  );
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${base64Url(salt)}$${base64Url(new Uint8Array(derived))}`;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= left[index] ^ right[index];
  return diff === 0;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 500_000) return false;
  try {
    const salt = fromBase64Url(parts[2]);
    const expected = fromBase64Url(parts[3]);
    const material = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(password),
      'PBKDF2',
      false,
      ['deriveBits'],
    );
    const derived = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      material,
      expected.length * 8,
    );
    return equalBytes(new Uint8Array(derived), expected);
  } catch {
    return false;
  }
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

function sessionCookie(request: Request, token: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function createSession(db: D1Database, request: Request, userId: string): Promise<string> {
  const token = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_SECONDS * 1000).toISOString();
  await db
    .prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
    .bind(now.toISOString(), userId)
    .run();
  await cleanupInactiveUsers(db, { retentionDays: retentionDaysFor(db) }).catch(() => undefined);
  await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now.toISOString()).run();
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, expires, now.toISOString())
    .run();
  return sessionCookie(request, token, SESSION_SECONDS);
}

function retentionDaysFor(db: D1Database): number {
  return retentionByDatabase.get(db) ?? ACCOUNT_RETENTION_DAYS;
}

async function currentViewer(db: D1Database, request: Request): Promise<UserRow | null> {
  const token = parseCookies(request.headers.get('cookie')).get(SESSION_COOKIE);
  if (!token) return null;
  const hash = await sha256(token);
  const row = await db
    .prepare(
      `SELECT u.* FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?
         AND (
           u.role = 'admin'
           OR datetime(COALESCE(u.last_login_at, u.created_at)) > datetime('now', ?)
         )`,
    )
    .bind(hash, new Date().toISOString(), `-${retentionDaysFor(db)} days`)
    .first<UserRow>();
  if (!row) {
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hash).run().catch(() => undefined);
    return null;
  }
  const lastSeen = Date.parse(row.last_login_at || row.created_at || '');
  const now = Date.now();
  if (!Number.isFinite(lastSeen) || now - lastSeen >= LAST_ACTIVE_TOUCH_MS) {
    const touched = new Date(now).toISOString();
    row.last_login_at = touched;
    await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(touched, row.id).run().catch(() => undefined);
  }
  return row;
}

async function cleanupInactiveUsers(db: D1Database, options: { force?: boolean; retentionDays?: number } = {}): Promise<number> {
  const retentionDays = options.retentionDays && options.retentionDays > 0 ? options.retentionDays : ACCOUNT_RETENTION_DAYS;
  const shouldMark = !options.force;
  if (!options.force) {
    const marker = await db.prepare(`SELECT value FROM app_meta WHERE key = 'inactive_cleanup_at'`).first<{ value: string }>();
    const lastRun = marker ? Date.parse(marker.value) : NaN;
    if (Number.isFinite(lastRun) && Date.now() - lastRun < CLEANUP_INTERVAL_MS) return 0;
  }

  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  await db.prepare('PRAGMA foreign_keys = ON').run();
  const rows = await db
    .prepare(
      `SELECT id FROM users
       WHERE role != 'admin'
         AND datetime(COALESCE(last_login_at, created_at)) <= datetime(?)`,
    )
    .bind(cutoff)
    .all<{ id: string }>();
  const ids = (rows.results ?? []).map((row) => row.id);
  if (ids.length) {
    for (const id of ids) {
      await deleteUserCompletely(db, id);
    }
  }
  if (shouldMark) {
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO app_meta (key, value) VALUES ('inactive_cleanup_at', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(now)
      .run();
    await db
      .prepare(
        `INSERT INTO app_meta (key, value) VALUES ('last_cleanup_count', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .bind(String(ids.length))
      .run();
  }
  return ids.length;
}

function retentionDaysFromEnv(env: Env): number {
  const parsed = Number(env.ACCOUNT_RETENTION_DAYS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : ACCOUNT_RETENTION_DAYS;
}

async function runCleanupIfDue(env: Env, request: Request): Promise<void> {
  const url = new URL(request.url);
  if (
    url.pathname === '/api/health' ||
    url.pathname.startsWith('/api/auth/') ||
    url.pathname === '/api/cron/cleanup'
  ) {
    return;
  }
  await cleanupInactiveUsers(env.DB, { retentionDays: retentionDaysFromEnv(env) });
}

async function deleteOwnAccount(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  if (viewer.role === 'admin' || viewer.password_hash === 'external-admin') {
    fail(403, '管理员账号不支持在个人主页注销，请通过站点配置管理');
  }
  const confirmation = normalizeUsername(body.confirmation);
  if (confirmation.toLowerCase() !== usernameFromRow(viewer).toLowerCase()) {
    fail(400, '确认用户名与当前账号不一致');
  }
  const password = readString(body, 'password');
  if (!password || !(await verifyPassword(password, viewer.password_hash))) {
    fail(401, '密码不正确，请确认后重试');
  }
  await deleteUserCompletely(env.DB, viewer.id);
  const expires = sessionCookie(request, '', 0).replace(
    /\s*Max-Age=0/,
    '; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  );
  return json({ ok: true, deleted: true }, 200, { 'set-cookie': expires });
}

async function requireViewer(db: D1Database, request: Request): Promise<UserRow> {
  const user = await currentViewer(db, request);
  if (!user) fail(401, '请先登录后再操作');
  return user;
}

async function requireAdmin(db: D1Database, request: Request): Promise<UserRow> {
  const user = await requireViewer(db, request);
  if (user.role !== 'admin') fail(403, '需要管理员权限');
  return user;
}

async function all<T>(db: D1Database, sql: string, ...bindings: unknown[]): Promise<T[]> {
  const statement = db.prepare(sql);
  const result = await (bindings.length ? statement.bind(...bindings) : statement).all<T>();
  return result.results ?? [];
}

async function first<T>(db: D1Database, sql: string, ...bindings: unknown[]): Promise<T | null> {
  const statement = db.prepare(sql);
  return (bindings.length ? statement.bind(...bindings) : statement).first<T>();
}

async function run(db: D1Database, sql: string, ...bindings: unknown[]): Promise<void> {
  const statement = db.prepare(sql);
  await (bindings.length ? statement.bind(...bindings) : statement).run();
}

async function deleteUserCompletely(db: D1Database, userId: string): Promise<void> {
  const statements = [
    db
      .prepare(
        `DELETE FROM reactions
         WHERE user_id = ?
            OR (target_type = 'thread' AND target_id IN (SELECT id FROM threads WHERE user_id = ?))
            OR (target_type = 'comment' AND target_id IN (SELECT id FROM comments WHERE user_id = ? OR thread_id IN (SELECT id FROM threads WHERE user_id = ?)))`,
      )
      .bind(userId, userId, userId, userId),
    db
      .prepare(
        `DELETE FROM reports
         WHERE reporter_id = ?
            OR (target_type = 'thread' AND target_id IN (SELECT id FROM threads WHERE user_id = ?))
            OR (target_type = 'comment' AND target_id IN (SELECT id FROM comments WHERE user_id = ? OR thread_id IN (SELECT id FROM threads WHERE user_id = ?)))`,
      )
      .bind(userId, userId, userId, userId),
    db
      .prepare('DELETE FROM comments WHERE user_id = ? OR thread_id IN (SELECT id FROM threads WHERE user_id = ?)')
      .bind(userId, userId),
    db.prepare('DELETE FROM threads WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM notes WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM posts WHERE author_id = ?').bind(userId),
    db.prepare('DELETE FROM tactic_scenarios WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ];
  await db.batch(statements);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

function publicUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    username: usernameFromRow(row),
    email: publicEmail(row),
    displayName: row.display_name,
    role: row.role,
    bio: row.bio ?? '',
    avatarSeed: row.avatar_seed || row.id,
    createdAt: row.created_at,
  };
}

function profileSummary(row: UserRow): ProfileSummary {
  return {
    id: row.id,
    displayName: row.display_name,
    role: row.role,
    bio: row.bio ?? '',
    avatarSeed: row.avatar_seed || row.id,
    createdAt: row.created_at,
  };
}

function mapNote(row: NoteRow): Note {
  return {
    id: row.id,
    userId: row.user_id,
    authorName: row.author_name ?? '未知用户',
    authorUsername: row.author_username ?? '',
    authorAvatarSeed: row.author_avatar_seed ?? row.user_id,
    title: row.title,
    body: row.body,
    visibility: row.visibility === 'public' ? 'public' : 'private',
    tags: parseTagColumn(row.tags),
    lawMode: parseMode(row.law_mode),
    chapterSlug: row.chapter_slug ?? null,
    sectionId: row.section_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    userId: row.user_id,
    authorName: row.author_name ?? '未知用户',
    authorRole: row.author_role === 'admin' ? 'admin' : 'member',
    title: row.title,
    body: row.body,
    lawMode: parseMode(row.law_mode),
    chapterSlug: row.chapter_slug ?? null,
    tags: parseTagColumn(row.tags),
    status: row.status === 'hidden' ? 'hidden' : 'visible',
    replyCount: Number(row.reply_count ?? 0),
    likeCount: Number(row.like_count ?? 0),
    likedByMe: Number(row.liked_by_me ?? 0) === 1,
    lastActivityAt: row.last_activity_at ?? row.created_at,
    createdAt: row.created_at,
  };
}

function mapComment(row: CommentRow): Comment {
  return {
    id: row.id,
    threadId: row.thread_id,
    userId: row.user_id,
    authorName: row.author_name ?? '未知用户',
    authorRole: row.author_role === 'admin' ? 'admin' : 'member',
    body: row.body,
    status: row.status === 'hidden' ? 'hidden' : 'visible',
    likeCount: Number(row.like_count ?? 0),
    likedByMe: Number(row.liked_by_me ?? 0) === 1,
    createdAt: row.created_at,
  };
}

const POST_SELECT = `
  SELECT p.*, u.display_name AS author_name, u.role AS author_role
  FROM posts p
  JOIN users u ON u.id = p.author_id
`;

function mapPost(row: PostRow): Post {
  return {
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name ?? '未知作者',
    authorRole: row.author_role === 'admin' ? 'admin' : 'member',
    title: row.title,
    summary: row.summary ?? '',
    body: row.body,
    coverImage: row.cover_image ?? '',
    tags: parseTagColumn(row.tags),
    status: row.status === 'published' ? 'published' : 'draft',
    pinned: Number(row.pinned ?? 0) === 1,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function readPostInput(body: JsonRecord, partial = false): Partial<PostInput> {
  const out: Partial<PostInput> = {};
  if (!partial || 'title' in body) {
    const title = readString(body, 'title').trim();
    if (title.length < 2) fail(400, '标题至少需要 2 个字');
    if (title.length > 140) fail(400, '标题不能超过 140 个字');
    out.title = title;
  }
  if (!partial || 'summary' in body) {
    const summary = readString(body, 'summary').trim();
    if (summary.length > 300) fail(400, '摘要不能超过 300 个字');
    out.summary = summary;
  }
  if (!partial || 'body' in body) {
    const content = readString(body, 'body').trim();
    if (!content) fail(400, '正文不能为空');
    if (content.length > 40000) fail(400, '正文不能超过 40000 个字');
    out.body = content;
  }
  if (!partial || 'coverImage' in body) {
    const cover = readString(body, 'coverImage').trim();
    if (cover && !/^(\/|https?:\/\/)/.test(cover)) fail(400, '封面图片需使用站内路径或 https 链接');
    if (cover.length > 500) fail(400, '封面图片地址过长');
    out.coverImage = cover;
  }
  if (!partial || 'tags' in body) out.tags = sanitizeTags(body.tags);
  if (!partial || 'status' in body) {
    const status = readString(body, 'status', 'draft');
    if (status !== 'draft' && status !== 'published') fail(400, '文章状态无效');
    out.status = status;
  }
  if (!partial || 'pinned' in body) out.pinned = body.pinned === true;
  return out;
}

const NOTE_SELECT = `
  SELECT n.*, u.display_name AS author_name, u.username AS author_username, u.avatar_seed AS author_avatar_seed
  FROM notes n
  JOIN users u ON u.id = n.user_id
`;

async function loadNote(db: D1Database, id: string): Promise<NoteRow | null> {
  return first<NoteRow>(db, `${NOTE_SELECT} WHERE n.id = ?`, id);
}

async function loadThread(db: D1Database, id: string, viewerId: string): Promise<ThreadRow | null> {
  return first<ThreadRow>(
    db,
    `SELECT t.*, u.display_name AS author_name, u.role AS author_role,
      EXISTS(
        SELECT 1 FROM reactions r
        WHERE r.user_id = ? AND r.target_type = 'thread' AND r.target_id = t.id AND r.kind = 'like'
      ) AS liked_by_me
     FROM threads t
     JOIN users u ON u.id = t.user_id
     WHERE t.id = ?`,
    viewerId,
    id,
  );
}

async function loadComment(db: D1Database, id: string, viewerId: string): Promise<CommentRow | null> {
  return first<CommentRow>(
    db,
    `SELECT c.*, u.display_name AS author_name, u.role AS author_role,
      EXISTS(
        SELECT 1 FROM reactions r
        WHERE r.user_id = ? AND r.target_type = 'comment' AND r.target_id = c.id AND r.kind = 'like'
      ) AS liked_by_me
     FROM comments c
     JOIN users u ON u.id = c.user_id
     WHERE c.id = ?`,
    viewerId,
    id,
  );
}

async function listThreadsData(
  db: D1Database,
  viewer: UserRow | null,
  url: URL,
): Promise<Thread[]> {
  const params = url.searchParams;
  const includeHidden = params.get('includeHidden') === '1' && viewer?.role === 'admin';
  const where: string[] = [];
  const bindings: unknown[] = [viewer?.id ?? ''];

  if (!includeHidden) where.push(`t.status = 'visible'`);
  const mode = params.get('mode');
  if (mode === 'general') where.push('t.law_mode IS NULL');
  else if (mode === '11' || mode === 'futsal') {
    where.push('t.law_mode = ?');
    bindings.push(mode);
  }
  const chapter = params.get('chapter');
  if (chapter) {
    where.push('t.chapter_slug = ?');
    bindings.push(chapter);
  }
  const tag = params.get('tag');
  if (tag) {
    where.push('EXISTS (SELECT 1 FROM json_each(t.tags) j WHERE j.value = ?)');
    bindings.push(tag);
  }
  const userId = params.get('userId');
  if (userId) {
    where.push('t.user_id = ?');
    bindings.push(userId);
  }
  const requestedSort = params.get('sort') as ThreadSort | null;
  const sort: ThreadSort = requestedSort && SORTS.has(requestedSort) ? requestedSort : 'active';
  const orderBy =
    sort === 'new'
      ? 't.created_at DESC'
      : sort === 'replies'
        ? 't.reply_count DESC, t.last_activity_at DESC'
        : 't.last_activity_at DESC';

  const rows = await all<ThreadRow>(
    db,
    `SELECT t.*, u.display_name AS author_name, u.role AS author_role,
      EXISTS(
        SELECT 1 FROM reactions r
        WHERE r.user_id = ? AND r.target_type = 'thread' AND r.target_id = t.id AND r.kind = 'like'
      ) AS liked_by_me
     FROM threads t
     JOIN users u ON u.id = t.user_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY ${orderBy}
     LIMIT 200`,
    ...bindings,
  );
  return rows.map(mapThread);
}

interface ReportTarget {
  title: string;
  excerptText: string;
  author: string;
  status: 'visible' | 'hidden' | 'deleted';
  threadId: string | null;
}

function excerptText(text: string, max = 120): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length <= max ? clean : `${clean.slice(0, max).trim()}…`;
}

async function listReportsData(db: D1Database): Promise<Report[]> {
  const rows = await all<ReportRow>(
    db,
    `SELECT * FROM reports
     ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC
     LIMIT 200`,
  );
  if (!rows.length) return [];

  const threadIds = Array.from(
    new Set(rows.filter((row) => row.target_type === 'thread').map((row) => row.target_id)),
  );
  const commentIds = Array.from(
    new Set(rows.filter((row) => row.target_type === 'comment').map((row) => row.target_id)),
  );
  const threads = threadIds.length
    ? await all<{
        id: string;
        title: string;
        body: string;
        status: 'visible' | 'hidden';
        author_name: string;
      }>(
        db,
        `SELECT t.id, t.title, t.body, t.status, u.display_name AS author_name
         FROM threads t JOIN users u ON u.id = t.user_id
         WHERE t.id IN (${placeholders(threadIds.length)})`,
        ...threadIds,
      )
    : [];
  const comments = commentIds.length
    ? await all<{
        id: string;
        thread_id: string;
        body: string;
        status: 'visible' | 'hidden';
        author_name: string;
        thread_title: string;
      }>(
        db,
        `SELECT c.id, c.thread_id, c.body, c.status,
          u.display_name AS author_name, t.title AS thread_title
         FROM comments c
         JOIN users u ON u.id = c.user_id
         JOIN threads t ON t.id = c.thread_id
         WHERE c.id IN (${placeholders(commentIds.length)})`,
        ...commentIds,
      )
    : [];
  const reporterIds = Array.from(new Set(rows.map((row) => row.reporter_id)));
  const reporters = await all<{ id: string; display_name: string }>(
    db,
    `SELECT id, display_name FROM users WHERE id IN (${placeholders(reporterIds.length)})`,
    ...reporterIds,
  );

  const threadMap = new Map(threads.map((item) => [item.id, item]));
  const commentMap = new Map(comments.map((item) => [item.id, item]));
  const reporterMap = new Map(reporters.map((item) => [item.id, item.display_name]));

  return rows.map((row) => {
    let target: ReportTarget = {
      title: '',
      excerptText: '',
      author: '',
      status: 'deleted',
      threadId: null,
    };
    if (row.target_type === 'thread') {
      const thread = threadMap.get(row.target_id);
      if (thread) {
        target = {
          title: thread.title,
          excerptText: excerptText(thread.body),
          author: thread.author_name,
          status: thread.status === 'hidden' ? 'hidden' : 'visible',
          threadId: thread.id,
        };
      }
    } else {
      const comment = commentMap.get(row.target_id);
      if (comment) {
        target = {
          title: comment.thread_title,
          excerptText: excerptText(comment.body),
          author: comment.author_name,
          status: comment.status === 'hidden' ? 'hidden' : 'visible',
          threadId: comment.thread_id,
        };
      }
    }
    return {
      id: row.id,
      targetType: row.target_type,
      targetId: row.target_id,
      targetTitle: target.title,
      targetExcerpt: target.excerptText,
      targetAuthor: target.author,
      targetStatus: target.status,
      targetThreadId: target.threadId,
      reporterId: row.reporter_id,
      reporterName: reporterMap.get(row.reporter_id) ?? '未知用户',
      reason: row.reason,
      detail: row.detail ?? '',
      status: row.status,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    };
  });
}

async function profileData(db: D1Database, id: string, viewer: UserRow | null): Promise<ProfileData | null> {
  const user = await first<UserRow>(db, 'SELECT * FROM users WHERE id = ?', id);
  if (!user) return null;
  const isSelf = viewer?.id === id;
  const noteRows = await all<NoteRow>(
    db,
    `${NOTE_SELECT}
     WHERE n.user_id = ? AND (n.visibility = 'public' OR ? = 1)
     ORDER BY n.updated_at DESC`,
    id,
    isSelf ? 1 : 0,
  );
  const threadRows = await all<ThreadRow>(
    db,
    `SELECT t.*, u.display_name AS author_name, u.role AS author_role,
      EXISTS(
        SELECT 1 FROM reactions r
        WHERE r.user_id = ? AND r.target_type = 'thread' AND r.target_id = t.id AND r.kind = 'like'
      ) AS liked_by_me
     FROM threads t JOIN users u ON u.id = t.user_id
     WHERE t.user_id = ? AND t.status = 'visible'
     ORDER BY t.created_at DESC`,
    viewer?.id ?? '',
    id,
  );
  const commentStats = await first<{ comments: number; comment_likes: number }>(
    db,
    `SELECT COUNT(*) AS comments, COALESCE(SUM(c.like_count), 0) AS comment_likes
     FROM comments c
     JOIN threads t ON t.id = c.thread_id
     WHERE c.user_id = ? AND c.status = 'visible' AND t.status = 'visible'`,
    id,
  );
  const threads = threadRows.map(mapThread);
  const notes = noteRows.map(mapNote);
  return {
    profile: profileSummary(user),
    stats: {
      publicNotes: notes.filter((note) => note.visibility === 'public').length,
      threads: threads.length,
      comments: Number(commentStats?.comments ?? 0),
      likesReceived:
        threads.reduce((sum, thread) => sum + thread.likeCount, 0) +
        Number(commentStats?.comment_likes ?? 0),
    },
    notes,
    threads,
  };
}

async function registerUser(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const username = validateUsername(body.username ?? body.email);
  const password = readString(body, 'password');
  validatePassword(password);
  const loginKey = `local:${username.toLowerCase()}`;
  const adminUsername = normalizeUsername(env.ADMIN_USERNAME || 'admin').toLowerCase();
  if (username.toLowerCase() === adminUsername) {
    fail(409, '该用户名为管理员保留名称，请换一个');
  }

  const existing = await first<{ id: string }>(
    env.DB,
    `SELECT id FROM users
     WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
     LIMIT 1`,
    username,
    username,
  );
  if (existing) fail(409, '该用户名已被使用，请换一个');

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await run(
      env.DB,
      `INSERT INTO users (
        id, email, password_hash, display_name, username, role, bio, avatar_seed, created_at
      )
      VALUES (?, ?, ?, ?, ?, 'member', '', ?, ?)`,
      id,
      loginKey,
      await hashPassword(password),
      username,
      username,
      loginKey,
      now,
    );
  } catch (error) {
    if (/unique|constraint/i.test(String(error))) fail(409, '该用户名已被使用，请换一个');
    throw error;
  }
  const user = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', id);
  if (!user) fail(500, '注册失败，请稍后重试');
  const cookie = await createSession(env.DB, request, id);
  return json({ user: publicUser(user) }, 201, { 'set-cookie': cookie });
}

async function loginUser(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const rawIdentity = body.username ?? body.email;
  const identity = normalizeUsername(rawIdentity);
  const password = readString(body, 'password');
  if (!identity) fail(400, '请输入用户名');
  if (!password) fail(400, '请输入密码');
  const user = await first<UserRow>(
    env.DB,
    `SELECT * FROM users
     WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
     LIMIT 1`,
    identity,
    identity,
  );
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    fail(401, '用户名或密码不正确');
  }
  const cookie = await createSession(env.DB, request, user.id);
  return json({ user: publicUser(user) }, 200, { 'set-cookie': cookie });
}

function constantTimeTextEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  return equalBytes(encoder.encode(left), encoder.encode(right));
}

async function adminLoginUser(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const adminUsername = normalizeUsername(env.ADMIN_USERNAME ?? '');
  const adminPassword = String(env.ADMIN_PASSWORD ?? '');
  if (!adminUsername || !adminPassword) {
    fail(503, '管理员入口尚未配置，请联系站点维护者');
  }
  const username = normalizeUsername(body.username ?? body.email);
  const password = readString(body, 'password');
  if (
    !constantTimeTextEqual(username.toLowerCase(), adminUsername.toLowerCase()) ||
    !constantTimeTextEqual(password, adminPassword)
  ) {
    fail(401, '管理员用户名或密码不正确');
  }

  const loginKey = `local:${adminUsername.toLowerCase()}`;
  const existing = await first<UserRow>(
    env.DB,
    `SELECT * FROM users
     WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
     LIMIT 1`,
    adminUsername,
    loginKey,
  );
  if (existing) {
    if (existing.role !== 'admin' || existing.password_hash !== 'external-admin') {
      await run(
        env.DB,
        `UPDATE users
         SET role = 'admin', password_hash = 'external-admin', username = ?
         WHERE id = ?`,
        adminUsername,
        existing.id,
      );
    }
  } else {
    await run(
      env.DB,
      `INSERT INTO users (
        id, email, password_hash, display_name, username, role, bio, avatar_seed, created_at
      ) VALUES (?, ?, 'external-admin', ?, ?, 'admin', '', ?, ?)`,
      crypto.randomUUID(),
      loginKey,
      adminUsername,
      adminUsername,
      loginKey,
      new Date().toISOString(),
    );
  }
  const user = await first<UserRow>(
    env.DB,
    `SELECT * FROM users
     WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE
     LIMIT 1`,
    adminUsername,
    loginKey,
  );
  if (!user) fail(500, '管理员登录失败，请稍后重试');
  const cookie = await createSession(env.DB, request, user.id);
  return json({ user: publicUser(user) }, 200, { 'set-cookie': cookie });
}

async function logoutUser(env: Env, request: Request): Promise<Response> {
  const token = parseCookies(request.headers.get('cookie')).get(SESSION_COOKIE);
  if (token) {
    await run(env.DB, 'DELETE FROM sessions WHERE token_hash = ?', await sha256(token));
  }
  return json(
    { ok: true },
    200,
    { 'set-cookie': sessionCookie(request, '', 0).replace(/\s*Max-Age=0/, '; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT') },
  );
}

async function updateProfile(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const displayName =
    body.displayName === undefined
      ? viewer.display_name
      : validateDisplayName(readString(body, 'displayName'));
  const bio = body.bio === undefined ? viewer.bio : readString(body, 'bio').trim().slice(0, 200);
  await run(env.DB, 'UPDATE users SET display_name = ?, bio = ? WHERE id = ?', displayName, bio, viewer.id);
  const updated = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', viewer.id);
  if (!updated) fail(404, '账号不存在');
  return json({ user: publicUser(updated) });
}

async function createNote(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const title = validateTitle(readString(body, 'title'), '笔记标题');
  const noteBody = validateBody(readString(body, 'body'), '笔记正文', 30000);
  const visibility = body.visibility === 'public' ? 'public' : 'private';
  const lawMode = parseMode(body.lawMode);
  const chapterSlug = lawMode && typeof body.chapterSlug === 'string' && body.chapterSlug ? body.chapterSlug : null;
  const sectionId = chapterSlug && typeof body.sectionId === 'string' && body.sectionId ? body.sectionId : null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await run(
    env.DB,
    `INSERT INTO notes (
      id, user_id, title, body, visibility, tags, law_mode, chapter_slug, section_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    viewer.id,
    title,
    noteBody,
    visibility,
    JSON.stringify(sanitizeTags(body.tags)),
    lawMode,
    chapterSlug,
    sectionId,
    now,
    now,
  );
  const note = await loadNote(env.DB, id);
  if (!note) fail(500, '保存笔记失败，请稍后重试');
  return json({ note: mapNote(note) }, 201);
}

async function updateNote(env: Env, request: Request, id: string, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const existing = await loadNote(env.DB, id);
  if (!existing) fail(404, '笔记不存在或已被删除');
  if (existing.user_id !== viewer.id) fail(403, '无权修改他人的笔记');

  const title = body.title === undefined ? existing.title : validateTitle(readString(body, 'title'), '笔记标题');
  const noteBody =
    body.body === undefined ? existing.body : validateBody(readString(body, 'body'), '笔记正文', 30000);
  const visibility =
    body.visibility === undefined
      ? existing.visibility
      : body.visibility === 'public'
        ? 'public'
        : 'private';
  const tags = body.tags === undefined ? parseTagColumn(existing.tags) : sanitizeTags(body.tags);
  let lawMode = body.lawMode === undefined ? parseMode(existing.law_mode) : parseMode(body.lawMode);
  let chapterSlug =
    body.chapterSlug === undefined ? existing.chapter_slug : typeof body.chapterSlug === 'string' ? body.chapterSlug : null;
  let sectionId =
    body.sectionId === undefined ? existing.section_id : typeof body.sectionId === 'string' ? body.sectionId : null;
  if (body.lawMode !== undefined && !lawMode) {
    chapterSlug = null;
    sectionId = null;
  }
  if (!lawMode) chapterSlug = null;
  if (!chapterSlug) sectionId = null;
  await run(
    env.DB,
    `UPDATE notes
     SET title = ?, body = ?, visibility = ?, tags = ?, law_mode = ?,
         chapter_slug = ?, section_id = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
    title,
    noteBody,
    visibility,
    JSON.stringify(tags),
    lawMode,
    lawMode ? chapterSlug : null,
    lawMode && chapterSlug ? sectionId : null,
    new Date().toISOString(),
    id,
    viewer.id,
  );
  const note = await loadNote(env.DB, id);
  if (!note) fail(500, '保存笔记失败，请稍后重试');
  return json({ note: mapNote(note) });
}

async function createThread(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const title = validateTitle(readString(body, 'title'), '帖子标题');
  const threadBody = validateBody(readString(body, 'body'), '帖子正文', 10000);
  const lawMode = parseMode(body.lawMode);
  const chapterSlug = lawMode && typeof body.chapterSlug === 'string' && body.chapterSlug ? body.chapterSlug : null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await run(
    env.DB,
    `INSERT INTO threads (
      id, user_id, title, body, law_mode, chapter_slug, tags, status,
      reply_count, like_count, last_activity_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'visible', 0, 0, ?, ?)`,
    id,
    viewer.id,
    title,
    threadBody,
    lawMode,
    chapterSlug,
    JSON.stringify(sanitizeTags(body.tags)),
    now,
    now,
  );
  const thread = await loadThread(env.DB, id, viewer.id);
  if (!thread) fail(500, '发布讨论失败，请稍后重试');
  return json({ thread: mapThread(thread) }, 201);
}

async function createComment(env: Env, request: Request, threadId: string, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const thread = await loadThread(env.DB, threadId, viewer.id);
  if (!thread) fail(404, '帖子不存在或已被删除');
  if (thread.status === 'hidden' && viewer.role !== 'admin') fail(403, '该讨论已被隐藏，无法回复');
  const commentBody = validateBody(readString(body, 'body'), '回复内容', 2000);
  const id = crypto.randomUUID();
  await run(
    env.DB,
    `INSERT INTO comments (id, thread_id, user_id, body, status, like_count, created_at)
     VALUES (?, ?, ?, ?, 'visible', 0, ?)`,
    id,
    threadId,
    viewer.id,
    commentBody,
    new Date().toISOString(),
  );
  const comment = await loadComment(env.DB, id, viewer.id);
  if (!comment) fail(500, '发布回复失败，请稍后重试');
  return json({ comment: mapComment(comment) }, 201);
}

async function toggleLike(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const targetType: TargetType | null =
    body.targetType === 'thread' || body.targetType === 'comment' ? body.targetType : null;
  const targetId = readString(body, 'targetId');
  if (!targetType || !targetId) fail(400, '点赞目标无效');

  if (targetType === 'thread') {
    const thread = await loadThread(env.DB, targetId, viewer.id);
    if (!thread) fail(404, '内容不存在或已被删除');
    if (thread.status === 'hidden' && viewer.role !== 'admin') fail(403, '内容已被隐藏，无法点赞');
  } else {
    const comment = await loadComment(env.DB, targetId, viewer.id);
    if (!comment) fail(404, '内容不存在或已被删除');
    if (comment.status === 'hidden' && viewer.role !== 'admin') fail(403, '内容已被隐藏，无法点赞');
  }

  const existing = await first<{ id: string }>(
    env.DB,
    `SELECT id FROM reactions
     WHERE user_id = ? AND target_type = ? AND target_id = ? AND kind = 'like'`,
    viewer.id,
    targetType,
    targetId,
  );
  let liked: boolean;
  if (existing) {
    await run(env.DB, 'DELETE FROM reactions WHERE id = ?', existing.id);
    liked = false;
  } else {
    await run(
      env.DB,
      `INSERT OR IGNORE INTO reactions (id, user_id, target_type, target_id, kind, created_at)
       VALUES (?, ?, ?, ?, 'like', ?)`,
      crypto.randomUUID(),
      viewer.id,
      targetType,
      targetId,
      new Date().toISOString(),
    );
    liked = true;
  }
  const countRow = await first<{ like_count: number }>(
    env.DB,
    `SELECT like_count FROM ${targetType === 'thread' ? 'threads' : 'comments'} WHERE id = ?`,
    targetId,
  );
  return json({ liked, count: Number(countRow?.like_count ?? 0) });
}

async function createReport(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const targetType: TargetType | null =
    body.targetType === 'thread' || body.targetType === 'comment' ? body.targetType : null;
  const targetId = readString(body, 'targetId');
  const reason = readString(body, 'reason').trim().slice(0, 40);
  const detail = readString(body, 'detail').trim().slice(0, 500);
  if (!targetType || !targetId) fail(400, '举报目标无效');
  if (!reason) fail(400, '请选择举报原因');

  const target =
    targetType === 'thread'
      ? await first<{ id: string }>(env.DB, 'SELECT id FROM threads WHERE id = ?', targetId)
      : await first<{ id: string }>(env.DB, 'SELECT id FROM comments WHERE id = ?', targetId);
  if (!target) fail(404, '举报的内容不存在或已被删除');
  try {
    await run(
      env.DB,
      `INSERT INTO reports (
        id, target_type, target_id, reporter_id, reason, detail, status, created_at, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, NULL)`,
      crypto.randomUUID(),
      targetType,
      targetId,
      viewer.id,
      reason,
      detail,
      new Date().toISOString(),
    );
  } catch (error) {
    if (/unique|constraint/i.test(String(error))) fail(409, '你已经举报过这条内容，我们正在处理');
    throw error;
  }
  return json({ ok: true }, 201);
}

async function adminOverview(env: Env, request: Request): Promise<Response> {
  const admin = await requireAdmin(env.DB, request);
  const reports = await listReportsData(env.DB);
  const hiddenThreadRows = await all<ThreadRow>(
    env.DB,
    `SELECT t.*, u.display_name AS author_name, u.role AS author_role,
      EXISTS(
        SELECT 1 FROM reactions r
        WHERE r.user_id = ? AND r.target_type = 'thread' AND r.target_id = t.id AND r.kind = 'like'
      ) AS liked_by_me
     FROM threads t JOIN users u ON u.id = t.user_id
     WHERE t.status = 'hidden'
     ORDER BY t.created_at DESC`,
    admin.id,
  );
  const hiddenCommentRows = await all<CommentRow>(
    env.DB,
    `SELECT c.*, u.display_name AS author_name, u.role AS author_role,
      t.title AS thread_title,
      EXISTS(
        SELECT 1 FROM reactions r
        WHERE r.user_id = ? AND r.target_type = 'comment' AND r.target_id = c.id AND r.kind = 'like'
      ) AS liked_by_me
     FROM comments c
     JOIN users u ON u.id = c.user_id
     JOIN threads t ON t.id = c.thread_id
     WHERE c.status = 'hidden'
     ORDER BY c.created_at DESC`,
    admin.id,
  );
  const overview: AdminOverview = {
    reports,
    hiddenThreads: hiddenThreadRows.map(mapThread),
    hiddenComments: hiddenCommentRows.map((row) => ({
      ...mapComment(row),
      threadTitle: row.thread_title ?? '已删除的帖子',
    })),
  };
  await ensureChaptersSchema(env.DB);
  const chapterCount = await first<{ n: number }>(
    env.DB,
    'SELECT COUNT(*) AS n FROM chapters',
  );
  overview.editedChapters = chapterCount?.n ?? 0;
  return json({ overview });
}

/* ------------------------------------------------------------------ */
/* 博客文章                                                             */
/* ------------------------------------------------------------------ */

async function loadPost(db: D1Database, id: string): Promise<PostRow | null> {
  return first<PostRow>(db, `${POST_SELECT} WHERE p.id = ?`, id);
}

let postsSchemaPromise: Promise<void> | null = null;

async function ensurePostsSchema(db: D1Database): Promise<void> {
  if (!postsSchemaPromise) {
    postsSchemaPromise = (async () => {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS posts (
            id TEXT PRIMARY KEY,
            author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title TEXT NOT NULL CHECK (length(title) BETWEEN 2 AND 140),
            summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 300),
            body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 40000),
            cover_image TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
            pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
            published_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
        )
        .run();
      await db
        .prepare('CREATE INDEX IF NOT EXISTS posts_status_idx ON posts (status, pinned DESC, published_at DESC)')
        .run();
      await db
        .prepare('CREATE INDEX IF NOT EXISTS posts_author_idx ON posts (author_id, updated_at DESC)')
        .run();
    })().catch((error) => {
      postsSchemaPromise = null;
      throw error;
    });
  }
  return postsSchemaPromise;
}

async function listPublishedPosts(db: D1Database, limit = 60): Promise<Post[]> {
  const rows = await all<PostRow>(
    db,
    `${POST_SELECT} WHERE p.status = 'published'
     ORDER BY p.pinned DESC, COALESCE(p.published_at, p.updated_at) DESC
     LIMIT ?`,
    limit,
  );
  return rows.map(mapPost);
}

async function createPost(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const admin = await requireAdmin(env.DB, request);
  const input = readPostInput(body) as PostInput;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const publishedAt = input.status === 'published' ? now : null;
  await run(
    env.DB,
    `INSERT INTO posts (
      id, author_id, title, summary, body, cover_image, tags, status, pinned,
      published_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    admin.id,
    input.title,
    input.summary ?? '',
    input.body,
    input.coverImage ?? '',
    JSON.stringify(input.tags ?? []),
    input.status ?? 'draft',
    input.pinned ? 1 : 0,
    publishedAt,
    now,
    now,
  );
  const row = await loadPost(env.DB, id);
  if (!row) fail(500, '保存文章失败，请稍后重试');
  return json({ post: mapPost(row) }, 201);
}

async function updatePost(env: Env, request: Request, id: string, body: JsonRecord): Promise<Response> {
  await requireAdmin(env.DB, request);
  const existing = await loadPost(env.DB, id);
  if (!existing) fail(404, '文章不存在或已被删除');
  const patch = readPostInput(body, true);
  const now = new Date().toISOString();
  const nextStatus = patch.status ?? existing.status;
  let publishedAt = existing.published_at;
  if (nextStatus === 'published' && !publishedAt) publishedAt = now;
  if (nextStatus === 'draft') publishedAt = null;
  await run(
    env.DB,
    `UPDATE posts SET
      title = ?, summary = ?, body = ?, cover_image = ?, tags = ?, status = ?, pinned = ?,
      published_at = ?, updated_at = ?
     WHERE id = ?`,
    patch.title ?? existing.title,
    patch.summary ?? existing.summary,
    patch.body ?? existing.body,
    patch.coverImage ?? existing.cover_image,
    JSON.stringify(patch.tags ?? parseTagColumn(existing.tags)),
    nextStatus,
    (patch.pinned ?? existing.pinned === 1) ? 1 : 0,
    publishedAt,
    now,
    id,
  );
  const row = await loadPost(env.DB, id);
  if (!row) fail(500, '更新文章失败，请稍后重试');
  return json({ post: mapPost(row) });
}

/* ------------------------------------------------------------------ */
/* 规则章节内容覆盖（博客式内容管理）                                    */
/* ------------------------------------------------------------------ */

interface ChapterOverrideRow {
  mode: string;
  slug: string;
  body: string;
  updated_by: string | null;
  updated_at: string | null;
}

let chaptersSchemaPromise: Promise<void> | null = null;

async function ensureChaptersSchema(db: D1Database): Promise<void> {
  if (!chaptersSchemaPromise) {
    chaptersSchemaPromise = (async () => {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS chapters (
            mode TEXT NOT NULL CHECK (mode IN ('11', 'futsal')),
            slug TEXT NOT NULL,
            body TEXT NOT NULL CHECK (length(body) >= 1),
            updated_by TEXT,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (mode, slug)
          )`,
        )
        .run();
    })().catch((error) => {
      chaptersSchemaPromise = null;
      throw error;
    });
  }
  return chaptersSchemaPromise;
}

async function listChapterOverrides(db: D1Database): Promise<ChapterOverrideRow[]> {
  await ensureChaptersSchema(db);
  const rows = await all<ChapterOverrideRow>(
    db,
    'SELECT mode, slug, body, updated_by, updated_at FROM chapters ORDER BY mode, slug',
  );
  return rows;
}

function serializeChapterOverride(row: ChapterOverrideRow) {
  return { mode: row.mode, slug: row.slug, body: row.body, updatedAt: row.updated_at ?? '' };
}

async function getChapterOverride(
  db: D1Database,
  mode: string,
  slug: string,
): Promise<ChapterOverrideRow | null> {
  await ensureChaptersSchema(db);
  const row = await first<ChapterOverrideRow>(
    db,
    'SELECT mode, slug, body, updated_by, updated_at FROM chapters WHERE mode = ? AND slug = ?',
    mode,
    slug,
  );
  return row ?? null;
}

async function saveChapterOverride(
  env: Env,
  request: Request,
  fixedMode?: string,
  fixedSlug?: string,
): Promise<Response> {
  const admin = await requireAdmin(env.DB, request);
  const body = await readBody(request);
  const mode = fixedMode ?? (typeof body.mode === 'string' ? body.mode : '');
  const slug = fixedSlug ?? (typeof body.slug === 'string' ? body.slug : '');
  const chapterBody = typeof body.body === 'string' ? body.body : '';
  if (!['11', 'futsal'].includes(mode) || !/^[a-z0-9-]+$/.test(slug)) {
    fail(400, '章节定位无效');
  }
  if (chapterBody.trim().length < 10) {
    fail(400, '章节正文不能为空');
  }
  const sectionMatches = [...chapterBody.matchAll(/^##\s+(.+?)\s*\{#([\w-]+)\}\s*$/gm)];
  if (sectionMatches.length === 0) {
    fail(400, '章节正文至少需要一个「## 标题 {#锚点}」形式的小节标题');
  }
  const sectionIds = new Set<string>();
  for (const match of sectionMatches) {
    if (sectionIds.has(match[2])) fail(400, `小节锚点重复：${match[2]}`);
    sectionIds.add(match[2]);
  }
  await ensureChaptersSchema(env.DB);
  await run(
    env.DB,
    `INSERT INTO chapters (mode, slug, body, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (mode, slug) DO UPDATE SET
       body = excluded.body, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    mode,
    slug,
    chapterBody,
    admin.id,
    new Date().toISOString(),
  );
  return json({ ok: true, mode, slug }, 201);
}

/* ------------------------------------------------------------------ */
/* 管理员：注册用户管理                                                  */
/* ------------------------------------------------------------------ */

async function adminUsers(env: Env, request: Request, url: URL): Promise<Response> {
  await requireAdmin(env.DB, request);
  const query = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const role = url.searchParams.get('role') ?? 'all';
  const inactiveOnly = url.searchParams.get('inactive') === '1';
  const inactiveDays = retentionDaysFromEnv(env);
  const cutoff = new Date(Date.now() - inactiveDays * 24 * 60 * 60 * 1000).toISOString();
  const rows = await all<AdminUserRow>(
    env.DB,
    `SELECT u.*,
      (SELECT COUNT(*) FROM notes n WHERE n.user_id = u.id) AS notes,
      (SELECT COUNT(*) FROM threads t WHERE t.user_id = u.id) AS threads,
      (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id) AS comments,
      (SELECT COUNT(*) FROM reports r WHERE r.reporter_id = u.id) AS reports_filed,
      (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id) AS posts
     FROM users u
     ORDER BY u.created_at DESC
     LIMIT 500`,
  );
  const users = rows
    .map((row) => ({
      id: row.id,
      username: usernameFromRow(row),
      displayName: row.display_name,
      role: row.role,
      bio: row.bio,
      avatarSeed: row.avatar_seed,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at ?? row.created_at,
      notes: Number(row.notes ?? 0),
      threads: Number(row.threads ?? 0),
      comments: Number(row.comments ?? 0),
      reportsFiled: Number(row.reports_filed ?? 0),
      posts: Number(row.posts ?? 0),
    }))
    .filter((user) => {
      if (role !== 'all' && user.role !== role) return false;
      if (inactiveOnly && (user.role === 'admin' || user.lastLoginAt > cutoff)) return false;
      if (!query) return true;
      return `${user.username} ${user.displayName}`.toLowerCase().includes(query);
    });

  const summaryRow = await first<Record<string, number>>(
    env.DB,
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE role = 'admin') AS admins,
      (SELECT COUNT(*) FROM posts) AS posts,
      (SELECT COUNT(*) FROM posts WHERE status = 'published') AS published_posts,
      (SELECT COUNT(*) FROM threads) AS threads,
      (SELECT COUNT(*) FROM threads WHERE status = 'hidden') AS hidden_threads,
      (SELECT COUNT(*) FROM comments) AS comments,
      (SELECT COUNT(*) FROM comments WHERE status = 'hidden') AS hidden_comments,
      (SELECT COUNT(*) FROM reports WHERE status = 'open') AS open_reports,
      (SELECT COUNT(*) FROM users
        WHERE role != 'admin' AND datetime(COALESCE(last_login_at, created_at)) <= datetime(?)) AS inactive_users`,
    cutoff,
  );

  return json({
    users,
    cutoff,
    inactiveDays,
    summary: {
      users: Number(summaryRow?.users ?? 0),
      admins: Number(summaryRow?.admins ?? 0),
      posts: Number(summaryRow?.posts ?? 0),
      publishedPosts: Number(summaryRow?.published_posts ?? 0),
      threads: Number(summaryRow?.threads ?? 0),
      hiddenThreads: Number(summaryRow?.hidden_threads ?? 0),
      comments: Number(summaryRow?.comments ?? 0),
      hiddenComments: Number(summaryRow?.hidden_comments ?? 0),
      openReports: Number(summaryRow?.open_reports ?? 0),
      inactiveUsers: Number(summaryRow?.inactive_users ?? 0),
    },
  });
}

async function adminDeleteUser(env: Env, request: Request, id: string): Promise<Response> {
  const admin = await requireAdmin(env.DB, request);
  if (id === admin.id) fail(400, '不能删除当前登录的管理员账号');
  const target = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', id);
  if (!target) return json({ ok: true, deleted: true });
  if (target.role === 'admin') fail(400, '管理员账号请在站点配置中调整，后台不提供删除');
  await deleteUserCompletely(env.DB, id);
  return json({ ok: true, deleted: true });
}

async function adminNotes(env: Env, request: Request, url: URL): Promise<Response> {
  await requireAdmin(env.DB, request);
  const query = (url.searchParams.get('q') ?? '').trim().toLowerCase();
  const visibility = url.searchParams.get('visibility') ?? 'all';
  const rows = await all<NoteRow>(
    env.DB,
    `${NOTE_SELECT}
     ORDER BY n.updated_at DESC
     LIMIT 300`,
  );
  const notes = rows
    .map(mapNote)
    .filter((note) => {
      if (visibility !== 'all' && note.visibility !== visibility) return false;
      if (!query) return true;
      return `${note.title} ${note.authorName} ${note.body}`.toLowerCase().includes(query);
    });
  return json({ notes });
}

async function adminNoteAction(env: Env, request: Request, method: string, id: string): Promise<Response> {
  await requireAdmin(env.DB, request);
  const row = await loadNote(env.DB, id);
  if (method === 'DELETE') {
    if (!row) return json({ ok: true });
    await run(env.DB, 'DELETE FROM notes WHERE id = ?', id);
    return json({ ok: true });
  }
  if (method === 'PATCH') {
    if (!row) fail(404, '笔记不存在或已被删除');
    const body = await readBody(request);
    const visibility = body.visibility === 'public' ? 'public' : body.visibility === 'private' ? 'private' : null;
    if (!visibility) fail(400, '笔记可见性无效');
    await run(
      env.DB,
      'UPDATE notes SET visibility = ?, updated_at = ? WHERE id = ?',
      visibility,
      new Date().toISOString(),
      id,
    );
    const updated = await loadNote(env.DB, id);
    if (!updated) fail(500, '保存笔记失败，请稍后重试');
    return json({ note: mapNote(updated) });
  }
  methodNotAllowed();
}

/* ------------------------------------------------------------------ */
/* 3D 战术演示场景                                                       */
/* ------------------------------------------------------------------ */

let tacticsSchemaPromise: Promise<void> | null = null;

async function ensureTacticsSchema(db: D1Database): Promise<void> {
  if (!tacticsSchemaPromise) {
    tacticsSchemaPromise = (async () => {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS tactic_scenarios (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
            mode TEXT NOT NULL CHECK (mode IN ('11', 'futsal')),
            data TEXT NOT NULL CHECK (length(data) BETWEEN 2 AND 200000),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
        )
        .run();
      await db
        .prepare('CREATE INDEX IF NOT EXISTS tactic_scenarios_user_idx ON tactic_scenarios (user_id, updated_at DESC)')
        .run();
    })().catch((error) => {
      tacticsSchemaPromise = null;
      throw error;
    });
  }
  return tacticsSchemaPromise;
}

function parseTacticScenarioInput(body: JsonRecord): { scenario: TacticScenario; data: string } {
  const raw = body.scenario ?? body;
  let scenario: TacticScenario;
  try {
    scenario = normalizeTacticScenario(raw, { strictActionCues: true });
  } catch (error) {
    fail(400, error instanceof Error ? error.message : '战术演示数据格式错误');
  }
  const data = JSON.stringify({ ...scenario, id: undefined, updatedAt: undefined });
  if (data.length > TACTIC_LIMITS.maxCloudDataLength) {
    fail(413, '战术演示数据过大，请减少对象或轨迹点后再保存');
  }
  return { scenario, data };
}

function mapTacticScenario(row: TacticScenarioRow): StoredTacticScenario {
  const parsed = JSON.parse(row.data) as unknown;
  const scenario = normalizeTacticScenario(parsed, { strictActionCues: true });
  return {
    ...scenario,
    id: row.id,
    title: row.title,
    mode: row.mode,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadTacticScenarioRow(db: D1Database, id: string): Promise<TacticScenarioRow | null> {
  return first<TacticScenarioRow>(db, 'SELECT * FROM tactic_scenarios WHERE id = ?', id);
}

async function listMyTacticScenarios(env: Env, request: Request): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const rows = await all<TacticScenarioRow>(
    env.DB,
    'SELECT * FROM tactic_scenarios WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100',
    viewer.id,
  );
  const scenarios: StoredTacticScenario[] = [];
  for (const row of rows) {
    try {
      scenarios.push(mapTacticScenario(row));
    } catch {
      continue;
    }
  }
  return json({ scenarios });
}

async function createTacticScenario(env: Env, request: Request, body: JsonRecord): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const { scenario, data } = parseTacticScenarioInput(body);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await run(
    env.DB,
    `INSERT INTO tactic_scenarios (id, user_id, title, mode, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    viewer.id,
    scenario.title,
    scenario.mode,
    data,
    now,
    now,
  );
  return json(
    {
      scenario: {
        ...scenario,
        id,
        createdAt: now,
        updatedAt: now,
      },
    },
    201,
  );
}

async function updateTacticScenario(
  env: Env,
  request: Request,
  id: string,
  body: JsonRecord,
): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const existing = await loadTacticScenarioRow(env.DB, id);
  if (!existing) fail(404, '战术演示不存在或已被删除');
  if (existing.user_id !== viewer.id) fail(403, '无权修改他人的战术演示');
  const { scenario, data } = parseTacticScenarioInput(body);
  const now = new Date().toISOString();
  await run(
    env.DB,
    `UPDATE tactic_scenarios
     SET title = ?, mode = ?, data = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
    scenario.title,
    scenario.mode,
    data,
    now,
    id,
    viewer.id,
  );
  return json({
    scenario: {
      ...scenario,
      id,
      createdAt: existing.created_at,
      updatedAt: now,
    },
  });
}

async function deleteTacticScenario(env: Env, request: Request, id: string): Promise<Response> {
  const viewer = await requireViewer(env.DB, request);
  const existing = await loadTacticScenarioRow(env.DB, id);
  if (!existing) return json({ ok: true });
  if (existing.user_id !== viewer.id && viewer.role !== 'admin') fail(403, '无权删除他人的战术演示');
  await run(env.DB, 'DELETE FROM tactic_scenarios WHERE id = ?', id);
  return json({ ok: true });
}

async function route(request: Request, env: Env): Promise<Response> {
  if (!env.DB) fail(503, '云端数据库尚未绑定，请稍后重试');
  retentionByDatabase.set(env.DB, retentionDaysFromEnv(env));
  await ensurePostsSchema(env.DB).catch(() => undefined);
  await ensureTacticsSchema(env.DB).catch(() => undefined);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  let parts: string[];
  try {
    parts = url.pathname
      .replace(/^\/api\/?/, '')
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
  } catch {
    fail(400, '请求路径格式错误');
  }
  const path = `/${parts.join('/')}`;
  const viewer = await currentViewer(env.DB, request);

  if (path === '/health' && method === 'GET') return json({ ok: true, database: true });
  if (path === '/account/retention' && method === 'GET') {
    return json({ inactiveDays: retentionDaysFromEnv(env) });
  }
  if (path === '/auth/me' && method === 'GET') {
    return json({ user: viewer ? publicUser(viewer) : null });
  }
  if (path === '/auth/register') {
    if (method !== 'POST') methodNotAllowed();
    return registerUser(env, request, await readBody(request));
  }
  if (path === '/auth/login') {
    if (method !== 'POST') methodNotAllowed();
    return loginUser(env, request, await readBody(request));
  }
  if (path === '/auth/admin/login') {
    if (method !== 'POST') methodNotAllowed();
    return adminLoginUser(env, request, await readBody(request));
  }
  if (path === '/auth/logout') {
    if (method !== 'POST') methodNotAllowed();
    return logoutUser(env, request);
  }
  if (path === '/profile') {
    if (method !== 'PATCH') methodNotAllowed();
    return updateProfile(env, request, await readBody(request));
  }
  if (path === '/account/delete') {
    if (method !== 'POST') methodNotAllowed();
    return deleteOwnAccount(env, request, await readBody(request));
  }
  if (path === '/cron/cleanup') {
    if (method !== 'POST') methodNotAllowed();
    const secret = String(request.headers.get('x-cleanup-secret') ?? '');
    const expected = String(env.ADMIN_PASSWORD ?? '');
    if (!expected || !constantTimeTextEqual(secret, expected)) fail(401, '清理凭据无效');
    const removed = await cleanupInactiveUsers(env.DB, { force: true, retentionDays: retentionDaysFromEnv(env) });
    return json({ ok: true, removed });
  }

  if (path === '/tactic-scenarios/mine' && method === 'GET') {
    return listMyTacticScenarios(env, request);
  }
  if (path === '/tactic-scenarios') {
    if (method !== 'POST') methodNotAllowed();
    return createTacticScenario(env, request, await readBody(request));
  }
  const tacticScenarioMatch = path.match(/^\/tactic-scenarios\/([^/]+)$/);
  if (tacticScenarioMatch) {
    const scenarioId = tacticScenarioMatch[1];
    if (method === 'GET') {
      const viewer = await requireViewer(env.DB, request);
      const row = await loadTacticScenarioRow(env.DB, scenarioId);
      if (!row) fail(404, '战术演示不存在或已被删除');
      if (row.user_id !== viewer.id && viewer.role !== 'admin') fail(403, '无权查看他人的战术演示');
      return json({ scenario: mapTacticScenario(row) });
    }
    if (method === 'PATCH') {
      return updateTacticScenario(env, request, scenarioId, await readBody(request));
    }
    if (method === 'DELETE') return deleteTacticScenario(env, request, scenarioId);
    methodNotAllowed();
  }

  if (path === '/notes/public' && method === 'GET') {
    const rows = await all<NoteRow>(
      env.DB,
      `${NOTE_SELECT} WHERE n.visibility = 'public' ORDER BY n.updated_at DESC LIMIT 100`,
    );
    return json({ notes: rows.map(mapNote) });
  }
  if (path === '/notes/mine' && method === 'GET') {
    const user = await requireViewer(env.DB, request);
    const rows = await all<NoteRow>(
      env.DB,
      `${NOTE_SELECT} WHERE n.user_id = ? ORDER BY n.updated_at DESC`,
      user.id,
    );
    return json({ notes: rows.map(mapNote) });
  }
  if (path === '/notes') {
    if (method !== 'POST') methodNotAllowed();
    return createNote(env, request, await readBody(request));
  }
  const noteMatch = path.match(/^\/notes\/([^/]+)$/);
  if (noteMatch) {
    const noteId = noteMatch[1];
    if (method === 'GET') {
      const row = await loadNote(env.DB, noteId);
      if (!row) return json({ note: null });
      if (row.visibility === 'private' && row.user_id !== viewer?.id) return json({ note: null });
      return json({ note: mapNote(row) });
    }
    if (method === 'PATCH') return updateNote(env, request, noteId, await readBody(request));
    if (method === 'DELETE') {
      const user = await requireViewer(env.DB, request);
      const row = await loadNote(env.DB, noteId);
      if (!row) return json({ ok: true });
      if (row.user_id !== user.id) fail(403, '无权删除他人的笔记');
      await run(env.DB, 'DELETE FROM notes WHERE id = ?', noteId);
      return json({ ok: true });
    }
    methodNotAllowed();
  }

  if (path === '/threads') {
    if (method === 'GET') {
      const threads = await listThreadsData(env.DB, viewer, url);
      return json({ threads });
    }
    if (method === 'POST') return createThread(env, request, await readBody(request));
    methodNotAllowed();
  }
  const threadCommentsMatch = path.match(/^\/threads\/([^/]+)\/comments$/);
  if (threadCommentsMatch) {
    const threadId = threadCommentsMatch[1];
    if (method === 'GET') {
      const thread = await loadThread(env.DB, threadId, viewer?.id ?? '');
      if (!thread || (thread.status === 'hidden' && viewer?.role !== 'admin')) return json({ comments: [] });
      const rows = await all<CommentRow>(
        env.DB,
        `SELECT c.*, u.display_name AS author_name, u.role AS author_role,
          EXISTS(
            SELECT 1 FROM reactions r
            WHERE r.user_id = ? AND r.target_type = 'comment' AND r.target_id = c.id AND r.kind = 'like'
          ) AS liked_by_me
         FROM comments c JOIN users u ON u.id = c.user_id
         WHERE c.thread_id = ? ${viewer?.role === 'admin' ? '' : "AND c.status = 'visible'"}
         ORDER BY c.created_at ASC
         LIMIT 500`,
        viewer?.id ?? '',
        threadId,
      );
      return json({ comments: rows.map(mapComment) });
    }
    if (method === 'POST') return createComment(env, request, threadId, await readBody(request));
    methodNotAllowed();
  }
  const threadStatusMatch = path.match(/^\/threads\/([^/]+)\/status$/);
  if (threadStatusMatch) {
    if (method !== 'PATCH') methodNotAllowed();
    await requireAdmin(env.DB, request);
    const status = parseStatus((await readBody(request)).status);
    const thread = await first<{ id: string }>(env.DB, 'SELECT id FROM threads WHERE id = ?', threadStatusMatch[1]);
    if (!thread) fail(404, '帖子不存在或已被删除');
    await run(env.DB, 'UPDATE threads SET status = ? WHERE id = ?', status, threadStatusMatch[1]);
    return json({ ok: true });
  }
  const threadMatch = path.match(/^\/threads\/([^/]+)$/);
  if (threadMatch) {
    const threadId = threadMatch[1];
    if (method === 'GET') {
      const row = await loadThread(env.DB, threadId, viewer?.id ?? '');
      if (!row || (row.status === 'hidden' && viewer?.role !== 'admin')) return json({ thread: null });
      return json({ thread: mapThread(row) });
    }
    if (method === 'PATCH') {
      await requireAdmin(env.DB, request);
      const row = await first<{ id: string }>(
        env.DB,
        'SELECT id FROM threads WHERE id = ?',
        threadId,
      );
      if (!row) fail(404, '帖子不存在或已被删除');
      const payload = await readBody(request);
      const title = payload.title === undefined ? null : validateTitle(readString(payload, 'title'), '帖子标题');
      const body = payload.body === undefined ? null : validateBody(readString(payload, 'body'), '帖子正文', 10000);
      const status = payload.status === undefined ? null : parseStatus(payload.status);
      await run(
        env.DB,
        `UPDATE threads
         SET title = COALESCE(?, title), body = COALESCE(?, body), status = COALESCE(?, status)
         WHERE id = ?`,
        title,
        body,
        status,
        threadId,
      );
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      const user = await requireViewer(env.DB, request);
      const row = await first<{ id: string; user_id: string }>(
        env.DB,
        'SELECT id, user_id FROM threads WHERE id = ?',
        threadId,
      );
      if (!row) return json({ ok: true });
      if (row.user_id !== user.id && user.role !== 'admin') fail(403, '无权删除他人的帖子');
      await run(
        env.DB,
        `DELETE FROM reactions
         WHERE (target_type = 'thread' AND target_id = ?)
            OR (target_type = 'comment' AND target_id IN (SELECT id FROM comments WHERE thread_id = ?))`,
        threadId,
        threadId,
      );
      await run(
        env.DB,
        `DELETE FROM reports
         WHERE (target_type = 'thread' AND target_id = ?)
            OR (target_type = 'comment' AND target_id IN (SELECT id FROM comments WHERE thread_id = ?))`,
        threadId,
        threadId,
      );
      await run(env.DB, 'DELETE FROM threads WHERE id = ?', threadId);
      return json({ ok: true });
    }
    methodNotAllowed();
  }

  const commentStatusMatch = path.match(/^\/comments\/([^/]+)\/status$/);
  if (commentStatusMatch) {
    if (method !== 'PATCH') methodNotAllowed();
    await requireAdmin(env.DB, request);
    const status = parseStatus((await readBody(request)).status);
    const comment = await first<{ id: string }>(
      env.DB,
      'SELECT id FROM comments WHERE id = ?',
      commentStatusMatch[1],
    );
    if (!comment) fail(404, '回复不存在或已被删除');
    await run(env.DB, 'UPDATE comments SET status = ? WHERE id = ?', status, commentStatusMatch[1]);
    return json({ ok: true });
  }
  const commentMatch = path.match(/^\/comments\/([^/]+)$/);
  if (commentMatch) {
    if (method === 'PATCH') {
      await requireAdmin(env.DB, request);
      const row = await first<{ id: string }>(
        env.DB,
        'SELECT id FROM comments WHERE id = ?',
        commentMatch[1],
      );
      if (!row) fail(404, '回复不存在或已被删除');
      const body = validateBody(readString(await readBody(request), 'body'), '回复正文', 2000);
      await run(env.DB, 'UPDATE comments SET body = ? WHERE id = ?', body, commentMatch[1]);
      return json({ ok: true });
    }
    if (method !== 'DELETE') methodNotAllowed();
    const user = await requireViewer(env.DB, request);
    const row = await first<{ id: string; user_id: string }>(
      env.DB,
      'SELECT id, user_id FROM comments WHERE id = ?',
      commentMatch[1],
    );
    if (!row) return json({ ok: true });
    if (row.user_id !== user.id && user.role !== 'admin') fail(403, '无权删除他人的回复');
    await run(
      env.DB,
      `DELETE FROM reactions WHERE target_type = 'comment' AND target_id = ?`,
      commentMatch[1],
    );
    await run(
      env.DB,
      `DELETE FROM reports WHERE target_type = 'comment' AND target_id = ?`,
      commentMatch[1],
    );
    await run(env.DB, 'DELETE FROM comments WHERE id = ?', commentMatch[1]);
    return json({ ok: true });
  }

  if (path === '/reactions/toggle') {
    if (method !== 'POST') methodNotAllowed();
    return toggleLike(env, request, await readBody(request));
  }
  if (path === '/reports') {
    if (method !== 'POST') methodNotAllowed();
    return createReport(env, request, await readBody(request));
  }
  const reportMatch = path.match(/^\/reports\/([^/]+)$/);
  if (reportMatch) {
    if (method !== 'PATCH') methodNotAllowed();
    await requireAdmin(env.DB, request);
    const statusValue = (await readBody(request)).status;
    if (typeof statusValue !== 'string' || !REPORT_STATUSES.has(statusValue as ReportStatus)) {
      fail(400, '举报处理状态无效');
    }
    const row = await first<{ id: string }>(env.DB, 'SELECT id FROM reports WHERE id = ?', reportMatch[1]);
    if (!row) fail(404, '举报记录不存在');
    await run(
      env.DB,
      'UPDATE reports SET status = ?, resolved_at = ? WHERE id = ?',
      statusValue,
      new Date().toISOString(),
      reportMatch[1],
    );
    return json({ ok: true });
  }
  if (path === '/admin/overview') {
    if (method !== 'GET') methodNotAllowed();
    return adminOverview(env, request);
  }
  if (path === '/posts' && method === 'GET') {
    return json({ posts: await listPublishedPosts(env.DB) });
  }
  const publicPostMatch = path.match(/^\/posts\/([^/]+)$/);
  if (publicPostMatch && method === 'GET') {
    const row = await loadPost(env.DB, publicPostMatch[1]);
    if (!row || row.status !== 'published') return json({ post: null });
    return json({ post: mapPost(row) });
  }
  if (path === '/admin/posts') {
    if (method === 'GET') {
      await requireAdmin(env.DB, request);
      const rows = await all<PostRow>(
        env.DB,
        `${POST_SELECT} ORDER BY p.pinned DESC, p.updated_at DESC LIMIT 200`,
      );
      return json({ posts: rows.map(mapPost) });
    }
    if (method !== 'POST') methodNotAllowed();
    return createPost(env, request, await readBody(request));
  }
  const adminPostMatch = path.match(/^\/admin\/posts\/([^/]+)$/);
  if (adminPostMatch) {
    const postId = adminPostMatch[1];
    if (method === 'PATCH') return updatePost(env, request, postId, await readBody(request));
    if (method === 'DELETE') {
      await requireAdmin(env.DB, request);
      await run(env.DB, 'DELETE FROM posts WHERE id = ?', postId);
      return json({ ok: true });
    }
    if (method === 'GET') {
      await requireAdmin(env.DB, request);
      const row = await loadPost(env.DB, postId);
      return json({ post: row ? mapPost(row) : null });
    }
    methodNotAllowed();
  }
  if (path === '/admin/users' && method === 'GET') {
    return adminUsers(env, request, url);
  }
  const adminUserMatch = path.match(/^\/admin\/users\/([^/]+)$/);
  if (adminUserMatch) {
    if (method !== 'DELETE') methodNotAllowed();
    return adminDeleteUser(env, request, adminUserMatch[1]);
  }
  if (path === '/admin/notes' && method === 'GET') {
    return adminNotes(env, request, url);
  }
  const adminNoteMatch = path.match(/^\/admin\/notes\/([^/]+)$/);
  if (adminNoteMatch) {
    return adminNoteAction(env, request, method, adminNoteMatch[1]);
  }

  if (path === '/chapters' && method === 'GET') {
    return json({ chapters: (await listChapterOverrides(env.DB)).map(serializeChapterOverride) });
  }
  const publicChapterMatch = path.match(/^\/chapters\/(11|futsal)\/([^/]+)$/);
  if (publicChapterMatch && method === 'GET') {
    const row = await getChapterOverride(env.DB, publicChapterMatch[1], publicChapterMatch[2]);
    return json({ chapter: row ? serializeChapterOverride(row) : null });
  }
  const chapterAdminMatch = path.match(/^\/admin\/chapters$/);
  if (chapterAdminMatch) {
    if (method === 'GET') {
      await requireAdmin(env.DB, request);
      return json({ chapters: (await listChapterOverrides(env.DB)).map(serializeChapterOverride) });
    }
    if (method !== 'POST') methodNotAllowed();
    return saveChapterOverride(env, request);
  }
  const chapterAdminIdMatch = path.match(/^\/admin\/chapters\/(11|futsal)\/([^/]+)$/);
  if (chapterAdminIdMatch) {
    if (method === 'PATCH') return saveChapterOverride(env, request, chapterAdminIdMatch[1], chapterAdminIdMatch[2]);
    if (method === 'DELETE') {
      await requireAdmin(env.DB, request);
      await run(
        env.DB,
        'DELETE FROM chapters WHERE mode = ? AND slug = ?',
        chapterAdminIdMatch[1],
        chapterAdminIdMatch[2],
      );
      return json({ ok: true });
    }
    methodNotAllowed();
  }

  const profileMatch = path.match(/^\/profiles\/([^/]+)$/);
  if (profileMatch) {
    if (method !== 'GET') methodNotAllowed();
    const profile = await profileData(env.DB, profileMatch[1], viewer);
    return json({ profile });
  }

  fail(404, '接口不存在');
}

export async function onRequest(context: PagesContext): Promise<Response> {
  try {
    const response = await route(context.request, context.env);
    const cleanup = runCleanupIfDue(context.env, context.request).catch(() => undefined);
    if (context.waitUntil) context.waitUntil(cleanup);
    else await cleanup;
    return response;
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    const message = error instanceof Error ? error.message : String(error);
    if (/no such table/i.test(message)) {
      return json({ error: '云端数据库尚未初始化，请先执行数据库迁移' }, 503);
    }
    if (/unique constraint/i.test(message)) return json({ error: '请勿重复提交' }, 409);
    if (/foreign key constraint/i.test(message)) return json({ error: '关联数据不存在或已被删除' }, 409);
    return json({ error: '服务器暂时无法处理请求，请稍后重试' }, 500);
  }
}
