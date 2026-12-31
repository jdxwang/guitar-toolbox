import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
import { MetronomeAudioEngine } from '../lib/metronomeAudio';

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
  const [engine] = useState(() => new MetronomeAudioEngine(createDefaultMetronomeConfig()));

  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot);
  const metronomeConfig = snapshot.settings;
  const metronomeRunning = snapshot.running;
  const visualBeat = snapshot.visualBeat;

  const [metronomePanelOpen, setMetronomePanelOpen] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [volume, setVolume] = useState(0.8);

  const metronomePopoverRef = useRef<MetronomePopoverHandle | null>(null);
  const metronomeSettingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const tapTrackerRef = useRef<TapTempoTracker>(new TapTempoTracker());
  const volumeSaveTimerRef = useRef<number | null>(null);

  const onMetronomeStateChangeRef = useRef(onMetronomeStateChange);
  const onBeforeMetronomeStartRef = useRef(onBeforeMetronomeStart);
  useEffect(() => {
    onMetronomeStateChangeRef.current = onMetronomeStateChange;
    onBeforeMetronomeStartRef.current = onBeforeMetronomeStart;
  }, [onMetronomeStateChange, onBeforeMetronomeStart]);

  useEffect(() => {
    if (!configLoadedRef.current) return;
    void window.guitarToolbox.setMetronomeSetup(metronomeConfig).catch(() => {});
  }, [metronomeConfig, configLoadedRef]);

  useEffect(() => {
    engine.setOnRunningChange((running, activeBpm) => {
      onMetronomeStateChangeRef.current(running, activeBpm);
    });
    return () => {
      if (volumeSaveTimerRef.current !== null) {
        window.clearTimeout(volumeSaveTimerRef.current);
        volumeSaveTimerRef.current = null;
      }
      engine.setOnRunningChange(null);
      engine.destroy();
    };
  }, [engine]);

  useEffect(() => {
    engine.setVolume(volume);
  }, [engine, volume]);

  const getActiveBpm = useCallback((): number | null => {
    return engine.getActiveBpm();
  }, [engine]);

  const restoreMetronomeSetup = useCallback(
    (setup: SavedMetronomeSetup) => {
      engine.applyConfig(normalizeMetronomeConfig(setup));
    },
    [engine]
  );

  const applySongToMetronome = useCallback(
    (
      song: SongRecord,
      lib: LibraryState | null,
      options?: { preserveMatchingSignature?: boolean }
    ) => {
      const lastPractisedBpm = lib?.lastPractisedBpmBySongId[song.id] ?? null;
      const initial = resolveSongInitialMetronome(song, lastPractisedBpm);
      const current = engine.getSnapshot().settings;

      const keepSavedSignature =
        Boolean(options?.preserveMatchingSignature) &&
        Boolean(initial.timeSignature) &&
        initial.timeSignature!.beats === current.timeSignature.beats &&
        initial.timeSignature!.unit === current.timeSignature.unit;

      const applySignature = Boolean(initial.timeSignature) && !keepSavedSignature;

      if (initial.bpm !== undefined) {
        engine.setBpm(initial.bpm);
      }
      if (applySignature && initial.timeSignature) {
        const accents = defaultAccentsForBeats(initial.timeSignature.beats);
        engine.setTimeSignature(initial.timeSignature, 'bottom', accents);
      }
    },
    [engine]
  );

  const handleChangeBpm = useCallback(
    (nextBpm: number) => {
      engine.setBpm(nextBpm);
    },
    [engine]
  );

  const handleStepBpm = useCallback(
    (delta: number) => {
      engine.stepBpm(delta);
    },
    [engine]
  );

  const handleToggleMetronome = useCallback(() => {
    const snap = engine.getSnapshot();
    if (snap.running) {
      engine.stop();
    } else {
      const startBpm = snap.settings.speedTrainer.enabled
        ? clampBpm(snap.settings.speedTrainer.startBpm)
        : snap.settings.bpm;
      onBeforeMetronomeStartRef.current(startBpm);
      void engine.start();
    }
  }, [engine]);

  const handleTapTempo = useCallback(() => {
    const tappedBpm = tapTrackerRef.current.tap(performance.now());
    if (tappedBpm !== null) {
      engine.setBpm(tappedBpm);
    }
  }, [engine]);

  const handleChangeTimeSignature = useCallback(
    (ts: TimeSignature, beatUnit: MetronomeBeatUnit, accents: BeatAccent[]) => {
      const normUnit = normalizeBeatUnit(ts, beatUnit);
      const beats = getEffectiveBeatsPerBar(ts, normUnit);
      const normAccents = normalizeAccents(beats, accents);
      engine.setTimeSignature(ts, normUnit, normAccents);
    },
    [engine]
  );

  const handleChangeAccents = useCallback(
    (accents: BeatAccent[]) => {
      engine.updateOptions({ accents });
    },
    [engine]
  );

  const handleChangeSubdivision = useCallback(
    (subdivision: MetronomeSubdivision) => {
      engine.updateOptions({ subdivision });
    },
    [engine]
  );

  const handleChangeCountIn = useCallback(
    (countInBars: number) => {
      engine.updateOptions({ countInBars });
    },
    [engine]
  );

  const handleChangeSpeedTrainer = useCallback(
    (patch: Partial<MetronomeConfig['speedTrainer']>) => {
      const current = engine.getSnapshot().settings;
      const nextTrainer =
        patch.enabled === true && !current.speedTrainer.enabled
          ? { ...switchOnSpeedTrainer(current.speedTrainer, current.bpm), ...patch, enabled: true }
          : { ...current.speedTrainer, ...patch };
      engine.updateOptions({ speedTrainer: nextTrainer });
    },
    [engine]
  );

  const handleChangeMutedBars = useCallback(
    (patch: Partial<MetronomeConfig['mutedBars']>) => {
      const current = engine.getSnapshot().settings;
      engine.updateOptions({ mutedBars: { ...current.mutedBars, ...patch } });
    },
    [engine]
  );

  const handleChangeClickSound = useCallback(
    (clickSound: ClickSoundId) => {
      engine.updateOptions({ clickSound });
    },
    [engine]
  );

  const handleChangeAccentSound = useCallback(
    (accentSound: AccentSoundId) => {
      engine.updateOptions({ accentSound });
    },
    [engine]
  );

  const handleChangeVolume = useCallback(
    (nextVolume: number) => {
      const clamped = Math.max(0, Math.min(1, nextVolume));
      setVolume(clamped);
      engine.setVolume(clamped);
      if (volumeSaveTimerRef.current !== null) {
        window.clearTimeout(volumeSaveTimerRef.current);
      }
      volumeSaveTimerRef.current = window.setTimeout(() => {
        volumeSaveTimerRef.current = null;
        void window.guitarToolbox.setVolume(clamped).catch(() => {});
      }, 150);
    },
    [engine]
  );

  const handleLoadPreset = useCallback(
    (preset: MetronomePreset) => {
      engine.applyConfig({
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
      });
    },
    [engine]
  );

  const handleSavePreset = useCallback(
    async (name: string, existingId?: string) => {
      const current = engine.getSnapshot().settings;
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
    [engine, libraryRef, setLibrary]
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
    getActiveBpm,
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
