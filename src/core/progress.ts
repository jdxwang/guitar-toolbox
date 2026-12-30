import { formatLocalDate } from './practiceTracker';
import type { PracticeRecord, SongRecord } from './schemas';

export interface BestTemposSummary {
  perfect: number | null;
  clean: number | null;
  sloppy: number | null;
}

export interface ProgressToTarget {
  qualifyingBpm: number | null;
  targetBpm: number | null;
  percent: number | null;
  label: string | null;
}

export interface PeriodTotals {
  thisWeekSeconds: number;
  thisMonthSeconds: number;
  allTimeSeconds: number;
  weekStartDate: string;
  monthStartDate: string;
}

export const REMOVED_SECTIONS_ID = '__removed_sections__';

export interface SectionProgressSummary {
  sectionId: string;
  name: string;
  isRemoved?: boolean;
  targetBpm: number | null;
  totalSeconds: number;
  lastPractisedDate: string | null;
  bestTempos: BestTemposSummary;
  progress: ProgressToTarget;
}

export interface TempoChartPoint {
  id: string;
  localDate: string;
  startedAt: string;
  sectionId: string | null;
  sectionName: string | null;
  isRemovedSection: boolean;
  perfect: number | null;
  clean: number | null;
  sloppy: number | null;
  highestMetronomeBpm: number | null;
}

export interface TempoChartTick {
  x: number;
  localDate: string;
}

export interface TempoChartLayout {
  xPositions: number[];
  xTicks: TempoChartTick[];
}

export interface SongProgressSummary {
  songId: string;
  title: string;
  artist: string;
  targetBpm: number | null;
  totalSeconds: number;
  lastPractisedDate: string | null;
  lastPractisedAt: string | null;
  recordCount: number;
  wholeSongSeconds: number;
  wholeSongBestTempos: BestTemposSummary;
  wholeSongProgress: ProgressToTarget;
  sections: SectionProgressSummary[];
  tempoChartPoints: TempoChartPoint[];
}

export interface HistoryFilterOptions {
  /** '' for all, '__exercise__' for exercises only, or a specific songId. */
  songId?: string;
  fromDate?: string;
  toDate?: string;
}

/**
 * Returns the local YYYY-MM-DD date of the Monday starting the week containing `now`.
 */
export function getMondayWeekStartLocalDate(now: Date): string {
  const day = now.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const daysSinceMonday = (day + 6) % 7;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysSinceMonday);
  return formatLocalDate(monday);
}

/**
 * Returns the local YYYY-MM-01 date of the month containing `now`.
 */
export function getMonthStartLocalDate(now: Date): string {
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  return formatLocalDate(first);
}

/**
 * Computes total practice time for this week (Monday start), this month, and all time.
 */
export function computePeriodTotals(
  records: readonly PracticeRecord[],
  now: Date = new Date()
): PeriodTotals {
  const weekStartDate = getMondayWeekStartLocalDate(now);
  const monthStartDate = getMonthStartLocalDate(now);
  const todayDate = formatLocalDate(now);

  let thisWeekSeconds = 0;
  let thisMonthSeconds = 0;
  let allTimeSeconds = 0;

  for (const rec of records) {
    if (rec.deleted) continue;
    allTimeSeconds += rec.activeSeconds;
    if (rec.localDate >= weekStartDate && rec.localDate <= todayDate) {
      thisWeekSeconds += rec.activeSeconds;
    }
    if (rec.localDate >= monthStartDate && rec.localDate <= todayDate) {
      thisMonthSeconds += rec.activeSeconds;
    }
  }

  return {
    thisWeekSeconds,
    thisMonthSeconds,
    allTimeSeconds,
    weekStartDate,
    monthStartDate,
  };
}

/**
 * Computes independent highest Perfect, Clean, and Sloppy tempos across records.
 */
export function computeBestTempos(records: readonly PracticeRecord[]): BestTemposSummary {
  let perfect: number | null = null;
  let clean: number | null = null;
  let sloppy: number | null = null;

  for (const rec of records) {
    if (rec.deleted) continue;
    if (rec.bestTempos.perfect !== null) {
      perfect = perfect === null ? rec.bestTempos.perfect : Math.max(perfect, rec.bestTempos.perfect);
    }
    if (rec.bestTempos.clean !== null) {
      clean = clean === null ? rec.bestTempos.clean : Math.max(clean, rec.bestTempos.clean);
    }
    if (rec.bestTempos.sloppy !== null) {
      sloppy = sloppy === null ? rec.bestTempos.sloppy : Math.max(sloppy, rec.bestTempos.sloppy);
    }
  }

  return { perfect, clean, sloppy };
}

/**
 * Computes progress toward target BPM using the higher of best Perfect and best Clean.
 * Sloppy never counts toward target progress.
 */
export function computeProgressToTarget(
  best: BestTemposSummary,
  targetBpm: number | null
): ProgressToTarget {
  const qualifyingCandidates = [best.perfect, best.clean].filter(
    (v): v is number => typeof v === 'number'
  );
  const qualifyingBpm =
    qualifyingCandidates.length > 0 ? Math.max(...qualifyingCandidates) : null;

  if (qualifyingBpm === null || targetBpm === null || targetBpm <= 0) {
    return {
      qualifyingBpm,
      targetBpm,
      percent: null,
      label: null,
    };
  }

  const percent = Math.min(100, Math.round((qualifyingBpm / targetBpm) * 100));
  return {
    qualifyingBpm,
    targetBpm,
    percent,
    label: `${qualifyingBpm} of ${targetBpm} BPM`,
  };
}

export function computeSongProgress(
  song: SongRecord,
  records: readonly PracticeRecord[]
): SongProgressSummary {
  const songRecords = records.filter(
    (r) => !r.deleted && r.activity.type === 'song' && r.activity.songId === song.id
  );

  let totalSeconds = 0;
  let lastPractisedDate: string | null = null;
  let lastPractisedAt: string | null = null;

  const wholeSongRecords: PracticeRecord[] = [];
  const bySection = new Map<string, PracticeRecord[]>();

  for (const rec of songRecords) {
    totalSeconds += rec.activeSeconds;
    if (lastPractisedDate === null || rec.localDate > lastPractisedDate) {
      lastPractisedDate = rec.localDate;
    }
    if (lastPractisedAt === null || rec.startedAt > lastPractisedAt) {
      lastPractisedAt = rec.startedAt;
    }

    if (rec.activity.type === 'song') {
      const secId = rec.activity.sectionId;
      if (secId === null) {
        wholeSongRecords.push(rec);
      } else {
        const list = bySection.get(secId);
        if (list) {
          list.push(rec);
        } else {
          bySection.set(secId, [rec]);
        }
      }
    }
  }

  const wholeSongSeconds = wholeSongRecords.reduce((sum, r) => sum + r.activeSeconds, 0);
  const wholeSongBestTempos = computeBestTempos(wholeSongRecords);
  const wholeSongProgress = computeProgressToTarget(wholeSongBestTempos, song.targetBpm ?? null);

  const sectionNameById = new Map<string, string>();
  const sections: SectionProgressSummary[] = song.sections.map((sec) => {
    sectionNameById.set(sec.id, sec.name);
    const secRecords = bySection.get(sec.id) ?? [];
    const secTotalSeconds = secRecords.reduce((sum, r) => sum + r.activeSeconds, 0);
    let secLastDate: string | null = null;
    for (const r of secRecords) {
      if (secLastDate === null || r.localDate > secLastDate) {
        secLastDate = r.localDate;
      }
    }
    const secBest = computeBestTempos(secRecords);
    const effectiveTarget = sec.targetBpm ?? song.targetBpm ?? null;
    const secProgress = computeProgressToTarget(secBest, effectiveTarget);

    return {
      sectionId: sec.id,
      name: sec.name,
      targetBpm: sec.targetBpm ?? null,
      totalSeconds: secTotalSeconds,
      lastPractisedDate: secLastDate,
      bestTempos: secBest,
      progress: secProgress,
    };
  });

  // Collect practice records belonging to sections that were later removed from the song
  const removedSectionRecords: PracticeRecord[] = [];
  for (const [secId, recs] of bySection.entries()) {
    if (!sectionNameById.has(secId)) {
      removedSectionRecords.push(...recs);
    }
  }
  if (removedSectionRecords.length > 0) {
    const removedTotalSeconds = removedSectionRecords.reduce((sum, r) => sum + r.activeSeconds, 0);
    let removedLastDate: string | null = null;
    for (const r of removedSectionRecords) {
      if (removedLastDate === null || r.localDate > removedLastDate) {
        removedLastDate = r.localDate;
      }
    }
    const removedBest = computeBestTempos(removedSectionRecords);
    sections.push({
      sectionId: REMOVED_SECTIONS_ID,
      name: 'Removed sections',
      isRemoved: true,
      targetBpm: null,
      totalSeconds: removedTotalSeconds,
      lastPractisedDate: removedLastDate,
      bestTempos: removedBest,
      progress: computeProgressToTarget(removedBest, song.targetBpm ?? null),
    });
  }

  // Chronological tempo-over-time chart points
  const tempoChartPoints: TempoChartPoint[] = songRecords
    .slice()
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((rec) => {
      const secId = rec.activity.type === 'song' ? rec.activity.sectionId : null;
      const isRemovedSection = secId !== null && !sectionNameById.has(secId);
      const highestMetronomeBpm =
        rec.tempoSegments.length > 0
          ? Math.max(...rec.tempoSegments.map((s) => s.bpm))
          : null;
      return {
        id: rec.id,
        localDate: rec.localDate,
        startedAt: rec.startedAt,
        sectionId: secId,
        sectionName: secId ? (sectionNameById.get(secId) ?? 'Removed sections') : null,
        isRemovedSection,
        perfect: rec.bestTempos.perfect,
        clean: rec.bestTempos.clean,
        sloppy: rec.bestTempos.sloppy,
        highestMetronomeBpm,
      };
    })
    .filter(
      (pt) =>
        pt.perfect !== null ||
        pt.clean !== null ||
        pt.sloppy !== null ||
        pt.highestMetronomeBpm !== null
    );

  return {
    songId: song.id,
    title: song.title,
    artist: song.artist,
    targetBpm: song.targetBpm ?? null,
    totalSeconds,
    lastPractisedDate,
    lastPractisedAt,
    recordCount: songRecords.length,
    wholeSongSeconds,
    wholeSongBestTempos,
    wholeSongProgress,
    sections,
    tempoChartPoints,
  };
}

export function buildLastPractisedBySongId(
  records: readonly PracticeRecord[]
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const rec of records) {
    if (rec.deleted || rec.activity.type !== 'song') continue;
    const sid = rec.activity.songId;
    const prev = map[sid];
    if (!prev || rec.startedAt > prev) {
      map[sid] = rec.startedAt;
    }
  }
  return map;
}

export function filterPracticeHistory(
  records: readonly PracticeRecord[],
  options: HistoryFilterOptions
): PracticeRecord[] {
  const songFilter = options.songId?.trim() ?? '';
  const fromDate = options.fromDate?.trim() ?? '';
  const toDate = options.toDate?.trim() ?? '';

  return records.filter((rec) => {
    if (rec.deleted) return false;
    if (songFilter === '__exercise__') {
      if (rec.activity.type !== 'exercise') return false;
    } else if (songFilter) {
      if (rec.activity.type !== 'song' || rec.activity.songId !== songFilter) return false;
    }
    if (fromDate && rec.localDate < fromDate) return false;
    if (toDate && rec.localDate > toDate) return false;
    return true;
  });
}

/**
 * Filters tempo chart points to either whole song (''), removed sections
 * (REMOVED_SECTIONS_ID), or a specific section ID.
 */
export function filterTempoChartPoints(
  points: readonly TempoChartPoint[],
  scope: string
): TempoChartPoint[] {
  if (scope === '') {
    return points.filter((p) => p.sectionId === null);
  }
  if (scope === REMOVED_SECTIONS_ID) {
    return points.filter((p) => p.isRemovedSection);
  }
  return points.filter((p) => p.sectionId === scope);
}

/**
 * Computes time-scaled X coordinates (0..plotWidth) and axis date ticks for tempo chart points.
 * Points must already be sorted chronologically by startedAt.
 */
export function computeTempoChartLayout(
  points: readonly TempoChartPoint[],
  plotWidth: number
): TempoChartLayout {
  if (points.length === 0) {
    return { xPositions: [], xTicks: [] };
  }
  if (points.length === 1) {
    const mid = plotWidth / 2;
    return {
      xPositions: [mid],
      xTicks: [{ x: mid, localDate: points[0]!.localDate }],
    };
  }

  const timestamps = points.map((p) => Date.parse(p.startedAt));
  const firstMs = timestamps[0]!;
  const lastMs = timestamps[timestamps.length - 1]!;
  const spanMs = lastMs - firstMs;

  const xPositions = timestamps.map((ms, idx) => {
    if (!Number.isFinite(spanMs) || spanMs <= 0) {
      return (idx / (points.length - 1)) * plotWidth;
    }
    return ((ms - firstMs) / spanMs) * plotWidth;
  });

  const firstDate = points[0]!.localDate;
  const lastDate = points[points.length - 1]!.localDate;

  if (firstDate === lastDate) {
    return {
      xPositions,
      xTicks: [{ x: plotWidth / 2, localDate: firstDate }],
    };
  }

  const xTicks: TempoChartTick[] = [{ x: 0, localDate: firstDate }];
  const dayMs = 24 * 60 * 60 * 1000;
  const spanDays = Number.isFinite(spanMs) ? spanMs / dayMs : 0;

  if (spanDays >= 3) {
    const fractions = spanDays >= 6 ? [1 / 3, 2 / 3] : [0.5];
    for (const frac of fractions) {
      const tickDate = formatLocalDate(new Date(firstMs + frac * spanMs));
      const prevDate = xTicks[xTicks.length - 1]!.localDate;
      if (tickDate !== prevDate && tickDate !== lastDate) {
        xTicks.push({ x: frac * plotWidth, localDate: tickDate });
      }
    }
  }

  xTicks.push({ x: plotWidth, localDate: lastDate });
  return { xPositions, xTicks };
}
