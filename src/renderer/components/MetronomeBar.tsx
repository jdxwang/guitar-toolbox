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
  const sigLabel =
    activeBeatUnit === 'dotted-quarter'
      ? `${activeTimeSig.beats}/${activeTimeSig.unit} ♩.`
      : `${activeTimeSig.beats}/${activeTimeSig.unit}`;

  return (
    <div className="metronome-bar" data-testid="metronome-bar">
      <button
        type="button"
        className={`btn btn-sm ${running ? 'btn-danger' : 'btn-primary'}`}
        onClick={onToggleRunning}
        data-testid="metronome-toggle"
        title="Start or stop metronome (Space)"
        aria-pressed={running}
      >
        {running ? 'Stop' : 'Start'}
      </button>

      <div className="metronome-bpm-group" role="group" aria-label="Tempo">
        <button
          type="button"
          className="btn btn-sm btn-icon"
          onClick={() => onChangeBpm(clampBpm(config.bpm - 1))}
          aria-label="Decrease tempo"
          title="Decrease tempo (Down, Shift+Down for -5)"
        >
          −
        </button>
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
        <button
          type="button"
          className="btn btn-sm btn-icon"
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
