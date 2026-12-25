import { useEffect } from 'react';

/** How many open forms have unsaved changes */
let dirtyFormCount = 0;

function changeDirtyFormCount(delta: 1 | -1): void {
  const wasDirty = dirtyFormCount > 0;
  dirtyFormCount += delta;
  const isDirty = dirtyFormCount > 0;
  if (isDirty !== wasDirty) {
    void window.guitarToolbox.setUnsavedChanges(isDirty).catch(() => {});
  }
}

/** Makes the app ask "Discard changes?" before closing, quitting or reloading while dirty. */
export function useUnsavedChanges(isDirty: boolean): void {
  useEffect(() => {
    if (!isDirty) return;
    changeDirtyFormCount(1);
    return () => changeDirtyFormCount(-1);
  }, [isDirty]);
}
