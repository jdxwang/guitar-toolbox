export interface DisplayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedWindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

export interface ResolvedWindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 60;

/**
 * Checks whether a window rectangle has enough visible overlap with a display work area
 * that the user can see and grab the window.
 */
function hasVisibleOverlap(win: DisplayRect, display: DisplayRect): boolean {
  const overlapLeft = Math.max(win.x, display.x);
  const overlapTop = Math.max(win.y, display.y);
  const overlapRight = Math.min(win.x + win.width, display.x + display.width);
  const overlapBottom = Math.min(win.y + win.height, display.y + display.height);
  const overlapWidth = overlapRight - overlapLeft;
  const overlapHeight = overlapBottom - overlapTop;
  return overlapWidth >= MIN_VISIBLE_WIDTH && overlapHeight >= MIN_VISIBLE_HEIGHT;
}

/**
 * Returns window bounds that are guaranteed to appear on a connected display.
 * If the saved position does not overlap any connected display, centers the window
 * on the primary display (or omits x/y if no display info is available).
 */
export function resolveVisibleWindowBounds(
  saved: SavedWindowBounds | undefined,
  displays: readonly DisplayRect[],
  primaryDisplay?: DisplayRect
): ResolvedWindowBounds {
  const width = saved?.width ?? DEFAULT_WIDTH;
  const height = saved?.height ?? DEFAULT_HEIGHT;

  if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') {
    const candidate: DisplayRect = { x: saved.x, y: saved.y, width, height };
    if (displays.some((display) => hasVisibleOverlap(candidate, display))) {
      return { width, height, x: saved.x, y: saved.y };
    }
  }

  const fallback = primaryDisplay ?? displays[0];
  if (fallback) {
    const clampedWidth = Math.min(width, fallback.width);
    const clampedHeight = Math.min(height, fallback.height);
    return {
      width: clampedWidth,
      height: clampedHeight,
      x: Math.round(fallback.x + (fallback.width - clampedWidth) / 2),
      y: Math.round(fallback.y + (fallback.height - clampedHeight) / 2),
    };
  }

  return { width, height };
}
