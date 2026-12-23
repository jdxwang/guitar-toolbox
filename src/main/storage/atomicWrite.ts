import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const MAX_RENAME_ATTEMPTS = 5;
const RENAME_RETRY_DELAY_MS = 25;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Renames a file or folder, retrying briefly when Windows reports it as in use
 * (e.g. while antivirus or a sync client scans freshly written files).
 */
export async function renameWithRetry(fromPath: string, toPath: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RENAME_ATTEMPTS; attempt += 1) {
    try {
      await fs.rename(fromPath, toPath);
      return;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code && RETRYABLE_RENAME_CODES.has(code) && attempt < MAX_RENAME_ATTEMPTS) {
        await sleep(RENAME_RETRY_DELAY_MS * attempt);
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

/**
 * Writes UTF-8 text atomically:
 * 1. Write to a temporary file in the same directory
 * 2. Flush to disk via fsync
 * 3. Rename over the target path
 * Cleans up the temp file if anything fails.
 */
export async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(dir, `.tmp-${base}-${crypto.randomUUID()}`);
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tmpPath, 'wx', 0o644);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;

    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  await writeTextAtomic(filePath, serialized);
}

/**
 * Copies a binary file atomically into destPath by writing to a temp file
 * in destPath's directory, flushing it, and renaming into place.
 */
export async function copyFileAtomic(sourcePath: string, destPath: string): Promise<void> {
  const dir = path.dirname(destPath);
  const base = path.basename(destPath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(dir, `.tmp-${base}-${crypto.randomUUID()}`);
  let handle: fs.FileHandle | null = null;
  try {
    await fs.copyFile(sourcePath, tmpPath);
    // Ensure the temporary copy is writable even if the source file is read-only (e.g. mode 0444)
    await fs.chmod(tmpPath, 0o644);
    handle = await fs.open(tmpPath, 'r+');
    await handle.sync();
    await handle.close();
    handle = null;

    await renameWithRetry(tmpPath, destPath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}
