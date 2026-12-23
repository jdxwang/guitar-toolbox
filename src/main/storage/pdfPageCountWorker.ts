import fsPromises from 'node:fs/promises';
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

    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    if (Number.isFinite(maxRssMb) && process.memoryUsage().rss > maxRssMb * 1024 * 1024) {
      sendMessage({
        type: 'result',
        ok: false,
        error: `Could not read PDF file: exceeded the ${maxRssMb} MB memory limit while parsing.`,
      });
      process.exit(0);
      return;
    }
    const count = doc.getPageCount();
    if (count < 1) {
      sendMessage({ type: 'result', ok: false, error: 'The selected PDF has no pages.' });
      process.exit(0);
      return;
    }
    sendMessage({ type: 'result', ok: true, pageCount: count });
    process.exit(0);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    sendMessage({ type: 'result', ok: false, error: `Could not read PDF file: ${detail}` });
    process.exit(0);
  }
}

void main();
