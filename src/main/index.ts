import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  protocol,
  screen,
  session,
} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  CreateSongInputSchema,
  PracticeRecordVersionSchema,
  SaveCustomTuningInputSchema,
  SaveMetronomePresetInputSchema,
  SavePracticeRecordInputSchema,
  UpdatePracticeRecordInputSchema,
  UpdateSongInputSchema,
  type AppConfigSnapshot,
  type LibraryState,
} from '../core/ipc';
import {
  FretboardDisplayOptionsSchema,
  LibraryRefSchema,
  RecoverySnapshotSchema,
  SafeIdSchema,
  SavedMetronomeSetupSchema,
  SelectedSongRefSchema,
  SidebarWidthSchema,
  SongSortBySchema,
  SongViewStateSchema,
  type LibraryRef,
  type LocalConfig,
  type PracticeRecord,
} from '../core/schemas';
import { formatAppVersion, type AppBuildInfo } from '../core/appVersion';
import { resolveVisibleWindowBounds } from '../core/windowBounds';
import { buildAppMenuTemplate } from './appMenu';
import {
  getPracticeRecordKey,
  LibraryStore,
  PracticeRecordConflictError,
} from './storage/libraryStore';
import { LocalConfigStore } from './storage/localConfig';
import { LocalPracticeStore } from './storage/localPracticeStore';

// Allow tests to isolate userData cleanly without touching real app data
if (process.env.GUITAR_TOOLBOX_USER_DATA) {
  app.setPath('userData', process.env.GUITAR_TOOLBOX_USER_DATA);
}

// Windows starts a new process on every launch (macOS reuses the running app). Two copies would share
// one device ID and so bypass the library lock, so only allow one per userData folder.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
}

app.on('second-instance', () => {
  if (!mainWindow) {
    // macOS keeps the app running after its window is closed
    if (canReopenWindow) void openWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

// Register custom app:// scheme before app ready so renderer runs on a secure origin without file://
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

const APP_ORIGIN = 'app://bundle';
const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

let mainWindow: BrowserWindow | null = null;
let configStore: LocalConfigStore | null = null;
let practiceStore: LocalPracticeStore | null = null;
let libraryStore: LibraryStore | null = null;
let isCleaningUp = false;
let pendingBoundsSave: Promise<void> | null = null;
let windowCreation: Promise<void> | null = null;
// False until startup has registered its handlers, and again once the app is quitting
let canReopenWindow = false;
// Reported by the renderer while the song editor or a History form has changes
let hasUnsavedChanges = false;
let isSystemShuttingDown = false;
let discardPrompt: Promise<boolean> | null = null;
const approvedLibraryPaths = new Set<string>();
const approvedCreatePaths = new Set<string>();
const lockedLibraryPaths = new Set<string>();
const RENDERER_DIST_DIR = path.resolve(__dirname, '../renderer');

function approveLibraryPath(libraryPath: string): string {
  const resolved = path.resolve(libraryPath);
  approvedLibraryPaths.add(resolved);
  return resolved;
}

async function ensureSavedLibraryApproved(): Promise<void> {
  const cfg = await getConfigStore().load();
  if (cfg.libraryPath) {
    approveLibraryPath(cfg.libraryPath);
  }
}

function isTestIpcEnabled(): boolean {
  return !app.isPackaged && process.env.GUITAR_TOOLBOX_ALLOW_TEST_IPC === '1';
}

function getAllowedDevOrigin(): string | null {
  if (app.isPackaged) return null;
  const raw = process.env.VITE_DEV_SERVER_URL;
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

function getEntryIndexUrl(): string {
  return APP_ENTRY_URL;
}

function getMimeTypeForAsset(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}

async function handleAppProtocolRequest(request: Request): Promise<Response> {
  try {
    const parsed = new URL(request.url);
    if (parsed.protocol !== 'app:' || parsed.hostname !== 'bundle') {
      return new Response('Forbidden', { status: 403 });
    }
    const decodedPath = decodeURIComponent(parsed.pathname);
    if (decodedPath.includes('\0')) {
      return new Response('Forbidden', { status: 403 });
    }
    const trimmed = decodedPath.replace(/^\/+/, '') || 'index.html';
    const candidate = path.resolve(RENDERER_DIST_DIR, trimmed);
    const realDistRoot = await fs.realpath(RENDERER_DIST_DIR);
    let realTarget: string;
    try {
      realTarget = await fs.realpath(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('Forbidden', { status: 403 });
    }
    const rel = path.relative(realDistRoot, realTarget);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      return new Response('Forbidden', { status: 403 });
    }
    const bytes = await fs.readFile(realTarget);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': getMimeTypeForAsset(realTarget),
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
}

function isAllowedNavigationUrl(targetUrl: string): boolean {
  const devOrigin = getAllowedDevOrigin();
  if (devOrigin) {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.origin === devOrigin) {
        return true;
      }
    } catch {
      return false;
    }
  }
  const entryUrl = getEntryIndexUrl();
  return targetUrl === entryUrl || targetUrl.startsWith(`${entryUrl}#`) || targetUrl.startsWith(`${entryUrl}?`);
}

function isAllowedAppUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'app:' && parsed.hostname === 'bundle';
  } catch {
    return false;
  }
}

function isAllowedRequestUrl(url: string): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    return true;
  }
  if (url.startsWith('app://')) {
    return isAllowedAppUrl(url);
  }
  if (!app.isPackaged) {
    if (url.startsWith('devtools://')) {
      return true;
    }
    const devOrigin = getAllowedDevOrigin();
    if (devOrigin) {
      try {
        const parsed = new URL(url);
        if (parsed.origin === devOrigin) {
          return true;
        }
        if (
          (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
        ) {
          return true;
        }
      } catch {
        return false;
      }
    }
  }
  return false;
}

function getConfigStore(): LocalConfigStore {
  if (!configStore) {
    configStore = new LocalConfigStore(app.getPath('userData'));
  }
  return configStore;
}

function getPracticeStore(): LocalPracticeStore {
  if (!practiceStore) {
    practiceStore = new LocalPracticeStore(app.getPath('userData'));
  }
  return practiceStore;
}

async function getLibraryStore(): Promise<LibraryStore> {
  if (!libraryStore) {
    const config = await getConfigStore().load();
    libraryStore = new LibraryStore(config.deviceId);
    libraryStore.setStateChangeListener((state) => {
      mainWindow?.webContents.send('library:stateChanged', state);
    });
  }
  return libraryStore;
}

function toLibraryRef(state: LibraryState): LibraryRef {
  return { libraryId: state.meta.libraryId, libraryPath: state.libraryPath };
}

function mustAskBeforeDiscarding(): boolean {
  return hasUnsavedChanges && !isSystemShuttingDown && !isCleaningUp && mainWindow !== null;
}

/** Asks whether to discard unsaved edits, sharing one dialog between overlapping requests. */
function confirmDiscardChanges(): Promise<boolean> {
  if (!mainWindow || !mustAskBeforeDiscarding()) return Promise.resolve(true);
  discardPrompt ??= dialog
    .showMessageBox(mainWindow, {
      type: 'question',
      title: 'Discard changes?',
      message: 'Discard changes?',
      detail: 'You have unsaved changes. Discard them?',
      buttons: ['Keep Editing', 'Discard'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    .then(({ response }) => {
      const discard = response === 1;
      if (discard) hasUnsavedChanges = false;
      return discard;
    })
    .finally(() => {
      discardPrompt = null;
    });
  return discardPrompt;
}

/** Lets the app close without asking, so it never holds up a shutdown. */
function markSystemShuttingDown(): void {
  isSystemShuttingDown = true;
  // Another app can still cancel the shutdown, so go back to asking after a while
  setTimeout(() => {
    isSystemShuttingDown = false;
  }, 60_000).unref();
}

async function reloadWindow(ignoreCache: boolean): Promise<void> {
  if (!(await confirmDiscardChanges())) return;
  if (ignoreCache) mainWindow?.webContents.reloadIgnoringCache();
  else mainWindow?.webContents.reload();
}

async function createWindow(): Promise<void> {
  let bounds: LocalConfig['windowBounds'] | undefined;
  try {
    const cfg = await getConfigStore().load();
    bounds = cfg.windowBounds;
  } catch {
    // Do not block window creation on a config read error; keep defaults in memory without overwriting disk
  }
  const displayWorkAreas = screen.getAllDisplays().map((d) => d.workArea);
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  const resolvedBounds = resolveVisibleWindowBounds(bounds, displayWorkAreas, primaryWorkArea);

  mainWindow = new BrowserWindow({
    title: 'guitar-toolbox',
    width: resolvedBounds.width,
    height: resolvedBounds.height,
    x: resolvedBounds.x,
    y: resolvedBounds.y,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  if (bounds?.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Ask about unsaved edits, then persist window bounds on close
  mainWindow.on('close', (event) => {
    if (!mainWindow) return;
    if (mustAskBeforeDiscarding()) {
      event.preventDefault();
      void confirmDiscardChanges().then((discard) => {
        if (discard) mainWindow?.close();
      });
      return;
    }
    const isMaximized = mainWindow.isMaximized();
    const normalBounds = mainWindow.getNormalBounds();
    const store = getConfigStore();
    pendingBoundsSave = store
      .flushMetronomeSetup()
      .catch(() => {})
      .then(() =>
        store.update((current) => ({
          ...current,
          windowBounds: {
            width: Math.max(800, Math.round(normalBounds.width)),
            height: Math.max(600, Math.round(normalBounds.height)),
            x: Math.round(normalBounds.x),
            y: Math.round(normalBounds.y),
            isMaximized,
          },
        }))
      )
      .then(
        () => {},
        () => {}
      );
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    hasUnsavedChanges = false;
  });

  // Windows only. Other systems report a shutdown through powerMonitor.
  mainWindow.on('session-end', markSystemShuttingDown);

  // A new page, or a crashed one, no longer holds the edits
  mainWindow.webContents.on('did-navigate', () => {
    hasUnsavedChanges = false;
  });
  mainWindow.webContents.on('render-process-gone', () => {
    hasUnsavedChanges = false;
  });

  mainWindow.on('enter-full-screen', () => {
    mainWindow?.webContents.send('window:fullScreenChanged', true);
  });

  mainWindow.on('leave-full-screen', () => {
    mainWindow?.webContents.send('window:fullScreenChanged', false);
  });

  // Prevent WebRTC from bypassing the network block via non-proxied UDP
  mainWindow.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');

  // Disallow remote navigation, webviews, and popups
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (isAllowedNavigationUrl(targetUrl)) {
      return;
    }
    event.preventDefault();
  });

  const devOrigin = getAllowedDevOrigin();
  const devServerUrl = devOrigin ? process.env.VITE_DEV_SERVER_URL : undefined;
  if (devServerUrl) {
    await mainWindow.loadURL(devServerUrl);
  } else {
    await mainWindow.loadURL(APP_ENTRY_URL);
  }
}

/** Creates the window, sharing one attempt between overlapping requests. */
function openWindow(): Promise<void> {
  windowCreation ??= createWindow().finally(() => {
    windowCreation = null;
  });
  return windowCreation;
}

declare const __APP_BUILD_INFO__: AppBuildInfo | undefined;

function getAppVersionLabel(): string {
  const buildInfo: AppBuildInfo =
    typeof __APP_BUILD_INFO__ !== 'undefined'
      ? __APP_BUILD_INFO__
      : { isRelease: false, commit: null };
  return formatAppVersion(app.getVersion(), buildInfo);
}

function toAppConfigSnapshot(cfg: LocalConfig): AppConfigSnapshot {
  return {
    appVersion: getAppVersionLabel(),
    deviceId: cfg.deviceId,
    libraryPath: cfg.libraryPath,
    theme: cfg.theme,
    volume: cfg.volume,
    startTimerWithMetronome: cfg.startTimerWithMetronome,
    sidebarWidth: cfg.sidebarWidth,
    sortBy: cfg.sortBy,
    selectedSong: cfg.selectedSong,
    fretboardDisplay: cfg.fretboardDisplay,
    metronomeSetup: cfg.metronomeSetup,
  };
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:getConfig', async () => {
    const store = getConfigStore();
    await store.flushMetronomeSetup().catch(() => {});
    const cfg = await store.load();
    if (cfg.libraryPath) {
      approveLibraryPath(cfg.libraryPath);
    }
    return toAppConfigSnapshot(cfg);
  });

  ipcMain.handle('app:setTheme', async (_event, rawTheme: unknown) => {
    const theme = z.enum(['light', 'dark']).parse(rawTheme);
    const updated = await getConfigStore().update((curr) => ({ ...curr, theme }));
    return toAppConfigSnapshot(updated);
  });

  ipcMain.handle('app:setVolume', async (_event, rawVolume: unknown) => {
    const volume = z.number().min(0).max(1).parse(rawVolume);
    const updated = await getConfigStore().update((curr) => ({ ...curr, volume }));
    return toAppConfigSnapshot(updated);
  });

  ipcMain.handle('app:setStartTimerWithMetronome', async (_event, rawEnabled: unknown) => {
    const enabled = z.boolean().parse(rawEnabled);
    const updated = await getConfigStore().update((curr) => ({
      ...curr,
      startTimerWithMetronome: enabled,
    }));
    return toAppConfigSnapshot(updated);
  });

  ipcMain.handle('app:setSidebarWidth', async (_event, rawWidth: unknown) => {
    const sidebarWidth = SidebarWidthSchema.parse(rawWidth);
    await getConfigStore().update((curr) => ({ ...curr, sidebarWidth }));
  });

  ipcMain.handle('app:setSortBy', async (_event, rawSortBy: unknown) => {
    const sortBy = SongSortBySchema.parse(rawSortBy);
    await getConfigStore().update((curr) => ({ ...curr, sortBy }));
  });

  ipcMain.handle('app:setSelectedSong', async (_event, rawSelectedSong: unknown) => {
    const selectedSong = SelectedSongRefSchema.nullable().parse(rawSelectedSong);
    await getConfigStore().update((curr) => ({ ...curr, selectedSong }));
  });

  ipcMain.handle('app:setFretboardDisplay', async (_event, rawDisplay: unknown) => {
    const fretboardDisplay = FretboardDisplayOptionsSchema.parse(rawDisplay);
    await getConfigStore().update((curr) => ({ ...curr, fretboardDisplay }));
  });

  ipcMain.handle('app:setMetronomeSetup', (_event, rawSetup: unknown) => {
    const metronomeSetup = SavedMetronomeSetupSchema.parse(rawSetup);
    getConfigStore().scheduleMetronomeSetupSave(metronomeSetup);
  });

  ipcMain.handle('library:chooseFolder', async () => {
    const win = mainWindow ?? undefined;
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Open Existing Guitar Library Folder',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Open Existing Guitar Library Folder',
          properties: ['openDirectory'],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = result.filePaths[0] ?? null;
    if (chosen) {
      approveLibraryPath(chosen);
    }
    return chosen;
  });

  ipcMain.handle('library:chooseCreateFolder', async () => {
    const win = mainWindow ?? undefined;
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Choose Folder for New Guitar Library',
          properties: ['openDirectory', 'createDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Choose Folder for New Guitar Library',
          properties: ['openDirectory', 'createDirectory'],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = result.filePaths[0] ?? null;
    if (chosen) {
      const resolved = approveLibraryPath(chosen);
      approvedCreatePaths.add(resolved);
    }
    return chosen;
  });

  ipcMain.handle('library:confirmFolder', async (_event, rawPath: unknown) => {
    const trimmed = z.string().trim().min(1).parse(rawPath);
    await ensureSavedLibraryApproved();
    const resolved = path.resolve(trimmed);
    if (approvedLibraryPaths.has(resolved)) {
      return true;
    }
    if (isTestIpcEnabled()) {
      approveLibraryPath(resolved);
      return true;
    }
    const win = mainWindow ?? undefined;
    const dialogOptions = {
      type: 'question' as const,
      title: 'Open Library Folder',
      message: 'Open this folder as a guitar-toolbox library?',
      detail: resolved,
      buttons: ['Cancel', 'Open Folder'],
      defaultId: 0,
      cancelId: 0,
    };
    const response = win
      ? await dialog.showMessageBox(win, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);
    if (response.response === 1) {
      approveLibraryPath(resolved);
      return true;
    }
    return false;
  });

  ipcMain.handle('library:confirmCreate', async (_event, rawPath: unknown) => {
    const trimmed = z.string().trim().min(1).parse(rawPath);
    const resolved = path.resolve(trimmed);
    if (isTestIpcEnabled()) {
      approveLibraryPath(resolved);
      approvedCreatePaths.add(resolved);
      return true;
    }
    const win = mainWindow ?? undefined;
    const dialogOptions = {
      type: 'question' as const,
      title: 'Create New Library',
      message: 'Create a new guitar-toolbox library in this folder?',
      detail: resolved,
      buttons: ['Cancel', 'Create Library'],
      defaultId: 0,
      cancelId: 0,
    };
    const response = win
      ? await dialog.showMessageBox(win, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);
    if (response.response === 1) {
      approveLibraryPath(resolved);
      approvedCreatePaths.add(resolved);
      return true;
    }
    return false;
  });

  ipcMain.handle(
    'library:open',
    async (_event, rawPath: unknown, rawOptions?: unknown) => {
      const libraryPath = z.string().trim().min(1).parse(rawPath);
      const options = z
        .object({
          force: z.boolean().optional(),
          createIfMissing: z.boolean().optional(),
        })
        .optional()
        .parse(rawOptions);
      await ensureSavedLibraryApproved();
      const resolved = path.resolve(libraryPath);
      if (!approvedLibraryPaths.has(resolved)) {
        return {
          status: 'error' as const,
          message:
            'This folder has not been approved. Choose or confirm the library folder before opening it.',
        };
      }
      const createIfMissing = Boolean(options?.createIfMissing);
      if (createIfMissing && !approvedCreatePaths.has(resolved)) {
        return {
          status: 'error' as const,
          message: 'Creating a library at this folder has not been confirmed.',
        };
      }
      if (options?.force && !lockedLibraryPaths.has(resolved)) {
        return {
          status: 'error' as const,
          message: 'Force-opening a library is only allowed after a lock warning for that folder.',
        };
      }
      const store = await getLibraryStore();
      const allowForce = Boolean(options?.force && lockedLibraryPaths.has(resolved));
      const result = await store.open(resolved, { force: allowForce, createIfMissing });
      approvedCreatePaths.delete(resolved);
      if (result.status === 'locked') {
        lockedLibraryPaths.add(resolved);
      } else {
        lockedLibraryPaths.delete(resolved);
      }
      if (result.status === 'opened') {
        approveLibraryPath(result.state.libraryPath);
        await getConfigStore().update((curr) => ({
          ...curr,
          libraryPath: result.state.libraryPath,
        }));
      }
      return result;
    }
  );

  ipcMain.handle('library:reload', async () => {
    const store = await getLibraryStore();
    return store.reload();
  });

  ipcMain.handle('library:close', async () => {
    const store = await getLibraryStore();
    await store.close();
  });

  ipcMain.handle('settings:retryLoad', async () => {
    const store = await getLibraryStore();
    return store.retryLoadSettings();
  });

  ipcMain.handle('settings:reset', async () => {
    const store = await getLibraryStore();
    return store.resetSettings();
  });

  ipcMain.handle('library:pickAndImportPdf', async () => {
    const win = mainWindow ?? undefined;
    const dialogResult = win
      ? await dialog.showOpenDialog(win, {
          title: 'Import PDF',
          properties: ['openFile'],
          filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
        })
      : await dialog.showOpenDialog({
          title: 'Import PDF',
          properties: ['openFile'],
          filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
        });

    if (dialogResult.canceled || dialogResult.filePaths.length === 0) {
      return { status: 'cancelled' as const };
    }
    const filePath = dialogResult.filePaths[0];
    if (!filePath) {
      return { status: 'cancelled' as const };
    }
    const store = await getLibraryStore();
    mainWindow?.webContents.send('library:importStarted');
    return store.importPdf(filePath);
  });

  if (isTestIpcEnabled()) {
    ipcMain.handle('library:importPdfFromPath', async (_event, rawFilePath: unknown) => {
      const filePath = z.string().min(1).parse(rawFilePath);
      const store = await getLibraryStore();
      return store.importPdf(filePath);
    });
  }

  ipcMain.handle('library:readDocumentPdfBytes', async (_event, rawDocId: unknown) => {
    const docId = SafeIdSchema.parse(rawDocId);
    const store = await getLibraryStore();
    return store.readDocumentPdfBytes(docId);
  });

  ipcMain.handle('library:getDocumentPdfInfo', async (_event, rawDocId: unknown) => {
    const docId = SafeIdSchema.parse(rawDocId);
    const store = await getLibraryStore();
    return store.getDocumentPdfInfo(docId);
  });

  ipcMain.handle(
    'library:readDocumentPdfRange',
    async (_event, rawDocId: unknown, rawStart: unknown, rawEnd: unknown) => {
      const docId = SafeIdSchema.parse(rawDocId);
      const start = z.number().int().min(0).parse(rawStart);
      const end = z.number().int().min(0).parse(rawEnd);
      const store = await getLibraryStore();
      return store.readDocumentPdfRange(docId, start, end);
    }
  );

  ipcMain.handle('song:getViewState', async (_event, rawSongId: unknown) => {
    const songId = SafeIdSchema.parse(rawSongId);
    const cfg = await getConfigStore().load();
    return cfg.songViewState[songId] ?? null;
  });

  ipcMain.handle('song:saveViewState', async (_event, rawSongId: unknown, rawState: unknown) => {
    const songId = SafeIdSchema.parse(rawSongId);
    const viewState = SongViewStateSchema.parse(rawState);
    await getConfigStore().update((curr) => ({
      ...curr,
      songViewState: {
        ...curr.songViewState,
        [songId]: viewState,
      },
    }));
  });

  ipcMain.handle('window:isFullScreen', () => {
    return mainWindow?.isFullScreen() ?? false;
  });

  ipcMain.handle('window:setFullScreen', (_event, rawEnabled: unknown) => {
    const enabled = z.boolean().parse(rawEnabled);
    if (!mainWindow) return false;
    mainWindow.setFullScreen(enabled);
    return mainWindow.isFullScreen();
  });

  ipcMain.handle('window:setUnsavedChanges', (_event, rawValue: unknown) => {
    hasUnsavedChanges = z.boolean().parse(rawValue);
  });

  ipcMain.handle('song:create', async (_event, rawInput: unknown) => {
    const input = CreateSongInputSchema.parse(rawInput);
    const store = await getLibraryStore();
    return store.createSong(input);
  });

  ipcMain.handle('song:update', async (_event, rawInput: unknown) => {
    const input = UpdateSongInputSchema.parse(rawInput);
    const store = await getLibraryStore();
    return store.updateSong(input);
  });

  ipcMain.handle('song:setArchived', async (_event, rawSongId: unknown, rawArchived: unknown) => {
    const songId = SafeIdSchema.parse(rawSongId);
    const archived = z.boolean().parse(rawArchived);
    const store = await getLibraryStore();
    return store.setSongArchived(songId, archived);
  });

  ipcMain.handle('song:delete', async (_event, rawSongId: unknown) => {
    const songId = SafeIdSchema.parse(rawSongId);
    const store = await getLibraryStore();
    await store.deleteSong(songId);
  });

  ipcMain.handle('metronome:savePreset', async (_event, rawInput: unknown) => {
    const input = SaveMetronomePresetInputSchema.parse(rawInput);
    const store = await getLibraryStore();
    return store.saveMetronomePreset(input);
  });

  ipcMain.handle('metronome:renamePreset', async (_event, rawId: unknown, rawName: unknown) => {
    const presetId = SafeIdSchema.parse(rawId);
    const name = z.string().trim().min(1).max(80).parse(rawName);
    const store = await getLibraryStore();
    return store.renameMetronomePreset(presetId, name);
  });

  ipcMain.handle('metronome:deletePreset', async (_event, rawId: unknown) => {
    const presetId = SafeIdSchema.parse(rawId);
    const store = await getLibraryStore();
    return store.deleteMetronomePreset(presetId);
  });

  ipcMain.handle('tuning:saveCustom', async (_event, rawInput: unknown) => {
    const input = SaveCustomTuningInputSchema.parse(rawInput);
    const store = await getLibraryStore();
    return store.saveCustomTuning(input);
  });

  ipcMain.handle('tuning:deleteCustom', async (_event, rawId: unknown) => {
    const tuningId = SafeIdSchema.parse(rawId);
    const store = await getLibraryStore();
    return store.deleteCustomTuning(tuningId);
  });

  async function saveOrQueuePracticeRecords(records: PracticeRecord[]) {
    const store = await getLibraryStore();
    const state = store.getState();
    if (!state) {
      throw new Error('No library is currently open.');
    }
    const localPractice = getPracticeStore();
    const libraryRef = toLibraryRef(state);
    let merged: PracticeRecord[];
    try {
      merged = await store.appendPracticeRecords(records);
    } catch (err) {
      // Retrying can't resolve a conflict, so report it instead of queueing
      if (err instanceof PracticeRecordConflictError) throw err;
      await localPractice.enqueuePending(libraryRef, records);
      return {
        status: 'queued' as const,
        records: state.practiceRecords,
        ...(await localPractice.getPendingStatus(libraryRef)),
        errorMessage:
          err instanceof Error ? err.message : 'Could not reach the library folder to save.',
      };
    }
    // The records are saved, so a queue problem must not look like a failed save
    await localPractice.removeReplaced(libraryRef, records).catch((err: unknown) => {
      console.error('Could not remove replaced practice records from the queue:', err);
    });
    const queue = await localPractice
      .getPendingStatus(libraryRef)
      .catch(() => ({ pendingCount: 0, conflicts: [] }));
    return { status: 'saved' as const, records: merged, ...queue };
  }

  ipcMain.handle('practice:saveRecords', async (_event, rawInputs: unknown) => {
    const inputs = z.array(SavePracticeRecordInputSchema).min(1).parse(rawInputs);
    const store = await getLibraryStore();
    const records = store.buildNewPracticeRecords(inputs);
    return saveOrQueuePracticeRecords(records);
  });

  ipcMain.handle('practice:updateRecord', async (_event, rawInput: unknown) => {
    const input = UpdatePracticeRecordInputSchema.parse(rawInput);
    const store = await getLibraryStore();
    const record = store.buildUpdatedPracticeRecord(input);
    return saveOrQueuePracticeRecords([record]);
  });

  ipcMain.handle('practice:deleteRecord', async (_event, rawRecordId: unknown) => {
    const recordId = SafeIdSchema.parse(rawRecordId);
    const store = await getLibraryStore();
    const record = store.buildDeletedPracticeRecord(recordId);
    return saveOrQueuePracticeRecords([record]);
  });

  ipcMain.handle('practice:getPendingStatus', async () => {
    const store = await getLibraryStore();
    const state = store.getState();
    if (!state) return { pendingCount: 0, conflicts: [] };
    return getPracticeStore().getPendingStatus(toLibraryRef(state));
  });

  ipcMain.handle('practice:discardConflicts', async (_event, rawVersions: unknown) => {
    const versions = z.array(PracticeRecordVersionSchema).min(1).parse(rawVersions);
    const store = await getLibraryStore();
    const state = store.getState();
    if (!state) {
      throw new Error('No library is currently open.');
    }
    const libraryRef = toLibraryRef(state);
    await getPracticeStore().discardConflicts(libraryRef, versions);
    return getPracticeStore().getPendingStatus(libraryRef);
  });

  ipcMain.handle('practice:flushPending', async () => {
    const store = await getLibraryStore();
    const state = store.getState();
    if (!state) {
      return { flushedCount: 0, pendingCount: 0, conflicts: [] };
    }
    const localPractice = getPracticeStore();
    const libraryRef = toLibraryRef(state);
    const matching = await localPractice.loadPendingForLibrary(libraryRef);
    if (matching.length === 0) {
      return { flushedCount: 0, ...(await localPractice.getPendingStatus(libraryRef)) };
    }

    try {
      let records = matching.map((e) => e.record);
      let merged: PracticeRecord[];
      try {
        merged = await store.appendPracticeRecords(records);
      } catch (err) {
        if (!(err instanceof PracticeRecordConflictError)) throw err;
        // Save the rest. The conflicting records stay queued until the user discards them.
        const isConflicting = (r: PracticeRecord) =>
          err.conflictingKeys.has(getPracticeRecordKey(r));
        await localPractice.markConflicts(libraryRef, records.filter(isConflicting));
        records = records.filter((r) => !isConflicting(r));
        merged = await store.appendPracticeRecords(records);
      }
      await localPractice.removeReplaced(libraryRef, records);
      const updatedState = store.getState();
      return {
        flushedCount: records.length,
        ...(await localPractice.getPendingStatus(libraryRef)),
        practiceRecords: merged,
        lastPractisedBpmBySongId: updatedState?.lastPractisedBpmBySongId ?? {},
        songIdsWithHistory: updatedState?.songIdsWithHistory ?? [],
      };
    } catch (err) {
      return {
        flushedCount: 0,
        ...(await localPractice.getPendingStatus(libraryRef)),
        errorMessage:
          err instanceof Error ? err.message : 'Library folder is still unreachable.',
      };
    }
  });

  ipcMain.handle('practice:loadRecovery', async (_event, rawLibrary: unknown) => {
    return getPracticeStore().loadRecovery(LibraryRefSchema.parse(rawLibrary));
  });

  ipcMain.handle('practice:saveRecovery', async (_event, rawSnapshot: unknown) => {
    const snapshot = RecoverySnapshotSchema.parse(rawSnapshot);
    await getPracticeStore().saveRecovery(snapshot);
  });

  ipcMain.handle('practice:clearRecovery', async (_event, rawLibrary: unknown) => {
    await getPracticeStore().clearRecovery(LibraryRefSchema.parse(rawLibrary));
  });

  if (isTestIpcEnabled()) {
    ipcMain.handle('test:simulatePowerSuspend', (_event, rawSuspendMs?: unknown) => {
      const suspendMs =
        typeof rawSuspendMs === 'number' && Number.isFinite(rawSuspendMs)
          ? rawSuspendMs
          : Date.now();
      mainWindow?.webContents.send('power:suspend', suspendMs);
    });
    ipcMain.handle('test:simulatePowerResume', async () => {
      await libraryStore?.refreshLockOnce().catch(() => {});
    });
  }
}

app.whenReady().then(async () => {
  if (!isPrimaryInstance) return;

  // Serve renderer assets exclusively from the custom app:// protocol
  protocol.handle('app', handleAppProtocolRequest);

  // Disable built-in spellchecker so Chromium never downloads dictionaries
  session.defaultSession.setSpellCheckerEnabled(false);

  // Route any non-app:// network traffic (including WebRTC TURN over TCP) to a dead proxy
  if (!getAllowedDevOrigin()) {
    await session.defaultSession.setProxy({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:9',
      proxyBypassRules: '<-loopback>',
    });
  }

  // Deny all unneeded browser permission requests (camera, mic, geolocation, notifications, etc.)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  session.defaultSession.setPermissionCheckHandler(() => false);

  // Block any remote network requests from the renderer
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedRequestUrl(details.url) });
  });

  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildAppMenuTemplate({
        isMac: process.platform === 'darwin',
        onReload: app.isPackaged ? null : (ignoreCache) => void reloadWindow(ignoreCache),
      })
    )
  );

  registerIpcHandlers();

  powerMonitor.on('suspend', () => {
    mainWindow?.webContents.send('power:suspend', Date.now());
  });

  // macOS and Linux
  powerMonitor.on('shutdown', markSystemShuttingDown);

  powerMonitor.on('resume', () => {
    void libraryStore?.refreshLockOnce().catch(() => {});
  });

  canReopenWindow = true;
  try {
    await openWindow();
  } catch (err) {
    dialog.showErrorBox(
      'Unable to start guitar-toolbox',
      err instanceof Error ? err.message : 'An unexpected error occurred while opening the window.'
    );
    app.quit();
    return;
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void openWindow().catch(() => {});
    }
  });
});

app.on('before-quit', (event) => {
  // Ask first: the steps below release the library lock before the window closes
  if (mustAskBeforeDiscarding()) {
    event.preventDefault();
    void confirmDiscardChanges().then((discard) => {
      if (discard) app.quit();
    });
    return;
  }
  canReopenWindow = false;
  if (isCleaningUp || !libraryStore) {
    return;
  }
  event.preventDefault();
  isCleaningUp = true;
  libraryStore
    .close()
    .catch(() => {})
    .finally(() => {
      app.quit();
    });
});

// Closing the last window quits the app on Windows, so wait for the window bounds to reach disk
app.on('will-quit', (event) => {
  if (!pendingBoundsSave) return;
  event.preventDefault();
  void pendingBoundsSave.finally(() => {
    pendingBoundsSave = null;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
