import React, { useState } from 'react';
import type { SavePracticeRecordInput, UpdatePracticeRecordInput } from '../../core/ipc';
import { clampBpm } from '../../core/metronome';
import {
  formatDuration,
  formatLocalDate,
  parseDurationInput,
  type PracticeActivity,
} from '../../core/practiceTracker';
import type { PracticeRecord, SongRecord } from '../../core/schemas';

interface PracticeHistoryModalProps {
  records: PracticeRecord[];
  songs: SongRecord[];
  isReadOnly: boolean;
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
    return sec ? `${song.title} — ${sec.name}` : song.title;
  }
  return song.title;
}

export const PracticeHistoryModal: React.FC<PracticeHistoryModalProps> = ({
  records,
  songs,
  isReadOnly,
  onCreateManual,
  onUpdateRecord,
  onDeleteRecord,
  onClose,
}) => {
  const [formState, setFormState] = useState<RecordFormState | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openManualForm = () => {
    setError(null);
    const firstSong = songs.find((s) => !s.archived) ?? songs[0];
    setFormState({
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
    setError(null);
    setFormState({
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
        const startedAt = new Date(`${formState.localDate}T12:00:00`).toISOString();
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
        await onUpdateRecord({
          id: formState.editingRecord.id,
          groupId: formState.editingRecord.groupId,
          source: formState.editingRecord.source,
          activity,
          startedAt: formState.editingRecord.startedAt,
          localDate: formState.localDate,
          activeSeconds: secs,
          tempoSegments: formState.editingRecord.tempoSegments,
          bestTempos,
          comment: formState.comment.trim(),
        });
      }
      setFormState(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save practice record.');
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
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Practice history"
      data-testid="practice-history-modal"
    >
      <div className="modal modal-lg">
        <div className="modal-header">
          <h2>Practice History ({records.length})</h2>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={isReadOnly}
              onClick={openManualForm}
            >
              + Manual Entry
            </button>
            <button type="button" className="btn btn-sm" onClick={onClose}>
              Close
            </button>
          </div>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && (
            <div className="banner" role="alert" style={{ borderRadius: 6 }}>
              {error}
            </div>
          )}

          {formState && (
            <form
              className="practice-draft-card"
              onSubmit={(e) => void handleSubmitForm(e)}
              data-testid="practice-record-form"
            >
              <div className="practice-draft-header">
                <strong>
                  {formState.mode === 'create' ? 'New Manual Practice Entry' : 'Edit Practice Record'}
                </strong>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setFormState(null)}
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
                          setFormState({ ...formState, songId: e.target.value, sectionId: '' })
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
                        onChange={(e) => setFormState({ ...formState, sectionId: e.target.value })}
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
                  <label className="form-field" style={{ gridColumn: 'span 2' }}>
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
                    onChange={(e) => setFormState({ ...formState, localDate: e.target.value })}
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
                    onChange={(e) => setFormState({ ...formState, durationText: e.target.value })}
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
                    onChange={(e) => setFormState({ ...formState, perfectText: e.target.value })}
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
                    onChange={(e) => setFormState({ ...formState, cleanText: e.target.value })}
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
                    onChange={(e) => setFormState({ ...formState, sloppyText: e.target.value })}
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

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
                  {saving ? 'Saving…' : formState.mode === 'create' ? 'Add Entry' : 'Save Changes'}
                </button>
              </div>
            </form>
          )}

          {records.length === 0 ? (
            <div className="muted" style={{ padding: 20, textAlign: 'center' }}>
              No practice records yet. Start the timer or add a manual entry.
            </div>
          ) : (
            <div className="history-list" data-testid="practice-history-list">
              {records.map((rec) => (
                <div key={rec.id} className="history-item" data-testid={`history-item-${rec.id}`}>
                  <div className="history-item-main">
                    <div className="history-item-title">
                      <strong>{formatRecordActivity(rec, songs)}</strong>
                      <span className="badge">{formatDuration(rec.activeSeconds)}</span>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {rec.localDate} · {rec.source}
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
                        <span className="badge badge-sloppy">Sloppy {rec.bestTempos.sloppy}</span>
                      )}
                      {rec.tempoSegments.length > 0 && (
                        <span className="muted" style={{ fontSize: 12 }}>
                          Metronome:{' '}
                          {rec.tempoSegments
                            .map((s) => `${s.bpm} BPM (${formatDuration(s.seconds)})`)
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
        </div>
      </div>
    </div>
  );
};
