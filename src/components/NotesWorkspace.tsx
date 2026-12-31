import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Clock,
  Download,
  Eye,
  FileText,
  Globe,
  Lock,
  PenLine,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import { BackendBadge, DemoStrip, EmptyState, MarkdownView, Spinner } from './ui';
import type { LawMode, ModeChapters, Note, NoteInput, Visibility } from '@/lib/types';
import {
  createNote,
  deleteNote,
  listMyNotes,
  listPublicNotes,
  updateNote,
} from '@/lib/backend';
import {
  chapterHref,
  chapterLabel,
  findChapter,
  findSectionTitle,
  guessLawMode,
} from '@/lib/chapters';
import { errorMessage, excerpt, parseTags, timeAgo } from '@/lib/format';
import { clearNoteDraft, loadNoteDraft, saveNoteDraft } from '@/lib/note-draft';
import { flushNoteEditorBeforeLeaving } from '@/lib/note-exit';

interface DraftState {
  title: string;
  body: string;
  visibility: Visibility;
  tagsInput: string;
  lawMode: '' | LawMode;
  chapterSlug: string;
  sectionId: string;
}

const EMPTY_DRAFT: DraftState = {
  title: '',
  body: '',
  visibility: 'private',
  tagsInput: '',
  lawMode: '',
  chapterSlug: '',
  sectionId: '',
};

interface Notice {
  type: 'success' | 'error' | 'info';
  text: string;
}

type SaveState = 'idle' | 'unsaved' | 'saving' | 'saved' | 'error';

function replaceUrl(url: string) {
  window.history.replaceState(null, '', url);
}

function noteToDraft(note: Note): DraftState {
  return {
    title: note.title,
    body: note.body,
    visibility: note.visibility,
    tagsInput: note.tags.join(', '),
    lawMode: note.lawMode ?? '',
    chapterSlug: note.chapterSlug ?? '',
    sectionId: note.sectionId ?? '',
  };
}

function draftToInput(draft: DraftState): NoteInput {
  return {
    title: draft.title,
    body: draft.body,
    visibility: draft.visibility,
    tags: parseTags(draft.tagsInput),
    lawMode: draft.lawMode || null,
    chapterSlug: draft.lawMode && draft.chapterSlug ? draft.chapterSlug : null,
    sectionId: draft.lawMode && draft.chapterSlug && draft.sectionId ? draft.sectionId : null,
  };
}

function exportMarkdown(title: string, body: string) {
  const blob = new Blob([`# ${title || '未命名笔记'}\n\n${body}\n`], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(title || '笔记').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function NotesInner({ modes }: { modes: ModeChapters[] }) {
  const { user, loading: authLoading } = useAuth();

  const [tab, setTab] = useState<'mine' | 'public'>('mine');
  const [myNotes, setMyNotes] = useState<Note[]>([]);
  const [publicNotes, setPublicNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loadNotice, setLoadNotice] = useState('');

  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | LawMode>('all');

  const [readerNote, setReaderNote] = useState<Note | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
  const [previewMode, setPreviewMode] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<{ draft: DraftState; savedAt: string } | null>(null);
  const [loginHref, setLoginHref] = useState('/login');

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const editingIdRef = useRef(editingId);
  editingIdRef.current = editingId;
  const lastSavedRef = useRef('');
  const initialHandled = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const aliveRef = useRef(true);
  const savedNoteRef = useRef<Note | null>(null);
  const myNotesRef = useRef<Note[]>(myNotes);
  myNotesRef.current = myNotes;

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

  /* ---------- 加载数据 ---------- */
  useEffect(() => {
    if (authLoading) return;
    let alive = true;
    setLoading(true);
    setLoadError('');
    const run = async () => {
      try {
        const pub = await listPublicNotes();
        let mine: Note[] = [];
        if (user) mine = await listMyNotes();
        if (!alive) return;
        setPublicNotes(pub);
        setMyNotes(mine);
      } catch (err) {
        if (alive) setLoadError(errorMessage(err, '加载笔记失败，请稍后重试'));
      } finally {
        if (alive) setLoading(false);
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [user, authLoading, reloadKey]);

  /* ---------- 本地草稿检测 ---------- */
  useEffect(() => {
    if (authLoading || loading) return;
    if (!user) {
      setPendingDraft(null);
      return;
    }
    const parsed = loadNoteDraft<DraftState>(window.localStorage, user.id);
    if (parsed && (parsed.draft.title?.trim() || parsed.draft.body?.trim())) {
      setPendingDraft({ draft: { ...EMPTY_DRAFT, ...parsed.draft }, savedAt: parsed.savedAt });
    } else {
      setPendingDraft(null);
    }
  }, [authLoading, loading, user]);

  /* ---------- 保存（已存在笔记的自动保存） ---------- */
  const saveExisting = useCallback(async (): Promise<boolean> => {
    const id = editingIdRef.current;
    if (!id) return true;
    const current = draftRef.current;
    const snapshot = JSON.stringify(current);
    if (snapshot === lastSavedRef.current) {
      setSaveState('saved');
      return true;
    }
    if (current.title.trim().length < 2) {
      setSaveError('标题至少需要 2 个字才能保存');
      setSaveState('unsaved');
      return false;
    }
    if (!current.body.trim()) {
      setSaveError('正文不能为空');
      setSaveState('unsaved');
      return false;
    }
    setSaveError('');
    setSaveState('saving');
    try {
      const saved = await updateNote(id, draftToInput(current));
      if (!aliveRef.current) return true;
      lastSavedRef.current = snapshot;
      savedNoteRef.current = saved;
      setMyNotes((prev) => {
        const next = prev.map((item) => (item.id === saved.id ? saved : item));
        if (!next.some((item) => item.id === saved.id)) next.unshift(saved);
        return next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
      setPublicNotes((prev) => {
        if (saved.visibility === 'public') {
          const exists = prev.some((item) => item.id === saved.id);
          const next = exists ? prev.map((item) => (item.id === saved.id ? saved : item)) : [saved, ...prev];
          return next.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        }
        return prev.filter((item) => item.id !== saved.id);
      });
      setReaderNote((prev) => (prev && prev.id === saved.id ? saved : prev));
      if (JSON.stringify(draftRef.current) === snapshot) {
        setSaveState('saved');
      } else {
        setSaveState('unsaved');
      }
      return true;
    } catch (err) {
      if (!aliveRef.current) return false;
      setSaveError(errorMessage(err, '保存失败，请稍后重试'));
      setSaveState('error');
      return false;
    }
  }, []);

  useEffect(() => {
    if (!editorOpen || !editingId || saveState !== 'unsaved') return;
    const timer = window.setTimeout(() => {
      void saveExisting();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [draft, editorOpen, editingId, saveState, saveExisting]);

  /* ---------- 新笔记本地草稿 ---------- */
  useEffect(() => {
    if (!user || !editorOpen || editingId) return;
    const timer = window.setTimeout(() => {
      try {
        if (draft.title.trim() || draft.body.trim()) {
          saveNoteDraft(window.localStorage, user.id, { draft, savedAt: new Date().toISOString() });
        } else {
          clearNoteDraft(window.localStorage, user.id);
        }
      } catch {
        /* 存储已满或不可用，忽略 */
      }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [draft, editorOpen, editingId, user]);

  /* ---------- URL 参数处理 ---------- */
  useEffect(() => {
    if (loading || authLoading || initialHandled.current) return;
    initialHandled.current = true;
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'public') setTab('public');

    const id = params.get('id');
    if (id) {
      const found = [...myNotes, ...publicNotes].find((item) => item.id === id);
      if (found) {
        if (params.get('edit') === '1' && user && found.userId === user.id) {
          setEditorOpen(true);
          setEditingId(found.id);
          const nextDraft = noteToDraft(found);
          setDraft(nextDraft);
          lastSavedRef.current = JSON.stringify(nextDraft);
          setSaveState('saved');
          setReaderNote(null);
          replaceUrl(`/notes?id=${encodeURIComponent(found.id)}&edit=1`);
        } else {
          setReaderNote(found);
          setEditorOpen(false);
          replaceUrl(`/notes?id=${encodeURIComponent(found.id)}`);
        }
      } else {
        setLoadNotice('这条笔记不存在、已被删除，或者你没有查看权限。');
        replaceUrl('/notes');
      }
      return;
    }

    const law = guessLawMode(params.get('law'));
    const chapterSlug = params.get('chapter');
    const sectionId = params.get('section') ?? '';
    const chapter = law ? findChapter(modes, law, chapterSlug) : null;
    if ((chapter || params.get('new') === '1') && user) {
      const sectionTitle = chapter && sectionId ? findSectionTitle(modes, law, chapter.slug, sectionId) : null;
      startNewNote({
        lawMode: chapter && law ? law : '',
        chapterSlug: chapter ? chapter.slug : '',
        sectionId: chapter && sectionTitle ? sectionId : '',
        title: chapter ? (sectionTitle ? `${chapter.title} · ${sectionTitle}` : chapter.title) : '',
        body: chapter ? `## ${sectionTitle ?? chapter.title}\n\n` : '',
        tagsInput: chapter ? chapter.tags.slice(0, 2).join(', ') : '',
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, authLoading, user, myNotes, publicNotes]);

  /* ---------- 打开 / 关闭 ---------- */
  const scrollToPanel = () => {
    if (typeof window === 'undefined') return;
    if (window.matchMedia('(max-width: 1023px)').matches) {
      window.setTimeout(() => {
        const top = (panelRef.current?.getBoundingClientRect().top ?? 0) + window.scrollY - 80;
        window.scrollTo({ top: Math.max(top, 0), behavior: 'smooth' });
      }, 40);
    }
  };

  const persistNewDraftNow = () => {
    if (!user) return;
    const current = draftRef.current;
    const savedAt = new Date().toISOString();
    try {
      if (current.title.trim() || current.body.trim()) {
        saveNoteDraft(window.localStorage, user.id, { draft: current, savedAt });
        setPendingDraft({ draft: current, savedAt });
      }
    } catch {
      /* 存储已满或不可用，忽略 */
    }
  };

  const flushEditorBeforeLeaving = () =>
    flushNoteEditorBeforeLeaving({
      editingId: editingIdRef.current,
      hasUnsavedChanges: editingIdRef.current
        ? JSON.stringify(draftRef.current) !== lastSavedRef.current
        : Boolean(draftRef.current.title.trim() || draftRef.current.body.trim()),
      saveExisting,
      persistNewDraft: persistNewDraftNow,
    });

  const startNewNote = async (prefill?: Partial<DraftState>) => {
    if (editorOpen && !(await flushEditorBeforeLeaving())) return;
    setLoadNotice('');
    setReaderNote(null);
    setEditingId(null);
    savedNoteRef.current = null;
    setEditorOpen(true);
    setPreviewMode(false);
    setSaveError('');
    setConfirmDelete(false);
    const nextDraft: DraftState = { ...EMPTY_DRAFT, ...prefill };
    setDraft(nextDraft);
    lastSavedRef.current = JSON.stringify(nextDraft);
    setSaveState('idle');
    if (prefill) {
      try {
        if (user) clearNoteDraft(window.localStorage, user.id);
      } catch {
        /* ignore */
      }
      setPendingDraft(null);
    }
    replaceUrl('/notes?new=1');
    scrollToPanel();
  };

  const openReader = async (note: Note, syncUrl = true) => {
    let target = note;
    if (editorOpen) {
      if (!(await flushEditorBeforeLeaving())) return;
      if (savedNoteRef.current?.id === target.id) target = savedNoteRef.current;
    }
    setLoadNotice('');
    setEditorOpen(false);
    setEditingId(null);
    setReaderNote(target);
    setConfirmDelete(false);
    if (syncUrl) replaceUrl(`/notes?id=${encodeURIComponent(target.id)}`);
    scrollToPanel();
  };

  const openEditor = (note: Note) => {
    setLoadNotice('');
    setReaderNote(null);
    savedNoteRef.current = null;
    setEditingId(note.id);
    setEditorOpen(true);
    setPreviewMode(false);
    setConfirmDelete(false);
    setSaveError('');
    const nextDraft = noteToDraft(note);
    setDraft(nextDraft);
    lastSavedRef.current = JSON.stringify(nextDraft);
    setSaveState('saved');
    replaceUrl(`/notes?id=${encodeURIComponent(note.id)}&edit=1`);
    scrollToPanel();
  };

  const closePanel = async () => {
    if (editorOpen && !(await flushEditorBeforeLeaving())) return;
    if (editorOpen && editingId) {
      const latest =
        (savedNoteRef.current?.id === editingId ? savedNoteRef.current : null) ??
        myNotesRef.current.find((item) => item.id === editingId) ??
        readerNote;
      setEditorOpen(false);
      setEditingId(null);
      if (latest) {
        setReaderNote(latest);
        replaceUrl(`/notes?id=${encodeURIComponent(latest.id)}`);
      } else {
        setReaderNote(null);
        replaceUrl('/notes');
      }
      return;
    }
    setEditorOpen(false);
    setEditingId(null);
    setReaderNote(null);
    replaceUrl('/notes');
  };

  const updateDraft = (patch: Partial<DraftState>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    if (editingId) {
      setSaveState('unsaved');
      setSaveError('');
    }
  };

  /* ---------- 新建保存 ---------- */
  const handleCreate = async () => {
    const current = draftRef.current;
    if (current.title.trim().length < 2) {
      setSaveError('请先填写标题（至少 2 个字）');
      return;
    }
    if (!current.body.trim()) {
      setSaveError('请先写一点正文内容');
      return;
    }
    setBusy(true);
    setSaveError('');
    setSaveState('saving');
    try {
      const created = await createNote(draftToInput(current));
      if (!aliveRef.current) return;
      setMyNotes((prev) => [created, ...prev].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      if (created.visibility === 'public') {
        setPublicNotes((prev) => [created, ...prev].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      }
      try {
        if (user) clearNoteDraft(window.localStorage, user.id);
      } catch {
        /* ignore */
      }
      setPendingDraft(null);
      const nextDraft = noteToDraft(created);
      setEditingId(created.id);
      setDraft(nextDraft);
      lastSavedRef.current = JSON.stringify(nextDraft);
      setSaveState('saved');
      setTab('mine');
      replaceUrl(`/notes?id=${encodeURIComponent(created.id)}&edit=1`);
      setNotice({ type: 'success', text: '笔记已保存' });
    } catch (err) {
      if (!aliveRef.current) return;
      setSaveError(errorMessage(err, '保存失败，请稍后重试'));
      setSaveState('error');
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const handleManualSave = async () => {
    if (editingId) await saveExisting();
    else await handleCreate();
  };

  /* ---------- 删除 ---------- */
  const handleDelete = async (note: Note) => {
    setBusy(true);
    try {
      await deleteNote(note.id);
      setMyNotes((prev) => prev.filter((item) => item.id !== note.id));
      setPublicNotes((prev) => prev.filter((item) => item.id !== note.id));
      setReaderNote(null);
      setEditorOpen(false);
      setEditingId(null);
      setConfirmDelete(false);
      replaceUrl('/notes');
      setNotice({ type: 'success', text: '笔记已删除' });
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '删除失败，请稍后重试') });
    } finally {
      setBusy(false);
    }
  };

  /* ---------- 复制公开笔记 ---------- */
  const handleCopy = async (note: Note) => {
    if (!user) return;
    setBusy(true);
    try {
      const created = await createNote({
        title: `${note.title}（副本）`.slice(0, 110),
        body: note.body,
        visibility: 'private',
        tags: note.tags,
        lawMode: note.lawMode,
        chapterSlug: note.chapterSlug,
        sectionId: note.sectionId,
      });
      setMyNotes((prev) => [created, ...prev].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      setTab('mine');
      openEditor(created);
      setNotice({ type: 'success', text: '已收藏为你的私人笔记副本，可继续编辑' });
    } catch (err) {
      setNotice({ type: 'error', text: errorMessage(err, '收藏失败，请稍后重试') });
    } finally {
      setBusy(false);
    }
  };

  /* ---------- 当前列表 ---------- */
  const listSource = tab === 'mine' && user ? myNotes : publicNotes;

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    return listSource.filter((note) => {
      if (filterMode !== 'all' && note.lawMode !== filterMode) return false;
      if (!keyword) return true;
      const haystack = `${note.title} ${note.body} ${note.tags.join(' ')} ${note.authorName}`.toLowerCase();
      return keyword.split(/\s+/).every((term) => haystack.includes(term));
    });
  }, [listSource, search, filterMode]);

  const chapterOptions = (mode: '' | LawMode) => (mode ? modes.find((m) => m.mode === mode)?.chapters ?? [] : []);
  const sections = useMemo(() => {
    if (!draft.lawMode || !draft.chapterSlug) return [];
    return findChapter(modes, draft.lawMode, draft.chapterSlug)?.sections ?? [];
  }, [modes, draft.lawMode, draft.chapterSlug]);

  const panelActive = editorOpen || readerNote !== null;
  const currentListTab = user ? tab : 'public';

  const saveStatusText = () => {
    if (!editorOpen) return '';
    if (!editingId) {
      if (busy) return '保存中…';
      return '草稿会自动保存在本机浏览器';
    }
    if (saveState === 'saving') return '保存中…';
    if (saveState === 'saved') return '已自动保存';
    if (saveState === 'unsaved') return '有未保存修改';
    if (saveState === 'error') return '保存失败';
    return '';
  };

  return (
    <div className="shell py-8 sm:py-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow text-grass">Study Notes</p>
          <h1 className="cn-title mt-2 text-[28px] text-ink sm:text-[34px]">学习笔记</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">
            把规则读成自己的话：每一条笔记都可以关联到具体赛制、章节与小节，支持 Markdown、自动保存、导出为 .md，也可以选择公开分享给其他学习者。
          </p>
        </div>
        <BackendBadge />
      </div>

      <DemoStrip className="mt-5" />

      {authLoading ? (
        <div className="mt-8">
          <Spinner label="正在读取登录状态…" />
        </div>
      ) : (
        <>
          {!user && (
            <div className="card mt-6 flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-mist text-forest">
                  <PenLine size={20} aria-hidden="true" />
                </span>
                <div>
                  <h2 className="text-[16px] font-bold text-ink">登录后开始写学习笔记</h2>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
                    登录后可以创建私有或公开笔记、关联规则章节并自动保存。未登录也可以先浏览下面的公开笔记广场。
                  </p>
                </div>
              </div>
              <a href={loginHref} className="btn btn-primary shrink-0">
                登录 / 注册
                <ArrowRight size={15} />
              </a>
            </div>
          )}

          {loadError && (
            <div className="notice notice-error mt-6 items-center justify-between" role="alert">
              <span>{loadError}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => setReloadKey((k) => k + 1)}>
                重试
              </button>
            </div>
          )}

          {loadNotice && (
            <div className="notice notice-warn mt-6" role="status">
              {loadNotice}
            </div>
          )}

          {notice && (
            <div
              className={`notice mt-6 ${notice.type === 'success' ? 'notice-success' : notice.type === 'error' ? 'notice-error' : 'notice-info'}`}
              role="status"
            >
              {notice.text}
            </div>
          )}

          {user && pendingDraft && !panelActive && (
            <div className="notice notice-info mt-6 flex-wrap items-center justify-between gap-3">
              <span>
                检测到上次未保存的新笔记草稿（{timeAgo(pendingDraft.savedAt) || '刚刚'}）：
                <strong className="font-semibold">{pendingDraft.draft.title.trim() || '未命名草稿'}</strong>
              </span>
              <span className="flex gap-2">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => startNewNote(pendingDraft.draft)}>
                  继续编辑
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => {
                    try {
                      if (user) clearNoteDraft(window.localStorage, user.id);
                    } catch {
                      /* ignore */
                    }
                    setPendingDraft(null);
                  }}
                >
                  丢弃
                </button>
              </span>
            </div>
          )}

          {/* 工具条 */}
          <div className="mt-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {user ? (
                <div className="flex rounded-full border border-line bg-white p-1" role="tablist" aria-label="笔记范围">
                  {(
                    [
                      ['mine', `我的笔记（${myNotes.length}）`],
                      ['public', `公开笔记广场（${publicNotes.length}）`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={tab === key}
                      className={`h-8 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${
                        tab === key ? 'bg-forest text-cream' : 'text-muted hover:text-ink'
                      }`}
                      onClick={() => {
                        setTab(key);
                        setLoadNotice('');
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="chip chip-forest">公开笔记广场</span>
                  <span className="text-[12.5px] text-muted">登录后可切换到「我的笔记」</span>
                </div>
              )}

              <div className="flex items-center gap-1.5">
                {(
                  [
                    ['all', '全部'],
                    ['11', '十一人制'],
                    ['futsal', '五人制'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`tag-btn ${filterMode === key ? 'is-active' : ''}`}
                    onClick={() => setFilterMode(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-[190px] flex-1 sm:flex-none">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="搜索标题、正文或标签"
                  className="input !h-9 !pl-9 text-[13px]"
                  aria-label="搜索笔记"
                />
              </label>
              {user && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => startNewNote()}>
                  <Plus size={15} />
                  新建笔记
                </button>
              )}
            </div>
          </div>

          {/* 主区域 */}
          <div className="mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.18fr)]">
            {/* 列表 */}
            <div className={`${panelActive ? 'hidden lg:block' : 'block'} space-y-3`}>
              {loading && (
                <div className="space-y-3">
                  {[0, 1, 2].map((item) => (
                    <div key={item} className="card-flat space-y-2.5 p-4">
                      <span className="skeleton block h-4 w-2/3" />
                      <span className="skeleton block h-3 w-full" />
                      <span className="skeleton block h-3 w-4/5" />
                    </div>
                  ))}
                </div>
              )}

              {!loading && filtered.length === 0 && (
                <EmptyState
                  icon={<FileText size={30} />}
                  title={
                    search.trim() || filterMode !== 'all'
                      ? '没有符合条件的笔记'
                      : currentListTab === 'mine'
                        ? '还没有自己的笔记'
                        : '公开笔记广场还是空的'
                  }
                  desc={
                    search.trim() || filterMode !== 'all'
                      ? '试试清空搜索关键词，或切换赛制筛选。'
                      : currentListTab === 'mine'
                        ? '打开任意一章规则，点击小节标题右侧的「记这一节」，或者直接新建一条笔记。'
                        : '登录后把自己的笔记设为公开，就会出现在这里。'
                  }
                  action={
                    currentListTab === 'mine' && user ? (
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => startNewNote()}>
                        <Plus size={15} />
                        新建笔记
                      </button>
                    ) : undefined
                  }
                />
              )}

              {!loading &&
                filtered.map((note) => {
                  const selected = readerNote?.id === note.id && !editorOpen;
                  const own = user && note.userId === user.id;
                  return (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => openReader(note)}
                      className={`block w-full rounded-2xl border bg-white p-4 text-left transition-all ${
                        selected
                          ? 'border-grass shadow-[0_12px_30px_-20px_rgba(11,61,46,0.55)]'
                          : 'border-line hover:border-grass/45 hover:shadow-[0_12px_30px_-22px_rgba(11,61,46,0.45)]'
                      }`}
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        {own && (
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
                      <span className="mt-2 block text-[15px] font-bold leading-snug text-ink">{note.title}</span>
                      <span className="mt-1 line-clamp-2 block text-[13px] leading-relaxed text-muted">
                        {excerpt(note.body, 110)}
                      </span>
                      <span className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
                        <span>{note.authorName}</span>
                        <span className="divider-dot" aria-hidden="true" />
                        <span className="inline-flex items-center gap-1">
                          <Clock size={11} />
                          {timeAgo(note.updatedAt)}更新
                        </span>
                        {note.tags.slice(0, 3).map((tag) => (
                          <span key={tag} className="text-[#6f8077]">
                            #{tag}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
            </div>

            {/* 右侧面板 */}
            <div ref={panelRef} className={`${panelActive ? 'block' : 'hidden lg:block'} min-w-0`}>
              {!editorOpen && !readerNote && (
                <div className="card flex min-h-[360px] flex-col items-center justify-center p-8 text-center">
                  <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-mist text-forest">
                    <BookOpen size={26} aria-hidden="true" />
                  </span>
                  <h2 className="mt-4 text-[17px] font-bold text-ink">选择左侧笔记开始阅读</h2>
                  <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">
                    {user
                      ? '点击左侧任意笔记查看全文；或新建一条笔记，把规则要点、判例和自己的口诀记下来。'
                      : '点击左侧公开笔记即可阅读。登录后可以写自己的笔记，也可以把别人的公开笔记收藏为私人副本。'}
                  </p>
                  {user && (
                    <button type="button" className="btn btn-primary btn-sm mt-5" onClick={() => startNewNote()}>
                      <Plus size={15} />
                      新建笔记
                    </button>
                  )}
                </div>
              )}

              {/* 阅读视图 */}
              {!editorOpen && readerNote && (
                <article className="card p-5 sm:p-7">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`chip ${
                            readerNote.lawMode === 'futsal'
                              ? 'chip-teal'
                              : readerNote.lawMode === '11'
                                ? 'chip-yellow'
                                : ''
                          }`}
                        >
                          {chapterLabel(modes, readerNote.lawMode, readerNote.chapterSlug)}
                        </span>
                        {user && readerNote.userId === user.id && (
                          <span className="chip">
                            {readerNote.visibility === 'public' ? <Globe size={11} /> : <Lock size={11} />}
                            {readerNote.visibility === 'public' ? '公开' : '仅自己可见'}
                          </span>
                        )}
                      </div>
                      <h2 className="cn-title mt-3 text-[22px] leading-snug text-ink sm:text-[26px]">
                        {readerNote.title}
                      </h2>
                      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted">
                        <span className="font-medium text-[#3f5348]">{readerNote.authorName}</span>
                        <span className="divider-dot" aria-hidden="true" />
                        <span>更新于 {timeAgo(readerNote.updatedAt)}</span>
                        <span className="divider-dot" aria-hidden="true" />
                        <span>创建于 {timeAgo(readerNote.createdAt)}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      className="icon-btn !h-8 !w-8 shrink-0 !text-muted hover:!bg-mist"
                      onClick={closePanel}
                      aria-label="关闭阅读面板"
                    >
                      <X size={17} />
                    </button>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    {user && readerNote.userId === user.id ? (
                      <>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => openEditor(readerNote)}>
                          <PenLine size={14} />
                          编辑
                        </button>
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          onClick={() => exportMarkdown(readerNote.title, readerNote.body)}
                        >
                          <Download size={14} />
                          导出 .md
                        </button>
                        {confirmDelete ? (
                          <span className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              className="btn btn-danger btn-sm"
                              disabled={busy}
                              onClick={() => handleDelete(readerNote)}
                            >
                              {busy ? '删除中…' : '确认删除？'}
                            </button>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                              取消
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => setConfirmDelete(true)}
                          >
                            <Trash2 size={14} />
                            删除
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        {user && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            disabled={busy}
                            onClick={() => handleCopy(readerNote)}
                          >
                            <Download size={14} />
                            {busy ? '收藏中…' : '收藏为我的笔记副本'}
                          </button>
                        )}
                        {!user && (
                          <a href={loginHref} className="btn btn-primary btn-sm">
                            登录后收藏 / 写笔记
                          </a>
                        )}
                      </>
                    )}
                    {readerNote.lawMode && readerNote.chapterSlug && (
                      <a
                        href={chapterHref(readerNote.lawMode, readerNote.chapterSlug, readerNote.sectionId)}
                        className="btn btn-outline btn-sm"
                      >
                        <BookOpen size={14} />
                        查看对应规则章节
                      </a>
                    )}
                  </div>

                  <div className="mt-5 border-t border-line pt-5">
                    <MarkdownView markdown={readerNote.body} />
                  </div>

                  {readerNote.tags.length > 0 && (
                    <div className="mt-6 flex flex-wrap items-center gap-1.5 border-t border-line pt-4">
                      <span className="text-[12px] text-muted">标签</span>
                      {readerNote.tags.map((tag) => (
                        <span key={tag} className="chip">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              )}

              {/* 编辑视图 */}
              {editorOpen && (
                <div className="card p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-[12.5px] font-medium text-muted transition-colors hover:text-grass"
                        onClick={closePanel}
                      >
                        <X size={14} />
                        关闭编辑
                      </button>
                      <h2 className="cn-title mt-2 text-[21px] text-ink">
                        {editingId ? '编辑笔记' : '新建笔记'}
                      </h2>
                      <p className="mt-1 text-[12.5px] text-muted">{saveStatusText()}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex rounded-full border border-line bg-white p-1">
                        <button
                          type="button"
                          className={`inline-flex h-7 items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold transition-colors ${
                            !previewMode ? 'bg-forest text-cream' : 'text-muted hover:text-ink'
                          }`}
                          onClick={() => setPreviewMode(false)}
                        >
                          <PenLine size={12} />
                          编辑
                        </button>
                        <button
                          type="button"
                          className={`inline-flex h-7 items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold transition-colors ${
                            previewMode ? 'bg-forest text-cream' : 'text-muted hover:text-ink'
                          }`}
                          onClick={() => setPreviewMode(true)}
                        >
                          <Eye size={12} />
                          预览
                        </button>
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => exportMarkdown(draft.title, draft.body)}
                      >
                        <Download size={14} />
                        导出
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleManualSave()}
                        disabled={busy || saveState === 'saving'}
                      >
                        <Check size={14} />
                        {busy || saveState === 'saving' ? '保存中…' : '保存'}
                      </button>
                    </div>
                  </div>

                  {saveError && (
                    <div className="notice notice-error mt-4" role="alert">
                      <span className="flex-1">{saveError}</span>
                      {editingId && (
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => void saveExisting()}>
                          重试保存
                        </button>
                      )}
                    </div>
                  )}

                  <div className="mt-5 space-y-4">
                    <div>
                      <label className="label" htmlFor="note-title">
                        标题
                      </label>
                      <input
                        id="note-title"
                        type="text"
                        value={draft.title}
                        onChange={(event) => updateDraft({ title: event.target.value })}
                        placeholder="例如：越位判罚三步法"
                        maxLength={120}
                        className="input"
                        autoComplete="off"
                      />
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label className="label" htmlFor="note-mode">
                          关联赛制
                        </label>
                        <select
                          id="note-mode"
                          className="select"
                          value={draft.lawMode}
                          onChange={(event) => {
                            const value = event.target.value as '' | LawMode;
                            updateDraft({ lawMode: value, chapterSlug: '', sectionId: '' });
                          }}
                        >
                          <option value="">不关联</option>
                          <option value="11">十一人制</option>
                          <option value="futsal">五人制</option>
                        </select>
                      </div>
                      <div>
                        <label className="label" htmlFor="note-chapter">
                          关联章节
                        </label>
                        <select
                          id="note-chapter"
                          className="select"
                          value={draft.chapterSlug}
                          disabled={!draft.lawMode}
                          onChange={(event) => updateDraft({ chapterSlug: event.target.value, sectionId: '' })}
                        >
                          <option value="">{draft.lawMode ? '不指定章节' : '请先选择赛制'}</option>
                          {chapterOptions(draft.lawMode).map((chapter) => (
                            <option key={chapter.slug} value={chapter.slug}>
                              第 {chapter.number} 章 {chapter.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="label" htmlFor="note-section">
                          关联小节
                        </label>
                        <select
                          id="note-section"
                          className="select"
                          value={draft.sectionId}
                          disabled={!draft.chapterSlug || sections.length === 0}
                          onChange={(event) => updateDraft({ sectionId: event.target.value })}
                        >
                          <option value="">{draft.chapterSlug ? '整章' : '请先选择章节'}</option>
                          {sections.map((section) => (
                            <option key={section.id} value={section.id}>
                              {section.title}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="label" htmlFor="note-tags">
                        标签<span className="label-note">用逗号分隔，最多 6 个</span>
                      </label>
                      <input
                        id="note-tags"
                        type="text"
                        value={draft.tagsInput}
                        onChange={(event) => updateDraft({ tagsInput: event.target.value })}
                        placeholder="越位, 判罚, 学习法"
                        className="input"
                        autoComplete="off"
                      />
                    </div>

                    <fieldset>
                      <legend className="label">可见范围</legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {(
                          [
                            [
                              'private',
                              '仅自己可见',
                              '只出现在「我的笔记」里，不会公开',
                              Lock,
                            ],
                            [
                              'public',
                              '公开分享',
                              '出现在公开笔记广场，其他用户可阅读和收藏副本',
                              Globe,
                            ],
                          ] as const
                        ).map(([value, title, desc, Icon]) => (
                          <label
                            key={value}
                            className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition-colors ${
                              draft.visibility === value
                                ? 'border-forest bg-[#f2f6ef]'
                                : 'border-line bg-white hover:border-grass/40'
                            }`}
                          >
                            <input
                              type="radio"
                              name="note-visibility"
                              className="mt-1 accent-[color:var(--color-forest)]"
                              checked={draft.visibility === value}
                              onChange={() => updateDraft({ visibility: value })}
                            />
                            <span>
                              <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink">
                                <Icon size={14} />
                                {title}
                              </span>
                              <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">{desc}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label className="label !mb-0" htmlFor="note-body">
                          正文<span className="label-note">支持 Markdown：## 标题、**加粗**、- 列表、&gt; 引用</span>
                        </label>
                        <span className="text-[11.5px] text-muted">{draft.body.length} 字</span>
                      </div>
                      {previewMode ? (
                        <div className="min-h-[320px] rounded-xl border border-line bg-white p-4">
                          {draft.body.trim() ? (
                            <MarkdownView markdown={draft.body} />
                          ) : (
                            <p className="text-sm text-muted">还没有正文内容，切回「编辑」开始写吧。</p>
                          )}
                        </div>
                      ) : (
                        <textarea
                          id="note-body"
                          value={draft.body}
                          onChange={(event) => updateDraft({ body: event.target.value })}
                          placeholder={'## 小节标题\n\n用自己的话写下要点：\n\n- 关键数字：……\n- 易错点：……\n\n> 口诀：……'}
                          className="textarea min-h-[340px] font-[inherit] text-[14.5px] leading-relaxed"
                          rows={16}
                          onKeyDown={(event) => {
                            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                              event.preventDefault();
                              void handleManualSave();
                            }
                          }}
                        />
                      )}
                      <p className="field-hint">
                        {editingId
                          ? '修改后会自动保存；也可以按 Ctrl / ⌘ + S 立即保存。'
                          : '新笔记的内容会先作为本地草稿自动保存，点击「保存」后才会写入账户。'}
                      </p>
                    </div>
                  </div>

                  {editingId && (
                    <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-4">
                      {confirmDelete ? (
                        <span className="inline-flex flex-wrap items-center gap-2 text-[13px] text-[#a3362d]">
                          确认删除这条笔记？删除后无法恢复。
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={busy}
                            onClick={() => {
                              const note = myNotes.find((item) => item.id === editingId) ?? readerNote;
                              if (note) void handleDelete(note);
                            }}
                          >
                            {busy ? '删除中…' : '确认删除'}
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                            取消
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm !text-[#a3362d] hover:!bg-[#fceeed]"
                          onClick={() => setConfirmDelete(true)}
                        >
                          <Trash2 size={14} />
                          删除这条笔记
                        </button>
                      )}
                      <button type="button" className="btn btn-outline btn-sm" onClick={closePanel}>
                        完成编辑
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function NotesWorkspace({ modes }: { modes: ModeChapters[] }) {
  return (
    <AuthProvider>
      <NotesInner modes={modes} />
    </AuthProvider>
  );
}
