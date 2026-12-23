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
  disabled?: boolean;
  children: React.ReactNode;
}

/** Button that opens a small menu. The browser's popover handles Escape and clicking outside. */
export const ActionMenu: React.FC<ActionMenuProps> = ({
  label,
  items,
  className = 'btn btn-sm',
  disabled,
  children,
}) => {
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={label}
        title={label}
        disabled={disabled}
        popoverTarget={menuId}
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
