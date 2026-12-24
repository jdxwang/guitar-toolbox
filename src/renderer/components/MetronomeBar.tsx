import React, { useRef, useState } from 'react';
import {
  clampBpm,
  getEffectiveBeatsPerBar,
  type MetronomeConfig,
} from '../../core/metronome';
import type { VisualBeatState } from '../lib/metronomeAudio';

interface MetronomeBarProps {
  config: MetronomeConfig;
  running: boolean;
  visualBeat: VisualBeatState | null;
  settingsOpen: boolean;
  onToggleRunning: () => void;
  onChangeBpm: (bpm: number) => void;
  onTapTempo: () => void;
  onToggleSettings: () => void;
}

export const MetronomeBar: React.FC<MetronomeBarProps> = ({
  config,
  running,
  visualBeat,
  settingsOpen,
  onToggleRunning,
  onChangeBpm,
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
  // Long bars split into two rows, so 16 beats still fit beside the other controls
  const beatsPerRow = beatsCount > 8 ? Math.ceil(beatsCount / 2) : beatsCount;
  const sigLabel =
    activeBeatUnit === 'dotted-quarter'
      ? `${activeTimeSig.beats}/${activeTimeSig.unit} ♩.`
      : `${activeTimeSig.beats}/${activeTimeSig.unit}`;

  return (
    <div className="metronome-bar" data-testid="metronome-bar">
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
          onClick={() => onChangeBpm(clampBpm(config.bpm - 1))}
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
          onClick={() => onChangeBpm(clampBpm(config.bpm + 1))}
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
        className={`metronome-beats ${visualBeat?.isMutedBar ? 'is-muted-bar' : ''} ${
          visualBeat?.isCountIn ? 'is-count-in' : ''
        }`}
        data-testid="metronome-beats"
        aria-label="Beat indicator"
      >
        <div
          className={`beat-lights ${beatsCount > 8 ? 'is-compact' : ''}`}
          style={{ gridTemplateColumns: `repeat(${beatsPerRow}, auto)` }}
        >
          {Array.from({ length: beatsCount }, (_, idx) => {
            const accent = config.accents[idx] ?? 'normal';
            const isActive = running && visualBeat !== null && visualBeat.beatIndex === idx;
            return (
              <span
                key={idx}
                className={`beat-dot accent-${accent} ${isActive ? 'is-active' : ''}`}
                title={`Beat ${idx + 1} (${accent})`}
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
        type="button"
        className={`btn btn-sm ${settingsOpen ? 'btn-active' : ''}`}
        onClick={onToggleSettings}
        data-testid="metronome-settings-toggle"
        aria-expanded={settingsOpen}
        title="Show or hide metronome settings"
      >
        {sigLabel} {settingsOpen ? '▾' : '▴'}
      </button>
    </div>
  );
};
