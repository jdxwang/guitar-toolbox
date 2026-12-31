import fsPromises from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PDFDocument } from 'pdf-lib';

interface ParentPortLike {
  postMessage: (message: unknown) => void;
}

type WorkerOutboundMessage =
  | { type: 'read_complete' }
  | { type: 'result'; ok: true; pageCount: number }
  | { type: 'result'; ok: false; error: string };

function sendMessage(message: WorkerOutboundMessage): void {
  const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
  if (parentPort) {
    parentPort.postMessage(message);
  } else if (typeof process.send === 'function') {
    process.send(message);
  }
}

function checkMemoryLimit(maxRssMb: number): boolean {
  if (Number.isFinite(maxRssMb) && process.memoryUsage().rss > maxRssMb * 1024 * 1024) {
    sendMessage({
      type: 'result',
      ok: false,
      error: `Could not read PDF file: exceeded the ${maxRssMb} MB memory limit while parsing.`,
    });
    process.exit(0);
    return true;
  }
  return false;
}

function isPasswordError(err: unknown): boolean {
  if (err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'PasswordException') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /password/i.test(msg);
}

async function countPagesWithPdfJs(bytes: Buffer, maxRssMb: number): Promise<number | null> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    const nodeRequire =
      typeof require === 'function'
        ? require
        : createRequire(pathToFileURL(process.argv[1] ?? process.cwd()).href);
    const workerPath = nodeRequire.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  }
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    useWorkerFetch: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const pdfDoc = await loadingTask.promise;
    if (checkMemoryLimit(maxRssMb)) {
      return null;
    }
    return pdfDoc.numPages;
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

async function main(): Promise<void> {
  const filePath = process.argv[2];
  const maxBytes = Number(process.argv[3] ?? 512 * 1024 * 1024);
  const maxRssMb = Number(process.argv[4] ?? 1024);

  if (!filePath) {
    sendMessage({ type: 'result', ok: false, error: 'Missing PDF file path.' });
    process.exit(1);
    return;
  }

  try {
    const stat = await fsPromises.stat(filePath);
    if (!stat.isFile()) {
      sendMessage({
        type: 'result',
        ok: false,
        error: 'The selected PDF path is not a regular file.',
      });
      process.exit(0);
      return;
    }
    if (stat.size === 0) {
      sendMessage({ type: 'result', ok: false, error: 'The selected PDF file is empty.' });
      process.exit(0);
      return;
    }
    if (Number.isFinite(maxBytes) && stat.size > maxBytes) {
      const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
      sendMessage({
        type: 'result',
        ok: false,
        error: `The selected PDF file exceeds the maximum supported size (${limitMb} MB).`,
      });
      process.exit(0);
      return;
    }

    const bytes = await fsPromises.readFile(filePath);
    if (bytes.byteLength === 0) {
      sendMessage({ type: 'result', ok: false, error: 'The selected PDF file is empty.' });
      process.exit(0);
      return;
    }

    // Signal the main process that disk/network I/O is finished so the parse timer starts now
    sendMessage({ type: 'read_complete' });

    let needsPdfJs = false;
    let pdfLibError: unknown = null;
    try {
      const doc = await PDFDocument.load(bytes, {
        ignoreEncryption: true,
        updateMetadata: false,
      });
      if (checkMemoryLimit(maxRssMb)) {
        return;
      }
      if (doc.isEncrypted) {
        needsPdfJs = true;
      } else {
        const count = doc.getPageCount();
        if (count < 1) {
          sendMessage({ type: 'result', ok: false, error: 'The selected PDF has no pages.' });
          process.exit(0);
          return;
        }
        sendMessage({ type: 'result', ok: true, pageCount: count });
        process.exit(0);
        return;
      }
    } catch (err) {
      pdfLibError = err;
      needsPdfJs = true;
    }

    if (needsPdfJs) {
      try {
        const count = await countPagesWithPdfJs(bytes, maxRssMb);
        if (count === null) {
          return;
        }
        if (count < 1) {
          sendMessage({ type: 'result', ok: false, error: 'The selected PDF has no pages.' });
          process.exit(0);
          return;
        }
        sendMessage({ type: 'result', ok: true, pageCount: count });
        process.exit(0);
        return;
      } catch (pdfJsErr) {
        if (isPasswordError(pdfJsErr)) {
          sendMessage({
            type: 'result',
            ok: false,
            error:
              'This PDF is password-protected and cannot be imported. Remove the password from the PDF and try again.',
          });
          process.exit(0);
          return;
        }
        const finalErr = pdfLibError ?? pdfJsErr;
        const detail = finalErr instanceof Error ? finalErr.message : String(finalErr);
        sendMessage({ type: 'result', ok: false, error: `Could not read PDF file: ${detail}` });
        process.exit(0);
        return;
      }
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    sendMessage({ type: 'result', ok: false, error: `Could not read PDF file: ${detail}` });
    process.exit(0);
  }
}

void main();
