import React, { useState } from 'react';
import type { LibraryState } from '../../core/ipc';
import type { PracticeRecord } from '../../core/schemas';

export interface LibraryBannersProps {
  library: LibraryState | null;
  isReadOnly: boolean;
  confirmResetSettings: boolean;
  onConfirmResetSettingsChange: (confirm: boolean) => void;
  backupWarningExpanded: boolean;
  onToggleBackupWarningExpanded: () => void;
  pendingPracticeCount: number;
  pendingPracticeError: string | null;
  practiceConflicts: PracticeRecord[];
  importing: boolean;
  importNotice: string | null;
  actionError: string | null;
  onReopenLibrary: () => void;
  onRetryLoadSettings: () => void;
  onResetSettings: () => void;
  onRetryPendingPractice: () => void;
  onRequestDiscardConflicts: (conflicts: PracticeRecord[]) => void;
  renderConflictList: (records: PracticeRecord[]) => React.ReactNode;
  onDismissImportNotice: () => void;
  onDismissActionError: () => void;
}

export const LibraryBanners: React.FC<LibraryBannersProps> = ({
  library,
  isReadOnly,
  confirmResetSettings,
  onConfirmResetSettingsChange,
  backupWarningExpanded,
  onToggleBackupWarningExpanded,
  pendingPracticeCount,
  pendingPracticeError,
  practiceConflicts,
  importing,
  importNotice,
  actionError,
  onReopenLibrary,
  onRetryLoadSettings,
  onResetSettings,
  onRetryPendingPractice,
  onRequestDiscardConflicts,
  renderConflictList,
  onDismissImportNotice,
  onDismissActionError,
}) => {
  const [damagedExpanded, setDamagedExpanded] = useState(false);

  const unreadableFolders = (library?.damagedFiles ?? [])
    .filter((df) => df.isFolder)
    .map((df) => df.relativePath);

  return (
    <>
      {library && library.readOnlyReason && (
        <div className="banner" role="alert" data-testid="read-only-banner">
          <div className="banner-header">
            <span>
              <strong>Read-only mode:</strong> {library.readOnlyReason}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={onReopenLibrary}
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
                onClick={onRetryLoadSettings}
              >
                Retry
              </button>
              {!isReadOnly &&
                (confirmResetSettings ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={onResetSettings}
                    >
                      Backup &amp; Reset Settings
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onConfirmResetSettingsChange(false)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onConfirmResetSettingsChange(true)}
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
                onClick={onToggleBackupWarningExpanded}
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
              onClick={onRetryPendingPractice}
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
              onClick={() => onRequestDiscardConflicts(practiceConflicts)}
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

      {importNotice && (
        <div className="banner banner-info" role="status" data-testid="import-notice">
          <div className="banner-header">
            <span>{importNotice}</span>
            <button type="button" className="btn btn-sm" onClick={onDismissImportNotice}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="banner" role="alert" data-testid="action-error-banner">
          <div className="banner-header">
            <span>{actionError}</span>
            <button type="button" className="btn btn-sm" onClick={onDismissActionError}>
              Dismiss
            </button>
          </div>
        </div>
      )}
    </>
  );
};
