export interface FocusTarget {
  focus(options?: FocusOptions): void;
}

export function trapDialogFocus<T extends FocusTarget>(
  focusables: readonly T[],
  current: T | null,
  backwards: boolean,
): boolean {
  if (focusables.length === 0) return false;

  const currentIndex = current ? focusables.indexOf(current) : -1;
  let target: T | null = null;

  if (currentIndex < 0) {
    target = backwards ? focusables[focusables.length - 1] : focusables[0];
  } else if (!backwards && currentIndex === focusables.length - 1) {
    target = focusables[0];
  } else if (backwards && currentIndex === 0) {
    target = focusables[focusables.length - 1];
  }

  if (!target) return false;
  target.focus();
  return true;
}
