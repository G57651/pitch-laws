import { useEffect, useRef, type RefObject } from 'react';
import { trapDialogFocus } from './focus-trap';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function visibleFocusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) => {
    if (element.tabIndex < 0 || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    const visibility = element as HTMLElement & {
      checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean;
    };
    return visibility.checkVisibility?.({ checkVisibilityCSS: true }) ?? element.getClientRects().length > 0;
  });
}

export function useDialogFocus<T extends HTMLElement>(
  open: boolean,
  dialogRef: RefObject<T | null>,
  initialFocusRef?: RefObject<HTMLElement | null>,
  onEscape?: () => void,
  returnFocusRef?: RefObject<HTMLElement | null>,
): void {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusFrame = window.requestAnimationFrame(() => {
      const target = initialFocusRef?.current ?? visibleFocusables(dialog)[0] ?? dialog;
      target.focus({ preventScroll: true });
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && escapeRef.current) {
        event.preventDefault();
        escapeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (trapDialogFocus(visibleFocusables(dialog), current, event.shiftKey)) {
        event.preventDefault();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', handleKeyDown);
      window.requestAnimationFrame(() => {
        const target = returnFocusRef?.current ?? previousFocus;
        if (target?.isConnected && !target.matches(':disabled')) {
          target.focus({ preventScroll: true });
        }
      });
    };
  }, [open, dialogRef, initialFocusRef, returnFocusRef]);
}
