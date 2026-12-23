import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export type LibraryPathErrorCode = 'INVALID_PATH' | 'SYMLINK' | 'NOT_DIRECTORY';

export class LibraryPathError extends Error {
  readonly code: LibraryPathErrorCode;

  constructor(code: LibraryPathErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LibraryPathError';
    this.code = code;
  }
}

export function isLibraryPathError(err: unknown): err is LibraryPathError {
  return err instanceof LibraryPathError;
}

function parseRelativeSegments(relativePath: string | readonly string[]): string[] {
  let rawSegments: string[];
  let display: string;

  if (typeof relativePath === 'string') {
    display = relativePath;
    if (
      !relativePath ||
      relativePath.includes('\0') ||
      relativePath.includes('\\') ||
      relativePath.startsWith('/') ||
      /^[a-zA-Z]:/.test(relativePath)
    ) {
      throw new LibraryPathError(
        'INVALID_PATH',
        `Invalid relative path outside library: ${display}`
      );
    }
    rawSegments = relativePath.split('/');
  } else {
    rawSegments = [...relativePath];
    display = rawSegments.join('/');
    if (rawSegments.length === 0) {
      throw new LibraryPathError(
        'INVALID_PATH',
        'Invalid relative path outside library: (empty)'
      );
    }
  }

  for (const seg of rawSegments) {
    if (
      !seg ||
      seg === '.' ||
      seg === '..' ||
      seg.includes('\0') ||
      seg.includes('/') ||
      seg.includes('\\') ||
      /^[a-zA-Z]:/.test(seg)
    ) {
      throw new LibraryPathError(
        'INVALID_PATH',
        `Invalid relative path outside library: ${display}`
      );
    }
  }

  return rawSegments;
}

/**
 * Validates that a relative path stays strictly within the library root and
 * traverses no symbolic links anywhere inside the library.
 * Returns the canonical absolute path under the resolved library root.
 * The target (or deeper segments) need not exist yet; callers performing
 * reads or deletes handle ENOENT directly.
 */
export async function resolveLibraryPath(
  libraryRoot: string,
  relativePath: string | readonly string[]
): Promise<string> {
  const segments = parseRelativeSegments(relativePath);
  const displayPath = segments.join('/');

  const resolvedRoot = path.resolve(libraryRoot);
  const realRoot = await fs.realpath(resolvedRoot);

  let current = realRoot;
  let targetExists = true;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    current = path.join(current, seg);
    const isLast = i === segments.length - 1;

    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) {
        throw new LibraryPathError(
          'SYMLINK',
          `Invalid symlink path outside library: ${displayPath}`
        );
      }
      if (!isLast && !stat.isDirectory()) {
        throw new LibraryPathError(
          'NOT_DIRECTORY',
          `Invalid relative path outside library (expected directory): ${displayPath}`
        );
      }
    } catch (err) {
      if (isLibraryPathError(err)) {
        throw err;
      }
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        targetExists = false;
        break;
      }
      throw err;
    }
  }

  const targetPath = path.join(realRoot, ...segments);
  const rel = path.relative(realRoot, targetPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new LibraryPathError(
      'INVALID_PATH',
      `Invalid relative path outside library: ${displayPath}`
    );
  }

  if (targetExists) {
    const realTarget = await fs.realpath(targetPath);
    const realRel = path.relative(realRoot, realTarget);
    if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new LibraryPathError(
        'SYMLINK',
        `Invalid symlink path outside library: ${displayPath}`
      );
    }
    return realTarget;
  }

  return targetPath;
}

const O_NOFOLLOW_FLAG = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;

function formatDisplayPath(relativePath: string | readonly string[]): string {
  return typeof relativePath === 'string' ? relativePath : relativePath.join('/');
}

/**
 * Opens a regular file inside the library read-only without following symbolic links
 * at the final path component (using O_NOFOLLOW where supported by the OS), then
 * verifies the opened descriptor refers to a regular file.
 */
export async function openLibraryFileReadOnly(
  libraryRoot: string,
  relativePath: string | readonly string[]
): Promise<fs.FileHandle> {
  const targetPath = await resolveLibraryPath(libraryRoot, relativePath);
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(targetPath, fsConstants.O_RDONLY | O_NOFOLLOW_FLAG);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new LibraryPathError(
        'SYMLINK',
        `Invalid symlink path outside library: ${formatDisplayPath(relativePath)}`,
        { cause: err }
      );
    }
    throw err;
  }

  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new LibraryPathError(
        'INVALID_PATH',
        `Invalid path inside library (expected regular file): ${formatDisplayPath(relativePath)}`
      );
    }
    return handle;
  } catch (err) {
    await handle.close().catch(() => {});
    throw err;
  }
}

export async function readLibraryFileText(
  libraryRoot: string,
  relativePath: string | readonly string[]
): Promise<string> {
  const handle = await openLibraryFileReadOnly(libraryRoot, relativePath);
  try {
    return await handle.readFile({ encoding: 'utf8' });
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function readLibraryFileBytes(
  libraryRoot: string,
  relativePath: string | readonly string[]
): Promise<Uint8Array> {
  const handle = await openLibraryFileReadOnly(libraryRoot, relativePath);
  try {
    const buf = await handle.readFile();
    return new Uint8Array(buf);
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Copies a regular file from inside the library to destPath by opening the source
 * with O_NOFOLLOW and reading directly from that open file descriptor so a swap
 * to a symlink cannot redirect the copy.
 */
export async function copyLibraryFileToPath(
  libraryRoot: string,
  relativePath: string | readonly string[],
  destPath: string
): Promise<void> {
  const srcHandle = await openLibraryFileReadOnly(libraryRoot, relativePath);
  let dstHandle: fs.FileHandle | null = null;
  try {
    dstHandle = await fs.open(
      destPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW_FLAG,
      0o644
    );
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await srcHandle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      let offset = 0;
      while (offset < bytesRead) {
        const { bytesWritten } = await dstHandle.write(buffer, offset, bytesRead - offset);
        offset += bytesWritten;
      }
    }
  } finally {
    await srcHandle.close().catch(() => {});
    if (dstHandle) {
      await dstHandle.close().catch(() => {});
    }
  }
}

/**
 * Opens a file inside the library for appending without following symbolic links
 * at the final path component.
 */
export async function openLibraryFileAppend(
  libraryRoot: string,
  relativePath: string | readonly string[]
): Promise<fs.FileHandle> {
  const targetPath = await resolveLibraryPath(libraryRoot, relativePath);
  try {
    const handle = await fs.open(
      targetPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | O_NOFOLLOW_FLAG,
      0o644
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw new LibraryPathError(
          'INVALID_PATH',
          `Invalid path inside library (expected regular file): ${formatDisplayPath(relativePath)}`
        );
      }
      return handle;
    } catch (err) {
      await handle.close().catch(() => {});
      throw err;
    }
  } catch (err) {
    if (isLibraryPathError(err)) {
      throw err;
    }
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ELOOP' || code === 'EMLINK') {
      throw new LibraryPathError(
        'SYMLINK',
        `Invalid symlink path outside library: ${formatDisplayPath(relativePath)}`,
        { cause: err }
      );
    }
    throw err;
  }
}
