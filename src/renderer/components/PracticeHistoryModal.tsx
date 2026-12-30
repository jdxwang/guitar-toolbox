import React, { useMemo, useRef, useState } from 'react';
import { formatUserError } from '../../core/errorFormat';
import type { SavePracticeRecordInput, UpdatePracticeRecordInput } from '../../core/ipc';
import { clampBpm } from '../../core/metronome';
import {
  formatDisplayDate,
  formatDuration,
  formatLocalDate,
  formatReadableDuration,
  localDateNoonIso,
  moveStartedAtToLocalDate,
  parseDurationInput,
  type PracticeActivity,
} from '../../core/practiceTracker';
import {
  computePeriodTotals,
  computeSongProgress,
  computeTempoChartLayout,
  filterPracticeHistory,
  filterTempoChartPoints,
  type TempoChartPoint,
} from '../../core/progress';
import type { PracticeRecord, SongRecord } from '../../core/schemas';
import { useUnsavedChanges } from '../lib/unsavedChanges';
import { Modal } from './Modal';
import { SegmentedControl } from './SegmentedControl';

interface PracticeHistoryModalProps {
  records: PracticeRecord[];
  songs: SongRecord[];
  initialSongId?: string | null;
  isReadOnly: boolean;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onCreateManual: (input: SavePracticeRecordInput) => Promise<void>;
  onUpdateRecord: (input: UpdatePracticeRecordInput) => Promise<void>;
  onDeleteRecord: (recordId: string) => Promise<void>;
  onClose: () => void;
}

interface RecordFormState {
  mode: 'create' | 'edit';
  editingRecord?: PracticeRecord;
  activityType: 'song' | 'exercise';
  songId: string;
  sectionId: string;
  exerciseName: string;
  localDate: string;
  durationText: string;
  perfectText: string;
  cleanText: string;
  sloppyText: string;
  comment: string;
}

/** What to do once the user agrees to discard the changed form */
type PendingDiscardAction =
  | { type: 'close-form' }
  | { type: 'close-modal' }
  | { type: 'open-form'; form: RecordFormState };

function areRecordFormsEqual(a: RecordFormState, b: RecordFormState): boolean {
  return (
    a.mode === b.mode &&
    a.activityType === b.activityType &&
    a.songId === b.songId &&
    a.sectionId === b.sectionId &&
    a.exerciseName === b.exerciseName &&
    a.localDate === b.localDate &&
    a.durationText === b.durationText &&
    a.perfectText === b.perfectText &&
    a.cleanText === b.cleanText &&
    a.sloppyText === b.sloppyText &&
    a.comment === b.comment
  );
}

function parseOptionalBpm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return null;
  return clampBpm(n);
}

function formatRecordActivity(record: PracticeRecord, songs: SongRecord[]): string {
  if (record.activity.type === 'exercise') {
    return `Exercise: ${record.activity.name}`;
  }
  const songId = record.activity.songId;
  const sectionId = record.activity.sectionId;
  const song = songs.find((s) => s.id === songId);
  if (!song) return 'Unknown song';
  if (sectionId) {
    const sec = song.sections.find((s) => s.id === sectionId);
    return sec ? `${song.title} — ${sec.name}` : `${song.title} — Removed section`;
  }
  return song.title;
}

const TempoChart: React.FC<{
  points: TempoChartPoint[];
  targetBpm: number | null;
  emptyMessage?: string;
}> = ({ points, targetBpm, emptyMessage }) => {
  if (points.length === 0) {
    return (
      <div className="muted text-xs mt-2 mb-2" data-testid="tempo-chart-empty">
        {emptyMessage ?? 'No tempo data recorded for this song yet.'}
      </div>
    );
  }

  const width = 620;
  const height = 165;
  const padL = 40;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const allBpms: number[] = [];
  if (targetBpm !== null) allBpms.push(targetBpm);
  for (const pt of points) {
    if (pt.perfect !== null) allBpms.push(pt.perfect);
    if (pt.clean !== null) allBpms.push(pt.clean);
    if (pt.sloppy !== null) allBpms.push(pt.sloppy);
    if (pt.highestMetronomeBpm !== null) allBpms.push(pt.highestMetronomeBpm);
  }
  const rawMin = Math.min(...allBpms);
  const rawMax = Math.max(...allBpms);
  const minY = Math.max(20, Math.floor((rawMin - 10) / 10) * 10);
  const maxY = Math.min(300, Math.ceil((rawMax + 10) / 10) * 10);
  const spanY = Math.max(20, maxY - minY);

  const layout = computeTempoChartLayout(points, plotW);
  const xAt = (idx: number) => padL + (layout.xPositions[idx] ?? 0);
  const yAt = (bpm: number) => padT + plotH - ((bpm - minY) / spanY) * plotH;

  const buildPolyline = (getter: (pt: TempoChartPoint) => number | null): string => {
    const coords: string[] = [];
    points.forEach((pt, idx) => {
      const val = getter(pt);
      if (val !== null) {
        coords.push(`${xAt(idx).toFixed(1)},${yAt(val).toFixed(1)}`);
      }
    });
    return coords.join(' ');
  };

  const yTicks = [minY, Math.round((minY + maxY) / 2), maxY];

  return (
    <div className="tempo-chart-wrap" data-testid="tempo-over-time-chart">
      <svg
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Tempo over time chart"
      >
        {/* Horizontal grid lines & Y axis labels */}
        {yTicks.map((tick) => (
          <g key={`ytick-${tick}`}>
            <line
              x1={padL}
              y1={yAt(tick)}
              x2={width - padR}
              y2={yAt(tick)}
              className="chart-grid-line"
            />
            <text x={padL - 6} y={yAt(tick) + 3.5} textAnchor="end" className="chart-axis-text">
              {tick}
            </text>
          </g>
        ))}

        {/* Target BPM line */}
        {targetBpm !== null && (
          <g>
            <line
              x1={padL}
              y1={yAt(targetBpm)}
              x2={width - padR}
              y2={yAt(targetBpm)}
              className="chart-target-line"
            />
            <text
              x={width - padR}
              y={yAt(targetBpm) - 4}
              textAnchor="end"
              className="chart-target-label"
            >
              Target {targetBpm}
            </text>
          </g>
        )}

        {/* Series polylines */}
        <polyline
          points={buildPolyline((p) => p.highestMetronomeBpm)}
          className="chart-line-metronome"
          fill="none"
        />
        <polyline points={buildPolyline((p) => p.sloppy)} className="chart-line-sloppy" fill="none" />
        <polyline points={buildPolyline((p) => p.clean)} className="chart-line-clean" fill="none" />
        <polyline points={buildPolyline((p) => p.perfect)} className="chart-line-perfect" fill="none" />

        {/* Data points */}
        {points.map((pt, idx) => {
          const cx = xAt(idx);
          const dateLabel = formatDisplayDate(pt.localDate, { relative: false });
          return (
            <g key={pt.id}>
              {pt.highestMetronomeBpm !== null && (
                <circle
                  cx={cx}
                  cy={yAt(pt.highestMetronomeBpm)}
                  r={3}
                  className="chart-dot-metronome"
                >
                  <title>{`${dateLabel}: Metronome ${pt.highestMetronomeBpm} BPM`}</title>
                </circle>
              )}
              {pt.sloppy !== null && (
                <circle cx={cx} cy={yAt(pt.sloppy)} r={3.5} className="chart-dot-sloppy">
                  <title>{`${dateLabel}: Sloppy ${pt.sloppy} BPM`}</title>
                </circle>
              )}
              {pt.clean !== null && (
                <circle cx={cx} cy={yAt(pt.clean)} r={4} className="chart-dot-clean">
                  <title>{`${dateLabel}: Clean ${pt.clean} BPM`}</title>
                </circle>
              )}
              {pt.perfect !== null && (
                <circle cx={cx} cy={yAt(pt.perfect)} r={4.5} className="chart-dot-perfect">
                  <title>{`${dateLabel}: Perfect ${pt.perfect} BPM`}</title>
                </circle>
              )}
            </g>
          );
        })}

        {/* Time-scaled X axis date labels */}
        {layout.xTicks.map((tick, idx) => {
          const anchor =
            layout.xTicks.length === 1
              ? 'middle'
              : idx === 0
                ? 'start'
                : idx === layout.xTicks.length - 1
                  ? 'end'
                  : 'middle';
          return (
            <text
              key={`xtick-${idx}-${tick.localDate}`}
              x={padL + tick.x}
              y={height - 6}
              textAnchor={anchor}
              className="chart-axis-text"
            >
              {formatDisplayDate(tick.localDate, { relative: false })}
            </text>
          );
        })}
      </svg>
      <div className="chart-legend">
        <span className="badge badge-perfect">Perfect</span>
        <span className="badge badge-clean">Clean</span>
        <span className="badge badge-sloppy">Sloppy</span>
        <span className="badge badge-metronome">Metronome</span>
      </div>
    </div>
  );
};

export const PracticeHistoryModal: React.FC<PracticeHistoryModalProps> = ({
  records,
  songs,
  initialSongId = null,
  isReadOnly,
  returnFocusRef,
  onCreateManual,
  onUpdateRecord,
  onDeleteRecord,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'history' | 'progress'>('history');
  const [filterSongId, setFilterSongId] = useState<string>('');
  const [filterFromDate, setFilterFromDate] = useState<string>('');
  const [filterToDate, setFilterToDate] = useState<string>('');
  const [progressSongId, setProgressSongId] = useState<string>(
    () => initialSongId ?? songs[0]?.id ?? ''
  );
  const [chartScope, setChartScope] = useState<string>('');

  const [formState, setFormState] = useState<RecordFormState | null>(null);
  const [initialFormState, setInitialFormState] = useState<RecordFormState | null>(null);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<PendingDiscardAction | null>(
    null
  );
  const keepEditingBtnRef = useRef<HTMLButtonElement>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isFormDirty = Boolean(
    formState && initialFormState && !areRecordFormsEqual(formState, initialFormState)
  );

  useUnsavedChanges(isFormDirty);

  const showForm = (form: RecordFormState) => {
    setError(null);
    setActiveTab('history');
    setFormState(form);
    setInitialFormState(form);
  };

  const requestShowForm = (form: RecordFormState) => {
    if (saving) return;
    if (isFormDirty) {
      setPendingDiscardAction({ type: 'open-form', form });
    } else {
      showForm(form);
    }
  };

  const handleRequestCloseForm = () => {
    if (saving) return;
    if (isFormDirty) {
      setPendingDiscardAction({ type: 'close-form' });
    } else {
      setFormState(null);
      setInitialFormState(null);
    }
  };

  const handleRequestCloseModal = () => {
    if (saving) return;
    if (isFormDirty) {
      setPendingDiscardAction({ type: 'close-modal' });
    } else {
      onClose();
    }
  };

  const periodTotals = useMemo(() => computePeriodTotals(records), [records]);

  const filteredRecords = useMemo(
    () =>
      filterPracticeHistory(records, {
        songId: filterSongId,
        fromDate: filterFromDate,
        toDate: filterToDate,
      }),
    [records, filterSongId, filterFromDate, filterToDate]
  );

  const selectedProgressSong = useMemo(() => {
    if (songs.length === 0) return null;
    return songs.find((s) => s.id === progressSongId) ?? songs[0] ?? null;
  }, [songs, progressSongId]);

  const songProgress = useMemo(() => {
    if (!selectedProgressSong) return null;
    return computeSongProgress(selectedProgressSong, records);
  }, [selectedProgressSong, records]);

  const openManualForm = () => {
    const firstSong = songs.find((s) => !s.archived) ?? songs[0];
    requestShowForm({
      mode: 'create',
      activityType: firstSong ? 'song' : 'exercise',
      songId: firstSong?.id ?? '',
      sectionId: '',
      exerciseName: '',
      localDate: formatLocalDate(new Date()),
      durationText: '10:00',
      perfectText: '',
      cleanText: '',
      sloppyText: '',
      comment: '',
    });
  };

  const openEditForm = (rec: PracticeRecord) => {
    requestShowForm({
      mode: 'edit',
      editingRecord: rec,
      activityType: rec.activity.type,
      songId: rec.activity.type === 'song' ? rec.activity.songId : songs[0]?.id ?? '',
      sectionId: rec.activity.type === 'song' ? rec.activity.sectionId ?? '' : '',
      exerciseName: rec.activity.type === 'exercise' ? rec.activity.name : '',
      localDate: rec.localDate,
      durationText: formatDuration(rec.activeSeconds),
      perfectText: rec.bestTempos.perfect !== null ? String(rec.bestTempos.perfect) : '',
      cleanText: rec.bestTempos.clean !== null ? String(rec.bestTempos.clean) : '',
      sloppyText: rec.bestTempos.sloppy !== null ? String(rec.bestTempos.sloppy) : '',
      comment: rec.comment,
    });
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formState) return;
    setError(null);

    const secs = parseDurationInput(formState.durationText);
    if (secs === null) {
      setError(`Invalid duration "${formState.durationText}". Use MM:SS or seconds.`);
      return;
    }

    let activity: PracticeActivity;
    if (formState.activityType === 'song') {
      if (!formState.songId) {
        setError('Please select a song or switch to Exercise.');
        return;
      }
      activity = {
        type: 'song',
        songId: formState.songId,
        sectionId: formState.sectionId || null,
      };
    } else {
      const name = formState.exerciseName.trim();
      if (!name) {
        setError('Please enter an exercise name.');
        return;
      }
      activity = { type: 'exercise', name };
    }

    const bestTempos = {
      perfect: parseOptionalBpm(formState.perfectText),
      clean: parseOptionalBpm(formState.cleanText),
      sloppy: parseOptionalBpm(formState.sloppyText),
    };

    setSaving(true);
    try {
      if (formState.mode === 'create') {
        const startedAt = localDateNoonIso(formState.localDate);
        await onCreateManual({
          source: 'manual',
          activity,
          startedAt,
          localDate: formState.localDate,
          activeSeconds: secs,
          tempoSegments: [],
          bestTempos,
          comment: formState.comment.trim(),
        });
      } else if (formState.editingRecord) {
        const startedAt =
          formState.localDate !== formState.editingRecord.localDate
            ? moveStartedAtToLocalDate(formState.editingRecord.startedAt, formState.localDate)
            : formState.editingRecord.startedAt;
        await onUpdateRecord({
          id: formState.editingRecord.id,
          groupId: formState.editingRecord.groupId,
          source: formState.editingRecord.source,
          activity,
          startedAt,
          localDate: formState.localDate,
          activeSeconds: secs,
          tempoSegments: formState.editingRecord.tempoSegments,
          bestTempos,
          comment: formState.comment.trim(),
        });
      }
      setFormState(null);
      setInitialFormState(null);
    } catch (err) {
      setError(formatUserError(err, 'Could not save practice record.'));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setError(null);
    setSaving(true);
    try {
      await onDeleteRecord(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete practice record.');
    } finally {
      setSaving(false);
    }
  };

  const selectedFormSong =
    formState && formState.activityType === 'song'
      ? songs.find((s) => s.id === formState.songId) ?? null
      : null;

  return (
    <>
      <Modal
        title="Progress & History"
        ariaLabel="Practice progress and history"
        size="lg"
        dismissable={true}
        onRequestClose={handleRequestCloseModal}
        returnFocusRef={returnFocusRef}
        testId="practice-history-modal"
        headerTitleExtra={
          <SegmentedControl<'history' | 'progress'>
            ariaLabel="Progress views"
            role="tablist"
            size="sm"
            value={activeTab}
            onChange={setActiveTab}
            options={[
              {
                value: 'history',
                label: `History (${records.length})`,
                testId: 'progress-tab-history',
              },
              {
                value: 'progress',
                label: 'Song Progress',
                testId: 'progress-tab-songs',
              },
            ]}
          />
        }
        headerExtra={
          <div className="row-sm">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={isReadOnly}
              onClick={openManualForm}
            >
              + Manual Entry
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleRequestCloseModal}
              disabled={saving}
            >
              Close
            </button>
          </div>
        }
      >
        {/* This week (Mon start) & This month totals */}
          <div className="progress-summary-strip">
            <div className="progress-stat-card">
              <div className="detail-label">This week</div>
              <div className="detail-value" data-testid="progress-week-total">
                {formatReadableDuration(periodTotals.thisWeekSeconds)}
              </div>
            </div>
            <div className="progress-stat-card">
              <div className="detail-label">This Month</div>
              <div className="detail-value" data-testid="progress-month-total">
                {formatReadableDuration(periodTotals.thisMonthSeconds)}
              </div>
            </div>
            <div className="progress-stat-card">
              <div className="detail-label">All Time</div>
              <div className="detail-value" data-testid="progress-alltime-total">
                {formatReadableDuration(periodTotals.allTimeSeconds)}
              </div>
            </div>
          </div>

          {error && (
            <div className="banner banner-inline" role="alert">
              {error}
            </div>
          )}

          {activeTab === 'history' ? (
            <>
              {/* Song & date range filters */}
              <div className="history-filters" data-testid="history-filters">
                <label className="fretboard-inline-control">
                  <span>Song</span>
                  <select
                    className="select"
                    aria-label="Filter history by song"
                    value={filterSongId}
                    onChange={(e) => setFilterSongId(e.target.value)}
                  >
                    <option value="">All songs &amp; exercises</option>
                    <option value="__exercise__">Exercises only</option>
                    {songs.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="fretboard-inline-control">
                  <span>From</span>
                  <input
                    type="date"
                    className="input"
                    aria-label="Filter from date"
                    value={filterFromDate}
                    onChange={(e) => setFilterFromDate(e.target.value)}
                  />
                </label>
                <label className="fretboard-inline-control">
                  <span>To</span>
                  <input
                    type="date"
                    className="input"
                    aria-label="Filter to date"
                    value={filterToDate}
                    onChange={(e) => setFilterToDate(e.target.value)}
                  />
                </label>
                {(filterSongId || filterFromDate || filterToDate) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setFilterSongId('');
                      setFilterFromDate('');
                      setFilterToDate('');
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>

              {formState && (
                <form
                  className="practice-draft-card"
                  onSubmit={(e) => void handleSubmitForm(e)}
                  data-testid="practice-record-form"
                >
                  <div className="practice-draft-header">
                    <strong>
                      {formState.mode === 'create'
                        ? 'New Manual Practice Entry'
                        : 'Edit Practice Record'}
                    </strong>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleRequestCloseForm}
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="practice-draft-grid">
                    <label className="form-field">
                      <span>Type</span>
                      <select
                        className="select"
                        aria-label="Activity type"
                        value={formState.activityType}
                        onChange={(e) =>
                          setFormState({
                            ...formState,
                            activityType: e.target.value as 'song' | 'exercise',
                          })
                        }
                      >
                        <option value="song" disabled={songs.length === 0}>
                          Song
                        </option>
                        <option value="exercise">Exercise</option>
                      </select>
                    </label>

                    {formState.activityType === 'song' ? (
                      <>
                        <label className="form-field">
                          <span>Song</span>
                          <select
                            className="select"
                            aria-label="Practice song"
                            value={formState.songId}
                            onChange={(e) =>
                              setFormState({
                                ...formState,
                                songId: e.target.value,
                                sectionId: '',
                              })
                            }
                          >
                            {songs.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="form-field">
                          <span>Section</span>
                          <select
                            className="select"
                            aria-label="Practice section"
                            value={formState.sectionId}
                            onChange={(e) =>
                              setFormState({ ...formState, sectionId: e.target.value })
                            }
                          >
                            <option value="">Whole song</option>
                            {selectedFormSong?.sections.map((sec) => (
                              <option key={sec.id} value={sec.id}>
                                {sec.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </>
                    ) : (
                      <label className="form-field form-span-2">
                        <span>Exercise name</span>
                        <input
                          type="text"
                          className="input"
                          aria-label="Exercise name"
                          placeholder="e.g. Alternate picking"
                          value={formState.exerciseName}
                          onChange={(e) =>
                            setFormState({ ...formState, exerciseName: e.target.value })
                          }
                        />
                      </label>
                    )}

                    <label className="form-field">
                      <span>Date</span>
                      <input
                        type="date"
                        className="input"
                        aria-label="Practice date"
                        value={formState.localDate}
                        onChange={(e) =>
                          setFormState({ ...formState, localDate: e.target.value })
                        }
                      />
                    </label>
                  </div>

                  <div className="practice-draft-grid">
                    <label className="form-field">
                      <span>Duration (MM:SS)</span>
                      <input
                        type="text"
                        className="input"
                        aria-label="Record duration"
                        value={formState.durationText}
                        onChange={(e) =>
                          setFormState({ ...formState, durationText: e.target.value })
                        }
                      />
                    </label>
                    <label className="form-field">
                      <span>Perfect (BPM)</span>
                      <input
                        type="number"
                        className="input"
                        min={20}
                        max={300}
                        aria-label="Record perfect BPM"
                        value={formState.perfectText}
                        onChange={(e) =>
                          setFormState({ ...formState, perfectText: e.target.value })
                        }
                      />
                    </label>
                    <label className="form-field">
                      <span>Clean (BPM)</span>
                      <input
                        type="number"
                        className="input"
                        min={20}
                        max={300}
                        aria-label="Record clean BPM"
                        value={formState.cleanText}
                        onChange={(e) =>
                          setFormState({ ...formState, cleanText: e.target.value })
                        }
                      />
                    </label>
                    <label className="form-field">
                      <span>Sloppy (BPM)</span>
                      <input
                        type="number"
                        className="input"
                        min={20}
                        max={300}
                        aria-label="Record sloppy BPM"
                        value={formState.sloppyText}
                        onChange={(e) =>
                          setFormState({ ...formState, sloppyText: e.target.value })
                        }
                      />
                    </label>
                  </div>

                  <label className="form-field">
                    <span>Comment</span>
                    <input
                      type="text"
                      className="input"
                      aria-label="Record comment"
                      value={formState.comment}
                      onChange={(e) => setFormState({ ...formState, comment: e.target.value })}
                    />
                  </label>

                  <div className="row-end">
                    <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
                      {saving
                        ? 'Saving…'
                        : formState.mode === 'create'
                          ? 'Add Entry'
                          : 'Save Changes'}
                    </button>
                  </div>
                </form>
              )}

              {filteredRecords.length === 0 ? (
                <div className="muted empty-state">
                  {records.length === 0
                    ? 'No practice records yet. Start the timer or add a manual entry.'
                    : 'No practice records match your filters.'}
                </div>
              ) : (
                <div className="history-list" data-testid="practice-history-list">
                  {filteredRecords.map((rec) => (
                    <div
                      key={rec.id}
                      className="history-item"
                      data-testid={`history-item-${rec.id}`}
                    >
                      <div className="history-item-main">
                        <div className="history-item-title">
                          <strong>{formatRecordActivity(rec, songs)}</strong>
                          <span className="badge">{formatReadableDuration(rec.activeSeconds)}</span>
                          <span className="muted text-xs">
                            {formatDisplayDate(rec.localDate)} · {rec.source}
                          </span>
                        </div>
                        <div className="history-item-meta">
                          {rec.bestTempos.perfect !== null && (
                            <span className="badge badge-perfect">
                              Perfect {rec.bestTempos.perfect}
                            </span>
                          )}
                          {rec.bestTempos.clean !== null && (
                            <span className="badge badge-clean">Clean {rec.bestTempos.clean}</span>
                          )}
                          {rec.bestTempos.sloppy !== null && (
                            <span className="badge badge-sloppy">
                              Sloppy {rec.bestTempos.sloppy}
                            </span>
                          )}
                          {rec.tempoSegments.length > 0 && (
                            <span className="muted text-xs">
                              Metronome:{' '}
                              {rec.tempoSegments
                                .map((s) => `${s.bpm} BPM (${formatReadableDuration(s.seconds)})`)
                                .join(', ')}
                            </span>
                          )}
                        </div>
                        {rec.comment && <div className="history-item-comment">{rec.comment}</div>}
                      </div>

                      {!isReadOnly && (
                        <div className="history-item-actions">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => openEditForm(rec)}
                          >
                            Edit
                          </button>
                          {confirmDeleteId === rec.id ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                disabled={saving}
                                onClick={() => void handleConfirmDelete(rec.id)}
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setConfirmDeleteId(rec.id)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            /* Song Progress Tab */
            <div className="song-progress-view" data-testid="song-progress-view">
              {songs.length === 0 ? (
                <div className="muted empty-state">
                  Import a PDF and add a song to track song progress.
                </div>
              ) : (
                <>
                  <div className="history-filters">
                    <label className="fretboard-inline-control">
                      <span>Song</span>
                      <select
                        className="select"
                        aria-label="Select song for progress"
                        value={selectedProgressSong?.id ?? ''}
                        onChange={(e) => {
                          setProgressSongId(e.target.value);
                          setChartScope('');
                        }}
                      >
                        {songs.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                            {s.artist ? ` — ${s.artist}` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {songProgress && (
                    <>
                      <div className="progress-summary-strip">
                        <div className="progress-stat-card">
                          <div className="detail-label">Song Total Time</div>
                          <div className="detail-value" data-testid="song-progress-total-time">
                            {formatReadableDuration(songProgress.totalSeconds)}
                          </div>
                        </div>
                        <div className="progress-stat-card">
                          <div className="detail-label">Last Practised</div>
                          <div className="detail-value" data-testid="song-progress-last-date">
                            {songProgress.lastPractisedDate
                              ? formatDisplayDate(songProgress.lastPractisedDate)
                              : 'Never'}
                          </div>
                        </div>
                        <div className="progress-stat-card">
                          <div className="detail-label">Target BPM</div>
                          <div className="detail-value">
                            {songProgress.targetBpm ? `${songProgress.targetBpm} BPM` : '—'}
                          </div>
                        </div>
                      </div>

                      <table className="sections-table" data-testid="song-progress-table">
                        <thead>
                          <tr>
                            <th>Scope</th>
                            <th>Time</th>
                            <th>Perfect</th>
                            <th>Clean</th>
                            <th>Sloppy</th>
                            <th>Progress to Target</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr data-testid="whole-song-progress">
                            <td>
                              <strong>Whole song</strong>
                            </td>
                            <td>{formatReadableDuration(songProgress.wholeSongSeconds)}</td>
                            <td>
                              {songProgress.wholeSongBestTempos.perfect !== null ? (
                                <span className="badge badge-perfect">
                                  {songProgress.wholeSongBestTempos.perfect} BPM
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>
                              {songProgress.wholeSongBestTempos.clean !== null ? (
                                <span className="badge badge-clean">
                                  {songProgress.wholeSongBestTempos.clean} BPM
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>
                              {songProgress.wholeSongBestTempos.sloppy !== null ? (
                                <span className="badge badge-sloppy">
                                  {songProgress.wholeSongBestTempos.sloppy} BPM
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td>{songProgress.wholeSongProgress.label ?? '—'}</td>
                          </tr>
                          {songProgress.sections.map((sec) => (
                            <tr
                              key={sec.sectionId}
                              data-testid={`section-progress-${sec.sectionId}`}
                            >
                              <td>{sec.name}</td>
                              <td>{formatReadableDuration(sec.totalSeconds)}</td>
                              <td>
                                {sec.bestTempos.perfect !== null ? (
                                  <span className="badge badge-perfect">
                                    {sec.bestTempos.perfect} BPM
                                  </span>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td>
                                {sec.bestTempos.clean !== null ? (
                                  <span className="badge badge-clean">
                                    {sec.bestTempos.clean} BPM
                                  </span>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td>
                                {sec.bestTempos.sloppy !== null ? (
                                  <span className="badge badge-sloppy">
                                    {sec.bestTempos.sloppy} BPM
                                  </span>
                                ) : (
                                  '—'
                                )}
                              </td>
                              <td>{sec.progress.label ?? '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>

                      <div className="detail-card">
                        {(() => {
                          const effectiveScope =
                            chartScope === '' ||
                            songProgress.sections.some((s) => s.sectionId === chartScope)
                              ? chartScope
                              : '';
                          const scopedPoints = filterTempoChartPoints(
                            songProgress.tempoChartPoints,
                            effectiveScope
                          );
                          const scopeSection = songProgress.sections.find(
                            (s) => s.sectionId === effectiveScope
                          );
                          const scopeTargetBpm =
                            scopeSection?.targetBpm ?? songProgress.targetBpm;
                          const emptyMessage =
                            effectiveScope === '' && songProgress.tempoChartPoints.length > 0
                              ? 'No whole-song tempo data yet. Choose a section above to view its tempo.'
                              : 'No tempo data recorded for this selection yet.';
                          return (
                            <>
                              <div className="tempo-chart-header mb-2">
                                <div className="detail-label">Tempo Over Time</div>
                                {songProgress.sections.length > 0 && (
                                  <select
                                    className="select select-sm"
                                    aria-label="Chart scope"
                                    data-testid="tempo-chart-scope-select"
                                    value={effectiveScope}
                                    onChange={(e) => setChartScope(e.target.value)}
                                  >
                                    <option value="">Whole song</option>
                                    {songProgress.sections.map((sec) => (
                                      <option key={sec.sectionId} value={sec.sectionId}>
                                        {sec.name}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                              <TempoChart
                                points={scopedPoints}
                                targetBpm={scopeTargetBpm}
                                emptyMessage={emptyMessage}
                              />
                            </>
                          );
                        })()}
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}
      </Modal>

      {pendingDiscardAction && (
        <Modal
          title="Discard changes?"
          ariaLabel="Discard changes"
          size="sm"
          dismissable={true}
          onRequestClose={() => setPendingDiscardAction(null)}
          initialFocusRef={keepEditingBtnRef}
          testId="discard-changes-modal"
          footer={
            <>
              <button
                ref={keepEditingBtnRef}
                type="button"
                className="btn"
                onClick={() => setPendingDiscardAction(null)}
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const action = pendingDiscardAction;
                  setPendingDiscardAction(null);
                  if (action.type === 'close-modal') {
                    onClose();
                  } else if (action.type === 'open-form') {
                    showForm(action.form);
                  } else {
                    setFormState(null);
                    setInitialFormState(null);
                  }
                }}
              >
                Discard
              </button>
            </>
          }
        >
          <p className="modal-copy">You have unsaved changes. Discard them?</p>
        </Modal>
      )}
    </>
  );
};
