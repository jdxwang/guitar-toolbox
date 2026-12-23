// eslint-disable-next-line no-control-regex
const WINDOWS_FORBIDDEN_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;
const WINDOWS_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

/**
 * Sanitizes an imported PDF filename for cross-platform safety (macOS, Windows, SMB):
 * - Normalizes Unicode to NFC
 * - Strips path separators and Windows-forbidden characters
 * - Strips leading/trailing spaces and dots
 * - Avoids Windows reserved device names
 * - Ensures a `.pdf` extension
 */
export function sanitizePdfFilename(originalName: string): string {
  const normalized = originalName.normalize('NFC');
  // Take only the basename if any path separators were passed
  const parts = normalized.split(/[/\\]/);
  const base = parts[parts.length - 1] ?? '';

  // Remove .pdf extension (case-insensitive) to sanitize stem separately
  const withoutExt = base.replace(/\.pdf$/i, '');

  let stem = withoutExt
    .replace(WINDOWS_FORBIDDEN_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();

  if (!stem) {
    stem = 'document';
  }

  if (WINDOWS_RESERVED_NAMES.has(stem.toLowerCase())) {
    stem = `${stem}_file`;
  }

  // Keep filename reasonably bounded for Windows MAX_PATH safety
  if (stem.length > 180) {
    stem = stem.slice(0, 180).trim().replace(/\.+$/g, '') || 'document';
  }

  return `${stem}.pdf`;
}

/**
 * Resolves a collision-free filename against existing filenames using
 * case-insensitive matching (safe for case-insensitive macOS/Windows/SMB volumes).
 * Appends `-2`, `-3`, etc. before `.pdf` when a collision occurs.
 */
export function resolveUniqueFilename(
  desiredName: string,
  existingNames: Iterable<string>
): string {
  const normalizedDesired = desiredName.normalize('NFC');
  const existingLower = new Set<string>();
  for (const name of existingNames) {
    existingLower.add(name.normalize('NFC').toLowerCase());
  }

  if (!existingLower.has(normalizedDesired.toLowerCase())) {
    return normalizedDesired;
  }

  const hasPdfExt = /\.pdf$/i.test(normalizedDesired);
  const stem = hasPdfExt ? normalizedDesired.slice(0, -4) : normalizedDesired;
  const ext = hasPdfExt ? normalizedDesired.slice(-4) : '';

  let counter = 2;
  while (true) {
    const candidate = `${stem}-${counter}${ext}`;
    if (!existingLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
}

/**
 * Joins path segments with forward slashes for portable storage in JSON records.
 */
export function toPosixRelativePath(...segments: string[]): string {
  return segments
    .map((seg) => seg.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}
