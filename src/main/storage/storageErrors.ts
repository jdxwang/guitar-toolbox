import type { DamagedFileReport } from '../../core/ipc';

export function describeUnreadableFolder(relativePath: string, err: unknown): DamagedFileReport {
  return {
    relativePath,
    reason: `The folder could not be read: ${err instanceof Error ? err.message : String(err)}`,
    isFolder: true,
  };
}

export function isMissingError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}
