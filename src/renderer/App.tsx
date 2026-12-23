import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BUILT_IN_TUNINGS, SCALES } from '../core/constants';
import type {
  CreateSongInput,
  LibraryState,
  OpenLibraryResult,
  UpdateSongInput,
} from '../core/ipc';
import type { DocumentRecord, LibraryLock, SongRecord } from '../core/schemas';
import { filterAndSortSongs, type SongSortBy } from '../core/songFilter';
import { SongEditorModal } from './components/SongEditorModal';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [initializing, setInitializing] = useState(true);
  const [library, setLibrary] = useState<LibraryState | null>(null);
  const [manualPath, setManualPath] = useState('');
  const [openError, setOpenError] = useState<string | null>(null);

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
  const [editorState, setEditorState] = useState<
    | { mode: 'create'; initialDocumentId?: string }
    | { mode: 'edit'; song: SongRecord }
    | null
  >(null);

  // UI state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SongSortBy>('title');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);
  const [selectedSectionId, setSelectedSectionId] = useState<string>('');
  const [damagedExpanded, setDamagedExpanded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  const handleOpenResult = useCallback((result: OpenLibraryResult) => {
    setOpenError(null);
    setLockPrompt(null);
    setNewerSchemaPrompt(null);
    setActionError(null);

    if (result.status === 'opened') {
      setLibrary(result.state);
      setManualPath(result.state.libraryPath);
      setSelectedSongId((prev) =>
        prev && result.state.songs.some((s) => s.id === prev) ? prev : null
      );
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
    setOpenError(result.message);
  }, []);

  const openLibraryPath = useCallback(
    async (targetPath: string, force = false) => {
      const trimmed = targetPath.trim();
      if (!trimmed) return;
      const result = await window.guitarToolbox.openLibrary(trimmed, { force });
      handleOpenResult(result);
    },
    [handleOpenResult]
  );

  // Boot: load local config and reopen saved library if present
  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const cfg = await window.guitarToolbox.getAppConfig();
        if (!active) return;
        setTheme(cfg.theme);
        if (cfg.libraryPath) {
          setManualPath(cfg.libraryPath);
          const result = await window.guitarToolbox.openLibrary(cfg.libraryPath);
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

  // Keyboard shortcut: L toggles library sidebar (never while typing)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (editorState || lockPrompt || duplicateDocPrompt || deleteConfirmSong) return;
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        setSidebarOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editorState, lockPrompt, duplicateDocPrompt, deleteConfirmSong]);

  const visibleSongs = useMemo(() => {
    if (!library) return [];
    return filterAndSortSongs(library.songs, {
      query: searchQuery,
      includeArchived,
      sortBy,
    });
  }, [library, searchQuery, includeArchived, sortBy]);

  const selectedSong = useMemo(() => {
    if (!library || !selectedSongId) return null;
    return library.songs.find((s) => s.id === selectedSongId) ?? null;
  }, [library, selectedSongId]);

  const selectedDocument = useMemo(() => {
    if (!library || !selectedSong) return null;
    const docId = selectedSong.attachments[0]?.documentId;
    return library.documents.find((d) => d.id === docId) ?? null;
  }, [library, selectedSong]);

  const songHasHistory = useMemo(() => {
    if (!library || !selectedSong) return false;
    return library.songIdsWithHistory.includes(selectedSong.id);
  }, [library, selectedSong]);

  const handleChooseFolder = async () => {
    const folder = await window.guitarToolbox.chooseLibraryFolder();
    if (folder) {
      setManualPath(folder);
      await openLibraryPath(folder);
    }
  };

  const handleSwitchLibrary = async () => {
    await window.guitarToolbox.closeLibrary();
    setLibrary(null);
    setSelectedSongId(null);
    setSelectedSectionId('');
  };

  const handleToggleTheme = async () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    await window.guitarToolbox.setTheme(next);
  };

  const handleImportPdf = async () => {
    setActionError(null);
    const result = await window.guitarToolbox.pickAndImportPdf();
    if (result.status === 'cancelled') return;
    if (result.status === 'error') {
      setActionError(result.message);
      return;
    }
    if (result.status === 'duplicate') {
      setDuplicateDocPrompt(result.existingDocument);
      return;
    }
    // Refresh local library state with the new document and open Song Editor
    setLibrary((prev) =>
      prev ? { ...prev, documents: [...prev.documents, result.document] } : prev
    );
    setEditorState({ mode: 'create', initialDocumentId: result.document.id });
  };

  const handleSaveCreateSong = async (input: CreateSongInput, addAnother: boolean) => {
    const created = await window.guitarToolbox.createSong(input);
    setLibrary((prev) => (prev ? { ...prev, songs: [...prev.songs, created] } : prev));
    setSelectedSongId(created.id);
    setSelectedSectionId('');
    if (!addAnother) {
      setEditorState(null);
    }
  };

  const handleSaveEditSong = async (input: UpdateSongInput) => {
    const updated = await window.guitarToolbox.updateSong(input);
    setLibrary((prev) =>
      prev
        ? { ...prev, songs: prev.songs.map((s) => (s.id === updated.id ? updated : s)) }
        : prev
    );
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

  const isReadOnly = Boolean(library?.readOnlyReason);

  const scaleName = selectedSong?.key
    ? (SCALES.find((s) => s.id === selectedSong.key?.scaleId)?.name ?? selectedSong.key.scaleId)
    : null;
  const tuningMeta = selectedSong?.tuningId
    ? BUILT_IN_TUNINGS.find((t) => t.id === selectedSong.tuningId)
    : null;

  return (
    <div className="app-shell">
      <div className="app-workspace">
        {library && sidebarOpen && (
          <aside className="sidebar" aria-label="Library">
            <div className="sidebar-header">
              <div className="sidebar-title-row">
                <h2 className="sidebar-title">Library ({library.songs.length})</h2>
                <div className="sidebar-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={isReadOnly}
                    onClick={() => void handleImportPdf()}
                  >
                    Import PDF
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isReadOnly || library.documents.length === 0}
                    title={
                      library.documents.length === 0
                        ? 'Import a PDF first'
                        : 'Add another song from an imported PDF'
                    }
                    onClick={() => setEditorState({ mode: 'create' })}
                  >
                    + Song
                  </button>
                </div>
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
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    Sort:
                    <select
                      className="select"
                      aria-label="Sort songs"
                      style={{ width: 'auto', padding: '2px 6px' }}
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SongSortBy)}
                    >
                      <option value="title">Title</option>
                      <option value="artist">Artist</option>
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
                <div className="muted" style={{ padding: 14, fontSize: 13 }}>
                  {library.songs.length === 0
                    ? 'No songs yet. Import a PDF to get started.'
                    : 'No songs match your filter.'}
                </div>
              ) : (
                visibleSongs.map((song) => {
                  const att = song.attachments[0];
                  const pageCount = att ? att.endPage - att.startPage + 1 : 0;
                  return (
                    <button
                      key={song.id}
                      type="button"
                      className={`song-item ${selectedSongId === song.id ? 'selected' : ''}`}
                      onClick={() => {
                        setSelectedSongId(song.id);
                        setSelectedSectionId('');
                      }}
                    >
                      <div className="song-item-title-row">
                        <span className="song-item-title">{song.title}</span>
                        {song.archived && <span className="badge badge-archived">Archived</span>}
                      </div>
                      <span className="song-item-meta">
                        {song.artist ? `${song.artist} · ` : ''}
                        {att ? `pp. ${att.startPage}–${att.endPage} (${pageCount}p)` : ''}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        )}

        <main className="main-pane">
          {library && library.readOnlyReason && (
            <div className="banner" role="alert">
              <strong>Read-only mode:</strong> {library.readOnlyReason}
            </div>
          )}

          {library && library.damagedFiles.length > 0 && (
            <div className="banner" role="alert" data-testid="damaged-files-banner">
              <div className="banner-header">
                <span>
                  <strong>
                    {library.damagedFiles.length}{' '}
                    {library.damagedFiles.length === 1 ? 'damaged file was' : 'damaged files were'}{' '}
                    skipped
                  </strong>{' '}
                  and left untouched on disk. All other library files loaded normally.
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

          {actionError && (
            <div className="banner" role="alert">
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

          <div className="main-scroll">
            {initializing ? (
              <div className="center-card">
                <h2>Loading guitar-toolbox…</h2>
              </div>
            ) : !library ? (
              <div className="center-card" data-testid="welcome-card">
                <h1>guitar-toolbox</h1>
                <p className="muted">
                  Choose an existing shared library folder or create a new one. Your library
                  location is remembered separately on each computer.
                </p>

                {openError && (
                  <div className="banner" role="alert" style={{ marginBottom: 12, borderRadius: 6 }}>
                    {openError}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 18 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleChooseFolder()}
                  >
                    Choose or Create Library Folder…
                  </button>

                  <div className="form-field">
                    <label htmlFor="manual-library-path">Or enter a library folder path</label>
                    <div style={{ display: 'flex', gap: 8 }}>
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
                        onClick={() => void openLibraryPath(manualPath)}
                      >
                        Open
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : !selectedSong ? (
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
                <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={isReadOnly}
                    onClick={() => void handleImportPdf()}
                  >
                    Import PDF
                  </button>
                  {library.documents.length > 0 && (
                    <button
                      type="button"
                      className="btn"
                      disabled={isReadOnly}
                      onClick={() => setEditorState({ mode: 'create' })}
                    >
                      Add Song from Existing PDF
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="song-detail" data-testid="song-detail">
                <div className="song-detail-header">
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <h1>{selectedSong.title}</h1>
                      {selectedSong.archived && (
                        <span className="badge badge-archived">Archived</span>
                      )}
                    </div>
                    {selectedSong.artist && (
                      <div className="muted" style={{ fontSize: 16, marginTop: 2 }}>
                        {selectedSong.artist}
                      </div>
                    )}
                  </div>
                  <div className="song-detail-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={isReadOnly}
                      onClick={() => setEditorState({ mode: 'edit', song: selectedSong })}
                    >
                      Edit Song
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={isReadOnly}
                      onClick={() => void handleToggleArchive(selectedSong)}
                    >
                      {selectedSong.archived ? 'Unarchive' : 'Archive'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={isReadOnly || songHasHistory}
                      title={
                        songHasHistory
                          ? 'Songs with practice history cannot be permanently deleted; archive instead.'
                          : 'Permanently delete this song'
                      }
                      onClick={() => setDeleteConfirmSong(selectedSong)}
                    >
                      Delete
                    </button>
                  </div>
                </div>

                <div className="detail-grid">
                  <div className="detail-card">
                    <div className="detail-label">PDF Pages</div>
                    <div className="detail-value">
                      {selectedSong.attachments[0]
                        ? `Pages ${selectedSong.attachments[0].startPage}–${selectedSong.attachments[0].endPage} (${
                            selectedSong.attachments[0].endPage -
                            selectedSong.attachments[0].startPage +
                            1
                          } pages)`
                        : 'None'}
                    </div>
                    {selectedDocument && (
                      <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                        {selectedDocument.originalFileName} ({selectedDocument.storedRelativePath})
                      </div>
                    )}
                  </div>

                  <div className="detail-card">
                    <div className="detail-label">Key &amp; Scale</div>
                    <div className="detail-value">
                      {selectedSong.key ? `${selectedSong.key.tonic} ${scaleName}` : 'Not set'}
                    </div>
                  </div>

                  <div className="detail-card">
                    <div className="detail-label">Tuning &amp; Capo</div>
                    <div className="detail-value">
                      {tuningMeta ? tuningMeta.name : selectedSong.tuningId ?? 'Not set'}
                      {selectedSong.capo > 0 ? ` · Capo ${selectedSong.capo}` : ''}
                    </div>
                    {tuningMeta && (
                      <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                        {tuningMeta.notes}
                      </div>
                    )}
                  </div>

                  <div className="detail-card">
                    <div className="detail-label">Tempo &amp; Time</div>
                    <div className="detail-value">
                      {selectedSong.targetBpm ? `${selectedSong.targetBpm} BPM` : 'No target'}
                      {selectedSong.timeSignature
                        ? ` · ${selectedSong.timeSignature.beats}/${selectedSong.timeSignature.unit}`
                        : ''}
                    </div>
                  </div>
                </div>

                {selectedSong.sections.length > 0 && (
                  <div className="detail-card">
                    <div className="detail-label" style={{ marginBottom: 8 }}>
                      Sections
                    </div>
                    <table className="sections-table">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Page</th>
                          <th>Target BPM</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedSong.sections.map((sec) => (
                          <tr key={sec.id}>
                            <td>{sec.name}</td>
                            <td>{sec.page != null ? `Page ${sec.page}` : '—'}</td>
                            <td>{sec.targetBpm != null ? `${sec.targetBpm} BPM` : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {selectedSong.notes && (
                  <div className="detail-card">
                    <div className="detail-label">Notes</div>
                    <div style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{selectedSong.notes}</div>
                  </div>
                )}

                <div className="reader-placeholder">
                  <strong>PDF reader placeholder</strong>
                  <div style={{ marginTop: 4 }}>
                    The PDF reader for pages{' '}
                    {selectedSong.attachments[0]
                      ? `${selectedSong.attachments[0].startPage}–${selectedSong.attachments[0].endPage}`
                      : ''}{' '}
                    is not available yet.
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>
      </div>

      <footer className="bottom-bar">
        <div className="bottom-bar-group">
          {library && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSidebarOpen((v) => !v)}
                title="Show or hide library (L)"
              >
                {sidebarOpen ? 'Hide Library' : 'Show Library'}
              </button>
              <div className="bottom-divider" />
            </>
          )}
          <span className="muted">Metronome (coming soon)</span>
          <div className="bottom-divider" />
          {selectedSong && selectedSong.sections.length > 0 ? (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="muted">Section:</span>
              <select
                className="select"
                style={{ width: 'auto', padding: '2px 8px' }}
                value={selectedSectionId}
                onChange={(e) => setSelectedSectionId(e.target.value)}
              >
                <option value="">Whole song</option>
                {selectedSong.sections.map((sec) => (
                  <option key={sec.id} value={sec.id}>
                    {sec.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="muted">Section: —</span>
          )}
          <div className="bottom-divider" />
          <span className="muted">Timer (coming soon)</span>
        </div>

        <div className="bottom-bar-group">
          {library && (
            <>
              <span className="library-path-pill" title={library.libraryPath}>
                {library.libraryPath}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleSwitchLibrary()}
              >
                Switch Library
              </button>
              <div className="bottom-divider" />
            </>
          )}
          <button type="button" className="btn btn-sm" onClick={() => void handleToggleTheme()}>
            {theme === 'light' ? 'Dark Theme' : 'Light Theme'}
          </button>
        </div>
      </footer>

      {editorState && library && (
        <SongEditorModal
          mode={editorState.mode}
          documents={library.documents}
          initialDocumentId={
            editorState.mode === 'create' ? editorState.initialDocumentId : undefined
          }
          initialSong={editorState.mode === 'edit' ? editorState.song : undefined}
          onClose={() => setEditorState(null)}
          onSaveCreate={handleSaveCreateSong}
          onSaveEdit={handleSaveEditSong}
        />
      )}

      {lockPrompt && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Library in use">
          <div className="modal modal-sm">
            <div className="modal-header">
              <h2>Library Is Already Open</h2>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0 }}>
                This library appears to be open on another computer:
              </p>
              <div className="detail-card">
                <div>
                  <strong>Computer:</strong> {lockPrompt.lock.hostname} ({lockPrompt.lock.platform})
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  Last active: {new Date(lockPrompt.lock.refreshedAt).toLocaleString()}
                </div>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Opening the same library on two computers at once is not supported. Close the app on
                the other computer first, or open anyway if it crashed.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setLockPrompt(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void openLibraryPath(lockPrompt.libraryPath, true)}
              >
                Open Anyway
              </button>
            </div>
          </div>
        </div>
      )}

      {newerSchemaPrompt && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Update required">
          <div className="modal modal-sm">
            <div className="modal-header">
              <h2>Newer Library Format</h2>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0 }}>
                The library at <code>{newerSchemaPrompt.libraryPath}</code> uses schema version{' '}
                <strong>{newerSchemaPrompt.foundVersion}</strong>, which is newer than this version
                of guitar-toolbox supports.
              </p>
              <p className="muted" style={{ margin: 0 }}>
                To protect your data, no changes were written. Please update guitar-toolbox and try
                again.
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setNewerSchemaPrompt(null)}
              >
                OK
              </button>
            </div>
          </div>
        </div>
      )}

      {duplicateDocPrompt && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Duplicate PDF">
          <div className="modal modal-sm">
            <div className="modal-header">
              <h2>PDF Already in Library</h2>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0 }}>
                This exact PDF is already imported as{' '}
                <strong>{duplicateDocPrompt.originalFileName}</strong> (
                {duplicateDocPrompt.pageCount}{' '}
                {duplicateDocPrompt.pageCount === 1 ? 'page' : 'pages'}).
              </p>
              <p className="muted" style={{ margin: 0 }}>
                You can add multiple songs from the same PDF without importing another copy.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setDuplicateDocPrompt(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const docId = duplicateDocPrompt.id;
                  setDuplicateDocPrompt(null);
                  setEditorState({ mode: 'create', initialDocumentId: docId });
                }}
              >
                Use Existing Copy
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteConfirmSong && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Delete Song">
          <div className="modal modal-sm">
            <div className="modal-header">
              <h2>Delete Song Permanently?</h2>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0 }}>
                Are you sure you want to permanently delete{' '}
                <strong>{deleteConfirmSong.title}</strong>? The imported PDF file will remain in the
                library.
              </p>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn" onClick={() => setDeleteConfirmSong(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmDelete()}
              >
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
