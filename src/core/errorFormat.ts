/**
 * Converts internal Electron IPC or Node.js filesystem errors into clear,
 * plain-language messages suitable for displaying in the UI.
 */
export function formatUserError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!raw.trim()) return fallback;

  // Strip Electron's "Error invoking remote method 'channel': Error: " wrapper and error class prefixes
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:[A-Z][A-Za-z0-9_]*)?Error:\s*/, '')
    .trim();

  if (!cleaned) return fallback;

  if (/\b(EACCES|EPERM)\b/i.test(cleaned)) {
    return "You don't have permission to write to this folder.";
  }
  if (/\bEROFS\b/i.test(cleaned)) {
    return 'This folder is on a read-only drive and cannot be modified.';
  }
  if (/\bENOSPC\b/i.test(cleaned)) {
    return 'There is not enough free disk space to complete this action.';
  }
  if (/\b(ETIMEDOUT|ENOTCONN|EHOSTUNREACH|ENETUNREACH|ECONNRESET)\b/i.test(cleaned)) {
    return "Can't reach the library folder. Check the drive or network connection and try again.";
  }
  if (/\bEIO\b/i.test(cleaned)) {
    return 'The drive reported a read or write error. Check the drive connection and try again.';
  }
  if (/\bEBUSY\b/i.test(cleaned)) {
    return 'A file in this folder is currently busy. Please try again in a moment.';
  }

  return cleaned;
}
