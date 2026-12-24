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
  songPageToDocPage,
  stepSongPage,
  stepZoom,
  type PageDimensions,
  type PdfViewMode,
  type PdfZoomMode,
  type SongViewState,
} from '../../core/pdfReader';
import type { CustomTuning, DocumentRecord, SongRecord } from '../../core/schemas';
import { openLibraryPdf, type PdfErrorKind } from '../lib/pdfLoader';

interface PdfReaderProps {
  song: SongRecord;
  document: DocumentRecord | null;
  customTunings: CustomTuning[];
  selectedSectionId: string;
  onSelectSection: (sectionId: string) => void;
  onRegisterJump?: (jumpFn: ((songPage: number) => void) | null) => void;
  shortcutsDisabled: boolean;
  isReadOnly: boolean;
  songHasHistory: boolean;
  isFullScreen: boolean;
  onToggleFullScreen: () => void;
  onEditSong: () => void;
  onToggleArchive: () => void;
  onRequestDelete: () => void;
  /** Shown at the left of the toolbar, before the song title */
  toolbarStart?: React.ReactNode;
}

const MAX_CACHE_ENTRIES = 10;
const TWO_PAGE_GAP_PX = 16;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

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
  onBecomeVisible: (songPage: number) => void;
  registerEl: (songPage: number, el: HTMLDivElement | null) => void;
}

const FitWidthPageSlot: React.FC<FitWidthPageSlotProps> = ({
  pdfDoc,
  docPage,
  songPage,
  containerWidth,
  zoomMode,
  customZoom,
  onBecomeVisible,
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

    const activeObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.4) {
            onBecomeVisible(songPage);
          }
        }
      },
      { threshold: [0.4, 0.7] }
    );
    activeObserver.observe(el);

    return () => {
      loadObserver.disconnect();
      activeObserver.disconnect();
    };
  }, [songPage, onBecomeVisible]);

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
        const dpr = getDpr();
        const { canvas: offscreen, cssWidth, cssHeight } = await renderPageToOffscreenCanvas(
          pdfDoc,
          docPage,
          scale,
          dpr
        );
        if (cancelled || !canvasRef.current) return;
        blitCanvas(canvasRef.current, offscreen, cssWidth, cssHeight);
      } catch {
        // Ignore cancelled renders
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [nearViewport, pdfDoc, docPage, containerWidth, zoomMode, customZoom]);

  const minHeight = dims
    ? Math.round(
        (dims.height / dims.width) * Math.max(200, containerWidth - 32) * (zoomMode === 'custom' ? customZoom : 1)
      )
    : 520;

  return (
    <div
      ref={setRef}
      className="pdf-fitwidth-page"
      data-song-page={songPage}
      style={{ minHeight: Math.min(1400, Math.max(260, minHeight)) }}
    >
      <canvas ref={canvasRef} className="pdf-canvas" data-testid={`pdf-canvas-page-${songPage}`} />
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
  songHasHistory,
  isFullScreen,
  onToggleFullScreen,
  onEditSong,
  onToggleArchive,
  onRequestDelete,
  toolbarStart,
}) => {
  const attachment = song.attachments[0];
  const documentId = attachment?.documentId ?? '';
  const startPage = attachment?.startPage ?? 1;
  const endPage = attachment?.endPage ?? 1;
  const totalPages = Math.max(1, endPage - startPage + 1);

  const [viewState, setViewState] = useState<SongViewState>(DEFAULT_SONG_VIEW_STATE);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [showSongInfo, setShowSongInfo] = useState(false);
  const [effectiveScale, setEffectiveScale] = useState<number>(1);
  const [renderCount, setRenderCount] = useState<number>(0);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [pdfLoad, setPdfLoad] = useState<{
    docId: string;
    pdfDoc: PDFDocumentProxy | null;
    error: { kind: PdfErrorKind; message: string } | null;
  }>({ docId: documentId, pdfDoc: null, error: null });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 900,
    height: 650,
  });

  const leftCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fitWidthSlotEls = useRef<Map<number, HTMLDivElement>>(new Map());

  // Offscreen rendered canvas cache (LRU bounded)
  const canvasCacheRef = useRef<
    Map<string, { canvas: HTMLCanvasElement; cssWidth: number; cssHeight: number }>
  >(new Map());
  const dimsCacheRef = useRef<Map<number, PageDimensions>>(new Map());

  const pdfDoc = pdfLoad.docId === documentId ? pdfLoad.pdfDoc : null;
  const loadError = pdfLoad.docId === documentId ? pdfLoad.error : null;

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
      if (nextWidth > 0 && nextHeight > 0) {
        hasMeasured = true;
        setStageSize((prev) =>
          prev.width === nextWidth && prev.height === nextHeight
            ? prev
            : { width: nextWidth, height: nextHeight }
        );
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

  // Load persisted view state for this song (component is keyed by song.id)
  useEffect(() => {
    let active = true;
    window.guitarToolbox
      .getSongViewState(song.id)
      .then((saved) => {
        if (!active) return;
        if (saved) {
          setViewState({
            page: normalizePageForView(saved.page, totalPages, saved.viewMode),
            zoom: saved.zoom,
            viewMode: saved.viewMode,
            zoomMode: saved.zoomMode ?? 'fit-page',
          });
        } else {
          setViewState({ ...DEFAULT_SONG_VIEW_STATE, page: 1 });
        }
        setStateLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setViewState({ ...DEFAULT_SONG_VIEW_STATE, page: 1 });
        setStateLoaded(true);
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
      void window.guitarToolbox.saveSongViewState(songId, snapshot);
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

  const scrollToFitWidthPage = useCallback((songPage: number) => {
    const el = fitWidthSlotEls.current.get(songPage);
    if (el) {
      el.scrollIntoView({ behavior: 'auto', block: 'start' });
    }
  }, []);

  // Handle section jumps from bottom bar or song info
  const jumpToSongPage = useCallback(
    (targetSongPage: number) => {
      const clamped = clampSongPage(targetSongPage, totalPages);
      setViewState((prev) => {
        if (prev.viewMode === 'fit-width') {
          requestAnimationFrame(() => scrollToFitWidthPage(clamped));
        }
        return {
          ...prev,
          page: normalizePageForView(clamped, totalPages, prev.viewMode),
        };
      });
    },
    [totalPages, scrollToFitWidthPage]
  );

  useEffect(() => {
    onRegisterJump?.(jumpToSongPage);
    return () => onRegisterJump?.(null);
  }, [onRegisterJump, jumpToSongPage]);

  const navigate = useCallback(
    (direction: -1 | 1) => {
      setViewState((prev) => {
        const nextPage = stepSongPage(prev.page, totalPages, prev.viewMode, direction);
        if (nextPage === prev.page) return prev;
        if (prev.viewMode === 'fit-width') {
          requestAnimationFrame(() => scrollToFitWidthPage(nextPage));
        }
        return { ...prev, page: nextPage };
      });
    },
    [totalPages, scrollToFitWidthPage]
  );

  // Keyboard shortcuts: Right/PageDown (next), Left/PageUp (prev)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutsDisabled || isTypingTarget(e.target)) return;
      if (window.document.querySelector(':popover-open')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        navigate(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        navigate(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutsDisabled, navigate]);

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
    setViewState((prev) => ({
      ...prev,
      viewMode: nextMode,
      page: normalizePageForView(prev.page, totalPages, nextMode),
      zoomMode: nextMode === 'fit-width' ? 'fit-width' : prev.zoomMode,
    }));
  };

  const handleZoomStep = (direction: -1 | 1) => {
    const nextZoom = stepZoom(effectiveScale, direction);
    setViewState((prev) => ({
      ...prev,
      zoomMode: 'custom',
      zoom: nextZoom,
    }));
    setEffectiveScale(nextZoom);
  };

  const handleFitMode = (mode: 'fit-page' | 'fit-width') => {
    setViewState((prev) => ({
      ...prev,
      zoomMode: mode,
    }));
  };

  const handleFitWidthVisiblePage = useCallback((songPage: number) => {
    setViewState((prev) => (prev.page === songPage ? prev : { ...prev, page: songPage }));
  }, []);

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

  return (
    <div className="reader-root" data-testid="pdf-reader">
      <div className="reader-toolbar">
        <div className="reader-toolbar-group" style={{ minWidth: 0 }}>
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

        <div className="reader-toolbar-group">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!canGoPrev}
            onClick={() => navigate(-1)}
            aria-label="Previous page"
          >
            ← Prev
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
            className="btn btn-sm"
            disabled={!canGoNext}
            onClick={() => navigate(1)}
            aria-label="Next page"
          >
            Next →
          </button>
          {song.sections.length > 0 && (
            <>
              <div className="bottom-divider" />
              <label className="reader-section">
                <span className="muted">Section:</span>
                <select
                  className="select"
                  aria-label="Section"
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
              </label>
            </>
          )}
        </div>

        <div className="reader-toolbar-group">
          <div className="segmented" role="group" aria-label="View mode">
            <button
              type="button"
              className={`btn btn-sm ${viewState.viewMode === 'single' ? 'btn-primary' : ''}`}
              onClick={() => handleViewModeChange('single')}
            >
              Single
            </button>
            <button
              type="button"
              className={`btn btn-sm ${viewState.viewMode === 'two-page' ? 'btn-primary' : ''}`}
              onClick={() => handleViewModeChange('two-page')}
            >
              Two-Page
            </button>
            <button
              type="button"
              className={`btn btn-sm ${viewState.viewMode === 'fit-width' ? 'btn-primary' : ''}`}
              onClick={() => handleViewModeChange('fit-width')}
            >
              Fit Width
            </button>
          </div>

          <div className="bottom-divider" />

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => handleZoomStep(-1)}
            aria-label="Zoom out"
            title="Zoom out"
          >
            −
          </button>
          <span className="reader-zoom-readout" data-testid="zoom-readout">
            {Math.round(effectiveScale * 100)}%
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => handleZoomStep(1)}
            aria-label="Zoom in"
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            className={`btn btn-sm ${viewState.zoomMode === 'fit-page' && viewState.viewMode !== 'fit-width' ? 'btn-primary' : ''}`}
            disabled={viewState.viewMode === 'fit-width'}
            onClick={() => handleFitMode('fit-page')}
          >
            Fit Page
          </button>
          <button
            type="button"
            className={`btn btn-sm ${viewState.zoomMode === 'fit-width' ? 'btn-primary' : ''}`}
            onClick={() => handleFitMode('fit-width')}
          >
            Fit Width Zoom
          </button>

          <div className="bottom-divider" />

          <button
            type="button"
            className={`btn btn-sm ${showSongInfo ? 'btn-primary' : ''}`}
            onClick={() => setShowSongInfo((v) => !v)}
          >
            Song Info
          </button>
          <button type="button" className="btn btn-sm" onClick={onToggleFullScreen}>
            {isFullScreen ? 'Exit Full Screen' : 'Full Screen'}
          </button>
        </div>
      </div>

      {showSongInfo && (
        <div className="reader-info-drawer" data-testid="song-info-drawer">
          <div className="reader-info-meta">
            <span>
              <strong>PDF:</strong> {document?.originalFileName ?? 'Unknown'} (pp. {startPage}–
              {endPage})
            </span>
            <span>
              <strong>Key:</strong> {song.key ? `${song.key.tonic} ${scaleName}` : 'Not set'}
            </span>
            <span>
              <strong>Tuning:</strong>{' '}
              {tuningMeta ? tuningMeta.name : song.tuningId ?? 'Not set'}
              {song.capo > 0 ? ` · Capo ${song.capo}` : ''}
            </span>
            <span>
              <strong>Tempo:</strong> {song.targetBpm ? `${song.targetBpm} BPM` : '—'}
              {song.timeSignature
                ? ` · ${song.timeSignature.beats}/${song.timeSignature.unit}`
                : ''}
            </span>
            {song.sections.length > 0 && (
              <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <strong>Sections:</strong>
                {song.sections.map((sec) => (
                  <button
                    key={sec.id}
                    type="button"
                    className="btn btn-sm"
                    disabled={sec.page == null}
                    onClick={() => {
                      if (sec.page != null) {
                        jumpToSongPage(docPageToSongPage(sec.page, startPage, endPage));
                      }
                    }}
                  >
                    {sec.name}
                    {sec.page != null
                      ? ` (p. ${docPageToSongPage(sec.page, startPage, endPage)})`
                      : ''}
                  </button>
                ))}
              </span>
            )}
            {song.notes && (
              <span>
                <strong>Notes:</strong> {song.notes}
              </span>
            )}
          </div>
          <div className="reader-info-actions">
            <button type="button" className="btn btn-sm" disabled={isReadOnly} onClick={onEditSong}>
              Edit Song
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={isReadOnly}
              onClick={onToggleArchive}
            >
              {song.archived ? 'Unarchive' : 'Archive'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={isReadOnly || songHasHistory}
              title={
                songHasHistory
                  ? 'Songs with practice history cannot be permanently deleted; archive instead.'
                  : 'Permanently delete this song'
              }
              onClick={onRequestDelete}
            >
              Delete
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
              <p className="muted" style={{ fontSize: 12 }}>
                Expected file: <code>{document.storedRelativePath}</code>
              </p>
            )}
            <div style={{ marginTop: 14 }}>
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
                  containerWidth={stageSize.width}
                  zoomMode={viewState.zoomMode}
                  customZoom={viewState.zoom}
                  onBecomeVisible={handleFitWidthVisiblePage}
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
