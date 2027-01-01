import React, { useRef } from 'react';
import { Modal } from './Modal';

export interface ConfirmDialogProps {
  title: string;
  ariaLabel?: string;
  testId?: string;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: 'danger' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
  children: React.ReactNode;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  ariaLabel,
  testId,
  confirmLabel,
  cancelLabel = 'Cancel',
  confirmVariant = 'danger',
  onConfirm,
  onCancel,
  children,
}) => {
  const cancelRef = useRef<HTMLButtonElement>(null);

  return (
    <Modal
      title={title}
      ariaLabel={ariaLabel}
      size="sm"
      dismissable={true}
      onRequestClose={onCancel}
      initialFocusRef={cancelRef}
      testId={testId}
      footer={
        <>
          <button ref={cancelRef} type="button" className="btn" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={`btn btn-${confirmVariant}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </Modal>
  );
};
