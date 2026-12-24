import React, { useId, useRef } from 'react';

export interface ActionMenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  title?: string;
  danger?: boolean;
}

interface ActionMenuProps {
  label: string;
  items: ActionMenuItem[];
  className?: string;
  /** ID of an element that says what the menu is for, such as a song title */
  describedBy?: string;
  disabled?: boolean;
  children: React.ReactNode;
}

/**
 * Right-click handler for an element containing an ActionMenu: opens that menu
 * at the pointer.
 */
export function openActionMenuOnRightClick(e: React.MouseEvent<HTMLElement>): void {
  const button = e.currentTarget.querySelector<HTMLButtonElement>('button[popovertarget]');
  const menu = e.currentTarget.querySelector<HTMLElement>('.action-menu');
  if (!button || !menu) return;
  e.preventDefault();
  if (menu.contains(e.target as Node)) return;
  const { clientX, clientY } = e;

  const open = () => {
    if (!menu.isConnected) return;
    if (!menu.matches(':popover-open')) menu.showPopover({ source: button });
    // At the pointer, moved back inside the window when there isn't room
    const maxLeft = window.innerWidth - menu.offsetWidth - 4;
    const maxTop = window.innerHeight - menu.offsetHeight - 4;
    Object.assign(menu.style, {
      positionArea: 'none',
      positionTryFallbacks: 'none',
      margin: '0',
      left: `${Math.max(4, Math.min(clientX, maxLeft))}px`,
      top: `${Math.max(4, Math.min(clientY, maxTop))}px`,
    });
    // Otherwise Space or Enter would press whatever was right-clicked
    button.focus({ preventScroll: true });
  };

  // Windows sends this event on release, so the menu can open now
  if (e.buttons === 0) {
    open();
    return;
  }
  // Macs send it on press. Releasing outside an open menu closes it, so open it after that
  const waiting = new AbortController();
  const { signal } = waiting;
  window.addEventListener(
    'pointerup',
    () => {
      waiting.abort();
      setTimeout(open);
    },
    { signal }
  );
  window.addEventListener('pointercancel', () => waiting.abort(), { signal });
}

/** Button that opens a small menu. The browser's popover handles Escape and clicking outside. */
export const ActionMenu: React.FC<ActionMenuProps> = ({
  label,
  items,
  className = 'btn btn-sm',
  describedBy,
  disabled,
  children,
}) => {
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={className}
        aria-label={label}
        aria-describedby={describedBy}
        title={label}
        disabled={disabled}
        popoverTarget={menuId}
        // Undo any position left by a right-click, so the menu opens next to this button
        onClick={() => menuRef.current?.removeAttribute('style')}
      >
        {children}
      </button>
      <div ref={menuRef} id={menuId} popover="auto" className="action-menu">
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            className={`action-menu-item ${item.danger ? 'danger' : ''}`}
            disabled={item.disabled}
            title={item.title}
            onClick={() => {
              menuRef.current?.hidePopover();
              triggerRef.current?.focus({ preventScroll: true });
              item.onSelect();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>
  );
};
