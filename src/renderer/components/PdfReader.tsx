import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { SCALES } from '../../core/constants';
import { getAllTunings } from '../../core/musicTheory';
import {
  clampSongPage,
  computeSinglePageScale,
  computeTwoPageScales,
  DEFAULT_SONG_VIEW_STATE,
  docPageToSongPage,
  formatPageIndicator,
  getAdjacentSongPagesToPrepare,
  getVisibleSongPages,
  normalizePageForView,
  pickActiveScrollPage,
  songPageToDocPage,
  stepSongPage,
  stepZoom,
  type PageDimensions,
  type PdfViewMode,
  type PdfZoomMode,
  type ScrollPageMetric,
  type SongViewState,
} from '../../core/pdfReader';
import type { CustomTuning, DocumentRecord, SongRecord } from '../../core/schemas';
import { isMetronomePanelControlKey, isTextEntryTarget } from '../lib/keyboard';
import { openLibraryPdf, type PdfErrorKind } from '../lib/pdfLoader';
import { SegmentedControl } from './SegmentedControl';

interface PdfReaderProps {
  song: SongRecord;
  document: DocumentRecord | null;
  customTunings: CustomTuning[];
  selectedSectionId: string;
  onSelectSection: (sectionId: string) => void;
  onRegisterJump?: (jumpFn: ((songPage: number) => void) | null) => void;
  shortcutsDisabled: boolean;
  isReadOnly: boolean;
  isFullScreen: boolean;
  onToggleFullScreen: () => void;
  onEditSong: () => void;
  /** Shown at the left of the toolbar, before the song title */
  toolbarStart?: React.ReactNode;
}

const MAX_CACHE_ENTRIES = 10;
const TWO_PAGE_GAP_PX = 16;

function getDpr(): number {
  return Math.min(3, Math.max(1, window.devicePixelRatio || 1));
}

function makeCacheKey(docPage: number, scale: number, dpr: number): string {
  return `${docPage}@${Math.round(scale * 1000)}@${Math.round(dpr * 100)}`;
}

async function renderPageToOffscreenCanvas(
  pdfDoc: PDFDocumentProxy,
  docPage: number,
  scale: number,
  dpr: number
): Promise<{ canvas: HTMLCanvasElement; cssWidth: number; cssHeight: number }> {
  const page: PDFPageProxy = await pdfDoc.getPage(docPage);
  const cssViewport = page.getViewport({ scale });
  const renderViewport = page.getViewport({ scale: scale * dpr });

  const offscreen = window.document.createElement('canvas');
  offscreen.width = Math.max(1, Math.floor(renderViewport.width));
  offscreen.height = Math.max(1, Math.floor(renderViewport.height));
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context');
  }
  await page.render({ canvasContext: ctx, canvas: offscreen, viewport: renderViewport }).promise;
  return {
    canvas: offscreen,
    cssWidth: Math.max(1, Math.floor(cssViewport.width)),
    cssHeight: Math.max(1, Math.floor(cssViewport.height)),
  };
}

function blitCanvas(
  target: HTMLCanvasElement,
  source: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number
): void {
  target.width = source.width;
  target.height = source.height;
  target.style.width = `${cssWidth}px`;
  target.style.height = `${cssHeight}px`;
  const ctx = target.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(source, 0, 0);
}

interface FitWidthPageSlotProps {
  pdfDoc: PDFDocumentProxy;
  docPage: number;
  songPage: number;
  containerWidth: number;
  zoomMode: PdfZoomMode;
  customZoom: number;
  defaultPageDims: PageDimensions | null;
  onReportScale: (songPage: number, scale: number) => void;
  onSlotRendered: (songPage: number) => void;
  registerEl: (songPage: number, el: HTMLDivElement | null) => void;
}

const FitWidthPageSlot: React.FC<FitWidthPageSlotProps> = ({
  pdfDoc,
  docPage,
  songPage,
  containerWidth,
  zoomMode,
  customZoom,
  defaultPageDims,
  onReportScale,
  onSlotRendered,
  registerEl,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [dims, setDims] = useState<PageDimensions | null>(null);

  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapRef.current = el;
      registerEl(songPage, el);
    },
    [registerEl, songPage]
  );

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const loadObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearViewport(true);
        }
      },
      { rootMargin: '500px 0px' }
    );
    loadObserver.observe(el);

    return () => {
      loadObserver.disconnect();
    };
  }, [songPage]);

  useEffect(() => {
    if (!nearViewport || containerWidth <= 0) return;
    let cancelled = false;

    async function render() {
      try {
        const page = await pdfDoc.getPage(docPage);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        setDims({ width: base.width, height: base.height });
        const effectiveMode: PdfZoomMode = zoomMode === 'custom' ? 'custom' : 'fit-width';
        const scale = computeSinglePageScale(
          { width: base.width, height: base.height },
          Math.max(120, containerWidth - 32),
          800,
          effectiveMode,
          customZoom
        );
        onReportScale(songPage, scale);
        const dpr = getDpr();
        const { canvas: offscreen, cssWidth, cssHeight } = await renderPageToOffscreenCanvas(
          pdfDoc,
          docPage,
          scale,
          dpr
        );
        if (cancelled || !canvasRef.current) return;
        blitCanvas(canvasRef.current, offscreen, cssWidth, cssHeight);
        onSlotRendered(songPage);
      } catch {
        // Ignore cancelled renders
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [
    nearViewport,
    pdfDoc,
    docPage,
    songPage,
    containerWidth,
    zoomMode,
    customZoom,
    onReportScale,
    onSlotRendered,
  ]);

  const effectiveDims = dims ?? defaultPageDims;
  const estimatedScale = effectiveDims
    ? computeSinglePageScale(
        effectiveDims,
        Math.max(120, containerWidth - 32),
        800,
        zoomMode === 'custom' ? 'custom' : 'fit-width',
        customZoom
      )
    : 1;
  const minHeight = effectiveDims
    ? Math.max(260, Math.round(effectiveDims.height * estimatedScale))
    : 520;
  const canvasStyle = effectiveDims
    ? {
        width: Math.max(1, Math.floor(effectiveDims.width * estimatedScale)),
        height: Math.max(1, Math.floor(effectiveDims.height * estimatedScale)),
      }
    : undefined;

  return (
    <div
      ref={setRef}
      className="pdf-fitwidth-page"
      data-song-page={songPage}
      style={{ minHeight }}
    >
      <canvas
        ref={canvasRef}
        className="pdf-canvas"
        style={canvasStyle}
        data-testid={`pdf-canvas-page-${songPage}`}
      />
    </div>
  );
};

export const PdfReader: React.FC<PdfReaderProps> = ({
  song,
  document,
  customTunings,
  selectedSectionId,
  onSelectSection,
  onRegisterJump,
  shortcutsDisabled,
  isReadOnly,
  isFullScreen,
  onToggleFullScreen,
  onEditSong,
  toolbarStart,
}) => {
  const attachment = song.attachments[0];
  const documentId = attachment?.documentId ?? '';
  const startPage = attachment?.startPage ?? 1;
  const endPage = attachment?.endPage ?? 1;
  const totalPages = Math.max(1, endPage - startPage + 1);

  const [viewState, setViewState] = useState<SongViewState>(DEFAULT_SONG_VIEW_STATE);
  const [stateLoaded, setStateLoaded] = useState(false);
  // View changes made before the saved view state arrives, reapplied on top of it (null once loaded)
  const earlyViewChangesRef = useRef<Array<(prev: SongViewState) => SongViewState> | null>([]);
  const [showSongInfo, setShowSongInfo] = useState(false);
  const [effectiveScale, setEffectiveScale] = useState<number>(1);
  const [renderCount, setRenderCount] = useState<number>(0);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [docPageDims, setDocPageDims] = useState<{ docId: string; dims: PageDimensions | null }>({
    docId: documentId,
    dims: null,
  });
  const [fitWidthScales, setFitWidthScales] = useState<Record<number, number>>({});

  const [pdfLoad, setPdfLoad] = useState<{
    docId: string;
    pdfDoc: PDFDocumentProxy | null;
    error: { kind: PdfErrorKind; message: string } | null;
  }>({ docId: documentId, pdfDoc: null, error: null });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState<{
    width: number;
    height: number;
    clientWidth: number;
  }>({
    width: 900,
    height: 650,
    clientWidth: 900,
  });

  const leftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fitWidthSlotEls = useRef<Map<number, HTMLDivElement>>(new Map());
  const pendingScrollPageRef = useRef<{ page: number; relativeOffset: number } | null>(null);
  const pendingScrollTimerRef = useRef<number | null>(null);
  const pinnedScrollPageRef = useRef<number | null>(null);
  const scrollPageOffsetRef = useRef<number>(0);
  const renderedSlotsRef = useRef<Set<number>>(new Set());
  const defaultPageDimsRef = useRef<PageDimensions | null>(null);
  const prevScrollLayoutRef = useRef<{
    zoomMode: PdfZoomMode;
    zoom: number;
    clientWidth: number;
  } | null>(null);
  const initialFitWidthSyncedRef = useRef(false);

  // Offscreen rendered canvas cache (LRU bounded)
  const canvasCacheRef = useRef<
    Map<string, { canvas: HTMLCanvasElement; cssWidth: number; cssHeight: number }>
  >(new Map());
  const dimsCacheRef = useRef<Map<number, PageDimensions>>(new Map());

  const pdfDoc = pdfLoad.docId === documentId ? pdfLoad.pdfDoc : null;
  const loadError = pdfLoad.docId === documentId ? pdfLoad.error : null;
  const defaultPageDims = docPageDims.docId === documentId ? docPageDims.dims : null;

  // Measure viewport stage (apply first measurement immediately, debounce resizes)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let hasMeasured = false;
    let resizeTimer: number | null = null;

    const applySize = () => {
      const rect = el.getBoundingClientRect();
      const nextWidth = Math.floor(rect.width);
      const nextHeight = Math.floor(rect.height);
      const rawClientWidth = el.clientWidth > 0 ? el.clientWidth : nextWidth;
      if (nextWidth > 0 && nextHeight > 0) {
        hasMeasured = true;
        setStageSize((prev) => {
          // Avoid scrollbar oscillation: if the outer width didn't change and clientWidth only
          // grew by a scrollbar width (~15-20px), keep the narrower clientWidth so we don't
          // re-trigger the vertical scrollbar in a loop.
          const nextClientWidth =
            prev.width === nextWidth &&
            rawClientWidth > prev.clientWidth &&
            rawClientWidth - prev.clientWidth <= 20
              ? prev.clientWidth
              : rawClientWidth;
          if (
            prev.width === nextWidth &&
            prev.height === nextHeight &&
            prev.clientWidth === nextClientWidth
          ) {
            return prev;
          }
          return { width: nextWidth, height: nextHeight, clientWidth: nextClientWidth };
        });
      }
    };

    applySize();
    const observer = new ResizeObserver(() => {
      if (!hasMeasured) {
        applySize();
        return;
      }
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        applySize();
      }, 150);
    });
    observer.observe(el);
    return () => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      observer.disconnect();
    };
  }, []);

  const changeViewState = useCallback((change: (prev: SongViewState) => SongViewState) => {
    earlyViewChangesRef.current?.push(change);
    setViewState(change);
  }, []);

  // Load persisted view state for this song (component is keyed by song.id)
  useEffect(() => {
    let active = true;
    earlyViewChangesRef.current = [];
    const applyLoaded = (loaded: SongViewState) => {
      const earlyChanges = earlyViewChangesRef.current ?? [];
      earlyViewChangesRef.current = null;
      setViewState(earlyChanges.reduce((state, change) => change(state), loaded));
      setStateLoaded(true);
    };
    initialFitWidthSyncedRef.current = false;
    window.guitarToolbox
      .getSongViewState(song.id)
      .then((saved) => {
        if (!active) return;
        if (saved) {
          const normalized = normalizePageForView(saved.page, totalPages, saved.viewMode);
          if (saved.viewMode === 'fit-width') {
            pendingScrollPageRef.current = { page: normalized, relativeOffset: 0 };
          }
          applyLoaded({
            page: normalized,
            zoom: saved.zoom,
            viewMode: saved.viewMode,
            zoomMode: saved.zoomMode ?? 'fit-page',
          });
        } else {
          applyLoaded({ ...DEFAULT_SONG_VIEW_STATE, page: 1 });
        }
      })
      .catch(() => {
        if (!active) return;
        applyLoaded({ ...DEFAULT_SONG_VIEW_STATE, page: 1 });
      });
    return () => {
      active = false;
    };
  }, [song.id, totalPages]);

  // Persist view state (debounced)
  useEffect(() => {
    if (!stateLoaded) return;
    const songId = song.id;
    const snapshot = viewState;
    const timer = setTimeout(() => {
      void window.guitarToolbox.saveSongViewState(songId, snapshot).catch(() => {});
    }, 200);
    return () => {
      clearTimeout(timer);
    };
  }, [song.id, viewState, stateLoaded]);

  // Open PDF via byte-range transport when documentId changes or user retries
  useEffect(() => {
    if (!documentId) return;
    let cancelled = false;
    let handle: { doc: PDFDocumentProxy; destroy: () => Promise<void> } | null = null;
    const canvasCache = canvasCacheRef.current;
    const dimsCache = dimsCacheRef.current;
    canvasCache.clear();
    dimsCache.clear();

    async function load() {
      setPdfLoad({ docId: documentId, pdfDoc: null, error: null });
      setDocPageDims({ docId: documentId, dims: null });
      setFitWidthScales({});
      try {
        const opened = await openLibraryPdf(documentId, {
          onError: (err) => {
            if (!cancelled) {
              setPdfLoad({
                docId: documentId,
                pdfDoc: null,
                error: { kind: err.kind, message: err.message },
              });
            }
          },
        });
        if (cancelled) {
          await opened.destroy();
          return;
        }
        handle = opened;
        setPdfLoad({ docId: documentId, pdfDoc: opened.doc, error: null });
      } catch (err) {
        if (!cancelled) {
          const kind: PdfErrorKind =
            err && typeof err === 'object' && 'kind' in err
              ? (err as { kind: PdfErrorKind }).kind
              : 'damaged';
          const message =
            err instanceof Error ? err.message : 'This PDF could not be opened.';
          setPdfLoad({ docId: documentId, pdfDoc: null, error: { kind, message } });
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
      canvasCache.clear();
      dimsCache.clear();
      if (handle) {
        void handle.destroy();
      }
    };
  }, [documentId, reloadNonce]);

  const getPageDims = useCallback(
    async (doc: PDFDocumentProxy, docPage: number): Promise<PageDimensions> => {
      const cached = dimsCacheRef.current.get(docPage);
      if (cached) return cached;
      const page = await doc.getPage(docPage);
      const vp = page.getViewport({ scale: 1 });
      const dims = { width: vp.width, height: vp.height };
      dimsCacheRef.current.set(docPage, dims);
      return dims;
    },
    []
  );

  // Fetch the first song page's dimensions so Scroll view placeholders match real height
  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;
    const firstDocPage = songPageToDocPage(1, startPage, endPage);
    if (firstDocPage > pdfDoc.numPages) return;
    void getPageDims(pdfDoc, firstDocPage)
      .then((dims) => {
        if (!cancelled) setDocPageDims({ docId: documentId, dims });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, documentId, startPage, endPage, getPageDims]);

  useEffect(() => {
    defaultPageDimsRef.current = defaultPageDims;
  }, [defaultPageDims]);

  const clearPendingScroll = useCallback(() => {
    pendingScrollPageRef.current = null;
    if (pendingScrollTimerRef.current !== null) {
      window.clearTimeout(pendingScrollTimerRef.current);
      pendingScrollTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearPendingScroll(), [clearPendingScroll]);

  // Reset scroll sync state when pdfDoc unmounts (error / Retry / doc change)
  useEffect(() => {
    if (!pdfDoc) {
      initialFitWidthSyncedRef.current = false;
      renderedSlotsRef.current.clear();
      prevScrollLayoutRef.current = null;
    }
  }, [pdfDoc]);

  // Release pending scroll lock on PDF load failure
  useEffect(() => {
    if (loadError) {
      clearPendingScroll();
    }
  }, [loadError, clearPendingScroll]);

  const captureCurrentPageOffset = useCallback((songPage: number): number => {
    const stage = stageRef.current;
    const el = fitWidthSlotEls.current.get(songPage);
    if (!stage || !el) return scrollPageOffsetRef.current;
    const stageRect = stage.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (elRect.height <= 0) return scrollPageOffsetRef.current;
    const offset = Math.max(0, Math.min(0.95, (stageRect.top + 16 - elRect.top) / elRect.height));
    scrollPageOffsetRef.current = offset;
    return offset;
  }, []);

  const scrollToFitWidthPage = useCallback((songPage: number, relativeOffset = 0) => {
    const stage = stageRef.current;
    const el = fitWidthSlotEls.current.get(songPage);
    if (!stage || !el) return;
    const stageRect = stage.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const extraOffset = Math.max(0, Math.min(0.95, relativeOffset)) * elRect.height;
    const targetTop = stage.scrollTop + (elRect.top - stageRect.top) - 16 + extraOffset;
    stage.scrollTop = Math.max(0, targetTop);
  }, []);

  const schedulePendingScrollRelease = useCallback(() => {
    if (pendingScrollTimerRef.current !== null) {
      window.clearTimeout(pendingScrollTimerRef.current);
    }
    pendingScrollTimerRef.current = window.setTimeout(() => {
      pendingScrollPageRef.current = null;
      pendingScrollTimerRef.current = null;
    }, 150);
  }, []);

  const lockScrollToPage = useCallback(
    (songPage: number, relativeOffset = 0) => {
      pendingScrollPageRef.current = { page: songPage, relativeOffset };
      if (pendingScrollTimerRef.current !== null) {
        window.clearTimeout(pendingScrollTimerRef.current);
        pendingScrollTimerRef.current = null;
      }
      requestAnimationFrame(() => {
        const pending = pendingScrollPageRef.current;
        if (pending && pending.page === songPage) {
          scrollToFitWidthPage(pending.page, pending.relativeOffset);
          // Only start the release timer once defaultPageDims is known AND the target slot has rendered
          if (defaultPageDimsRef.current !== null && renderedSlotsRef.current.has(songPage)) {
            schedulePendingScrollRelease();
          }
        }
      });
    },
    [scrollToFitWidthPage, schedulePendingScrollRelease]
  );

  // Align Scroll view on entry / load / defaultPageDims arrival / zoom or width change
  useEffect(() => {
    if (!pdfDoc || !stateLoaded || viewState.viewMode !== 'fit-width') return;

    const prevLayout = prevScrollLayoutRef.current;
    const layoutChanged =
      prevLayout !== null &&
      (prevLayout.zoomMode !== viewState.zoomMode ||
        prevLayout.zoom !== viewState.zoom ||
        prevLayout.clientWidth !== stageSize.clientWidth);

    prevScrollLayoutRef.current = {
      zoomMode: viewState.zoomMode,
      zoom: viewState.zoom,
      clientWidth: stageSize.clientWidth,
    };

    if (layoutChanged) {
      // Realign to current page (preserving relative offset) when zoom or width changes
      renderedSlotsRef.current.clear();
      const target = pendingScrollPageRef.current ?? {
        page: viewState.page,
        relativeOffset: scrollPageOffsetRef.current,
      };
      lockScrollToPage(target.page, target.relativeOffset);
      return;
    }

    if (pendingScrollPageRef.current !== null) {
      initialFitWidthSyncedRef.current = true;
      lockScrollToPage(
        pendingScrollPageRef.current.page,
        pendingScrollPageRef.current.relativeOffset
      );
    } else if (!initialFitWidthSyncedRef.current) {
      initialFitWidthSyncedRef.current = true;
      if (viewState.page > 1) {
        lockScrollToPage(viewState.page, 0);
      }
    }
  }, [
    pdfDoc,
    stateLoaded,
    viewState.viewMode,
    viewState.page,
    viewState.zoomMode,
    viewState.zoom,
    stageSize.clientWidth,
    defaultPageDims,
    lockScrollToPage,
  ]);

  // Track active page in Scroll view from scroll position relative to viewport
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || viewState.viewMode !== 'fit-width' || !pdfDoc || !stateLoaded) return;

    const updateActiveFromScroll = () => {
      if (pendingScrollPageRef.current !== null) return;
      const stageRect = stage.getBoundingClientRect();
      if (stageRect.height <= 0) return;
      const metrics: ScrollPageMetric[] = [];
      for (const [page, el] of fitWidthSlotEls.current.entries()) {
        const r = el.getBoundingClientRect();
        metrics.push({
          page,
          top: r.top - stageRect.top,
          bottom: r.bottom - stageRect.top,
        });
      }
      metrics.sort((a, b) => a.page - b.page);

      // Clear pinned page once it leaves the viewport
      if (pinnedScrollPageRef.current !== null) {
        const pinned = metrics.find((m) => m.page === pinnedScrollPageRef.current);
        if (!pinned || pinned.bottom <= 0 || pinned.top >= stageRect.height) {
          pinnedScrollPageRef.current = null;
        }
      }

      const atTop = stage.scrollTop <= 1;
      const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2;
      const active = pickActiveScrollPage(metrics, stageRect.height, {
        atTop,
        atBottom,
        scrollTop: stage.scrollTop,
        pinnedPage: pinnedScrollPageRef.current,
      });
      if (active !== null) {
        const activeMetric = metrics.find((m) => m.page === active);
        if (activeMetric && activeMetric.bottom > activeMetric.top) {
          scrollPageOffsetRef.current = Math.max(
            0,
            Math.min(0.95, (16 - activeMetric.top) / (activeMetric.bottom - activeMetric.top))
          );
        }
        setViewState((prev) => (prev.page === active ? prev : { ...prev, page: active }));
      }
    };

    let rafId: number | null = null;
    const onScroll = () => {
      if (pendingScrollPageRef.current !== null) return;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        updateActiveFromScroll();
      });
    };

    const onUserInteract = () => {
      if (pendingScrollPageRef.current !== null) {
        clearPendingScroll();
      }
      pinnedScrollPageRef.current = null;
    };

    stage.addEventListener('scroll', onScroll, { passive: true });
    stage.addEventListener('wheel', onUserInteract, { passive: true });
    stage.addEventListener('pointerdown', onUserInteract, { passive: true });
    stage.addEventListener('touchstart', onUserInteract, { passive: true });

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      stage.removeEventListener('scroll', onScroll);
      stage.removeEventListener('wheel', onUserInteract);
      stage.removeEventListener('pointerdown', onUserInteract);
      stage.removeEventListener('touchstart', onUserInteract);
    };
  }, [viewState.viewMode, pdfDoc, stateLoaded, clearPendingScroll]);

  // Derive the active scale across all three views
  const currentScale = useMemo(() => {
    if (viewState.zoomMode === 'custom') {
      return viewState.zoom;
    }
    if (viewState.viewMode === 'fit-width') {
      const reported = fitWidthScales[viewState.page];
      if (reported !== undefined) return reported;
      if (defaultPageDims && stageSize.clientWidth > 0) {
        return computeSinglePageScale(
          defaultPageDims,
          Math.max(120, stageSize.clientWidth - 32),
          800,
          'fit-width',
          viewState.zoom
        );
      }
    }
    return effectiveScale;
  }, [
    viewState.zoomMode,
    viewState.zoom,
    viewState.viewMode,
    viewState.page,
    fitWidthScales,
    defaultPageDims,
    stageSize.clientWidth,
    effectiveScale,
  ]);

  // Handle section jumps from bottom bar or song info
  const jumpToSongPage = useCallback(
    (targetSongPage: number) => {
      const clamped = clampSongPage(targetSongPage, totalPages);
      changeViewState((prev) => {
        if (prev.viewMode === 'fit-width') {
          pinnedScrollPageRef.current = clamped;
          scrollPageOffsetRef.current = 0;
          lockScrollToPage(clamped, 0);
        }
        return {
          ...prev,
          page: normalizePageForView(clamped, totalPages, prev.viewMode),
        };
      });
    },
    [totalPages, lockScrollToPage, changeViewState]
  );

  useEffect(() => {
    onRegisterJump?.(jumpToSongPage);
    return () => onRegisterJump?.(null);
  }, [onRegisterJump, jumpToSongPage]);

  const navigate = useCallback(
    (direction: -1 | 1) => {
      changeViewState((prev) => {
        const nextPage = stepSongPage(prev.page, totalPages, prev.viewMode, direction);
        if (nextPage === prev.page) return prev;
        if (prev.viewMode === 'fit-width') {
          pinnedScrollPageRef.current = nextPage;
          scrollPageOffsetRef.current = 0;
          lockScrollToPage(nextPage, 0);
        }
        return { ...prev, page: nextPage };
      });
    },
    [totalPages, lockScrollToPage, changeViewState]
  );

  // Keyboard shortcuts: Right/PageDown (next), Left/PageUp (prev)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        shortcutsDisabled ||
        isTextEntryTarget(e.target) ||
        isMetronomePanelControlKey(e)
      ) {
        return;
      }
      if (window.document.querySelector('dialog[open], :popover-open')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        navigate(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        navigate(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [shortcutsDisabled, navigate]);

  const getOrRenderCached = useCallback(
    async (doc: PDFDocumentProxy, docPage: number, scale: number, dpr: number) => {
      const key = makeCacheKey(docPage, scale, dpr);
      const hit = canvasCacheRef.current.get(key);
      if (hit) {
        // Refresh LRU order
        canvasCacheRef.current.delete(key);
        canvasCacheRef.current.set(key, hit);
        return hit;
      }
      const rendered = await renderPageToOffscreenCanvas(doc, docPage, scale, dpr);
      if (canvasCacheRef.current.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = canvasCacheRef.current.keys().next().value;
        if (oldestKey !== undefined) {
          canvasCacheRef.current.delete(oldestKey);
        }
      }
      canvasCacheRef.current.set(key, rendered);
      return rendered;
    },
    []
  );

  // Render visible page(s) in single / two-page mode and pre-render neighbouring pages
  useEffect(() => {
    if (!pdfDoc || !stateLoaded || viewState.viewMode === 'fit-width') return;
    let cancelled = false;

    const visibleSongPages = getVisibleSongPages(viewState.page, totalPages, viewState.viewMode);
    const leftSongPage = visibleSongPages[0];
    const rightSongPage = visibleSongPages[1] ?? null;
    if (leftSongPage === undefined) return;

    const availW = Math.max(160, stageSize.width - 32);
    const availH = Math.max(160, stageSize.height - 32);
    const dpr = getDpr();

    async function renderVisibleAndPrepareNeighbors() {
      if (!pdfDoc) return;
      try {
        const leftDocPage = songPageToDocPage(leftSongPage!, startPage, endPage);
        if (leftDocPage > pdfDoc.numPages) {
          setPdfLoad({
            docId: documentId,
            pdfDoc: null,
            error: {
              kind: 'damaged',
              message: `This song references page ${leftDocPage}, but the PDF only has ${pdfDoc.numPages} pages.`,
            },
          });
          return;
        }

        const leftDims = await getPageDims(pdfDoc, leftDocPage);
        if (cancelled) return;

        let leftScale: number;
        let rightScale: number | null = null;
        let rightDocPage: number | null = null;

        if (viewState.viewMode === 'two-page' && rightSongPage !== null) {
          rightDocPage = songPageToDocPage(rightSongPage, startPage, endPage);
          const rightDims =
            rightDocPage <= pdfDoc.numPages ? await getPageDims(pdfDoc, rightDocPage) : null;
          if (cancelled) return;
          [leftScale, rightScale] = computeTwoPageScales(
            leftDims,
            rightDims,
            availW,
            availH,
            TWO_PAGE_GAP_PX,
            viewState.zoomMode,
            viewState.zoom
          );
        } else {
          leftScale = computeSinglePageScale(
            leftDims,
            availW,
            availH,
            viewState.zoomMode,
            viewState.zoom
          );
        }

        setEffectiveScale(leftScale);

        // Render left (or only) page
        const leftRendered = await getOrRenderCached(pdfDoc, leftDocPage, leftScale, dpr);
        if (cancelled) return;
        if (leftCanvasRef.current) {
          blitCanvas(
            leftCanvasRef.current,
            leftRendered.canvas,
            leftRendered.cssWidth,
            leftRendered.cssHeight
          );
        }

        // Render right page if in two-page mode and present
        if (rightDocPage !== null && rightScale !== null && rightCanvasRef.current) {
          const rightRendered = await getOrRenderCached(pdfDoc, rightDocPage, rightScale, dpr);
          if (cancelled) return;
          blitCanvas(
            rightCanvasRef.current,
            rightRendered.canvas,
            rightRendered.cssWidth,
            rightRendered.cssHeight
          );
        }

        if (!cancelled) {
          setRenderCount((c) => c + 1);
        }

        // Prepare neighbouring pages in the background for fast (<150ms) page turns
        const neighbors = getAdjacentSongPagesToPrepare(
          viewState.page,
          totalPages,
          viewState.viewMode
        );
        for (const neighborSongPage of neighbors) {
          if (cancelled) return;
          const neighborDocPage = songPageToDocPage(neighborSongPage, startPage, endPage);
          if (neighborDocPage > pdfDoc.numPages) continue;
          const nDims = await getPageDims(pdfDoc, neighborDocPage);
          if (cancelled) return;
          let nScale: number;
          if (viewState.viewMode === 'two-page') {
            // Pair neighbor with its spread partner if any
            const spreadPages = getVisibleSongPages(neighborSongPage, totalPages, 'two-page');
            const partnerSongPage = spreadPages.find((p) => p !== neighborSongPage) ?? null;
            const partnerDims =
              partnerSongPage !== null
                ? await getPageDims(
                    pdfDoc,
                    songPageToDocPage(partnerSongPage, startPage, endPage)
                  )
                : null;
            if (cancelled) return;
            [nScale] = computeTwoPageScales(
              nDims,
              partnerDims,
              availW,
              availH,
              TWO_PAGE_GAP_PX,
              viewState.zoomMode,
              viewState.zoom
            );
          } else {
            nScale = computeSinglePageScale(
              nDims,
              availW,
              availH,
              viewState.zoomMode,
              viewState.zoom
            );
          }
          await getOrRenderCached(pdfDoc, neighborDocPage, nScale, dpr);
        }
      } catch {
        // Ignore cancelled renders during rapid navigation
      }
    }

    void renderVisibleAndPrepareNeighbors();
    return () => {
      cancelled = true;
    };
  }, [
    pdfDoc,
    stateLoaded,
    viewState.page,
    viewState.viewMode,
    viewState.zoomMode,
    viewState.zoom,
    stageSize.width,
    stageSize.height,
    totalPages,
    startPage,
    endPage,
    documentId,
    getPageDims,
    getOrRenderCached,
  ]);

  const handleViewModeChange = (nextMode: PdfViewMode) => {
    changeViewState((prev) => {
      const nextPage = normalizePageForView(prev.page, totalPages, nextMode);
      if (nextMode === 'fit-width') {
        scrollPageOffsetRef.current = 0;
        pinnedScrollPageRef.current = null;
        pendingScrollPageRef.current = { page: nextPage, relativeOffset: 0 };
        prevScrollLayoutRef.current = null;
      } else {
        clearPendingScroll();
        pinnedScrollPageRef.current = null;
      }
      return {
        ...prev,
        viewMode: nextMode,
        page: nextPage,
        zoomMode: nextMode === 'fit-width' ? 'fit-width' : prev.zoomMode,
      };
    });
  };

  const handleZoomStep = (direction: -1 | 1) => {
    if (viewState.viewMode === 'fit-width') {
      captureCurrentPageOffset(viewState.page);
    }
    const nextZoom = stepZoom(currentScale, direction);
    changeViewState((prev) => ({
      ...prev,
      zoomMode: 'custom',
      zoom: nextZoom,
    }));
    setEffectiveScale(nextZoom);
  };

  const handleFitMode = (mode: 'fit-page' | 'fit-width') => {
    if (viewState.viewMode === 'fit-width') {
      captureCurrentPageOffset(viewState.page);
    }
    changeViewState((prev) => ({
      ...prev,
      zoomMode: mode,
    }));
  };

  const handleFitWidthReportScale = useCallback((songPage: number, scale: number) => {
    setFitWidthScales((prev) => (prev[songPage] === scale ? prev : { ...prev, [songPage]: scale }));
  }, []);

  const handleFitWidthSlotRendered = useCallback(
    (songPage: number) => {
      renderedSlotsRef.current.add(songPage);
      const pending = pendingScrollPageRef.current;
      if (pending !== null) {
        // Re-align target page if a page above or at the target finished rendering and changed height
        if (songPage <= pending.page) {
          scrollToFitWidthPage(pending.page, pending.relativeOffset);
        }
        if (songPage === pending.page && defaultPageDimsRef.current !== null) {
          schedulePendingScrollRelease();
        }
      }
    },
    [scrollToFitWidthPage, schedulePendingScrollRelease]
  );

  const registerFitWidthEl = useCallback((songPage: number, el: HTMLDivElement | null) => {
    if (el) {
      fitWidthSlotEls.current.set(songPage, el);
    } else {
      fitWidthSlotEls.current.delete(songPage);
    }
  }, []);

  const visibleSongPages = useMemo(
    () => getVisibleSongPages(viewState.page, totalPages, viewState.viewMode),
    [viewState.page, totalPages, viewState.viewMode]
  );

  const canGoPrev = stepSongPage(viewState.page, totalPages, viewState.viewMode, -1) !== viewState.page;
  const canGoNext = stepSongPage(viewState.page, totalPages, viewState.viewMode, 1) !== viewState.page;
  const pageIndicator = formatPageIndicator(viewState.page, totalPages, viewState.viewMode);

  const scaleName = song.key
    ? (SCALES.find((s) => s.id === song.key?.scaleId)?.name ?? song.key.scaleId)
    : null;
  const allTunings = useMemo(() => getAllTunings(customTunings), [customTunings]);
  const tuningMeta = song.tuningId
    ? allTunings.find((t) => t.id === song.tuningId)
    : null;

  const isFitPageActive = viewState.zoomMode === 'fit-page' && viewState.viewMode !== 'fit-width';
  const isFitWidthActive =
    viewState.zoomMode === 'fit-width' ||
    (viewState.viewMode === 'fit-width' && viewState.zoomMode !== 'custom');
  const zoomPercent = Math.round(currentScale * 100);
  const zoomButtonLabel = viewState.zoomMode === 'custom' ? `${zoomPercent}%` : 'Fit';
  const zoomButtonTitle =
    viewState.zoomMode === 'custom'
      ? `Zoom: ${zoomPercent}%`
      : `Zoom: ${isFitPageActive ? 'Fit Page' : 'Fit Width'} (${zoomPercent}%)`;

  const keyLabel = song.key ? `${song.key.tonic} ${scaleName}` : 'Not set';
  const tuningLabel = `${
    tuningMeta ? tuningMeta.name : song.tuningId ? 'Missing tuning' : 'Not set'
  }${song.capo > 0 ? ` · Capo ${song.capo}` : ''}`;
  const tempoLabel = `${song.targetBpm ? `${song.targetBpm} BPM` : '—'}${
    song.timeSignature ? ` · ${song.timeSignature.beats}/${song.timeSignature.unit}` : ''
  }`;

  return (
    <div className="reader-root" data-testid="pdf-reader">
      <div className="reader-toolbar">
        <div className="reader-toolbar-group reader-toolbar-title min-w-0">
          {toolbarStart}
          <span className="reader-song-title" title={song.title}>
            {song.title}
          </span>
          {song.artist && (
            <span className="muted reader-song-artist" title={song.artist}>
              — {song.artist}
            </span>
          )}
          {song.archived && <span className="badge badge-archived">Archived</span>}
        </div>

        <div className="reader-toolbar-group reader-toolbar-nav">
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!canGoPrev}
            onClick={() => navigate(-1)}
            aria-label="Previous page"
            title="Previous page"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <span
            className="reader-page-indicator"
            data-testid="page-indicator"
            data-render-count={renderCount}
          >
            {pageIndicator}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            disabled={!canGoNext}
            onClick={() => navigate(1)}
            aria-label="Next page"
            title="Next page"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          {song.sections.length > 0 && (
            <select
              className="select reader-section-select"
              aria-label="Section"
              title="Jump to section"
              value={selectedSectionId}
              onChange={(e) => onSelectSection(e.target.value)}
            >
              <option value="">Whole song</option>
              {song.sections.map((sec) => (
                <option key={sec.id} value={sec.id}>
                  {sec.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="reader-toolbar-group reader-toolbar-tools">
          <SegmentedControl<PdfViewMode>
            ariaLabel="View mode"
            size="sm"
            value={viewState.viewMode}
            onChange={handleViewModeChange}
            options={[
              { value: 'single', label: 'Single' },
              { value: 'two-page', label: 'Two-Page' },
              { value: 'fit-width', label: 'Scroll' },
            ]}
          />

          <div className="reader-zoom-group">
            <button
              type="button"
              className="btn btn-sm btn-icon"
              onClick={() => handleZoomStep(-1)}
              aria-label="Zoom out"
              title="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              className="btn btn-sm reader-zoom-btn"
              popoverTarget="reader-zoom-menu"
              data-testid="zoom-readout"
              aria-label={zoomButtonTitle}
              title={zoomButtonTitle}
            >
              <span>{zoomButtonLabel}</span>
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
            <div
              id="reader-zoom-menu"
              popover="auto"
              className="action-menu reader-zoom-menu"
              data-testid="zoom-menu"
            >
              <button
                type="button"
                className="action-menu-item action-menu-check"
                role="menuitemradio"
                aria-checked={isFitPageActive}
                disabled={viewState.viewMode === 'fit-width'}
                popoverTarget="reader-zoom-menu"
                popoverTargetAction="hide"
                onClick={() => handleFitMode('fit-page')}
              >
                <span className="menu-check-mark" aria-hidden>{isFitPageActive ? '✓' : ''}</span>
                <span>Fit Page</span>
              </button>
              <button
                type="button"
                className="action-menu-item action-menu-check"
                role="menuitemradio"
                aria-checked={isFitWidthActive}
                popoverTarget="reader-zoom-menu"
                popoverTargetAction="hide"
                onClick={() => handleFitMode('fit-width')}
              >
                <span className="menu-check-mark" aria-hidden>{isFitWidthActive ? '✓' : ''}</span>
                <span>Fit Width</span>
              </button>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-icon"
              onClick={() => handleZoomStep(1)}
              aria-label="Zoom in"
              title="Zoom in"
            >
              +
            </button>
          </div>

          <button
            type="button"
            className={`btn btn-sm btn-icon ${showSongInfo ? 'btn-active' : ''}`}
            aria-pressed={showSongInfo}
            aria-label="Song Info"
            title="Song Info"
            data-testid="song-info-toggle"
            onClick={() => setShowSongInfo((v) => !v)}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
          </button>
          <button
            type="button"
            className={`btn btn-sm btn-icon ${isFullScreen ? 'btn-active' : ''}`}
            aria-pressed={isFullScreen}
            aria-label={isFullScreen ? 'Exit Full Screen' : 'Full Screen'}
            title={isFullScreen ? 'Exit Full Screen' : 'Full Screen'}
            data-testid="fullscreen-toggle"
            onClick={onToggleFullScreen}
          >
            {isFullScreen ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {showSongInfo && (
        <div className="reader-info-drawer" data-testid="song-info-drawer">
          <div className="reader-info-meta">
            <span className="reader-info-item" title={`Key: ${keyLabel}`}>
              <strong>Key:</strong> {keyLabel}
            </span>
            <span className="reader-info-sep" aria-hidden>·</span>
            <span className="reader-info-item" title={`Tuning: ${tuningLabel}`}>
              <strong>Tuning:</strong> {tuningLabel}
            </span>
            <span className="reader-info-sep" aria-hidden>·</span>
            <span className="reader-info-item" title={`Tempo: ${tempoLabel}`}>
              <strong>Tempo:</strong> {tempoLabel}
            </span>
            {song.notes && (
              <>
                <span className="reader-info-sep" aria-hidden>·</span>
                <span className="reader-info-notes" title={song.notes}>
                  <strong>Notes:</strong> {song.notes}
                </span>
              </>
            )}
          </div>
          <div className="reader-info-actions">
            <button
              type="button"
              className="btn btn-sm"
              popoverTarget="song-info-more-popover"
              data-testid="song-info-more"
            >
              More
            </button>
            <div
              id="song-info-more-popover"
              popover="auto"
              className="action-menu song-info-more-popover"
              data-testid="song-info-more-popover"
            >
              <div className="popover-detail-row">
                <strong>PDF:</strong> {document?.originalFileName ?? 'Unknown'} (pp. {startPage}–
                {endPage})
              </div>
              {song.sections.length > 0 && (
                <div className="popover-detail-row">
                  <strong>Sections:</strong>
                  <div className="popover-section-jumps">
                    {song.sections.map((sec) => {
                      const targetPage =
                        sec.page != null ? docPageToSongPage(sec.page, startPage, endPage) : null;
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          className="btn btn-sm"
                          disabled={targetPage == null}
                          popoverTarget="song-info-more-popover"
                          popoverTargetAction="hide"
                          onClick={() => {
                            if (targetPage != null) {
                              jumpToSongPage(targetPage);
                            }
                          }}
                        >
                          {sec.name}
                          {targetPage != null ? ` (p. ${targetPage})` : ''}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {song.notes ? (
                <div className="popover-detail-row popover-detail-notes">
                  <strong>Notes:</strong> {song.notes}
                </div>
              ) : (
                <div className="popover-detail-row muted">No notes</div>
              )}
            </div>
            <button type="button" className="btn btn-sm" disabled={isReadOnly} onClick={onEditSong}>
              Edit Song
            </button>
          </div>
        </div>
      )}

      <div ref={stageRef} className="pdf-stage">
        {loadError ? (
          <div
            className="center-card"
            data-testid="pdf-error"
            data-error-kind={loadError.kind}
          >
            <h2>
              {loadError.kind === 'missing'
                ? 'PDF File Missing'
                : loadError.kind === 'password'
                  ? 'Password-Protected PDF'
                  : loadError.kind === 'unavailable'
                    ? 'Library Unavailable'
                    : 'Unable to Display PDF'}
            </h2>
            <p className="muted">{loadError.message}</p>
            {document && (
              <p className="muted text-xs">
                Expected file: <code>{document.storedRelativePath}</code>
              </p>
            )}
            <div className="mt-3">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          </div>
        ) : !pdfDoc ? (
          <div className="pdf-loading muted">Loading PDF…</div>
        ) : viewState.viewMode === 'fit-width' ? (
          <div className="pdf-fitwidth-stack" data-testid="pdf-fitwidth-stack">
            {Array.from({ length: totalPages }, (_, idx) => {
              const songPage = idx + 1;
              const docPage = songPageToDocPage(songPage, startPage, endPage);
              return (
                <FitWidthPageSlot
                  key={`${documentId}-${docPage}`}
                  pdfDoc={pdfDoc}
                  docPage={docPage}
                  songPage={songPage}
                  containerWidth={stageSize.clientWidth}
                  zoomMode={viewState.zoomMode}
                  customZoom={viewState.zoom}
                  defaultPageDims={defaultPageDims}
                  onReportScale={handleFitWidthReportScale}
                  onSlotRendered={handleFitWidthSlotRendered}
                  registerEl={registerFitWidthEl}
                />
              );
            })}
          </div>
        ) : (
          <div
            className={`pdf-spread ${viewState.viewMode === 'two-page' ? 'two-page' : 'single'}`}
            data-testid="pdf-spread"
          >
            <canvas
              ref={leftCanvasRef}
              className="pdf-canvas"
              data-testid="pdf-canvas-left"
              data-song-page={visibleSongPages[0] ?? 1}
            />
            {viewState.viewMode === 'two-page' && visibleSongPages.length === 2 && (
              <canvas
                ref={rightCanvasRef}
                className="pdf-canvas"
                data-testid="pdf-canvas-right"
                data-song-page={visibleSongPages[1]}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
};
