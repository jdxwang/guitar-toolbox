import React, { useEffect, useRef } from 'react';
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from '../../core/constants';

interface SidebarResizerProps {
  /** The saved width. The sidebar may be narrower than this in a small window. */
  width: number;
  onChange: (width: number) => void;
  /** Called once a resize is finished */
  onSave: (width: number) => void;
}

/** Same limit as max-width on .sidebar */
function getMaxWidth(): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.floor(window.innerWidth / 2));
}

/** Drag handle on the right edge of the sidebar. Double-click resets the width. */
export const SidebarResizer: React.FC<SidebarResizerProps> = ({ width, onChange, onSave }) => {
  const dragRef = useRef<{
    startX: number;
    startWidth: number;
    width: number;
    changed: boolean;
  } | null>(null);
  const onSaveRef = useRef(onSave);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    return () => {
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag?.changed) onSaveRef.current(drag.width);
    };
  }, []);

  return (
    <div
      className="sidebar-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize library"
      // Keeps a drag from selecting text
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const startWidth = Math.min(width, getMaxWidth());
        dragRef.current = { startX: e.clientX, startWidth, width: startWidth, changed: false };
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (!drag) return;
        const wanted = drag.startWidth + e.clientX - drag.startX;
        const next = Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(getMaxWidth(), wanted)));
        // Pushing against the limit of a small window shouldn't replace a wider saved width
        if (next === drag.width) return;
        drag.width = next;
        drag.changed = true;
        onChange(next);
      }}
      onLostPointerCapture={() => {
        const drag = dragRef.current;
        dragRef.current = null;
        if (drag?.changed) onSave(drag.width);
      }}
      onDoubleClick={() => {
        onChange(SIDEBAR_DEFAULT_WIDTH);
        onSave(SIDEBAR_DEFAULT_WIDTH);
      }}
    />
  );
};
