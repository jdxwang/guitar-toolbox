import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const isWindows = process.platform === 'win32';
const EVERYONE_SID = '*S-1-1-0';

// chmod cannot block reads or folder writes on Windows, so use deny ACLs there
function icacls(...args: string[]): void {
  execFileSync('icacls', args, { stdio: 'ignore' });
}

export async function makeFileUnreadable(filePath: string): Promise<void> {
  if (isWindows) icacls(filePath, '/deny', `${EVERYONE_SID}:(RD)`);
  else await fs.chmod(filePath, 0o000);
}

export async function restoreFileAccess(filePath: string): Promise<void> {
  if (isWindows) icacls(filePath, '/remove:d', EVERYONE_SID);
  else await fs.chmod(filePath, 0o644);
}

export async function makeFolderReadOnly(dirPath: string): Promise<void> {
  if (isWindows) icacls(dirPath, '/deny', `${EVERYONE_SID}:(WD,AD)`);
  else await fs.chmod(dirPath, 0o555);
}

export async function restoreFolderAccess(dirPath: string): Promise<void> {
  if (isWindows) icacls(dirPath, '/remove:d', EVERYONE_SID);
  else await fs.chmod(dirPath, 0o755);
}

/** Links a folder. Uses a junction on Windows, which needs no special privilege. */
export async function symlinkFolder(target: string, linkPath: string): Promise<void> {
  await fs.symlink(target, linkPath, 'junction');
}

/** File symlinks on Windows need Developer Mode or administrator rights. */
export const canSymlinkFiles = ((): boolean => {
  if (!isWindows) return true;
  const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'gt-symlink-probe-'));
  try {
    fsSync.symlinkSync(path.join(dir, 'target'), path.join(dir, 'link'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    fsSync.rmSync(dir, { recursive: true, force: true });
  }
})();

/** Renames a folder, waiting for the app to release files that Windows treats as in use. */
export async function renameWhenReleased(from: string, to: string): Promise<void> {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!isWindows || !['EPERM', 'EBUSY', 'EACCES'].includes(code) || Date.now() > deadline) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** Stops a folder's contents from being listed. Undo with restoreFolderAccess. */
export async function makeFolderUnreadable(dirPath: string): Promise<void> {
  if (isWindows) icacls(dirPath, '/deny', `${EVERYONE_SID}:(RD)`);
  else await fs.chmod(dirPath, 0o000);
}

/** Stops a process at once. On Windows, Playwright starts the app through a shell, so stop its children too. */
export function killProcessTree(pid: number): void {
  if (isWindows) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(pid);
}
