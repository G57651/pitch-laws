export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface NoteDraftEnvelope<T> {
  draft: T;
  savedAt: string;
}

const DRAFT_KEY_PREFIX = 'pitch-laws:note-draft:';

function draftKey(userId: string): string | null {
  const scope = userId.trim();
  return scope ? `${DRAFT_KEY_PREFIX}${encodeURIComponent(scope)}` : null;
}

export function loadNoteDraft<T>(storage: DraftStorage, userId: string): NoteDraftEnvelope<T> | null {
  const key = draftKey(userId);
  if (!key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NoteDraftEnvelope<T>>;
    if (!parsed || typeof parsed !== 'object' || !parsed.draft || typeof parsed.savedAt !== 'string') {
      return null;
    }
    return { draft: parsed.draft, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function saveNoteDraft<T>(storage: DraftStorage, userId: string, value: NoteDraftEnvelope<T>): void {
  const key = draftKey(userId);
  if (!key) return;
  storage.setItem(key, JSON.stringify(value));
}

export function clearNoteDraft(storage: DraftStorage, userId: string): void {
  const key = draftKey(userId);
  if (!key) return;
  storage.removeItem(key);
}
