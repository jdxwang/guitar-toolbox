import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  MAX_TIME_SIGNATURE_BEATS,
  TIME_SIGNATURE_UNITS,
  type TimeSignatureUnit,
} from '../../core/constants';
import {
  cycleBeatAccent,
  getBeatsPerRow,
  getEffectiveBeatsPerBar,
  MAX_BPM,
  MIN_BPM,
  normalizeAccents,
  supportsDottedQuarter,
  type AccentSoundId,
  type BeatAccent,
  type ClickSoundId,
  type MetronomeBeatUnit,
  type MetronomeConfig,
  type MetronomeSubdivision,
  type SpeedTrainerEndBehavior,
} from '../../core/metronome';
import type { MetronomePreset, TimeSignature } from '../../core/schemas';
import { ActionMenu } from './ActionMenu';

export interface MetronomePopoverHandle {
  contains: (node: Node | null) => boolean;
  commitPendingAndCanClose: () => Promise<boolean>;
  cancelNamingIfActive: () => boolean;
}

interface MetronomePopoverProps {
  id: string;
  config: MetronomeConfig;
  volume: number;
  presets: MetronomePreset[];
  canEditPresets: boolean;
  onChangeTimeSignature: (
    ts: TimeSignature,
    beatUnit: MetronomeBeatUnit,
    accents: BeatAccent[]
  ) => void;
  onChangeAccents: (accents: BeatAccent[]) => void;
  onChangeSubdivision: (subdivision: MetronomeSubdivision) => void;
  onChangeCountIn: (bars: number) => void;
  onChangeSpeedTrainer: (patch: Partial<MetronomeConfig['speedTrainer']>) => void;
  onChangeMutedBars: (patch: Partial<MetronomeConfig['mutedBars']>) => void;
  onChangeClickSound: (sound: ClickSoundId) => void;
  onChangeAccentSound: (sound: AccentSoundId) => void;
  onChangeVolume: (volume: number) => void;
  onLoadPreset: (preset: MetronomePreset) => void;
  onSavePreset: (name: string, existingId?: string) => Promise<void>;
  onRenamePreset: (presetId: string, name: string) => Promise<void>;
  onDeletePreset: (presetId: string) => Promise<void>;
  onClose: () => void;
}

const BEAT_COUNTS = Array.from({ length: MAX_TIME_SIGNATURE_BEATS }, (_, i) => i + 1);

const CLICK_SOUND_LABELS: Record<ClickSoundId, string> = {
  woodblock: 'Woodblock',
  click: 'Crisp Click',
  beep: 'Digital Beep',
};

const SUBDIVISION_OPTIONS: readonly {
  value: MetronomeSubdivision;
  label: string;
  name: string;
  note: string;
  /** One entry per dot; false draws a hollow dot for a skipped click. */
  dots: readonly boolean[];
}[] = [
  { value: 'none', label: 'None', name: 'No subdivision', note: 'One click per beat', dots: [true] },
  { value: '2', label: '2', name: '2 clicks per beat', note: '2 clicks per beat', dots: [true, true] },
  { value: '3', label: '3', name: '3 clicks per beat', note: '3 clicks per beat', dots: [true, true, true] },
  { value: '4', label: '4', name: '4 clicks per beat', note: '4 clicks per beat', dots: [true, true, true, true] },
  {
    value: 'swing',
    label: 'Shuffle',
    name: 'Shuffle, triplets without the second',
    note: 'Triplets, skipping the second',
    dots: [true, false, true],
  },
];

interface NumericFieldProps {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
}

const NumericField: React.FC<NumericFieldProps> = ({
  label,
  ariaLabel,
  value,
  min,
  max,
  onCommit,
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const skipNextBlurRef = useRef(false);

  const commitDraft = () => {
    const current = draft;
    setDraft(null);
    if (current === null) return;
    const parsed = Number.parseInt(current, 10);
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(min, Math.min(max, Math.round(parsed)));
      onCommit(clamped);
    }
  };

  return (
    <label className="mp-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="numeric"
        className="input mp-num-input"
        aria-label={ariaLabel}
        value={draft ?? String(value)}
        onFocus={() => {
          skipNextBlurRef.current = false;
          setDraft(String(value));
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          commitDraft();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commitDraft();
            skipNextBlurRef.current = true;
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            skipNextBlurRef.current = true;
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
};

type NameMode = { kind: 'save' } | { kind: 'rename'; presetId: string } | null;

export const MetronomePopover = forwardRef<MetronomePopoverHandle, MetronomePopoverProps>(
  (
    {
      id,
      config,
      volume,
      presets,
      canEditPresets,
      onChangeTimeSignature,
      onChangeAccents,
      onChangeSubdivision,
      onChangeCountIn,
      onChangeSpeedTrainer,
      onChangeMutedBars,
      onChangeClickSound,
      onChangeAccentSound,
      onChangeVolume,
      onLoadPreset,
      onSavePreset,
      onRenamePreset,
      onDeletePreset,
      onClose,
    },
    ref
  ) => {
    const dialogRef = useRef<HTMLDivElement>(null);
    const [selectedPresetId, setSelectedPresetId] = useState<string>('');
    const [nameMode, setNameMode] = useState<NameMode>(null);
    const [nameDraft, setNameDraft] = useState('');
    const [presetError, setPresetError] = useState<string | null>(null);
    const [savingPreset, setSavingPreset] = useState(false);
    const [soundOpen, setSoundOpen] = useState(false);

    const savingPresetRef = useRef<boolean>(false);

    // Move focus into the popover when it opens so Tab continues into its controls
    useEffect(() => {
      dialogRef.current?.focus({ preventScroll: true });
    }, []);

    const commitNaming = async (mode: Exclude<NameMode, null>, rawName: string): Promise<boolean> => {
      const trimmed = rawName.trim();
      if (!trimmed) return true;
      if (savingPresetRef.current) return false;
      setPresetError(null);
      setSavingPreset(true);
      savingPresetRef.current = true;
      try {
        if (mode.kind === 'save') {
          await onSavePreset(trimmed);
        } else {
          await onRenamePreset(mode.presetId, trimmed);
        }
        setNameMode(null);
        setNameDraft('');
        return true;
      } catch (err) {
        setPresetError(
          err instanceof Error
            ? err.message
            : mode.kind === 'save'
              ? 'Could not save preset.'
              : 'Could not rename preset.'
        );
        return false;
      } finally {
        setSavingPreset(false);
        savingPresetRef.current = false;
      }
    };

    useImperativeHandle(ref, () => ({
      contains: (node: Node | null) => Boolean(node && dialogRef.current?.contains(node)),
      commitPendingAndCanClose: async () => {
        // Blur any active field inside the popover first so number edits commit
        if (
          document.activeElement instanceof HTMLElement &&
          dialogRef.current?.contains(document.activeElement)
        ) {
          document.activeElement.blur();
        }
        if (!nameMode) return true;
        const trimmed = nameDraft.trim();
        if (!trimmed) {
          setNameMode(null);
          setNameDraft('');
          setPresetError(null);
          return true;
        }
        return commitNaming(nameMode, trimmed);
      },
      cancelNamingIfActive: () => {
        if (!nameMode) return false;
        const focusInNameRow =
          document.activeElement instanceof Element &&
          Boolean(document.activeElement.closest('.mp-header-name-row'));
        setNameMode(null);
        setNameDraft('');
        setPresetError(null);
        if (focusInNameRow) {
          dialogRef.current?.focus({ preventScroll: true });
        }
        return true;
      },
    }));

    const canUseDottedQuarter = supportsDottedQuarter(config.timeSignature);
    const effectiveBeats = getEffectiveBeatsPerBar(config.timeSignature, config.beatUnit);
    const selectedPreset = presets.find((p) => p.id === selectedPresetId) ?? null;

    const beatsPerRow = getBeatsPerRow(effectiveBeats);
    const rowCount = Math.ceil(effectiveBeats / beatsPerRow);
    const beatHeight = rowCount === 1 ? 56 : rowCount === 2 ? 44 : 34;
    const beatGap = effectiveBeats > 8 ? 4 : 6;

    const currentSubdivision =
      SUBDIVISION_OPTIONS.find((o) => o.value === config.subdivision) ?? SUBDIVISION_OPTIONS[0]!;

    const trainerSummary = config.speedTrainer.enabled
      ? `${config.speedTrainer.endBpm < config.speedTrainer.startBpm ? 'Down' : 'Up'} ${
          config.speedTrainer.stepBpm
        } BPM every ${config.speedTrainer.barsPerStep} ${
          config.speedTrainer.barsPerStep === 1 ? 'bar' : 'bars'
        }`
      : 'Raise the tempo as you play';

    const mutedSummary = config.mutedBars.enabled
      ? `Play ${config.mutedBars.playBars}, then mute ${config.mutedBars.muteBars}`
      : 'Drop the click out to test your timing';

    const volumePct = Math.round(volume * 100);
    const soundSummaryParts = [CLICK_SOUND_LABELS[config.clickSound], `${volumePct}%`];
    if (config.countInBars > 0) {
      soundSummaryParts.push(
        `${config.countInBars} ${config.countInBars === 1 ? 'bar' : 'bars'} in`
      );
    }
    const soundSummary = soundSummaryParts.join(' · ');

    const handleSigChange = (
      beats: number,
      unit: TimeSignatureUnit,
      beatUnit: MetronomeBeatUnit
    ) => {
      const ts: TimeSignature = { beats, unit };
      const nextUnit: MetronomeBeatUnit =
        beatUnit === 'dotted-quarter' && supportsDottedQuarter(ts) ? 'dotted-quarter' : 'bottom';
      const nextCount = getEffectiveBeatsPerBar(ts, nextUnit);
      const nextAccents = normalizeAccents(nextCount, config.accents);
      onChangeTimeSignature(ts, nextUnit, nextAccents);
    };

    const handleCycleAccent = (index: number) => {
      const next = [...config.accents];
      const current = next[index] ?? 'normal';
      next[index] = cycleBeatAccent(current);
      onChangeAccents(next);
    };

    const handleDeleteSelected = async () => {
      if (!selectedPreset) return;
      setPresetError(null);
      setSavingPreset(true);
      try {
        await onDeletePreset(selectedPreset.id);
        setSelectedPresetId('');
        if (nameMode?.kind === 'rename' && nameMode.presetId === selectedPreset.id) {
          setNameMode(null);
          setNameDraft('');
        }
      } catch (err) {
        setPresetError(err instanceof Error ? err.message : 'Could not delete preset.');
      } finally {
        setSavingPreset(false);
      }
    };

    const presetDisabledTitle = !canEditPresets
      ? 'Open a writable library to save and manage presets'
      : undefined;

    return (
      <div
        ref={dialogRef}
        id={id}
        role="dialog"
        aria-label="Metronome settings"
        data-testid="metronome-settings-panel"
        className="metronome-popover"
        tabIndex={-1}
      >
        <div className="metronome-popover-card">
          <div className="mp-header">
            {nameMode ? (
              <div className="mp-header-name-row">
                <input
                  type="text"
                  className="input mp-name-input"
                  aria-label={nameMode.kind === 'rename' ? 'Rename preset' : 'New preset name'}
                  placeholder="Preset name…"
                  value={nameDraft}
                  autoFocus
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitNaming(nameMode, nameDraft);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setNameMode(null);
                      setNameDraft('');
                      setPresetError(null);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={savingPreset || !nameDraft.trim()}
                  onClick={() => void commitNaming(nameMode, nameDraft)}
                >
                  Save
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={savingPreset}
                  onClick={() => {
                    setNameMode(null);
                    setNameDraft('');
                    setPresetError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="mp-header-row">
                <h2 className="mp-title">Metronome</h2>
                <div className="mp-header-controls">
                  <select
                    className="select mp-preset-select"
                    aria-label="Saved presets"
                    data-testid="metronome-preset-select"
                    disabled={!canEditPresets}
                    title={presetDisabledTitle}
                    value={selectedPresetId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedPresetId(nextId);
                      setPresetError(null);
                      const found = presets.find((p) => p.id === nextId);
                      if (found) {
                        onLoadPreset(found);
                      }
                    }}
                  >
                    <option value="">
                      {presets.length === 0 ? 'No presets saved' : 'Select a preset…'}
                    </option>
                    {presets.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.bpm} BPM, {p.timeSignature.beats}/{p.timeSignature.unit})
                      </option>
                    ))}
                  </select>

                  {selectedPreset && (
                    <ActionMenu
                      label="Preset actions"
                      className="btn btn-sm mp-icon-btn"
                      disabled={!canEditPresets || savingPreset}
                      items={[
                        {
                          label: 'Rename',
                          disabled: !canEditPresets || savingPreset,
                          onSelect: () => {
                            setNameMode({ kind: 'rename', presetId: selectedPreset.id });
                            setNameDraft(selectedPreset.name);
                            setPresetError(null);
                          },
                        },
                        {
                          label: 'Delete',
                          danger: true,
                          disabled: !canEditPresets || savingPreset,
                          onSelect: () => void handleDeleteSelected(),
                        },
                      ]}
                    >
                      ⋯
                    </ActionMenu>
                  )}

                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!canEditPresets || savingPreset}
                    title={presetDisabledTitle ?? 'Save current settings as a new preset'}
                    onClick={() => {
                      setNameMode({ kind: 'save' });
                      setNameDraft('');
                      setPresetError(null);
                    }}
                  >
                    Save…
                  </button>

                  <button
                    type="button"
                    className="btn btn-sm mp-icon-btn mp-close-btn"
                    aria-label="Close metronome settings"
                    title="Close"
                    onClick={onClose}
                  >
                    ×
                  </button>
                </div>
              </div>
            )}

            {!canEditPresets && (
              <div className="mp-readonly-note" data-testid="metronome-presets-readonly">
                Open a writable library to save and manage shared metronome presets.
              </div>
            )}

            {presetError && (
              <div className="mp-error" role="alert">
                {presetError}
              </div>
            )}
          </div>

          <div className="mp-body">
            {/* Time signature */}
            <div className="mp-section">
              <div className="mp-row-between">
                <span className="mp-label">Time signature</span>
                <div className="mp-timesig-controls">
                  <select
                    className="select mp-compact-select"
                    aria-label="Beats per bar"
                    value={config.timeSignature.beats}
                    onChange={(e) =>
                      handleSigChange(
                        Number(e.target.value),
                        config.timeSignature.unit,
                        config.beatUnit
                      )
                    }
                  >
                    {BEAT_COUNTS.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                  <span className="mp-slash" aria-hidden="true">
                    /
                  </span>
                  <select
                    className="select mp-compact-select"
                    aria-label="Beat note value"
                    value={config.timeSignature.unit}
                    onChange={(e) =>
                      handleSigChange(
                        config.timeSignature.beats,
                        Number(e.target.value) as TimeSignatureUnit,
                        config.beatUnit
                      )
                    }
                  >
                    {TIME_SIGNATURE_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {canUseDottedQuarter && (
                <div className="mp-row-between mp-subrow">
                  <span className="mp-sublabel">BPM counts</span>
                  <select
                    className="select mp-beat-unit-select"
                    aria-label="Beat unit"
                    data-testid="metronome-beat-unit"
                    value={config.beatUnit}
                    onChange={(e) =>
                      handleSigChange(
                        config.timeSignature.beats,
                        config.timeSignature.unit,
                        e.target.value as MetronomeBeatUnit
                      )
                    }
                  >
                    <option value="bottom">Eighth (♪)</option>
                    <option value="dotted-quarter">Dotted quarter (♩.)</option>
                  </select>
                </div>
              )}
            </div>

            {/* Beats */}
            <div className="mp-section">
              <div
                className="mp-beats-grid"
                role="group"
                aria-label="Beat accents"
                style={{
                  gridTemplateColumns: `repeat(${beatsPerRow}, minmax(0, 1fr))`,
                  gap: `${beatGap}px`,
                  ['--mp-beat-height' as string]: `${beatHeight}px`,
                }}
              >
                {Array.from({ length: effectiveBeats }, (_, idx) => {
                  const accent = config.accents[idx] ?? 'normal';
                  const stateLabel = accent === 'silent' ? 'off' : accent;
                  return (
                    <button
                      key={idx}
                      type="button"
                      className={`mp-beat-btn accent-${accent}`}
                      data-beat-state={stateLabel}
                      onClick={() => handleCycleAccent(idx)}
                      aria-label={`Beat ${idx + 1}, ${stateLabel}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
              <div className="mp-beats-footer">
                <span className="mp-hint">Click to change</span>
                <span className="mp-legend" aria-hidden="true">
                  <span className="mp-legend-item">
                    <span className="mp-legend-swatch accent-accent" />
                    Accent
                  </span>
                  <span className="mp-legend-item">
                    <span className="mp-legend-swatch accent-normal" />
                    Normal
                  </span>
                  <span className="mp-legend-item">
                    <span className="mp-legend-swatch accent-silent" />
                    Off
                  </span>
                </span>
              </div>
            </div>

            {/* Subdivision */}
            <div className="mp-section">
              <div className="mp-row-between">
                <span className="mp-label">Subdivision</span>
                <span className="mp-note">{currentSubdivision.note}</span>
              </div>
              <div className="mp-subdivision-row" role="group" aria-label="Subdivision">
                <span
                  className={`mp-sub-thumb ${currentSubdivision.value === 'swing' ? 'is-wide' : ''}`}
                  style={
                    {
                      '--mp-sub-index': SUBDIVISION_OPTIONS.indexOf(currentSubdivision),
                    } as React.CSSProperties
                  }
                  aria-hidden="true"
                />
                {SUBDIVISION_OPTIONS.map((opt) => {
                  const pressed = config.subdivision === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={`mp-sub-btn ${pressed ? 'is-active' : ''}`}
                      aria-pressed={pressed}
                      aria-label={opt.name}
                      onClick={() => onChangeSubdivision(opt.value)}
                    >
                      <span className="mp-sub-label">{opt.label}</span>
                      <span className="mp-sub-dots" aria-hidden="true">
                        {opt.dots.map((filled, i) => (
                          <span key={i} className={`mp-sub-dot ${filled ? '' : 'is-hollow'}`} />
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Speed trainer */}
            <div className="mp-section mp-section-divided">
              <div className="mp-toggle-row">
                <div className="mp-toggle-text">
                  <span className="mp-label">Speed trainer</span>
                  <span className="mp-subtitle" data-testid="speed-trainer-summary">
                    {trainerSummary}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.speedTrainer.enabled}
                  aria-label="Speed trainer"
                  className={`mp-switch ${config.speedTrainer.enabled ? 'is-on' : ''}`}
                  onClick={() =>
                    onChangeSpeedTrainer({ enabled: !config.speedTrainer.enabled })
                  }
                >
                  <span className="mp-switch-thumb" aria-hidden="true" />
                </button>
              </div>

              {config.speedTrainer.enabled && (
                <div className="mp-expanded">
                  <div className="mp-grid-4">
                    <NumericField
                      label="Start"
                      ariaLabel="Trainer start BPM"
                      value={config.speedTrainer.startBpm}
                      min={MIN_BPM}
                      max={MAX_BPM}
                      onCommit={(startBpm) => onChangeSpeedTrainer({ startBpm })}
                    />
                    <NumericField
                      label="End"
                      ariaLabel="Trainer end BPM"
                      value={config.speedTrainer.endBpm}
                      min={MIN_BPM}
                      max={MAX_BPM}
                      onCommit={(endBpm) => onChangeSpeedTrainer({ endBpm })}
                    />
                    <NumericField
                      label="Step"
                      ariaLabel="Trainer step BPM"
                      value={config.speedTrainer.stepBpm}
                      min={1}
                      max={50}
                      onCommit={(stepBpm) => onChangeSpeedTrainer({ stepBpm })}
                    />
                    <NumericField
                      label="Bars / step"
                      ariaLabel="Trainer bars per step"
                      value={config.speedTrainer.barsPerStep}
                      min={1}
                      max={64}
                      onCommit={(barsPerStep) => onChangeSpeedTrainer({ barsPerStep })}
                    />
                  </div>
                  <div className="mp-row-between mp-subrow">
                    <span className="mp-sublabel">At end</span>
                    <select
                      className="select mp-at-end-select"
                      aria-label="Trainer end behavior"
                      value={config.speedTrainer.endBehavior}
                      onChange={(e) =>
                        onChangeSpeedTrainer({
                          endBehavior: e.target.value as SpeedTrainerEndBehavior,
                        })
                      }
                    >
                      <option value="hold">Hold tempo</option>
                      <option value="stop">Stop</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Muted bars */}
            <div className="mp-section mp-section-divided">
              <div className="mp-toggle-row">
                <div className="mp-toggle-text">
                  <span className="mp-label">Muted bars</span>
                  <span className="mp-subtitle" data-testid="muted-bars-summary">
                    {mutedSummary}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={config.mutedBars.enabled}
                  aria-label="Muted bars"
                  className={`mp-switch ${config.mutedBars.enabled ? 'is-on' : ''}`}
                  onClick={() => onChangeMutedBars({ enabled: !config.mutedBars.enabled })}
                >
                  <span className="mp-switch-thumb" aria-hidden="true" />
                </button>
              </div>

              {config.mutedBars.enabled && (
                <div className="mp-expanded">
                  <div className="mp-grid-2">
                    <NumericField
                      label="Play bars"
                      ariaLabel="Play bars"
                      value={config.mutedBars.playBars}
                      min={1}
                      max={32}
                      onCommit={(playBars) => onChangeMutedBars({ playBars })}
                    />
                    <NumericField
                      label="Mute bars"
                      ariaLabel="Mute bars"
                      value={config.mutedBars.muteBars}
                      min={1}
                      max={32}
                      onCommit={(muteBars) => onChangeMutedBars({ muteBars })}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Sound and count-in */}
            <div className="mp-sound-section">
              <button
                type="button"
                className="mp-sound-toggle"
                aria-expanded={soundOpen}
                data-testid="metronome-sound-toggle"
                onClick={() => setSoundOpen((open) => !open)}
              >
                <span className="mp-label">Sound &amp; count-in</span>
                <span className="mp-sound-summary">
                  <span>{soundSummary}</span>
                  <span className="mp-chevron" aria-hidden="true">
                    {soundOpen ? '▴' : '▾'}
                  </span>
                </span>
              </button>

              {soundOpen && (
                <div className="mp-sound-body">
                  <div className="mp-sound-row">
                    <label className="mp-field">
                      <span>Click</span>
                      <select
                        className="select"
                        aria-label="Click sound"
                        value={config.clickSound}
                        onChange={(e) => onChangeClickSound(e.target.value as ClickSoundId)}
                      >
                        <option value="woodblock">Woodblock</option>
                        <option value="click">Crisp Click</option>
                        <option value="beep">Digital Beep</option>
                      </select>
                    </label>
                    <label className="mp-field">
                      <span>Accent</span>
                      <select
                        className="select"
                        aria-label="Accent sound"
                        value={config.accentSound}
                        onChange={(e) => onChangeAccentSound(e.target.value as AccentSoundId)}
                      >
                        <option value="high-woodblock">High Woodblock</option>
                        <option value="bell">Bell</option>
                        <option value="rim">Rimshot</option>
                        <option value="high-beep">High Beep</option>
                      </select>
                    </label>
                    <label className="mp-field">
                      <span>Count-in</span>
                      <select
                        className="select"
                        aria-label="Count-in bars"
                        value={config.countInBars}
                        onChange={(e) => onChangeCountIn(Number(e.target.value))}
                      >
                        <option value={0}>0 bars</option>
                        <option value={1}>1 bar</option>
                        <option value={2}>2 bars</option>
                        <option value={3}>3 bars</option>
                        <option value={4}>4 bars</option>
                      </select>
                    </label>
                  </div>

                  <label className="mp-volume-field">
                    <span className="mp-row-between">
                      <span>Volume</span>
                      <span className="mp-volume-pct">{volumePct}%</span>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={volumePct}
                      aria-label="Metronome volume"
                      onChange={(e) => onChangeVolume(Number(e.target.value) / 100)}
                    />
                  </label>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="metronome-popover-pointer" aria-hidden="true" />
      </div>
    );
  }
);

MetronomePopover.displayName = 'MetronomePopover';
