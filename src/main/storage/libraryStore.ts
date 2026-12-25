import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CURRENT_SCHEMA_VERSION, LOCK_REFRESH_INTERVAL_MS } from '../../core/constants';
import {
  resolveUniqueFilename,
  sanitizePdfFilename,
  toPosixRelativePath,
} from '../../core/filename';
import {
  CreateSongInputSchema,
  SaveCustomTuningInputSchema,
  SaveMetronomePresetInputSchema,
  SavePracticeRecordInputSchema,
  UpdatePracticeRecordInputSchema,
  UpdateSongInputSchema,
  type BackupWarning,
  type CreateSongInput,
  type DamagedFileReport,
  type ImportPdfResult,
  type LibraryState,
  type OpenLibraryResult,
  type SaveCustomTuningInput,
  type SaveMetronomePresetInput,
  type SavePracticeRecordInput,
  type UpdatePracticeRecordInput,
  type UpdateSongInput,
} from '../../core/ipc';
import { parseNoteName } from '../../core/musicTheory';
import {
  formatLocalDate,
  getMonthKeyFromLocalDate,
  mergePracticeRecords,
} from '../../core/practiceTracker';
import {
  BackupMarkerSchema,
  CustomTuningSchema,
  detectNewerSchemaVersion,
  DocumentRecordSchema,
  LibraryMetaSchema,
  MetronomePresetSchema,
  PracticeRecordSchema,
  SafeIdSchema,
  SettingsSchema,
  SongRecordSchema,
  type CustomTuning,
  type DocumentRecord,
  type LibraryLock,
  type LibraryMeta,
  type LibrarySettings,
  type MetronomePreset,
  type PracticeRecord,
  type SongRecord,
} from '../../core/schemas';
import { copyFileAtomic, renameWithRetry, writeJsonAtomic } from './atomicWrite';
import {
  acquireLibraryLock,
  inspectLibraryLock,
  refreshLibraryLock,
  releaseLibraryLock,
  verifyOwnLibraryLock,
  type VerifyLockResult,
} from './libraryLock';
import {
  copyLibraryFileToPath,
  isLibraryPathError,
  openLibraryFileAppend,
  openLibraryFileReadOnly,
  readLibraryFileBytes,
  readLibraryFileText,
  resolveLibraryPath,
} from './libraryPath';
import { computeFileSha256, getPdfPageCount } from './pdfMeta';

const SUBDIRS = ['pdfs', 'documents', 'songs', 'sessions', 'backups'] as const;
const SUBDIR_SET = new Set<string>(SUBDIRS);
export const BACKUP_MARKER_FILENAME = '.guitar-toolbox-backup.json';
export const MAX_PDF_RANGE_BYTES = 1024 * 1024;
const PDF_HANDLE_IDLE_CLOSE_MS = 500;
const IGNORED_EMPTY_DIR_ENTRIES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

export interface OpenOptions {
  force?: boolean;
  createIfMissing?: boolean;
  now?: Date;
  disableAutoRefresh?: boolean;
  hostInfo?: { hostname?: string; platform?: string };
}

export interface DailyBackupResult {
  status: 'created' | 'already_exists' | 'incomplete';
  issues: DamagedFileReport[];
}

/** A record's ID and revision are already on disk with different content, so nothing was written. */
export class PracticeRecordConflictError extends Error {
  constructor(readonly conflictingKeys: ReadonlySet<string>) {
    super(
      'This practice was already saved with different details, so it was not saved again. Check History, then edit the saved record or discard this copy.'
    );
    this.name = 'PracticeRecordConflictError';
  }
}

export function getPracticeRecordKey(record: PracticeRecord): string {
  return `${record.id}::${record.revision}`;
}

export class LibraryStore {
  private readonly deviceId: string;
  private state: LibraryState | null = null;
  private activeLock: LibraryLock | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private onStateChange: ((state: LibraryState) => void) | null = null;
  private openGeneration = 0;
  private readOnlyKind: 'none' | 'lock_lost' | 'newer_schema' = 'none';
  private inFlightRefresh: {
    generation: number;
    promise: Promise<'refreshed' | 'lost' | 'skipped'>;
  } | null = null;
  private readonly openPdfHandles = new Map<string, fs.FileHandle>();
  private activePdfReads = 0;
  private pdfIdleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deviceId: string) {
    this.deviceId = SafeIdSchema.parse(deviceId);
  }

  setStateChangeListener(listener: ((state: LibraryState) => void) | null): void {
    this.onStateChange = listener;
  }

  getState(): LibraryState | null {
    return this.state;
  }

  isLockLost(): boolean {
    return this.readOnlyKind === 'lock_lost';
  }

  async open(libraryPath: string, options?: OpenOptions): Promise<OpenLibraryResult> {
    const resolvedPath = path.resolve(libraryPath);
    const now = options?.now ?? new Date();
    const openGen = ++this.openGeneration;

    // Refuse libraries inside a Git repository so private PDFs and practice data cannot be committed
    const gitRoot = await findContainingGitRepo(resolvedPath);
    if (gitRoot) {
      return {
        status: 'inside_git_repo',
        libraryPath: resolvedPath,
        gitRoot,
      };
    }

    // Release any previously opened library cleanly first
    if (this.state && this.state.libraryPath !== resolvedPath) {
      await this.close();
      // Preserve our generation after close() incremented it
      this.openGeneration = openGen + 1;
    } else if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }

    const createIfMissing = options?.createIfMissing ?? true;

    try {
      const rootStat = await fs.stat(resolvedPath).catch((err) => {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') return null;
        throw err;
      });
      if (rootStat && !rootStat.isDirectory()) {
        return {
          status: 'error',
          message: 'Selected library path is not a folder.',
        };
      }
      if (!rootStat) {
        if (!createIfMissing) {
          return {
            status: 'not_found',
            libraryPath: resolvedPath,
            reason: 'The library folder was not found. It may have been moved, renamed, or disconnected.',
          };
        }
        await fs.mkdir(resolvedPath, { recursive: true });
      }
    } catch (err) {
      return {
        status: 'error',
        message: `Could not access library folder: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    let metaPath: string;
    try {
      metaPath = await resolveLibraryPath(resolvedPath, ['library.json']);
    } catch (err) {
      return {
        status: 'error',
        message: isLibraryPathError(err)
          ? 'Refusing to open library: library.json is a symbolic link or invalid path.'
          : `Could not access library.json: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    let meta: LibraryMeta | null = null;
    let isNewLibrary = false;

    try {
      const rawText = await readLibraryFileText(resolvedPath, ['library.json']);
      const rawJson: unknown = JSON.parse(rawText);
      const newer = detectNewerSchemaVersion(rawJson);
      if (newer !== null) {
        return { status: 'newer_schema', libraryPath: resolvedPath, foundVersion: newer };
      }
      const parsed = LibraryMetaSchema.safeParse(rawJson);
      if (!parsed.success) {
        return {
          status: 'error',
          message: 'library.json is damaged or has an invalid format.',
        };
      }
      meta = parsed.data;
    } catch (err) {
      if (isLibraryPathError(err)) {
        return {
          status: 'error',
          message: 'Refusing to open library: library.json is a symbolic link or invalid path.',
        };
      }
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        if (!createIfMissing) {
          return {
            status: 'not_found',
            libraryPath: resolvedPath,
            reason: 'No guitar-toolbox library (library.json) was found in this folder.',
          };
        }
        isNewLibrary = true;
      } else {
        return {
          status: 'error',
          message: `Could not read library.json: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // Refuse to initialize a new library inside a non-empty folder, while still
    // allowing recovery if an earlier first setup left only empty app subfolders.
    if (isNewLibrary) {
      try {
        const existingEntries = await fs.readdir(resolvedPath);
        const meaningfulEntries = existingEntries.filter(
          (name) => !IGNORED_EMPTY_DIR_ENTRIES.has(name)
        );
        for (const entryName of meaningfulEntries) {
          if (!SUBDIR_SET.has(entryName)) {
            return {
              status: 'error',
              message:
                'Selected folder is not empty and does not contain a guitar-toolbox library. Choose an empty folder or an existing library folder.',
            };
          }
          const subPath = await resolveLibraryPath(resolvedPath, [entryName]);
          const subStat = await fs.lstat(subPath);
          if (!subStat.isDirectory()) {
            return {
              status: 'error',
              message:
                'Selected folder is not empty and does not contain a guitar-toolbox library. Choose an empty folder or an existing library folder.',
            };
          }
          const subEntries = (await fs.readdir(subPath)).filter(
            (name) => !IGNORED_EMPTY_DIR_ENTRIES.has(name)
          );
          if (subEntries.length > 0) {
            return {
              status: 'error',
              message:
                'Selected folder is not empty and does not contain a guitar-toolbox library. Choose an empty folder or an existing library folder.',
            };
          }
        }
      } catch (err) {
        if (isLibraryPathError(err)) {
          return {
            status: 'error',
            message:
              'Refusing to open library: folder contains a symbolic link or invalid subfolder.',
          };
        }
        return {
          status: 'error',
          message: `Could not inspect library folder: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // Refuse any library subfolder that is a symbolic link or non-directory
    for (const subdir of SUBDIRS) {
      try {
        const subdirPath = await resolveLibraryPath(resolvedPath, [subdir]);
        const stat = await fs.lstat(subdirPath).catch((err) => {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT') return null;
          throw err;
        });
        if (stat && !stat.isDirectory()) {
          return {
            status: 'error',
            message: `Refusing to open library: "${subdir}" must be a folder.`,
          };
        }
      } catch (err) {
        return {
          status: 'error',
          message: isLibraryPathError(err)
            ? `Refusing to open library: "${subdir}" is a symbolic link or invalid folder.`
            : `Could not verify library folder "${subdir}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // Check lock before modifying anything
    let lockCheck;
    try {
      lockCheck = await inspectLibraryLock(resolvedPath, this.deviceId, now);
    } catch (err) {
      return {
        status: 'error',
        message: isLibraryPathError(err)
          ? 'Refusing to open library: lock.json is a symbolic link or invalid path.'
          : `Could not inspect lock.json: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (lockCheck.status === 'newer_schema') {
      return {
        status: 'newer_schema',
        libraryPath: resolvedPath,
        foundVersion: lockCheck.foundVersion,
      };
    }
    if (lockCheck.status === 'locked_by_other' && !options?.force) {
      return {
        status: 'locked',
        libraryPath: resolvedPath,
        lock: lockCheck.lock,
      };
    }

    // Create library.json before subdirectories so an interrupted first setup
    // never leaves subfolders without library.json
    if (isNewLibrary || !meta) {
      meta = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        libraryId: crypto.randomUUID(),
        createdAt: now.toISOString(),
      };
      await writeJsonAtomic(metaPath, meta);
    }

    // Ensure subdirectories exist
    for (const subdir of SUBDIRS) {
      const subdirPath = await resolveLibraryPath(resolvedPath, [subdir]);
      await fs.mkdir(subdirPath, { recursive: true });
    }

    // Acquire lock
    const lock = await acquireLibraryLock(resolvedPath, this.deviceId, now, options?.hostInfo);
    this.activeLock = lock;

    if (!options?.disableAutoRefresh) {
      this.refreshTimer = setInterval(() => {
        void this.refreshLockOnce().catch(() => {
          // Transient network errors will be retried on the next interval
        });
      }, LOCK_REFRESH_INTERVAL_MS);
      this.refreshTimer.unref();
    }

    const damagedFiles: DamagedFileReport[] = [];
    let newerVersionFound: number | null = null;

    // Load settings.json
    let settings: LibrarySettings = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: [],
      metronomePresets: [],
      updatedAt: now.toISOString(),
    };
    let settingsError: string | null = null;
    try {
      const rawText = await readLibraryFileText(resolvedPath, ['settings.json']);
      const rawJson: unknown = JSON.parse(rawText);
      const newer = detectNewerSchemaVersion(rawJson);
      if (newer !== null) {
        newerVersionFound = Math.max(newerVersionFound ?? 0, newer);
      } else {
        const parsed = SettingsSchema.safeParse(rawJson);
        if (parsed.success) {
          settings = parsed.data;
        } else {
          settingsError = 'Invalid settings format';
          damagedFiles.push({
            relativePath: 'settings.json',
            reason: settingsError,
          });
        }
      }
    } catch (err) {
      if (isLibraryPathError(err)) {
        settingsError = 'Symlink is not allowed inside the library';
        damagedFiles.push({
          relativePath: 'settings.json',
          reason: settingsError,
        });
      } else {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') {
          const settingsPath = await resolveLibraryPath(resolvedPath, ['settings.json']);
          await writeJsonAtomic(settingsPath, settings);
        } else {
          settingsError = err instanceof Error ? err.message : 'Unreadable JSON';
          damagedFiles.push({
            relativePath: 'settings.json',
            reason: settingsError,
          });
        }
      }
    }

    // Load documents/*.json
    const documentsResult = await loadJsonDirectory(
      resolvedPath,
      'documents',
      DocumentRecordSchema
    );
    damagedFiles.push(...documentsResult.damaged);
    if (documentsResult.newerVersion !== null) {
      newerVersionFound = Math.max(newerVersionFound ?? 0, documentsResult.newerVersion);
    }

    // Load songs/*.json
    const songsResult = await loadJsonDirectory(resolvedPath, 'songs', SongRecordSchema);
    damagedFiles.push(...songsResult.damaged);
    if (songsResult.newerVersion !== null) {
      newerVersionFound = Math.max(newerVersionFound ?? 0, songsResult.newerVersion);
    }

    // Scan sessions for practice history, merged records, and last practised BPM
    const historyResult = await scanPracticeHistory(resolvedPath);
    damagedFiles.push(...historyResult.damaged);
    if (historyResult.newerVersion !== null) {
      newerVersionFound = Math.max(newerVersionFound ?? 0, historyResult.newerVersion);
    }

    const readOnlyReason =
      newerVersionFound !== null
        ? `This library contains files from a newer schema version (v${newerVersionFound}). Update guitar-toolbox before making changes.`
        : null;
    this.readOnlyKind = newerVersionFound !== null ? 'newer_schema' : 'none';

    // Perform daily backup (first launch each day, keep latest 14 days) when writable
    let backupWarning: BackupWarning | null = null;
    if (!readOnlyReason) {
      try {
        const backupResult = await runDailyBackupWithReport(resolvedPath, now, meta.libraryId);
        if (backupResult.status === 'incomplete') {
          backupWarning = {
            message: `Daily backup completed with ${backupResult.issues.length} skipped ${
              backupResult.issues.length === 1 ? 'file' : 'files'
            } and will retry automatically.`,
            issues: backupResult.issues,
          };
        }
      } catch (err) {
        backupWarning = {
          message: `Daily backup failed: ${err instanceof Error ? err.message : String(err)}`,
          issues: [],
        };
      }
    }

    this.state = {
      libraryPath: resolvedPath,
      meta,
      settings,
      settingsError,
      documents: documentsResult.records,
      songs: songsResult.records,
      damagedFiles,
      backupWarning,
      readOnlyReason,
      songIdsWithHistory: Array.from(historyResult.songIds),
      lastPractisedBpmBySongId: historyResult.lastPractisedBpmBySongId,
      practiceRecords: historyResult.records,
    };

    return { status: 'opened', state: this.state };
  }

  private formatLockLostReason(
    result: Exclude<VerifyLockResult, { status: 'valid' }>
  ): { reason: string; kind: 'lock_lost' | 'newer_schema' } {
    if (result.status === 'newer_schema') {
      return {
        reason: `This library lock was updated to a newer schema version (v${result.foundVersion}). Switched to read-only mode.`,
        kind: 'newer_schema',
      };
    }
    if (result.reason === 'locked_by_other' && result.lock) {
      return {
        reason: `Another computer (${result.lock.hostname}) took control of this library. Switched to read-only mode — reopen the library before making changes.`,
        kind: 'lock_lost',
      };
    }
    return {
      reason:
        'This computer no longer holds the library lock (another computer may have modified the library). Switched to read-only mode — reopen the library before making changes.',
      kind: 'lock_lost',
    };
  }

  private transitionToReadOnly(
    reason: string,
    kind: 'lock_lost' | 'newer_schema',
    generation: number
  ): void {
    if (this.openGeneration !== generation || !this.state) {
      return;
    }
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.activeLock = null;
    this.readOnlyKind = kind;
    this.state = {
      ...this.state,
      readOnlyReason: reason,
    };
    this.onStateChange?.(this.state);
  }

  async refreshLockOnce(now: Date = new Date()): Promise<'refreshed' | 'lost' | 'skipped'> {
    if (!this.state || !this.activeLock) {
      return 'skipped';
    }
    const generation = this.openGeneration;
    if (this.inFlightRefresh && this.inFlightRefresh.generation === generation) {
      return this.inFlightRefresh.promise;
    }

    const checkedPath = this.state.libraryPath;
    const checkedLock = this.activeLock;

    const run = async (): Promise<'refreshed' | 'lost' | 'skipped'> => {
      const result = await refreshLibraryLock(checkedPath, checkedLock, now);

      // Ignore stale results if the library was closed, reloaded, or switched while checking
      if (
        this.openGeneration !== generation ||
        !this.state ||
        this.state.libraryPath !== checkedPath ||
        !this.activeLock ||
        this.activeLock.acquiredAt !== checkedLock.acquiredAt
      ) {
        return 'skipped';
      }

      if (result.status === 'refreshed') {
        this.activeLock = result.lock;
        return 'refreshed';
      }

      const { reason, kind } = this.formatLockLostReason(result);
      this.transitionToReadOnly(reason, kind, generation);
      return 'lost';
    };

    const promise = run();
    this.inFlightRefresh = { generation, promise };
    try {
      return await promise;
    } finally {
      if (this.inFlightRefresh?.promise === promise) {
        this.inFlightRefresh = null;
      }
    }
  }

  async reload(): Promise<OpenLibraryResult> {
    if (!this.state) {
      return { status: 'error', message: 'No library is currently open.' };
    }
    return this.open(this.state.libraryPath, { createIfMissing: false });
  }

  async close(): Promise<void> {
    this.openGeneration += 1;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    await this.closeAllPdfHandles();
    if (this.state) {
      await releaseLibraryLock(this.state.libraryPath, this.deviceId);
    }
    this.activeLock = null;
    this.readOnlyKind = 'none';
    this.state = null;
  }

  private beginPdfRead(): void {
    this.activePdfReads += 1;
    this.clearPdfIdleTimer();
  }

  /**
   * Closes PDF handles shortly after the last read. Windows refuses to rename, move,
   * or eject a folder while any file inside it is open.
   */
  private endPdfRead(): void {
    this.activePdfReads -= 1;
    if (this.activePdfReads > 0 || this.openPdfHandles.size === 0) return;
    this.clearPdfIdleTimer();
    this.pdfIdleTimer = setTimeout(() => {
      this.pdfIdleTimer = null;
      void this.closeAllPdfHandles();
    }, PDF_HANDLE_IDLE_CLOSE_MS);
    this.pdfIdleTimer.unref();
  }

  private clearPdfIdleTimer(): void {
    if (this.pdfIdleTimer) {
      clearTimeout(this.pdfIdleTimer);
      this.pdfIdleTimer = null;
    }
  }

  private async closeAllPdfHandles(): Promise<void> {
    this.clearPdfIdleTimer();
    const handles = Array.from(this.openPdfHandles.values());
    this.openPdfHandles.clear();
    await Promise.all(handles.map((h) => h.close().catch(() => {})));
  }

  private async getOrOpenPdfHandle(
    documentId: string,
    libraryPath: string,
    storedRelativePath: string
  ): Promise<fs.FileHandle> {
    const existing = this.openPdfHandles.get(documentId);
    if (existing) {
      // Refresh LRU order
      this.openPdfHandles.delete(documentId);
      this.openPdfHandles.set(documentId, existing);
      return existing;
    }

    // Keep at most 4 open PDF handles
    if (this.openPdfHandles.size >= 4) {
      const oldestKey = this.openPdfHandles.keys().next().value;
      if (oldestKey !== undefined) {
        const oldestHandle = this.openPdfHandles.get(oldestKey);
        this.openPdfHandles.delete(oldestKey);
        await oldestHandle?.close().catch(() => {});
      }
    }

    const handle = await openLibraryFileReadOnly(libraryPath, storedRelativePath);
    this.openPdfHandles.set(documentId, handle);
    return handle;
  }

  private requireWritableState(): LibraryState {
    if (!this.state) {
      throw new Error('No library is currently open.');
    }
    if (this.state.readOnlyReason) {
      throw new Error(this.state.readOnlyReason);
    }
    return this.state;
  }

  private async requireWritableStateVerified(): Promise<LibraryState> {
    const state = this.requireWritableState();
    if (!this.activeLock) {
      const reason =
        'This computer no longer holds the library lock. Switched to read-only mode — reopen the library before making changes.';
      this.transitionToReadOnly(reason, 'lock_lost', this.openGeneration);
      throw new Error(reason);
    }
    const generation = this.openGeneration;
    const checkedPath = state.libraryPath;
    const checkedLock = this.activeLock;
    const check = await verifyOwnLibraryLock(checkedPath, checkedLock);
    if (
      this.openGeneration !== generation ||
      !this.state ||
      this.state.libraryPath !== checkedPath
    ) {
      throw new Error('Library was closed or switched while saving.');
    }
    if (check.status !== 'valid') {
      const { reason, kind } = this.formatLockLostReason(check);
      this.transitionToReadOnly(reason, kind, generation);
      throw new Error(reason);
    }
    return this.state;
  }

  private async requireWritableSettingsVerified(): Promise<LibraryState> {
    const state = await this.requireWritableStateVerified();
    if (state.settingsError) {
      throw new Error(
        `Settings cannot be saved while settings.json is unreadable (${state.settingsError}). Retry loading settings or reset them first.`
      );
    }
    return state;
  }

  private requirePracticeDraftState(): LibraryState {
    if (!this.state) {
      throw new Error('No library is currently open.');
    }
    if (this.readOnlyKind === 'newer_schema' && this.state.readOnlyReason) {
      throw new Error(this.state.readOnlyReason);
    }
    return this.state;
  }

  async retryLoadSettings(): Promise<LibraryState> {
    if (!this.state) {
      throw new Error('No library is currently open.');
    }
    const generation = this.openGeneration;
    const libraryPath = this.state.libraryPath;
    const now = new Date();
    let settings: LibrarySettings = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: [],
      metronomePresets: [],
      updatedAt: now.toISOString(),
    };
    let newerVersion: number | null = null;

    try {
      const rawText = await readLibraryFileText(libraryPath, ['settings.json']);
      const rawJson: unknown = JSON.parse(rawText);
      const newer = detectNewerSchemaVersion(rawJson);
      if (newer !== null) {
        newerVersion = newer;
      } else {
        const parsed = SettingsSchema.safeParse(rawJson);
        if (!parsed.success) {
          const reason = 'Invalid settings format';
          if (this.openGeneration === generation && this.state) {
            this.state = { ...this.state, settingsError: reason };
          }
          throw new Error(`Could not load settings.json: ${reason}`);
        }
        settings = parsed.data;
      }
    } catch (err) {
      if (isLibraryPathError(err)) {
        const reason = 'Symlink is not allowed inside the library';
        if (this.openGeneration === generation && this.state) {
          this.state = { ...this.state, settingsError: reason };
        }
        throw new Error(`Could not load settings.json: ${reason}`, { cause: err });
      }
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        if (this.openGeneration === generation && this.state && !this.state.readOnlyReason) {
          await this.requireWritableStateVerified();
          const settingsPath = await resolveLibraryPath(libraryPath, ['settings.json']);
          await writeJsonAtomic(settingsPath, settings);
        }
      } else {
        const reason = err instanceof Error ? err.message : 'Unreadable JSON';
        if (this.openGeneration === generation && this.state) {
          this.state = { ...this.state, settingsError: reason };
        }
        throw new Error(`Could not load settings.json: ${reason}`, { cause: err });
      }
    }

    if (newerVersion !== null) {
      const readOnlyReason = `This library contains files from a newer schema version (v${newerVersion}). Update guitar-toolbox before making changes.`;
      this.transitionToReadOnly(readOnlyReason, 'newer_schema', generation);
      throw new Error(readOnlyReason);
    }

    if (this.openGeneration !== generation || !this.state) {
      throw new Error('Library was closed or switched while reloading settings.');
    }

    this.state = {
      ...this.state,
      settings,
      settingsError: null,
      damagedFiles: this.state.damagedFiles.filter((d) => d.relativePath !== 'settings.json'),
    };
    return this.state;
  }

  async resetSettings(): Promise<{ state: LibraryState; backupFileName: string | null }> {
    const state = await this.requireWritableStateVerified();
    const realRoot = await fs.realpath(state.libraryPath);
    const rawSettingsPath = path.join(realRoot, 'settings.json');
    let backupFileName: string | null = null;

    const existingStat = await fs.lstat(rawSettingsPath).catch((err) => {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') return null;
      throw err;
    });

    if (existingStat) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const suffix = crypto.randomBytes(3).toString('hex');
      backupFileName = `settings.backup-${stamp}-${suffix}.json`;
      await fs.rename(rawSettingsPath, path.join(realRoot, backupFileName));
    }

    const freshSettings: LibrarySettings = SettingsSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: [],
      metronomePresets: [],
      updatedAt: new Date().toISOString(),
    });
    const settingsPath = await resolveLibraryPath(state.libraryPath, ['settings.json']);
    await writeJsonAtomic(settingsPath, freshSettings);

    this.state = {
      ...state,
      settings: freshSettings,
      settingsError: null,
      damagedFiles: state.damagedFiles.filter((d) => d.relativePath !== 'settings.json'),
    };
    return { state: this.state, backupFileName };
  }

  async importPdf(sourceFilePath: string): Promise<ImportPdfResult> {
    const state = await this.requireWritableStateVerified();

    let sha256: string;
    try {
      sha256 = await computeFileSha256(sourceFilePath);
    } catch (err) {
      return {
        status: 'error',
        message: `Could not read PDF file: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    // Check for duplicate by SHA-256
    for (const existing of state.documents) {
      if (existing.sha256 === sha256) {
        try {
          const existingFullPath = await resolveLibraryPath(
            state.libraryPath,
            existing.storedRelativePath
          );
          await fs.access(existingFullPath);
          return {
            status: 'duplicate',
            existingDocument: existing,
            sourceFilePath,
          };
        } catch {
          // Stored PDF is missing on disk or invalid; allow re-importing
        }
      }
    }

    let pageCount: number;
    try {
      pageCount = await getPdfPageCount(sourceFilePath);
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : String(err),
      };
    }

    const pdfsDir = await resolveLibraryPath(state.libraryPath, ['pdfs']);
    await fs.mkdir(pdfsDir, { recursive: true });
    const existingFiles = await fs.readdir(pdfsDir);

    const originalFileName = path.basename(sourceFilePath).normalize('NFC');
    const sanitized = sanitizePdfFilename(originalFileName);
    const uniqueName = resolveUniqueFilename(sanitized, existingFiles);
    const destPath = await resolveLibraryPath(state.libraryPath, ['pdfs', uniqueName]);

    await copyFileAtomic(sourceFilePath, destPath);

    const docRecord: DocumentRecord = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      originalFileName,
      storedRelativePath: toPosixRelativePath('pdfs', uniqueName),
      sha256,
      pageCount,
      importedAt: new Date().toISOString(),
    };

    const docJsonPath = await resolveLibraryPath(
      state.libraryPath,
      ['documents', `${docRecord.id}.json`]
    );
    await writeJsonAtomic(docJsonPath, docRecord);

    state.documents = [...state.documents, docRecord];
    return { status: 'imported', document: docRecord };
  }

  async createSong(rawInput: CreateSongInput): Promise<SongRecord> {
    const state = await this.requireWritableStateVerified();
    const input = CreateSongInputSchema.parse(rawInput);

    this.validateSongAttachmentsAndSections(state, input.attachments, input.sections);

    const song: SongRecord = SongRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: crypto.randomUUID(),
      title: input.title,
      artist: input.artist,
      attachments: input.attachments,
      key: input.key ?? null,
      tuningId: input.tuningId ?? null,
      capo: input.capo,
      targetBpm: input.targetBpm ?? null,
      timeSignature: input.timeSignature ?? null,
      sections: input.sections,
      notes: input.notes,
      archived: false,
      updatedAt: new Date().toISOString(),
    });

    const songPath = await resolveLibraryPath(state.libraryPath, ['songs', `${song.id}.json`]);
    await writeJsonAtomic(songPath, song);

    state.songs = [...state.songs, song];
    return song;
  }

  async updateSong(rawInput: UpdateSongInput): Promise<SongRecord> {
    const state = await this.requireWritableStateVerified();
    const input = UpdateSongInputSchema.parse(rawInput);

    const existing = state.songs.find((s) => s.id === input.id);
    if (!existing) {
      throw new Error(`Song not found: ${input.id}`);
    }

    this.validateSongAttachmentsAndSections(state, input.attachments, input.sections);

    const updated: SongRecord = SongRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: existing.id,
      title: input.title,
      artist: input.artist,
      attachments: input.attachments,
      key: input.key ?? null,
      tuningId: input.tuningId ?? null,
      capo: input.capo,
      targetBpm: input.targetBpm ?? null,
      timeSignature: input.timeSignature ?? null,
      sections: input.sections,
      notes: input.notes,
      archived: input.archived ?? existing.archived,
      updatedAt: new Date().toISOString(),
    });

    const songPath = await resolveLibraryPath(state.libraryPath, ['songs', `${updated.id}.json`]);
    await writeJsonAtomic(songPath, updated);

    state.songs = state.songs.map((s) => (s.id === updated.id ? updated : s));
    return updated;
  }

  async setSongArchived(songId: string, archived: boolean): Promise<SongRecord> {
    const state = await this.requireWritableStateVerified();
    const safeId = SafeIdSchema.parse(songId);
    const existing = state.songs.find((s) => s.id === safeId);
    if (!existing) {
      throw new Error(`Song not found: ${safeId}`);
    }

    const updated: SongRecord = SongRecordSchema.parse({
      ...existing,
      archived,
      updatedAt: new Date().toISOString(),
    });
    const songPath = await resolveLibraryPath(state.libraryPath, ['songs', `${updated.id}.json`]);
    await writeJsonAtomic(songPath, updated);

    state.songs = state.songs.map((s) => (s.id === updated.id ? updated : s));
    return updated;
  }

  async deleteSong(songId: string): Promise<void> {
    const state = await this.requireWritableStateVerified();
    const safeId = SafeIdSchema.parse(songId);
    const existing = state.songs.find((s) => s.id === safeId);
    if (!existing) {
      throw new Error(`Song not found: ${safeId}`);
    }

    // Re-check sessions on disk to make sure no practice records exist
    const historyCheck = await scanPracticeHistory(state.libraryPath);
    const fullyRead = historyCheck.damaged.length === 0 && historyCheck.newerVersion === null;
    if (fullyRead) {
      state.songIdsWithHistory = Array.from(historyCheck.songIds);
    }
    if (historyCheck.songIds.has(safeId)) {
      throw new Error(
        'This song has practice history and cannot be permanently deleted. Archive it instead.'
      );
    }
    if (!fullyRead) {
      throw new Error(
        'Some practice history could not be read, so this song may have been practised and cannot be permanently deleted. Archive it instead.'
      );
    }

    const songPath = await resolveLibraryPath(state.libraryPath, ['songs', `${safeId}.json`]);
    await fs.unlink(songPath);
    state.songs = state.songs.filter((s) => s.id !== safeId);
  }

  async readDocumentPdfBytes(documentId: string): Promise<Uint8Array> {
    const { libraryPath, storedRelativePath } = this.requireDocumentRecord(documentId);
    try {
      return await readLibraryFileBytes(libraryPath, storedRelativePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        throw new Error('PDF_MISSING: The PDF file is missing from the library.', { cause: err });
      }
      throw err;
    }
  }

  async getDocumentPdfInfo(documentId: string): Promise<{ fileSize: number }> {
    const { libraryPath, storedRelativePath } = this.requireDocumentRecord(documentId);
    let handle: fs.FileHandle | null = null;
    try {
      handle = await openLibraryFileReadOnly(libraryPath, storedRelativePath);
      const stat = await handle.stat();
      return { fileSize: stat.size };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        throw new Error('PDF_MISSING: The PDF file is missing from the library.', { cause: err });
      }
      throw err;
    } finally {
      if (handle) {
        await handle.close().catch(() => {});
      }
    }
  }

  async readDocumentPdfRange(
    documentId: string,
    start: number,
    end: number
  ): Promise<Uint8Array> {
    const { libraryPath, storedRelativePath } = this.requireDocumentRecord(documentId);
    // Validate the relative path even for zero-length reads
    await resolveLibraryPath(libraryPath, storedRelativePath);
    const safeStart = Math.max(0, Math.floor(start));
    const safeEnd = Math.max(safeStart, Math.floor(end));
    const requestedLength = safeEnd - safeStart;
    if (requestedLength === 0) {
      return new Uint8Array(0);
    }
    if (requestedLength > MAX_PDF_RANGE_BYTES) {
      throw new Error(
        `PDF range read exceeds maximum allowed size (${MAX_PDF_RANGE_BYTES} bytes).`
      );
    }

    this.beginPdfRead();
    try {
      return await this.readPdfRangeWithRetry(
        documentId,
        libraryPath,
        storedRelativePath,
        safeStart,
        requestedLength
      );
    } finally {
      this.endPdfRead();
    }
  }

  private async readPdfRangeWithRetry(
    documentId: string,
    libraryPath: string,
    storedRelativePath: string,
    safeStart: number,
    requestedLength: number
  ): Promise<Uint8Array> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await this.getOrOpenPdfHandle(documentId, libraryPath, storedRelativePath);
        const stat = await handle.stat();
        if (safeStart >= stat.size) {
          return new Uint8Array(0);
        }
        const readLength = Math.min(requestedLength, stat.size - safeStart, MAX_PDF_RANGE_BYTES);
        const target = new Uint8Array(readLength);
        const { bytesRead } = await handle.read(target, 0, readLength, safeStart);
        return bytesRead === readLength ? target : target.slice(0, bytesRead);
      } catch (err) {
        const stale = this.openPdfHandles.get(documentId);
        if (stale) {
          this.openPdfHandles.delete(documentId);
          await stale.close().catch(() => {});
        }
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') {
          throw new Error('PDF_MISSING: The PDF file is missing from the library.', { cause: err });
        }
        if (attempt === 1) {
          throw err;
        }
      }
    }
    return new Uint8Array(0);
  }

  private requireDocumentRecord(documentId: string): {
    libraryPath: string;
    storedRelativePath: string;
  } {
    if (!this.state) {
      throw new Error('No library is currently open.');
    }
    const doc = this.state.documents.find((d) => d.id === documentId);
    if (!doc) {
      throw new Error(`PDF_MISSING: Document record not found (${documentId}).`);
    }
    return { libraryPath: this.state.libraryPath, storedRelativePath: doc.storedRelativePath };
  }

  private validateSongAttachmentsAndSections(
    state: LibraryState,
    attachments: CreateSongInput['attachments'],
    sections: CreateSongInput['sections']
  ): void {
    const firstAtt = attachments[0];
    if (!firstAtt) {
      throw new Error('A song must have at least one PDF attachment.');
    }
    for (const att of attachments) {
      const doc = state.documents.find((d) => d.id === att.documentId);
      if (!doc) {
        throw new Error(`Referenced PDF document not found: ${att.documentId}`);
      }
      if (att.startPage < 1 || att.endPage > doc.pageCount || att.endPage < att.startPage) {
        throw new Error(
          `Page range ${att.startPage}-${att.endPage} is outside document bounds (1-${doc.pageCount}).`
        );
      }
    }
    for (const sec of sections) {
      if (sec.page != null && (sec.page < firstAtt.startPage || sec.page > firstAtt.endPage)) {
        throw new Error(
          `Section "${sec.name}" page ${sec.page} must be within the song's page range (${firstAtt.startPage}-${firstAtt.endPage}).`
        );
      }
    }
  }

  async saveMetronomePreset(rawInput: SaveMetronomePresetInput): Promise<MetronomePreset[]> {
    const state = await this.requireWritableSettingsVerified();
    const input = SaveMetronomePresetInputSchema.parse(rawInput);

    const preset: MetronomePreset = MetronomePresetSchema.parse({
      ...input,
      id: input.id ?? crypto.randomUUID(),
    });

    const existingIndex = state.settings.metronomePresets.findIndex((p) => p.id === preset.id);
    const nextPresets =
      existingIndex >= 0
        ? state.settings.metronomePresets.map((p, idx) => (idx === existingIndex ? preset : p))
        : [...state.settings.metronomePresets, preset];

    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      metronomePresets: nextPresets,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = await resolveLibraryPath(state.libraryPath, ['settings.json']);
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.metronomePresets;
  }

  async renameMetronomePreset(presetId: string, rawName: string): Promise<MetronomePreset[]> {
    const state = await this.requireWritableSettingsVerified();
    const name = rawName.trim();
    if (!name || name.length > 80) {
      throw new Error('Preset name must be between 1 and 80 characters.');
    }
    const exists = state.settings.metronomePresets.some((p) => p.id === presetId);
    if (!exists) {
      throw new Error(`Metronome preset not found: ${presetId}`);
    }

    const nextPresets = state.settings.metronomePresets.map((p) =>
      p.id === presetId ? MetronomePresetSchema.parse({ ...p, name }) : p
    );
    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      metronomePresets: nextPresets,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = await resolveLibraryPath(state.libraryPath, ['settings.json']);
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.metronomePresets;
  }

  async deleteMetronomePreset(presetId: string): Promise<MetronomePreset[]> {
    const state = await this.requireWritableSettingsVerified();
    const nextPresets = state.settings.metronomePresets.filter((p) => p.id !== presetId);
    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      metronomePresets: nextPresets,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = await resolveLibraryPath(state.libraryPath, ['settings.json']);
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.metronomePresets;
  }

  async saveCustomTuning(rawInput: SaveCustomTuningInput): Promise<CustomTuning[]> {
    const state = await this.requireWritableSettingsVerified();
    const input = SaveCustomTuningInputSchema.parse(rawInput);

    const normalizedNotes: string[] = [];
    for (const rawNote of input.notes) {
      const parsed = parseNoteName(rawNote);
      if (!parsed) {
        throw new Error(`Invalid note name in custom tuning: "${rawNote}"`);
      }
      normalizedNotes.push(parsed.normalized);
    }

    const tuning: CustomTuning = CustomTuningSchema.parse({
      id: input.id ?? `custom-${crypto.randomUUID()}`,
      name: input.name,
      notes: normalizedNotes,
      writtenShift: input.writtenShift,
    });

    const existingIndex = state.settings.customTunings.findIndex((t) => t.id === tuning.id);
    const nextTunings =
      existingIndex >= 0
        ? state.settings.customTunings.map((t, idx) => (idx === existingIndex ? tuning : t))
        : [...state.settings.customTunings, tuning];

    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: nextTunings,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = await resolveLibraryPath(state.libraryPath, ['settings.json']);
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.customTunings;
  }

  async deleteCustomTuning(tuningId: string): Promise<CustomTuning[]> {
    const state = await this.requireWritableSettingsVerified();
    const usingSongs = state.songs.filter((s) => s.tuningId === tuningId);
    if (usingSongs.length > 0) {
      const names = usingSongs.map((s) => s.title).join(', ');
      throw new Error(
        `This custom tuning is in use and cannot be deleted (${names}). Change those songs' tuning first.`
      );
    }
    const nextTunings = state.settings.customTunings.filter((t) => t.id !== tuningId);
    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: nextTunings,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = await resolveLibraryPath(state.libraryPath, ['settings.json']);
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.customTunings;
  }

  buildNewPracticeRecords(rawInputs: readonly SavePracticeRecordInput[]): PracticeRecord[] {
    this.requirePracticeDraftState();
    const nowIso = new Date().toISOString();
    const defaultGroupId = crypto.randomUUID();
    return rawInputs.map((raw) => {
      const input = SavePracticeRecordInputSchema.parse(raw);
      return PracticeRecordSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        id: input.id ?? crypto.randomUUID(),
        revision: 1,
        deleted: false,
        groupId: input.groupId ?? defaultGroupId,
        deviceId: this.deviceId,
        source: input.source,
        activity: input.activity,
        startedAt: input.startedAt,
        localDate: input.localDate,
        activeSeconds: input.activeSeconds,
        tempoSegments: input.tempoSegments,
        bestTempos: input.bestTempos,
        comment: input.comment,
        updatedAt: nowIso,
      });
    });
  }

  buildUpdatedPracticeRecord(rawInput: UpdatePracticeRecordInput): PracticeRecord {
    const state = this.requirePracticeDraftState();
    const input = UpdatePracticeRecordInputSchema.parse(rawInput);
    const existing = state.practiceRecords.find((r) => r.id === input.id);
    if (!existing) {
      throw new Error(`Practice record not found: ${input.id}`);
    }
    return PracticeRecordSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: existing.id,
      revision: existing.revision + 1,
      deleted: false,
      groupId: input.groupId,
      deviceId: this.deviceId,
      source: input.source,
      activity: input.activity,
      startedAt: input.startedAt,
      localDate: input.localDate,
      activeSeconds: input.activeSeconds,
      tempoSegments: input.tempoSegments,
      bestTempos: input.bestTempos,
      comment: input.comment,
      updatedAt: new Date().toISOString(),
    });
  }

  buildDeletedPracticeRecord(recordId: string): PracticeRecord {
    const state = this.requirePracticeDraftState();
    const existing = state.practiceRecords.find((r) => r.id === recordId);
    if (!existing) {
      throw new Error(`Practice record not found: ${recordId}`);
    }
    return PracticeRecordSchema.parse({
      ...existing,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      revision: existing.revision + 1,
      deleted: true,
      deviceId: this.deviceId,
      updatedAt: new Date().toISOString(),
    });
  }

  /**
   * Appends practice records to this computer's own sessions/<deviceId>/YYYY-MM.jsonl file.
   * Safe against truncated trailing lines (always starts on a new line) and idempotent on
   * (id, revision) so retries after a network drop never write duplicates. Throws
   * PracticeRecordConflictError if a saved record has the same key but different content.
   */
  async appendPracticeRecords(records: readonly PracticeRecord[]): Promise<PracticeRecord[]> {
    const state = await this.requireWritableStateVerified();
    if (records.length === 0) return state.practiceRecords;

    // Verify library root is currently accessible (fails fast on disconnected network drive)
    await fs.access(state.libraryPath);

    const deviceDir = await resolveLibraryPath(state.libraryPath, ['sessions', this.deviceId]);
    await fs.mkdir(deviceDir, { recursive: true });

    // Group by target month file
    const byMonth = new Map<string, PracticeRecord[]>();
    for (const rawRec of records) {
      const rec = PracticeRecordSchema.parse(rawRec);
      const monthKey = getMonthKeyFromLocalDate(rec.localDate);
      const bucket = byMonth.get(monthKey);
      if (bucket) {
        bucket.push(rec);
      } else {
        byMonth.set(monthKey, [rec]);
      }
    }

    // Check every month file before writing to any, so a conflict leaves them all untouched
    const appends: PendingJsonlAppend[] = [];
    const conflictingKeys = new Set<string>();
    for (const [monthKey, monthRecords] of byMonth.entries()) {
      const append = await prepareJsonlAppend(
        state.libraryPath,
        ['sessions', this.deviceId, `${monthKey}.jsonl`],
        monthRecords
      );
      for (const key of append.conflictingKeys) conflictingKeys.add(key);
      appends.push(append);
    }
    if (conflictingKeys.size > 0) {
      throw new PracticeRecordConflictError(conflictingKeys);
    }
    for (const append of appends) {
      await writeJsonlAppend(state.libraryPath, append);
    }

    // Merge into in-memory state
    const merged = mergePracticeRecords([...state.practiceRecords, ...records]);
    const derived = deriveHistorySummaries(merged);
    state.practiceRecords = merged;
    state.songIdsWithHistory = Array.from(derived.songIds);
    state.lastPractisedBpmBySongId = derived.lastPractisedBpmBySongId;
    return state.practiceRecords;
  }
}

export async function findContainingGitRepo(targetPath: string): Promise<string | null> {
  let current = path.resolve(targetPath);
  for (;;) {
    try {
      await fs.lstat(path.join(current, '.git'));
      return current;
    } catch {
      // No .git entry here; keep walking up
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function describeUnreadableFolder(relativePath: string, err: unknown): DamagedFileReport {
  return {
    relativePath,
    reason: `The folder could not be read: ${err instanceof Error ? err.message : String(err)}`,
    isFolder: true,
  };
}

function isMissingError(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

async function loadJsonDirectory<T extends { id: string }>(
  libraryPath: string,
  subdir: string,
  schema: { safeParse: (data: unknown) => { success: true; data: T } | { success: false } }
): Promise<{
  records: T[];
  damaged: DamagedFileReport[];
  newerVersion: number | null;
}> {
  const records: T[] = [];
  const damaged: DamagedFileReport[] = [];
  let newerVersion: number | null = null;

  let dirPath: string;
  try {
    dirPath = await resolveLibraryPath(libraryPath, [subdir]);
  } catch (err) {
    damaged.push({
      relativePath: subdir,
      reason: isLibraryPathError(err)
        ? 'Symbolic link is not allowed inside the library'
        : err instanceof Error
          ? err.message
          : 'Invalid directory path',
    });
    return { records, damaged, newerVersion };
  }

  let entries: string[];
  try {
    entries = await fs.readdir(dirPath);
  } catch (err) {
    if (!isMissingError(err)) damaged.push(describeUnreadableFolder(subdir, err));
    return { records, damaged, newerVersion };
  }

  const jsonFiles = entries.filter((name) => name.endsWith('.json') && !name.startsWith('.tmp-'));
  for (const fileName of jsonFiles) {
    const relPath = toPosixRelativePath(subdir, fileName);
    try {
      const rawText = await readLibraryFileText(libraryPath, [subdir, fileName]);
      const rawJson: unknown = JSON.parse(rawText);
      const newer = detectNewerSchemaVersion(rawJson);
      if (newer !== null) {
        newerVersion = Math.max(newerVersion ?? 0, newer);
        continue;
      }
      const parsed = schema.safeParse(rawJson);
      if (parsed.success) {
        const expectedId = fileName.slice(0, -'.json'.length);
        if (parsed.data.id !== expectedId) {
          damaged.push({
            relativePath: relPath,
            reason: 'Record ID does not match filename',
          });
          continue;
        }
        records.push(parsed.data);
      } else {
        damaged.push({ relativePath: relPath, reason: 'Invalid record schema' });
      }
    } catch (err) {
      damaged.push({
        relativePath: relPath,
        reason: isLibraryPathError(err)
          ? 'Symbolic link is not allowed inside the library'
          : err instanceof Error
            ? err.message
            : 'Unreadable JSON file',
      });
    }
  }

  return { records, damaged, newerVersion };
}

/** Compares what the user saved. updatedAt changes on every retry, so it is left out. */
function getPracticeRecordContent(record: PracticeRecord): string {
  return JSON.stringify({ ...PracticeRecordSchema.parse(record), updatedAt: undefined });
}

interface PendingJsonlAppend {
  relativeSegments: readonly string[];
  payload: string | null;
  conflictingKeys: string[];
}

async function prepareJsonlAppend(
  libraryPath: string,
  relativeSegments: readonly string[],
  records: readonly PracticeRecord[]
): Promise<PendingJsonlAppend> {
  let existingText = '';
  let fileExists = false;
  try {
    existingText = await readLibraryFileText(libraryPath, relativeSegments);
    fileExists = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const existingContents = new Map<string, Set<string>>();
  if (fileExists && existingText.length > 0) {
    for (const line of existingText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = PracticeRecordSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) {
          const key = getPracticeRecordKey(parsed.data);
          const contents = existingContents.get(key) ?? new Set<string>();
          contents.add(getPracticeRecordContent(parsed.data));
          existingContents.set(key, contents);
        }
      } catch {
        // Leave corrupt lines untouched
      }
    }
  }

  const conflictingKeys = records
    .filter((r) => {
      const contents = existingContents.get(getPracticeRecordKey(r));
      return contents !== undefined && !contents.has(getPracticeRecordContent(r));
    })
    .map(getPracticeRecordKey);
  const toWrite = records.filter((r) => !existingContents.has(getPracticeRecordKey(r)));
  if (toWrite.length === 0) {
    return { relativeSegments, payload: null, conflictingKeys };
  }

  const needsLeadingNewline =
    fileExists && existingText.length > 0 && !existingText.endsWith('\n');
  const payload =
    (needsLeadingNewline ? '\n' : '') +
    toWrite.map((r) => JSON.stringify(r)).join('\n') +
    '\n';
  return { relativeSegments, payload, conflictingKeys };
}

async function writeJsonlAppend(libraryPath: string, append: PendingJsonlAppend): Promise<void> {
  if (append.payload === null) return;
  const handle = await openLibraryFileAppend(libraryPath, append.relativeSegments);
  try {
    await handle.writeFile(append.payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const MAX_DAILY_BACKUPS = 14;

/**
 * On the first launch each day, copies all JSON and JSONL files (excluding pdfs/ and lock.json)
 * into backups/YYYY-MM-DD/ with a library-scoped marker file, and prunes only app-created
 * backup folders beyond the latest 14 days.
 *
 * Skips and reports individual unreadable/linked files instead of aborting the whole backup,
 * marks backups with skipped files as incomplete so they are retried on the next launch, and
 * only ignores a missing sessions folder.
 */
export async function runDailyBackupWithReport(
  libraryPath: string,
  now = new Date(),
  expectedLibraryId?: string
): Promise<DailyBackupResult> {
  const dateKey = formatLocalDate(now);
  const backupsRoot = await resolveLibraryPath(libraryPath, ['backups']);
  const backupsStat = await fs.lstat(backupsRoot).catch((err) => {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') return null;
    throw err;
  });
  if (backupsStat && !backupsStat.isDirectory()) {
    throw new Error('Cannot run backup: backups path is not a folder.');
  }

  let libraryId: string;
  if (expectedLibraryId !== undefined) {
    libraryId = SafeIdSchema.parse(expectedLibraryId);
  } else {
    const metaRaw = JSON.parse(await readLibraryFileText(libraryPath, ['library.json'])) as unknown;
    libraryId = LibraryMetaSchema.parse(metaRaw).libraryId;
  }

  const todayDir = await resolveLibraryPath(libraryPath, ['backups', dateKey]);
  let replaceExistingIncomplete = false;

  try {
    const existingStat = await fs.lstat(todayDir);
    if (!existingStat.isDirectory()) {
      throw new Error(`Cannot run backup: backups/${dateKey} is not a folder.`);
    }
    // Check if today's backup has a complete marker for this library
    try {
      const markerText = await readLibraryFileText(libraryPath, [
        'backups',
        dateKey,
        BACKUP_MARKER_FILENAME,
      ]);
      const parsedMarker = BackupMarkerSchema.safeParse(JSON.parse(markerText));
      if (
        parsedMarker.success &&
        parsedMarker.data.libraryId === libraryId &&
        parsedMarker.data.complete
      ) {
        return { status: 'already_exists', issues: [] };
      }
      if (parsedMarker.success && parsedMarker.data.libraryId === libraryId && !parsedMarker.data.complete) {
        replaceExistingIncomplete = true;
      } else {
        // Unmarked or foreign folder: never overwrite it
        return { status: 'already_exists', issues: [] };
      }
    } catch {
      // Unmarked or unreadable folder: leave it untouched
      return { status: 'already_exists', issues: [] };
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const issues: DamagedFileReport[] = [];
  const tmpDirName = `.tmp-${dateKey}-${crypto.randomUUID()}`;
  const tmpDir = await resolveLibraryPath(libraryPath, ['backups', tmpDirName]);
  await fs.mkdir(tmpDir, { recursive: true });

  const formatIssueReason = (err: unknown): string => {
    if (isLibraryPathError(err)) {
      return 'Symbolic link is not allowed inside the library';
    }
    return err instanceof Error ? err.message : String(err);
  };

  try {
    // Copy top-level library.json and settings.json
    for (const topFile of ['library.json', 'settings.json']) {
      try {
        await copyLibraryFileToPath(libraryPath, [topFile], path.join(tmpDir, topFile));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') continue;
        issues.push({ relativePath: topFile, reason: formatIssueReason(err) });
      }
    }

    // Copy documents/*.json and songs/*.json
    for (const dirName of ['documents', 'songs']) {
      let srcDir: string;
      try {
        srcDir = await resolveLibraryPath(libraryPath, [dirName]);
      } catch (err) {
        issues.push({ relativePath: dirName, reason: formatIssueReason(err) });
        continue;
      }
      const dstDir = path.join(tmpDir, dirName);
      let entries: string[];
      try {
        entries = await fs.readdir(srcDir);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') continue;
        issues.push({ relativePath: dirName, reason: formatIssueReason(err) });
        continue;
      }
      const jsonFiles = entries.filter((f) => f.endsWith('.json') && !f.startsWith('.tmp-'));
      let createdDstDir = false;
      for (const f of jsonFiles) {
        if (!createdDstDir) {
          await fs.mkdir(dstDir, { recursive: true });
          createdDstDir = true;
        }
        try {
          await copyLibraryFileToPath(libraryPath, [dirName, f], path.join(dstDir, f));
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT') continue;
          issues.push({
            relativePath: toPosixRelativePath(dirName, f),
            reason: formatIssueReason(err),
          });
        }
      }
    }

    // Copy sessions/<deviceId>/*.jsonl (ignore only a missing sessions folder)
    let sessionsSrc: string | null = null;
    try {
      sessionsSrc = await resolveLibraryPath(libraryPath, ['sessions']);
    } catch (err) {
      issues.push({ relativePath: 'sessions', reason: formatIssueReason(err) });
    }

    if (sessionsSrc) {
      let deviceDirs: string[] | null = null;
      try {
        deviceDirs = await fs.readdir(sessionsSrc);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== 'ENOENT') {
          issues.push({ relativePath: 'sessions', reason: formatIssueReason(err) });
        }
      }

      if (deviceDirs) {
        for (const dev of deviceDirs) {
          const devRel = toPosixRelativePath('sessions', dev);
          let devSrc: string;
          try {
            devSrc = await resolveLibraryPath(libraryPath, ['sessions', dev]);
          } catch (err) {
            issues.push({ relativePath: devRel, reason: formatIssueReason(err) });
            continue;
          }
          let stat;
          try {
            stat = await fs.lstat(devSrc);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'ENOENT') {
              issues.push({ relativePath: devRel, reason: formatIssueReason(err) });
            }
            continue;
          }
          if (!stat.isDirectory()) continue;

          let devFiles: string[];
          try {
            devFiles = (await fs.readdir(devSrc)).filter((f) => f.endsWith('.jsonl'));
          } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'ENOENT') {
              issues.push({ relativePath: devRel, reason: formatIssueReason(err) });
            }
            continue;
          }

          if (devFiles.length === 0) continue;
          const devDst = path.join(tmpDir, 'sessions', dev);
          let createdDevDst = false;
          for (const f of devFiles) {
            if (!createdDevDst) {
              await fs.mkdir(devDst, { recursive: true });
              createdDevDst = true;
            }
            try {
              await copyLibraryFileToPath(libraryPath, ['sessions', dev, f], path.join(devDst, f));
            } catch (err) {
              const code = (err as NodeJS.ErrnoException | null)?.code;
              if (code === 'ENOENT') continue;
              issues.push({
                relativePath: toPosixRelativePath('sessions', dev, f),
                reason: formatIssueReason(err),
              });
            }
          }
        }
      }
    }

    const complete = issues.length === 0;
    const marker = BackupMarkerSchema.parse({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      libraryId,
      backupDate: dateKey,
      createdAt: now.toISOString(),
      complete,
    });
    await writeJsonAtomic(path.join(tmpDir, BACKUP_MARKER_FILENAME), marker);

    if (replaceExistingIncomplete) {
      const existingFiles = await listBackupRelativeFiles(todayDir);
      const newFiles = await listBackupRelativeFiles(tmpDir);
      let losesFiles = false;
      for (const rel of existingFiles) {
        if (!newFiles.has(rel)) {
          losesFiles = true;
          break;
        }
      }
      if (losesFiles) {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        return { status: 'incomplete', issues };
      }

      const staleDir = await resolveLibraryPath(libraryPath, [
        'backups',
        `.stale-${dateKey}-${crypto.randomUUID()}`,
      ]);
      await renameWithRetry(todayDir, staleDir);
      try {
        await renameWithRetry(tmpDir, todayDir);
      } catch (err) {
        await renameWithRetry(staleDir, todayDir).catch(() => {});
        throw err;
      }
      await fs.rm(staleDir, { recursive: true, force: true }).catch(() => {});
    } else {
      await renameWithRetry(tmpDir, todayDir);
    }
  } catch (err) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  // Prune only real backup folders created by this library beyond MAX_DAILY_BACKUPS
  try {
    const entries = await fs.readdir(backupsRoot);
    const managedDayDirs: string[] = [];
    for (const name of entries) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) continue;
      let entryPath: string;
      try {
        entryPath = await resolveLibraryPath(libraryPath, ['backups', name]);
      } catch {
        continue;
      }
      const stat = await fs.lstat(entryPath).catch(() => null);
      if (!stat || !stat.isDirectory()) continue;

      try {
        const markerText = await readLibraryFileText(libraryPath, [
          'backups',
          name,
          BACKUP_MARKER_FILENAME,
        ]);
        const markerJson = JSON.parse(markerText) as unknown;
        const parsedMarker = BackupMarkerSchema.safeParse(markerJson);
        if (parsedMarker.success && parsedMarker.data.libraryId === libraryId) {
          managedDayDirs.push(name);
        }
      } catch {
        // Leave unmarked or unreadable dated folders untouched
      }
    }

    managedDayDirs.sort();
    if (managedDayDirs.length > MAX_DAILY_BACKUPS) {
      const toRemove = managedDayDirs.slice(0, managedDayDirs.length - MAX_DAILY_BACKUPS);
      for (const oldDir of toRemove) {
        const target = await resolveLibraryPath(libraryPath, ['backups', oldDir]);
        await fs.rm(target, { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // Best-effort prune
  }

  return { status: issues.length === 0 ? 'created' : 'incomplete', issues };
}

async function listBackupRelativeFiles(
  rootDir: string,
  prefix = ''
): Promise<Set<string>> {
  const files = new Set<string>();
  const currentDir = prefix ? path.join(rootDir, prefix) : rootDir;
  let entries: string[];
  try {
    entries = await fs.readdir(currentDir);
  } catch {
    return files;
  }
  for (const name of entries) {
    if (!prefix && name === BACKUP_MARKER_FILENAME) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    const full = path.join(currentDir, name);
    const stat = await fs.lstat(full).catch(() => null);
    if (!stat) continue;
    if (stat.isDirectory()) {
      const nested = await listBackupRelativeFiles(rootDir, rel);
      for (const f of nested) files.add(f);
    } else if (stat.isFile()) {
      files.add(rel);
    }
  }
  return files;
}

export async function runDailyBackup(
  libraryPath: string,
  now = new Date(),
  expectedLibraryId?: string
): Promise<boolean> {
  const result = await runDailyBackupWithReport(libraryPath, now, expectedLibraryId);
  return result.status === 'created' || result.status === 'incomplete';
}

function deriveHistorySummaries(mergedRecords: readonly PracticeRecord[]): {
  songIds: Set<string>;
  lastPractisedBpmBySongId: Record<string, number>;
} {
  const songIds = new Set<string>();
  const latestTempoRecordBySongId = new Map<
    string,
    { startedAt: string; updatedAt: string; bpm: number }
  >();

  for (const record of mergedRecords) {
    if (!record.deleted && record.activity.type === 'song') {
      const songId = record.activity.songId;
      songIds.add(songId);

      let bpm: number | null = null;
      if (record.tempoSegments.length > 0) {
        const lastSeg = record.tempoSegments[record.tempoSegments.length - 1];
        if (lastSeg) {
          bpm = lastSeg.bpm;
        }
      } else {
        const candidates = [
          record.bestTempos.perfect,
          record.bestTempos.clean,
          record.bestTempos.sloppy,
        ].filter((v): v is number => typeof v === 'number');
        if (candidates.length > 0) {
          bpm = Math.max(...candidates);
        }
      }

      if (bpm !== null) {
        const prev = latestTempoRecordBySongId.get(songId);
        if (
          !prev ||
          record.startedAt > prev.startedAt ||
          (record.startedAt === prev.startedAt && record.updatedAt > prev.updatedAt)
        ) {
          latestTempoRecordBySongId.set(songId, {
            startedAt: record.startedAt,
            updatedAt: record.updatedAt,
            bpm,
          });
        }
      }
    }
  }

  const lastPractisedBpmBySongId: Record<string, number> = {};
  for (const [songId, entry] of latestTempoRecordBySongId.entries()) {
    lastPractisedBpmBySongId[songId] = entry.bpm;
  }

  return { songIds, lastPractisedBpmBySongId };
}

async function scanPracticeHistory(libraryPath: string): Promise<{
  records: PracticeRecord[];
  songIds: Set<string>;
  lastPractisedBpmBySongId: Record<string, number>;
  damaged: DamagedFileReport[];
  newerVersion: number | null;
}> {
  const allValidRecords: PracticeRecord[] = [];
  const damaged: DamagedFileReport[] = [];
  let newerVersion: number | null = null;

  let sessionsDir: string;
  try {
    sessionsDir = await resolveLibraryPath(libraryPath, ['sessions']);
  } catch (err) {
    damaged.push({
      relativePath: 'sessions',
      reason: isLibraryPathError(err)
        ? 'Symbolic link is not allowed inside the library'
        : err instanceof Error
          ? err.message
          : 'Invalid sessions folder',
    });
    return {
      records: [],
      songIds: new Set(),
      lastPractisedBpmBySongId: {},
      damaged,
      newerVersion,
    };
  }

  let deviceDirs: string[];
  try {
    deviceDirs = await fs.readdir(sessionsDir);
  } catch (err) {
    if (!isMissingError(err)) damaged.push(describeUnreadableFolder('sessions', err));
    return {
      records: [],
      songIds: new Set(),
      lastPractisedBpmBySongId: {},
      damaged,
      newerVersion,
    };
  }

  for (const deviceDir of deviceDirs) {
    let devicePath: string;
    try {
      devicePath = await resolveLibraryPath(libraryPath, ['sessions', deviceDir]);
    } catch (err) {
      damaged.push({
        relativePath: toPosixRelativePath('sessions', deviceDir),
        reason: isLibraryPathError(err)
          ? 'Symbolic link is not allowed inside the library'
          : err instanceof Error
            ? err.message
            : 'Invalid session folder',
      });
      continue;
    }
    let stat;
    try {
      stat = await fs.lstat(devicePath);
    } catch (err) {
      if (!isMissingError(err)) {
        damaged.push(
          describeUnreadableFolder(toPosixRelativePath('sessions', deviceDir), err)
        );
      }
      continue;
    }
    if (!stat.isDirectory()) continue;

    let files: string[];
    try {
      files = await fs.readdir(devicePath);
    } catch (err) {
      if (!isMissingError(err)) {
        damaged.push(
          describeUnreadableFolder(toPosixRelativePath('sessions', deviceDir), err)
        );
      }
      continue;
    }
    for (const fileName of files.filter((f) => f.endsWith('.jsonl'))) {
      const relPath = toPosixRelativePath('sessions', deviceDir, fileName);
      let text: string;
      try {
        text = await readLibraryFileText(libraryPath, ['sessions', deviceDir, fileName]);
      } catch (err) {
        damaged.push({
          relativePath: relPath,
          reason: isLibraryPathError(err)
            ? 'Symbolic link is not allowed inside the library'
            : err instanceof Error
              ? err.message
              : 'Unreadable log file',
        });
        continue;
      }

      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]?.trim();
        if (!line) continue;
        try {
          const rawJson: unknown = JSON.parse(line);
          const newer = detectNewerSchemaVersion(rawJson);
          if (newer !== null) {
            newerVersion = Math.max(newerVersion ?? 0, newer);
            continue;
          }
          const parsed = PracticeRecordSchema.safeParse(rawJson);
          if (!parsed.success) {
            damaged.push({
              relativePath: `${relPath}:${i + 1}`,
              reason: 'Invalid practice record',
            });
            continue;
          }
          allValidRecords.push(parsed.data);
        } catch {
          damaged.push({
            relativePath: `${relPath}:${i + 1}`,
            reason: 'Corrupt JSONL line',
          });
        }
      }
    }
  }

  const merged = mergePracticeRecords(allValidRecords);
  const { songIds, lastPractisedBpmBySongId } = deriveHistorySummaries(merged);

  return { records: merged, songIds, lastPractisedBpmBySongId, damaged, newerVersion };
}
