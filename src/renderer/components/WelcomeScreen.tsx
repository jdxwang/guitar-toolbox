import React from 'react';

export interface WelcomeScreenProps {
  missingLibrary: { libraryPath: string; reason: string } | null;
  openError: string | null;
  manualPath: string;
  onManualPathChange: (value: string) => void;
  onRetryMissingLibrary: (libraryPath: string) => void;
  onChooseFolder: () => void;
  onChooseCreateFolder: () => void;
  onOpenManualPath: (targetPath: string) => void;
  onCreateManualPath: (targetPath: string) => void;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  missingLibrary,
  openError,
  manualPath,
  onManualPathChange,
  onRetryMissingLibrary,
  onChooseFolder,
  onChooseCreateFolder,
  onOpenManualPath,
  onCreateManualPath,
}) => (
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
            onClick={() => onRetryMissingLibrary(missingLibrary.libraryPath)}
          >
            Retry
          </button>
          <button type="button" className="btn" onClick={onChooseFolder}>
            Choose Another Folder…
          </button>
        </div>
      </div>
    ) : (
      <p className="muted">
        Choose an existing shared library folder or create a new one. Your library location is
        remembered separately on each computer.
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
            onClick={onChooseFolder}
          >
            Open Library Folder…
          </button>
          <button type="button" className="btn flex-1" onClick={onChooseCreateFolder}>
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
            onChange={(e) => onManualPathChange(e.target.value)}
            placeholder="/Volumes/Share/GuitarLibrary or Z:\GuitarLibrary"
          />
          <button
            type="button"
            className="btn"
            disabled={!manualPath.trim()}
            onClick={() => onOpenManualPath(manualPath)}
          >
            Open
          </button>
          <button
            type="button"
            className="btn"
            disabled={!manualPath.trim()}
            onClick={() => onCreateManualPath(manualPath)}
          >
            Create Library
          </button>
        </div>
      </div>
    </div>
  </div>
);
