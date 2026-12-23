import React, { useRef, useState } from 'react';
import { TIME_SIGNATURE_UNITS, type TimeSignatureUnit } from '../../core/constants';
import {
  clampBpm,
  cycleBeatAccent,
  getEffectiveBeatsPerBar,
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

interface MetronomeSettingsPanelProps {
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

const BEAT_COUNTS = Array.from({ length: 16 }, (_, i) => i + 1);

export const MetronomeSettingsPanel: React.FC<MetronomeSettingsPanelProps> = ({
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
}) => {
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [newPresetName, setNewPresetName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [presetError, setPresetError] = useState<string | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);
  const [startBpmDraft, setStartBpmDraft] = useState<string | null>(null);
  const [endBpmDraft, setEndBpmDraft] = useState<string | null>(null);
  const skipNextStartBlurRef = useRef(false);
  const skipNextEndBlurRef = useRef(false);

  const commitStartBpmDraft = () => {
    const draft = startBpmDraft;
    setStartBpmDraft(null);
    if (draft === null) return;
    const parsed = Number.parseInt(draft, 10);
    if (Number.isFinite(parsed)) {
      onChangeSpeedTrainer({ startBpm: clampBpm(parsed) });
    }
  };

  const commitEndBpmDraft = () => {
    const draft = endBpmDraft;
    setEndBpmDraft(null);
    if (draft === null) return;
    const parsed = Number.parseInt(draft, 10);
    if (Number.isFinite(parsed)) {
      onChangeSpeedTrainer({ endBpm: clampBpm(parsed) });
    }
  };

  const canUseDottedQuarter = supportsDottedQuarter(config.timeSignature);
  const effectiveBeats = getEffectiveBeatsPerBar(config.timeSignature, config.beatUnit);
  const selectedPreset = presets.find((p) => p.id === selectedPresetId) ?? null;

  const handleSigChange = (beats: number, unit: TimeSignatureUnit, beatUnit: MetronomeBeatUnit) => {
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

  const handleSaveNewPreset = async () => {
    const trimmed = newPresetName.trim();
    if (!trimmed) return;
    setPresetError(null);
    setSavingPreset(true);
    try {
      await onSavePreset(trimmed);
      setNewPresetName('');
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Could not save preset.');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleCommitRename = async () => {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    setPresetError(null);
    setSavingPreset(true);
    try {
      await onRenamePreset(renamingId, trimmed);
      setRenamingId(null);
      setRenameDraft('');
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Could not rename preset.');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedPreset) return;
    setPresetError(null);
    setSavingPreset(true);
    try {
      await onDeletePreset(selectedPreset.id);
      setSelectedPresetId('');
      if (renamingId === selectedPreset.id) {
        setRenamingId(null);
      }
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Could not delete preset.');
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <section
      className="metronome-panel"
      aria-label="Metronome settings"
      data-testid="metronome-settings-panel"
    >
      <div className="metronome-panel-header">
        <strong>Metronome Settings</strong>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="metronome-panel-grid">
        {/* Column 1: Time signature, beat unit, accents */}
        <div className="metronome-section">
          <div className="metronome-section-title">Meter &amp; Accents</div>
          <div className="metronome-inline-row">
            <label className="metronome-field">
              <span>Beats</span>
              <select
                className="select"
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
            </label>
            <label className="metronome-field">
              <span>Unit</span>
              <select
                className="select"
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
            </label>
            {canUseDottedQuarter && (
              <label className="metronome-field">
                <span>BPM counts</span>
                <select
                  className="select"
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
              </label>
            )}
          </div>

          <div className="metronome-accents-row" role="group" aria-label="Beat accents">
            {Array.from({ length: effectiveBeats }, (_, idx) => {
              const accent = config.accents[idx] ?? 'normal';
              const symbol = accent === 'accent' ? '▲' : accent === 'normal' ? '●' : '—';
              return (
                <button
                  key={idx}
                  type="button"
                  className={`accent-pad accent-${accent}`}
                  onClick={() => handleCycleAccent(idx)}
                  aria-label={`Beat ${idx + 1}: ${accent}`}
                  title={`Beat ${idx + 1} (${accent}) — click to cycle`}
                >
                  <span className="accent-pad-num">{idx + 1}</span>
                  <span className="accent-pad-sym">{symbol}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Column 2: Subdivision, Count-in, Sound & Volume */}
        <div className="metronome-section">
          <div className="metronome-section-title">Rhythm &amp; Sound</div>
          <div className="metronome-inline-row">
            <label className="metronome-field">
              <span>Subdivision</span>
              <select
                className="select"
                aria-label="Subdivision"
                value={config.subdivision}
                onChange={(e) => onChangeSubdivision(e.target.value as MetronomeSubdivision)}
              >
                <option value="none">None</option>
                <option value="2">2 (Eighths)</option>
                <option value="3">3 (Triplets)</option>
                <option value="4">4 (Sixteenths)</option>
                <option value="swing">Swing (2:1)</option>
              </select>
            </label>
            <label className="metronome-field">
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

          <div className="metronome-inline-row">
            <label className="metronome-field">
              <span>Click sound</span>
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
            <label className="metronome-field">
              <span>Accent sound</span>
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
          </div>

          <label className="metronome-field">
            <span>Volume ({Math.round(volume * 100)}%)</span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(volume * 100)}
              aria-label="Metronome volume"
              onChange={(e) => onChangeVolume(Number(e.target.value) / 100)}
            />
          </label>
        </div>

        {/* Column 3: Speed Trainer & Muted Bars */}
        <div className="metronome-section">
          <div className="metronome-section-title">
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={config.speedTrainer.enabled}
                onChange={(e) => onChangeSpeedTrainer({ enabled: e.target.checked })}
              />
              Speed Trainer
            </label>
          </div>
          <div className="metronome-inline-row">
            <label className="metronome-field">
              <span>Start</span>
              <input
                type="text"
                inputMode="numeric"
                className="input"
                aria-label="Trainer start BPM"
                disabled={!config.speedTrainer.enabled}
                value={startBpmDraft ?? String(config.speedTrainer.startBpm)}
                onFocus={() => {
                  skipNextStartBlurRef.current = false;
                  setStartBpmDraft(String(config.speedTrainer.startBpm));
                }}
                onChange={(e) => setStartBpmDraft(e.target.value)}
                onBlur={() => {
                  if (skipNextStartBlurRef.current) {
                    skipNextStartBlurRef.current = false;
                    return;
                  }
                  commitStartBpmDraft();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitStartBpmDraft();
                    skipNextStartBlurRef.current = true;
                    (e.target as HTMLInputElement).blur();
                  } else if (e.key === 'Escape') {
                    skipNextStartBlurRef.current = true;
                    setStartBpmDraft(null);
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
            </label>
            <label className="metronome-field">
              <span>End</span>
              <input
                type="text"
                inputMode="numeric"
                className="input"
                aria-label="Trainer end BPM"
                disabled={!config.speedTrainer.enabled}
                value={endBpmDraft ?? String(config.speedTrainer.endBpm)}
                onFocus={() => {
                  skipNextEndBlurRef.current = false;
                  setEndBpmDraft(String(config.speedTrainer.endBpm));
                }}
                onChange={(e) => setEndBpmDraft(e.target.value)}
                onBlur={() => {
                  if (skipNextEndBlurRef.current) {
                    skipNextEndBlurRef.current = false;
                    return;
                  }
                  commitEndBpmDraft();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    commitEndBpmDraft();
                    skipNextEndBlurRef.current = true;
                    (e.target as HTMLInputElement).blur();
                  } else if (e.key === 'Escape') {
                    skipNextEndBlurRef.current = true;
                    setEndBpmDraft(null);
                    (e.target as HTMLInputElement).blur();
                  }
                }}
              />
            </label>
            <label className="metronome-field">
              <span>Step</span>
              <input
                type="number"
                className="input"
                min={1}
                max={50}
                aria-label="Trainer step BPM"
                disabled={!config.speedTrainer.enabled}
                value={config.speedTrainer.stepBpm}
                onChange={(e) =>
                  onChangeSpeedTrainer({
                    stepBpm: Math.max(1, Math.min(50, Number(e.target.value) || 1)),
                  })
                }
              />
            </label>
          </div>
          <div className="metronome-inline-row">
            <label className="metronome-field">
              <span>Bars / step</span>
              <input
                type="number"
                className="input"
                min={1}
                max={64}
                aria-label="Trainer bars per step"
                disabled={!config.speedTrainer.enabled}
                value={config.speedTrainer.barsPerStep}
                onChange={(e) =>
                  onChangeSpeedTrainer({
                    barsPerStep: Math.max(1, Math.min(64, Number(e.target.value) || 1)),
                  })
                }
              />
            </label>
            <label className="metronome-field">
              <span>At end</span>
              <select
                className="select"
                aria-label="Trainer end behavior"
                disabled={!config.speedTrainer.enabled}
                value={config.speedTrainer.endBehavior}
                onChange={(e) =>
                  onChangeSpeedTrainer({ endBehavior: e.target.value as SpeedTrainerEndBehavior })
                }
              >
                <option value="hold">Hold tempo</option>
                <option value="stop">Stop</option>
              </select>
            </label>
          </div>

          <div className="metronome-section-title" style={{ marginTop: 8 }}>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={config.mutedBars.enabled}
                onChange={(e) => onChangeMutedBars({ enabled: e.target.checked })}
              />
              Muted Bars
            </label>
          </div>
          <div className="metronome-inline-row">
            <label className="metronome-field">
              <span>Play bars</span>
              <input
                type="number"
                className="input"
                min={1}
                max={32}
                aria-label="Play bars"
                disabled={!config.mutedBars.enabled}
                value={config.mutedBars.playBars}
                onChange={(e) =>
                  onChangeMutedBars({
                    playBars: Math.max(1, Math.min(32, Number(e.target.value) || 1)),
                  })
                }
              />
            </label>
            <label className="metronome-field">
              <span>Mute bars</span>
              <input
                type="number"
                className="input"
                min={1}
                max={32}
                aria-label="Mute bars"
                disabled={!config.mutedBars.enabled}
                value={config.mutedBars.muteBars}
                onChange={(e) =>
                  onChangeMutedBars({
                    muteBars: Math.max(1, Math.min(32, Number(e.target.value) || 1)),
                  })
                }
              />
            </label>
          </div>
        </div>

        {/* Column 4: Presets (saved in shared settings.json) */}
        <div className="metronome-section">
          <div className="metronome-section-title">Presets</div>
          {!canEditPresets ? (
            <div className="muted" style={{ fontSize: 12 }}>
              Open a writable library to save and manage shared metronome presets.
            </div>
          ) : (
            <>
              <div className="metronome-inline-row">
                <select
                  className="select"
                  aria-label="Saved presets"
                  data-testid="metronome-preset-select"
                  value={selectedPresetId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedPresetId(id);
                    setRenamingId(null);
                    const found = presets.find((p) => p.id === id);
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
              </div>

              {selectedPreset && (
                <div className="metronome-inline-row">
                  {renamingId === selectedPreset.id ? (
                    <>
                      <input
                        type="text"
                        className="input"
                        aria-label="Rename preset"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            void handleCommitRename();
                          } else if (e.key === 'Escape') {
                            setRenamingId(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={savingPreset || !renameDraft.trim()}
                        onClick={() => void handleCommitRename()}
                      >
                        OK
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRenamingId(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={savingPreset}
                        onClick={() => {
                          setRenamingId(selectedPreset.id);
                          setRenameDraft(selectedPreset.name);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={savingPreset}
                        onClick={() => void handleDeleteSelected()}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              )}

              <div className="metronome-inline-row" style={{ marginTop: 4 }}>
                <input
                  type="text"
                  className="input"
                  aria-label="New preset name"
                  placeholder="New preset name…"
                  value={newPresetName}
                  onChange={(e) => setNewPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      void handleSaveNewPreset();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={savingPreset || !newPresetName.trim()}
                  onClick={() => void handleSaveNewPreset()}
                >
                  Save
                </button>
              </div>

              {presetError && (
                <div className="muted" style={{ color: 'var(--danger)', fontSize: 12 }}>
                  {presetError}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
};
