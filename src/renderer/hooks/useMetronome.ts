import { useCallback, useEffect, useRef, useState } from 'react';
import type { LibraryState } from '../../core/ipc';
import {
  clampBpm,
  createDefaultMetronomeConfig,
  defaultAccentsForBeats,
  getEffectiveBeatsPerBar,
  normalizeAccents,
  normalizeBeatUnit,
  normalizeMetronomeConfig,
  resolveSongInitialMetronome,
  switchOnSpeedTrainer,
  TapTempoTracker,
  type AccentSoundId,
  type BeatAccent,
  type ClickSoundId,
  type MetronomeBeatUnit,
  type MetronomeConfig,
  type MetronomeSubdivision,
} from '../../core/metronome';
import type {
  MetronomePreset,
  SavedMetronomeSetup,
  SongRecord,
  TimeSignature,
} from '../../core/schemas';
import type { MetronomePopoverHandle } from '../components/MetronomePopover';
import { MetronomeAudioEngine, type VisualBeatState } from '../lib/metronomeAudio';

export interface UseMetronomeOptions {
  libraryRef: React.RefObject<LibraryState | null>;
  setLibrary: React.Dispatch<React.SetStateAction<LibraryState | null>>;
  configLoadedRef: React.RefObject<boolean>;
  onMetronomeStateChange: (running: boolean, bpm: number) => void;
  onBeforeMetronomeStart: (bpm: number) => void;
}

export function useMetronome({
  libraryRef,
  setLibrary,
  configLoadedRef,
  onMetronomeStateChange,
  onBeforeMetronomeStart,
}: UseMetronomeOptions) {
  const [metronomeConfig, setMetronomeConfigState] = useState<MetronomeConfig>(() =>
    createDefaultMetronomeConfig()
  );
  const metronomeConfigRef = useRef<MetronomeConfig>(metronomeConfig);
  const setMetronomeConfig = useCallback(
    (updater: MetronomeConfig | ((prev: MetronomeConfig) => MetronomeConfig)) => {
      const next =
        typeof updater === 'function' ? updater(metronomeConfigRef.current) : updater;
      metronomeConfigRef.current = next;
      setMetronomeConfigState(next);
    },
    []
  );

  const [metronomeRunning, setMetronomeRunning] = useState(false);
  const [visualBeat, setVisualBeat] = useState<VisualBeatState | null>(null);
  const [metronomePanelOpen, setMetronomePanelOpen] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [volume, setVolume] = useState(0.8);

  const metronomePopoverRef = useRef<MetronomePopoverHandle | null>(null);
  const metronomeSettingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const engineRef = useRef<MetronomeAudioEngine | null>(null);
  const tapTrackerRef = useRef<TapTempoTracker>(new TapTempoTracker());
  const volumeSaveTimerRef = useRef<number | null>(null);
  const metronomeRunningRef = useRef(false);
  const metronomeBpmRef = useRef(metronomeConfig.bpm);

  const onMetronomeStateChangeRef = useRef(onMetronomeStateChange);
  const onBeforeMetronomeStartRef = useRef(onBeforeMetronomeStart);
  useEffect(() => {
    onMetronomeStateChangeRef.current = onMetronomeStateChange;
    onBeforeMetronomeStartRef.current = onBeforeMetronomeStart;
  }, [onMetronomeStateChange, onBeforeMetronomeStart]);

  useEffect(() => {
    metronomeRunningRef.current = metronomeRunning;
  }, [metronomeRunning]);

  useEffect(() => {
    metronomeBpmRef.current = metronomeConfig.bpm;
  }, [metronomeConfig.bpm]);

  useEffect(() => {
    if (!configLoadedRef.current) return;
    void window.guitarToolbox.setMetronomeSetup(metronomeConfig).catch(() => {});
  }, [metronomeConfig, configLoadedRef]);

  // Initialize Web Audio metronome engine once
  useEffect(() => {
    const engine = new MetronomeAudioEngine(createDefaultMetronomeConfig(), {
      onBeat: (beat) => {
        setVisualBeat(beat);
      },
      onRunningChange: (running, activeBpm) => {
        metronomeRunningRef.current = running;
        metronomeBpmRef.current = activeBpm;
        onMetronomeStateChangeRef.current(running, activeBpm);
        setMetronomeRunning(running);
        setMetronomeConfig((prev) =>
          prev.bpm === activeBpm ? prev : { ...prev, bpm: activeBpm }
        );
      },
    });
    engineRef.current = engine;
    return () => {
      if (volumeSaveTimerRef.current !== null) {
        window.clearTimeout(volumeSaveTimerRef.current);
        volumeSaveTimerRef.current = null;
      }
      engine.destroy();
      engineRef.current = null;
    };
  }, [setMetronomeConfig]);

  useEffect(() => {
    engineRef.current?.setVolume(volume);
  }, [volume]);

  const restoreMetronomeSetup = useCallback(
    (setup: SavedMetronomeSetup) => {
      const restored = normalizeMetronomeConfig(setup);
      engineRef.current?.applyConfig(restored);
      setMetronomeConfig(restored);
    },
    [setMetronomeConfig]
  );

  const applySongToMetronome = useCallback(
    (
      song: SongRecord,
      lib: LibraryState | null,
      options?: { preserveMatchingSignature?: boolean }
    ) => {
      const lastPractisedBpm = lib?.lastPractisedBpmBySongId[song.id] ?? null;
      const initial = resolveSongInitialMetronome(song, lastPractisedBpm);
      const current = metronomeConfigRef.current;

      const keepSavedSignature =
        Boolean(options?.preserveMatchingSignature) &&
        Boolean(initial.timeSignature) &&
        initial.timeSignature!.beats === current.timeSignature.beats &&
        initial.timeSignature!.unit === current.timeSignature.unit;

      const applySignature = Boolean(initial.timeSignature) && !keepSavedSignature;

      if (initial.bpm !== undefined) {
        engineRef.current?.setBpm(initial.bpm);
        metronomeBpmRef.current = initial.bpm;
        if (metronomeRunningRef.current) {
          onMetronomeStateChangeRef.current(true, initial.bpm);
        }
      }
      if (applySignature && initial.timeSignature) {
        const accents = defaultAccentsForBeats(initial.timeSignature.beats);
        engineRef.current?.setTimeSignature(initial.timeSignature, 'bottom', accents);
      }
      if (initial.bpm !== undefined || applySignature) {
        setMetronomeConfig((prev) => ({
          ...prev,
          bpm: initial.bpm ?? prev.bpm,
          timeSignature:
            applySignature && initial.timeSignature ? initial.timeSignature : prev.timeSignature,
          beatUnit: applySignature ? 'bottom' : prev.beatUnit,
          accents:
            applySignature && initial.timeSignature
              ? defaultAccentsForBeats(initial.timeSignature.beats)
              : prev.accents,
        }));
      }
    },
    [setMetronomeConfig]
  );

  const handleChangeBpm = useCallback(
    (nextBpm: number) => {
      const clamped = clampBpm(nextBpm);
      engineRef.current?.setBpm(clamped);
      metronomeBpmRef.current = clamped;
      if (metronomeRunningRef.current) {
        onMetronomeStateChangeRef.current(true, clamped);
      }
      setMetronomeConfig((prev) => ({ ...prev, bpm: clamped }));
    },
    [setMetronomeConfig]
  );

  const handleStepBpm = useCallback(
    (delta: number) => {
      setMetronomeConfig((prev) => {
        const nextBpm = clampBpm(prev.bpm + delta);
        engineRef.current?.setBpm(nextBpm);
        metronomeBpmRef.current = nextBpm;
        if (metronomeRunningRef.current) {
          onMetronomeStateChangeRef.current(true, nextBpm);
        }
        return { ...prev, bpm: nextBpm };
      });
    },
    [setMetronomeConfig]
  );

  const handleToggleMetronome = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.isRunning()) {
      engine.stop();
    } else {
      onBeforeMetronomeStartRef.current(metronomeBpmRef.current);
      void engine.start();
    }
  }, []);

  const handleTapTempo = useCallback(() => {
    const tappedBpm = tapTrackerRef.current.tap(performance.now());
    if (tappedBpm !== null) {
      handleChangeBpm(tappedBpm);
    }
  }, [handleChangeBpm]);

  const handleChangeTimeSignature = useCallback(
    (ts: TimeSignature, beatUnit: MetronomeBeatUnit, accents: BeatAccent[]) => {
      const normUnit = normalizeBeatUnit(ts, beatUnit);
      const beats = getEffectiveBeatsPerBar(ts, normUnit);
      const normAccents = normalizeAccents(beats, accents);
      engineRef.current?.setTimeSignature(ts, normUnit, normAccents);
      setMetronomeConfig((prev) => ({
        ...prev,
        timeSignature: ts,
        beatUnit: normUnit,
        accents: normAccents,
      }));
    },
    [setMetronomeConfig]
  );

  const handleChangeAccents = useCallback(
    (accents: BeatAccent[]) => {
      engineRef.current?.updateOptions({ accents });
      setMetronomeConfig((prev) => ({ ...prev, accents }));
    },
    [setMetronomeConfig]
  );

  const handleChangeSubdivision = useCallback(
    (subdivision: MetronomeSubdivision) => {
      engineRef.current?.updateOptions({ subdivision });
      setMetronomeConfig((prev) => ({ ...prev, subdivision }));
    },
    [setMetronomeConfig]
  );

  const handleChangeCountIn = useCallback(
    (countInBars: number) => {
      engineRef.current?.updateOptions({ countInBars });
      setMetronomeConfig((prev) => ({ ...prev, countInBars }));
    },
    [setMetronomeConfig]
  );

  const handleChangeSpeedTrainer = useCallback(
    (patch: Partial<MetronomeConfig['speedTrainer']>) => {
      setMetronomeConfig((prev) => {
        const nextTrainer =
          patch.enabled === true && !prev.speedTrainer.enabled
            ? { ...switchOnSpeedTrainer(prev.speedTrainer, prev.bpm), ...patch, enabled: true }
            : { ...prev.speedTrainer, ...patch };
        engineRef.current?.updateOptions({ speedTrainer: nextTrainer });
        return { ...prev, speedTrainer: nextTrainer };
      });
    },
    [setMetronomeConfig]
  );

  const handleChangeMutedBars = useCallback(
    (patch: Partial<MetronomeConfig['mutedBars']>) => {
      setMetronomeConfig((prev) => {
        const nextMuted = { ...prev.mutedBars, ...patch };
        engineRef.current?.updateOptions({ mutedBars: nextMuted });
        return { ...prev, mutedBars: nextMuted };
      });
    },
    [setMetronomeConfig]
  );

  const handleChangeClickSound = useCallback(
    (clickSound: ClickSoundId) => {
      engineRef.current?.updateOptions({ clickSound });
      setMetronomeConfig((prev) => ({ ...prev, clickSound }));
    },
    [setMetronomeConfig]
  );

  const handleChangeAccentSound = useCallback(
    (accentSound: AccentSoundId) => {
      engineRef.current?.updateOptions({ accentSound });
      setMetronomeConfig((prev) => ({ ...prev, accentSound }));
    },
    [setMetronomeConfig]
  );

  const handleChangeVolume = useCallback((nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setVolume(clamped);
    engineRef.current?.setVolume(clamped);
    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current);
    }
    volumeSaveTimerRef.current = window.setTimeout(() => {
      volumeSaveTimerRef.current = null;
      void window.guitarToolbox.setVolume(clamped).catch(() => {});
    }, 150);
  }, []);

  const handleLoadPreset = useCallback(
    (preset: MetronomePreset) => {
      const nextConfig: MetronomeConfig = {
        bpm: preset.bpm,
        timeSignature: preset.timeSignature,
        beatUnit: preset.beatUnit,
        accents: preset.accents,
        subdivision: preset.subdivision,
        countInBars: preset.countInBars,
        speedTrainer: preset.speedTrainer,
        mutedBars: preset.mutedBars,
        clickSound: preset.clickSound,
        accentSound: preset.accentSound,
      };
      engineRef.current?.applyConfig(nextConfig);
      const effectiveBpm =
        preset.speedTrainer.enabled && metronomeRunningRef.current
          ? clampBpm(preset.speedTrainer.startBpm)
          : preset.bpm;
      metronomeBpmRef.current = effectiveBpm;
      if (metronomeRunningRef.current) {
        onMetronomeStateChangeRef.current(true, effectiveBpm);
      }
      setMetronomeConfig({ ...nextConfig, bpm: effectiveBpm });
    },
    [setMetronomeConfig]
  );

  const handleSavePreset = useCallback(
    async (name: string, existingId?: string) => {
      const current = metronomeConfigRef.current;
      const prevIds = new Set(
        (libraryRef.current?.settings.metronomePresets ?? []).map((p) => p.id)
      );
      const updatedPresets = await window.guitarToolbox.saveMetronomePreset({
        id: existingId,
        name,
        bpm: current.bpm,
        timeSignature: current.timeSignature,
        beatUnit: current.beatUnit,
        accents: current.accents,
        subdivision: current.subdivision,
        countInBars: current.countInBars,
        speedTrainer: current.speedTrainer,
        mutedBars: current.mutedBars,
        clickSound: current.clickSound,
        accentSound: current.accentSound,
      });
      setLibrary((prev) =>
        prev
          ? { ...prev, settings: { ...prev.settings, metronomePresets: updatedPresets } }
          : prev
      );
      if (existingId) {
        setSelectedPresetId(existingId);
      } else {
        const created = updatedPresets.find((p) => !prevIds.has(p.id));
        if (created) {
          setSelectedPresetId(created.id);
        }
      }
    },
    [libraryRef, setLibrary]
  );

  const handleRenamePreset = useCallback(
    async (presetId: string, name: string) => {
      const updatedPresets = await window.guitarToolbox.renameMetronomePreset(presetId, name);
      setLibrary((prev) =>
        prev ? { ...prev, settings: { ...prev.settings, metronomePresets: updatedPresets } } : prev
      );
    },
    [setLibrary]
  );

  const handleDeletePreset = useCallback(
    async (presetId: string) => {
      const updatedPresets = await window.guitarToolbox.deleteMetronomePreset(presetId);
      setLibrary((prev) =>
        prev ? { ...prev, settings: { ...prev.settings, metronomePresets: updatedPresets } } : prev
      );
      setSelectedPresetId((prev) => (prev === presetId ? '' : prev));
    },
    [setLibrary]
  );

  return {
    metronomeConfig,
    metronomeRunning,
    metronomeRunningRef,
    metronomeBpmRef,
    visualBeat,
    metronomePanelOpen,
    setMetronomePanelOpen,
    selectedPresetId,
    setSelectedPresetId,
    metronomePopoverRef,
    metronomeSettingsBtnRef,
    volume,
    setVolume,
    restoreMetronomeSetup,
    applySongToMetronome,
    handleChangeBpm,
    handleStepBpm,
    handleToggleMetronome,
    handleTapTempo,
    handleChangeTimeSignature,
    handleChangeAccents,
    handleChangeSubdivision,
    handleChangeCountIn,
    handleChangeSpeedTrainer,
    handleChangeMutedBars,
    handleChangeClickSound,
    handleChangeAccentSound,
    handleChangeVolume,
    handleLoadPreset,
    handleSavePreset,
    handleRenamePreset,
    handleDeletePreset,
  };
}
