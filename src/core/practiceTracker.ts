import { clampBpm } from './metronome';
import type { LibraryRef, PracticeRecord, SongRecord } from './schemas';

export type PracticeActivity = PracticeRecord['activity'];

export interface TempoSegment {
  bpm: number;
  seconds: number;
}

export interface PracticeDraftRecord {
  id: string;
  groupId: string;
  activity: PracticeActivity;
  startedAt: string;
  localDate: string;
  activeMs: number;
  tempoMsByBpm: Record<string, number>;
  tempoOrder: number[];
}

export interface RecoverySnapshot {
  schemaVersion: 1;
  libraryId?: string;
  libraryPath: string;
  savedAt: string;
  groupId: string;
  completedDrafts: PracticeDraftRecord[];
  currentDraft: PracticeDraftRecord | null;
}

export interface FinalizedDraft {
  id: string;
  groupId: string;
  activity: PracticeActivity;
  startedAt: string;
  localDate: string;
  activeSeconds: number;
  tempoSegments: TempoSegment[];
}

export type TimerStatus = 'idle' | 'running' | 'paused';

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Builds an ISO timestamp for noon local time on a YYYY-MM-DD calendar date.
 */
export function localDateNoonIso(localDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!match) {
    return new Date().toISOString();
  }
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  return new Date(year, month, day, 12, 0, 0, 0).toISOString();
}

/**
 * Moves an ISO timestamp to a new local calendar date (YYYY-MM-DD) while preserving
 * the original local time of day (hours, minutes, seconds, milliseconds).
 */
export function moveStartedAtToLocalDate(
  originalStartedAt: string,
  nextLocalDate: string
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nextLocalDate);
  if (!match) return originalStartedAt;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const orig = new Date(originalStartedAt);
  if (Number.isNaN(orig.getTime())) {
    return new Date(year, month, day, 12, 0, 0, 0).toISOString();
  }
  const moved = new Date(
    year,
    month,
    day,
    orig.getHours(),
    orig.getMinutes(),
    orig.getSeconds(),
    orig.getMilliseconds()
  );
  return moved.toISOString();
}

export function getMonthKeyFromLocalDate(localDate: string): string {
  return localDate.slice(0, 7);
}

export function activitiesEqual(a: PracticeActivity, b: PracticeActivity): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'song' && b.type === 'song') {
    return a.songId === b.songId && a.sectionId === b.sectionId;
  }
  if (a.type === 'exercise' && b.type === 'exercise') {
    return a.name === b.name;
  }
  return false;
}

export function draftToTempoSegments(draft: PracticeDraftRecord): TempoSegment[] {
  const segments: TempoSegment[] = [];
  for (const bpm of draft.tempoOrder) {
    const ms = draft.tempoMsByBpm[String(bpm)] ?? 0;
    const seconds = Math.round(ms / 1000);
    if (seconds > 0) {
      segments.push({ bpm: clampBpm(bpm), seconds });
    }
  }
  return segments;
}

export function finalizeDraft(draft: PracticeDraftRecord): FinalizedDraft {
  const activeSeconds = Math.max(0, Math.round(draft.activeMs / 1000));
  const tempoSegments = draftToTempoSegments(draft);
  return {
    id: draft.id,
    groupId: draft.groupId,
    activity: draft.activity,
    startedAt: draft.startedAt,
    localDate: draft.localDate,
    activeSeconds,
    tempoSegments,
  };
}

/** Finalizes drafts, leaving out any that round to 0 seconds. */
function finalizePractisedDrafts(drafts: readonly PracticeDraftRecord[]): FinalizedDraft[] {
  return drafts.map(finalizeDraft).filter((draft) => draft.activeSeconds > 0);
}

export function getHighestTempoUsed(segments: readonly TempoSegment[]): number | null {
  if (segments.length === 0) return null;
  let max = segments[0]!.bpm;
  for (let i = 1; i < segments.length; i += 1) {
    const bpm = segments[i]!.bpm;
    if (bpm > max) max = bpm;
  }
  return max;
}

/**
 * Merges append-only practice records across devices:
 * highest revision wins, then latest updatedAt. Deleted records are excluded.
 */
export function mergePracticeRecords(records: readonly PracticeRecord[]): PracticeRecord[] {
  const latestById = new Map<string, PracticeRecord>();
  for (const rec of records) {
    const prev = latestById.get(rec.id);
    if (
      !prev ||
      rec.revision > prev.revision ||
      (rec.revision === prev.revision && rec.updatedAt > prev.updatedAt)
    ) {
      latestById.set(rec.id, rec);
    }
  }

  const merged: PracticeRecord[] = [];
  for (const rec of latestById.values()) {
    if (!rec.deleted) {
      merged.push(rec);
    }
  }

  merged.sort((a, b) => {
    if (a.startedAt !== b.startedAt) return b.startedAt.localeCompare(a.startedAt);
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  return merged;
}

export function formatDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Formats a duration in seconds for human-readable display (e.g. "9h 40m 0s", "5m 30s", "45s").
 * Omits leading zero units while always showing seconds.
 */
export function formatPracticeActivityName(
  activity: PracticeActivity,
  songs: readonly SongRecord[],
  options?: { prefixExercise?: boolean }
): string {
  if (activity.type === 'exercise') {
    return options?.prefixExercise ? `Exercise: ${activity.name}` : activity.name;
  }
  const song = songs.find((s) => s.id === activity.songId);
  if (!song) return 'Unknown song';
  if (activity.sectionId) {
    const sec = song.sections.find((s) => s.id === activity.sectionId);
    return sec ? `${song.title} — ${sec.name}` : `${song.title} — Removed section`;
  }
  return song.title;
}

export function formatReadableDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hours > 0) {
    return `${hours}h ${mins}m ${secs}s`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * Parses a YYYY-MM-DD calendar date into local year/month/day components without UTC shift.
 */
function parseLocalDateParts(localDate: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Validate real calendar date (e.g. reject Feb 30)
  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * Formats a YYYY-MM-DD local date for display:
 * - "Today" / "Yesterday" when relative is true (default)
 * - "24 Dec" when in the same year as `now`
 * - "24 Dec 2025" when in a different year
 */
export function formatDisplayDate(
  localDate: string,
  options?: { now?: Date; relative?: boolean }
): string {
  const parts = parseLocalDateParts(localDate);
  if (!parts) return localDate;

  const now = options?.now ?? new Date();
  const relative = options?.relative ?? true;

  if (relative) {
    const todayStr = formatLocalDate(now);
    if (localDate === todayStr) return 'Today';

    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    if (localDate === formatLocalDate(yesterday)) return 'Yesterday';
  }

  const monthName = SHORT_MONTHS[parts.month - 1];
  if (parts.year === now.getFullYear()) {
    return `${parts.day} ${monthName}`;
  }
  return `${parts.day} ${monthName} ${parts.year}`;
}

/**
 * Parses duration strings such as "15:00", "1:05:30", or plain seconds ("90").
 * Returns null if invalid.
 */
export function parseDurationInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  const parts = trimmed.split(':');
  if (parts.length === 2) {
    const mins = Number.parseInt(parts[0] ?? '', 10);
    const secs = Number.parseInt(parts[1] ?? '', 10);
    if (
      Number.isInteger(mins) &&
      Number.isInteger(secs) &&
      mins >= 0 &&
      secs >= 0 &&
      secs < 60
    ) {
      return mins * 60 + secs;
    }
    return null;
  }
  if (parts.length === 3) {
    const hours = Number.parseInt(parts[0] ?? '', 10);
    const mins = Number.parseInt(parts[1] ?? '', 10);
    const secs = Number.parseInt(parts[2] ?? '', 10);
    if (
      Number.isInteger(hours) &&
      Number.isInteger(mins) &&
      Number.isInteger(secs) &&
      hours >= 0 &&
      mins >= 0 &&
      mins < 60 &&
      secs >= 0 &&
      secs < 60
    ) {
      return hours * 3600 + mins * 60 + secs;
    }
    return null;
  }
  return null;
}

export function extractDraftsFromRecovery(snapshot: RecoverySnapshot): FinalizedDraft[] {
  const drafts: PracticeDraftRecord[] = [...snapshot.completedDrafts];
  if (snapshot.currentDraft) {
    drafts.push(snapshot.currentDraft);
  }
  return finalizePractisedDrafts(drafts);
}

let fallbackIdCounter = 0;
function defaultIdGenerator(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `rec-${Date.now()}-${fallbackIdCounter}`;
}

function cloneDraft(d: PracticeDraftRecord): PracticeDraftRecord {
  return {
    ...d,
    activity: { ...d.activity },
    tempoMsByBpm: { ...d.tempoMsByBpm },
    tempoOrder: [...d.tempoOrder],
  };
}

/**
 * Deterministic practice timer engine.
 * Tracks active elapsed time, automatic per-tempo segments (including count-in
 * and muted bars while metronome runs), mid-session song/section switches within
 * a single groupId, sleep pauses, and recovery snapshots.
 */
export class PracticeTimerEngine {
  private status: TimerStatus = 'idle';
  private groupId: string | null = null;
  private completedDrafts: PracticeDraftRecord[] = [];
  private currentDraft: PracticeDraftRecord | null = null;
  private lastTickMs: number | null = null;
  private currentMetronomeBpm: number | null = null;
  private readonly makeId: () => string;

  constructor(idGenerator: () => string = defaultIdGenerator) {
    this.makeId = idGenerator;
  }

  getStatus(): TimerStatus {
    return this.status;
  }

  getCurrentDraft(): PracticeDraftRecord | null {
    return this.currentDraft ? cloneDraft(this.currentDraft) : null;
  }

  getCompletedDrafts(): PracticeDraftRecord[] {
    return this.completedDrafts.map(cloneDraft);
  }

  getTotalActiveSeconds(nowMs: number): number {
    let totalMs = 0;
    for (const d of this.completedDrafts) {
      totalMs += d.activeMs;
    }
    if (this.currentDraft) {
      totalMs += this.currentDraft.activeMs;
      if (this.status === 'running' && this.lastTickMs !== null) {
        totalMs += Math.max(0, nowMs - this.lastTickMs);
      }
    }
    return Math.floor(totalMs / 1000);
  }

  start(activity: PracticeActivity, nowMs: number, metronomeBpm: number | null): void {
    const normalizedBpm = metronomeBpm !== null ? clampBpm(metronomeBpm) : null;

    if (this.status === 'running') {
      this.tick(nowMs);
      this.currentMetronomeBpm = normalizedBpm;
      return;
    }

    if (this.status === 'paused' && this.currentDraft) {
      this.status = 'running';
      this.lastTickMs = nowMs;
      this.currentMetronomeBpm = normalizedBpm;
      return;
    }

    const groupId = this.makeId();
    const nowDate = new Date(nowMs);
    this.groupId = groupId;
    this.completedDrafts = [];
    this.currentDraft = {
      id: this.makeId(),
      groupId,
      activity: { ...activity },
      startedAt: nowDate.toISOString(),
      localDate: formatLocalDate(nowDate),
      activeMs: 0,
      tempoMsByBpm: {},
      tempoOrder: [],
    };
    this.status = 'running';
    this.lastTickMs = nowMs;
    this.currentMetronomeBpm = normalizedBpm;
  }

  tick(nowMs: number): void {
    if (this.status !== 'running' || !this.currentDraft || this.lastTickMs === null) {
      return;
    }
    const deltaMs = Math.max(0, nowMs - this.lastTickMs);
    this.lastTickMs = nowMs;
    if (deltaMs === 0) return;

    this.currentDraft.activeMs += deltaMs;
    if (this.currentMetronomeBpm !== null) {
      const bpm = this.currentMetronomeBpm;
      const key = String(bpm);
      if (!(key in this.currentDraft.tempoMsByBpm)) {
        this.currentDraft.tempoOrder.push(bpm);
        this.currentDraft.tempoMsByBpm[key] = 0;
      } else if (this.currentDraft.tempoOrder[this.currentDraft.tempoOrder.length - 1] !== bpm) {
        const idx = this.currentDraft.tempoOrder.indexOf(bpm);
        if (idx !== -1) {
          this.currentDraft.tempoOrder.splice(idx, 1);
        }
        this.currentDraft.tempoOrder.push(bpm);
      }
      this.currentDraft.tempoMsByBpm[key] = (this.currentDraft.tempoMsByBpm[key] ?? 0) + deltaMs;
    }
  }

  setMetronomeState(running: boolean, bpm: number, nowMs: number): void {
    if (this.status === 'running') {
      this.tick(nowMs);
    }
    this.currentMetronomeBpm = running ? clampBpm(bpm) : null;
  }

  switchActivity(nextActivity: PracticeActivity, nowMs: number): void {
    if (this.status === 'idle' || !this.currentDraft || !this.groupId) {
      return;
    }
    if (activitiesEqual(this.currentDraft.activity, nextActivity)) {
      return;
    }
    if (this.status === 'running') {
      this.tick(nowMs);
    }
    if (this.currentDraft.activeMs > 0) {
      this.completedDrafts.push(this.currentDraft);
    }

    const nowDate = new Date(nowMs);
    this.currentDraft = {
      id: this.makeId(),
      groupId: this.groupId,
      activity: { ...nextActivity },
      startedAt: nowDate.toISOString(),
      localDate: formatLocalDate(nowDate),
      activeMs: 0,
      tempoMsByBpm: {},
      tempoOrder: [],
    };
    if (this.status === 'running') {
      this.lastTickMs = nowMs;
    }
  }

  pause(nowMs: number): void {
    if (this.status !== 'running') return;
    this.tick(nowMs);
    this.status = 'paused';
    this.lastTickMs = null;
  }

  /**
   * Pauses the timer at the exact sleep/suspend timestamp so sleep duration is excluded.
   */
  pauseForSleep(suspendMs: number): void {
    this.pause(suspendMs);
  }

  stop(nowMs: number): FinalizedDraft[] {
    if (this.status === 'idle') return [];
    if (this.status === 'running') {
      this.tick(nowMs);
    }

    const allDrafts: PracticeDraftRecord[] = [...this.completedDrafts];
    if (this.currentDraft) {
      allDrafts.push(this.currentDraft);
    }

    this.status = 'idle';
    this.groupId = null;
    this.completedDrafts = [];
    this.currentDraft = null;
    this.lastTickMs = null;
    this.currentMetronomeBpm = null;

    return finalizePractisedDrafts(allDrafts);
  }

  exportRecoverySnapshot(library: LibraryRef, nowMs: number): RecoverySnapshot | null {
    if (this.status === 'idle' || !this.groupId) return null;
    if (this.status === 'running') {
      this.tick(nowMs);
    }
    return {
      schemaVersion: 1,
      libraryId: library.libraryId,
      libraryPath: library.libraryPath,
      savedAt: new Date(nowMs).toISOString(),
      groupId: this.groupId,
      completedDrafts: this.completedDrafts.map(cloneDraft),
      currentDraft: this.currentDraft ? cloneDraft(this.currentDraft) : null,
    };
  }
}
