import {
  getDocumentMetaWriteQueueSize,
  resetDocumentMetaWriteQueuesForTests,
  runDirectMetaWrite,
  runDirectPageWidthWrite,
  runReplayMetaWrite,
} from '../../../lib/document-meta-write-queue.util';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  resetDocumentMetaWriteQueuesForTests();
});

afterEach(() => {
  resetDocumentMetaWriteQueuesForTests();
});

describe('document meta write queue', () => {
  it('invokes generic direct meta writes synchronously and allows concurrency when idle', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const writeFirst = jest.fn(() => first.promise);
    const writeSecond = jest.fn(() => second.promise);

    const p1 = runDirectMetaWrite('doc-meta', writeFirst);
    const p2 = runDirectMetaWrite('doc-meta', writeSecond);

    expect(writeFirst).toHaveBeenCalledTimes(1);
    expect(writeSecond).toHaveBeenCalledTimes(1);

    first.resolve();
    second.resolve();
    await expect(Promise.all([p1, p2])).resolves.toEqual([undefined, undefined]);
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
  });

  it('queues a generic direct meta write behind an active replay', async () => {
    const replay = deferred<void>();
    const direct = deferred<void>();
    const replayWrite = jest.fn(() => replay.promise);
    const directWrite = jest.fn(() => direct.promise);

    const replayPromise = runReplayMetaWrite('doc-meta', replayWrite);
    const directPromise = runDirectMetaWrite('doc-meta', directWrite);

    await flushMicrotasks();
    expect(replayWrite).toHaveBeenCalledTimes(1);
    expect(directWrite).not.toHaveBeenCalled();

    replay.resolve();
    await expect(replayPromise).resolves.toBeUndefined();
    await flushMicrotasks();
    expect(directWrite).toHaveBeenCalledTimes(1);

    direct.resolve();
    await expect(directPromise).resolves.toBeUndefined();
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
  });

  it('invokes direct writes synchronously and allows concurrent direct writes when idle', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const writeFirst = jest.fn(() => first.promise);
    const writeSecond = jest.fn(() => second.promise);

    const p1 = runDirectPageWidthWrite('doc-1', writeFirst);
    const p2 = runDirectPageWidthWrite('doc-1', writeSecond);

    expect(writeFirst).toHaveBeenCalledTimes(1);
    expect(writeSecond).toHaveBeenCalledTimes(1);

    first.resolve();
    second.resolve();
    await expect(Promise.all([p1, p2])).resolves.toEqual([undefined, undefined]);
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
  });

  it('waits for active direct writes before a replay and serializes later work behind it', async () => {
    const direct1 = deferred<void>();
    const replay1 = deferred<void>();
    const direct2 = deferred<void>();
    const replay2 = deferred<void>();
    const calls: string[] = [];

    const directWrite1 = jest.fn(() => {
      calls.push('direct1');
      return direct1.promise;
    });
    const replayWrite1 = jest.fn(() => {
      calls.push('replay1');
      return replay1.promise;
    });
    const directWrite2 = jest.fn(() => {
      calls.push('direct2');
      return direct2.promise;
    });
    const replayWrite2 = jest.fn(() => {
      calls.push('replay2');
      return replay2.promise;
    });

    const pDirect1 = runDirectPageWidthWrite('doc-1', directWrite1);
    const pReplay1 = runReplayMetaWrite('doc-1', replayWrite1);
    const pDirect2 = runDirectPageWidthWrite('doc-1', directWrite2);
    const pReplay2 = runReplayMetaWrite('doc-1', replayWrite2);

    expect(directWrite1).toHaveBeenCalledTimes(1);
    expect(replayWrite1).not.toHaveBeenCalled();
    expect(directWrite2).not.toHaveBeenCalled();
    expect(replayWrite2).not.toHaveBeenCalled();

    direct1.resolve();
    await flushMicrotasks();
    expect(replayWrite1).toHaveBeenCalledTimes(1);
    expect(directWrite2).not.toHaveBeenCalled();
    expect(replayWrite2).not.toHaveBeenCalled();

    replay1.resolve();
    await flushMicrotasks();
    expect(directWrite2).toHaveBeenCalledTimes(1);
    expect(replayWrite2).not.toHaveBeenCalled();

    direct2.resolve();
    await flushMicrotasks();
    expect(replayWrite2).toHaveBeenCalledTimes(1);

    replay2.resolve();
    await expect(Promise.all([pDirect1, pReplay1, pDirect2, pReplay2])).resolves.toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(calls).toEqual(['direct1', 'replay1', 'direct2', 'replay2']);
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
  });

  it('still runs a replay after an active direct write rejects', async () => {
    const direct = deferred<void>();
    const replay = deferred<void>();
    const directWrite = jest.fn(() => direct.promise);
    const replayWrite = jest.fn(() => replay.promise);
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const pDirect = runDirectPageWidthWrite('doc-1', directWrite);
    const pReplay = runReplayMetaWrite('doc-1', replayWrite);
    const directRejected = expect(pDirect).rejects.toThrow('direct failed');

    direct.reject(new Error('direct failed'));
    await directRejected;
    await flushMicrotasks();
    expect(replayWrite).toHaveBeenCalledTimes(1);

    replay.resolve();
    await expect(pReplay).resolves.toBeUndefined();
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
    consoleErrorSpy.mockRestore();
  });

  it('serializes replays queued behind an active replay and cleans up after rejection', async () => {
    const firstReplay = deferred<void>();
    const secondReplay = deferred<void>();
    const firstWrite = jest.fn(() => firstReplay.promise);
    const secondWrite = jest.fn(() => secondReplay.promise);

    const pFirst = runReplayMetaWrite('doc-2', firstWrite);
    const pSecond = runReplayMetaWrite('doc-2', secondWrite);

    await flushMicrotasks();
    expect(firstWrite).toHaveBeenCalledTimes(1);
    expect(secondWrite).not.toHaveBeenCalled();

    firstReplay.reject(new Error('replay rejected'));
    await expect(pFirst).rejects.toThrow('replay rejected');
    await flushMicrotasks();
    expect(secondWrite).toHaveBeenCalledTimes(1);

    secondReplay.resolve();
    await expect(pSecond).resolves.toBeUndefined();
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
  });

  it('keeps separate documents independent', async () => {
    const doc1 = deferred<void>();
    const doc2 = deferred<void>();
    const write1 = jest.fn(() => doc1.promise);
    const write2 = jest.fn(() => doc2.promise);

    const p1 = runReplayMetaWrite('doc-a', write1);
    const p2 = runDirectPageWidthWrite('doc-b', write2);

    expect(write2).toHaveBeenCalledTimes(1);
    expect(write1).not.toHaveBeenCalled();

    doc2.resolve();
    await expect(p2).resolves.toBeUndefined();
    await flushMicrotasks();
    expect(write1).toHaveBeenCalledTimes(1);

    doc1.resolve();
    await expect(p1).resolves.toBeUndefined();
    expect(getDocumentMetaWriteQueueSize()).toBe(0);
  });
});
