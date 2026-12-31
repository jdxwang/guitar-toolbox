import React from 'react';

interface BottomMenuProps {
  buttonRef: React.RefObject<HTMLButtonElement | null>;
  appVersion: string;
  libraryPath: string | null;
  theme: 'light' | 'dark';
  startTimerWithMetronome: boolean;
  onSwitchLibrary: () => void;
  onToggleTheme: () => void;
  onToggleStartTimerWithMetronome: (enabled: boolean) => void;
}

export function BottomMenu({
  buttonRef,
  appVersion,
  libraryPath,
  theme,
  startTimerWithMetronome,
  onSwitchLibrary,
  onToggleTheme,
  onToggleStartTimerWithMetronome,
}: BottomMenuProps): React.ReactElement {
  return (
    <>
      <button
        ref={buttonRef}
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
        {libraryPath && (
          <>
            <div className="bottom-menu-path" title={libraryPath}>
              {libraryPath}
            </div>
            <button
              type="button"
              className="action-menu-item"
              popoverTarget="bottom-bar-menu"
              popoverTargetAction="hide"
              onClick={onSwitchLibrary}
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
          onClick={onToggleTheme}
        >
          {theme === 'light' ? 'Dark Theme' : 'Light Theme'}
        </button>
        <button
          type="button"
          className="action-menu-item action-menu-check"
          role="menuitemcheckbox"
          aria-checked={startTimerWithMetronome}
          data-testid="auto-timer-toggle"
          onClick={() => onToggleStartTimerWithMetronome(!startTimerWithMetronome)}
        >
          <span className="menu-check-mark" aria-hidden>
            {startTimerWithMetronome ? '✓' : ''}
          </span>
          <span>Start timer with metronome</span>
        </button>
        {appVersion && (
          <>
            <div className="bottom-menu-divider" />
            <div className="bottom-menu-version" data-testid="app-version">
              {appVersion}
            </div>
          </>
        )}
      </div>
    </>
  );
}
