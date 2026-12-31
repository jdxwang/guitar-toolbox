export type PdfViewMode = 'single' | 'two-page' | 'fit-width';
export type PdfZoomMode = 'fit-page' | 'fit-width' | 'custom';

export interface SongViewState {
  page: number;
  zoom: number;
  viewMode: PdfViewMode;
  zoomMode: PdfZoomMode;
}

export const DEFAULT_SONG_VIEW_STATE: SongViewState = {
  page: 1,
  zoom: 1,
  viewMode: 'single',
  zoomMode: 'fit-page',
};

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4.0;
const ZOOM_LADDER = [0.5, 0.67, 0.75, 0.85, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0];

export function clampSongPage(page: number, totalPages: number): number {
  if (totalPages < 1) return 1;
  return Math.max(1, Math.min(totalPages, Math.floor(page)));
}

/**
 * Normalizes a song-relative page (1..totalPages) for the active view mode.
 * In two-page view, spreads are odd-aligned (1-2, 3-4, 5-6, or 5 alone for 5 pages).
 */
export function normalizePageForView(
  songPage: number,
  totalPages: number,
  viewMode: PdfViewMode
): number {
  const clamped = clampSongPage(songPage, totalPages);
  if (viewMode === 'two-page') {
    return clamped % 2 === 0 ? clamped - 1 : clamped;
  }
  return clamped;
}

/**
 * Converts a 1-based song page to the 1-based PDF document page.
 */
export function songPageToDocPage(songPage: number, startPage: number, endPage: number): number {
  const totalPages = Math.max(1, endPage - startPage + 1);
  const clamped = clampSongPage(songPage, totalPages);
  return startPage + clamped - 1;
}

/**
 * Converts a 1-based PDF document page (e.g. from a song section) to a 1-based song page.
 */
export function docPageToSongPage(docPage: number, startPage: number, endPage: number): number {
  const totalPages = Math.max(1, endPage - startPage + 1);
  return clampSongPage(docPage - startPage + 1, totalPages);
}

/**
 * Steps forward or backward by 1 page (single / fit-width) or 2 pages (two-page),
 * stopping cleanly at the first and last page of the song.
 */
export function stepSongPage(
  currentPage: number,
  totalPages: number,
  viewMode: PdfViewMode,
  direction: -1 | 1
): number {
  const normalized = normalizePageForView(currentPage, totalPages, viewMode);
  const step = viewMode === 'two-page' ? 2 : 1;
  const candidate = normalized + direction * step;
  if (candidate < 1) return 1;
  if (candidate > totalPages) {
    return normalizePageForView(totalPages, totalPages, viewMode);
  }
  return normalizePageForView(candidate, totalPages, viewMode);
}

/**
 * Returns the 1-based song page numbers currently visible in single or two-page view.
 */
export function getVisibleSongPages(
  currentPage: number,
  totalPages: number,
  viewMode: PdfViewMode
): number[] {
  if (totalPages < 1) return [];
  if (viewMode === 'fit-width') {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const normalized = normalizePageForView(currentPage, totalPages, viewMode);
  if (viewMode === 'two-page') {
    if (normalized + 1 <= totalPages) {
      return [normalized, normalized + 1];
    }
    return [normalized];
  }
  return [normalized];
}

/**
 * Returns adjacent 1-based song pages to pre-render in the background
 * (next spread/page first, then previous spread/page).
 */
export function getAdjacentSongPagesToPrepare(
  currentPage: number,
  totalPages: number,
  viewMode: PdfViewMode
): number[] {
  if (totalPages <= 1 || viewMode === 'fit-width') return [];
  const visible = new Set(getVisibleSongPages(currentPage, totalPages, viewMode));
  const result: number[] = [];

  const nextStart = stepSongPage(currentPage, totalPages, viewMode, 1);
  for (const p of getVisibleSongPages(nextStart, totalPages, viewMode)) {
    if (!visible.has(p) && !result.includes(p)) result.push(p);
  }

  const prevStart = stepSongPage(currentPage, totalPages, viewMode, -1);
  for (const p of getVisibleSongPages(prevStart, totalPages, viewMode)) {
    if (!visible.has(p) && !result.includes(p)) result.push(p);
  }

  return result;
}

export function formatPageIndicator(
  currentPage: number,
  totalPages: number,
  viewMode: PdfViewMode
): string {
  const safeTotal = Math.max(1, totalPages);
  if (viewMode === 'two-page') {
    const visible = getVisibleSongPages(currentPage, safeTotal, 'two-page');
    if (visible.length === 2) {
      return `${visible[0]}–${visible[1]} / ${safeTotal}`;
    }
    return `${visible[0] ?? 1} / ${safeTotal}`;
  }
  const clamped = clampSongPage(currentPage, safeTotal);
  return `${clamped} / ${safeTotal}`;
}

export interface ScrollPageMetric {
  page: number;
  top: number;
  bottom: number;
}

export interface PickActiveScrollPageOptions {
  /** True when the scroll container is scrolled to its top edge. */
  atTop?: boolean;
  /** True when the scroll container is scrolled to its bottom edge. */
  atBottom?: boolean;
  /** Current scrollTop of the scroll container. */
  scrollTop?: number;
  /** Page explicitly jumped to via arrow key or section jump; stays active while visible. */
  pinnedPage?: number | null;
}

/**
 * Picks the active song page in continuous scroll view from each page slot's
 * vertical bounds relative to the scroll viewport (top = 0 is viewport top).
 * Uses a viewport anchor line rather than a fixed fraction of page height so
 * tall pages that exceed the viewport height still track accurately.
 */
export function pickActiveScrollPage(
  pages: ScrollPageMetric[],
  viewportHeight: number,
  options: PickActiveScrollPageOptions = {}
): number | null {
  if (pages.length === 0) return null;

  const { atTop = false, atBottom = false, scrollTop = 0, pinnedPage = null } = options;

  if (pinnedPage != null) {
    const pinned = pages.find((p) => p.page === pinnedPage);
    if (pinned && pinned.bottom > 0 && pinned.top < viewportHeight) {
      return pinned.page;
    }
  }

  if (atTop) {
    return pages[0]!.page;
  }

  if (atBottom && scrollTop > 0) {
    return pages[pages.length - 1]!.page;
  }

  const anchor = Math.max(0, viewportHeight * 0.35);

  for (const p of pages) {
    if (p.top <= anchor && p.bottom >= anchor) {
      return p.page;
    }
  }

  let best = pages[0]!;
  let bestDist = Infinity;
  for (const p of pages) {
    const dist = p.bottom < anchor ? anchor - p.bottom : p.top - anchor;
    if (dist < bestDist) {
      bestDist = dist;
      best = p;
    }
  }
  return best.page;
}

export function stepZoom(currentScale: number, direction: -1 | 1): number {
  if (direction > 0) {
    for (const z of ZOOM_LADDER) {
      if (z > currentScale + 0.01) return z;
    }
    return MAX_ZOOM;
  }
  for (let i = ZOOM_LADDER.length - 1; i >= 0; i -= 1) {
    const z = ZOOM_LADDER[i]!;
    if (z < currentScale - 0.01) return z;
  }
  return MIN_ZOOM;
}

export interface PageDimensions {
  width: number;
  height: number;
}

/**
 * Computes the CSS render scale for a single page inside a viewport container.
 */
export function computeSinglePageScale(
  page: PageDimensions,
  containerWidth: number,
  containerHeight: number,
  zoomMode: PdfZoomMode,
  customZoom: number
): number {
  const safeW = Math.max(100, containerWidth);
  const safeH = Math.max(100, containerHeight);
  if (zoomMode === 'custom') {
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, customZoom));
  }
  if (zoomMode === 'fit-width') {
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, safeW / page.width));
  }
  // fit-page
  const scaleW = safeW / page.width;
  const scaleH = safeH / page.height;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(scaleW, scaleH)));
}

/**
 * Computes per-page CSS render scales for two pages side by side,
 * handling mixed page sizes and landscape orientations cleanly.
 */
export function computeTwoPageScales(
  left: PageDimensions,
  right: PageDimensions | null,
  containerWidth: number,
  containerHeight: number,
  gapPx: number,
  zoomMode: PdfZoomMode,
  customZoom: number
): [number, number | null] {
  if (!right) {
    return [
      computeSinglePageScale(left, containerWidth, containerHeight, zoomMode, customZoom),
      null,
    ];
  }

  if (zoomMode === 'custom') {
    const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, customZoom));
    return [z, z];
  }

  const availWidth = Math.max(160, containerWidth - gapPx);
  const availHeight = Math.max(100, containerHeight);
  const totalBaseWidth = left.width + right.width;
  const maxBaseHeight = Math.max(left.height, right.height);

  if (zoomMode === 'fit-width') {
    const scale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, availWidth / totalBaseWidth));
    return [scale, scale];
  }

  // fit-page: scale both pages uniformly so the combined spread fits inside the viewport
  const scaleW = availWidth / totalBaseWidth;
  const scaleH = availHeight / maxBaseHeight;
  const scale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min(scaleW, scaleH)));
  return [scale, scale];
}
