import React, { useRef, useState } from 'react';
import {
  clampBpm,
  cycleBeatAccent,
  getEffectiveBeatsPerBar,
  type BeatAccent,
  type MetronomeConfig,
} from '../../core/metronome';
import type { VisualBeatState } from '../lib/metronomeAudio';

interface MetronomeBarProps {
  config: MetronomeConfig;
  running: boolean;
  visualBeat: VisualBeatState | null;
  settingsOpen: boolean;
  settingsPanelId?: string;
  settingsButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onToggleRunning: () => void;
  onChangeBpm: (bpm: number) => void;
  onStepBpm: (delta: number) => void;
  onChangeAccents: (accents: BeatAccent[]) => void;
  onTapTempo: () => void;
  onToggleSettings: () => void;
}

function getBeatCircleSizeTier(beatsCount: number): 'lg' | 'md' | 'sm' | 'xs' {
  if (beatsCount <= 4) return 'lg';
  if (beatsCount <= 6) return 'md';
  if (beatsCount <= 12) return 'sm';
  return 'xs';
}

export const MetronomeBar: React.FC<MetronomeBarProps> = ({
  config,
  running,
  visualBeat,
  settingsOpen,
  settingsPanelId,
  settingsButtonRef,
  onToggleRunning,
  onChangeBpm,
  onStepBpm,
  onChangeAccents,
  onTapTempo,
  onToggleSettings,
}) => {
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const skipNextBlurRef = useRef(false);

  const commitBpmDraft = () => {
    const draft = bpmDraft;
    setBpmDraft(null);
    if (draft === null) return;
    const parsed = Number.parseInt(draft, 10);
    if (Number.isFinite(parsed)) {
      const clamped = clampBpm(parsed);
      onChangeBpm(clamped);
    }
  };

  const activeTimeSig = visualBeat?.timeSignature ?? config.timeSignature;
  const activeBeatUnit = visualBeat?.beatUnit ?? config.beatUnit;
  const beatsCount = visualBeat?.beatsInBar ?? getEffectiveBeatsPerBar(activeTimeSig, activeBeatUnit);
  const configuredBeatsCount = getEffectiveBeatsPerBar(config.timeSignature, config.beatUnit);
  const sizeTier = getBeatCircleSizeTier(beatsCount);
  const beatsPerRow = beatsCount > 12 ? 12 : beatsCount;
  const timeSigAccessibleName =
    activeBeatUnit === 'dotted-quarter'
      ? `Time signature ${activeTimeSig.beats}/${activeTimeSig.unit}, dotted quarter beat`
      : `Time signature ${activeTimeSig.beats}/${activeTimeSig.unit}`;
  const hasTags = config.mutedBars.enabled || config.speedTrainer.enabled;

  const handleCycleBeat = (index: number) => {
    const length = Math.max(configuredBeatsCount, config.accents.length, index + 1);
    const next = Array.from(
      { length },
      (_, idx) => config.accents[idx] ?? (idx === 0 ? 'accent' : 'normal')
    );
    next[index] = cycleBeatAccent(next[index]!);
    onChangeAccents(next);
  };

  return (
    <div className="metronome-bar" data-testid="metronome-bar">
      {hasTags && (
        <div className="metronome-tags" data-testid="metronome-tags">
          {config.mutedBars.enabled && (
            <span className="metronome-tag" data-testid="metronome-muted-tag">
              Mute {config.mutedBars.playBars}:{config.mutedBars.muteBars}
            </span>
          )}
          {config.speedTrainer.enabled && (
            <span className="metronome-tag" data-testid="metronome-trainer-tag">
              {config.speedTrainer.startBpm} → {config.speedTrainer.endBpm}
            </span>
          )}
        </div>
      )}

      <button
        type="button"
        className={`btn metronome-play ${running ? 'btn-danger' : 'btn-primary'}`}
        onClick={onToggleRunning}
        data-testid="metronome-toggle"
        title="Start or stop metronome (Space)"
        aria-label="Metronome"
        aria-pressed={running}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden>
          {running ? <rect x="3" y="3" width="12" height="12" rx="2" /> : <path d="M5 2.5v13l11-6.5z" />}
        </svg>
      </button>

      <div className="metronome-bpm-group" role="group" aria-label="Tempo">
        <button
          type="button"
          className="btn btn-icon metronome-step"
          onClick={() => onStepBpm(-1)}
          aria-label="Decrease tempo"
          title="Decrease tempo (Down, Shift+Down for -5)"
        >
          −
        </button>
        <div className="metronome-bpm-readout">
          <input
            type="text"
            inputMode="numeric"
            className="input metronome-bpm-input"
            aria-label="Tempo BPM"
            data-testid="metronome-bpm-input"
            value={bpmDraft ?? String(config.bpm)}
            onFocus={() => {
              skipNextBlurRef.current = false;
              setBpmDraft(String(config.bpm));
            }}
            onChange={(e) => setBpmDraft(e.target.value)}
            onBlur={() => {
              if (skipNextBlurRef.current) {
                skipNextBlurRef.current = false;
                return;
              }
              commitBpmDraft();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitBpmDraft();
                skipNextBlurRef.current = true;
                (e.target as HTMLInputElement).blur();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                skipNextBlurRef.current = true;
                setBpmDraft(null);
                (e.target as HTMLInputElement).blur();
              }
            }}
          />
          <span className="metronome-bpm-unit">BPM</span>
        </div>
        <button
          type="button"
          className="btn btn-icon metronome-step"
          onClick={() => onStepBpm(1)}
          aria-label="Increase tempo"
          title="Increase tempo (Up, Shift+Up for +5)"
        >
          +
        </button>
      </div>

      <button
        type="button"
        className="btn btn-sm"
        onClick={onTapTempo}
        data-testid="metronome-tap"
        title="Tap tempo (resets after 2s pause)"
      >
        Tap
      </button>

      <div
        className="metronome-timesig"
        role="img"
        aria-label={timeSigAccessibleName}
        data-testid="metronome-timesig"
      >
        <span aria-hidden="true">{activeTimeSig.beats}</span>
        <span className="metronome-timesig-divider" aria-hidden="true" />
        <span aria-hidden="true">{activeTimeSig.unit}</span>
      </div>

      <div
        className={`metronome-beats ${visualBeat?.isMutedBar ? 'is-muted-bar' : ''} ${
          visualBeat?.isCountIn ? 'is-count-in' : ''
        }`}
        data-testid="metronome-beats"
        aria-label="Beat indicator"
      >
        <div
          className={`beat-lights size-${sizeTier}`}
          style={{ gridTemplateColumns: `repeat(${beatsPerRow}, auto)` }}
        >
          {Array.from({ length: beatsCount }, (_, idx) => {
            const accent = config.accents[idx] ?? 'normal';
            const stateLabel = accent === 'silent' ? 'off' : accent;
            const isActive = running && visualBeat !== null && visualBeat.beatIndex === idx;
            return (
              <button
                key={idx}
                type="button"
                className={`beat-dot accent-${accent} ${isActive ? 'is-active' : ''}`}
                data-beat-state={stateLabel}
                aria-label={`Beat ${idx + 1}, ${stateLabel}`}
                title={`Beat ${idx + 1} (${stateLabel}) — click to cycle`}
                onClick={() => handleCycleBeat(idx)}
              />
            );
          })}
        </div>
        <div className="metronome-status">
          {running && visualBeat?.isCountIn && (
            <span className="metronome-status-pill count-in" data-testid="metronome-count-in-pill">
              In
            </span>
          )}
          {running && visualBeat?.isMutedBar && (
            <span className="metronome-status-pill muted-bar" data-testid="metronome-muted-pill">
              Mute
            </span>
          )}
        </div>
      </div>

      <button
        ref={settingsButtonRef}
        type="button"
        className={`btn metronome-settings-btn ${settingsOpen ? 'btn-active' : ''}`}
        onClick={onToggleSettings}
        data-testid="metronome-settings-toggle"
        aria-label="Metronome settings"
        aria-expanded={settingsOpen}
        aria-controls={settingsPanelId}
        title="Metronome settings"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M2 4h12M2 8h12M2 12h12" />
          <circle cx="5.5" cy="4" r="1.5" fill="currentColor" />
          <circle cx="10.5" cy="8" r="1.5" fill="currentColor" />
          <circle cx="6.5" cy="12" r="1.5" fill="currentColor" />
        </svg>
      </button>
    </div>
  );
};
