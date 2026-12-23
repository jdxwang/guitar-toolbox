import { contextBridge, ipcRenderer } from 'electron';
import type { CreateSongInput, GuitarToolboxApi, UpdateSongInput } from '../core/ipc';

const api: GuitarToolboxApi = {
  getAppConfig: () => ipcRenderer.invoke('app:getConfig'),
  setTheme: (theme: 'light' | 'dark') => ipcRenderer.invoke('app:setTheme', theme),
  chooseLibraryFolder: () => ipcRenderer.invoke('library:chooseFolder'),
  openLibrary: (libraryPath: string, options?: { force?: boolean }) =>
    ipcRenderer.invoke('library:open', libraryPath, options),
  reloadLibrary: () => ipcRenderer.invoke('library:reload'),
  closeLibrary: () => ipcRenderer.invoke('library:close'),
  pickAndImportPdf: () => ipcRenderer.invoke('library:pickAndImportPdf'),
  importPdfFromPath: (sourceFilePath: string) =>
    ipcRenderer.invoke('library:importPdfFromPath', sourceFilePath),
  readDocumentPdfBytes: (documentId: string) =>
    ipcRenderer.invoke('library:readDocumentPdfBytes', documentId),
  createSong: (input: CreateSongInput) => ipcRenderer.invoke('song:create', input),
  updateSong: (input: UpdateSongInput) => ipcRenderer.invoke('song:update', input),
  setSongArchived: (songId: string, archived: boolean) =>
    ipcRenderer.invoke('song:setArchived', songId, archived),
  deleteSong: (songId: string) => ipcRenderer.invoke('song:delete', songId),
};

contextBridge.exposeInMainWorld('guitarToolbox', api);
