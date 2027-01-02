/**
 * Per-document ordering for metadata PATCHes (icon/cover and page-width).
 *
 * Direct metadata writes (`useDocumentIconCover`, `useDocumentPageWidth`) may
 * run concurrently while no replay is active, and must still enter the network
 * layer synchronously on click so back-to-back edits before React commits keep
 * their order. Replay submissions (`useYjsPersistence`) must not overlap an
 * in-flight direct PATCH, and once a replay is queued/active every later direct
 * write and replay must serialize behind it.
 */

interface DocumentMetaWriteState {
  /** Direct writes running while no replay is queued/active. */
  activeDirects: number;
  /** Replay tasks waiting for the pre-replay direct writes to settle. */
  directDrainWaiters: Array<() => void>;
  /** Tasks queued behind a replay barrier that have not settled yet. */
  serialPending: number;
  /** Tail that resolves after the most recently queued serialized task. */
  serialTail: Promise<void> | null;
}

const writeStates = new Map<string, DocumentMetaWriteState>();

function getState(documentId: string): DocumentMetaWriteState {
  const existing = writeStates.get(documentId);
  if (existing) {
    return existing;
  }
  const created: DocumentMetaWriteState = {
    activeDirects: 0,
    directDrainWaiters: [],
    serialPending: 0,
    serialTail: null,
  };
  writeStates.set(documentId, created);
  return created;
}

function cleanupState(documentId: string, state: DocumentMetaWriteState): void {
  if (state.activeDirects === 0 && state.serialPending === 0 && state.serialTail === null) {
    if (writeStates.get(documentId) === state) {
      writeStates.delete(documentId);
    }
  }
}

function releaseDirect(state: DocumentMetaWriteState): void {
  state.activeDirects = Math.max(0, state.activeDirects - 1);
  if (state.activeDirects !== 0) {
    return;
  }
  const waiters = state.directDrainWaiters.splice(0);
  for (const resolve of waiters) {
    resolve();
  }
}

function waitForDirectDrain(state: DocumentMetaWriteState): Promise<void> {
  if (state.activeDirects === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    state.directDrainWaiters.push(resolve);
  });
}

function finishSerialTask(documentId: string, state: DocumentMetaWriteState): void {
  state.serialPending = Math.max(0, state.serialPending - 1);
  if (state.serialPending === 0) {
    state.serialTail = null;
  }
  cleanupState(documentId, state);
}

function enqueueSerialTask<T>(
  documentId: string,
  state: DocumentMetaWriteState,
  write: () => T | Promise<T>,
  waitForDirects: boolean
): Promise<T> {
  state.serialPending += 1;
  const previous = state.serialTail ?? Promise.resolve();
  const resultPromise = previous.then(async () => {
    if (waitForDirects) {
      await waitForDirectDrain(state);
    }
    return await write();
  });
  // The tail always resolves so a rejected task cannot poison later queued
  // work or surface as an unhandled rejection; the caller still receives the
  // original result/rejection through resultPromise.
  const tail = resultPromise.then(
    () => finishSerialTask(documentId, state),
    () => finishSerialTask(documentId, state)
  );
  state.serialTail = tail;
  return resultPromise;
}

/**
 * Runs a direct metadata PATCH (icon/cover, page width) for `documentId`.
 *
 * When no replay is queued/active `write` is invoked synchronously and may run
 * concurrently with other direct writes. Once a replay is queued/active this
 * write serializes behind it (and behind any earlier queued work).
 */
export function runDirectMetaWrite<T>(documentId: string, write: () => T | Promise<T>): Promise<T> {
  const state = getState(documentId);
  if (state.serialTail !== null || state.serialPending > 0) {
    return enqueueSerialTask(documentId, state, write, false);
  }

  state.activeDirects += 1;
  let result: Promise<T>;
  try {
    result = Promise.resolve(write());
  } catch (err) {
    releaseDirect(state);
    cleanupState(documentId, state);
    return Promise.reject(err);
  }
  return result.then(
    (value) => {
      releaseDirect(state);
      cleanupState(documentId, state);
      return value;
    },
    (err) => {
      releaseDirect(state);
      cleanupState(documentId, state);
      throw err;
    }
  );
}

/** Backward-compatible alias for `runDirectMetaWrite`. */
export function runDirectPageWidthWrite<T>(
  documentId: string,
  write: () => T | Promise<T>
): Promise<T> {
  return runDirectMetaWrite(documentId, write);
}

/**
 * Runs a replay metadata PATCH/submission for `documentId`.
 *
 * Waits for active direct metadata writes to settle, then runs serialized with
 * every other replay and every direct write queued after the replay.
 */
export function runReplayMetaWrite<T>(documentId: string, write: () => T | Promise<T>): Promise<T> {
  const state = getState(documentId);
  return enqueueSerialTask(documentId, state, write, true);
}

/** Number of documents holding live queue state; used by cleanup tests/diagnostics. */
export function getDocumentMetaWriteQueueSize(): number {
  return writeStates.size;
}

/** Clears module-level queue state between isolated tests. */
export function resetDocumentMetaWriteQueuesForTests(): void {
  writeStates.clear();
}
