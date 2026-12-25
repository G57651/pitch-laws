import type {
  AdminOverview,
  AuthUser,
  Comment,
  ContentStatus,
  Note,
  NoteInput,
  ProfileData,
  Report,
  ReportStatus,
  TargetType,
  Thread,
  ThreadFilter,
  ThreadInput,
} from './types';

const configuredBase = (import.meta.env.PUBLIC_API_BASE ?? '/api').trim();
const API_BASE = (configuredBase || '/api').replace(/\/+$/, '');

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      credentials: 'include',
      cache: 'no-store',
    });
  } catch {
    throw new Error('网络连接失败，请检查网络后重试');
  }

  let payload: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload
        ? String((payload as { error?: unknown }).error ?? '')
        : '';
    throw new Error(
      message ||
        (response.status >= 500 ? '服务器暂时无法处理请求，请稍后重试' : '操作失败，请稍后重试'),
    );
  }
  return payload as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

export async function getSession(): Promise<AuthUser | null> {
  const data = await request<{ user: AuthUser | null }>('/auth/me');
  return data.user;
}

export async function signUp(
  username: string,
  password: string,
): Promise<AuthUser | null> {
  const data = await post<{ user: AuthUser | null }>('/auth/register', { username, password });
  return data.user;
}

export async function signIn(username: string, password: string): Promise<AuthUser> {
  const data = await post<{ user: AuthUser }>('/auth/login', { username, password });
  return data.user;
}

export async function adminSignIn(username: string, password: string): Promise<AuthUser> {
  const data = await post<{ user: AuthUser }>('/auth/admin/login', { username, password });
  return data.user;
}

export async function signOut(): Promise<void> {
  await post<{ ok: true }>('/auth/logout', {});
}

export async function deleteAccount(input: {
  confirmation: string;
  password?: string;
}): Promise<void> {
  await post<{ ok: true }>('/account/delete', input);
}

export async function updateProfile(patch: { displayName?: string; bio?: string }): Promise<AuthUser> {
  const data = await request<{ user: AuthUser }>('/profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.user;
}

export async function listPublicNotes(): Promise<Note[]> {
  const data = await request<{ notes: Note[] }>('/notes/public');
  return data.notes;
}

export async function listMyNotes(): Promise<Note[]> {
  const data = await request<{ notes: Note[] }>('/notes/mine');
  return data.notes;
}

export async function getNote(id: string): Promise<Note | null> {
  const data = await request<{ note: Note | null }>(`/notes/${encodeURIComponent(id)}`);
  return data.note;
}

export async function createNote(input: NoteInput): Promise<Note> {
  const data = await post<{ note: Note }>('/notes', input);
  return data.note;
}

export async function updateNote(id: string, patch: Partial<NoteInput>): Promise<Note> {
  const data = await request<{ note: Note }>(`/notes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.note;
}

export async function deleteNote(id: string): Promise<void> {
  await request<{ ok: true }>(`/notes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listThreads(filter: ThreadFilter = {}): Promise<Thread[]> {
  const params = new URLSearchParams();
  if (filter.lawMode !== undefined) params.set('mode', filter.lawMode ?? 'general');
  if (filter.chapterSlug) params.set('chapter', filter.chapterSlug);
  if (filter.tag) params.set('tag', filter.tag);
  if (filter.userId) params.set('userId', filter.userId);
  if (filter.sort) params.set('sort', filter.sort);
  if (filter.includeHidden) params.set('includeHidden', '1');
  const query = params.toString();
  const data = await request<{ threads: Thread[] }>(`/threads${query ? `?${query}` : ''}`);
  return data.threads;
}

export async function getThread(id: string): Promise<Thread | null> {
  const data = await request<{ thread: Thread | null }>(`/threads/${encodeURIComponent(id)}`);
  return data.thread;
}

export async function createThread(input: ThreadInput): Promise<Thread> {
  const data = await post<{ thread: Thread }>('/threads', input);
  return data.thread;
}

export async function deleteThread(id: string): Promise<void> {
  await request<{ ok: true }>(`/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function setThreadStatus(id: string, status: ContentStatus): Promise<void> {
  await request<{ ok: true }>(`/threads/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function listComments(threadId: string): Promise<Comment[]> {
  const data = await request<{ comments: Comment[] }>(
    `/threads/${encodeURIComponent(threadId)}/comments`,
  );
  return data.comments;
}

export async function createComment(threadId: string, body: string): Promise<Comment> {
  const data = await post<{ comment: Comment }>(
    `/threads/${encodeURIComponent(threadId)}/comments`,
    { body },
  );
  return data.comment;
}

export async function deleteComment(id: string): Promise<void> {
  await request<{ ok: true }>(`/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function setCommentStatus(id: string, status: ContentStatus): Promise<void> {
  await request<{ ok: true }>(`/comments/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function toggleLike(
  targetType: TargetType,
  targetId: string,
): Promise<{ liked: boolean; count: number }> {
  return post<{ liked: boolean; count: number }>('/reactions/toggle', { targetType, targetId });
}

export async function createReport(input: {
  targetType: TargetType;
  targetId: string;
  reason: string;
  detail?: string;
}): Promise<void> {
  await post<{ ok: true }>('/reports', input);
}

export async function listReports(): Promise<Report[]> {
  const data = await request<{ overview: AdminOverview }>('/admin/overview');
  return data.overview.reports;
}

export async function resolveReport(id: string, status: Exclude<ReportStatus, 'open'>): Promise<void> {
  await request<{ ok: true }>(`/reports/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const data = await request<{ overview: AdminOverview }>('/admin/overview');
  return data.overview;
}

export async function getProfile(id: string): Promise<ProfileData | null> {
  const data = await request<{ profile: ProfileData | null }>(
    `/profiles/${encodeURIComponent(id)}`,
  );
  return data.profile;
}
