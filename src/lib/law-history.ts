export const LAW_HISTORY_LIMIT = 80;

export interface LawHistoryState {
  scope: string;
  entries: string[];
  index: number;
}

export function initLawHistory(scope: string, value: string): LawHistoryState {
  return { scope, entries: [value], index: 0 };
}

export function currentLawHistory(state: LawHistoryState): string {
  return state.entries[state.index] ?? '';
}

export function pushLawHistory(state: LawHistoryState, value: string, scope: string): LawHistoryState {
  if (state.scope !== scope) return state;
  if (value === state.entries[state.index]) return state;
  const entries = state.entries.slice(0, state.index + 1);
  entries.push(value);
  while (entries.length > LAW_HISTORY_LIMIT) entries.shift();
  return { scope: state.scope, entries, index: entries.length - 1 };
}

export function undoLawHistory(state: LawHistoryState): { value: string; state: LawHistoryState } | null {
  if (state.index <= 0) return null;
  const next = { ...state, index: state.index - 1 };
  return { value: next.entries[next.index], state: next };
}
