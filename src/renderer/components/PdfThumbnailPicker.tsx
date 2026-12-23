import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfThumbnailPickerProps {
  documentId: string;
  pageCount: number;
  startPage: number;
  endPage: number;
  onSelectRange: (startPage: number, endPage: number) => void;
}

interface ThumbnailTileProps {
  pdfDoc: PDFDocumentProxy | null;
  pageNumber: number;
  inRange: boolean;
  isStart: boolean;
  isEnd: boolean;
  onClick: () => void;
}

const ThumbnailTile: React.FC<ThumbnailTileProps> = ({
  pdfDoc,
  pageNumber,
  inRange,
  isStart,
  isEnd,
  onClick,
}) => {
  const tileRef = useRef<HTMLButtonElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [rendered, setRendered] = useState(false);

  useEffect(() => {
    const el = tileRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '120px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !pdfDoc || rendered) return;
    let cancelled = false;

    async function renderThumb() {
      if (!pdfDoc) return;
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(80 / baseViewport.width, 104 / baseViewport.height);
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        await page.render({ canvasContext: ctx, canvas, viewport }).promise;
        if (!cancelled) {
          setRendered(true);
        }
      } catch {
        // Ignore cancelled/failed individual thumbnail renders
      }
    }

    void renderThumb();
    return () => {
      cancelled = true;
    };
  }, [visible, pdfDoc, pageNumber, rendered]);

  const badgeText =
    isStart && isEnd ? `${pageNumber} (Start/End)` : isStart ? `${pageNumber} (Start)` : isEnd ? `${pageNumber} (End)` : `${pageNumber}`;

  return (
    <button
      ref={tileRef}
      type="button"
      className={`thumb-tile ${inRange ? 'in-range' : ''}`}
      onClick={onClick}
      aria-label={`Page ${pageNumber}`}
    >
      <div className="thumb-canvas-wrap">
        <canvas ref={canvasRef} />
      </div>
      <span className="thumb-label">{badgeText}</span>
    </button>
  );
};

export const PdfThumbnailPicker: React.FC<PdfThumbnailPickerProps> = ({
  documentId,
  pageCount,
  startPage,
  endPage,
  onSelectRange,
}) => {
  const [loadedState, setLoadedState] = useState<{
    docId: string;
    pdfDoc: PDFDocumentProxy | null;
    error: string | null;
  }>({ docId: documentId, pdfDoc: null, error: null });
  const [pickStage, setPickStage] = useState<'start' | 'end'>('start');

  const pdfDoc = loadedState.docId === documentId ? loadedState.pdfDoc : null;
  const error = loadedState.docId === documentId ? loadedState.error : null;

  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;

    async function load() {
      try {
        const bytes = await window.guitarToolbox.readDocumentPdfBytes(documentId);
        if (cancelled) return;
        loadingTask = pdfjsLib.getDocument({ data: bytes });
        const loadedDoc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setLoadedState({ docId: documentId, pdfDoc: loadedDoc, error: null });
      } catch (err) {
        if (!cancelled) {
          setLoadedState({
            docId: documentId,
            pdfDoc: null,
            error: err instanceof Error ? err.message : 'Could not render PDF thumbnails',
          });
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [documentId]);

  const handleTileClick = (page: number) => {
    if (pickStage === 'start') {
      const nextEnd = page > endPage ? page : endPage;
      onSelectRange(page, nextEnd);
      setPickStage('end');
    } else {
      if (page < startPage) {
        onSelectRange(page, startPage);
      } else {
        onSelectRange(startPage, page);
      }
      setPickStage('start');
    }
  };

  if (error) {
    return <div className="error-text">Thumbnails unavailable: {error}</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div className="muted" style={{ fontSize: 12 }}>
        Click a thumbnail to set the{' '}
        <strong>{pickStage === 'start' ? 'first page' : 'last page'}</strong>, or type page numbers
        above.
      </div>
      <div className="thumb-grid" data-testid="pdf-thumbnail-grid">
        {Array.from({ length: pageCount }, (_, idx) => {
          const page = idx + 1;
          return (
            <ThumbnailTile
              key={`${documentId}-${page}`}
              pdfDoc={pdfDoc}
              pageNumber={page}
              inRange={page >= startPage && page <= endPage}
              isStart={page === startPage}
              isEnd={page === endPage}
              onClick={() => handleTileClick(page)}
            />
          );
        })}
      </div>
    </div>
  );
};
