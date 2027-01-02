import type {
  FlushPendingPracticeResult,
  LibraryState,
  PendingPracticeStatus,
  PracticeRecordVersion,
  SavePracticeRecordInput,
  SavePracticeRecordsResult,
  UpdatePracticeRecordInput,
} from '../core/ipc';
import type { LibraryRef, PracticeRecord } from '../core/schemas';
import { getPracticeRecordKey, PracticeRecordConflictError } from './storage/libraryStore';

export type PracticeLibraryState = Pick<
  LibraryState,
  'meta' | 'libraryPath' | 'practiceRecords' | 'lastPractisedBpmBySongId' | 'songIdsWithHistory'
>;

export interface PracticeLibraryStore {
  getState(): PracticeLibraryState | null;
  buildNewPracticeRecords(inputs: SavePracticeRecordInput[]): PracticeRecord[];
  buildUpdatedPracticeRecord(input: UpdatePracticeRecordInput): PracticeRecord;
  buildDeletedPracticeRecord(recordId: string): PracticeRecord;
  appendPracticeRecords(records: PracticeRecord[]): Promise<PracticeRecord[]>;
}

export interface PracticePendingStore {
  enqueuePending(library: LibraryRef, records: PracticeRecord[]): Promise<void>;
  removeReplaced(library: LibraryRef, records: PracticeRecord[]): Promise<void>;
  getPendingStatus(library: LibraryRef): Promise<PendingPracticeStatus>;
  discardConflicts(library: LibraryRef, versions: PracticeRecordVersion[]): Promise<void>;
  loadPendingForLibrary(library: LibraryRef): Promise<Array<{ record: PracticeRecord }>>;
  markConflicts(library: LibraryRef, records: PracticeRecord[]): Promise<void>;
}

function toLibraryRef(state: PracticeLibraryState): LibraryRef {
  return { libraryId: state.meta.libraryId, libraryPath: state.libraryPath };
}

export async function saveOrQueuePracticeRecords(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore,
  records: PracticeRecord[]
): Promise<SavePracticeRecordsResult> {
  const state = store.getState();
  if (!state) {
    throw new Error('No library is currently open.');
  }
  const libraryRef = toLibraryRef(state);
  let merged: PracticeRecord[];
  try {
    merged = await store.appendPracticeRecords(records);
  } catch (err) {
    // Retrying can't resolve a conflict, so report it instead of queueing
    if (err instanceof PracticeRecordConflictError) throw err;
    await localPractice.enqueuePending(libraryRef, records);
    return {
      status: 'queued',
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
  const updatedState = store.getState();
  return {
    status: 'saved',
    records: merged,
    lastPractisedBpmBySongId: updatedState?.lastPractisedBpmBySongId ?? {},
    songIdsWithHistory: updatedState?.songIdsWithHistory ?? [],
    ...queue,
  };
}

export async function saveNewPracticeRecords(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore,
  inputs: SavePracticeRecordInput[]
): Promise<SavePracticeRecordsResult> {
  const records = store.buildNewPracticeRecords(inputs);
  return saveOrQueuePracticeRecords(store, localPractice, records);
}

export async function updatePracticeRecord(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore,
  input: UpdatePracticeRecordInput
): Promise<SavePracticeRecordsResult> {
  const record = store.buildUpdatedPracticeRecord(input);
  return saveOrQueuePracticeRecords(store, localPractice, [record]);
}

export async function deletePracticeRecord(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore,
  recordId: string
): Promise<SavePracticeRecordsResult> {
  const record = store.buildDeletedPracticeRecord(recordId);
  return saveOrQueuePracticeRecords(store, localPractice, [record]);
}

export async function getPendingPracticeStatus(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore
): Promise<PendingPracticeStatus> {
  const state = store.getState();
  if (!state) return { pendingCount: 0, conflicts: [] };
  return localPractice.getPendingStatus(toLibraryRef(state));
}

export async function discardPracticeConflicts(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore,
  versions: PracticeRecordVersion[]
): Promise<PendingPracticeStatus> {
  const state = store.getState();
  if (!state) {
    throw new Error('No library is currently open.');
  }
  const libraryRef = toLibraryRef(state);
  await localPractice.discardConflicts(libraryRef, versions);
  return localPractice.getPendingStatus(libraryRef);
}

export async function flushPendingPractice(
  store: PracticeLibraryStore,
  localPractice: PracticePendingStore
): Promise<FlushPendingPracticeResult> {
  const state = store.getState();
  if (!state) {
    return { flushedCount: 0, pendingCount: 0, conflicts: [] };
  }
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
}
