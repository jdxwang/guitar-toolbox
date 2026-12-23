import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type PdfErrorKind = 'missing' | 'password' | 'unavailable' | 'damaged';

export class PdfLoadError extends Error {
  readonly kind: PdfErrorKind;

  constructor(kind: PdfErrorKind, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'PdfLoadError';
    this.kind = kind;
  }
}

const UNAVAILABLE_ERROR_PATTERN =
  /\b(EIO|ETIMEDOUT|ENOTCONN|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EBUSY|EAGAIN|ESTALE|ENXIO|EACCES|EPERM)\b|timed?\s*out|unreachable|disconnect/i;

export function classifyPdfError(
  err: unknown,
  options?: { isReadFailure?: boolean }
): PdfLoadError {
  if (err instanceof PdfLoadError) return err;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';

  if (rawMessage.includes('PDF_MISSING') || rawMessage.includes('ENOENT')) {
    return new PdfLoadError(
      'missing',
      'This PDF file is missing from the library folder. Check that the file has not been moved or deleted.',
      err
    );
  }
  if (
    name === 'PasswordException' ||
    /password/i.test(rawMessage) ||
    /encrypted/i.test(rawMessage)
  ) {
    return new PdfLoadError(
      'password',
      'This PDF is password-protected and cannot be displayed. Remove the password from the PDF and re-import it.',
      err
    );
  }
  if (options?.isReadFailure || UNAVAILABLE_ERROR_PATTERN.test(rawMessage)) {
    return new PdfLoadError(
      'unavailable',
      "Can't reach the library. Check the drive and retry.",
      err
    );
  }
  return new PdfLoadError(
    'damaged',
    'This PDF appears to be damaged or unreadable and cannot be displayed.',
    err
  );
}

const RANGE_RETRY_DELAYS_MS = [200, 500];
const MAX_IPC_RANGE_BYTES = 1024 * 1024;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

class IpcPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly documentId: string;
  private readonly onFatalError: (err: unknown) => void;
  private closed = false;

  constructor(documentId: string, length: number, onFatalError: (err: unknown) => void) {
    super(length, null);
    this.documentId = documentId;
    this.onFatalError = onFatalError;
  }

  markClosed(): void {
    this.closed = true;
  }

  override requestDataRange(begin: number, end: number): void {
    void this.fetchRangeChunked(begin, end);
  }

  private async fetchRangeChunked(begin: number, end: number): Promise<void> {
    const totalLength = Math.max(0, end - begin);
    if (totalLength <= MAX_IPC_RANGE_BYTES) {
      const chunk = await this.fetchSliceWithRetry(begin, end);
      if (chunk !== null && !this.closed) {
        this.onDataRange(begin, chunk);
      }
      return;
    }

    const parts: Uint8Array[] = [];
    let totalBytes = 0;
    let cursor = begin;
    while (cursor < end) {
      if (this.closed) return;
      const sliceEnd = Math.min(end, cursor + MAX_IPC_RANGE_BYTES);
      const chunk = await this.fetchSliceWithRetry(cursor, sliceEnd);
      if (chunk === null) return;
      parts.push(chunk);
      totalBytes += chunk.byteLength;
      if (chunk.byteLength < sliceEnd - cursor) {
        break;
      }
      cursor = sliceEnd;
    }

    if (this.closed) return;
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of parts) {
      combined.set(part, offset);
      offset += part.byteLength;
    }
    this.onDataRange(begin, combined);
  }

  private async fetchSliceWithRetry(begin: number, end: number): Promise<Uint8Array | null> {
    let lastError: unknown;
    const totalAttempts = RANGE_RETRY_DELAYS_MS.length + 1;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      if (this.closed) return null;
      try {
        const chunk = await window.guitarToolbox.readDocumentPdfRange(
          this.documentId,
          begin,
          end
        );
        if (this.closed) return null;
        return chunk;
      } catch (err) {
        lastError = err;
        const waitMs = RANGE_RETRY_DELAYS_MS[attempt];
        if (waitMs !== undefined && !this.closed) {
          await delay(waitMs);
        }
      }
    }

    if (!this.closed) {
      this.closed = true;
      this.onFatalError(lastError);
    }
    return null;
  }
}

export interface OpenedPdfHandle {
  doc: PDFDocumentProxy;
  destroy: () => Promise<void>;
}

export interface OpenLibraryPdfOptions {
  onError?: (err: PdfLoadError) => void;
}

function resolvePdfjsAssetUrl(subdir: 'wasm' | 'cmaps' | 'standard_fonts'): string {
  return new URL(`./pdfjs/${subdir}/`, window.location.href).href;
}

/**
 * Opens a library PDF via byte-range transport so large songbooks only read
 * the exact pages requested instead of loading the entire file upfront.
 */
export async function openLibraryPdf(
  documentId: string,
  options?: OpenLibraryPdfOptions
): Promise<OpenedPdfHandle> {
  let fileSize: number;
  try {
    const info = await window.guitarToolbox.getDocumentPdfInfo(documentId);
    fileSize = info.fileSize;
  } catch (err) {
    throw classifyPdfError(err, { isReadFailure: true });
  }

  if (fileSize <= 0) {
    throw new PdfLoadError('damaged', 'This PDF file is empty and cannot be displayed.');
  }

  let fatalHandled = false;
  let loadingTask: PDFDocumentLoadingTask | null = null;

  const transport = new IpcPdfRangeTransport(documentId, fileSize, (err) => {
    if (fatalHandled) return;
    fatalHandled = true;
    const classified = classifyPdfError(err, { isReadFailure: true });
    if (loadingTask) {
      void loadingTask.destroy().catch(() => {});
    }
    options?.onError?.(classified);
  });

  loadingTask = pdfjsLib.getDocument({
    range: transport,
    rangeChunkSize: 65536,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    useWorkerFetch: false,
    wasmUrl: resolvePdfjsAssetUrl('wasm'),
    cMapUrl: resolvePdfjsAssetUrl('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: resolvePdfjsAssetUrl('standard_fonts'),
  });

  try {
    const doc = await loadingTask.promise;
    return {
      doc,
      destroy: async () => {
        transport.markClosed();
        await loadingTask.destroy().catch(() => {});
      },
    };
  } catch (err) {
    transport.markClosed();
    await loadingTask.destroy().catch(() => {});
    throw classifyPdfError(err);
  }
}
