import { useEffect, useRef, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { LockKeyhole, X } from 'lucide-react';
import { useDialogFocus } from '@/lib/use-dialog-focus';
import {
  ACCOUNT_GATE_LOGIN_HREF,
  ACCOUNT_GATE_REGISTER_HREF,
  accountGateDialogCopy,
  type AccountProtectedAction,
} from '@/lib/replay-export';

export interface AccountGateDialogProps {
  open: boolean;
  action: AccountProtectedAction | null;
  onClose: () => void;
  /** 关闭弹窗后焦点归还的目标按钮（刚才点击的「保存到云端」或「导出视频（MP4）」按钮）。 */
  returnFocusRef: RefObject<HTMLElement | null>;
  /** 用户点击「去登录」「去注册」跳转前调用（仅同步落盘本机草稿，不做云端写入或导出）。 */
  onNavigateToAuth?: () => void;
}

const TITLE_ID = 'account-gate-dialog-title';
const DESC_ID = 'account-gate-dialog-desc';

/**
 * 战术演示「登录门槛弹窗」：页面唯一的登录/注册入口，只在触发受保护操作且未登录时出现。
 * 不在任何本地存储中写入“登录后自动执行”标记；去登录/去注册仅作普通超链接跳转。
 */
export default function AccountGateDialog({
  open,
  action,
  onClose,
  returnFocusRef,
  onNavigateToAuth,
}: AccountGateDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const loginLinkRef = useRef<HTMLAnchorElement | null>(null);

  useDialogFocus(open, dialogRef, loginLinkRef, onClose, returnFocusRef);

  // 背景滚动锁定：弹窗打开期间锁定 body 与根元素滚动，关闭或卸载恢复原值
  useEffect(() => {
    if (!open) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [open]);

  if (!open || !action || typeof document === 'undefined') return null;
  const copy = accountGateDialogCopy(action);

  const handleActionClick = () => {
    // 跳转前仅同步落盘当前本机草稿，不做任何云端写入或视频导出
    onNavigateToAuth?.();
  };

  return createPortal(
    <div
      className="modal-backdrop"
      style={{ alignItems: 'center' }}
      role="presentation"
      data-testid="account-gate-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-panel anim-pop w-full p-4 sm:p-5"
        style={{ maxWidth: 440 }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        aria-describedby={DESC_ID}
        tabIndex={-1}
        data-testid="account-gate-dialog"
        data-gate-action={action}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-mist text-grass" aria-hidden="true">
              <LockKeyhole size={18} />
            </span>
            <h2 id={TITLE_ID} className="text-[17px] font-bold leading-snug text-ink">
              {copy.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭登录门槛弹窗"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-mist hover:text-ink"
            data-testid="gate-close-icon"
          >
            <X size={20} />
          </button>
        </div>
        <p id={DESC_ID} className="mt-3 text-[13.5px] leading-relaxed text-muted">
          {copy.description}
        </p>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <a
            ref={loginLinkRef}
            href={ACCOUNT_GATE_LOGIN_HREF}
            onClick={handleActionClick}
            className="btn btn-primary btn-sm flex min-h-[44px] flex-1 items-center justify-center"
            data-testid="gate-login-link"
          >
            去登录
          </a>
          <a
            href={ACCOUNT_GATE_REGISTER_HREF}
            onClick={handleActionClick}
            className="btn btn-sm flex min-h-[44px] flex-1 items-center justify-center border border-line bg-white text-ink hover:bg-mist"
            data-testid="gate-register-link"
          >
            去注册
          </a>
        </div>
      </div>
    </div>,
    document.body,
  );
}
