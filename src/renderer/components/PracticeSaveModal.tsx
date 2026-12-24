import React, { useState } from 'react';
import type { SavePracticeRecordInput } from '../../core/ipc';
import { clampBpm } from '../../core/metronome';
import {
  formatDuration,
  getHighestTempoUsed,
  parseDurationInput,
  type FinalizedDraft,
} from '../../core/practiceTracker';
import type { SongRecord } from '../../core/schemas';

interface PracticeSaveModalProps {
  drafts: FinalizedDraft[];
  songs: SongRecord[];
  fallbackBpm: number;
  isRecovery?: boolean;
  onSave: (inputs: SavePracticeRecordInput[]) => Promise<void>;
  onDiscardAll: () => void;
}

interface EditableDraftRow {
  draft: FinalizedDraft;
  exerciseName: string;
  durationText: string;
  perfectText: string;
  cleanText: string;
  sloppyText: string;
  comment: string;
  confirmDiscard: boolean;
}

function parseOptionalBpm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(n)) return null;
  return clampBpm(n);
}

function describeActivity(draft: FinalizedDraft, songs: SongRecord[]): string {
  if (draft.activity.type === 'exercise') {
    return draft.activity.name;
  }
  const songId = draft.activity.songId;
  const sectionId = draft.activity.sectionId;
  const song = songs.find((s) => s.id === songId);
  if (!song) return 'Unknown song';
  if (sectionId) {
    const sec = song.sections.find((s) => s.id === sectionId);
    return sec ? `${song.title} — ${sec.name}` : song.title;
  }
  return song.title;
}

export const PracticeSaveModal: React.FC<PracticeSaveModalProps> = ({
  drafts,
  songs,
  fallbackBpm,
  isRecovery = false,
  onSave,
  onDiscardAll,
}) => {
  const [rows, setRows] = useState<EditableDraftRow[]>(() =>
    drafts.map((draft) => ({
      draft,
      exerciseName: draft.activity.type === 'exercise' ? draft.activity.name : '',
      durationText: formatDuration(draft.activeSeconds),
      perfectText: '',
      cleanText: '',
      sloppyText: '',
      comment: '',
      confirmDiscard: false,
    }))
  );
  const [confirmDiscardAll, setConfirmDiscardAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateRow = (id: string, patch: Partial<EditableDraftRow>) => {
    setRows((prev) => prev.map((r) => (r.draft.id === id ? { ...r, ...patch } : r)));
  };

  const handleToggleRating = (
    row: EditableDraftRow,
    field: 'perfectText' | 'cleanText' | 'sloppyText'
  ) => {
    if (row[field].trim()) {
      updateRow(row.draft.id, { [field]: '' });
      return;
    }
    const highest = getHighestTempoUsed(row.draft.tempoSegments) ?? fallbackBpm;
    updateRow(row.draft.id, { [field]: String(highest) });
  };

  const handleRemoveRow = (id: string) => {
    const next = rows.filter((r) => r.draft.id !== id);
    if (next.length === 0) {
      onDiscardAll();
      return;
    }
    setRows(next);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const inputs: SavePracticeRecordInput[] = [];
    for (const row of rows) {
      const secs = parseDurationInput(row.durationText);
      if (secs === null) {
        setError(`Invalid duration "${row.durationText}". Use MM:SS (e.g. 05:30) or seconds.`);
        return;
      }
      const activity =
        row.draft.activity.type === 'exercise'
          ? { type: 'exercise' as const, name: row.exerciseName.trim() || 'General practice' }
          : row.draft.activity;

      inputs.push({
        id: row.draft.id,
        groupId: row.draft.groupId,
        source: 'timer',
        activity,
        startedAt: row.draft.startedAt,
        localDate: row.draft.localDate,
        activeSeconds: secs,
        tempoSegments: row.draft.tempoSegments,
        bestTempos: {
          perfect: parseOptionalBpm(row.perfectText),
          clean: parseOptionalBpm(row.cleanText),
          sloppy: parseOptionalBpm(row.sloppyText),
        },
        comment: row.comment.trim(),
      });
    }

    setSaving(true);
    try {
      await onSave(inputs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save practice session.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Save practice session"
      data-testid="practice-save-modal"
    >
      <form className="modal modal-lg" onSubmit={(e) => void handleSubmit(e)}>
        <div className="modal-header">
          <h2>{isRecovery ? 'Recover Practice Session' : 'Save Practice Session'}</h2>
          <span className="muted" style={{ fontSize: 12 }}>
            {rows.length} {rows.length === 1 ? 'record' : 'records'} in group
          </span>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && (
            <div className="banner" role="alert" style={{ borderRadius: 6 }}>
              {error}
            </div>
          )}

          {rows.map((row, idx) => {
            const highestUsed = getHighestTempoUsed(row.draft.tempoSegments);
            return (
              <div
                key={row.draft.id}
                className="practice-draft-card"
                data-testid={`practice-draft-row-${idx}`}
              >
                <div className="practice-draft-header">
                  <div>
                    <strong>{describeActivity(row.draft, songs)}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {row.draft.localDate}
                      {row.draft.tempoSegments.length > 0
                        ? ` · Tempos: ${row.draft.tempoSegments
                            .map((s) => `${s.bpm} BPM (${formatDuration(s.seconds)})`)
                            .join(', ')}`
                        : ' · No metronome'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {row.confirmDiscard ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => handleRemoveRow(row.draft.id)}
                        >
                          Confirm Discard
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => updateRow(row.draft.id, { confirmDiscard: false })}
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => updateRow(row.draft.id, { confirmDiscard: true })}
                      >
                        Discard
                      </button>
                    )}
                  </div>
                </div>

                {row.draft.activity.type === 'exercise' && (
                  <label className="form-field">
                    <span>Exercise name</span>
                    <input
                      type="text"
                      className="input"
                      value={row.exerciseName}
                      onChange={(e) => updateRow(row.draft.id, { exerciseName: e.target.value })}
                      placeholder="e.g. Alternate picking"
                    />
                  </label>
                )}

                <div className="practice-draft-grid">
                  <label className="form-field">
                    <span>Duration (MM:SS)</span>
                    <input
                      type="text"
                      className="input"
                      aria-label={`Duration for record ${idx + 1}`}
                      value={row.durationText}
                      onChange={(e) => updateRow(row.draft.id, { durationText: e.target.value })}
                    />
                  </label>

                  <div className="form-field">
                    <div className="rating-label-row">
                      <button
                        type="button"
                        className={`btn btn-sm ${row.perfectText ? 'btn-active' : ''}`}
                        aria-pressed={Boolean(row.perfectText)}
                        onClick={() => handleToggleRating(row, 'perfectText')}
                        title={
                          highestUsed
                            ? `Fill highest tempo used (${highestUsed} BPM)`
                            : `Fill current tempo (${fallbackBpm} BPM)`
                        }
                      >
                        Perfect
                      </button>
                    </div>
                    <input
                      type="number"
                      className="input"
                      min={20}
                      max={300}
                      placeholder="BPM"
                      aria-label={`Perfect tempo for record ${idx + 1}`}
                      value={row.perfectText}
                      onChange={(e) => updateRow(row.draft.id, { perfectText: e.target.value })}
                    />
                  </div>

                  <div className="form-field">
                    <div className="rating-label-row">
                      <button
                        type="button"
                        className={`btn btn-sm ${row.cleanText ? 'btn-active' : ''}`}
                        aria-pressed={Boolean(row.cleanText)}
                        onClick={() => handleToggleRating(row, 'cleanText')}
                        title={
                          highestUsed
                            ? `Fill highest tempo used (${highestUsed} BPM)`
                            : `Fill current tempo (${fallbackBpm} BPM)`
                        }
                      >
                        Clean
                      </button>
                    </div>
                    <input
                      type="number"
                      className="input"
                      min={20}
                      max={300}
                      placeholder="BPM"
                      aria-label={`Clean tempo for record ${idx + 1}`}
                      value={row.cleanText}
                      onChange={(e) => updateRow(row.draft.id, { cleanText: e.target.value })}
                    />
                  </div>

                  <div className="form-field">
                    <div className="rating-label-row">
                      <button
                        type="button"
                        className={`btn btn-sm ${row.sloppyText ? 'btn-active' : ''}`}
                        aria-pressed={Boolean(row.sloppyText)}
                        onClick={() => handleToggleRating(row, 'sloppyText')}
                        title={
                          highestUsed
                            ? `Fill highest tempo used (${highestUsed} BPM)`
                            : `Fill current tempo (${fallbackBpm} BPM)`
                        }
                      >
                        Sloppy
                      </button>
                    </div>
                    <input
                      type="number"
                      className="input"
                      min={20}
                      max={300}
                      placeholder="BPM"
                      aria-label={`Sloppy tempo for record ${idx + 1}`}
                      value={row.sloppyText}
                      onChange={(e) => updateRow(row.draft.id, { sloppyText: e.target.value })}
                    />
                  </div>
                </div>

                <label className="form-field">
                  <span>Comment</span>
                  <input
                    type="text"
                    className="input"
                    aria-label={`Comment for record ${idx + 1}`}
                    placeholder="Optional notes on this practice segment…"
                    value={row.comment}
                    onChange={(e) => updateRow(row.draft.id, { comment: e.target.value })}
                  />
                </label>
              </div>
            );
          })}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div>
            {confirmDiscardAll ? (
              <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  Discard all unsaved records?
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={onDiscardAll}
                >
                  Confirm Discard All
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setConfirmDiscardAll(false)}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmDiscardAll(true)}
                disabled={saving}
              >
                Discard Session
              </button>
            )}
          </div>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving
              ? 'Saving…'
              : `Save ${rows.length === 1 ? 'Record' : `All (${rows.length})`}`}
          </button>
        </div>
      </form>
    </div>
  );
};
