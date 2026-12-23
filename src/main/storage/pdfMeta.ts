import { fork } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

export const MAX_PDF_IMPORT_BYTES = 512 * 1024 * 1024;
export const DEFAULT_PDF_PARSE_TIMEOUT_MS = 15_000;
export const DEFAULT_PDF_READ_MIN_TIMEOUT_MS = 30_000;
export const DEFAULT_PDF_READ_MIN_BYTES_PER_SEC = 5 * 1024 * 1024; // 5 MB/s conservative floor
export const DEFAULT_PDF_PARSE_MAX_RSS_MB = 1024;
export const PDF_HELPER_SERVICE_NAME = 'pdf-page-counter';
const MEMORY_POLL_INTERVAL_MS = 50;

export interface GetPdfPageCountOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxMemoryMb?: number;
}

type WorkerOutboundMessage =
  | { type: 'read_complete' }
  | { type: 'result'; ok: true; pageCount: number }
  | { type: 'result'; ok: false; error: string };

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function isWorkerOutboundMessage(value: unknown): value is WorkerOutboundMessage {
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (rec.type === 'read_complete') {
    return true;
  }
  if (rec.type === 'result') {
    if (rec.ok === true) {
      return typeof rec.pageCount === 'number' && Number.isInteger(rec.pageCount);
    }
    if (rec.ok === false) {
      return typeof rec.error === 'string';
    }
  }
  return false;
}

function computeReadTimeoutMs(fileSizeBytes: number, parseTimeoutMs: number): number {
  const scaledMs = Math.ceil(fileSizeBytes / DEFAULT_PDF_READ_MIN_BYTES_PER_SEC) * 1000;
  return Math.max(DEFAULT_PDF_READ_MIN_TIMEOUT_MS, parseTimeoutMs, scaledMs);
}

function countPagesInElectronUtilityProcess(
  filePath: string,
  fileSizeBytes: number,
  maxBytes: number,
  parseTimeoutMs: number,
  maxRssMb: number
): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { app, utilityProcess } = require('electron') as typeof import('electron');
  const workerPath = path.join(__dirname, 'pdfPageCountWorker.js');
  const maxRssKb = maxRssMb * 1024;
  const readTimeoutMs = computeReadTimeoutMs(fileSizeBytes, parseTimeoutMs);

  return new Promise<number>((resolve, reject) => {
    let settled = false;
    const child = utilityProcess.fork(workerPath, [filePath, String(maxBytes), String(maxRssMb)], {
      execArgv: [`--max-old-space-size=${maxRssMb}`],
      serviceName: PDF_HELPER_SERVICE_NAME,
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    let memInterval: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (memInterval) {
        clearInterval(memInterval);
        memInterval = null;
      }
      try {
        child.kill();
      } catch {
        // Process may already have exited
      }
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const armTimer = (ms: number, message: string) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        finish(() => reject(new Error(message)));
      }, ms);
    };

    // Start with a file-size-scaled read timeout; reset to parseTimeoutMs once file is read
    armTimer(
      readTimeoutMs,
      'Timed out while reading PDF file from disk. Check your connection to the library or source drive.'
    );

    // Monitor total process memory (including native/ArrayBuffer decompression buffers)
    memInterval = setInterval(() => {
      if (settled) return;
      const pid = child.pid;
      if (typeof pid !== 'number') return;
      try {
        const metrics = app.getAppMetrics();
        const helperMetric = metrics.find((m) => m.pid === pid);
        if (helperMetric && helperMetric.memory.workingSetSize > maxRssKb) {
          finish(() =>
            reject(
              new Error(
                `Could not read PDF file: exceeded the ${maxRssMb} MB memory limit while parsing.`
              )
            )
          );
        }
      } catch {
        // Ignore transient metric read failures
      }
    }, MEMORY_POLL_INTERVAL_MS);

    child.on('message', (msg: unknown) => {
      if (!isWorkerOutboundMessage(msg)) {
        finish(() => reject(new Error('Could not read PDF file: unexpected parser response.')));
        return;
      }
      if (msg.type === 'read_complete') {
        armTimer(
          parseTimeoutMs,
          'Timed out while reading PDF file. The file may be damaged or too complex.'
        );
        return;
      }
      if (msg.ok) {
        finish(() => resolve(msg.pageCount));
      } else {
        finish(() => reject(new Error(msg.error)));
      }
    });

    child.on('exit', () => {
      finish(() =>
        reject(
          new Error(
            'Could not read PDF file: parser exited unexpectedly (file may be damaged or require too much memory).'
          )
        )
      );
    });
  });
}

function resolveNodeWorkerPath(): string {
  const sourcePath = path.join(__dirname, 'pdfPageCountWorker.ts');
  if (fs.existsSync(sourcePath)) {
    return sourcePath;
  }
  return path.resolve(__dirname, '../../../dist/main/pdfPageCountWorker.js');
}

function countPagesInNodeChildProcess(
  filePath: string,
  fileSizeBytes: number,
  maxBytes: number,
  parseTimeoutMs: number,
  maxRssMb: number
): Promise<number> {
  const workerPath = resolveNodeWorkerPath();
  const readTimeoutMs = computeReadTimeoutMs(fileSizeBytes, parseTimeoutMs);

  return new Promise<number>((resolve, reject) => {
    let settled = false;
    const child = fork(workerPath, [filePath, String(maxBytes), String(maxRssMb)], {
      execArgv: [`--max-old-space-size=${maxRssMb}`],
      stdio: 'ignore',
    });

    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGKILL');
      }
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };

    const armTimer = (ms: number, message: string) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        finish(() => reject(new Error(message)));
      }, ms);
    };

    armTimer(
      readTimeoutMs,
      'Timed out while reading PDF file from disk. Check your connection to the library or source drive.'
    );

    child.on('message', (msg: unknown) => {
      if (!isWorkerOutboundMessage(msg)) {
        finish(() => reject(new Error('Could not read PDF file: unexpected parser response.')));
        return;
      }
      if (msg.type === 'read_complete') {
        armTimer(
          parseTimeoutMs,
          'Timed out while reading PDF file. The file may be damaged or too complex.'
        );
        return;
      }
      if (msg.ok) {
        finish(() => resolve(msg.pageCount));
      } else {
        finish(() => reject(new Error(msg.error)));
      }
    });

    child.on('error', (err) => {
      finish(() =>
        reject(
          new Error(
            `Could not read PDF file: ${err instanceof Error ? err.message : String(err)}`,
            { cause: err }
          )
        )
      );
    });

    child.on('exit', () => {
      finish(() =>
        reject(
          new Error(
            'Could not read PDF file: parser exited unexpectedly (file may be damaged or require too much memory).'
          )
        )
      );
    });
  });
}

export async function getPdfPageCount(
  filePath: string,
  options?: GetPdfPageCountOptions
): Promise<number> {
  const maxBytes = options?.maxBytes ?? MAX_PDF_IMPORT_BYTES;
  const parseTimeoutMs = options?.timeoutMs ?? DEFAULT_PDF_PARSE_TIMEOUT_MS;
  const maxRssMb = options?.maxMemoryMb ?? DEFAULT_PDF_PARSE_MAX_RSS_MB;

  const stat = await fsPromises.stat(filePath);
  if (!stat.isFile()) {
    throw new Error('The selected PDF path is not a regular file.');
  }
  if (stat.size === 0) {
    throw new Error('The selected PDF file is empty.');
  }
  if (stat.size > maxBytes) {
    const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    throw new Error(`The selected PDF file exceeds the maximum supported size (${limitMb} MB).`);
  }

  if (typeof process.versions.electron === 'string') {
    return countPagesInElectronUtilityProcess(
      filePath,
      stat.size,
      maxBytes,
      parseTimeoutMs,
      maxRssMb
    );
  }
  return countPagesInNodeChildProcess(filePath, stat.size, maxBytes, parseTimeoutMs, maxRssMb);
}
