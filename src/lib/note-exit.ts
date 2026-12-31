export interface NoteEditorLeaveGuard {
  editingId: string | null;
  hasUnsavedChanges: boolean;
  saveExisting: () => Promise<boolean>;
  persistNewDraft: () => void;
}

/**
 * 离开笔记编辑器（关闭面板、切换笔记或新建笔记）前的收尾：
 * 已存在的笔记先等待保存完成，保存失败时阻止离开；新建笔记立即写入本地草稿，避免自动保存窗口内丢稿。
 */
export async function flushNoteEditorBeforeLeaving(guard: NoteEditorLeaveGuard): Promise<boolean> {
  if (!guard.hasUnsavedChanges) return true;
  if (guard.editingId) return guard.saveExisting();
  guard.persistNewDraft();
  return true;
}
