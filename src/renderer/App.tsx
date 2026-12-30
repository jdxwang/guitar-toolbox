import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { formatUserError } from '../core/errorFormat';
import type {
  CreateSongInput,
  LibraryState,
  OpenLibraryResult,
  PendingPracticeStatus,
  SaveCustomTuningInput,
  SavePracticeRecordInput,
  SavePracticeRecordsResult,
  UpdatePracticeRecordInput,
  UpdateSongInput,
} from '../core/ipc';
import {
  clampBpm,
  createDefaultMetronomeConfig,
  defaultAccentsForBeats,
  getEffectiveBeatsPerBar,
  normalizeAccents,
  normalizeBeatUnit,
  resolveSongInitialMetronome,
  switchOnSpeedTrainer,
  TapTempoTracker,
  type AccentSoundId,
  type BeatAccent,
  type ClickSoundId,
  type MetronomeBeatUnit,
  type MetronomeConfig,
  type MetronomeSubdivision,
} from '../core/metronome';
import { SIDEBAR_DEFAULT_WIDTH } from '../core/constants';
import type { TuningDefinition } from '../core/musicTheory';
import { docPageToSongPage } from '../core/pdfReader';
import {
  extractDraftsFromRecovery,
  formatDisplayDate,
  formatDuration,
  formatReadableDuration,
  PracticeTimerEngine,
  type FinalizedDraft,
  type PracticeActivity,
  type RecoverySnapshot,
  type TimerStatus,
} from '../core/practiceTracker';
import { buildLastPractisedBySongId } from '../core/progress';
import type {
  DocumentRecord,
  LibraryLock,
  LibraryRef,
  MetronomePreset,
  PracticeRecord,
  SongRecord,
  TimeSignature,
} from '../core/schemas';
import { filterAndSortSongs, type SongSortBy } from '../core/songFilter';
import {
  FretboardDrawer,
  type FretboardExploreState,
} from './components/FretboardDrawer';
import { ActionMenu, openActionMenuOnRightClick } from './components/ActionMenu';
import { MetronomeBar } from './components/MetronomeBar';
import {
  MetronomePopover,
  type MetronomePopoverHandle,
} from './components/MetronomePopover';
import { Modal } from './components/Modal';
import { PdfReader } from './components/PdfReader';
import { PracticeHistoryModal } from './components/PracticeHistoryModal';
import { PracticeSaveModal } from './components/PracticeSaveModal';
import { SidebarResizer } from './components/SidebarResizer';
import { SongEditorModal } from './components/SongEditorModal';
import { isTextEntryTarget } from './lib/keyboard';
import { MetronomeAudioEngine, type VisualBeatState } from './lib/metronomeAudio';

function toLibraryRef(library: LibraryState): LibraryRef {
  return { libraryId: library.meta.libraryId, libraryPath: library.libraryPath };
}

/** One line with every detail that can be edited in History. */
function describePracticeRecord(record: PracticeRecord, songs: SongRecord[]): string {
  const { activity, bestTempos } = record;
  let name: string;
  if (activity.type === 'song') {
    const song = songs.find((s) => s.id === activity.songId);
    const section = song?.sections.find((s) => s.id === activity.sectionId);
    name = [song?.title ?? 'Unknown song', section?.name].filter(Boolean).join(' – ');
  } else {
    name = activity.name;
  }
  if (record.deleted) return `Deletion of ${name}, ${formatDisplayDate(record.localDate)}`;
  return [
    `${name}, ${formatDisplayDate(record.localDate)}`,
    formatReadableDuration(record.activeSeconds),
    bestTempos.perfect !== null && `Perfect ${bestTempos.perfect} BPM`,
    bestTempos.clean !== null && `Clean ${bestTempos.clean} BPM`,
    bestTempos.sloppy !== null && `Sloppy ${bestTempos.sloppy} BPM`,
    record.comment,
  ]
    .filter(Boolean)
    .join(' · ');
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [initializing, setInitializing] = useState(true);
  const [library, setLibrary] = useState<LibraryState | null>(null);
  const [manualPath, setManualPath] = useState('');
  const [openError, setOpenError] = useState<string | null>(null);
  const [missingLibrary, setMissingLibrary] = useState<{
    libraryPath: string;
    reason: string;
  } | null>(null);

  // Modals / prompts
  const [lockPrompt, setLockPrompt] = useState<{ libraryPath: string; lock: LibraryLock } | null>(
    null
  );
  const [newerSchemaPrompt, setNewerSchemaPrompt] = useState<{
    libraryPath: string;
    foundVersion: number;
  } | null>(null);
  const [duplicateDocPrompt, setDuplicateDocPrompt] = useState<DocumentRecord | null>(null);
  const [deleteConfirmSong, setDeleteConfirmSong] = useState<SongRecord | null>(null);
  const [deleteTuningPrompt, setDeleteTuningPrompt] = useState<{
    tuning: TuningDefinition;
    usingSongs: SongRecord[];
  } | null>(null);
  const [deleteConfirmPreset, setDeleteConfirmPreset] = useState<MetronomePreset | null>(null);
  const [switchLibraryPrompt, setSwitchLibraryPrompt] = useState(false);
  const [pendingSwitchAfterSave, setPendingSwitchAfterSave] = useState(false);
  const [editorState, setEditorState] = useState<
    // lastAdded: saved with Save & Add Another, and opened once the editor closes
    | { mode: 'create'; initialDocumentId?: string; lastAdded?: SongRecord }
    | { mode: 'edit'; song: SongRecord }
    | null
  >(null);
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const importInFlightRef = useRef(false);
  // The latest values, for code that continues after waiting on the main process
  const libraryRef = useRef(library);
  const editorStateRef = useRef(editorState);
  const bottomMenuBtnRef = useRef<HTMLButtonElement>(null);
  const historyBtnRef = useRef<HTMLButtonElement>(null);
  const deleteSongCancelRef = useRef<HTMLButtonElement>(null);
  const deleteTuningCancelRef = useRef<HTMLButtonElement>(null);
  const deletePresetCancelRef = useRef<HTMLButtonElement>(null);
  const switchLibraryCancelRef = useRef<HTMLButtonElement>(null);
  const recoverSessionBtnRef = useRef<HTMLButtonElement>(null);
  const cancelDiscardRecoveryRef = useRef<HTMLButtonElement>(null);
  const discardConflictsCancelRef = useRef<HTMLButtonElement>(null);

  // UI state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const libraryButtonRef = useRef<HTMLButtonElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SongSortBy>('title');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<string>('');
  const readerJumpRef = useRef<((songPage: number) => void) | null>(null);
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [damagedExpanded, setDamagedExpanded] = useState(false);
  const [backupWarningExpanded, setBackupWarningExpanded] = useState(false);
  const [confirmResetSettings, setConfirmResetSettings] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Metronome state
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
  const metronomePopoverRef = useRef<MetronomePopoverHandle | null>(null);
  const metronomeSettingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const [volume, setVolume] = useState(0.8);
  const engineRef = useRef<MetronomeAudioEngine | null>(null);
  const tapTrackerRef = useRef<TapTempoTracker>(new TapTempoTracker());
  const volumeSaveTimerRef = useRef<number | null>(null);

  // Practice timer, recovery, pending queue, and history state
  const timerEngineRef = useRef<PracticeTimerEngine>(new PracticeTimerEngine());
  const [timerStatus, setTimerStatus] = useState<TimerStatus>('idle');
  const [timerDisplaySeconds, setTimerDisplaySeconds] = useState(0);
  const [startTimerWithMetronome, setStartTimerWithMetronome] = useState(false);
  const [savePanelDrafts, setSavePanelDrafts] = useState<{
    drafts: FinalizedDraft[];
    isRecovery: boolean;
  } | null>(null);
  const [recoveryPrompt, setRecoveryPrompt] = useState<RecoverySnapshot | null>(null);
  const [confirmDiscardRecovery, setConfirmDiscardRecovery] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pendingPracticeCount, setPendingPracticeCount] = useState(0);
  const [pendingPracticeError, setPendingPracticeError] = useState<string | null>(null);
  const [practiceConflicts, setPracticeConflicts] = useState<PracticeRecord[]>([]);
  const [discardConflictsPrompt, setDiscardConflictsPrompt] = useState<PracticeRecord[] | null>(
    null
  );
  const metronomeRunningRef = useRef(false);
  const metronomeBpmRef = useRef(metronomeConfig.bpm);

  // Fretboard drawer & explore state (exploring never alters the song until Save to song)
  const [fretboardOpen, setFretboardOpen] = useState(false);
  const [fretboardExplore, setFretboardExplore] = useState<FretboardExploreState>({
    writtenTonic: 'E',
    scaleId: 'natural-minor',
    tuningId: 'standard',
    capo: 0,
  });

  useEffect(() => {
    libraryRef.current = library;
    editorStateRef.current = editorState;
  }, [library, editorState]);

  useEffect(() => {
    return window.guitarToolbox.onImportStarted(() => setImporting(true));
  }, []);

  useEffect(() => {
    if (recoveryPrompt && confirmDiscardRecovery) {
      cancelDiscardRecoveryRef.current?.focus();
    }
  }, [recoveryPrompt, confirmDiscardRecovery]);

  useEffect(() => {
    metronomeRunningRef.current = metronomeRunning;
  }, [metronomeRunning]);

  useEffect(() => {
    metronomeBpmRef.current = metronomeConfig.bpm;
  }, [metronomeConfig.bpm]);

  // Initialize Web Audio metronome engine once
  useEffect(() => {
    const engine = new MetronomeAudioEngine(createDefaultMetronomeConfig(), {
      onBeat: (beat) => {
        setVisualBeat(beat);
      },
      onRunningChange: (running, activeBpm) => {
        metronomeRunningRef.current = running;
        metronomeBpmRef.current = activeBpm;
        timerEngineRef.current.setMetronomeState(running, activeBpm, Date.now());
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

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    void window.guitarToolbox.isFullScreen().then(setIsFullScreen).catch(() => {});
    return window.guitarToolbox.onFullScreenChange(setIsFullScreen);
  }, []);

  useEffect(() => {
    return window.guitarToolbox.onLibraryStateChange((nextState) => {
      setLibrary(nextState);
    });
  }, []);

  const applyPendingStatus = useCallback((status: PendingPracticeStatus) => {
    setPendingPracticeCount(status.pendingCount);
    setPracticeConflicts(status.conflicts);
  }, []);

  const handleRetryPendingPractice = useCallback(async () => {
    const res = await window.guitarToolbox.flushPendingPractice();
    applyPendingStatus(res);
    setPendingPracticeError(res.errorMessage ?? null);
    if (res.flushedCount > 0 && res.practiceRecords) {
      setLibrary((prev) =>
        prev
          ? {
              ...prev,
              practiceRecords: res.practiceRecords ?? prev.practiceRecords,
              lastPractisedBpmBySongId:
                res.lastPractisedBpmBySongId ?? prev.lastPractisedBpmBySongId,
              songIdsWithHistory: res.songIdsWithHistory ?? prev.songIdsWithHistory,
            }
          : prev
      );
    }
  }, [applyPendingStatus]);

  const handleOpenResult = useCallback((result: OpenLibraryResult) => {
    setOpenError(null);
    setMissingLibrary(null);
    setLockPrompt(null);
    setNewerSchemaPrompt(null);
    setActionError(null);
    setConfirmResetSettings(false);
    setBackupWarningExpanded(false);

    if (result.status === 'opened') {
      setLibrary(result.state);
      setManualPath(result.state.libraryPath);
      setSelectedSongId((prev) =>
        prev && result.state.songs.some((s) => s.id === prev) ? prev : null
      );
      // While the timer is active, the snapshot is a copy of the session still in progress
      if (timerEngineRef.current.getStatus() === 'idle') {
        const openedRef = toLibraryRef(result.state);
        void window.guitarToolbox
          .loadRecoverySnapshot(openedRef)
          .then(async (snap) => {
            if (timerEngineRef.current.getStatus() !== 'idle') return;
            if (snap && extractDraftsFromRecovery(snap).length === 0) {
              setRecoveryPrompt(null);
              await window.guitarToolbox.clearRecoverySnapshot(openedRef);
              return;
            }
            setRecoveryPrompt(snap);
          })
          .catch(() => {});
      }
      void window.guitarToolbox
        .getPendingPracticeStatus()
        .then(async (status) => {
          applyPendingStatus(status);
          if (status.pendingCount > 0) await handleRetryPendingPractice();
        })
        .catch(() => {});
      return;
    }
    // With a library open, the welcome screen is hidden, so use the banner instead
    const isLibraryOpen = libraryRef.current !== null;
    const showOpenError = isLibraryOpen ? setActionError : setOpenError;
    if (result.status === 'not_found') {
      if (isLibraryOpen) {
        setActionError(`Could not reopen the library. ${result.reason}`);
        return;
      }
      setMissingLibrary({ libraryPath: result.libraryPath, reason: result.reason });
      return;
    }
    if (result.status === 'locked') {
      setLockPrompt({ libraryPath: result.libraryPath, lock: result.lock });
      return;
    }
    if (result.status === 'newer_schema') {
      setNewerSchemaPrompt({
        libraryPath: result.libraryPath,
        foundVersion: result.foundVersion,
      });
      return;
    }
    if (result.status === 'inside_git_repo') {
      showOpenError(
        'The chosen library folder is inside a Git repository. Choose a folder outside any Git repository so private PDFs and practice data are never committed.'
      );
      return;
    }
    showOpenError(result.message);
  }, [applyPendingStatus, handleRetryPendingPractice]);

  const openLibraryPath = useCallback(
    async (
      targetPath: string,
      options?: { force?: boolean; createIfMissing?: boolean }
    ) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      try {
        const result = await window.guitarToolbox.openLibrary(trimmed, options);
        handleOpenResult(result);
      } catch (err) {
        const message = formatUserError(err, 'Could not open the selected library folder.');
        setOpenError(message);
        setActionError(message);
      }
    },
    [handleOpenResult]
  );

  const openManualLibraryPath = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      try {
        const confirmed = await window.guitarToolbox.confirmLibraryFolder(trimmed);
        if (!confirmed) return;
        await openLibraryPath(trimmed, { createIfMissing: false });
      } catch (err) {
        setOpenError(formatUserError(err, 'Could not open the selected library folder.'));
      }
    },
    [openLibraryPath]
  );

  const createManualLibraryPath = useCallback(
    async (targetPath: string) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      try {
        const confirmed = await window.guitarToolbox.confirmCreateLibrary(trimmed);
        if (!confirmed) return;
        await openLibraryPath(trimmed, { createIfMissing: true });
      } catch (err) {
        setOpenError(formatUserError(err, 'Could not create a library in the selected folder.'));
      }
    },
    [openLibraryPath]
  );

  // Boot: load local config and reopen saved library if present (never auto-create if missing)
  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const cfg = await window.guitarToolbox.getAppConfig();
        if (!active) return;
        setTheme(cfg.theme);
        setVolume(cfg.volume);
        setStartTimerWithMetronome(cfg.startTimerWithMetronome);
        setSidebarWidth(cfg.sidebarWidth);
        if (cfg.libraryPath) {
          setManualPath(cfg.libraryPath);
          const result = await window.guitarToolbox.openLibrary(cfg.libraryPath, {
            createIfMissing: false,
          });
          if (!active) return;
          handleOpenResult(result);
        }
      } catch (err) {
        if (active) {
          setOpenError(err instanceof Error ? err.message : 'Failed to load configuration.');
        }
      } finally {
        if (active) setInitializing(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [handleOpenResult]);

  const getCurrentActivity = useCallback(
    (songId: string | null = selectedSongId, sectionId: string = selectedSectionId): PracticeActivity => {
      if (songId) {
        return {
          type: 'song',
          songId,
          sectionId: sectionId || null,
        };
      }
      return { type: 'exercise', name: 'General practice' };
    },
    [selectedSongId, selectedSectionId]
  );

  const persistRecoveryNow = useCallback((lib: LibraryState | null) => {
    if (!lib) return;
    const snap = timerEngineRef.current.exportRecoverySnapshot(toLibraryRef(lib), Date.now());
    if (snap) {
      void window.guitarToolbox.saveRecoverySnapshot(snap).catch(() => {});
    }
  }, []);

  const clearRecovery = useCallback(async (lib: LibraryState | null) => {
    if (!lib) return;
    await window.guitarToolbox.clearRecoverySnapshot(toLibraryRef(lib)).catch(() => {});
  }, []);

  const handleToggleTimer = useCallback(() => {
    if (!library || library.readOnlyReason) return;
    const timer = timerEngineRef.current;
    const now = Date.now();
    if (timer.getStatus() === 'running') {
      timer.pause(now);
      setTimerStatus('paused');
      setTimerDisplaySeconds(timer.getTotalActiveSeconds(now));
      persistRecoveryNow(library);
    } else {
      const bpm = metronomeRunningRef.current ? metronomeBpmRef.current : null;
      timer.start(getCurrentActivity(), now, bpm);
      setTimerStatus('running');
      setTimerDisplaySeconds(timer.getTotalActiveSeconds(now));
      persistRecoveryNow(library);
    }
  }, [library, getCurrentActivity, persistRecoveryNow]);

  const handleStopTimer = useCallback(() => {
    const timer = timerEngineRef.current;
    if (timer.getStatus() === 'idle') return;
    const drafts = timer.stop(Date.now());
    setTimerStatus('idle');
    setTimerDisplaySeconds(0);
    if (drafts.length > 0) {
      setSavePanelDrafts({ drafts, isRecovery: false });
    } else {
      void clearRecovery(library);
    }
  }, [library, clearRecovery]);

  const handleChangeBpm = useCallback((nextBpm: number) => {
    const clamped = clampBpm(nextBpm);
    engineRef.current?.setBpm(clamped);
    metronomeBpmRef.current = clamped;
    if (metronomeRunningRef.current) {
      timerEngineRef.current.setMetronomeState(true, clamped, Date.now());
    }
    setMetronomeConfig((prev) => ({ ...prev, bpm: clamped }));
  }, [setMetronomeConfig]);

  const handleToggleMetronome = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.isRunning()) {
      engine.stop();
    } else {
      if (
        startTimerWithMetronome &&
        library &&
        !library.readOnlyReason &&
        timerEngineRef.current.getStatus() === 'idle'
      ) {
        const now = Date.now();
        timerEngineRef.current.start(getCurrentActivity(), now, metronomeBpmRef.current);
        setTimerStatus('running');
        setTimerDisplaySeconds(0);
        persistRecoveryNow(library);
      }
      void engine.start();
    }
  }, [startTimerWithMetronome, library, getCurrentActivity, persistRecoveryNow]);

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

  const handleLoadPreset = useCallback((preset: MetronomePreset) => {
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
    setMetronomeConfig(nextConfig);
  }, [setMetronomeConfig]);

  const handleSavePreset = useCallback(async (name: string, existingId?: string) => {
    const current = metronomeConfigRef.current;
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
  }, []);

  const handleRenamePreset = useCallback(async (presetId: string, name: string) => {
    const updatedPresets = await window.guitarToolbox.renameMetronomePreset(presetId, name);
    setLibrary((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, metronomePresets: updatedPresets } } : prev
    );
  }, []);

  const handleDeletePreset = useCallback(async (presetId: string) => {
    const updatedPresets = await window.guitarToolbox.deleteMetronomePreset(presetId);
    setLibrary((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, metronomePresets: updatedPresets } } : prev
    );
  }, []);

  // Timer display ticker (250 ms) & 10-second local crash recovery
  useEffect(() => {
    if (timerStatus === 'idle' || !library) return;
    const displayInterval = window.setInterval(() => {
      if (timerEngineRef.current.getStatus() === 'running') {
        setTimerDisplaySeconds(timerEngineRef.current.getTotalActiveSeconds(Date.now()));
      }
    }, 250);
    const recoveryInterval = window.setInterval(() => {
      persistRecoveryNow(library);
    }, 10_000);
    return () => {
      window.clearInterval(displayInterval);
      window.clearInterval(recoveryInterval);
    };
  }, [timerStatus, library, persistRecoveryNow]);

  // Pause timer automatically when computer sleeps (never on mouse/keyboard inactivity)
  useEffect(() => {
    return window.guitarToolbox.onPowerSuspend((suspendMs) => {
      const timer = timerEngineRef.current;
      if (timer.getStatus() === 'running') {
        timer.pauseForSleep(suspendMs);
        setTimerStatus('paused');
        setTimerDisplaySeconds(timer.getTotalActiveSeconds(suspendMs));
        persistRecoveryNow(library);
      }
    });
  }, [library, persistRecoveryNow]);

  // Retry queued practice records every 5 seconds while disconnected (skip while read-only)
  useEffect(() => {
    if (pendingPracticeCount <= 0 || !library || library.readOnlyReason) return;
    const retryTimer = window.setInterval(() => {
      void handleRetryPendingPractice();
    }, 5000);
    return () => window.clearInterval(retryTimer);
  }, [pendingPracticeCount, library, handleRetryPendingPractice]);

  const applyPracticeSaveResult = useCallback(
    (res: SavePracticeRecordsResult) => {
      applyPendingStatus(res);
      setPendingPracticeError(res.status === 'queued' ? (res.errorMessage ?? 'Library folder unreachable.') : null);
      if (res.status === 'saved') {
        const songIds = new Set<string>();
        const lastBpmBySong: Record<string, number> = {};
        for (const rec of res.records) {
          if (rec.activity.type === 'song') {
            const sid = rec.activity.songId;
            songIds.add(sid);
            if (!(sid in lastBpmBySong)) {
              const lastSeg = rec.tempoSegments[rec.tempoSegments.length - 1];
              if (lastSeg) {
                lastBpmBySong[sid] = lastSeg.bpm;
              } else {
                const cands = [
                  rec.bestTempos.perfect,
                  rec.bestTempos.clean,
                  rec.bestTempos.sloppy,
                ].filter((v): v is number => typeof v === 'number');
                if (cands.length > 0) {
                  lastBpmBySong[sid] = Math.max(...cands);
                }
              }
            }
          }
        }
        setLibrary((prev) =>
          prev
            ? {
                ...prev,
                practiceRecords: res.records,
                songIdsWithHistory: Array.from(songIds),
                lastPractisedBpmBySongId: lastBpmBySong,
              }
            : prev
        );
      }
    },
    [applyPendingStatus]
  );

  const performSwitchLibrary = useCallback(async () => {
    if (timerEngineRef.current.getStatus() !== 'idle') {
      timerEngineRef.current.stop(Date.now());
    }
    setTimerStatus('idle');
    setTimerDisplaySeconds(0);
    setSavePanelDrafts(null);
    setRecoveryPrompt(null);
    setConfirmDiscardRecovery(false);
    setSwitchLibraryPrompt(false);
    setPendingSwitchAfterSave(false);
    setPendingPracticeCount(0);
    setPendingPracticeError(null);
    setPracticeConflicts([]);
    setImportNotice(null);
    await window.guitarToolbox.closeLibrary();
    setLibrary(null);
    setSelectedSongId(null);
    setSelectedSectionId('');
  }, []);

  const handleSaveSessionRecords = useCallback(
    async (inputs: SavePracticeRecordInput[]) => {
      const res = await window.guitarToolbox.savePracticeRecords(inputs);
      applyPracticeSaveResult(res);
      await clearRecovery(library);
      setSavePanelDrafts(null);
      if (pendingSwitchAfterSave) {
        await performSwitchLibrary();
      }
    },
    [applyPracticeSaveResult, clearRecovery, library, pendingSwitchAfterSave, performSwitchLibrary]
  );

  const handleDiscardSession = useCallback(() => {
    setSavePanelDrafts(null);
    void clearRecovery(library);
    if (pendingSwitchAfterSave) {
      void performSwitchLibrary();
    }
  }, [clearRecovery, library, pendingSwitchAfterSave, performSwitchLibrary]);

  const handleCreateManualRecord = useCallback(
    async (input: SavePracticeRecordInput) => {
      const res = await window.guitarToolbox.savePracticeRecords([input]);
      applyPracticeSaveResult(res);
    },
    [applyPracticeSaveResult]
  );

  const handleUpdatePracticeRecord = useCallback(
    async (input: UpdatePracticeRecordInput) => {
      const res = await window.guitarToolbox.updatePracticeRecord(input);
      applyPracticeSaveResult(res);
    },
    [applyPracticeSaveResult]
  );

  const handleDeletePracticeRecord = useCallback(
    async (recordId: string) => {
      const res = await window.guitarToolbox.deletePracticeRecord(recordId);
      applyPracticeSaveResult(res);
    },
    [applyPracticeSaveResult]
  );

  const handleToggleStartTimerWithMetronome = useCallback(async (enabled: boolean) => {
    setStartTimerWithMetronome(enabled);
    await window.guitarToolbox.setStartTimerWithMetronome(enabled).catch(() => {});
  }, []);

  const handleSaveCustomTuning = useCallback(async (input: SaveCustomTuningInput) => {
    const updatedTunings = await window.guitarToolbox.saveCustomTuning(input);
    const newest = updatedTunings[updatedTunings.length - 1];
    setLibrary((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, customTunings: updatedTunings } } : prev
    );
    if (newest) {
      setFretboardExplore((prev) => ({ ...prev, tuningId: newest.id }));
    }
  }, []);

  const handleDeleteCustomTuning = useCallback(async (tuningId: string) => {
    const updatedTunings = await window.guitarToolbox.deleteCustomTuning(tuningId);
    setLibrary((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, customTunings: updatedTunings } } : prev
    );
  }, []);

  const handleRequestDeleteCustomTuning = useCallback(
    (tuning: TuningDefinition) => {
      const usingSongs = (library?.songs ?? []).filter((s) => s.tuningId === tuning.id);
      setActionError(null);
      setDeleteTuningPrompt({ tuning, usingSongs });
    },
    [library]
  );

  const handleConfirmDeleteCustomTuning = useCallback(async () => {
    if (!deleteTuningPrompt) return;
    const { tuning } = deleteTuningPrompt;
    setActionError(null);
    try {
      await handleDeleteCustomTuning(tuning.id);
      setFretboardExplore((prev) =>
        prev.tuningId === tuning.id ? { ...prev, tuningId: 'standard' } : prev
      );
      setDeleteTuningPrompt(null);
    } catch (err) {
      setActionError(formatUserError(err, 'Could not delete custom tuning.'));
      setDeleteTuningPrompt(null);
    }
  }, [deleteTuningPrompt, handleDeleteCustomTuning]);

  const handleConfirmDeletePreset = useCallback(async () => {
    if (!deleteConfirmPreset) return;
    const preset = deleteConfirmPreset;
    setActionError(null);
    try {
      await handleDeletePreset(preset.id);
      setDeleteConfirmPreset(null);
    } catch (err) {
      setActionError(formatUserError(err, 'Could not delete preset.'));
      setDeleteConfirmPreset(null);
    }
  }, [deleteConfirmPreset, handleDeletePreset]);

  const handleConfirmDiscardConflicts = async () => {
    if (!discardConflictsPrompt) return;
    const versions = discardConflictsPrompt.map(({ id, revision }) => ({ id, revision }));
    setActionError(null);
    try {
      applyPendingStatus(await window.guitarToolbox.discardPracticeConflicts(versions));
    } catch (err) {
      setActionError(formatUserError(err, 'Could not discard the unsaved practice.'));
    } finally {
      setDiscardConflictsPrompt(null);
    }
  };

  const renderConflictList = (records: PracticeRecord[]) => (
    <ul className="banner-list">
      {records.map((rec) => (
        <li key={`${rec.id}::${rec.revision}`}>{describePracticeRecord(rec, library?.songs ?? [])}</li>
      ))}
    </ul>
  );

  const isReadOnly = Boolean(library?.readOnlyReason);
  const hasModalOpen = Boolean(
    editorState ||
      lockPrompt ||
      newerSchemaPrompt ||
      duplicateDocPrompt ||
      deleteConfirmSong ||
      deleteTuningPrompt ||
      deleteConfirmPreset ||
      discardConflictsPrompt ||
      switchLibraryPrompt ||
      savePanelDrafts ||
      recoveryPrompt ||
      historyOpen
  );

  // Keyboard shortcuts: L library, F fretboard, T timer, Space metronome, Up/Down BPM (±1 / Shift ±5)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTextEntryTarget(e.target)) return;
      if (hasModalOpen || document.querySelector('dialog[open], :popover-open')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        setSidebarOpen((open) => !open);
        return;
      }
      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        setFretboardOpen((open) => !open);
        return;
      }
      if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        handleToggleTimer();
        return;
      }
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        handleToggleMetronome();
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const delta = (e.shiftKey ? 5 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
        setMetronomeConfig((prev) => {
          const nextBpm = clampBpm(prev.bpm + delta);
          engineRef.current?.setBpm(nextBpm);
          metronomeBpmRef.current = nextBpm;
          if (metronomeRunningRef.current) {
            timerEngineRef.current.setMetronomeState(true, nextBpm, Date.now());
          }
          return { ...prev, bpm: nextBpm };
        });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [hasModalOpen, handleToggleTimer, handleToggleMetronome, setMetronomeConfig]);

  const lastPractisedBySongId = useMemo(() => {
    if (!library) return {};
    return buildLastPractisedBySongId(library.practiceRecords);
  }, [library]);

  const visibleSongs = useMemo(() => {
    if (!library) return [];
    return filterAndSortSongs(library.songs, {
      query: searchQuery,
      includeArchived,
      sortBy,
      lastPractisedBySongId,
    });
  }, [library, searchQuery, includeArchived, sortBy, lastPractisedBySongId]);

  const selectedSong = useMemo(() => {
    if (!library || !selectedSongId) return null;
    return library.songs.find((s) => s.id === selectedSongId) ?? null;
  }, [library, selectedSongId]);

  const applySongToFretboard = useCallback((song: SongRecord) => {
    setFretboardExplore({
      writtenTonic: song.key?.tonic ?? 'E',
      scaleId: song.key?.scaleId ?? 'natural-minor',
      tuningId: song.tuningId ?? 'standard',
      capo: song.capo ?? 0,
    });
  }, []);

  const handleSaveFretboardToSong = useCallback(
    async (state: FretboardExploreState) => {
      if (!selectedSong) return;
      const updated = await window.guitarToolbox.updateSong({
        id: selectedSong.id,
        title: selectedSong.title,
        artist: selectedSong.artist,
        attachments: selectedSong.attachments,
        key: { tonic: state.writtenTonic, scaleId: state.scaleId },
        tuningId: state.tuningId,
        capo: state.capo,
        targetBpm: selectedSong.targetBpm ?? null,
        timeSignature: selectedSong.timeSignature ?? null,
        sections: selectedSong.sections,
        notes: selectedSong.notes,
        archived: selectedSong.archived,
      });
      setLibrary((prev) =>
        prev
          ? { ...prev, songs: prev.songs.map((s) => (s.id === updated.id ? updated : s)) }
          : prev
      );
    },
    [selectedSong]
  );

  const applySongToMetronome = useCallback(
    (song: SongRecord, lib: LibraryState | null) => {
      const lastPractisedBpm = lib?.lastPractisedBpmBySongId[song.id] ?? null;
      const initial = resolveSongInitialMetronome(song, lastPractisedBpm);

      if (initial.bpm !== undefined) {
        engineRef.current?.setBpm(initial.bpm);
      }
      if (initial.timeSignature) {
        const accents = defaultAccentsForBeats(initial.timeSignature.beats);
        engineRef.current?.setTimeSignature(initial.timeSignature, 'bottom', accents);
      }
      if (initial.bpm !== undefined || initial.timeSignature) {
        setMetronomeConfig((prev) => ({
          ...prev,
          bpm: initial.bpm ?? prev.bpm,
          timeSignature: initial.timeSignature ?? prev.timeSignature,
          beatUnit: initial.timeSignature ? 'bottom' : prev.beatUnit,
          accents: initial.timeSignature
            ? defaultAccentsForBeats(initial.timeSignature.beats)
            : prev.accents,
        }));
      }
    },
    [setMetronomeConfig]
  );

  /** Opens a song and counts practice towards it from now on. */
  const selectSong = useCallback(
    (song: SongRecord) => {
      setSelectedSongId(song.id);
      setSelectedSectionId('');
      applySongToMetronome(song, library);
      applySongToFretboard(song);
      if (timerEngineRef.current.getStatus() !== 'idle') {
        timerEngineRef.current.switchActivity(
          { type: 'song', songId: song.id, sectionId: null },
          Date.now()
        );
        persistRecoveryNow(library);
      }
    },
    [library, applySongToMetronome, applySongToFretboard, persistRecoveryNow]
  );

  const selectedDocument = useMemo(() => {
    if (!library || !selectedSong) return null;
    const docId = selectedSong.attachments[0]?.documentId;
    return library.documents.find((d) => d.id === docId) ?? null;
  }, [library, selectedSong]);

  const handleChooseFolder = async () => {
    try {
      const folder = await window.guitarToolbox.chooseLibraryFolder();
      if (folder) {
        setManualPath(folder);
        await openLibraryPath(folder, { createIfMissing: false });
      }
    } catch (err) {
      setOpenError(formatUserError(err, 'Could not open library folder.'));
    }
  };

  const handleChooseCreateFolder = async () => {
    try {
      const folder = await window.guitarToolbox.chooseCreateLibraryFolder();
      if (folder) {
        setManualPath(folder);
        await openLibraryPath(folder, { createIfMissing: true });
      }
    } catch (err) {
      setOpenError(formatUserError(err, 'Could not create library folder.'));
    }
  };

  const handleReopenLibrary = async () => {
    setActionError(null);
    try {
      const result = await window.guitarToolbox.reloadLibrary();
      handleOpenResult(result);
    } catch (err) {
      setActionError(formatUserError(err, 'Could not reopen library.'));
    }
  };

  const handleSwitchLibrary = async () => {
    if (timerEngineRef.current.getStatus() !== 'idle') {
      setSwitchLibraryPrompt(true);
      return;
    }
    if (savePanelDrafts) {
      setPendingSwitchAfterSave(true);
      return;
    }
    await performSwitchLibrary();
  };

  const handleRetryLoadSettings = async () => {
    setActionError(null);
    try {
      const nextState = await window.guitarToolbox.retryLoadSettings();
      setLibrary(nextState);
      setConfirmResetSettings(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not reload settings.json.');
    }
  };

  const handleResetSettings = async () => {
    setActionError(null);
    try {
      const { state: nextState } = await window.guitarToolbox.resetSettings();
      setLibrary(nextState);
      setConfirmResetSettings(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not reset settings.json.');
    }
  };

  const handleToggleTheme = async () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    await window.guitarToolbox.setTheme(next);
  };

  /** Opens the song editor without a message left over from an earlier import. */
  const openEditor = (next: NonNullable<typeof editorState>) => {
    setImportNotice(null);
    setEditorState(next);
  };

  const handleAddSongFromExistingPdf = () => {
    openEditor({ mode: 'create' });
  };

  const handleImportPdf = async () => {
    if (importInFlightRef.current) return;
    importInFlightRef.current = true;
    const libraryId = library?.meta.libraryId;
    setActionError(null);
    setImportNotice(null);
    try {
      const result = await window.guitarToolbox.pickAndImportPdf();
      if (result.status === 'cancelled') return;
      // The import belongs to a library that is no longer open
      if (libraryRef.current?.meta.libraryId !== libraryId) return;
      // Leave an open editor alone, as it may have unsaved changes
      const isEditorOpen = editorStateRef.current !== null;
      if (result.status === 'error') {
        setActionError(result.message);
        return;
      }
      if (result.status === 'duplicate') {
        if (isEditorOpen) {
          setImportNotice(
            `${result.existingDocument.originalFileName} is already in this library and ready to use.`
          );
        } else {
          setDuplicateDocPrompt(result.existingDocument);
        }
        return;
      }
      // Refresh local library state with the new document
      setLibrary((prev) =>
        prev ? { ...prev, documents: [...prev.documents, result.document] } : prev
      );
      if (isEditorOpen) {
        setImportNotice(
          `${result.document.originalFileName} has been imported and is ready to use.`
        );
      } else {
        openEditor({ mode: 'create', initialDocumentId: result.document.id });
      }
    } catch (err) {
      setActionError(formatUserError(err, 'Could not import PDF.'));
    } finally {
      importInFlightRef.current = false;
      setImporting(false);
    }
  };

  const handleSaveCreateSong = async (input: CreateSongInput, addAnother: boolean) => {
    const created = await window.guitarToolbox.createSong(input);
    setLibrary((prev) => (prev ? { ...prev, songs: [...prev.songs, created] } : prev));
    if (addAnother) {
      // Switching the timer now would count the time spent on the next form towards this song
      setEditorState((prev) => (prev?.mode === 'create' ? { ...prev, lastAdded: created } : prev));
      return;
    }
    selectSong(created);
    setEditorState(null);
  };

  const handleCloseEditor = () => {
    if (editorState?.mode === 'create' && editorState.lastAdded) selectSong(editorState.lastAdded);
    setEditorState(null);
  };

  const handleSaveEditSong = async (input: UpdateSongInput) => {
    const updated = await window.guitarToolbox.updateSong(input);
    setLibrary((prev) =>
      prev
        ? { ...prev, songs: prev.songs.map((s) => (s.id === updated.id ? updated : s)) }
        : prev
    );
    if (selectedSongId === updated.id) {
      applySongToFretboard(updated);
      if (selectedSectionId && !updated.sections.some((s) => s.id === selectedSectionId)) {
        setSelectedSectionId('');
        if (timerEngineRef.current.getStatus() !== 'idle') {
          timerEngineRef.current.switchActivity(
            { type: 'song', songId: updated.id, sectionId: null },
            Date.now()
          );
          persistRecoveryNow(library);
        }
      }
    }
    setEditorState(null);
  };

  const handleToggleArchive = async (song: SongRecord) => {
    setActionError(null);
    try {
      const updated = await window.guitarToolbox.setSongArchived(song.id, !song.archived);
      setLibrary((prev) =>
        prev
          ? { ...prev, songs: prev.songs.map((s) => (s.id === updated.id ? updated : s)) }
          : prev
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update archive status.');
    }
  };

  const handleRequestDelete = (song: SongRecord) => {
    // Unsaved practice time would be left pointing at a song that no longer exists
    const timer = timerEngineRef.current;
    const isInSession = [
      timer.getCurrentDraft(),
      ...timer.getCompletedDrafts(),
      ...(savePanelDrafts?.drafts ?? []),
      recoveryPrompt?.currentDraft,
      ...(recoveryPrompt?.completedDrafts ?? []),
    ].some((draft) => draft?.activity.type === 'song' && draft.activity.songId === song.id);
    if (isInSession) {
      setActionError(
        'Save or discard the unsaved practice session before deleting this song.'
      );
      return;
    }
    setActionError(null);
    setDeleteConfirmSong(song);
  };

  const handleConfirmDelete = async () => {
    if (!deleteConfirmSong) return;
    setActionError(null);
    try {
      await window.guitarToolbox.deleteSong(deleteConfirmSong.id);
      const deletedId = deleteConfirmSong.id;
      setLibrary((prev) =>
        prev ? { ...prev, songs: prev.songs.filter((s) => s.id !== deletedId) } : prev
      );
      if (selectedSongId === deletedId) {
        setSelectedSongId(null);
        setSelectedSectionId('');
      }
      setDeleteConfirmSong(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete song.');
      setDeleteConfirmSong(null);
    }
  };

  const closeMetronomePopoverAndReturnFocus = useCallback(() => {
    setMetronomePanelOpen(false);
    metronomeSettingsBtnRef.current?.focus();
  }, []);

  const handleToggleMetronomeSettings = useCallback(() => {
    setMetronomePanelOpen((open) => {
      if (open) {
        metronomeSettingsBtnRef.current?.focus();
        return false;
      }
      return true;
    });
  }, []);

  // Outside click and Escape handling for the metronome popover
  useEffect(() => {
    if (!metronomePanelOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      if (hasModalOpen) return;
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (metronomePopoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.metronome-bar')) return;

      const handle = metronomePopoverRef.current;
      if (!handle) {
        setMetronomePanelOpen(false);
        return;
      }
      void handle.commitPendingAndCanClose().then((canClose) => {
        if (canClose) {
          setMetronomePanelOpen(false);
        }
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented) return;
      if (hasModalOpen) return;
      if (document.querySelector(':popover-open')) return;
      if (document.activeElement instanceof Element && document.activeElement.closest('.metronome-bpm-input')) {
        return;
      }
      e.preventDefault();
      if (metronomePopoverRef.current?.cancelNamingIfActive()) {
        return;
      }
      closeMetronomePopoverAndReturnFocus();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [metronomePanelOpen, hasModalOpen, closeMetronomePopoverAndReturnFocus]);

  const handleToggleFullScreen = () => {
    void window.guitarToolbox.setFullScreen(!isFullScreen).then(setIsFullScreen);
  };

  const handleRegisterJump = useCallback((fn: ((songPage: number) => void) | null) => {
    readerJumpRef.current = fn;
  }, []);

  const handleSelectSection = (sectionId: string) => {
    setSelectedSectionId(sectionId);
    if (selectedSong && timerEngineRef.current.getStatus() !== 'idle') {
      timerEngineRef.current.switchActivity(
        { type: 'song', songId: selectedSong.id, sectionId: sectionId || null },
        Date.now()
      );
      persistRecoveryNow(library);
    }
    if (!selectedSong || !sectionId) return;
    const sec = selectedSong.sections.find((s) => s.id === sectionId);
    const att = selectedSong.attachments[0];
    if (sec && sec.page != null && att) {
      const songPage = docPageToSongPage(sec.page, att.startPage, att.endPage);
      readerJumpRef.current?.(songPage);
    }
  };

  const handleLibraryButtonClick = () => {
    // The button moves when the library opens or closes, so render first, then keep focus on it
    flushSync(() => setSidebarOpen((open) => !open));
    libraryButtonRef.current?.focus();
  };

  const unreadableFolders = (library?.damagedFiles ?? [])
    .filter((df) => df.isFolder)
    .map((df) => df.relativePath);

  // Shown in one place at a time: sidebar header, reader toolbar, or top left of the main area
  const libraryButtonLabel = sidebarOpen ? 'Hide library' : 'Show library';
  const libraryButton = (
    <button
      ref={libraryButtonRef}
      type="button"
      className="btn btn-sm btn-library"
      aria-label={libraryButtonLabel}
      aria-expanded={sidebarOpen}
      title={`${libraryButtonLabel} (L)`}
      onClick={handleLibraryButtonClick}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" aria-hidden>
        <rect x="2" y="3" width="14" height="12" rx="2.5" strokeWidth="1.5" />
        <path d="M7 3v12" strokeWidth="1.5" />
      </svg>
    </button>
  );

  const addSongIcon = (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" aria-hidden>
      <path d="M7 2.5v9M2.5 7h9" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );

  return (
    <div className="app-shell">
      <div className="app-workspace">
        {library && sidebarOpen && (
          <aside className="sidebar" aria-label="Library" style={{ width: sidebarWidth }}>
            <div className="sidebar-header">
              <div className="sidebar-title-row">
                {libraryButton}
                <h2 className="sidebar-title">Library ({library.songs.length})</h2>
                {library.documents.length === 0 ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary btn-add-song"
                    aria-label="Add song"
                    title={importing ? 'Importing PDF…' : 'Add song'}
                    disabled={isReadOnly}
                    aria-disabled={importing}
                    onClick={() => void handleImportPdf()}
                  >
                    {addSongIcon}
                  </button>
                ) : (
                  <ActionMenu
                    label="Add song"
                    className="btn btn-sm btn-primary btn-add-song"
                    disabled={isReadOnly}
                    items={[
                      {
                        label: 'Import PDF',
                        disabled: isReadOnly || importing,
                        onSelect: () => void handleImportPdf(),
                      },
                      {
                        label: 'Add Song from Existing PDF',
                        disabled: isReadOnly,
                        onSelect: handleAddSongFromExistingPdf,
                      },
                    ]}
                  >
                    {addSongIcon}
                  </ActionMenu>
                )}
              </div>

              <div className="sidebar-controls">
                <input
                  type="search"
                  className="input"
                  aria-label="Search songs"
                  placeholder="Search by title or artist…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <div className="sidebar-sort-row">
                  <label className="inline-row-sm">
                    Sort:
                    <select
                      className="select select-inline"
                      aria-label="Sort songs"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SongSortBy)}
                    >
                      <option value="title">Title</option>
                      <option value="artist">Artist</option>
                      <option value="lastPractised">Last practised</option>
                    </select>
                  </label>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={includeArchived}
                      onChange={(e) => setIncludeArchived(e.target.checked)}
                    />
                    Archived
                  </label>
                </div>
              </div>
            </div>

            <div className="song-list" data-testid="song-list">
              {visibleSongs.length === 0 ? (
                <div className="muted text-sm empty-state">
                  {library.songs.length === 0
                    ? 'No songs yet. Import a PDF to get started.'
                    : 'No songs match your filter.'}
                </div>
              ) : (
                visibleSongs.map((song) => {
                  const att = song.attachments[0];
                  const pageCount = att ? att.endPage - att.startPage + 1 : 0;
                  const titleId = `song-title-${song.id}`;
                  const hasHistory = library.songIdsWithHistory.includes(song.id);
                  return (
                    <div
                      key={song.id}
                      className={`song-row ${selectedSongId === song.id ? 'selected' : ''}`}
                      onContextMenu={openActionMenuOnRightClick}
                    >
                      <button
                        type="button"
                        className="song-item"
                        onClick={() => selectSong(song)}
                      >
                        <div className="song-item-title-row">
                          <span id={titleId} className="song-item-title">{song.title}</span>
                          {song.archived && <span className="badge badge-archived">Archived</span>}
                        </div>
                        <span className="song-item-meta">
                          {song.artist ? `${song.artist} · ` : ''}
                          {att ? `pp. ${att.startPage}–${att.endPage} (${pageCount}p)` : ''}
                        </span>
                      </button>
                      <ActionMenu
                        label="Song actions"
                        describedBy={titleId}
                        className="btn btn-sm btn-song-actions"
                        items={[
                          {
                            label: 'Edit',
                            disabled: isReadOnly,
                            onSelect: () => openEditor({ mode: 'edit', song }),
                          },
                          {
                            label: song.archived ? 'Unarchive' : 'Archive',
                            disabled: isReadOnly,
                            onSelect: () => void handleToggleArchive(song),
                          },
                          {
                            label: 'Delete',
                            danger: true,
                            disabled: isReadOnly || hasHistory,
                            title: hasHistory
                              ? 'Songs with practice history cannot be permanently deleted; archive instead.'
                              : 'Permanently delete this song',
                            onSelect: () => handleRequestDelete(song),
                          },
                        ]}
                      >
                        ⋯
                      </ActionMenu>
                    </div>
                  );
                })
              )}
            </div>
            <SidebarResizer
              width={sidebarWidth}
              onChange={setSidebarWidth}
              onSave={(width) => void window.guitarToolbox.setSidebarWidth(width).catch(() => {})}
            />
          </aside>
        )}

        <main className="main-pane">
          {library && library.readOnlyReason && (
            <div className="banner" role="alert" data-testid="read-only-banner">
              <div className="banner-header">
                <span>
                  <strong>Read-only mode:</strong> {library.readOnlyReason}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleReopenLibrary()}
                >
                  Reopen Library
                </button>
              </div>
            </div>
          )}

          {library && library.settingsError && (
            <div className="banner" role="alert" data-testid="settings-error-banner">
              <div className="banner-header">
                <span>
                  <strong>Settings could not be loaded:</strong> {library.settingsError}. Saving
                  presets and custom tunings is disabled to protect your existing{' '}
                  <code>settings.json</code>.
                </span>
                <div className="row-sm">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleRetryLoadSettings()}
                  >
                    Retry
                  </button>
                  {!isReadOnly &&
                    (confirmResetSettings ? (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => void handleResetSettings()}
                        >
                          Backup &amp; Reset Settings
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setConfirmResetSettings(false)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setConfirmResetSettings(true)}
                      >
                        Reset Settings
                      </button>
                    ))}
                </div>
              </div>
            </div>
          )}

          {library && library.backupWarning && (
            <div className="banner" role="alert" data-testid="backup-warning-banner">
              <div className="banner-header">
                <span>
                  <strong>Backup warning:</strong> {library.backupWarning.message}
                </span>
                {library.backupWarning.issues.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setBackupWarningExpanded((v) => !v)}
                  >
                    {backupWarningExpanded ? 'Hide details' : 'Show details'}
                  </button>
                )}
              </div>
              {backupWarningExpanded && library.backupWarning.issues.length > 0 && (
                <ul className="banner-list">
                  {library.backupWarning.issues.map((issue) => (
                    <li key={issue.relativePath}>
                      <code>{issue.relativePath}</code>: {issue.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {library && pendingPracticeCount > 0 && (
            <div className="banner" role="alert" data-testid="pending-practice-banner">
              <div className="banner-header">
                <span>
                  <strong>
                    {pendingPracticeCount}{' '}
                    {pendingPracticeCount === 1
                      ? 'practice record is'
                      : 'practice records are'}{' '}
                    waiting to save
                  </strong>{' '}
                  locally because the library folder could not be reached.
                  {pendingPracticeError ? ` (${pendingPracticeError})` : ''} Retrying automatically…
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void handleRetryPendingPractice()}
                >
                  Retry Now
                </button>
              </div>
            </div>
          )}

          {library && practiceConflicts.length > 0 && (
            <div className="banner" role="alert" data-testid="practice-conflict-banner">
              <div className="banner-header">
                <span>
                  <strong>
                    {practiceConflicts.length}{' '}
                    {practiceConflicts.length === 1
                      ? 'practice change was'
                      : 'practice changes were'}{' '}
                    not saved
                  </strong>{' '}
                  because History already has a different version. To keep the details below, enter
                  them in History. Otherwise, discard them.
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setDiscardConflictsPrompt(practiceConflicts)}
                >
                  Discard…
                </button>
              </div>
              {renderConflictList(practiceConflicts)}
            </div>
          )}

          {library && library.damagedFiles.length > 0 && (
            <div className="banner" role="alert" data-testid="damaged-files-banner">
              <div className="banner-header">
                <span>
                  {unreadableFolders.length > 0 ? (
                    <>
                      <strong>
                        Could not read {unreadableFolders.length === 1 ? 'a folder' : 'some folders'}{' '}
                        in this library: {unreadableFolders.join(', ')}.
                      </strong>{' '}
                      Songs, PDFs or practice history may be missing here. Check the drive and
                      folder permissions, then restart the app.
                    </>
                  ) : (
                    <>
                      <strong>
                        {library.damagedFiles.length}{' '}
                        {library.damagedFiles.length === 1
                          ? 'damaged file was'
                          : 'damaged files were'}{' '}
                        skipped
                      </strong>{' '}
                      and left untouched on disk. All other library files loaded normally.
                    </>
                  )}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setDamagedExpanded((v) => !v)}
                >
                  {damagedExpanded ? 'Hide details' : 'Show details'}
                </button>
              </div>
              {damagedExpanded && (
                <ul className="banner-list">
                  {library.damagedFiles.map((df) => (
                    <li key={df.relativePath}>
                      <code>{df.relativePath}</code>: {df.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {importing && (
            <div className="banner banner-info" role="status" data-testid="import-status">
              Importing PDF…
            </div>
          )}

          {importNotice && !editorState && (
            <div className="banner banner-info" role="status" data-testid="import-notice">
              <div className="banner-header">
                <span>{importNotice}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setImportNotice(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {actionError && (
            <div className="banner" role="alert" data-testid="action-error-banner">
              <div className="banner-header">
                <span>{actionError}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setActionError(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {library && !sidebarOpen && !selectedSong && (
            <div className="main-top-left">{libraryButton}</div>
          )}

          {library && selectedSong ? (
            <PdfReader
              toolbarStart={sidebarOpen ? undefined : libraryButton}
              key={selectedSong.id}
              song={selectedSong}
              document={selectedDocument}
              customTunings={library.settings.customTunings}
              selectedSectionId={selectedSectionId}
              onSelectSection={handleSelectSection}
              onRegisterJump={handleRegisterJump}
              shortcutsDisabled={hasModalOpen}
              isReadOnly={isReadOnly}
              isFullScreen={isFullScreen}
              onToggleFullScreen={handleToggleFullScreen}
              onEditSong={() => openEditor({ mode: 'edit', song: selectedSong })}
            />
          ) : (
            <div className="main-scroll">
              {initializing ? (
                <div className="center-card">
                  <h2>Loading guitar-toolbox…</h2>
                </div>
              ) : !library ? (
                <div className="center-card" data-testid="welcome-card">
                  <h1>guitar-toolbox</h1>
                  {missingLibrary ? (
                    <div data-testid="library-not-found" className="mt-3">
                      <div className="banner banner-inline mb-3" role="alert">
                        <div>
                          <strong>Library not found</strong>
                        </div>
                        <div className="mt-1">{missingLibrary.reason}</div>
                        <div className="muted text-xs mt-2">
                          <code>{missingLibrary.libraryPath}</code>
                        </div>
                      </div>
                      <div className="row-sm mb-4">
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() =>
                            void openLibraryPath(missingLibrary.libraryPath, {
                              createIfMissing: false,
                            })
                          }
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void handleChooseFolder()}
                        >
                          Choose Another Folder…
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="muted">
                      Choose an existing shared library folder or create a new one. Your library
                      location is remembered separately on each computer.
                    </p>
                  )}

                  {openError && (
                    <div className="banner banner-inline mb-3" role="alert">
                      {openError}
                    </div>
                  )}

                  <div className="stack-md mt-4">
                    {!missingLibrary && (
                      <div className="row-sm">
                        <button
                          type="button"
                          className="btn btn-primary flex-1"
                          onClick={() => void handleChooseFolder()}
                        >
                          Open Library Folder…
                        </button>
                        <button
                          type="button"
                          className="btn flex-1"
                          onClick={() => void handleChooseCreateFolder()}
                        >
                          Create New Library…
                        </button>
                      </div>
                    )}

                    <div className="form-field">
                      <label htmlFor="manual-library-path">Or enter a library folder path</label>
                      <div className="row-sm">
                        <input
                          id="manual-library-path"
                          className="input"
                          type="text"
                          value={manualPath}
                          onChange={(e) => setManualPath(e.target.value)}
                          placeholder="/Volumes/Share/GuitarLibrary or Z:\GuitarLibrary"
                        />
                        <button
                          type="button"
                          className="btn"
                          disabled={!manualPath.trim()}
                          onClick={() => void openManualLibraryPath(manualPath)}
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={!manualPath.trim()}
                          onClick={() => void createManualLibraryPath(manualPath)}
                        >
                          Create Library
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="center-card" data-testid="empty-selection">
                  <h2>{library.songs.length === 0 ? 'Your library is ready' : 'Select a song'}</h2>
                  <p className="muted">
                    {library.songs.length === 0
                      ? 'Import a single-song PDF or a songbook to add your first song.'
                      : `This library has ${library.songs.length} ${
                          library.songs.length === 1 ? 'song' : 'songs'
                        } across ${library.documents.length} imported ${
                          library.documents.length === 1 ? 'PDF' : 'PDFs'
                        }.`}
                  </p>
                  <div className="row-sm mt-4">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={isReadOnly}
                      aria-disabled={importing}
                      onClick={() => void handleImportPdf()}
                    >
                      Import PDF
                    </button>
                    {library.documents.length > 0 && (
                      <button
                        type="button"
                        className="btn"
                        disabled={isReadOnly}
                        onClick={handleAddSongFromExistingPdf}
                      >
                        Add Song from Existing PDF
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {fretboardOpen && (
            <FretboardDrawer
              explore={fretboardExplore}
              customTunings={library?.settings.customTunings ?? []}
              selectedSong={selectedSong}
              isReadOnly={isReadOnly}
              settingsReadOnly={Boolean(library?.settingsError)}
              onChangeExplore={setFretboardExplore}
              onSaveToSong={handleSaveFretboardToSong}
              onSaveCustomTuning={handleSaveCustomTuning}
              onRequestDeleteCustomTuning={handleRequestDeleteCustomTuning}
              onClose={() => setFretboardOpen(false)}
            />
          )}
        </main>
      </div>

      {metronomePanelOpen && (
        <MetronomePopover
          ref={metronomePopoverRef}
          id="metronome-settings-popover"
          config={metronomeConfig}
          volume={volume}
          presets={library?.settings.metronomePresets ?? []}
          canEditPresets={Boolean(library && !isReadOnly && !library.settingsError)}
          onChangeTimeSignature={handleChangeTimeSignature}
          onChangeAccents={handleChangeAccents}
          onChangeSubdivision={handleChangeSubdivision}
          onChangeCountIn={handleChangeCountIn}
          onChangeSpeedTrainer={handleChangeSpeedTrainer}
          onChangeMutedBars={handleChangeMutedBars}
          onChangeClickSound={handleChangeClickSound}
          onChangeAccentSound={handleChangeAccentSound}
          onChangeVolume={handleChangeVolume}
          onLoadPreset={handleLoadPreset}
          onSavePreset={handleSavePreset}
          onRenamePreset={handleRenamePreset}
          onRequestDeletePreset={(preset) => setDeleteConfirmPreset(preset)}
          onClose={closeMetronomePopoverAndReturnFocus}
        />
      )}

      <footer className="bottom-bar">
        <div className="bottom-bar-group bottom-left">
          <button
            ref={bottomMenuBtnRef}
            type="button"
            className="btn btn-icon bottom-menu-btn"
            aria-label="Menu"
            title="Menu"
            data-testid="bottom-menu-toggle"
            popoverTarget="bottom-bar-menu"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          <div
            id="bottom-bar-menu"
            popover="auto"
            className="action-menu bottom-menu-popover"
            data-testid="bottom-menu"
          >
            {library && (
              <>
                <div className="bottom-menu-path" title={library.libraryPath}>
                  {library.libraryPath}
                </div>
                <button
                  type="button"
                  className="action-menu-item"
                  popoverTarget="bottom-bar-menu"
                  popoverTargetAction="hide"
                  onClick={() => void handleSwitchLibrary()}
                >
                  Switch Library
                </button>
                <div className="bottom-menu-divider" />
              </>
            )}
            <button
              type="button"
              className="action-menu-item"
              popoverTarget="bottom-bar-menu"
              popoverTargetAction="hide"
              onClick={() => void handleToggleTheme()}
            >
              {theme === 'light' ? 'Dark Theme' : 'Light Theme'}
            </button>
            <button
              type="button"
              className="action-menu-item action-menu-check"
              role="menuitemcheckbox"
              aria-checked={startTimerWithMetronome}
              data-testid="auto-timer-toggle"
              onClick={() => void handleToggleStartTimerWithMetronome(!startTimerWithMetronome)}
            >
              <span className="menu-check-mark" aria-hidden>
                {startTimerWithMetronome ? '✓' : ''}
              </span>
              <span>Start timer with metronome</span>
            </button>
          </div>
        </div>

        <div className="bottom-bar-group bottom-center">
          <MetronomeBar
            config={metronomeConfig}
            running={metronomeRunning}
            visualBeat={visualBeat}
            settingsOpen={metronomePanelOpen}
            settingsPanelId="metronome-settings-popover"
            settingsButtonRef={metronomeSettingsBtnRef}
            onToggleRunning={handleToggleMetronome}
            onChangeBpm={handleChangeBpm}
            onChangeAccents={handleChangeAccents}
            onTapTempo={handleTapTempo}
            onToggleSettings={handleToggleMetronomeSettings}
          />
        </div>

        <div className="bottom-bar-group bottom-right">
          <button
            type="button"
            className={`btn btn-sm btn-icon ${fretboardOpen ? 'btn-active' : ''}`}
            aria-pressed={fretboardOpen}
            aria-label="Fretboard"
            onClick={() => setFretboardOpen((v) => !v)}
            data-testid="fretboard-toggle"
            title="Show or hide fretboard (F)"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <line x1="9" y1="5" x2="9" y2="19" />
              <line x1="15" y1="5" x2="15" y2="19" />
              <line x1="3" y1="9.5" x2="21" y2="9.5" />
              <line x1="3" y1="14.5" x2="21" y2="14.5" />
              <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
            </svg>
          </button>
          <div className="timer-bar" data-testid="timer-bar">
            <span
              className={`timer-display ${timerStatus === 'running' ? 'is-running' : ''} ${
                timerStatus === 'paused' ? 'is-paused' : ''
              }`}
              data-testid="timer-display"
              title="Practice timer"
            >
              {formatDuration(timerDisplaySeconds)}
            </span>
            <button
              type="button"
              className={`btn btn-sm ${timerStatus === 'running' ? 'btn-active' : ''}`}
              aria-pressed={timerStatus === 'running'}
              disabled={!library || isReadOnly}
              onClick={handleToggleTimer}
              data-testid="timer-toggle"
              title="Start or pause timer (T)"
            >
              {timerStatus === 'running' ? 'Pause' : timerStatus === 'paused' ? 'Resume' : 'Timer'}
            </button>
            {timerStatus !== 'idle' && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={handleStopTimer}
                data-testid="timer-stop"
                title="Finish practice and open the save panel"
              >
                Finish
              </button>
            )}
          </div>
          {library && (
            <button
              ref={historyBtnRef}
              type="button"
              className="btn btn-sm bottom-history-btn"
              data-testid="history-open"
              aria-label={`History (${library.practiceRecords.length})`}
              title={`Practice history (${library.practiceRecords.length})`}
              onClick={() => setHistoryOpen(true)}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15.5 14" />
              </svg>
              <span className="bottom-history-count">{library.practiceRecords.length}</span>
            </button>
          )}
        </div>
      </footer>

      {editorState && library && (
        <SongEditorModal
          // Never reuse one song's fields for another
          key={
            editorState.mode === 'edit'
              ? `edit-${editorState.song.id}`
              : `create-${editorState.initialDocumentId ?? ''}`
          }
          mode={editorState.mode}
          notice={importNotice}
          documents={library.documents}
          customTunings={library.settings.customTunings}
          initialDocumentId={
            editorState.mode === 'create' ? editorState.initialDocumentId : undefined
          }
          initialSong={editorState.mode === 'edit' ? editorState.song : undefined}
          onClose={handleCloseEditor}
          onSaveCreate={handleSaveCreateSong}
          onSaveEdit={handleSaveEditSong}
        />
      )}

      {lockPrompt && (
        <Modal
          title="Library Is Already Open"
          ariaLabel="Library in use"
          size="sm"
          dismissable={true}
          onRequestClose={() => setLockPrompt(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setLockPrompt(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  void openLibraryPath(lockPrompt.libraryPath, {
                    force: true,
                    createIfMissing: false,
                  })
                }
              >
                Open Anyway
              </button>
            </>
          }
        >
          <p className="modal-copy">
            This library appears to be open on another computer:
          </p>
          <div className="detail-card">
            <div>
              <strong>Computer:</strong> {lockPrompt.lock.hostname} ({lockPrompt.lock.platform})
            </div>
            <div className="muted text-xs mt-1">
              Last active: {new Date(lockPrompt.lock.refreshedAt).toLocaleString()}
            </div>
          </div>
          <p className="muted text-sm modal-copy">
            Opening the same library on two computers at once is not supported. Close the app on
            the other computer first, or open anyway if it crashed.
          </p>
        </Modal>
      )}

      {newerSchemaPrompt && (
        <Modal
          title="Newer Library Format"
          ariaLabel="Update required"
          size="sm"
          dismissable={true}
          onRequestClose={() => setNewerSchemaPrompt(null)}
          footer={
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setNewerSchemaPrompt(null)}
            >
              OK
            </button>
          }
        >
          <p className="modal-copy">
            The library at <code>{newerSchemaPrompt.libraryPath}</code> uses schema version{' '}
            <strong>{newerSchemaPrompt.foundVersion}</strong>, which is newer than this version
            of guitar-toolbox supports.
          </p>
          <p className="muted modal-copy">
            To protect your data, no changes were written. Please update guitar-toolbox and try
            again.
          </p>
        </Modal>
      )}

      {duplicateDocPrompt && (
        <Modal
          title="PDF Already in Library"
          ariaLabel="Duplicate PDF"
          size="sm"
          dismissable={true}
          onRequestClose={() => setDuplicateDocPrompt(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setDuplicateDocPrompt(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const docId = duplicateDocPrompt.id;
                  setDuplicateDocPrompt(null);
                  openEditor({ mode: 'create', initialDocumentId: docId });
                }}
              >
                Use Existing Copy
              </button>
            </>
          }
        >
          <p className="modal-copy">
            This exact PDF is already imported as{' '}
            <strong>{duplicateDocPrompt.originalFileName}</strong> (
            {duplicateDocPrompt.pageCount}{' '}
            {duplicateDocPrompt.pageCount === 1 ? 'page' : 'pages'}).
          </p>
          <p className="muted modal-copy">
            You can add multiple songs from the same PDF without importing another copy.
          </p>
        </Modal>
      )}

      {deleteConfirmSong && (
        <Modal
          title="Delete Song Permanently?"
          ariaLabel="Delete Song"
          size="sm"
          dismissable={true}
          onRequestClose={() => setDeleteConfirmSong(null)}
          initialFocusRef={deleteSongCancelRef}
          footer={
            <>
              <button
                ref={deleteSongCancelRef}
                type="button"
                className="btn"
                onClick={() => setDeleteConfirmSong(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmDelete()}
              >
                Delete Permanently
              </button>
            </>
          }
        >
          <p className="modal-copy">
            Are you sure you want to permanently delete{' '}
            <strong>{deleteConfirmSong.title}</strong>? The imported PDF file will remain in the
            library.
          </p>
        </Modal>
      )}

      {deleteTuningPrompt &&
        (deleteTuningPrompt.usingSongs.length > 0 ? (
          <Modal
            title="Tuning Is in Use"
            ariaLabel="Tuning in use"
            size="sm"
            dismissable={true}
            onRequestClose={() => setDeleteTuningPrompt(null)}
            testId="tuning-in-use-modal"
            footer={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setDeleteTuningPrompt(null)}
              >
                OK
              </button>
            }
          >
            <p className="modal-copy">
              <strong>{deleteTuningPrompt.tuning.name}</strong> cannot be deleted because it is
              used by {deleteTuningPrompt.usingSongs.length === 1 ? 'this song' : 'these songs'}:
            </p>
            <ul className="banner-list modal-copy">
              {deleteTuningPrompt.usingSongs.map((song) => (
                <li key={song.id}>
                  {song.title}
                  {song.archived ? ' (Archived)' : ''}
                </li>
              ))}
            </ul>
            <p className="muted text-sm modal-copy">
              Change {deleteTuningPrompt.usingSongs.length === 1 ? 'its' : 'their'} tuning first.
            </p>
          </Modal>
        ) : (
          <Modal
            title="Delete Custom Tuning?"
            ariaLabel="Delete custom tuning"
            size="sm"
            dismissable={true}
            onRequestClose={() => setDeleteTuningPrompt(null)}
            initialFocusRef={deleteTuningCancelRef}
            testId="delete-tuning-modal"
            footer={
              <>
                <button
                  ref={deleteTuningCancelRef}
                  type="button"
                  className="btn"
                  onClick={() => setDeleteTuningPrompt(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleConfirmDeleteCustomTuning()}
                >
                  Delete Tuning
                </button>
              </>
            }
          >
            <p className="modal-copy">
              Are you sure you want to delete{' '}
              <strong>{deleteTuningPrompt.tuning.name}</strong> (
              {deleteTuningPrompt.tuning.notes.join(' ')})?
            </p>
          </Modal>
        ))}

      {discardConflictsPrompt && (
        <Modal
          title="Discard Unsaved Practice?"
          ariaLabel="Discard unsaved practice"
          size="sm"
          dismissable={true}
          onRequestClose={() => setDiscardConflictsPrompt(null)}
          initialFocusRef={discardConflictsCancelRef}
          testId="discard-conflicts-modal"
          footer={
            <>
              <button
                ref={discardConflictsCancelRef}
                type="button"
                className="btn"
                onClick={() => setDiscardConflictsPrompt(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmDiscardConflicts()}
              >
                Discard
              </button>
            </>
          }
        >
          <p className="modal-copy">
            These details will be lost. The version in History stays as it is.
          </p>
          {renderConflictList(discardConflictsPrompt)}
        </Modal>
      )}

      {deleteConfirmPreset && (
        <Modal
          title="Delete Preset?"
          ariaLabel="Delete metronome preset"
          size="sm"
          dismissable={true}
          onRequestClose={() => setDeleteConfirmPreset(null)}
          initialFocusRef={deletePresetCancelRef}
          testId="delete-preset-modal"
          footer={
            <>
              <button
                ref={deletePresetCancelRef}
                type="button"
                className="btn"
                onClick={() => setDeleteConfirmPreset(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmDeletePreset()}
              >
                Delete Preset
              </button>
            </>
          }
        >
          <p className="modal-copy">
            Are you sure you want to delete the preset{' '}
            <strong>{deleteConfirmPreset.name}</strong>?
          </p>
        </Modal>
      )}

      {recoveryPrompt && library && (
        <Modal
          title="Recover Unsaved Practice Session?"
          ariaLabel="Recover unsaved practice session"
          size="sm"
          dismissable={false}
          initialFocusRef={recoverSessionBtnRef}
          testId="recovery-prompt-modal"
          footer={
            confirmDiscardRecovery ? (
              <>
                <button
                  key="confirm-discard"
                  type="button"
                  className="btn btn-danger"
                  onClick={() => {
                    setRecoveryPrompt(null);
                    setConfirmDiscardRecovery(false);
                    void clearRecovery(library);
                  }}
                >
                  Confirm Discard
                </button>
                <button
                  key="cancel-discard"
                  ref={cancelDiscardRecoveryRef}
                  type="button"
                  className="btn"
                  onClick={() => setConfirmDiscardRecovery(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  key="discard"
                  type="button"
                  className="btn"
                  onClick={() => setConfirmDiscardRecovery(true)}
                >
                  Discard
                </button>
                <button
                  key="recover"
                  ref={recoverSessionBtnRef}
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const drafts = extractDraftsFromRecovery(recoveryPrompt);
                    setRecoveryPrompt(null);
                    setConfirmDiscardRecovery(false);
                    setSavePanelDrafts({ drafts, isRecovery: true });
                  }}
                >
                  Recover Session
                </button>
              </>
            )
          }
        >
          <p className="modal-copy">
            An unsaved practice session was found from{' '}
            <strong>{new Date(recoveryPrompt.savedAt).toLocaleString()}</strong>.
          </p>
          <p className="muted text-sm modal-copy">
            You can review and save it now, or discard it permanently.
          </p>
        </Modal>
      )}

      {switchLibraryPrompt && library && (
        <Modal
          title="Active Practice Session"
          ariaLabel="Active practice session"
          size="sm"
          dismissable={true}
          onRequestClose={() => setSwitchLibraryPrompt(false)}
          returnFocusRef={bottomMenuBtnRef}
          initialFocusRef={switchLibraryCancelRef}
          testId="switch-library-modal"
          footer={
            <>
              <button
                ref={switchLibraryCancelRef}
                type="button"
                className="btn"
                onClick={() => setSwitchLibraryPrompt(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  if (timerEngineRef.current.getStatus() !== 'idle') {
                    timerEngineRef.current.stop(Date.now());
                  }
                  void clearRecovery(library);
                  void performSwitchLibrary();
                }}
              >
                Discard &amp; Switch
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setSwitchLibraryPrompt(false);
                  const drafts = timerEngineRef.current.stop(Date.now());
                  setTimerStatus('idle');
                  setTimerDisplaySeconds(0);
                  if (drafts.length > 0) {
                    setPendingSwitchAfterSave(true);
                    setSavePanelDrafts({ drafts, isRecovery: false });
                  } else {
                    void clearRecovery(library);
                    void performSwitchLibrary();
                  }
                }}
              >
                Review &amp; Save
              </button>
            </>
          }
        >
          <p className="modal-copy">
            You have an active practice timer in this library. Save or discard the current
            session before switching to another library.
          </p>
        </Modal>
      )}

      {savePanelDrafts && library && (
        <PracticeSaveModal
          drafts={savePanelDrafts.drafts}
          songs={library.songs}
          fallbackBpm={metronomeConfig.bpm}
          isRecovery={savePanelDrafts.isRecovery}
          onSave={handleSaveSessionRecords}
          onDiscardAll={handleDiscardSession}
        />
      )}

      {historyOpen && library && (
        <PracticeHistoryModal
          records={library.practiceRecords}
          songs={library.songs}
          initialSongId={selectedSong?.id ?? null}
          isReadOnly={isReadOnly}
          returnFocusRef={historyBtnRef}
          onCreateManual={handleCreateManualRecord}
          onUpdateRecord={handleUpdatePracticeRecord}
          onDeleteRecord={handleDeletePracticeRecord}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
};
