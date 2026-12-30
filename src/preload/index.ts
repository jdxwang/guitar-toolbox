import { contextBridge, ipcRenderer } from 'electron';
import type {
  CreateSongInput,
  GuitarToolboxApi,
  PracticeRecordVersion,
  SaveCustomTuningInput,
  SaveMetronomePresetInput,
  SavePracticeRecordInput,
  UpdatePracticeRecordInput,
  UpdateSongInput,
} from '../core/ipc';
import type { RecoverySnapshot } from '../core/practiceTracker';
import type {
  FretboardDisplayOptions,
  LibraryRef,
  SavedMetronomeSetup,
  SelectedSongRef,
  StoredSongViewState,
} from '../core/schemas';
import type { SongSortBy } from '../core/songFilter';

const api: GuitarToolboxApi = {
  getAppConfig: () => ipcRenderer.invoke('app:getConfig'),
  setTheme: (theme: 'light' | 'dark') => ipcRenderer.invoke('app:setTheme', theme),
  setVolume: (volume: number) => ipcRenderer.invoke('app:setVolume', volume),
  setStartTimerWithMetronome: (enabled: boolean) =>
    ipcRenderer.invoke('app:setStartTimerWithMetronome', enabled),
  setSidebarWidth: (width: number) => ipcRenderer.invoke('app:setSidebarWidth', width),
  setSortBy: (sortBy: SongSortBy) => ipcRenderer.invoke('app:setSortBy', sortBy),
  setSelectedSong: (selectedSong: SelectedSongRef | null) =>
    ipcRenderer.invoke('app:setSelectedSong', selectedSong),
  setFretboardDisplay: (display: FretboardDisplayOptions) =>
    ipcRenderer.invoke('app:setFretboardDisplay', display),
  setMetronomeSetup: (setup: SavedMetronomeSetup) =>
    ipcRenderer.invoke('app:setMetronomeSetup', setup),
  chooseLibraryFolder: () => ipcRenderer.invoke('library:chooseFolder'),
  chooseCreateLibraryFolder: () => ipcRenderer.invoke('library:chooseCreateFolder'),
  confirmLibraryFolder: (libraryPath: string) =>
    ipcRenderer.invoke('library:confirmFolder', libraryPath),
  confirmCreateLibrary: (libraryPath: string) =>
    ipcRenderer.invoke('library:confirmCreate', libraryPath),
  openLibrary: (
    libraryPath: string,
    options?: { force?: boolean; createIfMissing?: boolean }
  ) => ipcRenderer.invoke('library:open', libraryPath, options),
  reloadLibrary: () => ipcRenderer.invoke('library:reload'),
  closeLibrary: () => ipcRenderer.invoke('library:close'),
  onLibraryStateChange: (listener: (state: import('../core/ipc').LibraryState) => void) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: import('../core/ipc').LibraryState
    ) => listener(value);
    ipcRenderer.on('library:stateChanged', handler);
    return () => {
      ipcRenderer.removeListener('library:stateChanged', handler);
    };
  },
  retryLoadSettings: () => ipcRenderer.invoke('settings:retryLoad'),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  pickAndImportPdf: () => ipcRenderer.invoke('library:pickAndImportPdf'),
  onImportStarted: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on('library:importStarted', handler);
    return () => {
      ipcRenderer.removeListener('library:importStarted', handler);
    };
  },
  ...(process.env.GUITAR_TOOLBOX_ALLOW_TEST_IPC === '1'
    ? {
        importPdfFromPath: (sourceFilePath: string) =>
          ipcRenderer.invoke('library:importPdfFromPath', sourceFilePath),
        simulatePowerSuspend: (suspendMs?: number) =>
          ipcRenderer.invoke('test:simulatePowerSuspend', suspendMs),
        simulatePowerResume: () => ipcRenderer.invoke('test:simulatePowerResume'),
      }
    : {}),
  readDocumentPdfBytes: (documentId: string) =>
    ipcRenderer.invoke('library:readDocumentPdfBytes', documentId),
  getDocumentPdfInfo: (documentId: string) =>
    ipcRenderer.invoke('library:getDocumentPdfInfo', documentId),
  readDocumentPdfRange: (documentId: string, start: number, end: number) =>
    ipcRenderer.invoke('library:readDocumentPdfRange', documentId, start, end),
  getSongViewState: (songId: string) => ipcRenderer.invoke('song:getViewState', songId),
  saveSongViewState: (songId: string, state: StoredSongViewState) =>
    ipcRenderer.invoke('song:saveViewState', songId, state),
  isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
  setFullScreen: (enabled: boolean) => ipcRenderer.invoke('window:setFullScreen', enabled),
  onFullScreenChange: (listener: (isFullScreen: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: boolean) => listener(value);
    ipcRenderer.on('window:fullScreenChanged', handler);
    return () => {
      ipcRenderer.removeListener('window:fullScreenChanged', handler);
    };
  },
  setUnsavedChanges: (hasUnsavedChanges: boolean) =>
    ipcRenderer.invoke('window:setUnsavedChanges', hasUnsavedChanges),
  onPowerSuspend: (listener: (suspendMs: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: number) => listener(value);
    ipcRenderer.on('power:suspend', handler);
    return () => {
      ipcRenderer.removeListener('power:suspend', handler);
    };
  },
  createSong: (input: CreateSongInput) => ipcRenderer.invoke('song:create', input),
  updateSong: (input: UpdateSongInput) => ipcRenderer.invoke('song:update', input),
  setSongArchived: (songId: string, archived: boolean) =>
    ipcRenderer.invoke('song:setArchived', songId, archived),
  deleteSong: (songId: string) => ipcRenderer.invoke('song:delete', songId),
  saveMetronomePreset: (input: SaveMetronomePresetInput) =>
    ipcRenderer.invoke('metronome:savePreset', input),
  renameMetronomePreset: (presetId: string, name: string) =>
    ipcRenderer.invoke('metronome:renamePreset', presetId, name),
  deleteMetronomePreset: (presetId: string) =>
    ipcRenderer.invoke('metronome:deletePreset', presetId),
  saveCustomTuning: (input: SaveCustomTuningInput) =>
    ipcRenderer.invoke('tuning:saveCustom', input),
  deleteCustomTuning: (tuningId: string) =>
    ipcRenderer.invoke('tuning:deleteCustom', tuningId),
  savePracticeRecords: (inputs: SavePracticeRecordInput[]) =>
    ipcRenderer.invoke('practice:saveRecords', inputs),
  updatePracticeRecord: (input: UpdatePracticeRecordInput) =>
    ipcRenderer.invoke('practice:updateRecord', input),
  deletePracticeRecord: (recordId: string) =>
    ipcRenderer.invoke('practice:deleteRecord', recordId),
  getPendingPracticeStatus: () => ipcRenderer.invoke('practice:getPendingStatus'),
  discardPracticeConflicts: (versions: PracticeRecordVersion[]) =>
    ipcRenderer.invoke('practice:discardConflicts', versions),
  flushPendingPractice: () => ipcRenderer.invoke('practice:flushPending'),
  loadRecoverySnapshot: (library: LibraryRef) =>
    ipcRenderer.invoke('practice:loadRecovery', library),
  saveRecoverySnapshot: (snapshot: RecoverySnapshot) =>
    ipcRenderer.invoke('practice:saveRecovery', snapshot),
  clearRecoverySnapshot: (library: LibraryRef) =>
    ipcRenderer.invoke('practice:clearRecovery', library),
};

contextBridge.exposeInMainWorld('guitarToolbox', api);
