import { act, renderHook, waitFor } from '@testing-library/react';
import * as Y from '@y/y';
import { useDocumentPageWidth } from '@/hooks/useDocumentPageWidth.hook';
import { YJS_META_MAP_KEY, YJS_META_PAGE_WIDTH_KEY } from '@/lib/document-meta-sync.util';
import {
  resetDocumentMetaWriteQueuesForTests,
  runReplayMetaWrite,
} from '@/lib/document-meta-write-queue.util';
import { dispatchDocumentMetaUpdated } from '@/lib/document-meta-event.util';
import {
  mergePendingIconCoverPatch,
  readPendingIconCoverPatch,
  readPendingPageWidthQueuedAt,
  readPendingSyncEdits,
  writePendingSyncEdits,
} from '@/lib/offline-sync.util';
import { queuePendingCloudCreate } from '@/lib/pending-cloud-create.util';
import { getYjsStringMap } from '@/lib/yjs.util';
import { documentService, type DocumentAccessLevel } from '@/services/document.service';
import type { DocumentMeta, DocumentPageWidth } from '@/types/document.types';

jest.mock('../../../lib/document-meta-event.util', () => ({
  dispatchDocumentMetaUpdated: jest.fn(),
}));

jest.mock('../../../services/document.service', () => {
  const actual = jest.requireActual('../../../services/document.service');
  return {
    ...actual,
    documentService: {
      updateMetadata: jest.fn().mockResolvedValue(undefined),
      updateCloudIconCover: jest.fn().mockResolvedValue(undefined),
      updatePublicIconCover: jest.fn().mockResolvedValue(undefined),
      emitLocalDocumentsChanged: jest.fn(),
      isPublicLinkDocument: jest.fn(() => false),
    },
  };
});

const documentId = 'doc-width-1';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function baseMeta(overrides: Partial<DocumentMeta> = {}): DocumentMeta {
  return {
    title: 'Initial',
    pageWidth: 'DEFAULT',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function setup(
  overrides: {
    meta?: DocumentMeta;
    accessLevel?: DocumentAccessLevel;
    isAuthenticated?: boolean;
    accessToken?: string | null;
    isOnline?: boolean;
    isSharedDocument?: boolean;
    userId?: string | null;
  } = {}
) {
  const ydoc = new Y.Doc();
  const dispatch = jest.fn();
  const resolvedDocumentIdRef = { current: documentId };
  const metaRef = { current: overrides.meta ?? baseMeta() };
  const ydocRef = { current: ydoc };
  const accessLevelRef = { current: overrides.accessLevel ?? ('EDIT' as DocumentAccessLevel) };
  const lastLocalPageWidthRef = { current: null as DocumentPageWidth | null };

  const rendered = renderHook(
    ({ docId }: { docId: string }) =>
      useDocumentPageWidth({
        dispatch: dispatch as never,
        resolvedDocumentId: docId,
        resolvedDocumentIdRef,
        userId: overrides.userId === undefined ? 'user-1' : overrides.userId,
        isAuthenticated: overrides.isAuthenticated ?? true,
        accessToken: overrides.accessToken === undefined ? 'token' : overrides.accessToken,
        isOnline: overrides.isOnline ?? true,
        isSharedDocument: overrides.isSharedDocument ?? false,
        isCloudMetadataInBackoff: () => false,
        clearCloudMetadataBackoff: jest.fn(),
        triggerCloudMetadataBackoff: jest.fn(),
        refreshSession: jest.fn(),
        metaRef,
        ydocRef,
        accessLevelRef,
        lastLocalPageWidthRef,
      }),
    { initialProps: { docId: documentId } }
  );

  return {
    ydoc,
    dispatch,
    metaRef,
    ydocRef,
    resolvedDocumentIdRef,
    lastLocalPageWidthRef,
    ...rendered,
  };
}

beforeEach(() => {
  resetDocumentMetaWriteQueuesForTests();
  window.localStorage.clear();
  jest.clearAllMocks();
});

describe('useDocumentPageWidth', () => {
  it('optimistically updates Redux, mirrors Yjs, and PATCHes the cloud endpoint', async () => {
    const { ydoc, dispatch, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ pageWidth: 'WIDE' }),
      })
    );
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('WIDE');
    expect(documentService.updateCloudIconCover).toHaveBeenCalledWith(
      documentId,
      { pageWidth: 'WIDE' },
      'token'
    );

    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'WIDE',
      });
    });
    expect(documentService.emitLocalDocumentsChanged).not.toHaveBeenCalled();
  });

  it('ignores a rejected rollback after switching to another document', async () => {
    const request = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(request.promise);
    const { dispatch, metaRef, ydocRef, resolvedDocumentIdRef, rerender, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    const nextYdoc = new Y.Doc();
    getYjsStringMap(nextYdoc, YJS_META_MAP_KEY).set(YJS_META_PAGE_WIDTH_KEY, 'FULL');
    resolvedDocumentIdRef.current = 'doc-width-2';
    ydocRef.current = nextYdoc;
    metaRef.current = baseMeta({
      title: 'Other doc',
      pageWidth: 'FULL',
      updatedAt: '2026-01-01T00:00:10.000Z',
    });
    rerender({ docId: 'doc-width-2' });

    dispatch.mockClear();
    (dispatchDocumentMetaUpdated as jest.Mock).mockClear();

    request.reject(new Error('403 Forbidden'));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatch).not.toHaveBeenCalled();
    expect(dispatchDocumentMetaUpdated).not.toHaveBeenCalled();
    expect(getYjsStringMap(nextYdoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');
  });

  it('does not clobber a concurrent remote Yjs pageWidth when a rejected write rolls back', async () => {
    const request = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(request.promise);
    const { ydoc, dispatch, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    // Collaborator sets FULL via Yjs while the local WIDE PATCH is in flight.
    getYjsStringMap(ydoc, YJS_META_MAP_KEY).set(YJS_META_PAGE_WIDTH_KEY, 'FULL');
    metaRef.current = baseMeta({ pageWidth: 'FULL' });
    dispatch.mockClear();
    (dispatchDocumentMetaUpdated as jest.Mock).mockClear();

    request.reject(new Error('403 Forbidden'));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatch).not.toHaveBeenCalled();
    expect(dispatchDocumentMetaUpdated).not.toHaveBeenCalled();
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');

    // Also guard the window where Yjs updated before metaRef observed the render.
    const request2 = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(request2.promise);
    act(() => {
      result.current.updatePageWidth('DEFAULT');
    });
    getYjsStringMap(ydoc, YJS_META_MAP_KEY).set(YJS_META_PAGE_WIDTH_KEY, 'WIDE');
    dispatch.mockClear();
    (dispatchDocumentMetaUpdated as jest.Mock).mockClear();

    request2.reject(new Error('403 Forbidden'));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatch).not.toHaveBeenCalled();
    expect(dispatchDocumentMetaUpdated).not.toHaveBeenCalled();
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('WIDE');
  });

  it('handles synchronous back-to-back width toggles before React commits', () => {
    const { result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
      result.current.updatePageWidth('DEFAULT');
    });

    expect(documentService.updateCloudIconCover).toHaveBeenNthCalledWith(
      1,
      documentId,
      { pageWidth: 'WIDE' },
      'token'
    );
    expect(documentService.updateCloudIconCover).toHaveBeenNthCalledWith(
      2,
      documentId,
      { pageWidth: 'DEFAULT' },
      'token'
    );
  });

  it('waits for an active replay meta write before sending a direct width PATCH', async () => {
    const replay = deferred<void>();
    const replayWrite = jest.fn(() => replay.promise);
    const replayPromise = runReplayMetaWrite(documentId, replayWrite);
    await waitFor(() => {
      expect(replayWrite).toHaveBeenCalledTimes(1);
    });

    const { result } = setup();
    act(() => {
      result.current.updatePageWidth('WIDE');
    });
    expect(documentService.updateCloudIconCover).not.toHaveBeenCalled();

    replay.resolve(undefined);
    await expect(replayPromise).resolves.toBeUndefined();
    await waitFor(() => {
      expect(documentService.updateCloudIconCover).toHaveBeenCalledWith(
        documentId,
        { pageWidth: 'WIDE' },
        'token'
      );
    });
  });

  it('rolls back only pageWidth on failure without clobbering a newer collaborator title', async () => {
    const request = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(request.promise);
    const { ydoc, dispatch, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('FULL');
    });

    // Simulate a collaborator renaming the page while the width PATCH is in flight.
    metaRef.current = baseMeta({
      title: 'Collaborator rename',
      pageWidth: 'FULL',
      updatedAt: '2026-01-01T00:00:05.000Z',
    });

    request.reject(new Error('403 Forbidden'));

    await waitFor(() => {
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          payload: {
            pageWidth: 'DEFAULT',
            updatedAt: '2026-01-01T00:00:05.000Z',
          },
        })
      );
    });

    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('DEFAULT');
    expect(dispatchDocumentMetaUpdated).toHaveBeenLastCalledWith(
      documentId,
      expect.objectContaining({
        title: 'Collaborator rename',
        pageWidth: 'DEFAULT',
      })
    );
  });

  it('queues width edits for replay while the document still has a pending create', async () => {
    queuePendingCloudCreate({ id: documentId, userId: 'user-1', parentId: null });
    const { result } = setup({ isOnline: true });

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    await waitFor(() => {
      expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'WIDE' });
    });
    expect(readPendingSyncEdits(documentId)).toBe(1);
    expect(documentService.updateCloudIconCover).not.toHaveBeenCalled();
    expect(documentService.updatePublicIconCover).not.toHaveBeenCalled();
    expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
      pageWidth: 'WIDE',
    });
  });

  it('restores the last accepted width when all overlapping PATCHes are rejected', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { ydoc, dispatch, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
      result.current.updatePageWidth('FULL');
    });
    dispatch.mockClear();
    (dispatchDocumentMetaUpdated as jest.Mock).mockClear();

    first.reject(new Error('403 Forbidden'));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(dispatch).not.toHaveBeenCalled();

    second.reject(new Error('403 Forbidden'));
    await waitFor(() => {
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ pageWidth: 'DEFAULT' }),
        })
      );
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('DEFAULT');
  });

  it('keeps an offline edit for another document alive after switching documents', async () => {
    let resolveMirror: (() => void) | undefined;
    (documentService.updateMetadata as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveMirror = resolve;
        })
    );
    const { result, metaRef, ydocRef, resolvedDocumentIdRef, rerender } = setup({
      isOnline: false,
    });

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    const nextYdoc = new Y.Doc();
    resolvedDocumentIdRef.current = 'doc-width-2';
    ydocRef.current = nextYdoc;
    metaRef.current = baseMeta({ title: 'Other doc', pageWidth: 'FULL' });
    rerender({ docId: 'doc-width-2' });

    resolveMirror?.();
    await waitFor(() => {
      expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'WIDE' });
    });
    expect(readPendingSyncEdits(documentId)).toBe(1);
    expect(readPendingIconCoverPatch('doc-width-2')).toBeNull();
  });

  it('skips stale local and queued fallbacks after a newer width write succeeds', async () => {
    const first = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(first.promise);
    const { result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
    });
    act(() => {
      result.current.updatePageWidth('FULL');
    });
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'FULL',
      });
    });
    (documentService.updateMetadata as jest.Mock).mockClear();

    first.reject(new TypeError('Failed to fetch'));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(documentService.updateMetadata).not.toHaveBeenCalled();
    expect(readPendingIconCoverPatch(documentId)).toBeNull();
    expect(readPendingSyncEdits(documentId)).toBe(0);
  });

  it('queues offline width edits in the icon/cover queue for signed-in users', async () => {
    const { result } = setup({ isOnline: false });

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    await waitFor(() => {
      expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'WIDE' });
    });
    expect(readPendingSyncEdits(documentId)).toBe(1);
    expect(readPendingPageWidthQueuedAt(documentId)).toBeGreaterThan(0);
    expect(documentService.updateCloudIconCover).not.toHaveBeenCalled();
  });

  it('clears a stale queued width on direct save success while preserving a newer queued edit', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1000);
    mergePendingIconCoverPatch(documentId, { pageWidth: 'WIDE' });
    writePendingSyncEdits(documentId, 1);

    nowSpy.mockReturnValue(2000);
    const { result } = setup({ isOnline: true });
    act(() => {
      result.current.updatePageWidth('FULL');
    });

    await waitFor(() => {
      expect(readPendingIconCoverPatch(documentId)).toBeNull();
    });
    expect(readPendingSyncEdits(documentId)).toBe(0);

    // Now simulate a newer width queued while the direct PATCH is still in flight.
    const inflight = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(inflight.promise);
    nowSpy.mockReturnValue(3000);
    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    nowSpy.mockReturnValue(4000);
    mergePendingIconCoverPatch(documentId, { pageWidth: 'DEFAULT' });
    writePendingSyncEdits(documentId, 1);

    inflight.resolve(undefined);

    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'WIDE',
      });
    });
    expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'DEFAULT' });
    expect(readPendingSyncEdits(documentId)).toBe(1);

    // Same-millisecond queued edit must survive as well.
    const sameMsInflight = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(sameMsInflight.promise);
    nowSpy.mockReturnValue(5000);
    act(() => {
      result.current.updatePageWidth('FULL');
    });
    mergePendingIconCoverPatch(documentId, { pageWidth: 'WIDE' });
    sameMsInflight.resolve(undefined);
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'FULL',
      });
    });
    expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'WIDE' });

    // Missing timestamp with a different queued value must not be cleared.
    const missingTsInflight = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(
      missingTsInflight.promise
    );
    nowSpy.mockReturnValue(6000);
    act(() => {
      result.current.updatePageWidth('DEFAULT');
    });
    window.localStorage.removeItem(`nextdocs:pending-page-width-at:${documentId}`);
    missingTsInflight.resolve(undefined);
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'DEFAULT',
      });
    });
    expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'WIDE' });

    nowSpy.mockRestore();
  });

  it('uses the public endpoint for edit-link guests and queues offline width edits for replay', async () => {
    const onlineGuest = setup({
      isAuthenticated: false,
      accessToken: null,
      isSharedDocument: true,
      accessLevel: 'EDIT',
      isOnline: true,
    });
    act(() => {
      onlineGuest.result.current.updatePageWidth('FULL');
    });
    expect(documentService.updatePublicIconCover).toHaveBeenCalledWith(documentId, {
      pageWidth: 'FULL',
    });
    expect(readPendingIconCoverPatch(documentId)).toBeNull();

    const offlineGuest = setup({
      isAuthenticated: false,
      accessToken: null,
      isSharedDocument: true,
      accessLevel: 'EDIT',
      isOnline: false,
    });
    act(() => {
      offlineGuest.result.current.updatePageWidth('WIDE');
    });
    await waitFor(() => {
      expect(readPendingIconCoverPatch(documentId)).toEqual({ pageWidth: 'WIDE' });
    });
    expect(readPendingSyncEdits(documentId)).toBe(1);
    expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
      pageWidth: 'WIDE',
    });
  });

  it('ignores writes for read-only documents and invalid values', () => {
    const { dispatch, result } = setup({ accessLevel: 'VIEW' });
    act(() => {
      result.current.updatePageWidth('FULL');
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(documentService.updateCloudIconCover).not.toHaveBeenCalled();

    const editable = setup({ accessLevel: 'EDIT' });
    act(() => {
      editable.result.current.updatePageWidth('GIANT' as DocumentPageWidth);
    });
    expect(editable.dispatch).not.toHaveBeenCalled();
  });

  it('does not commit the accepted width when the offline queue write fails, and rolls back', async () => {
    const originalSetItem = Storage.prototype.setItem;
    const setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (key.startsWith('nextdocs:pending-icon-cover:')) {
        throw new Error('quota exceeded');
      }
      return originalSetItem.call(this, key, value);
    });
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { ydoc, dispatch, metaRef, result } = setup({ isOnline: false });

      act(() => {
        result.current.updatePageWidth('WIDE');
      });

      await waitFor(() => {
        expect(metaRef.current?.pageWidth).toBe('DEFAULT');
      });
      expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('DEFAULT');
      expect(dispatch).toHaveBeenLastCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ pageWidth: 'DEFAULT' }),
        })
      );
      expect(readPendingIconCoverPatch(documentId)).toBeNull();
    } finally {
      setItemSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });

  it('follows a direct metaRef collaborator width before the next selection rollback', async () => {
    const { ydoc, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
    });
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'WIDE',
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Collaborator metadata change applied without the Yjs observer callback.
    metaRef.current = baseMeta({ pageWidth: 'FULL' });

    // Selecting the already-displayed width is a no-op locally but must still
    // sync the accepted baseline to the collaborator value.
    act(() => {
      result.current.updatePageWidth('FULL');
    });

    const rejected = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(rejected.promise);
    act(() => {
      result.current.updatePageWidth('WIDE');
    });
    rejected.reject(new Error('403 Forbidden'));

    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('FULL');
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');
  });

  it('updates the baseline from an applied collaborator width without accepting an overlapping write', async () => {
    const request = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(request.promise);
    const { ydoc, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
    });

    metaRef.current = baseMeta({ pageWidth: 'FULL' });
    getYjsStringMap(ydoc, YJS_META_MAP_KEY).set(YJS_META_PAGE_WIDTH_KEY, 'FULL');
    act(() => {
      result.current.onRemotePageWidthApplied('FULL');
    });

    request.resolve(undefined);
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'WIDE',
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The late success of the overlapped local write must not overwrite the
    // collaborator's applied width or mark that write as accepted.
    expect(metaRef.current?.pageWidth).toBe('FULL');
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');

    const rejected = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(rejected.promise);
    act(() => {
      result.current.updatePageWidth('DEFAULT');
    });
    rejected.reject(new Error('403 Forbidden'));
    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('FULL');
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');
  });

  it('reconciles an earlier write that succeeds after a newer write rolls back', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { ydoc, dispatch, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
      result.current.updatePageWidth('FULL');
    });
    dispatch.mockClear();
    (dispatchDocumentMetaUpdated as jest.Mock).mockClear();

    second.reject(new Error('403 Forbidden'));
    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('DEFAULT');
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('DEFAULT');

    first.resolve(undefined);
    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('WIDE');
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('WIDE');
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ pageWidth: 'WIDE' }),
      })
    );

    // The reconciled width is now the accepted baseline for later rollbacks.
    const third = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock).mockReturnValueOnce(third.promise);
    act(() => {
      result.current.updatePageWidth('FULL');
    });
    third.reject(new Error('403 Forbidden'));
    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('WIDE');
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('WIDE');
  });

  it('does not let a late earlier success overwrite a newer pending local write', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { ydoc, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
      result.current.updatePageWidth('FULL');
    });

    first.resolve(undefined);
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'WIDE',
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The newer FULL selection is still optimistic and must stay displayed.
    expect(metaRef.current?.pageWidth).toBe('FULL');
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');

    second.reject(new Error('403 Forbidden'));
    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('WIDE');
    });
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('WIDE');
  });

  it('does not reconcile a late earlier success over a collaborator update after rollback', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    (documentService.updateCloudIconCover as jest.Mock)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { ydoc, metaRef, result } = setup();

    act(() => {
      result.current.updatePageWidth('WIDE');
      result.current.updatePageWidth('FULL');
    });

    second.reject(new Error('403 Forbidden'));
    await waitFor(() => {
      expect(metaRef.current?.pageWidth).toBe('DEFAULT');
    });

    metaRef.current = baseMeta({ pageWidth: 'FULL' });
    getYjsStringMap(ydoc, YJS_META_MAP_KEY).set(YJS_META_PAGE_WIDTH_KEY, 'FULL');

    first.resolve(undefined);
    await waitFor(() => {
      expect(documentService.updateMetadata).toHaveBeenCalledWith(documentId, {
        pageWidth: 'WIDE',
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(metaRef.current?.pageWidth).toBe('FULL');
    expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');
  });
});
