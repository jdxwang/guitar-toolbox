import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type PdfErrorKind = 'missing' | 'password' | 'damaged';

export class PdfLoadError extends Error {
  readonly kind: PdfErrorKind;

  constructor(kind: PdfErrorKind, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'PdfLoadError';
    this.kind = kind;
  }
}

export function classifyPdfError(err: unknown): PdfLoadError {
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
  return new PdfLoadError(
    'damaged',
    'This PDF appears to be damaged or unreadable and cannot be displayed.',
    err
  );
}

class IpcPdfRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly documentId: string;

  constructor(documentId: string, length: number) {
    super(length, null);
    this.documentId = documentId;
  }

  override requestDataRange(begin: number, end: number): void {
    window.guitarToolbox
      .readDocumentPdfRange(this.documentId, begin, end)
      .then((chunk) => {
        this.onDataRange(begin, chunk);
      })
      .catch(() => {
        // Closing transport on read failure aborts PDF.js cleanly without hanging
        this.abort();
      });
  }
}

export interface OpenedPdfHandle {
  doc: PDFDocumentProxy;
  destroy: () => Promise<void>;
}

/**
 * Opens a library PDF via byte-range transport so large songbooks only read
 * the exact pages requested instead of loading the entire file upfront.
 */
export async function openLibraryPdf(documentId: string): Promise<OpenedPdfHandle> {
  let fileSize: number;
  try {
    const info = await window.guitarToolbox.getDocumentPdfInfo(documentId);
    fileSize = info.fileSize;
  } catch (err) {
    throw classifyPdfError(err);
  }

  if (fileSize <= 0) {
    throw new PdfLoadError('damaged', 'This PDF file is empty and cannot be displayed.');
  }

  const transport = new IpcPdfRangeTransport(documentId, fileSize);
  const loadingTask: PDFDocumentLoadingTask = pdfjsLib.getDocument({
    range: transport,
    rangeChunkSize: 65536,
    disableAutoFetch: true,
    disableStream: true,
    enableXfa: false,
    useWorkerFetch: false,
  });

  try {
    const doc = await loadingTask.promise;
    return {
      doc,
      destroy: async () => {
        await loadingTask.destroy().catch(() => {});
      },
    };
  } catch (err) {
    await loadingTask.destroy().catch(() => {});
    throw classifyPdfError(err);
  }
}
