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
  CustomTuningSchema,
  detectNewerSchemaVersion,
  DocumentRecordSchema,
  LibraryMetaSchema,
  MetronomePresetSchema,
  PracticeRecordSchema,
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
import { copyFileAtomic, writeJsonAtomic } from './atomicWrite';
import {
  acquireLibraryLock,
  inspectLibraryLock,
  refreshLibraryLock,
  releaseLibraryLock,
} from './libraryLock';
import { computeFileSha256, getPdfPageCount } from './pdfMeta';

const SUBDIRS = ['pdfs', 'documents', 'songs', 'sessions', 'backups'] as const;

export interface OpenOptions {
  force?: boolean;
  now?: Date;
  disableAutoRefresh?: boolean;
  hostInfo?: { hostname?: string; platform?: string };
}

export class LibraryStore {
  private readonly deviceId: string;
  private state: LibraryState | null = null;
  private activeLock: LibraryLock | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private readonly openPdfHandles = new Map<string, fs.FileHandle>();

  constructor(deviceId: string) {
    this.deviceId = deviceId;
  }

  getState(): LibraryState | null {
    return this.state;
  }

  async open(libraryPath: string, options?: OpenOptions): Promise<OpenLibraryResult> {
    const resolvedPath = path.resolve(libraryPath);
    const now = options?.now ?? new Date();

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
    } else if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }

    try {
      await fs.mkdir(resolvedPath, { recursive: true });
    } catch (err) {
      return {
        status: 'error',
        message: `Could not access library folder: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const metaPath = path.join(resolvedPath, 'library.json');
    let meta: LibraryMeta | null = null;
    let isNewLibrary = false;

    try {
      const rawText = await fs.readFile(metaPath, 'utf8');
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
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        isNewLibrary = true;
      } else {
        return {
          status: 'error',
          message: `Could not read library.json: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    // Check lock before modifying anything
    const lockCheck = await inspectLibraryLock(resolvedPath, this.deviceId, now);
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

    // Ensure subdirectories exist
    for (const subdir of SUBDIRS) {
      await fs.mkdir(path.join(resolvedPath, subdir), { recursive: true });
    }

    // Create library.json if new
    if (isNewLibrary || !meta) {
      meta = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        libraryId: crypto.randomUUID(),
        createdAt: now.toISOString(),
      };
      await writeJsonAtomic(metaPath, meta);
    }

    // Acquire lock
    const lock = await acquireLibraryLock(resolvedPath, this.deviceId, now, options?.hostInfo);
    this.activeLock = lock;

    if (!options?.disableAutoRefresh) {
      this.refreshTimer = setInterval(() => {
        if (!this.state || !this.activeLock) return;
        refreshLibraryLock(this.state.libraryPath, this.activeLock)
          .then((updated) => {
            this.activeLock = updated;
          })
          .catch(() => {
            // Transient network errors will be retried on the next interval
          });
      }, LOCK_REFRESH_INTERVAL_MS);
      this.refreshTimer.unref();
    }

    const damagedFiles: DamagedFileReport[] = [];
    let newerVersionFound: number | null = null;

    // Load settings.json
    const settingsPath = path.join(resolvedPath, 'settings.json');
    let settings: LibrarySettings = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: [],
      metronomePresets: [],
      updatedAt: now.toISOString(),
    };
    try {
      const rawText = await fs.readFile(settingsPath, 'utf8');
      const rawJson: unknown = JSON.parse(rawText);
      const newer = detectNewerSchemaVersion(rawJson);
      if (newer !== null) {
        newerVersionFound = Math.max(newerVersionFound ?? 0, newer);
      } else {
        const parsed = SettingsSchema.safeParse(rawJson);
        if (parsed.success) {
          settings = parsed.data;
        } else {
          damagedFiles.push({
            relativePath: 'settings.json',
            reason: 'Invalid settings format',
          });
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        await writeJsonAtomic(settingsPath, settings);
      } else {
        damagedFiles.push({
          relativePath: 'settings.json',
          reason: err instanceof Error ? err.message : 'Unreadable JSON',
        });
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

    this.state = {
      libraryPath: resolvedPath,
      meta,
      settings,
      documents: documentsResult.records,
      songs: songsResult.records,
      damagedFiles,
      readOnlyReason,
      songIdsWithHistory: Array.from(historyResult.songIds),
      lastPractisedBpmBySongId: historyResult.lastPractisedBpmBySongId,
      practiceRecords: historyResult.records,
    };

    // Perform daily backup (first launch each day, keep latest 14 days) when writable
    if (!readOnlyReason) {
      await runDailyBackup(resolvedPath, now).catch(() => {
        // Backup errors should not prevent opening the library
      });
    }

    return { status: 'opened', state: this.state };
  }

  async reload(): Promise<OpenLibraryResult> {
    if (!this.state) {
      return { status: 'error', message: 'No library is currently open.' };
    }
    return this.open(this.state.libraryPath, { force: true });
  }

  async close(): Promise<void> {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    await this.closeAllPdfHandles();
    if (this.state) {
      await releaseLibraryLock(this.state.libraryPath, this.deviceId);
    }
    this.activeLock = null;
    this.state = null;
  }

  private async closeAllPdfHandles(): Promise<void> {
    const handles = Array.from(this.openPdfHandles.values());
    this.openPdfHandles.clear();
    await Promise.all(handles.map((h) => h.close().catch(() => {})));
  }

  private async getOrOpenPdfHandle(documentId: string, fullPath: string): Promise<fs.FileHandle> {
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

    const handle = await fs.open(fullPath, 'r');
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

  async importPdf(sourceFilePath: string): Promise<ImportPdfResult> {
    const state = this.requireWritableState();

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
          const existingFullPath = await this.resolveLibrarySubpath(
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

    const pdfsDir = path.join(state.libraryPath, 'pdfs');
    await fs.mkdir(pdfsDir, { recursive: true });
    const existingFiles = await fs.readdir(pdfsDir);

    const originalFileName = path.basename(sourceFilePath).normalize('NFC');
    const sanitized = sanitizePdfFilename(originalFileName);
    const uniqueName = resolveUniqueFilename(sanitized, existingFiles);
    const destPath = path.join(pdfsDir, uniqueName);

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

    const docJsonPath = path.join(state.libraryPath, 'documents', `${docRecord.id}.json`);
    await writeJsonAtomic(docJsonPath, docRecord);

    state.documents = [...state.documents, docRecord];
    return { status: 'imported', document: docRecord };
  }

  async createSong(rawInput: CreateSongInput): Promise<SongRecord> {
    const state = this.requireWritableState();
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

    const songPath = path.join(state.libraryPath, 'songs', `${song.id}.json`);
    await writeJsonAtomic(songPath, song);

    state.songs = [...state.songs, song];
    return song;
  }

  async updateSong(rawInput: UpdateSongInput): Promise<SongRecord> {
    const state = this.requireWritableState();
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

    const songPath = path.join(state.libraryPath, 'songs', `${updated.id}.json`);
    await writeJsonAtomic(songPath, updated);

    state.songs = state.songs.map((s) => (s.id === updated.id ? updated : s));
    return updated;
  }

  async setSongArchived(songId: string, archived: boolean): Promise<SongRecord> {
    const state = this.requireWritableState();
    const existing = state.songs.find((s) => s.id === songId);
    if (!existing) {
      throw new Error(`Song not found: ${songId}`);
    }

    const updated: SongRecord = {
      ...existing,
      archived,
      updatedAt: new Date().toISOString(),
    };
    const songPath = path.join(state.libraryPath, 'songs', `${updated.id}.json`);
    await writeJsonAtomic(songPath, updated);

    state.songs = state.songs.map((s) => (s.id === updated.id ? updated : s));
    return updated;
  }

  async deleteSong(songId: string): Promise<void> {
    const state = this.requireWritableState();
    const existing = state.songs.find((s) => s.id === songId);
    if (!existing) {
      throw new Error(`Song not found: ${songId}`);
    }

    // Re-check sessions on disk to make sure no practice records exist
    const historyCheck = await scanPracticeHistory(state.libraryPath);
    state.songIdsWithHistory = Array.from(historyCheck.songIds);
    if (historyCheck.songIds.has(songId)) {
      throw new Error(
        'This song has practice history and cannot be permanently deleted. Archive it instead.'
      );
    }

    const songPath = path.join(state.libraryPath, 'songs', `${songId}.json`);
    await fs.unlink(songPath);
    state.songs = state.songs.filter((s) => s.id !== songId);
  }

  async readDocumentPdfBytes(documentId: string): Promise<Uint8Array> {
    const fullPath = await this.resolveDocumentPdfPath(documentId);
    try {
      const buffer = await fs.readFile(fullPath);
      return new Uint8Array(buffer);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        throw new Error('PDF_MISSING: The PDF file is missing from the library.', { cause: err });
      }
      throw err;
    }
  }

  async getDocumentPdfInfo(documentId: string): Promise<{ fileSize: number }> {
    const fullPath = await this.resolveDocumentPdfPath(documentId);
    try {
      const stat = await fs.stat(fullPath);
      return { fileSize: stat.size };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        throw new Error('PDF_MISSING: The PDF file is missing from the library.', { cause: err });
      }
      throw err;
    }
  }

  async readDocumentPdfRange(
    documentId: string,
    start: number,
    end: number
  ): Promise<Uint8Array> {
    const fullPath = await this.resolveDocumentPdfPath(documentId);
    const safeStart = Math.max(0, Math.floor(start));
    const safeEnd = Math.max(safeStart, Math.floor(end));
    const length = safeEnd - safeStart;
    if (length === 0) {
      return new Uint8Array(0);
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const handle = await this.getOrOpenPdfHandle(documentId, fullPath);
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await handle.read(buffer, 0, length, safeStart);
        return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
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

  private async resolveDocumentPdfPath(documentId: string): Promise<string> {
    if (!this.state) {
      throw new Error('No library is currently open.');
    }
    const doc = this.state.documents.find((d) => d.id === documentId);
    if (!doc) {
      throw new Error(`PDF_MISSING: Document record not found (${documentId}).`);
    }
    return this.resolveLibrarySubpath(this.state.libraryPath, doc.storedRelativePath);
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
    const state = this.requireWritableState();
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

    const settingsPath = path.join(state.libraryPath, 'settings.json');
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.metronomePresets;
  }

  async renameMetronomePreset(presetId: string, rawName: string): Promise<MetronomePreset[]> {
    const state = this.requireWritableState();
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

    const settingsPath = path.join(state.libraryPath, 'settings.json');
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.metronomePresets;
  }

  async deleteMetronomePreset(presetId: string): Promise<MetronomePreset[]> {
    const state = this.requireWritableState();
    const nextPresets = state.settings.metronomePresets.filter((p) => p.id !== presetId);
    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      metronomePresets: nextPresets,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = path.join(state.libraryPath, 'settings.json');
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.metronomePresets;
  }

  async saveCustomTuning(rawInput: SaveCustomTuningInput): Promise<CustomTuning[]> {
    const state = this.requireWritableState();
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

    const settingsPath = path.join(state.libraryPath, 'settings.json');
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.customTunings;
  }

  async deleteCustomTuning(tuningId: string): Promise<CustomTuning[]> {
    const state = this.requireWritableState();
    const nextTunings = state.settings.customTunings.filter((t) => t.id !== tuningId);
    const updatedSettings: LibrarySettings = SettingsSchema.parse({
      ...state.settings,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      customTunings: nextTunings,
      updatedAt: new Date().toISOString(),
    });

    const settingsPath = path.join(state.libraryPath, 'settings.json');
    await writeJsonAtomic(settingsPath, updatedSettings);
    state.settings = updatedSettings;
    return updatedSettings.customTunings;
  }

  buildNewPracticeRecords(rawInputs: readonly SavePracticeRecordInput[]): PracticeRecord[] {
    this.requireWritableState();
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
    const state = this.requireWritableState();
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
    const state = this.requireWritableState();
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
   * (id, revision) so retries after a network drop never write duplicates.
   */
  async appendPracticeRecords(records: readonly PracticeRecord[]): Promise<PracticeRecord[]> {
    const state = this.requireWritableState();
    if (records.length === 0) return state.practiceRecords;

    // Verify library root is currently accessible (fails fast on disconnected network drive)
    await fs.access(state.libraryPath);

    const deviceDir = path.join(state.libraryPath, 'sessions', this.deviceId);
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

    for (const [monthKey, monthRecords] of byMonth.entries()) {
      const filePath = path.join(deviceDir, `${monthKey}.jsonl`);
      await appendJsonlRecordsIdempotent(filePath, monthRecords);
    }

    // Merge into in-memory state
    const merged = mergePracticeRecords([...state.practiceRecords, ...records]);
    const derived = deriveHistorySummaries(merged);
    state.practiceRecords = merged;
    state.songIdsWithHistory = Array.from(derived.songIds);
    state.lastPractisedBpmBySongId = derived.lastPractisedBpmBySongId;
    return state.practiceRecords;
  }

  private async resolveLibrarySubpath(
    libraryPath: string,
    relativePosixPath: string
  ): Promise<string> {
    if (
      !relativePosixPath ||
      relativePosixPath.includes('\0') ||
      relativePosixPath.includes('\\') ||
      relativePosixPath.startsWith('/') ||
      /^[a-zA-Z]:/.test(relativePosixPath)
    ) {
      throw new Error(`Invalid relative path outside library: ${relativePosixPath}`);
    }

    const segments = relativePosixPath.split('/');
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new Error(`Invalid relative path outside library: ${relativePosixPath}`);
    }

    const resolvedRoot = path.resolve(libraryPath);
    const normalized = path.resolve(resolvedRoot, ...segments);
    const rel = path.relative(resolvedRoot, normalized);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Invalid relative path outside library: ${relativePosixPath}`);
    }

    // Also resolve symlinks to ensure no link inside the library escapes the root
    const realRoot = await fs.realpath(resolvedRoot);
    try {
      const realTarget = await fs.realpath(normalized);
      const realRel = path.relative(realRoot, realTarget);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new Error(`Invalid symlink path outside library: ${relativePosixPath}`);
      }
      return realTarget;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        // Distinguish a dangling symlink escaping the library from a genuinely missing file
        try {
          const lstat = await fs.lstat(normalized);
          if (lstat.isSymbolicLink()) {
            throw new Error(`Invalid symlink path outside library: ${relativePosixPath}`, {
              cause: err,
            });
          }
        } catch (lstatErr) {
          if (lstatErr instanceof Error && lstatErr.message.startsWith('Invalid symlink')) {
            throw lstatErr;
          }
        }
        // Check that parent directory (if it exists) is also inside realRoot
        try {
          const realParent = await fs.realpath(path.dirname(normalized));
          const parentRel = path.relative(realRoot, realParent);
          if (parentRel.startsWith('..') || path.isAbsolute(parentRel)) {
            throw new Error(`Invalid symlink path outside library: ${relativePosixPath}`, {
              cause: err,
            });
          }
        } catch (parentErr) {
          if (parentErr instanceof Error && parentErr.message.startsWith('Invalid symlink')) {
            throw parentErr;
          }
        }
        return normalized;
      }
      throw err;
    }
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

async function loadJsonDirectory<T>(
  libraryPath: string,
  subdir: string,
  schema: { safeParse: (data: unknown) => { success: true; data: T } | { success: false } }
): Promise<{
  records: T[];
  damaged: DamagedFileReport[];
  newerVersion: number | null;
}> {
  const dirPath = path.join(libraryPath, subdir);
  const records: T[] = [];
  const damaged: DamagedFileReport[] = [];
  let newerVersion: number | null = null;

  let entries: string[];
  try {
    entries = await fs.readdir(dirPath);
  } catch {
    return { records, damaged, newerVersion };
  }

  const jsonFiles = entries.filter((name) => name.endsWith('.json') && !name.startsWith('.tmp-'));
  for (const fileName of jsonFiles) {
    const fullPath = path.join(dirPath, fileName);
    const relPath = toPosixRelativePath(subdir, fileName);
    try {
      const rawText = await fs.readFile(fullPath, 'utf8');
      const rawJson: unknown = JSON.parse(rawText);
      const newer = detectNewerSchemaVersion(rawJson);
      if (newer !== null) {
        newerVersion = Math.max(newerVersion ?? 0, newer);
        continue;
      }
      const parsed = schema.safeParse(rawJson);
      if (parsed.success) {
        records.push(parsed.data);
      } else {
        damaged.push({ relativePath: relPath, reason: 'Invalid record schema' });
      }
    } catch (err) {
      damaged.push({
        relativePath: relPath,
        reason: err instanceof Error ? err.message : 'Unreadable JSON file',
      });
    }
  }

  return { records, damaged, newerVersion };
}

async function appendJsonlRecordsIdempotent(
  filePath: string,
  records: readonly PracticeRecord[]
): Promise<void> {
  let existingText = '';
  let fileExists = false;
  try {
    existingText = await fs.readFile(filePath, 'utf8');
    fileExists = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }

  const existingKeys = new Set<string>();
  if (fileExists && existingText.length > 0) {
    for (const line of existingText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = PracticeRecordSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) {
          existingKeys.add(`${parsed.data.id}::${parsed.data.revision}`);
        }
      } catch {
        // Leave corrupt lines untouched
      }
    }
  }

  const toWrite = records.filter((r) => !existingKeys.has(`${r.id}::${r.revision}`));
  if (toWrite.length === 0) {
    return;
  }

  const needsLeadingNewline =
    fileExists && existingText.length > 0 && !existingText.endsWith('\n');
  const payload =
    (needsLeadingNewline ? '\n' : '') +
    toWrite.map((r) => JSON.stringify(r)).join('\n') +
    '\n';

  const handle = await fs.open(filePath, 'a');
  try {
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

const MAX_DAILY_BACKUPS = 14;

/**
 * On the first launch each day, copies all JSON and JSONL files (excluding pdfs/ and lock.json)
 * into backups/YYYY-MM-DD/ and prunes backup folders beyond the latest 14 days.
 */
export async function runDailyBackup(libraryPath: string, now = new Date()): Promise<boolean> {
  const dateKey = formatLocalDate(now);
  const backupsRoot = path.join(libraryPath, 'backups');
  const todayDir = path.join(backupsRoot, dateKey);

  try {
    await fs.access(todayDir);
    // Today's backup already exists
    return false;
  } catch {
    // Not backed up yet today
  }

  const tmpDir = path.join(backupsRoot, `.tmp-${dateKey}-${crypto.randomUUID()}`);
  await fs.mkdir(tmpDir, { recursive: true });

  try {
    // Copy top-level library.json and settings.json
    for (const topFile of ['library.json', 'settings.json']) {
      const src = path.join(libraryPath, topFile);
      try {
        await fs.copyFile(src, path.join(tmpDir, topFile));
      } catch {
        // Ignore if missing
      }
    }

    // Copy documents/*.json and songs/*.json
    for (const dirName of ['documents', 'songs']) {
      const srcDir = path.join(libraryPath, dirName);
      const dstDir = path.join(tmpDir, dirName);
      let entries: string[];
      try {
        entries = await fs.readdir(srcDir);
      } catch {
        continue;
      }
      const jsonFiles = entries.filter((f) => f.endsWith('.json') && !f.startsWith('.tmp-'));
      if (jsonFiles.length > 0) {
        await fs.mkdir(dstDir, { recursive: true });
        for (const f of jsonFiles) {
          await fs.copyFile(path.join(srcDir, f), path.join(dstDir, f));
        }
      }
    }

    // Copy sessions/<deviceId>/*.jsonl
    const sessionsSrc = path.join(libraryPath, 'sessions');
    try {
      const deviceDirs = await fs.readdir(sessionsSrc);
      for (const dev of deviceDirs) {
        const devSrc = path.join(sessionsSrc, dev);
        const stat = await fs.stat(devSrc).catch(() => null);
        if (!stat || !stat.isDirectory()) continue;
        const files = (await fs.readdir(devSrc)).filter((f) => f.endsWith('.jsonl'));
        if (files.length === 0) continue;
        const devDst = path.join(tmpDir, 'sessions', dev);
        await fs.mkdir(devDst, { recursive: true });
        for (const f of files) {
          await fs.copyFile(path.join(devSrc, f), path.join(devDst, f));
        }
      }
    } catch {
      // No sessions yet
    }

    await fs.rename(tmpDir, todayDir);
  } catch (err) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  // Prune older daily backups beyond MAX_DAILY_BACKUPS
  try {
    const entries = await fs.readdir(backupsRoot);
    const dayDirs = entries.filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort();
    if (dayDirs.length > MAX_DAILY_BACKUPS) {
      const toRemove = dayDirs.slice(0, dayDirs.length - MAX_DAILY_BACKUPS);
      for (const oldDir of toRemove) {
        await fs.rm(path.join(backupsRoot, oldDir), { recursive: true, force: true }).catch(() => {});
      }
    }
  } catch {
    // Best-effort prune
  }

  return true;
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
  const sessionsDir = path.join(libraryPath, 'sessions');
  const allValidRecords: PracticeRecord[] = [];
  const damaged: DamagedFileReport[] = [];
  let newerVersion: number | null = null;

  let deviceDirs: string[];
  try {
    deviceDirs = await fs.readdir(sessionsDir);
  } catch {
    return {
      records: [],
      songIds: new Set(),
      lastPractisedBpmBySongId: {},
      damaged,
      newerVersion,
    };
  }

  for (const deviceDir of deviceDirs) {
    const devicePath = path.join(sessionsDir, deviceDir);
    let stat;
    try {
      stat = await fs.stat(devicePath);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;

    const files = await fs.readdir(devicePath);
    for (const fileName of files.filter((f) => f.endsWith('.jsonl'))) {
      const fullPath = path.join(devicePath, fileName);
      const relPath = toPosixRelativePath('sessions', deviceDir, fileName);
      let text: string;
      try {
        text = await fs.readFile(fullPath, 'utf8');
      } catch (err) {
        damaged.push({
          relativePath: relPath,
          reason: err instanceof Error ? err.message : 'Unreadable log file',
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
