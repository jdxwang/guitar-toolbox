import { useCallback, useEffect, useRef, useState } from 'react';
import { formatUserError } from '../../core/errorFormat';
import type {
  LibraryState,
  PendingPracticeStatus,
  SavePracticeRecordInput,
  SavePracticeRecordsResult,
  UpdatePracticeRecordInput,
} from '../../core/ipc';
import {
  extractDraftsFromRecovery,
  PracticeTimerEngine,
  type FinalizedDraft,
  type PracticeActivity,
  type RecoverySnapshot,
  type TimerStatus,
} from '../../core/practiceTracker';
import type { LibraryRef, PracticeRecord } from '../../core/schemas';

function toLibraryRef(library: LibraryState): LibraryRef {
  return { libraryId: library.meta.libraryId, libraryPath: library.libraryPath };
}

export interface UsePracticeSessionOptions {
  library: LibraryState | null;
  setLibrary: React.Dispatch<React.SetStateAction<LibraryState | null>>;
  selectedSongId: string | null;
  selectedSectionId: string;
  getActiveBpm: () => number | null;
  setActionError: React.Dispatch<React.SetStateAction<string | null>>;
  formatAppDataReadError: (err: unknown, label: string) => string;
  onCompleteLibrarySwitch: () => Promise<void>;
}

export function usePracticeSession({
  library,
  setLibrary,
  selectedSongId,
  selectedSectionId,
  getActiveBpm,
  setActionError,
  formatAppDataReadError,
  onCompleteLibrarySwitch,
}: UsePracticeSessionOptions) {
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
  const [pendingPracticeCount, setPendingPracticeCount] = useState(0);
  const [pendingPracticeError, setPendingPracticeError] = useState<string | null>(null);
  const [practiceConflicts, setPracticeConflicts] = useState<PracticeRecord[]>([]);
  const [discardConflictsPrompt, setDiscardConflictsPrompt] = useState<PracticeRecord[] | null>(
    null
  );
  const [switchLibraryPrompt, setSwitchLibraryPrompt] = useState(false);
  const [pendingSwitchAfterSave, setPendingSwitchAfterSave] = useState(false);

  const recoverySaveFailedRef = useRef(false);
  const cancelDiscardRecoveryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (recoveryPrompt && confirmDiscardRecovery) {
      cancelDiscardRecoveryRef.current?.focus();
    }
  }, [recoveryPrompt, confirmDiscardRecovery]);

  const applyPendingStatus = useCallback((status: PendingPracticeStatus) => {
    setPendingPracticeCount(status.pendingCount);
    setPracticeConflicts(status.conflicts);
  }, []);

  const handleRetryPendingPractice = useCallback(async () => {
    try {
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
    } catch (err) {
      setPendingPracticeError(formatUserError(err, 'Could not retry saving pending practice.'));
    }
  }, [applyPendingStatus, setLibrary]);

  const getCurrentActivity = useCallback(
    (
      songId: string | null = selectedSongId,
      sectionId: string = selectedSectionId
    ): PracticeActivity => {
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

  const persistRecoveryNow = useCallback(
    (lib: LibraryState | null) => {
      if (!lib) return;
      const snap = timerEngineRef.current.exportRecoverySnapshot(toLibraryRef(lib), Date.now());
      if (snap) {
        void window.guitarToolbox
          .saveRecoverySnapshot(snap)
          .then(() => {
            recoverySaveFailedRef.current = false;
          })
          .catch(() => {
            if (!recoverySaveFailedRef.current) {
              recoverySaveFailedRef.current = true;
              setActionError(
                "Your practice session can't be backed up on this computer. Save it before closing the app."
              );
            }
          });
      }
    },
    [setActionError]
  );

  const clearRecovery = useCallback(async (lib: LibraryState | null) => {
    if (!lib) return;
    await window.guitarToolbox.clearRecoverySnapshot(toLibraryRef(lib)).catch(() => {});
  }, []);

  const switchActivityIfActive = useCallback(
    (activity: PracticeActivity, lib: LibraryState | null = library) => {
      if (timerEngineRef.current.getStatus() !== 'idle') {
        timerEngineRef.current.switchActivity(activity, Date.now());
        persistRecoveryNow(lib);
      }
    },
    [library, persistRecoveryNow]
  );

  const handleLibraryOpened = useCallback(
    (state: LibraryState, restoredSongId: string | null) => {
      if (restoredSongId && timerEngineRef.current.getStatus() !== 'idle') {
        timerEngineRef.current.switchActivity(
          { type: 'song', songId: restoredSongId, sectionId: null },
          Date.now()
        );
        persistRecoveryNow(state);
      }
      // While the timer is active, the snapshot is a copy of the session still in progress
      if (timerEngineRef.current.getStatus() === 'idle') {
        const openedRef = toLibraryRef(state);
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
          .catch((err) => {
            setActionError(formatAppDataReadError(err, 'practice recovery data'));
          });
      }
      void window.guitarToolbox
        .getPendingPracticeStatus()
        .then(async (status) => {
          applyPendingStatus(status);
          if (status.pendingCount > 0) await handleRetryPendingPractice();
        })
        .catch((err) => {
          setActionError(
            formatAppDataReadError(err, 'pending practice records (pending-practice.json)')
          );
        });
    },
    [
      applyPendingStatus,
      formatAppDataReadError,
      handleRetryPendingPractice,
      persistRecoveryNow,
      setActionError,
    ]
  );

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
      const bpm = getActiveBpm();
      timer.start(getCurrentActivity(), now, bpm);
      setTimerStatus('running');
      setTimerDisplaySeconds(timer.getTotalActiveSeconds(now));
      persistRecoveryNow(library);
    }
  }, [library, getCurrentActivity, persistRecoveryNow, getActiveBpm]);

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

  const onMetronomeStateChange = useCallback((running: boolean, bpm: number) => {
    timerEngineRef.current.setMetronomeState(running, bpm, Date.now());
  }, []);

  const onBeforeMetronomeStart = useCallback(
    (bpm: number) => {
      if (
        startTimerWithMetronome &&
        library &&
        !library.readOnlyReason &&
        timerEngineRef.current.getStatus() === 'idle'
      ) {
        const now = Date.now();
        timerEngineRef.current.start(getCurrentActivity(), now, bpm);
        setTimerStatus('running');
        setTimerDisplaySeconds(0);
        persistRecoveryNow(library);
      }
    },
    [startTimerWithMetronome, library, getCurrentActivity, persistRecoveryNow]
  );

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
      setPendingPracticeError(
        res.status === 'queued' ? (res.errorMessage ?? 'Library folder unreachable.') : null
      );
      if (res.status === 'saved') {
        setLibrary((prev) =>
          prev
            ? {
                ...prev,
                practiceRecords: res.records,
                songIdsWithHistory: res.songIdsWithHistory ?? prev.songIdsWithHistory,
                lastPractisedBpmBySongId:
                  res.lastPractisedBpmBySongId ?? prev.lastPractisedBpmBySongId,
              }
            : prev
        );
      }
    },
    [applyPendingStatus, setLibrary]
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
    await onCompleteLibrarySwitch();
  }, [onCompleteLibrarySwitch]);

  const handleSwitchLibrary = useCallback(async () => {
    if (timerEngineRef.current.getStatus() !== 'idle') {
      setSwitchLibraryPrompt(true);
      return;
    }
    if (savePanelDrafts) {
      setPendingSwitchAfterSave(true);
      return;
    }
    await performSwitchLibrary();
  }, [performSwitchLibrary, savePanelDrafts]);

  const handleDiscardAndSwitchLibrary = useCallback(() => {
    if (timerEngineRef.current.getStatus() !== 'idle') {
      timerEngineRef.current.stop(Date.now());
    }
    void clearRecovery(library);
    void performSwitchLibrary();
  }, [clearRecovery, library, performSwitchLibrary]);

  const handleReviewAndSwitchLibrary = useCallback(() => {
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
  }, [clearRecovery, library, performSwitchLibrary]);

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

  const handleRecoverSession = useCallback(() => {
    if (!recoveryPrompt) return;
    const drafts = extractDraftsFromRecovery(recoveryPrompt);
    setRecoveryPrompt(null);
    setConfirmDiscardRecovery(false);
    setSavePanelDrafts({ drafts, isRecovery: true });
  }, [recoveryPrompt]);

  const handleConfirmDiscardRecovery = useCallback(() => {
    setRecoveryPrompt(null);
    setConfirmDiscardRecovery(false);
    void clearRecovery(library);
  }, [clearRecovery, library]);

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

  const handleConfirmDiscardConflicts = useCallback(async () => {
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
  }, [applyPendingStatus, discardConflictsPrompt, setActionError]);

  const getUnsavedPracticeDrafts = useCallback(() => {
    const timer = timerEngineRef.current;
    return [
      timer.getCurrentDraft(),
      ...timer.getCompletedDrafts(),
      ...(savePanelDrafts?.drafts ?? []),
      recoveryPrompt?.currentDraft,
      ...(recoveryPrompt?.completedDrafts ?? []),
    ];
  }, [recoveryPrompt, savePanelDrafts]);

  return {
    timerStatus,
    timerDisplaySeconds,
    startTimerWithMetronome,
    setStartTimerWithMetronome,
    savePanelDrafts,
    recoveryPrompt,
    confirmDiscardRecovery,
    setConfirmDiscardRecovery,
    cancelDiscardRecoveryRef,
    pendingPracticeCount,
    pendingPracticeError,
    practiceConflicts,
    discardConflictsPrompt,
    setDiscardConflictsPrompt,
    switchLibraryPrompt,
    setSwitchLibraryPrompt,
    onMetronomeStateChange,
    onBeforeMetronomeStart,
    handleLibraryOpened,
    switchActivityIfActive,
    handleToggleTimer,
    handleStopTimer,
    handleToggleStartTimerWithMetronome,
    handleSwitchLibrary,
    handleDiscardAndSwitchLibrary,
    handleReviewAndSwitchLibrary,
    handleSaveSessionRecords,
    handleDiscardSession,
    handleRecoverSession,
    handleConfirmDiscardRecovery,
    handleCreateManualRecord,
    handleUpdatePracticeRecord,
    handleDeletePracticeRecord,
    handleRetryPendingPractice,
    handleConfirmDiscardConflicts,
    getUnsavedPracticeDrafts,
  };
}
