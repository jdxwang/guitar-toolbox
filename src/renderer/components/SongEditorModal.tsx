import React, { useMemo, useRef, useState } from 'react';
import {
  MAX_TIME_SIGNATURE_BEATS,
  TIME_SIGNATURE_UNITS,
  TONICS,
  type TimeSignatureUnit,
} from '../../core/constants';
import { formatUserError } from '../../core/errorFormat';
import type { CreateSongInput, UpdateSongInput } from '../../core/ipc';
import { getAllTunings, SCALE_DEFINITIONS } from '../../core/musicTheory';
import type { CustomTuning, DocumentRecord, SongRecord, SongSection } from '../../core/schemas';
import { useUnsavedChanges } from '../lib/unsavedChanges';
import { Modal } from './Modal';
import { PdfThumbnailPicker } from './PdfThumbnailPicker';

interface SongEditorModalProps {
  mode: 'create' | 'edit';
  documents: DocumentRecord[];
  customTunings: CustomTuning[];
  initialDocumentId?: string;
  initialSong?: SongRecord;
  /** Returns true if the given section ID on initialSong has saved or unsaved practice history */
  hasSectionHistory?: (sectionId: string) => boolean;
  /** News from outside the form, such as a finished import */
  notice?: string | null;
  onClose: () => void;
  onSaveCreate: (input: CreateSongInput, addAnother: boolean) => Promise<void>;
  onSaveEdit: (input: UpdateSongInput) => Promise<void>;
}

interface EditableSection {
  id: string;
  name: string;
  page: string;
  targetBpm: string;
}

interface SongFormSnapshot {
  documentId: string;
  startPage: string;
  endPage: string;
  title: string;
  artist: string;
  tonic: string;
  scaleId: string;
  tuningId: string;
  capo: string;
  targetBpm: string;
  tsBeats: string;
  tsUnit: TimeSignatureUnit;
  sections: EditableSection[];
  notes: string;
}

function areSongFormSnapshotsEqual(a: SongFormSnapshot, b: SongFormSnapshot): boolean {
  if (
    a.documentId !== b.documentId ||
    a.startPage !== b.startPage ||
    a.endPage !== b.endPage ||
    a.title !== b.title ||
    a.artist !== b.artist ||
    a.tonic !== b.tonic ||
    (a.tonic !== '' && a.scaleId !== b.scaleId) ||
    a.tuningId !== b.tuningId ||
    a.capo !== b.capo ||
    a.targetBpm !== b.targetBpm ||
    a.tsBeats !== b.tsBeats ||
    (a.tsBeats.trim() !== '' && a.tsUnit !== b.tsUnit) ||
    a.notes !== b.notes ||
    a.sections.length !== b.sections.length
  ) {
    return false;
  }
  for (let i = 0; i < a.sections.length; i += 1) {
    const sa = a.sections[i]!;
    const sb = b.sections[i]!;
    if (
      sa.id !== sb.id ||
      sa.name !== sb.name ||
      sa.page !== sb.page ||
      sa.targetBpm !== sb.targetBpm
    ) {
      return false;
    }
  }
  return true;
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sec-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export const SongEditorModal: React.FC<SongEditorModalProps> = ({
  mode,
  documents,
  customTunings,
  initialDocumentId,
  initialSong,
  hasSectionHistory,
  notice,
  onClose,
  onSaveCreate,
  onSaveEdit,
}) => {
  const allTunings = useMemo(() => getAllTunings(customTunings), [customTunings]);
  const defaultDocId =
    initialSong?.attachments[0]?.documentId ?? initialDocumentId ?? documents[0]?.id ?? '';
  const initialDoc = documents.find((d) => d.id === defaultDocId);

  const [documentId, setDocumentId] = useState<string>(defaultDocId);
  const [startPage, setStartPage] = useState<string>(
    String(initialSong?.attachments[0]?.startPage ?? 1)
  );
  const [endPage, setEndPage] = useState<string>(
    String(initialSong?.attachments[0]?.endPage ?? initialDoc?.pageCount ?? 1)
  );
  const [title, setTitle] = useState<string>(initialSong?.title ?? '');
  const [artist, setArtist] = useState<string>(initialSong?.artist ?? '');
  const [tonic, setTonic] = useState<string>(initialSong?.key?.tonic ?? '');
  const [scaleId, setScaleId] = useState<string>(initialSong?.key?.scaleId ?? 'major');
  const [tuningId, setTuningId] = useState<string>(initialSong?.tuningId ?? '');
  const [capo, setCapo] = useState<string>(String(initialSong?.capo ?? 0));
  const [targetBpm, setTargetBpm] = useState<string>(
    initialSong?.targetBpm != null ? String(initialSong.targetBpm) : ''
  );
  const [tsBeats, setTsBeats] = useState<string>(
    initialSong?.timeSignature ? String(initialSong.timeSignature.beats) : ''
  );
  const [tsUnit, setTsUnit] = useState<TimeSignatureUnit>(
    initialSong?.timeSignature?.unit ?? 4
  );
  const [sections, setSections] = useState<EditableSection[]>(
    (initialSong?.sections ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      page: s.page != null ? String(s.page) : '',
      targetBpm: s.targetBpm != null ? String(s.targetBpm) : '',
    }))
  );
  const [notes, setNotes] = useState<string>(initialSong?.notes ?? '');
  const [showThumbnails, setShowThumbnails] = useState<boolean>(
    (initialDoc?.pageCount ?? 1) > 1
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<boolean>(false);
  const [confirmDiscard, setConfirmDiscard] = useState<boolean>(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const keepEditingBtnRef = useRef<HTMLButtonElement>(null);
  const [confirmRemoveSection, setConfirmRemoveSection] = useState<EditableSection | null>(null);
  const cancelRemoveSectionBtnRef = useRef<HTMLButtonElement>(null);

  const [initialSnapshot, setInitialSnapshot] = useState<SongFormSnapshot>(() => ({
    documentId: defaultDocId,
    startPage: String(initialSong?.attachments[0]?.startPage ?? 1),
    endPage: String(initialSong?.attachments[0]?.endPage ?? initialDoc?.pageCount ?? 1),
    title: initialSong?.title ?? '',
    artist: initialSong?.artist ?? '',
    tonic: initialSong?.key?.tonic ?? '',
    scaleId: initialSong?.key?.scaleId ?? 'major',
    tuningId: initialSong?.tuningId ?? '',
    capo: String(initialSong?.capo ?? 0),
    targetBpm: initialSong?.targetBpm != null ? String(initialSong.targetBpm) : '',
    tsBeats: initialSong?.timeSignature ? String(initialSong.timeSignature.beats) : '',
    tsUnit: initialSong?.timeSignature?.unit ?? 4,
    sections: (initialSong?.sections ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      page: s.page != null ? String(s.page) : '',
      targetBpm: s.targetBpm != null ? String(s.targetBpm) : '',
    })),
    notes: initialSong?.notes ?? '',
  }));

  const isDirty = useMemo(
    () =>
      !areSongFormSnapshotsEqual(initialSnapshot, {
        documentId,
        startPage,
        endPage,
        title,
        artist,
        tonic,
        scaleId,
        tuningId,
        capo,
        targetBpm,
        tsBeats,
        tsUnit,
        sections,
        notes,
      }),
    [
      initialSnapshot,
      documentId,
      startPage,
      endPage,
      title,
      artist,
      tonic,
      scaleId,
      tuningId,
      capo,
      targetBpm,
      tsBeats,
      tsUnit,
      sections,
      notes,
    ]
  );

  useUnsavedChanges(isDirty);

  const isMissingTuning = Boolean(tuningId && !allTunings.some((t) => t.id === tuningId));

  const handleRequestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscard(true);
    } else {
      onClose();
    }
  };

  const selectedDoc = useMemo(
    () => documents.find((d) => d.id === documentId) ?? null,
    [documents, documentId]
  );

  const handleDocumentChange = (nextDocId: string) => {
    setDocumentId(nextDocId);
    const nextDoc = documents.find((d) => d.id === nextDocId);
    if (nextDoc) {
      setStartPage('1');
      setEndPage(String(nextDoc.pageCount));
      setShowThumbnails(nextDoc.pageCount > 1);
    }
  };

  const handleAddSection = () => {
    setSections((prev) => [
      ...prev,
      { id: makeUuid(), name: '', page: '', targetBpm: '' },
    ]);
  };

  const handleUpdateSection = (
    id: string,
    field: keyof Omit<EditableSection, 'id'>,
    value: string
  ) => {
    setSections((prev) =>
      prev.map((s) => (s.id === id ? { ...s, [field]: value } : s))
    );
  };

  const handleRemoveSection = (id: string) => {
    if (hasSectionHistory?.(id)) {
      const target = sections.find((s) => s.id === id) ?? null;
      if (target) {
        setConfirmRemoveSection(target);
        return;
      }
    }
    setSections((prev) => prev.filter((s) => s.id !== id));
  };

  const buildPayload = (): CreateSongInput | null => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('Title is required.');
      return null;
    }
    if (!selectedDoc) {
      setError('Please select a PDF document.');
      return null;
    }
    const parsedStartPage = startPage.trim() === '' ? NaN : Number(startPage);
    const parsedEndPage = endPage.trim() === '' ? NaN : Number(endPage);
    if (
      !Number.isInteger(parsedStartPage) ||
      !Number.isInteger(parsedEndPage) ||
      parsedStartPage < 1 ||
      parsedEndPage > selectedDoc.pageCount ||
      parsedEndPage < parsedStartPage
    ) {
      setError(
        `Page range must be between 1 and ${selectedDoc.pageCount}, with start page ≤ end page.`
      );
      return null;
    }

    const parsedCapo = capo.trim() === '' ? 0 : Number(capo);
    if (!Number.isInteger(parsedCapo) || parsedCapo < 0 || parsedCapo > 12) {
      setError('Capo must be a whole number between 0 and 12.');
      return null;
    }

    let parsedTargetBpm: number | null = null;
    if (targetBpm.trim() !== '') {
      const n = Number(targetBpm);
      if (!Number.isInteger(n) || n < 20 || n > 300) {
        setError('Target BPM must be a whole number between 20 and 300.');
        return null;
      }
      parsedTargetBpm = n;
    }

    let parsedTs: { beats: number; unit: TimeSignatureUnit } | null = null;
    if (tsBeats.trim() !== '') {
      const beats = Number(tsBeats);
      if (!Number.isInteger(beats) || beats < 1 || beats > MAX_TIME_SIGNATURE_BEATS) {
        setError(
          `Time signature beats must be a whole number between 1 and ${MAX_TIME_SIGNATURE_BEATS}.`
        );
        return null;
      }
      parsedTs = { beats, unit: tsUnit };
    }

    const parsedSections: SongSection[] = [];
    for (const sec of sections) {
      const secName = sec.name.trim();
      if (!secName) {
        setError('Every section must have a name (or remove blank sections).');
        return null;
      }
      let secPage: number | null = null;
      if (sec.page.trim() !== '') {
        const p = Number(sec.page);
        if (!Number.isInteger(p) || p < parsedStartPage || p > parsedEndPage) {
          setError(
            `Section "${secName}" page must be between ${parsedStartPage} and ${parsedEndPage}.`
          );
          return null;
        }
        secPage = p;
      }
      let secBpm: number | null = null;
      if (sec.targetBpm.trim() !== '') {
        const b = Number(sec.targetBpm);
        if (!Number.isInteger(b) || b < 20 || b > 300) {
          setError(`Section "${secName}" target BPM must be between 20 and 300.`);
          return null;
        }
        secBpm = b;
      }
      parsedSections.push({
        id: sec.id,
        name: secName,
        page: secPage,
        targetBpm: secBpm,
      });
    }

    const attachmentId = initialSong?.attachments[0]?.id ?? makeUuid();

    return {
      title: trimmedTitle,
      artist: artist.trim(),
      attachments: [
        {
          id: attachmentId,
          type: 'pdf',
          documentId: selectedDoc.id,
          startPage: parsedStartPage,
          endPage: parsedEndPage,
        },
      ],
      key: tonic ? { tonic, scaleId } : null,
      tuningId: tuningId || null,
      capo: parsedCapo,
      targetBpm: parsedTargetBpm,
      timeSignature: parsedTs,
      sections: parsedSections,
      notes,
    };
  };

  const handleSubmit = async (addAnother: boolean) => {
    setError(null);
    const payload = buildPayload();
    if (!payload) return;

    setSaving(true);
    try {
      if (mode === 'create') {
        await onSaveCreate(payload, addAnother);
        if (addAnother && selectedDoc) {
          const prevEnd = Number.parseInt(endPage, 10);
          const nextStart = Math.min(
            (Number.isFinite(prevEnd) ? prevEnd : selectedDoc.pageCount) + 1,
            selectedDoc.pageCount
          );
          const nextEnd = selectedDoc.pageCount;
          setTitle('');
          setArtist('');
          setStartPage(String(nextStart));
          setEndPage(String(nextEnd));
          setTonic('');
          setTuningId('');
          setCapo('0');
          setTargetBpm('');
          setTsBeats('');
          setSections([]);
          setNotes('');
          setInitialSnapshot({
            documentId: selectedDoc.id,
            startPage: String(nextStart),
            endPage: String(nextEnd),
            title: '',
            artist: '',
            tonic: '',
            scaleId,
            tuningId: '',
            capo: '0',
            targetBpm: '',
            tsBeats: '',
            tsUnit,
            sections: [],
            notes: '',
          });
        }
      } else if (initialSong) {
        await onSaveEdit({
          ...payload,
          id: initialSong.id,
          archived: initialSong.archived,
        });
      }
    } catch (err) {
      setError(formatUserError(err, 'Failed to save song.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        title={mode === 'create' ? 'Add Song' : 'Edit Song'}
        ariaLabel={mode === 'create' ? 'Add Song' : 'Edit Song'}
        dismissable={true}
        onRequestClose={handleRequestClose}
        initialFocusRef={titleInputRef}
        headerExtra={
          <button type="button" className="btn btn-sm" onClick={handleRequestClose} disabled={saving}>
            Close
          </button>
        }
        footer={
          <>
            <button type="button" className="btn" onClick={handleRequestClose} disabled={saving}>
              Cancel
            </button>
            {mode === 'create' && selectedDoc && selectedDoc.pageCount > 1 && (
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => void handleSubmit(true)}
              >
                Save &amp; Add Another
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              onClick={() => void handleSubmit(false)}
            >
              {saving ? 'Saving…' : 'Save Song'}
            </button>
          </>
        }
      >
        {notice && (
          <div className="banner banner-info banner-inline" role="status">
            {notice}
          </div>
        )}
        {error && (
          <div className="banner" role="alert">
            {error}
          </div>
        )}

          <div className="form-row">
            <div className="form-field">
              <label htmlFor="song-title">Title *</label>
              <input
                ref={titleInputRef}
                id="song-title"
                className="input"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Little Wing"
              />
            </div>
            <div className="form-field">
              <label htmlFor="song-artist">Artist</label>
              <input
                id="song-artist"
                className="input"
                type="text"
                value={artist}
                onChange={(e) => setArtist(e.target.value)}
                placeholder="e.g. Jimi Hendrix"
              />
            </div>
          </div>

          <div className="form-row">
            <div className="form-field form-span-2">
              <label htmlFor="song-document">PDF Document *</label>
              <select
                id="song-document"
                className="select"
                value={documentId}
                onChange={(e) => handleDocumentChange(e.target.value)}
              >
                {documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.originalFileName} ({doc.pageCount}{' '}
                    {doc.pageCount === 1 ? 'page' : 'pages'})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="song-start-page">Start Page *</label>
              <input
                id="song-start-page"
                className="input"
                type="text"
                inputMode="numeric"
                value={startPage}
                onChange={(e) => setStartPage(e.target.value)}
                onBlur={() => {
                  const trimmed = startPage.trim();
                  if (!trimmed) return;
                  const parsed = Number.parseInt(trimmed, 10);
                  if (Number.isFinite(parsed) && /^\d+$/.test(trimmed)) {
                    setStartPage(String(parsed));
                  }
                }}
              />
            </div>
            <div className="form-field">
              <label htmlFor="song-end-page">End Page *</label>
              <input
                id="song-end-page"
                className="input"
                type="text"
                inputMode="numeric"
                value={endPage}
                onChange={(e) => setEndPage(e.target.value)}
                onBlur={() => {
                  const trimmed = endPage.trim();
                  if (!trimmed) return;
                  const parsed = Number.parseInt(trimmed, 10);
                  if (Number.isFinite(parsed) && /^\d+$/.test(trimmed)) {
                    setEndPage(String(parsed));
                  }
                }}
              />
            </div>
          </div>

          {selectedDoc && (() => {
            const displayStart = Number.parseInt(startPage, 10);
            const displayEnd = Number.parseInt(endPage, 10);
            const safeStart = Number.isFinite(displayStart) ? displayStart : 1;
            const safeEnd = Number.isFinite(displayEnd) ? displayEnd : selectedDoc.pageCount;
            const rangeCount = Math.max(0, safeEnd - safeStart + 1);
            return (
              <div>
                <div className="row-between mb-2">
                  <span className="muted text-xs">
                    Selected range: pages {startPage || '?'}–{endPage || '?'} ({rangeCount}{' '}
                    {rangeCount === 1 ? 'page' : 'pages'})
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setShowThumbnails((v) => !v)}
                  >
                    {showThumbnails ? 'Hide Thumbnails' : 'Pick Pages from Thumbnails'}
                  </button>
                </div>
                {showThumbnails && (
                  <PdfThumbnailPicker
                    key={selectedDoc.id}
                    documentId={selectedDoc.id}
                    pageCount={selectedDoc.pageCount}
                    startPage={safeStart}
                    endPage={safeEnd}
                    onSelectRange={(s, e) => {
                      setStartPage(String(s));
                      setEndPage(String(e));
                    }}
                  />
                )}
              </div>
            );
          })()}

          <div className="form-row">
            <div className="form-field">
              <label htmlFor="song-tonic">Key Tonic</label>
              <select
                id="song-tonic"
                className="select"
                value={tonic}
                onChange={(e) => setTonic(e.target.value)}
              >
                <option value="">Not set</option>
                {TONICS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="song-scale">Scale</label>
              <select
                id="song-scale"
                className="select"
                value={scaleId}
                disabled={!tonic}
                onChange={(e) => setScaleId(e.target.value)}
              >
                {SCALE_DEFINITIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="song-tuning">Tuning</label>
              <select
                id="song-tuning"
                className="select"
                value={tuningId}
                onChange={(e) => setTuningId(e.target.value)}
              >
                <option value="">Not set</option>
                {isMissingTuning && <option value={tuningId}>Missing tuning</option>}
                {allTunings.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.notes.join(' ')})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="song-capo">Capo</label>
              <input
                id="song-capo"
                className="input"
                type="text"
                inputMode="numeric"
                value={capo}
                onChange={(e) => setCapo(e.target.value)}
                onBlur={() => {
                  const trimmed = capo.trim();
                  if (!trimmed) {
                    setCapo('0');
                    return;
                  }
                  const parsed = Number.parseInt(trimmed, 10);
                  if (Number.isFinite(parsed) && /^\d+$/.test(trimmed)) {
                    setCapo(String(Math.max(0, Math.min(12, parsed))));
                  }
                }}
              />
            </div>
          </div>

          <div className="form-row">
            <div className="form-field">
              <label htmlFor="song-target-bpm">Target BPM</label>
              <input
                id="song-target-bpm"
                className="input"
                type="number"
                min={20}
                max={300}
                value={targetBpm}
                onChange={(e) => setTargetBpm(e.target.value)}
                placeholder="e.g. 120"
              />
            </div>
            <div className="form-field">
              <label htmlFor="song-ts-beats">Time Signature Beats</label>
              <input
                id="song-ts-beats"
                className="input"
                type="number"
                min={1}
                max={MAX_TIME_SIGNATURE_BEATS}
                value={tsBeats}
                onChange={(e) => setTsBeats(e.target.value)}
                placeholder="e.g. 4"
              />
            </div>
            <div className="form-field">
              <label htmlFor="song-ts-unit">Beat Unit</label>
              <select
                id="song-ts-unit"
                className="select"
                value={tsUnit}
                disabled={tsBeats.trim() === ''}
                onChange={(e) => setTsUnit(Number(e.target.value) as TimeSignatureUnit)}
              >
                {TIME_SIGNATURE_UNITS.map((u) => (
                  <option key={u} value={u}>
                    /{u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-field">
            <div className="row-between">
              <label>Sections</label>
              <button type="button" className="btn btn-sm" onClick={handleAddSection}>
                + Add Section
              </button>
            </div>
            {sections.length === 0 ? (
              <div className="muted text-xs">
                No sections yet. Add sections (e.g. Intro, Solo) with optional page and target BPM.
              </div>
            ) : (
              <div className="stack-sm">
                {sections.map((sec, idx) => (
                  <div key={sec.id} className="section-editor-row">
                    <input
                      className="input"
                      type="text"
                      aria-label={`Section ${idx + 1} name`}
                      placeholder="Section name (e.g. Solo)"
                      value={sec.name}
                      onChange={(e) => handleUpdateSection(sec.id, 'name', e.target.value)}
                    />
                    <input
                      className="input"
                      type="number"
                      aria-label={`Section ${idx + 1} page`}
                      placeholder={`Page ${startPage}-${endPage}`}
                      min={startPage}
                      max={endPage}
                      value={sec.page}
                      onChange={(e) => handleUpdateSection(sec.id, 'page', e.target.value)}
                    />
                    <input
                      className="input"
                      type="number"
                      aria-label={`Section ${idx + 1} target BPM`}
                      placeholder="Target BPM"
                      min={20}
                      max={300}
                      value={sec.targetBpm}
                      onChange={(e) => handleUpdateSection(sec.id, 'targetBpm', e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => handleRemoveSection(sec.id)}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="form-field">
            <label htmlFor="song-notes">Notes</label>
            <textarea
              id="song-notes"
              className="textarea"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Practice reminders, tone settings, etc."
            />
          </div>
      </Modal>

      {confirmRemoveSection && (
        <Modal
          title="Remove Section?"
          ariaLabel="Remove section with practice history"
          size="sm"
          dismissable={true}
          onRequestClose={() => setConfirmRemoveSection(null)}
          initialFocusRef={cancelRemoveSectionBtnRef}
          testId="remove-section-confirm-modal"
          footer={
            <>
              <button
                ref={cancelRemoveSectionBtnRef}
                type="button"
                className="btn"
                onClick={() => setConfirmRemoveSection(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const idToRemove = confirmRemoveSection.id;
                  setConfirmRemoveSection(null);
                  setSections((prev) => prev.filter((s) => s.id !== idToRemove));
                }}
              >
                Remove Section
              </button>
            </>
          }
        >
          <p className="modal-copy">
            <strong>{confirmRemoveSection.name.trim() || 'This section'}</strong> has practice
            history. Removing it keeps the practice time, which will appear under{' '}
            <strong>Removed sections</strong> in Progress &amp; History.
          </p>
        </Modal>
      )}

      {confirmDiscard && (
        <Modal
          title="Discard changes?"
          ariaLabel="Discard changes"
          size="sm"
          dismissable={true}
          onRequestClose={() => setConfirmDiscard(false)}
          initialFocusRef={keepEditingBtnRef}
          testId="discard-changes-modal"
          footer={
            <>
              <button
                ref={keepEditingBtnRef}
                type="button"
                className="btn"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep Editing
              </button>
              <button type="button" className="btn btn-danger" onClick={onClose}>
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
