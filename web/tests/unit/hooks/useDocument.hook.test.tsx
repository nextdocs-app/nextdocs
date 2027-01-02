import { renderHook, waitFor, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import * as Y from '@y/y';
import { getYjsStringMap } from '@/lib/yjs.util';
import { YJS_META_MAP_KEY, YJS_META_PAGE_WIDTH_KEY } from '@/lib/document-meta-sync.util';
import documentReducer from '@/stores/document/document.slice';
import { useDocument } from '@/hooks/useDocument.hook';
import { documentService, DocumentServiceApiError } from '@/services/document.service';
import {
  readCachedDocumentAccessLevel,
  writeCachedDocumentAccessLevel,
} from '@/lib/document-access.util';
import {
  mergePendingIconCoverPatch,
  readPendingIconCoverPatch,
  readPendingMetaPatch,
  readPendingSyncEdits,
  writePendingMetaPatch,
  writePendingSyncEdits,
  type PendingIconCoverPatch,
} from '@/lib/offline-sync.util';
import {
  resetDocumentMetaWriteQueuesForTests,
  runReplayMetaWrite,
} from '@/lib/document-meta-write-queue.util';
import { setYDoc } from '@/stores/document/ydoc-holder';
import { readPreservedLocalCopy } from '@/lib/stale-local-copy.util';
import { queuePendingCloudCreate, removePendingCloudCreate } from '@/lib/pending-cloud-create.util';
import { dispatchDocumentAccessChanged } from '@/lib/document-access-event.util';
import { WebsocketProvider } from '@y/websocket';
import { useAuth } from '../../../hooks/useAuth.hook';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.hook';

const mockRefreshSession = jest.fn();

jest.mock('../../../hooks/useAuth.hook', () => ({
  useAuth: jest.fn(() => ({
    isAuthenticated: false,
    accessToken: null,
    refresh: mockRefreshSession,
  })),
}));

jest.mock('../../../hooks/useNetworkStatus.hook', () => ({
  useNetworkStatus: jest.fn(() => ({
    isOnline: true,
    isOffline: false,
  })),
}));

const mockOn = jest.fn();
const mockOff = jest.fn();
const mockDestroy = jest.fn();
const mockConnect = jest.fn();
const mockSetLocalStateField = jest.fn();

type ProviderEventHandler = (event: { status: string } | { code: number }) => void;

let registeredStatusHandler: ProviderEventHandler | null = null;
let registeredCloseHandler: ProviderEventHandler | null = null;
let registeredSyncHandler: ((isSynced: boolean) => void) | null = null;

mockOn.mockImplementation((event: string, handler: ProviderEventHandler) => {
  if (event === 'status') {
    registeredStatusHandler = handler;
  } else if (event === 'connection-close') {
    registeredCloseHandler = handler;
  } else if (event === 'sync') {
    registeredSyncHandler = handler as unknown as (isSynced: boolean) => void;
  }
});

const mockProviderInstance = {
  on: mockOn,
  off: mockOff,
  destroy: mockDestroy,
  connect: mockConnect,
  shouldConnect: true,
  awareness: {
    setLocalStateField: mockSetLocalStateField,
  },
};

jest.mock('@y/websocket', () => ({
  WebsocketProvider: jest.fn().mockImplementation(() => mockProviderInstance),
}));

describe('useDocument', () => {
  let getCloudDocumentSpy: jest.SpyInstance;
  let getPublicDocumentSpy: jest.SpyInstance;
  let getMyAccessSpy: jest.SpyInstance;
  let loadDocumentSpy: jest.SpyInstance;
  let createCloudDocumentSpy: jest.SpyInstance;
  let saveDocumentSpy: jest.SpyInstance;
  let updateMetadataSpy: jest.SpyInstance;
  let updateCloudMetadataSpy: jest.SpyInstance;
  let updatePublicMetadataSpy: jest.SpyInstance;
  let updateCloudIconCoverSpy: jest.SpyInstance;
  let updatePublicIconCoverSpy: jest.SpyInstance;
  let restoreCloudDocumentFromTrashSpy: jest.SpyInstance;
  let dispatchEventSpy: jest.SpyInstance;
  let checkAccessSpy: jest.SpyInstance;
  let createRealtimeSessionSpy: jest.SpyInstance;

  beforeEach(() => {
    resetDocumentMetaWriteQueuesForTests();
    jest.clearAllMocks();
    window.localStorage.clear();
    createRealtimeSessionSpy = jest
      .spyOn(documentService, 'createRealtimeSession')
      .mockImplementation(async (documentId: string) => ({
        wsUrl: 'ws://localhost:1234',
        documentId,
        accessLevel: 'EDIT',
      }));
    getCloudDocumentSpy = jest
      .spyOn(documentService, 'getCloudDocument')
      .mockImplementation(jest.fn());
    getPublicDocumentSpy = jest
      .spyOn(documentService, 'getPublicDocument')
      .mockRejectedValue(new DocumentServiceApiError('Not found', 404));
    getMyAccessSpy = jest
      .spyOn(documentService, 'getMyAccess')
      .mockImplementation(async (documentId: string) => ({
        documentId,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      }));
    loadDocumentSpy = jest.spyOn(documentService, 'loadDocument').mockResolvedValue(null);
    createCloudDocumentSpy = jest
      .spyOn(documentService, 'createCloudDocument')
      .mockImplementation(jest.fn());
    saveDocumentSpy = jest.spyOn(documentService, 'saveDocument').mockImplementation(jest.fn());
    updateMetadataSpy = jest.spyOn(documentService, 'updateMetadata').mockImplementation(jest.fn());
    updateCloudMetadataSpy = jest
      .spyOn(documentService, 'updateCloudMetadata')
      .mockImplementation(jest.fn());
    updatePublicMetadataSpy = jest
      .spyOn(documentService, 'updatePublicMetadata')
      .mockImplementation(jest.fn());
    updateCloudIconCoverSpy = jest
      .spyOn(documentService, 'updateCloudIconCover')
      .mockImplementation(jest.fn());
    updatePublicIconCoverSpy = jest
      .spyOn(documentService, 'updatePublicIconCover')
      .mockImplementation(jest.fn());
    restoreCloudDocumentFromTrashSpy = jest
      .spyOn(documentService, 'restoreCloudDocumentFromTrash')
      .mockImplementation(jest.fn());
    dispatchEventSpy = jest.spyOn(window, 'dispatchEvent');
    checkAccessSpy = jest
      .spyOn(documentService, 'checkAccess')
      .mockRejectedValue(new Error('the guest path should not need an access check'));
    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-1',
      isInitializing: false,
      user: { id: 'user-1' },
      refresh: mockRefreshSession,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: true,
      isOffline: false,
    });
  });

  afterEach(() => {
    resetDocumentMetaWriteQueuesForTests();
    window.localStorage.clear();
    getCloudDocumentSpy.mockRestore();
    getPublicDocumentSpy.mockRestore();
    getMyAccessSpy.mockRestore();
    loadDocumentSpy.mockRestore();
    createCloudDocumentSpy.mockRestore();
    saveDocumentSpy.mockRestore();
    updateMetadataSpy.mockRestore();
    updateCloudMetadataSpy.mockRestore();
    updatePublicMetadataSpy.mockRestore();
    updateCloudIconCoverSpy.mockRestore();
    updatePublicIconCoverSpy.mockRestore();
    restoreCloudDocumentFromTrashSpy.mockRestore();
    dispatchEventSpy.mockRestore();
    checkAccessSpy.mockRestore();
    createRealtimeSessionSpy.mockRestore();
  });

  function createTestStore() {
    return configureStore({
      reducer: {
        document: documentReducer,
      },
    });
  }

  function createWrapper() {
    const store = createTestStore();
    return function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    };
  }

  /** Share-link tests run without an account; private docs need one now. */
  function useGuestAuth() {
    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: false,
      accessToken: null,
      isInitializing: false,
      refresh: mockRefreshSession,
    });
  }

  afterEach(() => {
    setYDoc(null);
  });

  it('should load document on mount', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Test Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.ydoc).toBe(ydoc);
    expect(result.current.meta).toEqual(meta);
    expect(result.current.error).toBeNull();
    expect(getCloudDocumentSpy).toHaveBeenCalledWith('test-id', 'token-1', {
      includeTrashed: true,
    });
    // A document this device owns is not someone else's share link.
    expect(result.current.isGuestShareLink).toBe(false);
  });

  it('should load shared public document in guest mode as read-only', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Shared Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('shared-id', { isSharedDocument: true }), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getPublicDocumentSpy).toHaveBeenCalledWith('shared-id');
    expect(getCloudDocumentSpy).not.toHaveBeenCalled();
    expect(result.current.accessLevel).toBe('VIEW');
    expect(result.current.isReadOnly).toBe(true);
    expect(result.current.isGuestShareLink).toBe(true);
  });

  it('takes the guest access level from the public payload without a second access check', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Comment-only Share',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    // The share link grants comments: enough to read, not to write.
    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta, accessLevel: 'COMMENT' });

    const { result } = renderHook(
      () => useDocument('shared-comment-id', { isSharedDocument: true }),
      {
        wrapper: createWrapper(),
      }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.accessLevel).toBe('COMMENT');
    expect(result.current.isReadOnly).toBe(true);
    // checkAccess is mocked to fail, so a COMMENT level here can only have come from the
    // payload - and it is the level kept for an offline reopen.
    expect(readCachedDocumentAccessLevel('shared-comment-id')).toBe('COMMENT');
  });

  it('lets a guest write when the share link payload grants edit', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Editable Share',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta, accessLevel: 'EDIT' });

    const { result } = renderHook(() => useDocument('shared-edit-id', { isSharedDocument: true }), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.accessLevel).toBe('EDIT');
    expect(result.current.isReadOnly).toBe(false);
    // Same again: the failing access check cannot be what made this guest a writer.
    expect(readCachedDocumentAccessLevel('shared-edit-id')).toBe('EDIT');
    // A writer on someone else's link is still a guest, which the notice needs to know.
    expect(result.current.isGuestShareLink).toBe(true);
  });

  it('should load public cloud document for guest direct doc URL when no local copy exists', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Public Shared Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    loadDocumentSpy.mockResolvedValueOnce(null);
    getPublicDocumentSpy.mockResolvedValueOnce({ ydoc, meta });

    const { result } = renderHook(() => useDocument('shared-public-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(loadDocumentSpy).toHaveBeenCalledWith('shared-public-id');
    expect(getPublicDocumentSpy).toHaveBeenCalledWith('shared-public-id');
    expect(getCloudDocumentSpy).not.toHaveBeenCalled();
    expect(result.current.accessLevel).toBe('VIEW');
    expect(result.current.isReadOnly).toBe(true);
  });

  it('should revalidate a cached share-link mirror instead of trusting it as local', async () => {
    useGuestAuth();
    const staleYdoc = new Y.Doc();
    const staleMeta = {
      title: 'Stale Mirror',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const freshYdoc = new Y.Doc();
    const freshMeta = {
      title: 'Live Public Doc',
      createdAt: '2024-01-02T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    loadDocumentSpy.mockResolvedValueOnce({
      ydoc: staleYdoc,
      meta: staleMeta,
      origin: 'public-link',
    });
    getPublicDocumentSpy.mockResolvedValueOnce({ ydoc: freshYdoc, meta: freshMeta });

    const { result } = renderHook(() => useDocument('mirror-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getPublicDocumentSpy).toHaveBeenCalledWith('mirror-id');
    expect(result.current.ydoc).toBe(freshYdoc);
    expect(result.current.meta).toEqual(freshMeta);
  });

  it('should not invent a writable blank doc for a known share link opened offline', async () => {
    useGuestAuth();
    const isPublicLinkSpy = jest
      .spyOn(documentService, 'isPublicLinkDocument')
      .mockReturnValue(true);
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: false, isOffline: true });
    loadDocumentSpy.mockResolvedValueOnce(null);
    getPublicDocumentSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const { result } = renderHook(() => useDocument('known-link-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getCloudDocumentSpy).not.toHaveBeenCalled();
    expect(result.current.meta).toBeNull();
    expect(result.current.errorState).toMatchObject({ title: 'Document unavailable offline' });

    isPublicLinkSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('should handle load errors', async () => {
    getCloudDocumentSpy.mockRejectedValue(new Error('Load failed'));

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toEqual(
      new Error('An unexpected error occurred while loading this document.')
    );
    expect(result.current.errorState).toMatchObject({
      kind: 'generic',
      title: 'Unable to open this document',
    });
    expect(result.current.meta).toBeNull();

    consoleErrorSpy.mockRestore();
  });

  it('should update metadata', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Updated Title' });
    });

    await act(async () => {
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Updated Title');
    });

    expect(updateMetadataSpy).toHaveBeenCalledWith(
      'test-id',
      expect.objectContaining({
        title: 'Updated Title',
      })
    );

    // Check if CustomEvent was dispatched
    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ title: 'Updated Title' }),
        }),
      })
    );
  });

  it('should emit document-meta-updated on load so a stale sidebar reconciles', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Fresh Title From Elsewhere',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ title: 'Fresh Title From Elsewhere' }),
        }),
      })
    );
  });

  it('should mirror local title edits into the shared Yjs meta map', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Updated Title' });
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Updated Title');
    });

    expect(getYjsStringMap(ydoc, 'meta').get('title')).toBe('Updated Title');
  });

  it('should not fan out a second title event for its own Yjs echo', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    dispatchEventSpy.mockClear();

    await act(async () => {
      result.current.updateMeta({ title: 'Typed Title' });
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Typed Title');
    });

    // The map write runs synchronously inside updateMeta, so the observer sees
    // the echo before metaRef commits; only the local edit's own event belongs here.
    const titleEvents = dispatchEventSpy.mock.calls.filter(
      ([event]) => (event as Event).type === 'document-meta-updated'
    );
    expect(titleEvents).toHaveLength(1);
  });

  it('should apply remote Yjs title updates to the editor without re-persisting REST', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    dispatchEventSpy.mockClear();
    updateCloudMetadataSpy.mockClear();
    updateMetadataSpy.mockClear();

    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set('title', 'Remote Title');
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Remote Title');
    });

    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ title: 'Remote Title' }),
        }),
      })
    );
    expect(updateCloudMetadataSpy).not.toHaveBeenCalled();
    expect(updateMetadataSpy).not.toHaveBeenCalled();
  });

  it('should normalize a blank remote Yjs title to Untitled', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set('title', '   ');
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Untitled');
    });

    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ title: 'Untitled' }),
        }),
      })
    );
  });

  it('should mirror local icon edits into the shared Yjs meta map', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const nextIcon = { type: 'emoji', value: '🎉' } as const;

    await act(async () => {
      result.current.updateIcon(nextIcon);
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toEqual(nextIcon);
    });

    expect(getYjsStringMap(ydoc, 'meta').get('icon')).toBe(JSON.stringify(nextIcon));
  });

  it('should mirror local cover edits and removals into the shared Yjs meta map', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const nextCover = {
      type: 'link',
      value: 'https://cdn.example/cover.jpg',
      position: 0.5,
    } as const;

    await act(async () => {
      result.current.updateCover(nextCover);
    });

    await waitFor(() => {
      expect(result.current.meta?.cover).toEqual(nextCover);
    });

    expect(getYjsStringMap(ydoc, 'meta').get('cover')).toBe(JSON.stringify(nextCover));

    await act(async () => {
      result.current.updateCover(null);
    });

    await waitFor(() => {
      expect(result.current.meta?.cover).toBeUndefined();
    });

    expect(getYjsStringMap(ydoc, 'meta').has('cover')).toBe(false);
  });

  it('should not fan out a second icon event for its own Yjs echo', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    dispatchEventSpy.mockClear();

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🎉' });
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toEqual({ type: 'emoji', value: '🎉' });
    });

    // The map write runs synchronously inside commitIconCover, so the observer
    // sees the echo before metaRef commits; only the local edit's own event belongs here.
    const metaEvents = dispatchEventSpy.mock.calls.filter(
      ([event]) => (event as Event).type === 'document-meta-updated'
    );
    expect(metaEvents).toHaveLength(1);
  });

  it('should apply remote Yjs icon and cover updates without re-persisting REST', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    dispatchEventSpy.mockClear();
    updateCloudMetadataSpy.mockClear();
    updateMetadataSpy.mockClear();

    const remoteIcon = { type: 'emoji', value: '🚀' };
    const remoteCover = {
      type: 'link',
      value: 'https://cdn.example/remote.jpg',
      position: 0.3,
    };

    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set('icon', JSON.stringify(remoteIcon));
      getYjsStringMap(ydoc, 'meta').set('cover', JSON.stringify(remoteCover));
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toEqual(remoteIcon);
    });

    await waitFor(() => {
      expect(result.current.meta?.cover).toEqual(remoteCover);
    });

    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ icon: remoteIcon, cover: remoteCover }),
        }),
      })
    );
    expect(updateCloudMetadataSpy).not.toHaveBeenCalled();
    expect(updateMetadataSpy).not.toHaveBeenCalled();
  });

  it('should apply a remote Yjs icon removal to the editor', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      icon: { type: 'emoji', value: '🎉' },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // The seeder mirrors the loaded icon so late joiners see it live.
    await waitFor(() => {
      expect(getYjsStringMap(ydoc, 'meta').get('icon')).toBe(JSON.stringify(meta.icon));
    });

    dispatchEventSpy.mockClear();
    updateMetadataSpy.mockClear();

    await act(async () => {
      getYjsStringMap(ydoc, 'meta').delete('icon');
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toBeUndefined();
    });

    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ title: 'Original Title' }),
        }),
      })
    );
    expect(updateMetadataSpy).not.toHaveBeenCalled();
  });

  it('should apply a remote Yjs cover removal to the editor', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      cover: { type: 'link', value: 'https://example.com/c.jpg', position: 0.3 },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // The seeder mirrors the loaded cover so late joiners see it live.
    await waitFor(() => {
      expect(getYjsStringMap(ydoc, 'meta').get('cover')).toBe(JSON.stringify(meta.cover));
    });

    dispatchEventSpy.mockClear();
    updateMetadataSpy.mockClear();

    await act(async () => {
      getYjsStringMap(ydoc, 'meta').delete('cover');
    });

    await waitFor(() => {
      expect(result.current.meta?.cover).toBeUndefined();
    });

    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'document-meta-updated',
        detail: expect.objectContaining({
          id: 'test-id',
          meta: expect.objectContaining({ title: 'Original Title' }),
        }),
      })
    );
    expect(updateMetadataSpy).not.toHaveBeenCalled();
  });

  it('should ignore invalid remote Yjs icon and cover payloads', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    dispatchEventSpy.mockClear();

    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set('icon', 'not-json');
      getYjsStringMap(ydoc, 'meta').set(
        'cover',
        JSON.stringify({ type: 'link', value: 'http://insecure/x.jpg' })
      );
    });

    // Let any observer-driven dispatch flush; neither payload may apply.
    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.meta?.icon).toBeUndefined();
    expect(result.current.meta?.cover).toBeUndefined();
    const metaEvents = dispatchEventSpy.mock.calls.filter(
      ([event]) => (event as Event).type === 'document-meta-updated'
    );
    expect(metaEvents).toHaveLength(0);
  });

  it('should persist updateIcon through updateCloudIconCover and mirror into IndexedDB', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-icon',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-cloud-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const nextIcon = { type: 'emoji', value: '🚀' } as const;

    await act(async () => {
      result.current.updateIcon(nextIcon);
    });

    await waitFor(() => {
      expect(updateCloudIconCoverSpy).toHaveBeenCalledWith(
        'icon-cloud-id',
        { icon: { type: 'emoji', value: '🚀' } },
        'token-icon'
      );
    });

    // The durable cloud write is mirrored into the local IndexedDB cache.
    await waitFor(() => {
      expect(updateMetadataSpy).toHaveBeenCalledWith(
        'icon-cloud-id',
        expect.objectContaining({ icon: nextIcon })
      );
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toEqual(nextIcon);
    });
  });

  it('should send an explicit null-clear payload for updateCover(null)', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      cover: { type: 'link', value: 'https://cdn.example/old.jpg', position: 0.2 },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-cover',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('cover-cloud-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateCover(null);
    });

    // Clearing needs an explicit null payload; an absent key would mean
    // "leave unchanged" on the icon/cover endpoint.
    await waitFor(() => {
      expect(updateCloudIconCoverSpy).toHaveBeenCalledWith(
        'cover-cloud-id',
        { cover: { type: null, value: null, position: null } },
        'token-cover'
      );
    });

    await waitFor(() => {
      expect(result.current.meta?.cover).toBeUndefined();
    });

    expect(getYjsStringMap(ydoc, 'meta').has('cover')).toBe(false);
  });

  it('should persist updateIcon through updatePublicIconCover for an edit-level guest', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Editable Share',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta, accessLevel: 'EDIT' });
    updatePublicIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('shared-icon-id', { isSharedDocument: true }), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🎉' });
    });

    await waitFor(() => {
      expect(updatePublicIconCoverSpy).toHaveBeenCalledWith('shared-icon-id', {
        icon: { type: 'emoji', value: '🎉' },
      });
    });

    expect(updateCloudIconCoverSpy).not.toHaveBeenCalled();
  });

  it('waits behind an active replay meta write before sending a direct icon PATCH', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    let releaseReplay!: () => void;
    const replayHold = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    const replayPromise = runReplayMetaWrite('icon-queue-id', () => replayHold);

    const { result } = renderHook(() => useDocument('icon-queue-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🚀' });
    });
    expect(updateCloudIconCoverSpy).not.toHaveBeenCalled();

    await act(async () => {
      releaseReplay();
      await replayPromise;
    });

    await waitFor(() => {
      expect(updateCloudIconCoverSpy).toHaveBeenCalledWith(
        'icon-queue-id',
        { icon: { type: 'emoji', value: '🚀' } },
        'token-1'
      );
    });
  });

  it('serializes a direct guest public icon PATCH behind an active replay', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Editable Share',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta, accessLevel: 'EDIT' });
    updatePublicIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    let releaseReplay!: () => void;
    const replayHold = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    const replayPromise = runReplayMetaWrite('shared-icon-queue-id', () => replayHold);

    const { result } = renderHook(
      () => useDocument('shared-icon-queue-id', { isSharedDocument: true }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🎉' });
    });
    expect(updatePublicIconCoverSpy).not.toHaveBeenCalled();

    await act(async () => {
      releaseReplay();
      await replayPromise;
    });

    await waitFor(() => {
      expect(updatePublicIconCoverSpy).toHaveBeenCalledWith('shared-icon-queue-id', {
        icon: { type: 'emoji', value: '🎉' },
      });
    });
  });

  it('clears a stale queued icon patch and acknowledges the marker after a direct success', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-stale-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    mergePendingIconCoverPatch('icon-stale-id', {
      icon: { type: 'emoji', value: '🚀' },
    });
    writePendingSyncEdits('icon-stale-id', 1);

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🚀' });
    });

    await waitFor(() => {
      expect(updateCloudIconCoverSpy).toHaveBeenCalledWith(
        'icon-stale-id',
        { icon: { type: 'emoji', value: '🚀' } },
        'token-1'
      );
      expect(readPendingIconCoverPatch('icon-stale-id')).toBeNull();
      expect(readPendingSyncEdits('icon-stale-id')).toBe(0);
    });
  });

  it('clears only the sent stale field while preserving unrelated queued fields', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      cover: { type: 'link', value: 'https://cdn.example/cover.jpg', position: 0.2 },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-mixed-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    mergePendingIconCoverPatch('icon-mixed-id', {
      icon: { type: 'emoji', value: '🚀' },
      pageWidth: 'WIDE',
    });
    writePendingSyncEdits('icon-mixed-id', 1);

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🚀' });
    });

    await waitFor(() => {
      expect(readPendingIconCoverPatch('icon-mixed-id')).toEqual({ pageWidth: 'WIDE' });
    });
    expect(readPendingSyncEdits('icon-mixed-id')).toBe(1);
  });

  it('keeps a newer queued icon merged during an in-flight direct icon write', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    let resolveDirect!: () => void;
    const directHold = new Promise<void>((resolve) => {
      resolveDirect = resolve;
    });
    updateCloudIconCoverSpy.mockReturnValueOnce(directHold);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-newer-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    mergePendingIconCoverPatch('icon-newer-id', {
      icon: { type: 'emoji', value: '🚀' },
      cover: { type: 'link', value: 'https://cdn.example/old.jpg', position: 0.2 },
      pageWidth: 'WIDE',
    });
    writePendingSyncEdits('icon-newer-id', 1);

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🚀' });
    });
    await waitFor(() => {
      expect(updateCloudIconCoverSpy).toHaveBeenCalledWith(
        'icon-newer-id',
        { icon: { type: 'emoji', value: '🚀' } },
        'token-1'
      );
    });

    // A newer edit lands while the direct PATCH is still in flight.
    mergePendingIconCoverPatch('icon-newer-id', { icon: { type: 'emoji', value: '🌙' } });

    await act(async () => {
      resolveDirect();
      await directHold;
    });

    await waitFor(() => {
      expect(updateMetadataSpy).toHaveBeenCalled();
    });
    expect(readPendingIconCoverPatch('icon-newer-id')).toEqual({
      icon: { type: 'emoji', value: '🌙' },
      cover: { type: 'link', value: 'https://cdn.example/old.jpg', position: 0.2 },
      pageWidth: 'WIDE',
    });
    expect(readPendingSyncEdits('icon-newer-id')).toBe(1);
  });

  it('clears a stale queued icon before a replay waiting on the direct write reads it', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    let resolveDirect!: () => void;
    const directHold = new Promise<void>((resolve) => {
      resolveDirect = resolve;
    });
    updateCloudIconCoverSpy.mockReturnValueOnce(directHold);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-race-replay-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    mergePendingIconCoverPatch('icon-race-replay-id', {
      icon: { type: 'emoji', value: '🚀' },
    });
    writePendingSyncEdits('icon-race-replay-id', 1);

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🚀' });
    });
    await waitFor(() => {
      expect(updateCloudIconCoverSpy).toHaveBeenCalledWith(
        'icon-race-replay-id',
        { icon: { type: 'emoji', value: '🚀' } },
        'token-1'
      );
    });

    let replaySeen: PendingIconCoverPatch | null | undefined;
    const replayPromise = runReplayMetaWrite('icon-race-replay-id', () => {
      replaySeen = readPendingIconCoverPatch('icon-race-replay-id');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(replaySeen).toBeUndefined();

    await act(async () => {
      resolveDirect();
      await directHold;
      await replayPromise;
    });

    expect(replaySeen).toBeNull();
    await waitFor(() => {
      expect(updateMetadataSpy).toHaveBeenCalledWith(
        'icon-race-replay-id',
        expect.objectContaining({ icon: { type: 'emoji', value: '🚀' } })
      );
    });
    expect(readPendingIconCoverPatch('icon-race-replay-id')).toBeNull();
    expect(readPendingSyncEdits('icon-race-replay-id')).toBe(0);
    // Only the direct PATCH ran; the waiting replay saw no stale icon to send.
    expect(updateCloudIconCoverSpy).toHaveBeenCalledTimes(1);
  });

  it('clears a stale queued cover patch while keeping an unrelated queued icon', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      cover: { type: 'link', value: 'https://cdn.example/a.jpg', position: 0.2 },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('cover-stale-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    mergePendingIconCoverPatch('cover-stale-id', {
      icon: { type: 'emoji', value: '📄' },
      cover: { type: 'link', value: 'https://cdn.example/a.jpg', position: 0.2 },
    });
    writePendingSyncEdits('cover-stale-id', 1);

    await act(async () => {
      result.current.updateCover({
        type: 'link',
        value: 'https://cdn.example/a.jpg',
        position: 0.2,
      });
    });

    await waitFor(() => {
      expect(readPendingIconCoverPatch('cover-stale-id')).toEqual({
        icon: { type: 'emoji', value: '📄' },
      });
    });
    expect(readPendingSyncEdits('cover-stale-id')).toBe(1);
  });

  it('should roll back the icon when the durable write rejects and no newer write exists', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-rollback',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockRejectedValue(new Error('durable boom'));
    updateMetadataSpy.mockResolvedValue(undefined);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('rollback-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        result.current.updateIcon({ type: 'emoji', value: '🚀' });
      });

      await waitFor(() => {
        expect(result.current.meta?.icon).toBeUndefined();
      });

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to persist page icon/cover update:',
        expect.any(Error)
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('should not roll back a newer icon when an older icon write fails', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-race',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    let rejectFirst!: (reason?: unknown) => void;
    const firstWrite = new Promise<void>((_, reject) => {
      rejectFirst = reject;
    });
    firstWrite.catch(() => {});
    updateCloudIconCoverSpy.mockReturnValueOnce(firstWrite).mockResolvedValueOnce(undefined);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('icon-race-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        result.current.updateIcon({ type: 'emoji', value: '🥇' });
      });

      await act(async () => {
        result.current.updateIcon({ type: 'emoji', value: '🥈' });
      });

      await act(async () => {
        rejectFirst(new Error('stale icon failure'));
        await firstWrite.catch(() => {});
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => {
        expect(result.current.meta?.icon).toEqual({ type: 'emoji', value: '🥈' });
      });
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('should keep a newer page width when an icon write rolls back', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      pageWidth: 'DEFAULT' as const,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    let rejectIcon!: (reason?: unknown) => void;
    const iconWrite = new Promise<void>((_, reject) => {
      rejectIcon = reject;
    });
    iconWrite.catch(() => {});
    updateCloudIconCoverSpy.mockReturnValueOnce(iconWrite).mockResolvedValueOnce(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('icon-width-rollback-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        result.current.updateIcon({ type: 'emoji', value: '🚀' });
      });
      await act(async () => {
        result.current.updatePageWidth('WIDE');
      });

      await waitFor(() => {
        expect(result.current.meta?.pageWidth).toBe('WIDE');
      });

      await act(async () => {
        rejectIcon(new Error('durable boom'));
        await iconWrite.catch(() => {});
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => {
        expect(result.current.meta?.icon).toBeUndefined();
      });
      expect(result.current.meta?.pageWidth).toBe('WIDE');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('should restore a collaborator-applied page width after a rejected local selection', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      pageWidth: 'DEFAULT' as const,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    let resolveWidth!: () => void;
    const widthWrite = new Promise<void>((resolve) => {
      resolveWidth = resolve;
    });
    updateCloudIconCoverSpy.mockReturnValueOnce(widthWrite);
    updateMetadataSpy.mockResolvedValue(undefined);
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('collab-width-baseline-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        result.current.updatePageWidth('WIDE');
      });
      expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('WIDE');

      // Collaborator changes the width through the shared Yjs meta map while
      // the local WIDE PATCH is still in flight.
      act(() => {
        getYjsStringMap(ydoc, YJS_META_MAP_KEY).set(YJS_META_PAGE_WIDTH_KEY, 'FULL');
      });
      await waitFor(() => {
        expect(result.current.meta?.pageWidth).toBe('FULL');
      });

      // The earlier local success lands late but must not take over the
      // collaborator's applied width or become the accepted baseline.
      await act(async () => {
        resolveWidth();
        await widthWrite;
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(result.current.meta?.pageWidth).toBe('FULL');
      expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');

      let rejectNext!: (reason?: unknown) => void;
      const nextWrite = new Promise<void>((_, reject) => {
        rejectNext = reject;
      });
      nextWrite.catch(() => {});
      updateCloudIconCoverSpy.mockReturnValueOnce(nextWrite);

      await act(async () => {
        result.current.updatePageWidth('DEFAULT');
      });
      await waitFor(() => {
        expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe(
          'DEFAULT'
        );
      });

      await act(async () => {
        rejectNext(new Error('403 Forbidden'));
        await nextWrite.catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => {
        expect(result.current.meta?.pageWidth).toBe('FULL');
      });
      expect(getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY)).toBe('FULL');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('should persist icon locally and queue pending sync while offline', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline',
      isInitializing: false,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-offline-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '📴' });
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toEqual({ type: 'emoji', value: '📴' });
    });

    // Offline there is no durable remote write to attempt; the edit lands in
    // IndexedDB and is queued for a later sync instead.
    expect(updateCloudIconCoverSpy).not.toHaveBeenCalled();
    expect(updatePublicIconCoverSpy).not.toHaveBeenCalled();
    expect(updateMetadataSpy).toHaveBeenCalledWith(
      'icon-offline-id',
      expect.objectContaining({ icon: { type: 'emoji', value: '📴' } })
    );
    expect(readPendingSyncEdits('icon-offline-id')).toBeGreaterThan(0);
    // The counter alone cannot replay the edit, so the exact payload the online
    // path would PATCH is queued beside it.
    expect(readPendingIconCoverPatch('icon-offline-id')).toEqual({
      icon: { type: 'emoji', value: '📴' },
    });
  });

  it('should keep one pending marker when offline icon edits coalesce', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline',
      isInitializing: false,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-coalesce-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '📴' });
    });
    await waitFor(() => {
      expect(readPendingIconCoverPatch('icon-coalesce-id')).toEqual({
        icon: { type: 'emoji', value: '📴' },
      });
    });

    await act(async () => {
      result.current.updateCover({
        type: 'link',
        value: 'https://example.com/cover.png',
        position: 0,
      });
    });
    await waitFor(() => {
      expect(readPendingIconCoverPatch('icon-coalesce-id')).toEqual({
        icon: { type: 'emoji', value: '📴' },
        cover: { type: 'link', value: 'https://example.com/cover.png', position: 0 },
      });
    });

    // Both edits replay as one merged PATCH, so the badge must count one pending
    // operation rather than one marker per picker interaction.
    expect(readPendingSyncEdits('icon-coalesce-id')).toBe(1);
  });

  it('should queue an explicit clear for an icon removed while offline', async () => {
    const ydoc = new Y.Doc();
    const existingIcon = { type: 'builtin', value: 'barcode', color: 'pink' } as const;
    const meta = {
      title: 'Cloud Document',
      icon: existingIcon,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline-clear',
      isInitializing: false,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-offline-clear-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon(null);
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toBeUndefined();
    });

    // A cleared icon is simply absent from the queued meta, and the API reads an
    // absent icon as "leave unchanged", so the reconnect needs this explicit null
    // payload or the removal is silently undone on the next load.
    expect(readPendingIconCoverPatch('icon-offline-clear-id')).toEqual({
      icon: { type: null, value: null },
    });
    expect(updateCloudIconCoverSpy).not.toHaveBeenCalled();
  });

  it('should fall back to local persist plus pending sync on connectivity loss without rolling back', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-flaky',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudIconCoverSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('icon-flaky-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateIcon({ type: 'emoji', value: '🌩️' });
    });

    // The optimistic icon stays: connectivity failures persist locally and
    // queue a sync instead of rolling back.
    await waitFor(() => {
      expect(result.current.meta?.icon).toEqual({ type: 'emoji', value: '🌩️' });
    });

    await waitFor(() => {
      expect(updateMetadataSpy).toHaveBeenCalledWith(
        'icon-flaky-id',
        expect.objectContaining({ icon: { type: 'emoji', value: '🌩️' } })
      );
    });
    expect(readPendingSyncEdits('icon-flaky-id')).toBeGreaterThan(0);
  });

  it('should ignore updateIcon and updateCover on a read-only document', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Read Only',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-view',
    });
    getMyAccessSpy.mockResolvedValue({
      documentId: 'icon-readonly-id',
      allowed: true,
      accessLevel: 'VIEW',
      owner: false,
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('icon-readonly-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.isReadOnly).toBe(true);

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await act(async () => {
        result.current.updateIcon({ type: 'emoji', value: '🚫' });
        result.current.updateCover({
          type: 'link',
          value: 'https://cdn.example/c.jpg',
          position: 0.5,
        });
      });
    } finally {
      warnSpy.mockRestore();
    }

    expect(updateCloudIconCoverSpy).not.toHaveBeenCalled();
    expect(updateMetadataSpy).not.toHaveBeenCalled();
    expect(result.current.meta?.icon).toBeUndefined();
    expect(result.current.meta?.cover).toBeUndefined();
    expect(getYjsStringMap(ydoc, 'meta').has('icon')).toBe(false);
    expect(getYjsStringMap(ydoc, 'meta').has('cover')).toBe(false);
  });

  it('should expose the server sharing context for a space page', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Space Page',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getMyAccessSpy.mockResolvedValue({
      documentId: 'space-doc-id',
      allowed: true,
      accessLevel: 'VIEW',
      owner: true,
      canManageSharing: false,
      space: {
        id: 'space-1',
        name: 'Engineering',
        accessMode: 'CUSTOM',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'VIEW',
        canAdminister: false,
        archived: false,
      },
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('space-doc-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.accessLevel).toBe('VIEW');
    expect(result.current.canManageSharing).toBe(false);
    expect(result.current.documentSpace).toEqual({
      id: 'space-1',
      name: 'Engineering',
      accessMode: 'CUSTOM',
      everyoneAccessLevel: 'VIEW',
      myAccessLevel: 'VIEW',
      canAdminister: false,
      archived: false,
    });
  });

  it('should seed the Yjs meta map for a document created before meta sync existed', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Legacy Doc',
      icon: { type: 'emoji', value: '📜' },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-seed',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('seed-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // A late joiner receives the current values over the live channel.
    await waitFor(() => {
      expect(getYjsStringMap(ydoc, 'meta').get('title')).toBe('Legacy Doc');
    });
    expect(getYjsStringMap(ydoc, 'meta').get('icon')).toBe(JSON.stringify(meta.icon));
  });

  it('should apply a remote icon deletion observed on the Yjs map', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Shared Doc',
      icon: { type: 'emoji', value: '📝' },
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-remote-delete',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('remote-delete-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.meta?.icon).toEqual(meta.icon);

    // A collaborator's delete transaction arrives as a real map deletion —
    // not mere absence — so the local icon is cleared without a REST write.
    await act(async () => {
      getYjsStringMap(ydoc, 'meta').delete('icon');
    });

    await waitFor(() => {
      expect(result.current.meta?.icon).toBeUndefined();
    });
    expect(updateCloudIconCoverSpy).not.toHaveBeenCalled();
  });

  it('should ignore hand-crafted garbage on the Yjs icon key', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Shared Doc',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-garbage',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('garbage-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Non-string values and unparseable JSON must never reach the DOM or Redux.
    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set('icon', 42 as never);
    });
    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set('icon', 'not-json{{{');
    });
    await act(async () => {
      getYjsStringMap(ydoc, 'meta').set(
        'icon',
        JSON.stringify({ type: 'link', value: 'javascript:x' })
      );
    });

    expect(result.current.meta?.icon).toBeUndefined();
  });

  it('should load cloud document when authenticated', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-1',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getCloudDocumentSpy).toHaveBeenCalledWith('cloud-id', 'token-1', {
      includeTrashed: true,
    });
    expect(saveDocumentSpy).toHaveBeenCalledWith('cloud-id', ydoc, meta, {
      touchUpdatedAt: false,
      origin: 'local',
    });
  });

  it('should merge a local snapshot with no pending marker into the cloud read', async () => {
    const cloudYdoc = new Y.Doc();
    cloudYdoc.get('body').insert(0, ['server copy']);
    // An offline edit is the cloud snapshot plus this client's new operations.
    const localYdoc = new Y.Doc();
    Y.applyUpdate(localYdoc, Y.encodeStateAsUpdate(cloudYdoc));
    localYdoc.get('body').insert(0, ['edit that never reached the socket']);
    const meta = {
      title: 'Merged Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    loadDocumentSpy.mockResolvedValue({ ydoc: localYdoc, meta });
    getCloudDocumentSpy.mockResolvedValue({ ydoc: cloudYdoc, meta });

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // The socket still reported "connected" while the edit was made, so nothing
    // blocked the cloud read; without the merge it would overwrite the local copy.
    expect(readPendingSyncEdits('cloud-id')).toBe(0);
    const text = JSON.stringify(result.current.ydoc?.get('body').toDelta() ?? '');
    expect(text).toContain('server copy');
    expect(text).toContain('edit that never reached the socket');
    expect(saveDocumentSpy).toHaveBeenCalledWith('cloud-id', cloudYdoc, meta, {
      touchUpdatedAt: false,
      origin: 'local',
    });
  });

  it('should set aside a local snapshot from a different incarnation before replacing it', async () => {
    const cloudYdoc = new Y.Doc();
    (cloudYdoc as unknown as { clientID: number }).clientID = 1;
    cloudYdoc.get('body').insert(0, ['server copy']);
    // A reseeded row keeps its id but gets new Yjs history. Merging this copy
    // would append a second block tree that BlockNote cannot render.
    const staleLocalYdoc = new Y.Doc();
    (staleLocalYdoc as unknown as { clientID: number }).clientID = 2;
    staleLocalYdoc.get('body').insert(0, ['content from the previous seed']);
    const meta = {
      title: 'Reseeded Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    loadDocumentSpy.mockResolvedValue({ ydoc: staleLocalYdoc, meta });
    getCloudDocumentSpy.mockResolvedValue({ ydoc: cloudYdoc, meta });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const text = JSON.stringify(result.current.ydoc?.get('body').toDelta() ?? '');
      expect(text).toContain('server copy');
      expect(text).not.toContain('content from the previous seed');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Preserved the local snapshot for cloud-id')
      );
      // Client ids prove only that the two histories grew independently, so the copy is
      // kept instead of dropped: dropping it was the last time those edits existed.
      const preserved = readPreservedLocalCopy('cloud-id');
      expect(preserved?.meta.title).toBe('Reseeded Document');
      expect(JSON.stringify(preserved?.ydoc.get('body').toDelta() ?? '')).toContain(
        'content from the previous seed'
      );
      expect(saveDocumentSpy).toHaveBeenCalledWith('cloud-id', cloudYdoc, meta, {
        touchUpdatedAt: false,
        origin: 'local',
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('should merge two independent first writers when the cloud room is still empty', async () => {
    // Offline creation on this device, before anything reached the cloud: the histories
    // are independent, but there is no cloud tree to collide with, so the edits merge.
    const emptyCloudYdoc = new Y.Doc();
    (emptyCloudYdoc as unknown as { clientID: number }).clientID = 1;
    const offlineYdoc = new Y.Doc();
    (offlineYdoc as unknown as { clientID: number }).clientID = 2;
    offlineYdoc.get('body').insert(0, ['edit written offline']);
    const meta = {
      title: 'First writer',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    loadDocumentSpy.mockResolvedValue({ ydoc: offlineYdoc, meta });
    getCloudDocumentSpy.mockResolvedValue({ ydoc: emptyCloudYdoc, meta });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const text = JSON.stringify(result.current.ydoc?.get('body').toDelta() ?? '');
      expect(text).toContain('edit written offline');
      expect(readPreservedLocalCopy('cloud-id')).toBeNull();
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('local snapshot for cloud-id')
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('should fallback to local document when authenticated cloud fetch fails due to connectivity', async () => {
    const localYdoc = new Y.Doc();
    const localMeta = {
      title: 'Local Offline Copy',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline',
      isInitializing: false,
    });

    getCloudDocumentSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    loadDocumentSpy.mockResolvedValue({ ydoc: localYdoc, meta: localMeta });
    getMyAccessSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(loadDocumentSpy).toHaveBeenCalledWith('cloud-id');
    expect(result.current.documentId).toBe('cloud-id');
    expect(result.current.meta?.title).toBe('Local Offline Copy');

    consoleWarnSpy.mockRestore();
  });

  it('should refresh session and fallback to cached local document when cloud fetch returns 401', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cached stale-token copy',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };
    const refresh = jest.fn();

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'stale-token',
      isInitializing: false,
      refresh,
    });

    getCloudDocumentSpy.mockRejectedValueOnce(new DocumentServiceApiError('Unauthorized', 401));
    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(loadDocumentSpy).toHaveBeenCalledWith('cloud-id');
    expect(result.current.documentId).toBe('cloud-id');
    expect(result.current.meta?.title).toBe('Cached stale-token copy');
    expect(result.current.errorState).toBeNull();
  });

  it('should keep local document state on reconnect when pending sync edits exist', async () => {
    const localYdoc = new Y.Doc();
    const localMeta = {
      title: 'Local Pending Changes',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    const networkState = {
      isOnline: false,
      isOffline: true,
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-reconnect',
      isInitializing: false,
    });
    (useNetworkStatus as jest.Mock).mockImplementation(() => networkState);

    window.localStorage.setItem('nextdocs:pending-sync:cloud-id', '2');

    loadDocumentSpy.mockResolvedValue({ ydoc: localYdoc, meta: localMeta });
    getCloudDocumentSpy.mockResolvedValue({
      ydoc: new Y.Doc(),
      meta: {
        title: 'Stale Server Copy',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      },
    });

    const { result, rerender } = renderHook(() => useDocument('cloud-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.meta?.title).toBe('Local Pending Changes');

    networkState.isOnline = true;
    networkState.isOffline = false;
    rerender();

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(loadDocumentSpy).toHaveBeenCalledWith('cloud-id');
    expect(getCloudDocumentSpy).not.toHaveBeenCalled();
    expect(result.current.meta?.title).toBe('Local Pending Changes');
  });

  it('should not create a new untitled placeholder when authenticated offline doc is not cached', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline',
      isInitializing: false,
    });

    getCloudDocumentSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    loadDocumentSpy.mockResolvedValueOnce(null);

    const { result } = renderHook(() => useDocument('cloud-missing-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.errorState?.title).toBe('Document unavailable offline');

    consoleErrorSpy.mockRestore();
  });

  it('should retry loading after document change events when migration finishes', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const recoveredYdoc = new Y.Doc();
    const recoveredMeta = {
      title: 'Recovered Cloud Copy',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-retry',
      isInitializing: false,
    });

    getCloudDocumentSpy
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ ydoc: recoveredYdoc, meta: recoveredMeta });
    loadDocumentSpy.mockResolvedValue(null);

    const { result } = renderHook(() => useDocument('cloud-retry-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.errorState?.title).toBe('Document unavailable offline');
    });

    await act(async () => {
      window.dispatchEvent(new CustomEvent('cloud-documents-changed'));
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Recovered Cloud Copy');
    });

    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(2);
    expect(result.current.errorState).toBeNull();

    consoleErrorSpy.mockRestore();
  });

  it('waits for a queued cloud create before polling access or connecting realtime', async () => {
    const offlineId = '11111111-2222-4333-8444-555555555555';
    const localYdoc = new Y.Doc();
    const localMeta = {
      title: 'Offline Draft',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    queuePendingCloudCreate({ id: offlineId, userId: 'user-1', parentId: null });
    loadDocumentSpy.mockResolvedValue({ ydoc: localYdoc, meta: localMeta });

    const { result } = renderHook(() => useDocument(offlineId), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.meta?.title).toBe('Offline Draft');
    expect(getCloudDocumentSpy).not.toHaveBeenCalled();
    // No cloud row yet: /my-access answers {allowed:false} and a realtime
    // connect answers 1008, both of which would lock the page for good.
    expect(getMyAccessSpy).not.toHaveBeenCalled();
    expect(WebsocketProvider).not.toHaveBeenCalled();

    removePendingCloudCreate(offlineId);

    await waitFor(() => {
      expect(getMyAccessSpy).toHaveBeenCalledWith(offlineId, 'token-1');
    });
    expect(WebsocketProvider).toHaveBeenCalled();
  });

  it('stops waiting for a queued create replayed by another tab', async () => {
    const offlineId = '11111111-2222-4333-8444-555555555555';
    const localYdoc = new Y.Doc();
    const localMeta = {
      title: 'Offline Draft',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    queuePendingCloudCreate({ id: offlineId, userId: 'user-1', parentId: null });
    loadDocumentSpy.mockResolvedValue({ ydoc: localYdoc, meta: localMeta });

    const { result } = renderHook(() => useDocument(offlineId), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(getMyAccessSpy).not.toHaveBeenCalled();

    // The other tab owned the key: this tab only sees it disappear through the
    // storage event, so the queue notification never fires here.
    window.localStorage.removeItem(`nextdocs:pending-cloud-create:${offlineId}`);
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', { key: `nextdocs:pending-cloud-create:${offlineId}` })
      );
    });

    await waitFor(() => {
      expect(getMyAccessSpy).toHaveBeenCalledWith(offlineId, 'token-1');
    });
  });

  it('retries a restricted document once its queued create is no longer pending', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const recoveredYdoc = new Y.Doc();
    const recoveredMeta = {
      title: 'Recovered Offline Draft',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    getCloudDocumentSpy
      .mockRejectedValueOnce(new DocumentServiceApiError('Not found', 404))
      .mockResolvedValueOnce({ ydoc: recoveredYdoc, meta: recoveredMeta });

    const { result } = renderHook(() => useDocument('queued-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.errorState?.kind).toBe('restricted');
    });

    act(() => {
      queuePendingCloudCreate({ id: 'queued-id', userId: 'user-1', parentId: null });
    });
    act(() => {
      removePendingCloudCreate('queued-id');
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Recovered Offline Draft');
    });

    expect(result.current.errorState).toBeNull();
    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(2);
    consoleErrorSpy.mockRestore();
  });

  it('should persist metadata locally while offline for authenticated users', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Untitled',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline',
      isInitializing: false,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Renamed Offline' });
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Renamed Offline');
    });

    expect(updateMetadataSpy).toHaveBeenCalled();
    expect(updateCloudMetadataSpy).not.toHaveBeenCalled();
  });

  it('should keep one pending marker when the same offline title is queued again', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline-title',
      isInitializing: false,
      user: { id: 'user-1' },
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Renamed Offline' });
    });

    await waitFor(() => {
      expect(readPendingMetaPatch('user-1', 'cloud-id')).toEqual({ title: 'Renamed Offline' });
      expect(readPendingSyncEdits('cloud-id')).toBe(1);
    });

    const writesAfterFirstQueue = updateMetadataSpy.mock.calls.length;
    await act(async () => {
      result.current.updateMeta({ title: 'Renamed Offline' });
    });

    await waitFor(() => {
      expect(updateMetadataSpy.mock.calls.length).toBeGreaterThan(writesAfterFirstQueue);
    });
    expect(readPendingSyncEdits('cloud-id')).toBe(1);
  });

  it('should keep one pending marker for a replacement offline title', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline-title',
      isInitializing: false,
      user: { id: 'user-1' },
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    loadDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
    saveDocumentSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'First Offline Title' });
    });
    await waitFor(() => {
      expect(readPendingMetaPatch('user-1', 'cloud-id')).toEqual({ title: 'First Offline Title' });
      expect(readPendingSyncEdits('cloud-id')).toBe(1);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Replacement Offline Title' });
    });
    await waitFor(() => {
      expect(readPendingMetaPatch('user-1', 'cloud-id')).toEqual({
        title: 'Replacement Offline Title',
      });
      // One queued patch is replayed and receipted once; replacement keystrokes
      // must not accumulate markers the single PATCH cannot acknowledge.
      expect(readPendingSyncEdits('cloud-id')).toBe(1);
    });
  });

  it('should preserve cached shared access level when authenticated offline fallback loads local copy', async () => {
    const localYdoc = new Y.Doc();
    const localMeta = {
      title: 'Shared Offline Copy',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    writeCachedDocumentAccessLevel('shared-id', 'VIEW');

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-offline',
      isInitializing: false,
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({
      isOnline: false,
      isOffline: true,
    });

    getCloudDocumentSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    loadDocumentSpy.mockResolvedValue({ ydoc: localYdoc, meta: localMeta });

    const { result } = renderHook(() => useDocument('shared-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.accessLevel).toBe('VIEW');
    expect(result.current.isReadOnly).toBe(true);
    expect(getMyAccessSpy).not.toHaveBeenCalled();

    await act(async () => {
      result.current.updateMeta({ title: 'Should Stay Read Only' });
    });

    expect(saveDocumentSpy).not.toHaveBeenCalled();
    expect(updateCloudMetadataSpy).not.toHaveBeenCalled();

    consoleWarnSpy.mockRestore();
  });

  it('should update cloud metadata when authenticated', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Title',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-2',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Cloud Updated' });
    });

    await waitFor(() => {
      expect(updateCloudMetadataSpy).toHaveBeenCalledWith(
        'cloud-id',
        { title: 'Cloud Updated' },
        'token-2'
      );
    });

    expect(updateMetadataSpy).toHaveBeenCalledWith(
      'cloud-id',
      expect.objectContaining({ title: 'Cloud Updated' })
    );
  });

  it('should normalize a blank title to Untitled instead of sending blank to the cloud', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 't',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-blank',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateCloudMetadataSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useDocument('cloud-blank-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Clearing "th" down to "" (the reported repro) must not PATCH a blank
    // title: blank is normalized to Untitled, which the textarea renders as
    // empty, so the previous "t" must not snap back via rollback.
    await act(async () => {
      result.current.updateMeta({ title: '' });
    });

    await waitFor(() => {
      expect(updateCloudMetadataSpy).toHaveBeenCalledWith(
        'cloud-blank-id',
        { title: 'Untitled' },
        'token-blank'
      );
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Untitled');
    });

    expect(consoleErrorSpy).not.toHaveBeenCalledWith(
      'Failed to persist metadata update:',
      expect.anything()
    );

    consoleErrorSpy.mockRestore();
  });

  it('should normalize a whitespace-only title to Untitled in local metadata', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 't',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: '   ' });
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Untitled');
    });

    expect(updateMetadataSpy).toHaveBeenCalledWith(
      'test-id',
      expect.objectContaining({ title: 'Untitled' })
    );
  });

  it('queues a guest title when the public PATCH fails transiently', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Editable Share',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta, accessLevel: 'EDIT' });
    updatePublicMetadataSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(
      () => useDocument('shared-queue-id', { isSharedDocument: true }),
      { wrapper: createWrapper() }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Guest Rename' });
    });

    // The guest has no cloud queue, but the title is still the only durable copy
    // for lists and search; the replay owner keeps it out of account queues.
    await waitFor(() => {
      expect(readPendingMetaPatch('public', 'shared-queue-id')).toEqual({ title: 'Guest Rename' });
      expect(readPendingSyncEdits('shared-queue-id')).toBe(1);
    });
  });

  it('should send Untitled from a guest that clears the title on a share link', async () => {
    useGuestAuth();
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Editable Share',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getPublicDocumentSpy.mockResolvedValue({ ydoc, meta, accessLevel: 'EDIT' });
    updatePublicMetadataSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(
      () => useDocument('shared-blank-id', { isSharedDocument: true }),
      {
        wrapper: createWrapper(),
      }
    );

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // The anonymous PATCH travels without a token, so it cannot lean on the
    // authenticated path's normalization: the cache and the server have to see
    // the same Untitled the reducer already renders.
    await act(async () => {
      result.current.updateMeta({ title: '  ' });
    });

    await waitFor(() => {
      expect(updatePublicMetadataSpy).toHaveBeenCalledWith('shared-blank-id', {
        title: 'Untitled',
      });
    });

    expect(updateMetadataSpy).toHaveBeenCalledWith(
      'shared-blank-id',
      expect.objectContaining({ title: 'Untitled' })
    );

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Untitled');
    });
  });

  it('should not roll back a newer title when an older metadata write fails', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 't',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-race',
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    let rejectFirst!: (reason?: unknown) => void;
    const firstWrite = new Promise<void>((_, reject) => {
      rejectFirst = reject;
    });
    firstWrite.catch(() => {});
    updateCloudMetadataSpy.mockReturnValueOnce(firstWrite).mockResolvedValueOnce(undefined);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useDocument('race-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'First' });
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Second' });
    });

    await act(async () => {
      rejectFirst(new Error('stale failure'));
      await firstWrite.catch(() => {});
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Second');
    });

    consoleErrorSpy.mockRestore();
  });

  it('should not reload the document when access token rotates for the same user session', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    const authState = {
      isAuthenticated: true,
      accessToken: 'token-1',
      user: { id: 'user-1' },
    };

    (useAuth as jest.Mock).mockImplementation(() => authState);
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result, rerender } = renderHook(() => useDocument('cloud-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(1);
    expect(getCloudDocumentSpy).toHaveBeenLastCalledWith('cloud-id', 'token-1', {
      includeTrashed: true,
    });

    authState.accessToken = 'token-2';
    rerender();

    await act(async () => {
      await Promise.resolve();
    });

    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(1);
    expect(result.current.documentId).toBe('cloud-id');
    expect(result.current.meta?.title).toBe('Cloud Document');
  });

  it('should not reload the document when network status toggles after initial load', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    const networkState = {
      isOnline: true,
      isOffline: false,
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-network',
      user: { id: 'user-1' },
    });
    (useNetworkStatus as jest.Mock).mockImplementation(() => networkState);
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

    const { result, rerender } = renderHook(() => useDocument('cloud-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(1);

    networkState.isOnline = false;
    networkState.isOffline = true;
    rerender();

    await act(async () => {
      await Promise.resolve();
    });

    networkState.isOnline = true;
    networkState.isOffline = false;
    rerender();

    await act(async () => {
      await Promise.resolve();
    });

    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(1);
    expect(result.current.meta?.title).toBe('Cloud Document');
  });

  it('should show restricted state when authenticated explicit document URL returns 404', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-404',
    });

    getCloudDocumentSpy.mockRejectedValueOnce(new DocumentServiceApiError('Not found', 404));

    const { result } = renderHook(() => useDocument('local-id-1'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.documentId).toBe('local-id-1');
    expect(result.current.ydoc).toBeNull();
    expect(result.current.meta).toBeNull();
    expect(result.current.errorState).toMatchObject({
      kind: 'restricted',
      statusCode: 404,
    });
    expect(loadDocumentSpy).not.toHaveBeenCalled();
    expect(createCloudDocumentSpy).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it('should refresh session instead of hiding the document when access revalidation returns 401', async () => {
    jest.useFakeTimers();

    const ydoc = new Y.Doc();
    const meta = {
      title: 'Cloud Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const refresh = jest.fn();

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'stale-token',
      isInitializing: false,
      refresh,
    });
    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    getMyAccessSpy
      .mockResolvedValueOnce({
        documentId: 'cloud-id',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      })
      .mockResolvedValueOnce({
        documentId: 'cloud-id',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      })
      .mockRejectedValueOnce(new DocumentServiceApiError('Unauthorized', 401));

    try {
      const { result } = renderHook(() => useDocument('cloud-id'), { wrapper: createWrapper() });

      await act(async () => {
        // With fake timers enabled, explicitly flush the mount-time async load chain
        // so state updates happen under React's act boundary.
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        jest.advanceTimersByTime(15000);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(refresh).toHaveBeenCalledTimes(1);
      });

      expect(result.current.ydoc).toBe(ydoc);
      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should not update metadata if meta is null', async () => {
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    getCloudDocumentSpy.mockRejectedValue(new Error('Failed'));

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

    result.current.updateMeta({ title: 'Updated' });

    expect(consoleWarnSpy).toHaveBeenCalledWith('Cannot update meta: meta is null');
    expect(updateMetadataSpy).not.toHaveBeenCalled();

    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  });

  it('should handle metadata update errors and rollback', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Test',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({
      ydoc,
      meta,
    });
    updateMetadataSpy.mockRejectedValue(new Error('Update failed'));

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const { result } = renderHook(() => useDocument('test-id'), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    await act(async () => {
      result.current.updateMeta({ title: 'Updated' });
    });

    await waitFor(() => {
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to persist metadata update:',
        expect.any(Error)
      );
    });

    // Verify rollback: title should revert to original
    await waitFor(() => {
      expect(result.current.meta?.title).toBe('Test');
    });

    consoleErrorSpy.mockRestore();
  });

  it('should keep a newer page width when a title write rolls back', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Test',
      pageWidth: 'DEFAULT' as const,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    let rejectTitle!: (reason?: unknown) => void;
    const titleWrite = new Promise<void>((_, reject) => {
      rejectTitle = reject;
    });
    titleWrite.catch(() => {});
    updateCloudMetadataSpy.mockReturnValueOnce(titleWrite);
    updateCloudIconCoverSpy.mockResolvedValue(undefined);
    updateMetadataSpy.mockResolvedValue(undefined);
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const { result } = renderHook(() => useDocument('title-width-rollback-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        result.current.updateMeta({ title: 'Updated' });
      });
      await act(async () => {
        result.current.updatePageWidth('WIDE');
      });

      await waitFor(() => {
        expect(result.current.meta?.pageWidth).toBe('WIDE');
      });

      await act(async () => {
        rejectTitle(new Error('title boom'));
        await titleWrite.catch(() => {});
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => {
        expect(result.current.meta?.title).toBe('Test');
      });
      expect(result.current.meta?.pageWidth).toBe('WIDE');
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('should not dispatch stale responses when id changes', async () => {
    const ydoc1 = new Y.Doc();
    const meta1 = {
      title: 'Doc 1',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const ydoc2 = new Y.Doc();
    const meta2 = {
      title: 'Doc 2',
      createdAt: '2024-01-02T00:00:00.000Z',
      updatedAt: '2024-01-02T00:00:00.000Z',
    };

    // First call hangs, second resolves immediately
    let resolveFirst: ((value: { ydoc: Y.Doc; meta: typeof meta1 }) => void) | undefined;
    const firstPromise = new Promise<{ ydoc: Y.Doc; meta: typeof meta1 }>((resolve) => {
      resolveFirst = resolve;
    });

    getCloudDocumentSpy
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({ ydoc: ydoc2, meta: meta2 });

    const store = createTestStore();
    function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    }

    const { rerender } = renderHook(({ docId }: { docId: string }) => useDocument(docId), {
      wrapper: Wrapper,
      initialProps: { docId: 'doc-1' },
    });

    // Change id before first load resolves.
    await act(async () => {
      rerender({ docId: 'doc-2' });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(store.getState().document.meta?.title).toBe('Doc 2');
    });

    // Now resolve the first (stale) request.
    await act(async () => {
      resolveFirst?.({ ydoc: ydoc1, meta: meta1 });
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    });

    // State should still show Doc 2, not Doc 1
    expect(store.getState().document.meta?.title).toBe('Doc 2');
  });

  it('should not dispatch after unmount', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Test',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    let resolveLoad: ((value: { ydoc: Y.Doc; meta: typeof meta }) => void) | undefined;
    const loadPromise = new Promise<{ ydoc: Y.Doc; meta: typeof meta }>((resolve) => {
      resolveLoad = resolve;
    });
    getCloudDocumentSpy.mockReturnValue(loadPromise);

    const { unmount } = renderHook(() => useDocument('test-id'), {
      wrapper: createWrapper(),
    });

    unmount();

    resolveLoad?.({ ydoc, meta });

    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    expect(getCloudDocumentSpy).toHaveBeenCalledTimes(1);
  });

  it('should return a stable updateMeta reference across re-renders', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Test',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    updateMetadataSpy.mockResolvedValue(undefined);

    const store = createTestStore();
    function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    }

    const { result, rerender } = renderHook(({ docId }: { docId: string }) => useDocument(docId), {
      wrapper: Wrapper,
      initialProps: { docId: 'test-id' },
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    const firstRef = result.current.updateMeta;

    // Re-render with same props — reference should be stable
    rerender({ docId: 'test-id' });

    expect(result.current.updateMeta).toBe(firstRef);
  });

  it('should restore a document, update local Redux state and cache access level to OWNER', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Trashed Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: '2024-01-02T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-restore-test',
    });

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    restoreCloudDocumentFromTrashSpy.mockResolvedValue(undefined);
    getMyAccessSpy.mockResolvedValue({
      documentId: 'trashed-id',
      allowed: true,
      accessLevel: 'OWNER',
      owner: true,
    });

    const store = createTestStore();
    function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    }

    const { result } = renderHook(() => useDocument('trashed-id'), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isReadOnly).toBe(true);
    expect(result.current.meta?.deletedAt).toBe('2024-01-02T00:00:00.000Z');

    await act(async () => {
      await result.current.restore();
    });

    expect(restoreCloudDocumentFromTrashSpy).toHaveBeenCalledWith(
      'trashed-id',
      'token-restore-test'
    );

    expect(result.current.isReadOnly).toBe(false);
    expect(result.current.meta?.deletedAt).toBeUndefined();
    expect(result.current.accessLevel).toBe('OWNER');
    expect(store.getState().document.meta?.deletedAt).toBeUndefined();
  });

  it('should restore document as an EDIT collaborator and retain EDIT accessLevel', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Collaborator Trashed Doc',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: '2024-01-02T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-restore-test',
    });

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    restoreCloudDocumentFromTrashSpy.mockResolvedValue(undefined);
    getMyAccessSpy.mockResolvedValue({
      documentId: 'trashed-collab-id',
      allowed: true,
      accessLevel: 'EDIT',
      owner: false,
    });

    const store = createTestStore();
    function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    }

    const { result } = renderHook(() => useDocument('trashed-collab-id'), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isReadOnly).toBe(true);
    expect(result.current.meta?.deletedAt).toBe('2024-01-02T00:00:00.000Z');

    await act(async () => {
      await result.current.restore();
    });

    expect(restoreCloudDocumentFromTrashSpy).toHaveBeenCalledWith(
      'trashed-collab-id',
      'token-restore-test'
    );

    expect(result.current.isReadOnly).toBe(false);
    expect(result.current.meta?.deletedAt).toBeUndefined();
    expect(result.current.accessLevel).toBe('EDIT');
    expect(store.getState().document.meta?.deletedAt).toBeUndefined();
  });

  it('should detect external restore (e.g. from sidebar), update local Redux state and cache access level to OWNER', async () => {
    const ydoc = new Y.Doc();
    const trashedMeta = {
      title: 'Trashed Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: '2024-01-02T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-restore-test',
    });

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: trashedMeta });
    getMyAccessSpy.mockResolvedValue({
      documentId: 'external-id',
      allowed: true,
      accessLevel: 'OWNER',
      owner: true,
    });

    const store = createTestStore();
    function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    }

    const { result } = renderHook(() => useDocument('external-id'), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isReadOnly).toBe(true);
    expect(result.current.meta?.deletedAt).toBe('2024-01-02T00:00:00.000Z');

    const restoredMeta = {
      ...trashedMeta,
      deletedAt: undefined,
    };
    loadDocumentSpy.mockResolvedValue({ ydoc, meta: restoredMeta });

    await act(async () => {
      window.dispatchEvent(new CustomEvent('local-documents-changed'));
    });

    await waitFor(() => {
      expect(result.current.isReadOnly).toBe(false);
    });

    expect(result.current.meta?.deletedAt).toBeUndefined();
    expect(result.current.accessLevel).toBe('OWNER');
    expect(store.getState().document.meta?.deletedAt).toBeUndefined();
  });

  it('should detect external restore as an EDIT collaborator and retain EDIT accessLevel', async () => {
    const ydoc = new Y.Doc();
    const trashedMeta = {
      title: 'Trashed Document',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: '2024-01-02T00:00:00.000Z',
    };

    (useAuth as jest.Mock).mockReturnValue({
      isAuthenticated: true,
      accessToken: 'token-restore-test',
    });

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: trashedMeta });
    getMyAccessSpy.mockResolvedValue({
      documentId: 'external-collab-id',
      allowed: true,
      accessLevel: 'EDIT',
      owner: false,
    });

    const store = createTestStore();
    function Wrapper({ children }: { children: React.ReactNode }) {
      return <Provider store={store}>{children}</Provider>;
    }

    const { result } = renderHook(() => useDocument('external-collab-id'), { wrapper: Wrapper });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.isReadOnly).toBe(true);
    expect(result.current.meta?.deletedAt).toBe('2024-01-02T00:00:00.000Z');

    const restoredMeta = {
      ...trashedMeta,
      deletedAt: undefined,
    };
    loadDocumentSpy.mockResolvedValue({ ydoc, meta: restoredMeta });

    await act(async () => {
      window.dispatchEvent(new CustomEvent('local-documents-changed'));
    });

    await waitFor(() => {
      expect(result.current.isReadOnly).toBe(false);
    });

    expect(result.current.meta?.deletedAt).toBeUndefined();
    expect(result.current.accessLevel).toBe('EDIT');
    expect(store.getState().document.meta?.deletedAt).toBeUndefined();
  });

  describe('in-tab access changes', () => {
    let hiddenSpy: jest.SpyInstance | undefined;

    afterEach(() => {
      hiddenSpy?.mockRestore();
      hiddenSpy = undefined;
    });

    it('re-reads the caller level and turns the editor read-only after a self-demotion', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Handing over',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      let level: 'OWNER' | 'VIEW' = 'OWNER';
      getMyAccessSpy.mockImplementation(async (documentId: string) => ({
        documentId,
        allowed: true,
        accessLevel: level,
        owner: true,
        canManageSharing: level === 'OWNER',
      }));
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });
      expect(result.current.accessLevel).toBe('OWNER');
      expect(result.current.isReadOnly).toBe(false);
      expect(result.current.canManageSharing).toBe(true);

      level = 'VIEW';
      act(() => {
        dispatchDocumentAccessChanged('access-change-id');
      });

      await waitFor(() => {
        expect(result.current.accessLevel).toBe('VIEW');
      });
      expect(result.current.isReadOnly).toBe(true);
      expect(result.current.canManageSharing).toBe(false);
      expect(readCachedDocumentAccessLevel('access-change-id')).toBe('VIEW');
    });

    it.each([403, 404])('restricts the page when an access re-read returns %s', async (status) => {
      getCloudDocumentSpy.mockResolvedValue({
        ydoc: new Y.Doc(),
        meta: {
          title: 'Page',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      });
      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      getMyAccessSpy.mockRejectedValueOnce(new DocumentServiceApiError('Denied', status));
      act(() => dispatchDocumentAccessChanged('access-change-id'));
      await waitFor(() => expect(result.current.errorState?.kind).toBe('restricted'));
      expect(result.current.accessLevel).toBeNull();
      expect(result.current.ydoc).toBeNull();
    });

    it('restricts the page when the access re-read reports no access', async () => {
      getCloudDocumentSpy.mockResolvedValue({
        ydoc: new Y.Doc(),
        meta: {
          title: 'Page',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      });
      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      getMyAccessSpy.mockResolvedValueOnce({
        documentId: 'access-change-id',
        allowed: false,
        accessLevel: null,
        owner: false,
        canManageSharing: false,
      });
      act(() => dispatchDocumentAccessChanged('access-change-id'));

      await waitFor(() => expect(result.current.errorState?.kind).toBe('restricted'));
      expect(result.current.accessLevel).toBeNull();
    });

    it('refreshes the session instead of restricting on a stale token', async () => {
      getCloudDocumentSpy.mockResolvedValue({
        ydoc: new Y.Doc(),
        meta: {
          title: 'Page',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      });
      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      mockRefreshSession.mockClear();

      getMyAccessSpy.mockRejectedValueOnce(new DocumentServiceApiError('Stale token', 401));
      act(() => dispatchDocumentAccessChanged('access-change-id'));

      await waitFor(() => expect(mockRefreshSession).toHaveBeenCalled());
      expect(result.current.errorState?.kind).not.toBe('restricted');
    });

    it('ignores a non-API error during the access re-read', async () => {
      getCloudDocumentSpy.mockResolvedValue({
        ydoc: new Y.Doc(),
        meta: {
          title: 'Page',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      });
      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const callsAfterLoad = getMyAccessSpy.mock.calls.length;
      getMyAccessSpy.mockRejectedValueOnce(new Error('Network down'));
      await act(async () => {
        dispatchDocumentAccessChanged('access-change-id');
      });

      // The initial load already called the spy; only a new request proves the
      // listener re-read ran and settled.
      await waitFor(() => expect(getMyAccessSpy.mock.calls.length).toBe(callsAfterLoad + 1));
      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops a fulfilled access re-read from an earlier visit to the same document', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc A',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let resolveVisit1: (value: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveVisit1 = resolve;
        })
      );
      act(() => dispatchDocumentAccessChanged('doc-a'));

      // Reopen doc-a via doc-b before visit 1's re-read resolves
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(result.current.accessLevel).toBe('EDIT'));

      await act(async () => {
        resolveVisit1({
          documentId: 'doc-a',
          allowed: true,
          accessLevel: 'VIEW',
          owner: false,
          canManageSharing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops a stale poll from an earlier opening of the same document', async () => {
      const docMeta = {
        title: 'Doc Poll Reopen',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(2));

      let rejectPollVisit1: (err: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectPollVisit1 = reject;
        })
      );
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(3));

      // Keep doc-b/doc-a reopen hidden so doc-a's new visit doesn't even bump accessEventSeqRef
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        rejectPollVisit1(new DocumentServiceApiError('Forbidden', 403));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('does not republish ydoc in loadDoc if enterRestrictedState ran while saveDocument was awaiting', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc Mid-Load Revoke',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      let resolveSave: () => void = () => {};
      saveDocumentSpy.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
      );
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: 'mid-load-doc',
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          canManageSharing: false,
        })
        .mockResolvedValueOnce({
          documentId: 'mid-load-doc',
          allowed: false,
          accessLevel: null,
          owner: false,
          canManageSharing: false,
        });

      const { result } = renderHook(() => useDocument('mid-load-doc'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(saveDocumentSpy).toHaveBeenCalled());

      act(() => {
        dispatchDocumentAccessChanged('mid-load-doc');
      });
      await waitFor(() => expect(result.current.errorState?.kind).toBe('restricted'));

      await act(async () => {
        resolveSave();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.ydoc).toBeNull();
      expect(result.current.errorState?.kind).toBe('restricted');
    });

    it('ignores an access re-read failure that is neither stale nor a revocation', async () => {
      getCloudDocumentSpy.mockResolvedValue({
        ydoc: new Y.Doc(),
        meta: {
          title: 'Page',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      });
      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      const callsAfterLoad = getMyAccessSpy.mock.calls.length;
      getMyAccessSpy.mockRejectedValueOnce(new DocumentServiceApiError('Server error', 500));
      await act(async () => {
        dispatchDocumentAccessChanged('access-change-id');
      });

      await waitFor(() => expect(getMyAccessSpy.mock.calls.length).toBe(callsAfterLoad + 1));
      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops a fulfilled access re-read from an earlier visit to the same document', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc A',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let resolveVisit1: (value: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveVisit1 = resolve;
        })
      );
      act(() => dispatchDocumentAccessChanged('doc-a'));

      // Reopen doc-a via doc-b before visit 1's re-read resolves
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(result.current.accessLevel).toBe('EDIT'));

      await act(async () => {
        resolveVisit1({
          documentId: 'doc-a',
          allowed: true,
          accessLevel: 'VIEW',
          owner: false,
          canManageSharing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops a stale poll from an earlier opening of the same document', async () => {
      const docMeta = {
        title: 'Doc Poll Reopen',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(2));

      let rejectPollVisit1: (err: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectPollVisit1 = reject;
        })
      );
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(3));

      // Keep doc-b/doc-a reopen hidden so doc-a's new visit doesn't even bump accessEventSeqRef
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        rejectPollVisit1(new DocumentServiceApiError('Forbidden', 403));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('does not republish ydoc in loadDoc if enterRestrictedState ran while saveDocument was awaiting', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc Mid-Load Revoke',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      let resolveSave: () => void = () => {};
      saveDocumentSpy.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
      );
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: 'mid-load-doc',
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          canManageSharing: false,
        })
        .mockResolvedValueOnce({
          documentId: 'mid-load-doc',
          allowed: false,
          accessLevel: null,
          owner: false,
          canManageSharing: false,
        });

      const { result } = renderHook(() => useDocument('mid-load-doc'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(saveDocumentSpy).toHaveBeenCalled());

      act(() => {
        dispatchDocumentAccessChanged('mid-load-doc');
      });
      await waitFor(() => expect(result.current.errorState?.kind).toBe('restricted'));

      await act(async () => {
        resolveSave();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.ydoc).toBeNull();
      expect(result.current.errorState?.kind).toBe('restricted');
    });

    it('ignores an access change for another document', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Other page',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

      const { result } = renderHook(() => useDocument('this-document-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });
      getMyAccessSpy.mockClear();

      act(() => {
        dispatchDocumentAccessChanged('another-document-id');
      });

      expect(getMyAccessSpy).not.toHaveBeenCalled();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops an access re-read that resolves after the panel switched documents', async () => {
      const metaA = {
        title: 'Doc A',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      const metaB = {
        title: 'Doc B',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy
        .mockResolvedValueOnce({ ydoc: new Y.Doc(), meta: metaA })
        .mockResolvedValueOnce({ ydoc: new Y.Doc(), meta: metaB });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.accessLevel).toBe('EDIT');

      let resolveA: (value: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveA = resolve;
        })
      );
      act(() => dispatchDocumentAccessChanged('doc-a'));

      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      const levelForB = result.current.accessLevel;

      await act(async () => {
        resolveA({
          documentId: 'doc-a',
          allowed: false,
          accessLevel: null,
          owner: false,
          canManageSharing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      // A's denial belongs to a page that is no longer open.
      expect(result.current.documentId).toBe('doc-b');
      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe(levelForB);
    });

    it('keeps the newest access event when an older re-read resolves last', async () => {
      // The 15s poll would re-read the default EDIT level after this event ordering
      // settles; hide the tab so only the two in-tab re-reads are in play.
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      getCloudDocumentSpy.mockResolvedValue({
        ydoc: new Y.Doc(),
        meta: {
          title: 'Page',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
        },
      });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'access-change-id',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result } = renderHook(() => useDocument('access-change-id'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let resolveOlder: ((value: unknown) => void) | undefined;
      getMyAccessSpy
        .mockReturnValueOnce(
          new Promise((resolve) => {
            resolveOlder = resolve;
          })
        )
        .mockResolvedValueOnce({
          documentId: 'access-change-id',
          allowed: true,
          accessLevel: 'COMMENT',
          owner: false,
          canManageSharing: false,
        });

      await act(async () => {
        dispatchDocumentAccessChanged('access-change-id');
        dispatchDocumentAccessChanged('access-change-id');
      });
      await waitFor(() => expect(result.current.accessLevel).toBe('COMMENT'));

      await act(async () => {
        resolveOlder?.({
          documentId: 'access-change-id',
          allowed: true,
          accessLevel: 'VIEW',
          owner: false,
          canManageSharing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      // The first event's read resolved after the second; its older answer must not win.
      expect(result.current.accessLevel).toBe('COMMENT');
    });

    it('drops an access re-read from an earlier visit to the same document on both resolve and reject', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc A',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let rejectVisit1: (err: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectVisit1 = reject;
        })
      );
      act(() => dispatchDocumentAccessChanged('doc-a'));

      // Switch doc-a -> doc-b -> doc-a before visit 1's re-read settles
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        rejectVisit1(new DocumentServiceApiError('Forbidden', 403));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops a fulfilled access re-read from an earlier visit to the same document', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc A',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      let resolveVisit1: (value: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveVisit1 = resolve;
        })
      );
      act(() => dispatchDocumentAccessChanged('doc-a'));

      // Reopen doc-a via doc-b before visit 1's re-read resolves
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(result.current.accessLevel).toBe('EDIT'));

      await act(async () => {
        resolveVisit1({
          documentId: 'doc-a',
          allowed: true,
          accessLevel: 'VIEW',
          owner: false,
          canManageSharing: false,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('drops a stale poll from an earlier opening of the same document', async () => {
      const docMeta = {
        title: 'Doc Poll Reopen',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: 'doc-a',
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        canManageSharing: false,
      });

      const { result, rerender } = renderHook(
        ({ docId }: { docId: string }) => useDocument(docId),
        { wrapper: createWrapper(), initialProps: { docId: 'doc-a' } }
      );
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(2));

      let rejectPollVisit1: (err: unknown) => void = () => {};
      getMyAccessSpy.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectPollVisit1 = reject;
        })
      );
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(3));

      // Keep doc-b/doc-a reopen hidden so doc-a's new visit doesn't even bump accessEventSeqRef
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      await act(async () => {
        rerender({ docId: 'doc-b' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-b'));
      await act(async () => {
        rerender({ docId: 'doc-a' });
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.documentId).toBe('doc-a'));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        rejectPollVisit1(new DocumentServiceApiError('Forbidden', 403));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('EDIT');
    });

    it('does not republish ydoc in loadDoc if enterRestrictedState ran while saveDocument was awaiting', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const docMeta = {
        title: 'Doc Mid-Load Revoke',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      let resolveSave: () => void = () => {};
      saveDocumentSpy.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
      );
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: 'mid-load-doc',
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          canManageSharing: false,
        })
        .mockResolvedValueOnce({
          documentId: 'mid-load-doc',
          allowed: false,
          accessLevel: null,
          owner: false,
          canManageSharing: false,
        });

      const { result } = renderHook(() => useDocument('mid-load-doc'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(saveDocumentSpy).toHaveBeenCalled());

      act(() => {
        dispatchDocumentAccessChanged('mid-load-doc');
      });
      await waitFor(() => expect(result.current.errorState?.kind).toBe('restricted'));

      await act(async () => {
        resolveSave();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(result.current.ydoc).toBeNull();
      expect(result.current.errorState?.kind).toBe('restricted');
    });

    it('drops a stale poll rejection and stale trash-fetch result when a newer access event arrived', async () => {
      const docMeta = {
        title: 'Doc Poll',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      let mode: 'owner' | 'hang-poll' | 'view' = 'owner';
      getMyAccessSpy.mockImplementation(async (documentId: string) => {
        if (mode === 'hang-poll') {
          mode = 'view';
          return new Promise((_, reject) => {
            rejectPoll = reject;
          });
        }
        return {
          documentId,
          allowed: true,
          accessLevel: mode === 'view' ? 'VIEW' : 'OWNER',
          owner: mode !== 'view',
          canManageSharing: mode !== 'view',
        };
      });

      const { result } = renderHook(() => useDocument('poll-doc'), { wrapper: createWrapper() });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(2));

      let rejectPoll: (err: unknown) => void = () => {};
      mode = 'hang-poll';

      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(mode).toBe('view'));

      act(() => {
        dispatchDocumentAccessChanged('poll-doc');
      });
      await waitFor(() => expect(result.current.accessLevel).toBe('VIEW'));

      await act(async () => {
        rejectPoll(new DocumentServiceApiError('Forbidden', 403));
        await Promise.resolve();
      });

      expect(result.current.errorState).toBeNull();
      expect(result.current.accessLevel).toBe('VIEW');
    });

    it('drops a stale trash-fetch result when a newer access event arrived before getCloudDocument resolved', async () => {
      const docMeta = {
        title: 'Doc Trash Race',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValueOnce({ ydoc: new Y.Doc(), meta: docMeta });
      let pollState: 'edit' | 'trashed-owner' | 'view' = 'edit';
      getMyAccessSpy.mockImplementation(async (documentId: string) => ({
        documentId,
        allowed: true,
        trashed: pollState === 'trashed-owner',
        accessLevel:
          pollState === 'trashed-owner' ? 'OWNER' : pollState === 'edit' ? 'EDIT' : 'VIEW',
        owner: pollState === 'trashed-owner',
        canManageSharing: pollState === 'trashed-owner',
      }));

      const { result } = renderHook(() => useDocument('trash-race-doc'), {
        wrapper: createWrapper(),
      });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(getMyAccessSpy).toHaveBeenCalledTimes(2));
      expect(result.current.accessLevel).toBe('EDIT');

      let resolveCloudCopy: (value: unknown) => void = () => {};
      getCloudDocumentSpy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveCloudCopy = resolve;
        })
      );
      pollState = 'trashed-owner';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(getCloudDocumentSpy).toHaveBeenCalledTimes(2));

      // Newer access event arrives and resolves VIEW while getCloudDocument is in flight
      pollState = 'view';
      act(() => {
        dispatchDocumentAccessChanged('trash-race-doc');
      });
      await waitFor(() => expect(result.current.accessLevel).toBe('VIEW'));

      await act(async () => {
        resolveCloudCopy({
          ydoc: new Y.Doc(),
          meta: { ...docMeta, deletedAt: '2024-01-02T00:00:00.000Z' },
        });
        await Promise.resolve();
      });

      expect(result.current.accessLevel).toBe('VIEW');
      expect(result.current.meta?.deletedAt).toBeUndefined();
    });

    it('skips realtime session access overwrite when a newer access event arrived while keeping the socket', async () => {
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const validUuid = '12345678-1234-1234-1234-123456789012';
      const docMeta = {
        title: 'Realtime Seq',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          canManageSharing: false,
        })
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'VIEW',
          owner: false,
          canManageSharing: false,
        });

      let resolveSession: (value: unknown) => void = () => {};
      createRealtimeSessionSpy.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSession = resolve;
        })
      );

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      await waitFor(() => expect(createRealtimeSessionSpy).toHaveBeenCalled());

      act(() => {
        dispatchDocumentAccessChanged(validUuid);
      });
      await waitFor(() => expect(result.current.accessLevel).toBe('VIEW'));

      await act(async () => {
        resolveSession({
          wsUrl: 'ws://localhost:1234',
          documentId: validUuid,
          accessLevel: 'EDIT',
        });
        await Promise.resolve();
      });

      expect(result.current.accessLevel).toBe('VIEW');
      expect(result.current.realtimeProvider).not.toBeNull();
    });

    it('retries realtime session instead of restricting when a 403/404 was superseded by a newer access event', async () => {
      jest.useFakeTimers();
      hiddenSpy = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      const validUuid = '12345678-1234-1234-1234-123456789012';
      const docMeta = {
        title: 'Realtime Superseded 403',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      getCloudDocumentSpy.mockResolvedValue({ ydoc: new Y.Doc(), meta: docMeta });
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          canManageSharing: false,
        })
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'VIEW',
          owner: false,
          canManageSharing: false,
        });

      let rejectSession: (err: unknown) => void = () => {};
      createRealtimeSessionSpy
        .mockReturnValueOnce(
          new Promise((_, reject) => {
            rejectSession = reject;
          })
        )
        .mockResolvedValueOnce({
          wsUrl: 'ws://localhost:1234',
          documentId: validUuid,
          accessLevel: 'VIEW',
        });

      try {
        const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });
        await act(async () => {
          for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
          }
        });
        expect(result.current.isLoading).toBe(false);
        expect(createRealtimeSessionSpy).toHaveBeenCalledTimes(1);

        act(() => {
          dispatchDocumentAccessChanged(validUuid);
        });
        await act(async () => {
          for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
          }
        });
        expect(result.current.accessLevel).toBe('VIEW');

        await act(async () => {
          rejectSession(new DocumentServiceApiError('Forbidden', 403));
          await Promise.resolve();
        });

        expect(result.current.errorState).toBeNull();
        expect(result.current.accessLevel).toBe('VIEW');

        await act(async () => {
          jest.advanceTimersByTime(500);
          for (let i = 0; i < 6; i += 1) {
            await Promise.resolve();
          }
        });

        expect(createRealtimeSessionSpy).toHaveBeenCalledTimes(2);
        expect(result.current.realtimeProvider).not.toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('realtime access revalidation and close handling', () => {
    const validUuid = '12345678-1234-1234-1234-123456789012';

    beforeEach(() => {
      registeredStatusHandler = null;
      registeredCloseHandler = null;
      mockOn.mockClear();
      mockOff.mockClear();
      mockDestroy.mockClear();
      mockSetLocalStateField.mockClear();
    });

    it('reconnects with the rotated token after a refresh', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      const authState = {
        isAuthenticated: true,
        accessToken: 'token-old',
        isInitializing: false,
        refresh: mockRefreshSession,
      };

      (useAuth as jest.Mock).mockImplementation(() => authState);
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

      const { result, rerender } = renderHook(() => useDocument(validUuid), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });
      await waitFor(() => {
        expect(WebsocketProvider).toHaveBeenCalledTimes(1);
      });

      authState.accessToken = 'token-new';
      rerender();

      await waitFor(() => {
        expect(WebsocketProvider).toHaveBeenCalledTimes(2);
      });
      expect(mockDestroy).toHaveBeenCalledTimes(1);
    });

    it('should skip access polling when isRealtimeConnected is true', async () => {
      jest.useFakeTimers();

      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-realtime',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await act(async () => {
        // Flush initial mount loadDoc promise chain
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Verify the websocket provider was created and status handler was registered
      expect(registeredStatusHandler).not.toBeNull();

      // Simulate websocket connection status change to 'connected'
      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // Advance timers by 15000ms. Since isRealtimeConnected is true, polling should be skipped.
      getMyAccessSpy.mockClear();
      await act(async () => {
        jest.advanceTimersByTime(15000);
        await Promise.resolve();
      });

      // getMyAccess should NOT have been called again (which would happen if client polled)
      expect(getMyAccessSpy).not.toHaveBeenCalled();

      jest.useRealTimers();
    });

    it('should handle websocket 1008 close code by verifying access and refreshing token on 401', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      const refresh = jest.fn();
      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-realtime',
        isInitializing: false,
        refresh,
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

      // Initial access check is allowed
      getMyAccessSpy.mockResolvedValueOnce({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      expect(registeredStatusHandler).not.toBeNull();

      // Simulate websocket connection status change to 'connected'
      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // Mock getMyAccess during close to throw 401 (stale session)
      getMyAccessSpy.mockRejectedValueOnce(new DocumentServiceApiError('Unauthorized', 401));

      // Simulate connection close with 1008
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });

      // Verify refresh was triggered and errorState was not set to restricted
      await waitFor(() => {
        expect(refresh).toHaveBeenCalledTimes(1);
      });
      expect(result.current.errorState).toBeNull();
    });

    it('should handle websocket 1008 close code by showing restricted error on 403/404', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-realtime',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValueOnce({ ydoc, meta });

      // Initial access check is allowed
      getMyAccessSpy.mockResolvedValueOnce({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      expect(registeredStatusHandler).not.toBeNull();

      // Simulate websocket connection status change to 'connected'
      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // Mock getMyAccess to throw 403 (access revoked)
      getMyAccessSpy.mockRejectedValueOnce(new DocumentServiceApiError('Forbidden', 403));

      // Simulate connection close with 1008
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });

      // Verify UI is transitioned to restricted error state
      await waitFor(() => {
        expect(result.current.errorState).toMatchObject({
          kind: 'restricted',
          statusCode: 403,
        });
      });
      expect(result.current.ydoc).toBeNull();
    });

    it('should show the trash copy when a 4404 close leaves access intact', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Purged Room Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      const trashedMeta = {
        ...meta,
        deletedAt: '2024-01-03T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-4404',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
      getMyAccessSpy.mockResolvedValueOnce({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      const cloudCallsAfterLoad = getCloudDocumentSpy.mock.calls.length;
      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // Yhub lost the room, but the user kept access and the page still has a
      // retained trash copy. That is not a revocation, so the close must not flip
      // the editor to the restricted screen.
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        trashed: true,
      });
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: trashedMeta });

      act(() => {
        registeredCloseHandler!({ code: 4404 });
      });

      // The load already asked for the trashed scope; the close has to ask again,
      // after the access check proves the page is still readable.
      await waitFor(() => {
        expect(getCloudDocumentSpy.mock.calls.length).toBeGreaterThan(cloudCallsAfterLoad);
      });
      expect(getCloudDocumentSpy.mock.calls.at(-1)).toEqual([
        validUuid,
        'token-4404',
        { includeTrashed: true },
      ]);
      await waitFor(() => {
        expect(result.current.meta?.deletedAt).toBe('2024-01-03T00:00:00.000Z');
      });
      expect(result.current.errorState).toBeNull();
      expect(result.current.isReadOnly).toBe(true);
      expect(mockProviderInstance.shouldConnect).toBe(false);
    });

    it('should restrict when a 4404 close leaves no retained trash copy', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Purged Room Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-4404-gone',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
      getMyAccessSpy.mockResolvedValueOnce({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const cloudCallsAfterLoad = getCloudDocumentSpy.mock.calls.length;
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        trashed: false,
      });

      act(() => {
        registeredCloseHandler!({ code: 4404 });
      });

      // Access survived but the room did not, and there is no trash copy to show:
      // reconnecting would silently present an empty document.
      await waitFor(() => {
        expect(result.current.errorState).toMatchObject({
          kind: 'restricted',
          statusCode: 404,
        });
      });
      expect(getCloudDocumentSpy).toHaveBeenCalledTimes(cloudCallsAfterLoad);
    });

    it('should refresh instead of restricting when the 4404 access check returns 401', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Purged Room Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-4404-stale',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
      getMyAccessSpy.mockResolvedValueOnce({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      getMyAccessSpy.mockRejectedValueOnce(new DocumentServiceApiError('Unauthorized', 401));

      act(() => {
        registeredCloseHandler!({ code: 4404 });
      });

      await waitFor(() => {
        expect(mockRefreshSession).toHaveBeenCalledTimes(1);
      });
      expect(result.current.errorState).toBeNull();
    });

    it('should retry after a transient 4404 access check instead of restricting', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Purged Room Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-4404-transient',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValueOnce({ ydoc, meta });
      getMyAccessSpy.mockResolvedValueOnce({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      getMyAccessSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      act(() => {
        registeredCloseHandler!({ code: 4404 });
      });

      await waitFor(() => {
        expect(mockConnect).toHaveBeenCalledTimes(1);
      });
      // The 4404 handler drops the provider; a transient verification failure must
      // put it back so connection-driven comment refreshes keep working.
      await waitFor(() => {
        expect(result.current.realtimeProvider).not.toBeNull();
      });
      expect(result.current.errorState).toBeNull();
    });

    it('should keep reconnecting when the access re-check after a 1008 close fails transiently', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-transient',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      mockProviderInstance.shouldConnect = true;

      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // The client lost the network while the socket was closing: neither an
      // expired token nor a revocation, just a failed re-check.
      getMyAccessSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });

      // The handler stops reconnection while it decides, then has to hand control
      // back; otherwise the socket stays closed for the rest of the session.
      expect(mockProviderInstance.shouldConnect).toBe(false);

      // @y/websocket already spent its one retry by the time this slow round trip
      // answers, so the flag alone would not reopen anything.
      await waitFor(() => {
        expect(mockConnect).toHaveBeenCalledTimes(1);
      });
      expect(result.current.errorState).toBeNull();
    });

    it('should keep reconnecting when the trashed-copy fetch after a 1008 close fails transiently', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-trash-transient',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      mockProviderInstance.shouldConnect = true;

      // The document left the trash scope it loaded with, so the close handler
      // asks for the trashed copy to tell a trash move from a revocation.
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
        trashed: true,
      });

      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // The trash follow-up fails on a flaky link; nothing proves revocation.
      getCloudDocumentSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });

      expect(mockProviderInstance.shouldConnect).toBe(false);

      await waitFor(() => {
        expect(mockConnect).toHaveBeenCalledTimes(1);
      });
      expect(getCloudDocumentSpy).toHaveBeenCalledTimes(2);
      expect(result.current.errorState).toBeNull();
    });

    it('should back off repeated 1008 closes and reset once the socket reconnects', async () => {
      jest.useFakeTimers();

      const ydoc = new Y.Doc();
      const meta = {
        title: 'Realtime Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-close-backoff',
        isInitializing: false,
        refresh: mockRefreshSession,
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'EDIT',
        owner: false,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await act(async () => {
        // Flush initial mount loadDoc promise chain
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await waitFor(() => {
        expect(registeredCloseHandler).not.toBeNull();
      });
      mockProviderInstance.shouldConnect = true;

      const flushMicrotasks = async () => {
        await act(async () => {
          for (let i = 0; i < 5; i += 1) {
            await Promise.resolve();
          }
        });
      };

      // First close: the access re-check passes, so the resume needs no wait.
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });
      await flushMicrotasks();
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockConnect).toHaveBeenCalledTimes(1);

      // Second close: the retry waits (500ms base), so a server that keeps
      // refusing is not hit as fast as the close arrives.
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });
      await flushMicrotasks();
      await act(async () => {
        jest.advanceTimersByTime(499);
      });
      expect(mockConnect).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockConnect).toHaveBeenCalledTimes(2);

      // A completed sync (not merely a connected socket the server may close
      // again) means the closes are behind us: the backoff and its reconnect are
      // dropped, so the next close is immediate.
      act(() => {
        registeredStatusHandler!({ status: 'connected' });
        registeredSyncHandler!(true);
      });
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });
      await flushMicrotasks();
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(mockConnect).toHaveBeenCalledTimes(3);

      jest.useRealTimers();
    });

    it('should not establish realtime connection for a trashed document owned by the user', async () => {
      const ydoc = new Y.Doc();
      const trashedMeta = {
        title: 'Trashed Document',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        deletedAt: '2024-01-02T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-trashed',
        isInitializing: false,
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: trashedMeta });
      getMyAccessSpy.mockResolvedValue({
        documentId: validUuid,
        allowed: true,
        accessLevel: 'OWNER',
        owner: true,
        trashed: true,
      });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // The trashed document loads read-only for the owner with their real trash-scope
      // access level (drives the manage-style trash banner).
      expect(result.current.meta?.deletedAt).toBe('2024-01-02T00:00:00.000Z');
      expect(result.current.accessLevel).toBe('OWNER');
      expect(result.current.isReadOnly).toBe(true);
      expect(result.current.errorState).toBeNull();
      expect(result.current.ydoc).toBe(ydoc);
      expect(getMyAccessSpy).toHaveBeenCalled();

      // No realtime provider should be created for a trashed document: the realtime
      // server strictly rejects access checks for trashed docs (1008 close), which would
      // otherwise trigger a spurious "access restricted" error for the owner.
      expect(mockOn).not.toHaveBeenCalled();
      expect(registeredStatusHandler).toBeNull();
      expect(registeredCloseHandler).toBeNull();
    });

    it('should keep a trashed document open as a read-only trash view when realtime access is revoked after the doc is trashed elsewhere', async () => {
      const ydoc = new Y.Doc();
      const activeMeta = {
        title: 'Active Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      const trashedMeta = {
        ...activeMeta,
        deletedAt: '2024-01-02T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-trashed-elsewhere',
        isInitializing: false,
      });

      // getCloudDocument: initial load returns the active doc; the realtime close-handler
      // re-check returns the trashed copy (the user can still view it via REST).
      getCloudDocumentSpy
        .mockResolvedValueOnce({ ydoc, meta: activeMeta })
        .mockResolvedValueOnce({ ydoc, meta: trashedMeta });

      // getMyAccess: the loadDoc check sees an active document; the realtime close-handler
      // recheck reports the document is now trashed with pre-trash access preserved.
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
        })
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          trashed: true,
        });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();
      expect(registeredStatusHandler).not.toBeNull();

      act(() => {
        registeredStatusHandler!({ status: 'connected' });
      });

      // Simulate the realtime server closing the connection after its periodic access
      // revalidation rejects the now-trashed document.
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });

      // The user keeps seeing the document as a read-only trash view instead of a
      // spurious "access restricted" error, with their real pre-trash access level.
      await waitFor(() => {
        expect(result.current.errorState).toBeNull();
      });
      expect(result.current.meta?.deletedAt).toBe('2024-01-02T00:00:00.000Z');
      expect(result.current.accessLevel).toBe('EDIT');
      expect(result.current.isReadOnly).toBe(true);
      expect(result.current.ydoc).toBe(ydoc);
    });

    it('should fallback to VIEW accessLevel when getMyAccess transiently fails for a trashed doc', async () => {
      const ydoc = new Y.Doc();
      const trashedMeta = {
        title: 'Trashed Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        deletedAt: '2024-01-02T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-1',
      });

      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: trashedMeta });
      getMyAccessSpy.mockRejectedValueOnce(new TypeError('Network error'));

      const { result } = renderHook(() => useDocument('trashed-doc-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.accessLevel).toBe('VIEW');
      expect(result.current.isReadOnly).toBe(true);
    });

    it('should not enter restricted state if a document was restored between getMyAccess and getCloudDocument on close', async () => {
      const ydoc = new Y.Doc();
      const activeMeta = {
        title: 'Restored Document',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      const validUuid = '550e8400-e29b-41d4-a716-446655440000';

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-race-test',
      });

      // Initial load: returns active doc
      // Close recheck: returns active restored doc (deletedAt is undefined)
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: activeMeta });

      // getMyAccess in close handler saw trashed: true
      getMyAccessSpy
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
        })
        .mockResolvedValueOnce({
          documentId: validUuid,
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
          trashed: true,
        });

      const { result } = renderHook(() => useDocument(validUuid), { wrapper: createWrapper() });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(registeredCloseHandler).not.toBeNull();

      // Trigger 1008 close
      act(() => {
        registeredCloseHandler!({ code: 1008 });
      });

      // Document was restored, so access should NOT be revoked (no restricted error)
      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          await Promise.resolve();
        }
      });

      expect(result.current.errorState).toBeNull();
      expect(result.current.meta?.deletedAt).toBeUndefined();
    });

    it('should initialize isReadOnly to true for shared documents before getMyAccess resolves', async () => {
      const ydoc = new Y.Doc();
      const meta = {
        title: 'Shared Document',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-shared',
      });

      let resolveAccess!: (val: unknown) => void;
      const accessPromise = new Promise((res) => {
        resolveAccess = res;
      });
      getMyAccessSpy.mockReturnValue(accessPromise);
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });

      const { result } = renderHook(
        () => useDocument('shared-doc-id', { isSharedDocument: true }),
        { wrapper: createWrapper() }
      );

      // Initially, isReadOnly must be true (safe default for shared docs)
      expect(result.current.isReadOnly).toBe(true);

      // Now resolve access to EDIT
      await act(async () => {
        resolveAccess({
          documentId: 'shared-doc-id',
          allowed: true,
          accessLevel: 'EDIT',
          owner: false,
        });
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.accessLevel).toBe('EDIT');
      expect(result.current.isReadOnly).toBe(false);
    });

    it('should preserve cached accessLevel on trashed document when network error occurs', async () => {
      const ydoc = new Y.Doc();
      const trashedMeta = {
        title: 'Trashed Doc',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        deletedAt: '2024-01-02T00:00:00.000Z',
      };

      (useAuth as jest.Mock).mockReturnValue({
        isAuthenticated: true,
        accessToken: 'token-1',
      });

      writeCachedDocumentAccessLevel('cached-trash-id', 'EDIT');
      getCloudDocumentSpy.mockResolvedValue({ ydoc, meta: trashedMeta });
      getMyAccessSpy.mockRejectedValueOnce(new TypeError('Network error'));

      const { result } = renderHook(() => useDocument('cached-trash-id'), {
        wrapper: createWrapper(),
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.accessLevel).toBe('EDIT');
      expect(result.current.isReadOnly).toBe(true);
    });
  });

  it('drops an older queued title when a newer title saves directly', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Original',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    saveDocumentSpy.mockResolvedValue(undefined);
    updateCloudMetadataSpy.mockResolvedValue(undefined);

    const { result } = renderHook(() => useDocument('stale-title-id'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // An older title is queued from a failure that has since cleared.
    writePendingMetaPatch('user-1', 'stale-title-id', {
      title: 'Stale Queued Title',
      queuedAt: Date.now() - 1000,
    });
    writePendingSyncEdits('stale-title-id', 1);

    await act(async () => {
      result.current.updateMeta({ title: 'Newer Direct Title' });
    });

    await waitFor(() => {
      expect(updateCloudMetadataSpy).toHaveBeenCalledWith(
        'stale-title-id',
        { title: 'Newer Direct Title' },
        'token-1'
      );
    });

    // The direct PATCH carried the newest title, so the older queue must not
    // replay over it.
    await waitFor(() => {
      expect(readPendingMetaPatch('user-1', 'stale-title-id')).toBeNull();
    });
  });

  it('ignores a stale initial getMyAccess denial after switching documents', async () => {
    const doc1 = new Y.Doc();
    const doc2 = new Y.Doc();
    const meta1 = {
      title: 'Doc 1',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    const meta2 = {
      title: 'Doc 2',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    let resolveDoc1Access!: (value: {
      documentId: string;
      allowed: boolean;
      accessLevel: 'OWNER' | 'EDIT' | 'COMMENT' | 'VIEW' | null;
      owner: boolean;
      trashed: boolean;
      canManageSharing: boolean;
      space: null;
    }) => void;

    getCloudDocumentSpy.mockImplementation(async (docId: string) =>
      docId === 'doc-1' ? { ydoc: doc1, meta: meta1 } : { ydoc: doc2, meta: meta2 }
    );
    getMyAccessSpy.mockImplementation((docId: string) => {
      if (docId === 'doc-1') {
        return new Promise((resolve) => {
          resolveDoc1Access = resolve;
        });
      }
      return Promise.resolve({
        documentId: 'doc-2',
        allowed: true,
        accessLevel: 'OWNER',
        owner: true,
        trashed: false,
        canManageSharing: true,
        space: null,
      });
    });

    const { result, rerender } = renderHook(({ docId }: { docId: string }) => useDocument(docId), {
      wrapper: createWrapper(),
      initialProps: { docId: 'doc-1' },
    });

    await waitFor(() => {
      expect(getMyAccessSpy).toHaveBeenCalledWith('doc-1', 'token-1');
    });

    rerender({ docId: 'doc-2' });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.meta?.title).toBe('Doc 2');
      expect(result.current.accessLevel).toBe('OWNER');
    });

    // Late denial from doc-1's initial load must not restrict doc-2.
    await act(async () => {
      resolveDoc1Access({
        documentId: 'doc-1',
        allowed: false,
        accessLevel: null,
        owner: false,
        trashed: false,
        canManageSharing: false,
        space: null,
      });
    });

    expect(result.current.errorState).toBeNull();
    expect(result.current.meta?.title).toBe('Doc 2');
    expect(result.current.accessLevel).toBe('OWNER');
  });

  it('keeps a newer access-change event level over a slower initial loadDoc getMyAccess', async () => {
    const ydoc = new Y.Doc();
    const meta = {
      title: 'Race Doc',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    };

    let resolveInitialAccess!: (value: {
      documentId: string;
      allowed: boolean;
      accessLevel: 'OWNER' | 'EDIT' | 'COMMENT' | 'VIEW' | null;
      owner: boolean;
      trashed: boolean;
      canManageSharing: boolean;
      space: null;
    }) => void;

    getCloudDocumentSpy.mockResolvedValue({ ydoc, meta });
    createRealtimeSessionSpy.mockResolvedValue({
      wsUrl: 'ws://localhost:1234',
      documentId: 'race-access-doc',
      accessLevel: 'VIEW',
    });
    getMyAccessSpy
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitialAccess = resolve;
          })
      )
      .mockResolvedValue({
        documentId: 'race-access-doc',
        allowed: true,
        accessLevel: 'VIEW',
        owner: false,
        trashed: false,
        canManageSharing: false,
        space: null,
      });

    const { result } = renderHook(() => useDocument('race-access-doc'), {
      wrapper: createWrapper(),
    });

    await waitFor(() => {
      expect(getMyAccessSpy).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      dispatchDocumentAccessChanged('race-access-doc');
    });

    await waitFor(() => {
      expect(result.current.accessLevel).toBe('VIEW');
    });

    // Initial load's slower getMyAccess resolves afterwards with stale OWNER.
    await act(async () => {
      resolveInitialAccess({
        documentId: 'race-access-doc',
        allowed: true,
        accessLevel: 'OWNER',
        owner: true,
        trashed: false,
        canManageSharing: true,
        space: null,
      });
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.accessLevel).toBe('VIEW');
    expect(result.current.canManageSharing).toBe(false);
  });
});
