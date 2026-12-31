import React, { useMemo, useState } from 'react';
import { TONICS } from '../../core/constants';
import { formatUserError } from '../../core/errorFormat';
import type { SaveCustomTuningInput } from '../../core/ipc';
import {
  computeFretboardGrid,
  FRET_COUNT_OPTIONS,
  getAllTunings,
  parseNoteName,
  resolveTuning,
  SCALE_DEFINITIONS,
  type FretboardLabelMode,
  type FretboardPitchView,
  type FretCount,
  type TuningDefinition,
} from '../../core/musicTheory';
import type {
  CustomTuning,
  FretboardDisplayOptions,
  SongRecord,
} from '../../core/schemas';
import { SegmentedControl } from './SegmentedControl';

export interface FretboardTouchedFields {
  key: boolean;
  tuning: boolean;
  capo: boolean;
}

export interface FretboardExploreState {
  writtenTonic: string;
  scaleId: string;
  tuningId: string;
  capo: number;
  touched: FretboardTouchedFields;
}

export interface FretboardSongPatch {
  key: { tonic: string; scaleId: string } | null;
  tuningId: string | null;
  capo: number;
  hasChanges: boolean;
}

/**
 * Computes the fields to write when saving fretboard exploration back to a song (D32).
 * Only fields explicitly chosen/changed on the fretboard overwrite the song;
 * an unset key or tuning remains unset unless the user explicitly selected one.
 */
export function computeFretboardSongPatch(
  song: SongRecord,
  explore: FretboardExploreState
): FretboardSongPatch {
  const currentKey = song.key ?? null;
  const currentTuningId = song.tuningId ?? null;
  const currentCapo = song.capo ?? 0;

  const nextKey = explore.touched.key
    ? { tonic: explore.writtenTonic, scaleId: explore.scaleId }
    : currentKey;
  const nextTuningId = explore.touched.tuning ? explore.tuningId : currentTuningId;
  const nextCapo = explore.touched.capo ? explore.capo : currentCapo;

  const keyChanged =
    (nextKey === null) !== (currentKey === null) ||
    (nextKey !== null &&
      currentKey !== null &&
      (nextKey.tonic !== currentKey.tonic || nextKey.scaleId !== currentKey.scaleId));
  const tuningChanged = nextTuningId !== currentTuningId;
  const capoChanged = nextCapo !== currentCapo;

  return {
    key: nextKey,
    tuningId: nextTuningId,
    capo: nextCapo,
    hasChanges: keyChanged || tuningChanged || capoChanged,
  };
}

/**
 * Reconciles fretboard state after a Save to song completes.
 * Clears touched flags whose current values still match what was saved,
 * preserves any fields edited while the save was in flight, and refreshes
 * untouched fields from the saved song (e.g. after switching away and back mid-save).
 */
export function reconcileFretboardAfterSave(
  prev: FretboardExploreState,
  updatedSong: SongRecord,
  savedPatch: FretboardSongPatch
): FretboardExploreState {
  const keyStillTouched =
    prev.touched.key &&
    (savedPatch.key === null ||
      prev.writtenTonic !== savedPatch.key.tonic ||
      prev.scaleId !== savedPatch.key.scaleId);
  const tuningStillTouched =
    prev.touched.tuning &&
    (savedPatch.tuningId === null || prev.tuningId !== savedPatch.tuningId);
  const capoStillTouched = prev.touched.capo && prev.capo !== savedPatch.capo;

  return {
    writtenTonic: keyStillTouched ? prev.writtenTonic : (updatedSong.key?.tonic ?? 'E'),
    scaleId: keyStillTouched ? prev.scaleId : (updatedSong.key?.scaleId ?? 'natural-minor'),
    tuningId: tuningStillTouched ? prev.tuningId : (updatedSong.tuningId ?? 'standard'),
    capo: capoStillTouched ? prev.capo : (updatedSong.capo ?? 0),
    touched: {
      key: keyStillTouched,
      tuning: tuningStillTouched,
      capo: capoStillTouched,
    },
  };
}

export type ParsedWrittenShift =
  | { status: 'empty'; value: 0 }
  | { status: 'valid'; value: number }
  | { status: 'out-of-range' }
  | { status: 'invalid' };

/**
 * Parses a custom tuning's written shift text (shared by blur and submit).
 * Accepts an optional leading + or - followed by digits after trimming,
 * enforces the [-12, 12] range, and normalises -0 to 0.
 */
export function parseCustomWrittenShift(raw: string): ParsedWrittenShift {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { status: 'empty', value: 0 };
  }
  if (!/^[+-]?\d+$/.test(trimmed)) {
    return { status: 'invalid' };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < -12 || parsed > 12) {
    return { status: 'out-of-range' };
  }
  return { status: 'valid', value: parsed === 0 ? 0 : parsed };
}

interface FretboardDrawerProps {
  explore: FretboardExploreState;
  displayOptions: FretboardDisplayOptions;
  customTunings: CustomTuning[];
  selectedSong: SongRecord | null;
  isReadOnly: boolean;
  settingsReadOnly?: boolean;
  onChangeExplore: (next: FretboardExploreState) => void;
  onChangeDisplayOptions: (next: FretboardDisplayOptions) => void;
  onSaveToSong: (state: FretboardExploreState) => Promise<void>;
  onSaveCustomTuning: (input: SaveCustomTuningInput) => Promise<void>;
  onRequestDeleteCustomTuning: (tuning: TuningDefinition) => void;
  onClose: () => void;
}

const SINGLE_INLAY_FRETS = new Set([3, 5, 7, 9, 15, 17, 19, 21]);
const DOUBLE_INLAY_FRETS = new Set([12, 24]);

export const FretboardDrawer: React.FC<FretboardDrawerProps> = ({
  explore,
  displayOptions,
  customTunings,
  selectedSong,
  isReadOnly,
  settingsReadOnly = false,
  onChangeExplore,
  onChangeDisplayOptions,
  onSaveToSong,
  onSaveCustomTuning,
  onRequestDeleteCustomTuning,
  onClose,
}) => {
  const { fretCount, pitchView, labelMode, windowEnabled, windowStart, windowWidth } =
    displayOptions;

  const updateDisplay = (patch: Partial<FretboardDisplayOptions>) => {
    onChangeDisplayOptions({ ...displayOptions, ...patch });
  };

  // Custom tuning inline form
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customNotesText, setCustomNotesText] = useState('E A D G B E');
  const [customShiftText, setCustomShiftText] = useState('0');
  const [customError, setCustomError] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const allTunings = useMemo(() => getAllTunings(customTunings), [customTunings]);
  const activeTuning = useMemo(
    () => resolveTuning(explore.tuningId, customTunings),
    [explore.tuningId, customTunings]
  );

  const grid = useMemo(
    () =>
      computeFretboardGrid({
        writtenTonic: explore.writtenTonic,
        scaleId: explore.scaleId,
        tuning: activeTuning,
        capo: explore.capo,
        fretCount,
        pitchView,
      }),
    [explore.writtenTonic, explore.scaleId, activeTuning, explore.capo, fretCount, pitchView]
  );

  const maxWindowStart = Math.max(0, fretCount - windowWidth + 1);
  const clampedWindowStart = Math.max(0, Math.min(maxWindowStart, windowStart));
  const windowEnd = clampedWindowStart + windowWidth - 1;

  const songDiffersFromExplore = useMemo(() => {
    if (!selectedSong) return false;
    return computeFretboardSongPatch(selectedSong, explore).hasChanges;
  }, [selectedSong, explore]);

  const showUnsetKeyOption = Boolean(selectedSong && !selectedSong.key && !explore.touched.key);
  const songTuningMissing = Boolean(
    selectedSong?.tuningId && !allTunings.some((t) => t.id === selectedSong.tuningId)
  );
  const showUnsetTuningOption = Boolean(
    selectedSong && (!selectedSong.tuningId || songTuningMissing) && !explore.touched.tuning
  );

  const normalizeCustomShiftInput = () => {
    const parsed = parseCustomWrittenShift(customShiftText);
    if (parsed.status === 'empty' || parsed.status === 'valid') {
      setCustomShiftText(String(parsed.value));
    }
  };

  const handleSaveCustomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomError(null);
    const trimmedName = customName.trim();
    if (!trimmedName) {
      setCustomError('Enter a name for the custom tuning.');
      return;
    }
    const parts = customNotesText.trim().split(/[\s,]+/).filter(Boolean);
    if (parts.length !== 6) {
      setCustomError('Enter exactly 6 notes from lowest to highest string (e.g. D A D G B E).');
      return;
    }
    for (const p of parts) {
      if (!parseNoteName(p)) {
        setCustomError(`Invalid note "${p}". Use notes like E, Eb, F#, C♯.`);
        return;
      }
    }

    const parsedShiftResult = parseCustomWrittenShift(customShiftText);
    if (parsedShiftResult.status === 'invalid') {
      setCustomError('Written shift must be a whole number between -12 and 12.');
      return;
    }
    if (parsedShiftResult.status === 'out-of-range') {
      setCustomError('Written shift must be between -12 and 12 semitones.');
      return;
    }
    const parsedShift = parsedShiftResult.value;

    setSaving(true);
    try {
      await onSaveCustomTuning({
        name: trimmedName,
        notes: parts,
        writtenShift: parsedShift,
      });
      setCustomFormOpen(false);
      setCustomName('');
      setCustomShiftText('0');
      setCustomError(null);
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : 'Could not save custom tuning.');
    } finally {
      setSaving(false);
    }
  };

  // SVG Geometry (compact so PDF stays readable at 1280x720)
  const openColWidth = 34;
  const fretWidth = fretCount <= 15 ? 56 : fretCount === 22 ? 42 : 39;
  const svgWidth = openColWidth + fretCount * fretWidth + 16;
  const topPad = 14;
  const stringSpacing = 22;
  const bottomPad = 24;
  const svgHeight = topPad + 5 * stringSpacing + bottomPad;

  const fretCenterX = (physicalFret: number): number => {
    if (physicalFret === 0) return openColWidth * 0.5;
    return openColWidth + (physicalFret - 0.5) * fretWidth;
  };

  const fretLineX = (physicalFret: number): number => openColWidth + physicalFret * fretWidth;

  const activeScaleName = grid.scale.name;
  const activeTuningFullLabel = `${activeTuning.name} (${activeTuning.notes.join(' ')})`;
  const keyReadoutPrefix = pitchView === 'written' ? 'Written' : 'Actual';
  const keyReadoutMain = `${keyReadoutPrefix}: ${grid.displayedTonic} ${grid.scale.name}`;
  const keyReadoutNotes = `(${grid.displayedScaleNotes.join(' ')})`;
  const keyReadoutSounds =
    pitchView === 'written' && grid.actualTonic !== grid.writtenTonic
      ? ` · Sounds as ${grid.actualTonic} ${grid.scale.name}`
      : '';
  const keyReadoutFullTitle = `${keyReadoutMain} ${keyReadoutNotes}${keyReadoutSounds}`;

  return (
    <section
      className="fretboard-drawer"
      aria-label="Fretboard"
      data-testid="fretboard-drawer"
    >
      <div className="fretboard-toolbar">
        <div className="fretboard-controls fretboard-controls-primary">
          <label className="fretboard-inline-control">
            <span>Key</span>
            <select
              className="select"
              aria-label="Fretboard key"
              value={showUnsetKeyOption ? '' : explore.writtenTonic}
              onChange={(e) => {
                if (!e.target.value) return;
                onChangeExplore({
                  ...explore,
                  writtenTonic: e.target.value,
                  touched: { ...explore.touched, key: true },
                });
              }}
            >
              {showUnsetKeyOption && <option value="">{explore.writtenTonic} (unset)</option>}
              {TONICS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

          <label className="fretboard-inline-control">
            <span>Scale</span>
            <select
              className="select fretboard-scale-select"
              aria-label="Fretboard scale"
              title={activeScaleName}
              value={showUnsetKeyOption ? '' : explore.scaleId}
              onChange={(e) => {
                if (!e.target.value) return;
                onChangeExplore({
                  ...explore,
                  scaleId: e.target.value,
                  touched: { ...explore.touched, key: true },
                });
              }}
            >
              {showUnsetKeyOption && <option value="">{activeScaleName} (unset)</option>}
              {SCALE_DEFINITIONS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <label className="fretboard-inline-control">
            <span>Tuning</span>
            <select
              className="select fretboard-tuning-select"
              aria-label="Fretboard tuning"
              title={activeTuningFullLabel}
              value={showUnsetTuningOption ? '' : activeTuning.id}
              onChange={(e) => {
                if (!e.target.value) return;
                onChangeExplore({
                  ...explore,
                  tuningId: e.target.value,
                  touched: { ...explore.touched, tuning: true },
                });
              }}
            >
              {showUnsetTuningOption && (
                <option value="">
                  {activeTuning.name} ({songTuningMissing ? 'missing' : 'unset'})
                </option>
              )}
              {allTunings.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.notes.join(' ')})
                </option>
              ))}
            </select>
          </label>

          <label className="fretboard-inline-control">
            <span>Capo</span>
            <select
              className="select"
              aria-label="Fretboard capo"
              value={explore.capo}
              onChange={(e) =>
                onChangeExplore({
                  ...explore,
                  capo: Number(e.target.value),
                  touched: { ...explore.touched, capo: true },
                })
              }
            >
              {Array.from({ length: 13 }, (_, i) => (
                <option key={i} value={i}>
                  {i === 0 ? 'None' : `Fret ${i}`}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className={`btn btn-sm ${windowEnabled || customFormOpen ? 'btn-active' : ''}`}
            popoverTarget="fretboard-more-popover"
            data-testid="fretboard-more"
          >
            More
          </button>

          <div
            id="fretboard-more-popover"
            popover="auto"
            className="action-menu fretboard-more-popover"
            data-testid="fretboard-more-popover"
          >
            <div className="fretboard-more-section">
              <label className="fretboard-inline-control">
                <span>Frets</span>
                <select
                  className="select"
                  aria-label="Fret count"
                  value={fretCount}
                  onChange={(e) => updateDisplay({ fretCount: Number(e.target.value) as FretCount })}
                >
                  {FRET_COUNT_OPTIONS.map((fc) => (
                    <option key={fc} value={fc}>
                      {fc}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="bottom-menu-divider" />

            <div className="fretboard-more-section">
              <label className="checkbox-label text-xs">
                <input
                  type="checkbox"
                  checked={windowEnabled}
                  onChange={(e) => updateDisplay({ windowEnabled: e.target.checked })}
                  data-testid="fretboard-window-toggle"
                />
                Fret window
              </label>
              {windowEnabled && (
                <div className="fretboard-window-controls">
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    aria-label="Shift fret window left"
                    disabled={clampedWindowStart <= 0}
                    onClick={() => updateDisplay({ windowStart: Math.max(0, clampedWindowStart - 1) })}
                  >
                    ◀
                  </button>
                  <span className="muted text-xs" data-testid="fretboard-window-range">
                    Frets {clampedWindowStart}–{windowEnd}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-icon"
                    aria-label="Shift fret window right"
                    disabled={clampedWindowStart >= maxWindowStart}
                    onClick={() =>
                      updateDisplay({ windowStart: Math.min(maxWindowStart, clampedWindowStart + 1) })
                    }
                  >
                    ▶
                  </button>
                  <select
                    className="select select-inline-xs"
                    aria-label="Fret window width"
                    value={windowWidth}
                    onChange={(e) =>
                      updateDisplay({ windowWidth: Number(e.target.value) as 4 | 5 | 6 })
                    }
                  >
                    <option value={4}>4 frets</option>
                    <option value={5}>5 frets</option>
                    <option value={6}>6 frets</option>
                  </select>
                </div>
              )}
            </div>

            {!isReadOnly && !settingsReadOnly && (
              <>
                <div className="bottom-menu-divider" />
                <div className="fretboard-more-section">
                  <div className="row-xs">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setCustomFormOpen((v) => !v)}
                      title="Add or manage custom tunings"
                    >
                      {customFormOpen ? 'Cancel Custom' : '+ Tuning'}
                    </button>
                    {activeTuning.isCustom && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        popoverTarget="fretboard-more-popover"
                        popoverTargetAction="hide"
                        onClick={() => {
                          setDrawerError(null);
                          onRequestDeleteCustomTuning(activeTuning);
                        }}
                        title="Delete selected custom tuning"
                      >
                        Delete tuning
                      </button>
                    )}
                  </div>
                  {customFormOpen && (
                    <form
                      className="fretboard-custom-form"
                      onSubmit={(e) => void handleSaveCustomSubmit(e)}
                      data-testid="custom-tuning-form"
                    >
                      <input
                        type="text"
                        className="input"
                        aria-label="Custom tuning name"
                        placeholder="Tuning name (e.g. Open C)"
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                      />
                      <input
                        type="text"
                        className="input"
                        aria-label="Custom tuning notes"
                        placeholder="6 notes low-to-high (e.g. C G C G C E)"
                        value={customNotesText}
                        onChange={(e) => setCustomNotesText(e.target.value)}
                      />
                      <div className="row-between">
                        <label className="fretboard-inline-control">
                          <span>Written shift</span>
                          <input
                            type="text"
                            inputMode="numeric"
                            className="input input-tuning-strings"
                            aria-label="Custom tuning written shift"
                            value={customShiftText}
                            onChange={(e) => setCustomShiftText(e.target.value)}
                            onBlur={normalizeCustomShiftInput}
                          />
                        </label>
                        <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
                          Save Tuning
                        </button>
                      </div>
                      {customError && <span className="error-text">{customError}</span>}
                    </form>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <button type="button" className="btn btn-sm" onClick={onClose} title="Hide fretboard (F)">
          Hide
        </button>
      </div>

      <div className="fretboard-subbar">
        <div
          className="fretboard-key-readout"
          data-testid="fretboard-key-readout"
          title={keyReadoutFullTitle}
        >
          <strong>{keyReadoutMain}</strong>{' '}
          <span className="muted">{keyReadoutNotes}</span>
          {keyReadoutSounds && <span className="muted">{keyReadoutSounds}</span>}
        </div>

        <div className="fretboard-controls fretboard-controls-secondary">
          <SegmentedControl<FretboardPitchView>
            ariaLabel="Pitch view"
            size="sm"
            value={pitchView}
            onChange={(next) => updateDisplay({ pitchView: next })}
            options={[
              { value: 'written', label: 'As written', testId: 'fretboard-view-written' },
              { value: 'actual', label: 'Actual pitch', testId: 'fretboard-view-actual' },
            ]}
          />

          <SegmentedControl<FretboardLabelMode>
            ariaLabel="Note labels"
            size="sm"
            value={labelMode}
            onChange={(next) => updateDisplay({ labelMode: next })}
            options={[
              { value: 'note', label: 'Notes', testId: 'fretboard-label-note' },
              { value: 'interval', label: 'Intervals', testId: 'fretboard-label-interval' },
            ]}
          />

          {selectedSong && !isReadOnly && (
            <button
              type="button"
              className={`btn btn-sm ${songDiffersFromExplore ? 'btn-primary' : ''}`}
              disabled={!songDiffersFromExplore || saving}
              data-testid="fretboard-save-to-song"
              onClick={() => {
                setDrawerError(null);
                setSaving(true);
                void onSaveToSong(explore)
                  .catch((err) => {
                    setDrawerError(
                      formatUserError(err, 'Could not save fretboard settings to song.')
                    );
                  })
                  .finally(() => setSaving(false));
              }}
            >
              {saving ? 'Saving…' : 'Save to song'}
            </button>
          )}
        </div>
      </div>

      {drawerError && (
        <div className="banner" role="alert" data-testid="fretboard-error">
          <div className="banner-header">
            <span>{drawerError}</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setDrawerError(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="fretboard-scroll">
        <svg
          className="fretboard-svg"
          data-testid="fretboard-svg"
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          role="img"
          aria-label={`Guitar fretboard in ${grid.displayedTonic} ${grid.scale.name}`}
        >
          {/* Fretboard wood/surface background */}
          <rect
            x={openColWidth}
            y={topPad - 8}
            width={fretCount * fretWidth}
            height={5 * stringSpacing + 16}
            rx={4}
            className="fb-board"
          />

          {/* Behind-capo greyed-out region */}
          {grid.capo > 0 && (
            <rect
              x={0}
              y={topPad - 8}
              width={openColWidth + (grid.capo - 1) * fretWidth + fretWidth * 0.5}
              height={5 * stringSpacing + 16}
              className="fb-behind-capo"
            />
          )}

          {/* Active fret window highlight */}
          {windowEnabled && (
            <rect
              x={clampedWindowStart === 0 ? 0 : fretLineX(clampedWindowStart - 1)}
              y={topPad - 8}
              width={
                clampedWindowStart === 0
                  ? openColWidth + windowEnd * fretWidth
                  : windowWidth * fretWidth
              }
              height={5 * stringSpacing + 16}
              className="fb-window-highlight"
            />
          )}

          {/* Inlay dots */}
          {Array.from({ length: fretCount }, (_, i) => i + 1).map((f) => {
            const cx = fretCenterX(f);
            const midY = topPad + 2.5 * stringSpacing;
            if (SINGLE_INLAY_FRETS.has(f)) {
              return <circle key={`inlay-${f}`} cx={cx} cy={midY} r={3.5} className="fb-inlay" />;
            }
            if (DOUBLE_INLAY_FRETS.has(f)) {
              return (
                <g key={`inlay-${f}`}>
                  <circle cx={cx} cy={topPad + 1.5 * stringSpacing} r={3.5} className="fb-inlay" />
                  <circle cx={cx} cy={topPad + 3.5 * stringSpacing} r={3.5} className="fb-inlay" />
                </g>
              );
            }
            return null;
          })}

          {/* Nut & fret wires */}
          <line
            x1={openColWidth}
            y1={topPad - 8}
            x2={openColWidth}
            y2={topPad + 5 * stringSpacing + 8}
            className="fb-nut"
          />
          {Array.from({ length: fretCount }, (_, i) => i + 1).map((f) => (
            <line
              key={`fret-${f}`}
              x1={fretLineX(f)}
              y1={topPad - 8}
              x2={fretLineX(f)}
              y2={topPad + 5 * stringSpacing + 8}
              className="fb-fret-wire"
            />
          ))}

          {/* Capo bar */}
          {grid.capo > 0 && (
            <rect
              x={fretCenterX(grid.capo) - 3}
              y={topPad - 10}
              width={6}
              height={5 * stringSpacing + 20}
              rx={3}
              className="fb-capo-bar"
            />
          )}

          {/* Six strings (high string 1 at top, low string 6 at bottom) */}
          {grid.strings.map((str, idx) => {
            const y = topPad + idx * stringSpacing;
            const strokeWidth = 1 + idx * 0.35;
            return (
              <line
                key={`string-${str.stringNumber}`}
                x1={openColWidth}
                y1={y}
                x2={openColWidth + fretCount * fretWidth}
                y2={y}
                strokeWidth={strokeWidth}
                className="fb-string"
              />
            );
          })}

          {/* Open string labels (when fret 0 is not highlighted) */}
          {grid.strings.map((str, idx) => {
            const y = topPad + idx * stringSpacing;
            const fret0 = str.frets[0];
            if (fret0?.inScale) return null;
            return (
              <text
                key={`open-${str.stringNumber}`}
                x={openColWidth * 0.5}
                y={y + 3.5}
                textAnchor="middle"
                className={`fb-open-label ${fret0?.behindCapo ? 'is-behind-capo' : ''}`}
              >
                {str.openNoteLabel}
              </text>
            );
          })}

          {/* Scale note dots (roots use square shape + accent colour; non-roots use circles) */}
          {grid.strings.map((str, idx) => {
            const y = topPad + idx * stringSpacing;
            return str.frets.map((cell) => {
              if (!cell.inScale) return null;
              const cx = fretCenterX(cell.physicalFret);
              const isDimmed =
                windowEnabled &&
                (cell.physicalFret < clampedWindowStart || cell.physicalFret > windowEnd);
              const text = labelMode === 'interval' ? cell.intervalLabel : cell.noteLabel;
              return (
                <g
                  key={`dot-s${str.stringNumber}-f${cell.physicalFret}`}
                  data-testid={`fret-dot-s${str.stringNumber}-f${cell.physicalFret}`}
                  data-root={cell.isRoot ? 'true' : 'false'}
                  data-dimmed={isDimmed ? 'true' : 'false'}
                  className={`fb-dot-group ${isDimmed ? 'is-dimmed' : ''}`}
                >
                  {cell.isRoot ? (
                    <rect
                      x={cx - 9.5}
                      y={y - 9.5}
                      width={19}
                      height={19}
                      rx={3}
                      className="fb-dot-root"
                    />
                  ) : (
                    <circle cx={cx} cy={y} r={9} className="fb-dot-note" />
                  )}
                  <text
                    x={cx}
                    y={y + 3.5}
                    textAnchor="middle"
                    className={cell.isRoot ? 'fb-dot-text-root' : 'fb-dot-text'}
                  >
                    {text}
                  </text>
                </g>
              );
            });
          })}

          {/* Fret numbers along the bottom */}
          {Array.from({ length: fretCount + 1 }, (_, f) => f).map((f) => {
            const displayed =
              pitchView === 'actual' ? f : f < grid.capo ? null : f - grid.capo;
            if (displayed === null) return null;
            return (
              <text
                key={`fnum-${f}`}
                x={fretCenterX(f)}
                y={svgHeight - 6}
                textAnchor="middle"
                data-testid={`fret-num-${f}`}
                className="fb-fret-num"
              >
                {displayed}
              </text>
            );
          })}
        </svg>
      </div>
    </section>
  );
};
