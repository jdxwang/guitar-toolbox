import React, { useEffect, useId, useRef } from 'react';

export type ModalSize = 'sm' | 'md' | 'lg';

/** Tracks mounted modal dialogs in open order so only the topmost dialog handles Escape. */
const openModalStack: HTMLDialogElement[] = [];

export interface ModalProps {
  /** Visible heading rendered in the modal header */
  title: string;
  /** Accessible name override when aria-label differs from the visible title */
  ariaLabel?: string;
  /** Optional content placed next to the title on the left side of the header */
  headerTitleExtra?: React.ReactNode;
  /** Optional content placed on the right side of the header (e.g. Close button or status) */
  headerExtra?: React.ReactNode;
  /** Body content */
  children: React.ReactNode;
  /** Footer content (action buttons) */
  footer?: React.ReactNode;
  /** Dialog width preset */
  size?: ModalSize;
  /**
   * Whether pressing Escape requests closing the dialog.
   * When false, Escape is ignored (closedby="none" and cancel prevented).
   */
  dismissable?: boolean;
  /** Called when the user presses Escape (only when dismissable is true) */
  onRequestClose?: () => void;
  /** Ref to the element that should receive focus when the dialog closes. Defaults to the previously focused element. */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  /** Element inside the dialog that should receive initial focus on open (e.g. Cancel in destructive dialogs). */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** Optional data-testid on the dialog element */
  testId?: string;
  /** When set, wraps header, body and footer in a <form> with this submit handler */
  onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
  /** Optional extra class on .modal-footer */
  footerClassName?: string;
  /** Optional inline styles on .modal-body */
  bodyStyle?: React.CSSProperties;
  /** Optional inline styles on .modal-footer */
  footerStyle?: React.CSSProperties;
}

export const Modal: React.FC<ModalProps> = ({
  title,
  ariaLabel,
  headerTitleExtra,
  headerExtra,
  children,
  footer,
  size = 'md',
  dismissable = true,
  onRequestClose,
  returnFocusRef,
  initialFocusRef,
  testId,
  onSubmit,
  footerClassName,
  bodyStyle,
  footerStyle,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const isUnmountingRef = useRef(false);
  const returnFocusRefHolder = useRef(returnFocusRef);
  const initialFocusRefHolder = useRef(initialFocusRef);
  const dismissableRef = useRef(dismissable);
  const onRequestCloseRef = useRef(onRequestClose);

  useEffect(() => {
    returnFocusRefHolder.current = returnFocusRef;
  }, [returnFocusRef]);

  useEffect(() => {
    initialFocusRefHolder.current = initialFocusRef;
  }, [initialFocusRef]);

  useEffect(() => {
    dismissableRef.current = dismissable;
    onRequestCloseRef.current = onRequestClose;
  }, [dismissable, onRequestClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // Always keep native browser closing disabled so React stays the single
    // source of truth (avoids Chromium's non-cancelable cancel on repeated Escape).
    dialog.setAttribute('closedby', 'none');
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    isUnmountingRef.current = false;

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    openModalStack.push(dialog);
    if (!dialog.open) {
      dialog.showModal();
    }

    const explicitInitial = initialFocusRefHolder.current?.current;
    if (explicitInitial && dialog.contains(explicitInitial)) {
      explicitInitial.focus();
    }

    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (openModalStack[openModalStack.length - 1] !== dialog) return;
      if (dialog.querySelector(':popover-open')) return;
      e.preventDefault();
      e.stopPropagation();
      if (dismissableRef.current && onRequestCloseRef.current) {
        onRequestCloseRef.current();
      }
    };
    window.addEventListener('keydown', onWindowKeyDown);

    return () => {
      isUnmountingRef.current = true;
      window.removeEventListener('keydown', onWindowKeyDown);
      const stackIdx = openModalStack.lastIndexOf(dialog);
      if (stackIdx >= 0) {
        openModalStack.splice(stackIdx, 1);
      }
      if (dialog.open) {
        dialog.close();
      }
      const target = returnFocusRefHolder.current?.current ?? previousFocus;
      if (target && target.isConnected) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  const handleCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
  };

  const handleClose = () => {
    const dialog = dialogRef.current;
    if (!isUnmountingRef.current && dialog && !dialog.open) {
      dialog.showModal();
    }
  };

  const sizeClass = size === 'sm' ? 'modal-sm' : size === 'lg' ? 'modal-lg' : '';

  const content = (
    <>
      <div className="modal-header">
        {headerTitleExtra ? (
          <div className="modal-title-group">
            <h2 id={titleId}>{title}</h2>
            {headerTitleExtra}
          </div>
        ) : (
          <h2 id={titleId}>{title}</h2>
        )}
        {headerExtra}
      </div>
      <div className="modal-body" style={bodyStyle}>
        {children}
      </div>
      {footer && (
        <div
          className={`modal-footer${footerClassName ? ` ${footerClassName}` : ''}`}
          style={footerStyle}
        >
          {footer}
        </div>
      )}
    </>
  );

  return (
    <dialog
      ref={dialogRef}
      className={`modal-dialog ${sizeClass}`.trim()}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : titleId}
      data-testid={testId}
      onCancel={handleCancel}
      onClose={handleClose}
    >
      {onSubmit ? (
        <form className="modal-form" onSubmit={onSubmit}>
          {content}
        </form>
      ) : (
        content
      )}
    </dialog>
  );
};
