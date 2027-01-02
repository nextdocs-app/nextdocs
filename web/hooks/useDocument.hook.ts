import { useEffect, useCallback, useMemo, useRef, useState } from 'react';
import {
  documentService,
  DocumentServiceApiError,
  isValidDocumentAccessLevel,
} from '@/services/document.service';
import type { DocumentAccessLevel, DocumentSpaceSummary } from '@/services/document.service';
import { useAppDispatch, useAppSelector } from '@/stores/hooks';
import { addToast } from '@/stores/toasts/toasts.slice';
import {
  setCurrentDocument,
  setLoading,
  setError,
  clearDocument,
  updateMeta as updateMetaAction,
} from '@/stores/document/document.slice';
import { setYDoc } from '@/stores/document/ydoc-holder';
import { useAuth } from '@/hooks/useAuth.hook';
import { useCloudBackoff } from '@/hooks/useCloudBackoff.hook';
import { useDocumentIconCover } from '@/hooks/useDocumentIconCover.hook';
import { useDocumentPageWidth } from '@/hooks/useDocumentPageWidth.hook';
import { useDocumentYjsMetaSync } from '@/hooks/useDocumentYjsMetaSync.hook';
import type { DocumentPageWidth } from '@/types/document.types';
import { useNetworkStatus } from '@/hooks/useNetworkStatus.hook';
import { backoffMsFor, isConnectivityError } from '@/lib/cloud-connectivity.util';
import {
  clearCachedDocumentAccessLevel,
  readCachedDocumentAccessLevel,
  writeCachedDocumentAccessLevel,
} from '@/lib/document-access.util';
import {
  determineMetaWriteRoute,
  mirrorTitleToYjs,
  persistMetaWrite,
} from '@/lib/document-meta-sync.util';
import { isReadOnlyAccessLevel } from '@/lib/realtime.util';
import {
  acknowledgePendingSyncEdits,
  clearPendingMetaPatch,
  incrementPendingSyncEdits,
  pendingMetaOwner,
  readPendingMetaPatch,
  readPendingMetaQueuedAt,
  readPendingSyncEdits,
  writePendingMetaPatch,
} from '@/lib/offline-sync.util';
import {
  getPendingCloudCreate,
  PENDING_CLOUD_CREATE_EVENT,
  PENDING_CLOUD_CREATE_STORAGE_KEY_PREFIX,
} from '@/lib/pending-cloud-create.util';
import { isRealtimeEligibleDocumentId } from '@/lib/document-id.util';
import { normalizeDocumentTitle } from '@/lib/document-content.util';
import { hasRelatedYjsHistory, mergeYjsSnapshot } from '@/lib/yjs.util';
import { preserveStaleLocalCopy } from '@/lib/stale-local-copy.util';
import { dispatchDocumentMetaUpdated } from '@/lib/document-meta-event.util';
import { subscribeDocumentAccessChanged } from '@/lib/document-access-event.util';
import type { DocumentLoadResult, DocumentMeta } from '@/types/document.types';
import type * as Y from '@y/y';
import { WebsocketProvider } from '@y/websocket';
import { Awareness } from '@y/protocols/awareness';

// Reconnect backoff after server close (e.g. 1008 or 4401).
const CLOSE_RECONNECT_BASE_MS = 500;
const CLOSE_RECONNECT_MAX_MS = 8000;

class OfflineDocumentUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineDocumentUnavailableError';
  }
}

export interface DocumentErrorState {
  kind: 'restricted' | 'generic';
  title: string;
  description: string;
  statusCode: number | null;
  responseMessage: string | null;
}

export interface UseDocumentOptions {
  isSharedDocument?: boolean;
}

/** Server-authoritative sharing state, kept apart from the editable access level. */
interface DocumentSharingContext {
  canManageSharing: boolean;
  space: DocumentSpaceSummary | null;
}

const EMPTY_SHARING_CONTEXT: DocumentSharingContext = {
  canManageSharing: false,
  space: null,
};

function toSharingContext(
  access: {
    canManageSharing?: boolean;
    space?: DocumentSpaceSummary | null;
  } | null
): DocumentSharingContext {
  return {
    canManageSharing: access?.canManageSharing === true,
    space: access?.space ?? null,
  };
}

function buildDocumentErrorState(error: unknown): DocumentErrorState {
  if (error instanceof OfflineDocumentUnavailableError) {
    return {
      kind: 'generic',
      title: 'Document unavailable offline',
      description:
        'This document is not available in local cache yet. Open it once while connected so it can be edited offline.',
      statusCode: null,
      responseMessage: error.message,
    };
  }

  if (error instanceof DocumentServiceApiError && (error.status === 403 || error.status === 404)) {
    return {
      kind: 'restricted',
      title: 'Access to this document has been restricted',
      description:
        'This document may have been moved to trash, removed, or your permissions changed. Content is hidden for your account safety.',
      statusCode: error.status,
      responseMessage: error.message,
    };
  }

  if (error instanceof DocumentServiceApiError) {
    return {
      kind: 'generic',
      title: 'Unable to open this document',
      description: 'The server returned an unexpected response while loading this document.',
      statusCode: error.status,
      responseMessage: error.message,
    };
  }

  return {
    kind: 'generic',
    title: 'Unable to open this document',
    description: 'An unexpected error occurred while loading this document.',
    statusCode: null,
    responseMessage: error instanceof Error ? error.message : null,
  };
}

function resolveAuthenticatedFallbackAccessLevel(
  documentId: string,
  options: {
    currentAccessLevel: DocumentAccessLevel | null;
    isSharedDocument: boolean;
  }
): DocumentAccessLevel {
  return (
    readCachedDocumentAccessLevel(documentId) ??
    options.currentAccessLevel ??
    (options.isSharedDocument ? 'VIEW' : 'EDIT')
  );
}

/**
 * Access level for a guest opening a share link.
 *
 * The public payload already reports the caller's effective level - the same
 * resolve_public_access grant the access-check endpoint answers with - so the extra round
 * trip is only for the paths that arrived without a payload: an offline mirror, or a link
 * this session remembered but could not re-fetch.
 */
async function resolveGuestAccessLevel(
  documentId: string,
  options?: { payloadLevel?: DocumentAccessLevel | null; fallback?: DocumentAccessLevel }
): Promise<DocumentAccessLevel> {
  if (options?.payloadLevel && isValidDocumentAccessLevel(options.payloadLevel)) {
    return options.payloadLevel;
  }
  try {
    const access = await documentService.checkAccess(documentId);
    if (access.allowed && access.accessLevel) {
      return access.accessLevel;
    }
  } catch {
    // Fall through to cached/fallback level so offline guests keep reading.
  }
  return readCachedDocumentAccessLevel(documentId) ?? options?.fallback ?? 'VIEW';
}

async function resolveLocalFallbackDocument(
  id: string
): Promise<{ id: string; result: DocumentLoadResult }> {
  const localById = await documentService.loadDocument(id);
  if (localById) {
    return { id, result: localById };
  }

  throw new OfflineDocumentUnavailableError('This document is not available in local cache.');
}

/**
 * Fold this device's copy into the copy just read from the cloud.
 *
 * The pending-sync marker normally stops a cloud read from replacing unsynced
 * work, but the marker is only added while the provider is not synced. A socket
 * can read "connected" after it stopped delivering (a half-open connection,
 * before the close is detected); @y/websocket drops the update instead of queueing
 * it, so that edit exists only in IndexedDB and has no marker. Merging it back
 * before the cloud copy replaces the local snapshot is what keeps it, and the
 * provider uploads whatever the merge added once it is connected again.
 *
 * A share-link mirror is someone else's document and is never merged; Yjs unions
 * delete sets, so an ordinary stale local copy cannot resurrect removed content.
 *
 * Two histories with no client id in common cannot be folded together: the union is a
 * second block tree BlockNote cannot render. The ids do not say *why* they differ — a
 * reseed and an offline copy that never reached this room look the same — so the local
 * copy is set aside instead of merged or dropped, and the cloud snapshot wins.
 *
 * `replaced` vs `preserved` lets the caller tell the reader whether the local copy still
 * exists somewhere or is actually gone.
 */
type LocalSnapshotOutcome = 'none' | 'replaced' | 'preserved';

async function mergeLocalSnapshotIntoCloudCopy(
  documentId: string,
  cloudYdoc: Awaited<ReturnType<typeof documentService.getCloudDocument>>['ydoc']
): Promise<LocalSnapshotOutcome> {
  const local = await documentService.loadDocument(documentId);
  if (!local || local.origin === 'public-link') {
    return 'none';
  }
  if (!hasRelatedYjsHistory(cloudYdoc, local.ydoc)) {
    const preserved = preserveStaleLocalCopy({
      documentId,
      ydoc: local.ydoc,
      meta: local.meta,
    });
    console.warn(
      `${preserved ? 'Preserved' : 'Discarding'} the local snapshot for ${documentId}: ` +
        'it shares no Yjs history with the cloud copy.'
    );
    return preserved ? 'preserved' : 'replaced';
  }
  mergeYjsSnapshot(cloudYdoc, local.ydoc);
  return 'none';
}

export function useDocument(documentId: string, options?: UseDocumentOptions) {
  const id = documentId;
  const isSharedDocument = options?.isSharedDocument === true;
  const dispatch = useAppDispatch();
  const { currentDocumentId, meta, isLoading, error } = useAppSelector((state) => state.document);
  const { isAuthenticated, accessToken, user, isInitializing, refresh } = useAuth();
  const { isOnline } = useNetworkStatus();
  const metaOwner = pendingMetaOwner(user?.id);
  const initialFallbackAccessLevel =
    readCachedDocumentAccessLevel(id) ?? (isSharedDocument ? 'VIEW' : null);
  const accessTokenRef = useRef<string | null>(accessToken);
  const accessLevelRef = useRef<DocumentAccessLevel | null>(initialFallbackAccessLevel);
  // Bumped by every access-change event and periodic poll. A read captures it
  // before the request and discards its answer when a newer read started meanwhile.
  const accessEventSeqRef = useRef(0);
  // Bumped whenever a document-opening visit resets or begins loading, so a
  // re-read from an earlier visit to the same document cannot land after reopen.
  const openDocumentGenerationRef = useRef(0);
  const [resolvedDocumentId, setResolvedDocumentId] = useState(id);
  const [accessLevel, setAccessLevel] = useState<DocumentAccessLevel | null>(
    initialFallbackAccessLevel
  );
  // True once the access level for the current document has been resolved
  // (not just the cached/initial guess). The seeder gates Yjs writes on this:
  // `accessLevel` state starts null for private docs (which reads as writable),
  // so seeding before resolution lets VIEW/COMMENT clients emit writes the
  // server drops. Writes elsewhere gate on `accessLevelRef`, so the seeder
  // does too once resolved.
  const [accessResolved, setAccessResolved] = useState(false);
  const accessResolvedRef = useRef(false);
  const [sharingContext, setSharingContext] =
    useState<DocumentSharingContext>(EMPTY_SHARING_CONTEXT);
  // Single writer for the access level so `accessLevelRef` (used by write
  // guards) and `accessResolved` (used by the Yjs seeder) never drift from
  // the state that re-renders. Always prefer this over raw `setAccessLevel`.
  const setResolvedAccessLevel = useCallback(
    (level: DocumentAccessLevel | null, resolved: boolean) => {
      accessLevelRef.current = level;
      setAccessLevel(level);
      accessResolvedRef.current = resolved;
      setAccessResolved(resolved);
    },
    []
  );
  const [isGuestShareLink, setIsGuestShareLink] = useState(isSharedDocument);
  const [isRealtimeConnected, setIsRealtimeConnected] = useState(false);
  // A socket that is open has not necessarily exchanged state yet. Pending local
  // edits are acknowledged by a completed sync, not by the connection itself.
  const [isRealtimeSynced, setIsRealtimeSynced] = useState(false);
  const [realtimeProvider, setRealtimeProvider] = useState<WebsocketProvider | null>(null);
  const [errorState, setErrorState] = useState<DocumentErrorState | null>(null);
  const [retryTrigger, setRetryTrigger] = useState(0);
  // A queued create means this id has no cloud row yet: the realtime server and
  // /my-access would only see "not found". Track the queue so both wait it out.
  const [hasPendingCloudCreate, setHasPendingCloudCreate] = useState(
    () => getPendingCloudCreate(id, user?.id ?? null) !== null
  );
  const lastLoadContextKeyRef = useRef<string | null>(null);
  const updateMetaSeqRef = useRef(0);
  // Latest committed meta for the Yjs title observer (avoids stale closures
  // without re-subscribing on every keystroke).
  const metaRef = useRef(meta);
  // Last title this client wrote into the shared Yjs map. Yjs fires map
  // observers synchronously inside `set`, before the metaRef effect commits,
  // so the echo guard cannot rely on metaRef alone.
  const lastLocalTitleRef = useRef<string | null>(null);
  // Same echo guards for the page icon/cover JSON strings. `undefined` means
  // no pending write, `null` means this client deleted the key, and a string
  // is the JSON it last wrote. Needed for the same synchronous-observer
  // reason as the title guard, and so a later remote revert to an older
  // value is applied instead of mistaken for our own echo.
  const lastLocalIconRef = useRef<string | null | undefined>(undefined);
  const lastLocalCoverRef = useRef<string | null | undefined>(undefined);
  const lastLocalPageWidthRef = useRef<DocumentPageWidth | null>(null);
  const resolvedDocumentIdRef = useRef(resolvedDocumentId);
  const {
    isInBackoff: isCloudReadInBackoff,
    trigger: triggerCloudReadBackoff,
    clear: clearCloudReadBackoff,
  } = useCloudBackoff();
  const {
    isInBackoff: isCloudMetadataInBackoff,
    trigger: triggerCloudMetadataBackoff,
    clear: clearCloudMetadataBackoff,
  } = useCloudBackoff();

  // Track ydoc in local state so the component re-renders
  // when a new document is loaded (instead of reading from
  // the module-level singleton at render time, which may be stale)
  const [ydoc, setLocalYDoc] = useState<Y.Doc | null>(null);
  const ydocRef = useRef<Y.Doc | null>(null);
  const awareness = useMemo(() => (ydoc ? new Awareness(ydoc) : null), [ydoc]);

  // When a document is moved to trash (e.g. from another tab/device), surface the
  // read-only trash view instead of a spurious "access restricted" error. Anyone who
  // held pre-trash access gets the view; only EDIT/OWNER holders may restore.
  const applyTrashedDocumentView = useCallback(
    (
      documentId: string,
      result: DocumentLoadResult,
      trashAccessLevel?: DocumentAccessLevel | null
    ) => {
      ydocRef.current = result.ydoc;
      setLocalYDoc(result.ydoc);
      setYDoc(result.ydoc);
      dispatch(
        setCurrentDocument({
          id: documentId,
          meta: result.meta,
        })
      );
      // Reconcile sidebar/lists with the freshly loaded title/icon/cover (it
      // may have changed elsewhere while this document was not open).
      dispatchDocumentMetaUpdated(documentId, result.meta);
      const nextLevel = trashAccessLevel ?? 'VIEW';
      setResolvedAccessLevel(nextLevel, true);
      // Preserve the pre-trash access level in cache so a refresh shows the
      // correct Restore affordance immediately (Editor.tsx canManageTrash).
      // Reading is still gated by meta.deletedAt, so cached EDIT does not
      // make a trashed doc editable.
      if (trashAccessLevel) {
        writeCachedDocumentAccessLevel(documentId, trashAccessLevel);
      } else {
        clearCachedDocumentAccessLevel(documentId);
      }
      setErrorState(null);
      dispatch(setError(null));
    },
    [dispatch, setResolvedAccessLevel]
  );

  // Shared transition for "you can no longer see this document": drops the in-memory doc,
  // clears any cached access level, and surfaces the restricted-error panel. `source` is
  // either a status code (generic not-found) or the API error that triggered it.
  const enterRestrictedState = useCallback(
    (documentId: string, source: DocumentServiceApiError | number) => {
      // Invalidate any in-flight opening or re-read for the visit being restricted
      // so a slow cache write cannot republish the Y.Doc over the restricted panel.
      openDocumentGenerationRef.current += 1;
      clearCachedDocumentAccessLevel(documentId);
      const restrictedError =
        typeof source === 'number'
          ? buildDocumentErrorState(
              new DocumentServiceApiError('The requested resource was not found.', source)
            )
          : buildDocumentErrorState(source);
      setErrorState(restrictedError);
      ydocRef.current = null;
      setLocalYDoc(null);
      setYDoc(null);
      dispatch(clearDocument());
      dispatch(setError(restrictedError.description));
      setResolvedAccessLevel(null, false);
    },
    [dispatch, setResolvedAccessLevel]
  );

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    accessLevelRef.current = accessLevel;
  }, [accessLevel]);

  useEffect(() => {
    ydocRef.current = ydoc;
  }, [ydoc]);

  useEffect(() => {
    metaRef.current = meta;
  }, [meta]);

  useEffect(() => {
    resolvedDocumentIdRef.current = resolvedDocumentId;
  }, [resolvedDocumentId]);

  // The share panel writes grants, including this caller's own level. Re-read the
  // level it changed instead of keeping the one resolved at load: a self-demotion
  // to VIEW/COMMENT must make the editor read-only now, not after a reload. A
  // denial is a real verdict, so it lands in the restricted state; a transient
  // failure keeps the last known level rather than escalating to a lockout.
  useEffect(() => {
    return subscribeDocumentAccessChanged((changedId) => {
      const token = accessTokenRef.current;
      if (changedId !== resolvedDocumentIdRef.current || !isAuthenticated || !token) {
        return;
      }
      accessEventSeqRef.current += 1;
      const eventSeq = accessEventSeqRef.current;
      const openGeneration = openDocumentGenerationRef.current;

      void (async () => {
        try {
          const myAccess = await documentService.getMyAccess(changedId, token);
          // The panel may have switched documents (or revisited the same document)
          // while this read was in flight, or a newer read may have superseded it.
          if (
            resolvedDocumentIdRef.current !== changedId ||
            openDocumentGenerationRef.current !== openGeneration ||
            accessEventSeqRef.current !== eventSeq
          ) {
            return;
          }
          if (!myAccess.allowed || !myAccess.accessLevel) {
            enterRestrictedState(changedId, 404);
            return;
          }
          writeCachedDocumentAccessLevel(changedId, myAccess.accessLevel);
          setResolvedAccessLevel(myAccess.accessLevel, true);
          setSharingContext(toSharingContext(myAccess));
        } catch (err) {
          if (
            resolvedDocumentIdRef.current !== changedId ||
            openDocumentGenerationRef.current !== openGeneration ||
            accessEventSeqRef.current !== eventSeq
          ) {
            return;
          }
          if (err instanceof DocumentServiceApiError) {
            if (err.status === 401) {
              void refresh();
            } else if (err.status === 403 || err.status === 404) {
              enterRestrictedState(changedId, err.status);
            }
          }
        }
      })();
    });
  }, [isAuthenticated, enterRestrictedState, refresh, setResolvedAccessLevel]);

  useEffect(() => {
    const syncPendingCloudCreate = () => {
      setHasPendingCloudCreate(getPendingCloudCreate(id, user?.id ?? null) !== null);
    };

    // Another tab replays the queued create; only its storage event reaches
    // this tab, and without it the document would wait for a row that exists.
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(PENDING_CLOUD_CREATE_STORAGE_KEY_PREFIX)) {
        syncPendingCloudCreate();
      }
    };

    syncPendingCloudCreate();
    window.addEventListener(PENDING_CLOUD_CREATE_EVENT, syncPendingCloudCreate);
    window.addEventListener('storage', handleStorage);

    return () => {
      window.removeEventListener(PENDING_CLOUD_CREATE_EVENT, syncPendingCloudCreate);
      window.removeEventListener('storage', handleStorage);
    };
  }, [id, user?.id]);

  useEffect(() => {
    if (!isAuthenticated || isInitializing || errorState === null || ydoc !== null || isLoading) {
      return;
    }

    const retryLoad = () => {
      // A restricted verdict earned while the cloud row was still queued is
      // stale once the entry is gone; clear it so the retry can reach the row.
      if (
        errorState.kind === 'restricted' &&
        getPendingCloudCreate(id, user?.id ?? null) === null
      ) {
        setErrorState(null);
        dispatch(setError(null));
      }
      clearCloudReadBackoff();
      setRetryTrigger((prev) => prev + 1);
    };

    window.addEventListener('cloud-documents-changed', retryLoad);
    window.addEventListener('local-documents-changed', retryLoad);
    window.addEventListener(PENDING_CLOUD_CREATE_EVENT, retryLoad);

    return () => {
      window.removeEventListener('cloud-documents-changed', retryLoad);
      window.removeEventListener('local-documents-changed', retryLoad);
      window.removeEventListener(PENDING_CLOUD_CREATE_EVENT, retryLoad);
    };
  }, [
    isAuthenticated,
    isInitializing,
    errorState,
    ydoc,
    isLoading,
    id,
    user?.id,
    dispatch,
    clearCloudReadBackoff,
  ]);

  useEffect(() => {
    if (isInitializing) {
      openDocumentGenerationRef.current += 1;
      dispatch(setLoading(true));
      dispatch(setError(null));
      setErrorState(null);
      setLocalYDoc(null);
      ydocRef.current = null;
      lastLocalPageWidthRef.current = null;
      setResolvedDocumentId(id);
      lastLoadContextKeyRef.current = null;
      const initialLevel = readCachedDocumentAccessLevel(id) ?? (isSharedDocument ? 'VIEW' : null);
      setResolvedAccessLevel(initialLevel, false);
      setSharingContext(EMPTY_SHARING_CONTEXT);
      return;
    }

    // If access was already revoked (e.g. from websocket close handler), stay in restricted state
    if (errorState?.kind === 'restricted') {
      dispatch(setLoading(false));
      return;
    }

    const loadContextKey = [
      id,
      isAuthenticated ? 'auth' : 'guest',
      user?.id ?? 'anonymous',
      isSharedDocument ? 'shared' : 'private',
    ].join(':');
    const isSameLoadContext = lastLoadContextKeyRef.current === loadContextKey;
    const hasLoadedDocumentForContext = isSameLoadContext && ydocRef.current !== null;

    if (hasLoadedDocumentForContext) {
      return;
    }

    lastLoadContextKeyRef.current = loadContextKey;
    const openGeneration = ++openDocumentGenerationRef.current;
    const initialLevel = readCachedDocumentAccessLevel(id) ?? (isSharedDocument ? 'VIEW' : null);
    setResolvedAccessLevel(initialLevel, false);
    setSharingContext(EMPTY_SHARING_CONTEXT);
    // Reset before the load decides, so a share-link notice never lingers over the
    // document this device opened next.
    setIsGuestShareLink(isSharedDocument);

    let cancelled = false;
    const isCurrentLoad = () => !cancelled && openDocumentGenerationRef.current === openGeneration;

    async function loadDoc() {
      try {
        const token = accessTokenRef.current;
        const pendingSyncEditsForRequestedDoc =
          isAuthenticated && token ? readPendingSyncEdits(id) : 0;
        const hasPendingSyncForRequestedDoc = pendingSyncEditsForRequestedDoc > 0;
        // A doc created offline has no cloud row yet; reading it would 404 and
        // trip the restricted state. Keep serving the local copy until the
        // queued create lands.
        const hasPendingCloudCreateForRequestedDoc =
          isAuthenticated && token ? getPendingCloudCreate(id, user?.id ?? null) !== null : false;

        dispatch(setLoading(true));
        dispatch(setError(null));
        setErrorState(null);

        let effectiveId = id;
        let result: DocumentLoadResult;
        let guestAccessLevel: DocumentAccessLevel = 'EDIT';
        let loadedFromCloud = false;
        // True when the bytes are someone else's share link rather than this device's own
        // document. Kept apart from the access level: an edit-level or comment-level guest
        // is still a guest, and only viewer-level used to be treated as one.
        let loadedFromShareLink = false;
        const canAttemptCloudRead =
          !isCloudReadInBackoff() &&
          !hasPendingSyncForRequestedDoc &&
          !hasPendingCloudCreateForRequestedDoc;

        if (isAuthenticated && token) {
          if (!canAttemptCloudRead) {
            const fallback = await resolveLocalFallbackDocument(id);
            effectiveId = fallback.id;
            result = fallback.result;
          } else {
            try {
              result = await documentService.getCloudDocument(id, token, {
                includeTrashed: true,
              });
              loadedFromCloud = true;
              clearCloudReadBackoff();
            } catch (cloudErr) {
              if (cloudErr instanceof DocumentServiceApiError && cloudErr.status === 401) {
                // Stale token: trigger silent re-auth and fall back to local IDB.
                // The new accessToken from refreshSessionThunk will re-trigger loadDoc.
                void refresh();
              } else if (
                cloudErr instanceof DocumentServiceApiError &&
                (cloudErr.status === 403 || cloudErr.status === 404)
              ) {
                if (!isCurrentLoad()) return;
                enterRestrictedState(id, cloudErr);
                return;
              } else if (!isConnectivityError(cloudErr)) {
                throw cloudErr;
              } else {
                triggerCloudReadBackoff();
              }

              const fallback = await resolveLocalFallbackDocument(id);
              effectiveId = fallback.id;
              result = fallback.result;
            }
          }
        } else {
          if (isSharedDocument) {
            loadedFromShareLink = true;
            try {
              result = await documentService.getPublicDocument(id);
              // An in-place sign-in cancels this guest load; it must not restore
              // public-link provenance on the account that just signed in.
              if (!isCurrentLoad()) return;
              documentService.notePublicLinkDocument(id);
              guestAccessLevel = await resolveGuestAccessLevel(id, {
                payloadLevel: result.accessLevel,
              });
              if (!isCurrentLoad()) return;
            } catch (publicErr) {
              if (!isCurrentLoad()) return;
              if (
                publicErr instanceof DocumentServiceApiError &&
                (publicErr.status === 403 || publicErr.status === 404)
              ) {
                enterRestrictedState(effectiveId, publicErr.status);
                return;
              }
              if (!isConnectivityError(publicErr)) {
                throw publicErr;
              }

              const localResult = await documentService.loadDocument(id);
              if (!isCurrentLoad()) return;
              if (!localResult) {
                throw publicErr;
              }

              result = localResult;
              guestAccessLevel = await resolveGuestAccessLevel(id, { fallback: 'VIEW' });
              if (!isCurrentLoad()) return;
            }
          } else {
            const localResult = await documentService.loadDocument(id);
            if (!isCurrentLoad()) return;

            // Guests have no private workspace. A local record that is not a
            // share-link mirror is a leftover from the removed guest flow and
            // must not be opened for reading or editing.
            if (localResult && localResult.origin !== 'public-link') {
              enterRestrictedState(effectiveId, 404);
              return;
            }

            const isKnownPublicLink =
              localResult?.origin === 'public-link' || documentService.isPublicLinkDocument(id);
            // Any local copy here is a share-link mirror, and a fresh fetch
            // below is the link's document: neither is this device's own.
            loadedFromShareLink = localResult !== null || isKnownPublicLink;
            try {
              result = await documentService.getPublicDocument(id);
              // Same guard for the unauthenticated private-route fallback: a load
              // that sign-in already superseded must not tag the session.
              if (!isCurrentLoad()) return;
              documentService.notePublicLinkDocument(id);
              loadedFromShareLink = true;
              guestAccessLevel = await resolveGuestAccessLevel(id, {
                payloadLevel: result.accessLevel,
              });
              if (!isCurrentLoad()) return;
            } catch (publicErr) {
              if (!isCurrentLoad()) return;
              if (isConnectivityError(publicErr)) {
                if (localResult) {
                  result = localResult;
                  guestAccessLevel = await resolveGuestAccessLevel(id, { fallback: 'VIEW' });
                  if (!isCurrentLoad()) return;
                } else {
                  // No local mirror: recreating a blank EDIT copy offline would
                  // let a guest fabricate writes that later hit the public
                  // endpoint, so deny the opening instead.
                  throw new OfflineDocumentUnavailableError(
                    'This shared document has not been opened on this device yet.'
                  );
                }
              } else if (
                publicErr instanceof DocumentServiceApiError &&
                (publicErr.status === 403 || publicErr.status === 404)
              ) {
                // No account fallback: a guest cannot create a private
                // document for an id that is not a share link.
                enterRestrictedState(effectiveId, publicErr.status);
                return;
              } else {
                throw publicErr;
              }
            }
          }
        }

        if (!isCurrentLoad()) {
          return;
        }

        const isTrashedDoc = !!result.meta.deletedAt;

        if (isTrashedDoc && !isAuthenticated) {
          enterRestrictedState(effectiveId, 404);
          return;
        }

        if (isCurrentLoad()) {
          setIsGuestShareLink(loadedFromShareLink);
          if (
            isAuthenticated &&
            token &&
            !isCloudReadInBackoff() &&
            !hasPendingSyncForRequestedDoc &&
            !hasPendingCloudCreateForRequestedDoc
          ) {
            accessEventSeqRef.current += 1;
            const accessSeq = accessEventSeqRef.current;
            try {
              const myAccess = await documentService.getMyAccess(effectiveId, token);
              if (!isCurrentLoad()) return;
              if (accessEventSeqRef.current === accessSeq) {
                if (!myAccess.allowed || !myAccess.accessLevel) {
                  enterRestrictedState(effectiveId, 404);
                  return;
                }
                // Cache the level even for trashed docs so refresh does not
                // flicker to read-only before getMyAccess resolves. The doc
                // stays read-only via meta.deletedAt regardless of cached level.
                writeCachedDocumentAccessLevel(effectiveId, myAccess.accessLevel);
                setResolvedAccessLevel(myAccess.accessLevel, true);
                setSharingContext(toSharingContext(myAccess));
              }
            } catch (accessErr) {
              if (!isCurrentLoad()) return;
              if (accessEventSeqRef.current === accessSeq) {
                if (
                  accessErr instanceof DocumentServiceApiError &&
                  (accessErr.status === 403 || accessErr.status === 404)
                ) {
                  enterRestrictedState(effectiveId, accessErr);
                  return;
                }

                // Access lookup is advisory for UI state; keep the most recently known access level
                // when the network drops so cached shared docs do not become editable offline.
                const fallbackLevel = isTrashedDoc
                  ? (readCachedDocumentAccessLevel(effectiveId) ?? accessLevelRef.current ?? 'VIEW')
                  : resolveAuthenticatedFallbackAccessLevel(effectiveId, {
                      currentAccessLevel: accessLevelRef.current,
                      isSharedDocument,
                    });
                setResolvedAccessLevel(fallbackLevel, true);
              }
            }
          } else {
            const fallbackLevel = isTrashedDoc
              ? (readCachedDocumentAccessLevel(effectiveId) ?? accessLevelRef.current ?? 'VIEW')
              : isAuthenticated
                ? resolveAuthenticatedFallbackAccessLevel(effectiveId, {
                    currentAccessLevel: accessLevelRef.current,
                    isSharedDocument,
                  })
                : guestAccessLevel;
            setResolvedAccessLevel(fallbackLevel, true);
            if (!isAuthenticated && !isTrashedDoc) {
              writeCachedDocumentAccessLevel(effectiveId, fallbackLevel);
            }
          }

          if (isAuthenticated && token && loadedFromCloud) {
            try {
              // Merge before the cloud copy replaces the local snapshot: an edit the
              // socket took but never delivered lives only here, with no marker to
              // block the read (B4-1).
              const localSnapshot = await mergeLocalSnapshotIntoCloudCopy(effectiveId, result.ydoc);
              if (localSnapshot !== 'none') {
                dispatch(
                  addToast({
                    message:
                      localSnapshot === 'preserved'
                        ? 'This page changed elsewhere. Your local copy was set aside in this browser before the current page replaced it.'
                        : 'The local copy of this page was out of date and was replaced with the current page.',
                    type: 'warning',
                  })
                );
              }
              // An account-backed read proves the local copy now belongs to the
              // signed-in user; re-tagging keeps a previous guest mirror from
              // staying filtered out of Private listings after login.
              await documentService.saveDocument(effectiveId, result.ydoc, result.meta, {
                touchUpdatedAt: false,
                origin: 'local',
              });
            } catch (cacheErr) {
              // Cloud read already succeeded; keep editor usable even if local cache write fails.
              console.warn('Failed to cache cloud document locally:', cacheErr);
            }
          }

          if (cancelled || openDocumentGenerationRef.current !== openGeneration) {
            return;
          }

          ydocRef.current = result.ydoc;
          setResolvedDocumentId(effectiveId);
          setYDoc(result.ydoc);
          setLocalYDoc(result.ydoc);
          dispatch(
            setCurrentDocument({
              id: effectiveId,
              meta: result.meta,
            })
          );
          // The freshly loaded title/icon/cover is authoritative for this open
          // document: fan it out so stale sidebar/list entries (updated
          // elsewhere while this document was closed) reconcile instantly
          // without a refetch.
          dispatchDocumentMetaUpdated(effectiveId, result.meta);
        }
      } catch (err) {
        console.error('Failed to load document:', err);

        if (!cancelled && openDocumentGenerationRef.current === openGeneration) {
          const nextError = buildDocumentErrorState(err);
          setErrorState(nextError);
          ydocRef.current = null;
          setLocalYDoc(null);
          setYDoc(null);
          dispatch(clearDocument());
          dispatch(setError(nextError.description));
        }
      } finally {
        if (!cancelled) {
          dispatch(setLoading(false));
        }
      }
    }

    // Clear stale ydoc immediately so the editor shows loading state
    setLocalYDoc(null);
    ydocRef.current = null;
    lastLocalPageWidthRef.current = null;
    setResolvedDocumentId(id);
    dispatch(clearDocument());
    loadDoc();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    id,
    dispatch,
    isAuthenticated,
    accessToken,
    isInitializing,
    isOnline,
    isSharedDocument,
    user?.id,
    isCloudReadInBackoff,
    clearCloudReadBackoff,
    triggerCloudReadBackoff,
    refresh,
    retryTrigger,
  ]);

  // Guests connect once any level is known; later changes arrive as socket
  // messages. Depending on the raw level would tear the provider down and
  // rebuild it on every access revalidation.
  const isGuestRealtimeLevelKnown = accessLevel !== null;

  useEffect(() => {
    // Guests connect anonymously: the realtime server evaluates access-check
    // without credentials against share-link grants. An empty token param is
    // sent so the server treats the connection as anonymous.
    const canConnectRealtime = isAuthenticated
      ? Boolean(accessTokenRef.current)
      : isGuestRealtimeLevelKnown;
    if (
      !ydoc ||
      !resolvedDocumentId ||
      !isRealtimeEligibleDocumentId(resolvedDocumentId) ||
      !isOnline ||
      isLoading ||
      errorState !== null ||
      // Trashed documents are served as a read-only, REST-only view (restore/trash UI).
      // The realtime server strictly rejects access checks for trashed documents, so
      // connecting would trigger a 1008 close followed by a spurious "access restricted"
      // error for the document owner.
      !!meta?.deletedAt ||
      // The cloud row does not exist until the queued create replays, so the
      // realtime access check would 404 and lock the document.
      hasPendingCloudCreate ||
      isCloudReadInBackoff() ||
      !canConnectRealtime
    ) {
      setIsRealtimeConnected(false);
      setRealtimeProvider(null);
      return;
    }

    const wsParams = {
      get token(): string {
        return accessTokenRef.current ?? '';
      },
    };

    let cancelled = false;
    let provider: WebsocketProvider | null = null;
    let closeHandlerCancelled = false;
    // The first reconnect after a 1008 or 4401 stays immediate; only repeats wait, so a
    // single stale token still resumes instantly.
    let closeReconnectAttempts = 0;
    let closeReconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let sessionRetryAttempts = 0;
    let sessionRetryTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleCloseReconnect = () => {
      if (closeHandlerCancelled) {
        return;
      }

      clearTimeout(closeReconnectTimer);
      const delayMs =
        closeReconnectAttempts === 0
          ? 0
          : Math.min(
              CLOSE_RECONNECT_BASE_MS * 2 ** (closeReconnectAttempts - 1),
              CLOSE_RECONNECT_MAX_MS
            );
      closeReconnectAttempts += 1;
      closeReconnectTimer = setTimeout(() => {
        closeReconnectTimer = undefined;
        if (!closeHandlerCancelled && provider) {
          provider.connect();
        }
      }, delayMs);
    };

    const statusHandler = (event: { status: 'connected' | 'disconnected' | 'connecting' }) => {
      if (event.status !== 'connected') {
        setIsRealtimeSynced(false);
      }
      // Do not reset the close backoff here: a socket the server closes again
      // immediately (a repeated 4401/1008) must keep accumulating delay. The sync
      // handler resets it once a completed sync proves the connection stable.
      setIsRealtimeConnected(event.status === 'connected');
    };

    const syncHandler = (isSynced: boolean) => {
      if (isSynced) {
        // The initial sync only completes after the server admitted the session and
        // the post-connection access recheck, so the last close is behind us.
        closeReconnectAttempts = 0;
        clearTimeout(closeReconnectTimer);
        closeReconnectTimer = undefined;
      }
      setIsRealtimeSynced(isSynced);
    };

    // Yhub no longer has this room (the document was purged, or its content was
    // hard-deleted out of band). That is not proof of lost access: verify it first
    // and prefer the trash copy, so a trashed page keeps its read-only view instead
    // of flipping to the restricted screen.
    const verifyAccessAfterRoomDeletion = async () => {
      const token = accessTokenRef.current;
      if (!token) {
        enterRestrictedState(resolvedDocumentId, 404);
        return;
      }

      accessEventSeqRef.current += 1;
      const accessSeq = accessEventSeqRef.current;
      try {
        const myAccess = await documentService.getMyAccess(resolvedDocumentId, token);
        if (closeHandlerCancelled || accessEventSeqRef.current !== accessSeq) return;
        if (!myAccess.allowed || !myAccess.accessLevel) {
          enterRestrictedState(resolvedDocumentId, 404);
          return;
        }
        setSharingContext(toSharingContext(myAccess));
        if (myAccess.trashed) {
          const cloudCopy = await documentService.getCloudDocument(resolvedDocumentId, token, {
            includeTrashed: true,
          });
          if (closeHandlerCancelled || accessEventSeqRef.current !== accessSeq) return;
          if (cloudCopy.meta.deletedAt) {
            applyTrashedDocumentView(resolvedDocumentId, cloudCopy, myAccess.accessLevel);
            return;
          }
        }
        // Access survived but the room did not: reconnecting would sync against an
        // empty room. Re-seeding a lost room belongs to the content-read phase; until
        // then restricting is honest instead of showing a silently blank document.
        enterRestrictedState(resolvedDocumentId, 404);
      } catch (err) {
        if (closeHandlerCancelled || accessEventSeqRef.current !== accessSeq) return;
        if (err instanceof DocumentServiceApiError && err.status === 401) {
          // A stale token is not an access verdict: refresh and let the provider
          // effect reconnect with the new token instead of restricting the page.
          void refresh();
          return;
        }
        if (err instanceof DocumentServiceApiError && (err.status === 403 || err.status === 404)) {
          enterRestrictedState(resolvedDocumentId, err.status);
          return;
        }
        console.warn('Failed to verify access after Yhub deleted the room:', err);
        // Nothing proved revocation (network, 429 or 5xx). The provider was dropped
        // when the room 4404ed; put it back before resuming so connection-triggered
        // comment refreshes still have an active provider after the reconnect.
        setRealtimeProvider((current) => current ?? provider);
        // Retry through the same capped backoff the close handler uses; the next
        // 4404 re-runs verification.
        scheduleCloseReconnect();
      }
    };

    const connectionErrorHandler = (error: unknown) => {
      if (closeHandlerCancelled) {
        return;
      }
      // @y/websocket retries on its own; surfacing the failure is the point. Silence
      // here made a misconfigured URL look like an idle document.
      console.warn('Realtime connection error:', error);
      setIsRealtimeConnected(false);
    };

    const connectionCloseHandler = (event: CloseEvent | null) => {
      if (!event) {
        return;
      }

      if (event.code === 4404) {
        if (closeHandlerCancelled) return;
        if (provider) {
          provider.shouldConnect = false;
        }
        setIsRealtimeConnected(false);
        setIsRealtimeSynced(false);
        setRealtimeProvider((current) => (current === provider ? null : current));
        void verifyAccessAfterRoomDeletion();
        return;
      }

      if (event.code === 4503) {
        // Realtime server draining or restarting; reconnect with backoff.
        scheduleCloseReconnect();
        return;
      }

      if (event.code !== 1008 && event.code !== 4401) {
        return;
      }

      // We perform a one-off /my-access fetch to distinguish between a stale token/expired session (401)
      // and a true access revocation (403/404). This prevents locking the user out unnecessarily
      // when their session simply needs to be refreshed.
      // Halt the automatic retry while that check is in flight, so it cannot
      // race the decision below. @y/websocket checks this flag exactly once,
      // on its own backoff tick, so resuming has to go through connect().
      if (provider) {
        provider.shouldConnect = false;
      }

      const verifyAccessAndHandleClose = async () => {
        accessEventSeqRef.current += 1;
        const accessSeq = accessEventSeqRef.current;
        try {
          const token = accessTokenRef.current;
          if (token) {
            const myAccess = await documentService.getMyAccess(resolvedDocumentId, token);
            if (closeHandlerCancelled) return;
            if (accessEventSeqRef.current !== accessSeq) {
              scheduleCloseReconnect();
              return;
            }
            if (myAccess.allowed) {
              setSharingContext(toSharingContext(myAccess));
            }
            if (myAccess.trashed && myAccess.allowed && myAccess.accessLevel) {
              // The realtime server strictly rejects access checks for trashed documents,
              // so a close here means the document moved to trash (from another
              // tab/device), not that access was revoked. Anyone who held pre-trash access
              // gets the read-only trash view.
              try {
                const cloudCopy = await documentService.getCloudDocument(
                  resolvedDocumentId,
                  token,
                  { includeTrashed: true }
                );
                if (closeHandlerCancelled) return;
                if (accessEventSeqRef.current !== accessSeq) {
                  scheduleCloseReconnect();
                  return;
                }
                if (cloudCopy.meta.deletedAt) {
                  applyTrashedDocumentView(resolvedDocumentId, cloudCopy, myAccess.accessLevel);
                  if (provider) {
                    provider.shouldConnect = false;
                  }
                  setIsRealtimeConnected(false);
                  setRealtimeProvider((current) => (current === provider ? null : current));
                  return;
                }
                // The document was restored between getMyAccess and getCloudDocument:
                // keep the document active and allow reconnection.
                writeCachedDocumentAccessLevel(resolvedDocumentId, myAccess.accessLevel);
                setResolvedAccessLevel(myAccess.accessLevel, true);
                scheduleCloseReconnect();
                return;
              } catch (cloudErr) {
                if (closeHandlerCancelled) return;
                if (accessEventSeqRef.current !== accessSeq) {
                  scheduleCloseReconnect();
                  return;
                }
                if (
                  cloudErr instanceof DocumentServiceApiError &&
                  (cloudErr.status === 403 || cloudErr.status === 404)
                ) {
                  // Trash view unavailable (e.g. purged in the meantime) - treat as revoked.
                  handleAccessRevoked(cloudErr.status);
                  return;
                }
                console.warn('Failed to fetch trashed document status on close:', cloudErr);
                // Transient failure: the close proves nothing about access, so
                // schedule a retry instead of stranding the document.
                scheduleCloseReconnect();
                return;
              }
            }
            if (!myAccess.allowed || !myAccess.accessLevel) {
              // Access has been officially revoked/restricted.
              handleAccessRevoked(404);
              return;
            }
            // Access is still valid - update level and allow reconnection
            writeCachedDocumentAccessLevel(resolvedDocumentId, myAccess.accessLevel);
            setResolvedAccessLevel(myAccess.accessLevel, true);
            scheduleCloseReconnect();
            return;
          } else if (!isAuthenticated) {
            // Anonymous guest: re-check the share link. A revoked link (or a
            // link downgraded below the needed level) surfaces as restricted;
            // otherwise keep reconnecting.
            try {
              const publicAccess = await documentService.checkAccess(resolvedDocumentId);
              if (closeHandlerCancelled) return;
              if (accessEventSeqRef.current !== accessSeq) {
                scheduleCloseReconnect();
                return;
              }
              if (!publicAccess.allowed || !publicAccess.accessLevel) {
                handleAccessRevoked(404);
                return;
              }
              writeCachedDocumentAccessLevel(resolvedDocumentId, publicAccess.accessLevel);
              setResolvedAccessLevel(publicAccess.accessLevel, true);
              scheduleCloseReconnect();
              return;
            } catch (publicErr) {
              if (closeHandlerCancelled) return;
              if (accessEventSeqRef.current !== accessSeq) {
                scheduleCloseReconnect();
                return;
              }
              if (
                publicErr instanceof DocumentServiceApiError &&
                (publicErr.status === 403 || publicErr.status === 404)
              ) {
                handleAccessRevoked(publicErr.status);
                return;
              }
              // Transient failure (e.g. 429 rate limit or offline): keep reconnecting
              scheduleCloseReconnect();
              return;
            }
          } else {
            handleAccessRevoked(401);
            return;
          }
        } catch (err) {
          if (err instanceof DocumentServiceApiError && err.status === 401) {
            if (closeHandlerCancelled) return;
            // Token is stale, trigger silent session refresh. The refreshed
            // accessToken re-runs the provider effect, which reconnects with it.
            void refresh();
            return;
          }
          if (
            err instanceof DocumentServiceApiError &&
            (err.status === 403 || err.status === 404)
          ) {
            if (closeHandlerCancelled) return;
            if (accessEventSeqRef.current !== accessSeq) {
              scheduleCloseReconnect();
              return;
            }
            // Access has been officially revoked/restricted.
            handleAccessRevoked(err.status);
            return;
          }
        }

        // A transient failure (network error, 429, 5xx) says nothing about
        // access, so resume the provider halted above.
        scheduleCloseReconnect();
      };

      const handleAccessRevoked = (statusCode: number = 404) => {
        if (closeHandlerCancelled) return;
        enterRestrictedState(resolvedDocumentId, statusCode);

        if (provider) {
          provider.shouldConnect = false;
        }
        setIsRealtimeConnected(false);
        setRealtimeProvider((current) => (current === provider ? null : current));
      };

      void verifyAccessAndHandleClose();
    };

    const scheduleSessionRetry = () => {
      const delayMs = Math.min(
        CLOSE_RECONNECT_BASE_MS * 2 ** sessionRetryAttempts,
        CLOSE_RECONNECT_MAX_MS
      );
      sessionRetryAttempts += 1;
      clearTimeout(sessionRetryTimer);
      sessionRetryTimer = setTimeout(() => {
        if (!cancelled) {
          void initRealtimeSession();
        }
      }, delayMs);
    };

    const initRealtimeSession = async () => {
      sessionRetryTimer = undefined;
      const accessSeq = accessEventSeqRef.current;
      try {
        const session = await documentService.createRealtimeSession(
          resolvedDocumentId,
          accessTokenRef.current
        );
        if (cancelled) return;

        if (session.accessLevel && accessEventSeqRef.current === accessSeq) {
          writeCachedDocumentAccessLevel(resolvedDocumentId, session.accessLevel);
          setResolvedAccessLevel(session.accessLevel, true);
        }

        // The API owns the socket URL. A guessed host silently pointed browsers at a
        // different deployment, so a missing URL is a configuration error, not a
        // cue to fall back.
        if (!session.wsUrl) {
          console.error('Realtime session did not include a websocket URL; skipping connection.');
          return;
        }

        const p = new WebsocketProvider(
          session.wsUrl,
          session.documentId || resolvedDocumentId,
          ydoc,
          {
            params: wsParams,
            awareness: awareness ?? undefined,
            disableBc: true,
            maxBackoffTime: 30000,
            resyncInterval: 20000,
          }
        );

        provider = p;
        sessionRetryAttempts = 0;
        p.on('status', statusHandler);
        p.on('sync', syncHandler);
        p.on('connection-close', connectionCloseHandler);
        p.on('connection-error', connectionErrorHandler);
        setRealtimeProvider(p);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof DocumentServiceApiError && (err.status === 403 || err.status === 404)) {
          if (accessEventSeqRef.current !== accessSeq) {
            // A newer access read superseded this denial; retry session setup if the page is still active.
            if (ydocRef.current !== null && accessLevelRef.current !== null) {
              scheduleSessionRetry();
            }
            return;
          }
          enterRestrictedState(resolvedDocumentId, err.status);
          return;
        }
        if (err instanceof DocumentServiceApiError && err.status === 401) {
          void refresh();
          return;
        }

        // A 5xx here is the API failing to seed Yhub; a 429 is the broker asking us
        // to wait; a network error never reached it. All three recover, so retry with
        // backoff instead of leaving the editor without a socket. Authorization
        // failures (401/403/404) are handled above and never retried.
        const retryableApiError =
          err instanceof DocumentServiceApiError && (err.status >= 500 || err.status === 429);
        if (retryableApiError || isConnectivityError(err)) {
          scheduleSessionRetry();
          return;
        }

        console.warn('Failed to establish realtime session:', err);
      }
    };

    void initRealtimeSession();

    // NOTE: presence `user` field is written solely by EditorContent to avoid
    // last-render-wins nondeterminism from two writers to the same awareness.

    return () => {
      cancelled = true;
      closeHandlerCancelled = true;
      clearTimeout(closeReconnectTimer);
      closeReconnectTimer = undefined;
      clearTimeout(sessionRetryTimer);
      sessionRetryTimer = undefined;
      if (provider) {
        provider.off('status', statusHandler);
        provider.off('sync', syncHandler);
        provider.off('connection-close', connectionCloseHandler);
        provider.off('connection-error', connectionErrorHandler);
        provider.shouldConnect = false;
        provider.destroy();
      }
      setIsRealtimeConnected(false);
      setIsRealtimeSynced(false);
      setRealtimeProvider(null);
    };
  }, [
    ydoc,
    awareness,
    resolvedDocumentId,
    isOnline,
    isLoading,
    errorState,
    isAuthenticated,
    // A refresh rotates the token the server captured at connect time. Rebuild
    // the provider so the new socket authenticates with the new token instead
    // of staying closed after a 1008 or 4401.
    accessToken,
    isGuestRealtimeLevelKnown,
    meta?.deletedAt,
    hasPendingCloudCreate,
    isCloudReadInBackoff,
    refresh,
    dispatch,
    applyTrashedDocumentView,
    enterRestrictedState,
    setResolvedAccessLevel,
  ]);

  // Awareness starts an interval on construction and destroys itself on ydoc
  // destroy. Explicitly destroy on ydoc swap/unmount to avoid leaking the
  // interval when the holder retains the doc. Declared after the provider
  // effect so provider teardown (unsubscribe) runs before awareness destroy.
  useEffect(() => {
    return () => {
      awareness?.destroy();
    };
  }, [awareness]);

  // Periodically revalidate access level to detect downgrades immediately
  useEffect(() => {
    // Guests poll only once their level is known; otherwise the interval
    // would spin before the initial share-payload resolution lands.
    if (
      (!isAuthenticated && accessLevel === null) ||
      (isAuthenticated && !accessToken) ||
      !isOnline ||
      isCloudReadInBackoff() ||
      !resolvedDocumentId ||
      resolvedDocumentId !== currentDocumentId ||
      !!meta?.deletedAt ||
      hasPendingCloudCreate || // No cloud row yet; /my-access would answer "not found".
      isRealtimeConnected // Skip polling if we have an active realtime WebSocket connection
    ) {
      return;
    }

    const checkAccessLevel = async () => {
      // Background tabs share the IP rate-limit budget with the visible tab;
      // skip polling while hidden (fresh check runs on visibilitychange below).
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      if (isCloudReadInBackoff()) {
        return;
      }
      const openGeneration = openDocumentGenerationRef.current;
      const isCurrentPoll = (seq: number) =>
        openDocumentGenerationRef.current === openGeneration &&
        accessEventSeqRef.current === seq &&
        resolvedDocumentIdRef.current === resolvedDocumentId;
      if (!isAuthenticated) {
        accessEventSeqRef.current += 1;
        const accessSeq = accessEventSeqRef.current;
        try {
          const publicAccess = await documentService.checkAccess(resolvedDocumentId);
          // The interval was cleared when the page switched, but this request may still
          // resolve afterwards; its answer belongs to an earlier opening, document, or read.
          if (!isCurrentPoll(accessSeq)) {
            return;
          }
          if (!publicAccess.allowed || !publicAccess.accessLevel) {
            enterRestrictedState(resolvedDocumentId, 404);
            return;
          }
          if (publicAccess.accessLevel !== accessLevelRef.current) {
            writeCachedDocumentAccessLevel(resolvedDocumentId, publicAccess.accessLevel);
            setResolvedAccessLevel(publicAccess.accessLevel, true);
          }
        } catch (err) {
          if (!isCurrentPoll(accessSeq)) {
            return;
          }
          if (
            err instanceof DocumentServiceApiError &&
            (err.status === 403 || err.status === 404)
          ) {
            enterRestrictedState(resolvedDocumentId, err);
            return;
          }
          if (isConnectivityError(err)) {
            triggerCloudReadBackoff(backoffMsFor(err));
          }
        }
        return;
      }
      const token = accessToken;
      if (!token) {
        return;
      }
      accessEventSeqRef.current += 1;
      const accessSeq = accessEventSeqRef.current;
      try {
        const myAccess = await documentService.getMyAccess(resolvedDocumentId, token);
        // A newer access-change event or poll has its own read in flight, and a switched
        // or reopened document has a new opening; this older answer must not overwrite either.
        if (!isCurrentPoll(accessSeq)) {
          return;
        }
        if (myAccess.allowed) {
          setSharingContext(toSharingContext(myAccess));
        }
        if (myAccess.trashed && myAccess.allowed && myAccess.accessLevel) {
          // The document moved to trash between polls - swap to the read-only trash view
          // for anyone who held pre-trash access.
          try {
            const cloudCopy = await documentService.getCloudDocument(resolvedDocumentId, token, {
              includeTrashed: true,
            });
            if (!isCurrentPoll(accessSeq)) {
              return;
            }
            if (cloudCopy.meta.deletedAt) {
              applyTrashedDocumentView(resolvedDocumentId, cloudCopy, myAccess.accessLevel);
              return;
            }
            // The document was restored between getMyAccess and getCloudDocument:
            writeCachedDocumentAccessLevel(resolvedDocumentId, myAccess.accessLevel);
            setResolvedAccessLevel(myAccess.accessLevel, true);
            return;
          } catch (cloudErr) {
            if (!isCurrentPoll(accessSeq)) {
              return;
            }
            if (
              cloudErr instanceof DocumentServiceApiError &&
              (cloudErr.status === 403 || cloudErr.status === 404)
            ) {
              enterRestrictedState(resolvedDocumentId, cloudErr);
              return;
            }
            console.warn('Failed to fetch trashed document status:', cloudErr);
            return;
          }
        }
        if (!myAccess.allowed || !myAccess.accessLevel) {
          enterRestrictedState(resolvedDocumentId, 404);
          return;
        }
        if (myAccess.accessLevel !== accessLevelRef.current) {
          writeCachedDocumentAccessLevel(resolvedDocumentId, myAccess.accessLevel);
          setResolvedAccessLevel(myAccess.accessLevel, true);
        }
      } catch (err) {
        if (!isCurrentPoll(accessSeq)) {
          return;
        }
        if (err instanceof DocumentServiceApiError && err.status === 401) {
          // Stale token: silently attempt re-auth. When refreshSessionThunk resolves
          // with a new accessToken, the dep change tears down and recreates this
          // effect (and its interval) automatically — no manual retry needed.
          void refresh();
          return;
        }

        if (err instanceof DocumentServiceApiError && (err.status === 403 || err.status === 404)) {
          enterRestrictedState(resolvedDocumentId, err);
          return;
        }

        if (isConnectivityError(err)) {
          triggerCloudReadBackoff(backoffMsFor(err));
        }

        console.warn('Failed to revalidate access level:', err);
      }
    };

    // Check immediately on mount, then every 15 seconds as a fallback
    // in case websocket access-level pushes are delayed.
    checkAccessLevel();
    const interval = setInterval(checkAccessLevel, 15000);
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void checkAccessLevel();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [
    isAuthenticated,
    accessToken,
    accessLevel,
    isOnline,
    resolvedDocumentId,
    currentDocumentId,
    // Only the trash transition matters here: depending on whole `meta`
    // re-created the interval and fired an immediate checkAccess on every
    // title keystroke/save while realtime was down, coupling API load to
    // typing cadence.
    meta?.deletedAt,
    hasPendingCloudCreate,
    dispatch,
    isCloudReadInBackoff,
    refresh,
    isRealtimeConnected,
    applyTrashedDocumentView,
    enterRestrictedState,
    triggerCloudReadBackoff,
    setResolvedAccessLevel,
  ]);

  const updateMeta = useCallback(
    (updates: Partial<DocumentMeta>) => {
      if (!meta) {
        console.warn('Cannot update meta: meta is null');
        return;
      }

      if (isReadOnlyAccessLevel(accessLevelRef.current)) {
        console.warn('Cannot update meta: document is read-only');
        return;
      }

      // Never persist a blank title: blank titles fall back to Untitled on
      // the API, and a failed write's rollback would resurrect the last
      // non-blank value (e.g. a stuck "t" after clearing "th"). The title
      // input renders 'Untitled' as empty, so normalizing here keeps the UI
      // empty with no flicker.
      const normalizedUpdates =
        updates.title !== undefined
          ? { ...updates, title: normalizeDocumentTitle(updates.title) }
          : updates;

      const seq = updateMetaSeqRef.current + 1;
      updateMetaSeqRef.current = seq;

      const rollbackFields = (Object.keys(normalizedUpdates) as (keyof DocumentMeta)[]).filter(
        (field) => field !== 'updatedAt' && field !== 'pageWidth'
      );
      const rollbackValues: Partial<DocumentMeta> = {};
      for (const field of rollbackFields) {
        (rollbackValues as Record<string, unknown>)[field] = meta[field];
      }
      const updatedAt = new Date().toISOString();
      const updatedMeta = { ...meta, ...normalizedUpdates, updatedAt };
      const writeStartedAt = Date.parse(updatedAt);

      dispatch(updateMetaAction({ ...normalizedUpdates, updatedAt }));

      dispatchDocumentMetaUpdated(resolvedDocumentId, updatedMeta);

      // Mirror title into the shared Yjs map for instant cross-client sync
      // (no loop: the observer ignores this echo, remote applies never write
      // back). REST PATCH below remains the durable persist for lists/trees.
      if (normalizedUpdates.title !== undefined) {
        mirrorTitleToYjs(ydocRef.current, normalizedUpdates.title, lastLocalTitleRef);
      }

      const persistLocalMetadata = async () => {
        await documentService.updateMetadata(resolvedDocumentId, normalizedUpdates);
        documentService.emitLocalDocumentsChanged();
      };

      const mirrorRemoteMetadata = async () => {
        await documentService.updateMetadata(resolvedDocumentId, {
          ...normalizedUpdates,
          updatedAt: updatedMeta.updatedAt,
        });
      };

      const route = determineMetaWriteRoute({
        isAuthenticated,
        accessToken,
        isOnline,
        isSharedDocument,
        isPublicLinkDocument: documentService.isPublicLinkDocument(resolvedDocumentId),
        accessLevel: accessLevelRef.current,
        inBackoff: isCloudMetadataInBackoff(),
      });

      const queuePendingSync = () => {
        // The title is mirrored into Yjs for collaborators, but only REST feeds
        // lists, trees and search. Queue the exact value so the replay sends it.
        // Guests on an edit-level share link queue too: their replay goes through
        // the public endpoint. The owner scope keeps it out of another account.
        if (normalizedUpdates.title !== undefined) {
          const pendingTitle = readPendingMetaPatch(metaOwner, resolvedDocumentId)?.title;
          writePendingMetaPatch(metaOwner, resolvedDocumentId, { title: normalizedUpdates.title });
          // The queue holds only the latest title, and one replay patches it once
          // and receipts one marker. Bumping per replacement keystroke would leave
          // a stale pending badge for edits that single PATCH already carried.
          if (pendingTitle !== undefined) {
            return;
          }
        } else if (!isAuthenticated || !accessToken) {
          // Guest icon/cover edits carry their own queued patch; there is no
          // content queue to bump here.
          return;
        }
        incrementPendingSyncEdits(resolvedDocumentId);
      };

      // Only roll back if no newer updateMeta has dispatched since. Without
      // this, a slow failure from an older keystroke can clobber a newer
      // successfully-persisted title.
      const guardedRollback = () => {
        if (updateMetaSeqRef.current !== seq) {
          return;
        }
        dispatch(updateMetaAction({ ...rollbackValues, updatedAt: meta.updatedAt }));
      };

      const cloudToken = route.canCloud ? accessToken : null;

      const remoteWrite = cloudToken
        ? documentService.updateCloudMetadata(resolvedDocumentId, normalizedUpdates, cloudToken)
        : route.canPublic
          ? documentService.updatePublicMetadata(resolvedDocumentId, normalizedUpdates)
          : null;

      persistMetaWrite({
        remoteWrite,
        mirrorRemote: mirrorRemoteMetadata,
        persistLocal: persistLocalMetadata,
        queuePendingSync,
        onRemoteSuccess: () => {
          // A direct PATCH just saved this exact title. A queued copy that
          // predates it is stale and can no longer be the newest intent; drop it
          // (and receipt its marker) even when its title differs. A patch queued
          // after this write started is newer and must survive for the replay.
          if (normalizedUpdates.title === undefined) {
            return;
          }
          const queued = readPendingMetaPatch(metaOwner, resolvedDocumentId);
          if (!queued) {
            return;
          }
          if (
            readPendingMetaQueuedAt(metaOwner, resolvedDocumentId) > writeStartedAt &&
            queued.title !== normalizedUpdates.title
          ) {
            return;
          }
          clearPendingMetaPatch(metaOwner, resolvedDocumentId, queued.title);
          acknowledgePendingSyncEdits(resolvedDocumentId);
        },
        triggerBackoff: triggerCloudMetadataBackoff,
        clearBackoff: clearCloudMetadataBackoff,
        refreshSession: refresh,
        rollback: guardedRollback,
        logScope: 'metadata update',
      });
    },
    [
      meta,
      dispatch,
      isAuthenticated,
      accessToken,
      isOnline,
      resolvedDocumentId,
      metaOwner,
      isCloudMetadataInBackoff,
      clearCloudMetadataBackoff,
      triggerCloudMetadataBackoff,
      isSharedDocument,
      refresh,
    ]
  );

  // Listen for external restore events (e.g. from the sidebar)
  useEffect(() => {
    if (!resolvedDocumentId || !meta?.deletedAt) {
      return;
    }

    const handleDocsChanged = async () => {
      try {
        const localCopy = await documentService.loadDocument(resolvedDocumentId);
        if (localCopy && !localCopy.meta.deletedAt) {
          const updatedAt = new Date().toISOString();
          dispatch(
            updateMetaAction({
              deletedAt: undefined,
              purgeAt: undefined,
              updatedAt,
            })
          );
          let nextLevel: DocumentAccessLevel = accessLevelRef.current ?? 'OWNER';
          const token = accessTokenRef.current;
          if (token) {
            try {
              const myAccess = await documentService.getMyAccess(resolvedDocumentId, token);
              if (myAccess.allowed) {
                setSharingContext(toSharingContext(myAccess));
              }
              if (myAccess.allowed && myAccess.accessLevel) {
                nextLevel = myAccess.accessLevel;
              }
            } catch {
              // fallback
            }
          }
          setResolvedAccessLevel(nextLevel, true);
          writeCachedDocumentAccessLevel(resolvedDocumentId, nextLevel);
        }
      } catch (err) {
        console.warn('Failed to check document status on docs changed:', err);
      }
    };

    window.addEventListener('cloud-documents-changed', handleDocsChanged);
    window.addEventListener('local-documents-changed', handleDocsChanged);

    return () => {
      window.removeEventListener('cloud-documents-changed', handleDocsChanged);
      window.removeEventListener('local-documents-changed', handleDocsChanged);
    };
  }, [resolvedDocumentId, meta?.deletedAt, dispatch, setResolvedAccessLevel]);

  const restore = useCallback(async () => {
    if (!isAuthenticated || !accessToken || !resolvedDocumentId) {
      return;
    }
    await documentService.restoreCloudDocumentFromTrash(resolvedDocumentId, accessToken);

    const updatedAt = new Date().toISOString();
    dispatch(
      updateMetaAction({
        deletedAt: undefined,
        purgeAt: undefined,
        updatedAt,
      })
    );

    let nextLevel: DocumentAccessLevel = accessLevelRef.current ?? 'OWNER';
    try {
      const myAccess = await documentService.getMyAccess(resolvedDocumentId, accessToken);
      if (myAccess.allowed) {
        setSharingContext(toSharingContext(myAccess));
      }
      if (myAccess.allowed && myAccess.accessLevel) {
        nextLevel = myAccess.accessLevel;
      }
    } catch {
      // fallback
    }

    setResolvedAccessLevel(nextLevel, true);
    writeCachedDocumentAccessLevel(resolvedDocumentId, nextLevel);
  }, [isAuthenticated, accessToken, resolvedDocumentId, dispatch, setResolvedAccessLevel]);

  // Page icon/cover writes. Shares the title's write sequence and the
  // persistMetaWrite dispatcher with updateMeta above.
  const { updateIcon, updateCover } = useDocumentIconCover({
    dispatch,
    resolvedDocumentId,
    isAuthenticated,
    accessToken,
    isOnline,
    isSharedDocument,
    isCloudMetadataInBackoff,
    clearCloudMetadataBackoff,
    triggerCloudMetadataBackoff,
    refreshSession: refresh,
    metaRef,
    ydocRef,
    accessLevelRef,
    updateMetaSeqRef,
    lastLocalIconRef,
    lastLocalCoverRef,
  });

  // Page width writes keep their own sequence and field-only rollback so a
  // width click never suppresses a title rollback or reverts remote metadata.
  const { updatePageWidth, onRemotePageWidthApplied } = useDocumentPageWidth({
    dispatch,
    resolvedDocumentId,
    resolvedDocumentIdRef,
    userId: user?.id ?? null,
    isAuthenticated,
    accessToken,
    isOnline,
    isSharedDocument,
    isCloudMetadataInBackoff,
    clearCloudMetadataBackoff,
    triggerCloudMetadataBackoff,
    refreshSession: refresh,
    metaRef,
    ydocRef,
    accessLevelRef,
    lastLocalPageWidthRef,
  });

  // Live title/icon/cover sync across collaborators (seed + observer). Owns
  // the Yjs `meta` map; local edits write it in updateMeta/commitIconCover.
  // Declared after the page-width writer so an applied collaborator width can
  // update its accepted baseline (which rejects later rollbacks must restore).
  useDocumentYjsMetaSync({
    ydoc,
    resolvedDocumentId,
    meta,
    accessLevel,
    accessResolved,
    dispatch,
    refs: {
      accessLevelRef,
      accessResolvedRef,
      metaRef,
      lastLocalTitleRef,
      lastLocalIconRef,
      lastLocalCoverRef,
      lastLocalPageWidthRef,
      resolvedDocumentIdRef,
    },
    onRemotePageWidthApplied,
  });

  return {
    documentId: resolvedDocumentId,
    ydoc,
    awareness,
    meta,
    accessLevel,
    /** Server-authoritative sharing gate; space membership decides inside a space. */
    canManageSharing: sharingContext.canManageSharing,
    /** Space context for the share panel's members and workspace rows. */
    documentSpace: sharingContext.space,
    isReadOnly:
      isReadOnlyAccessLevel(accessLevel) ||
      (isSharedDocument && accessLevel === null) ||
      !!meta?.deletedAt,
    /**
     * Whether the open document is someone else's share link. Distinct from the access
     * level and from `isReadOnly`: an edit-level or comment-level guest edits or comments
     * on a document that is not theirs, and UI that speaks to that guest keys off this.
     */
    isGuestShareLink,
    isRealtimeConnected,
    isRealtimeSynced,
    realtimeProvider,
    errorState,
    isLoading,
    error: error ? new Error(error) : null,
    updateMeta,
    updateIcon,
    updateCover,
    updatePageWidth,
    restore,
  };
}
