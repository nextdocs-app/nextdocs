'use client';

import { useCallback, useEffect, useRef } from 'react';
import type * as Y from '@y/y';
import { documentService, type DocumentAccessLevel } from '@/services/document.service';
import { isDocumentPageWidth, sanitizeDocumentPageWidth } from '@/lib/document-width.util';
import {
  determineMetaWriteRoute,
  mirrorPageWidthToYjs,
  persistMetaWrite,
  revertPageWidthInYjs,
  YJS_META_MAP_KEY,
  YJS_META_PAGE_WIDTH_KEY,
} from '@/lib/document-meta-sync.util';
import { runDirectPageWidthWrite } from '@/lib/document-meta-write-queue.util';
import { dispatchDocumentMetaUpdated } from '@/lib/document-meta-event.util';
import {
  acknowledgePendingSyncEdits,
  clearPendingIconCoverPatch,
  incrementPendingSyncEdits,
  mergePendingIconCoverPatch,
  readPendingIconCoverPatch,
  readPendingPageWidthQueuedAt,
} from '@/lib/offline-sync.util';
import { getPendingCloudCreate } from '@/lib/pending-cloud-create.util';
import { isReadOnlyAccessLevel } from '@/lib/realtime.util';
import { getYjsStringMap } from '@/lib/yjs.util';
import type { AppDispatch } from '@/stores/store';
import { updateMeta as updateMetaAction } from '@/stores/document/document.slice';
import type { DocumentMeta, DocumentPageWidth } from '@/types/document.types';

export interface DocumentPageWidthDeps {
  dispatch: AppDispatch;
  resolvedDocumentId: string;
  resolvedDocumentIdRef: React.MutableRefObject<string>;
  userId?: string | null;
  isAuthenticated: boolean;
  accessToken: string | null;
  isOnline: boolean;
  isSharedDocument: boolean;
  isCloudMetadataInBackoff: () => boolean;
  clearCloudMetadataBackoff: () => void;
  triggerCloudMetadataBackoff: () => void;
  refreshSession: () => void;
  metaRef: React.MutableRefObject<DocumentMeta | null>;
  ydocRef: React.MutableRefObject<Y.Doc | null>;
  accessLevelRef: React.MutableRefObject<DocumentAccessLevel | null>;
  lastLocalPageWidthRef: React.MutableRefObject<DocumentPageWidth | null>;
}

interface AcceptedWidthState {
  documentId: string;
  ydoc: Y.Doc | null;
  /** Highest local write sequence committed as accepted. */
  acceptedSeq: number;
  width: DocumentPageWidth;
}

interface ExpectedDisplayedWidth {
  documentId: string;
  ydoc: Y.Doc | null;
  width: DocumentPageWidth;
}

interface RolledBackWrite {
  documentId: string;
  ydoc: Y.Doc | null;
  rollbackSeq: number;
  width: DocumentPageWidth;
  remoteVersion: number;
}

function readYjsPageWidth(ydoc: Y.Doc | null): DocumentPageWidth | null {
  if (!ydoc) {
    return null;
  }
  try {
    const raw = getYjsStringMap(ydoc, YJS_META_MAP_KEY).get(YJS_META_PAGE_WIDTH_KEY);
    return isDocumentPageWidth(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Reading width writes for the open document.
 *
 * Uses its own sequence ref so a width click never suppresses a rejected title
 * rollback, rolls back only `pageWidth` so a collaborator's concurrent metadata
 * edit survives, and queues offline changes beside icon/cover so the legacy
 * title rescue in `useYjsPersistence` stays untouched.
 */
export function useDocumentPageWidth(deps: DocumentPageWidthDeps) {
  const {
    dispatch,
    resolvedDocumentId,
    resolvedDocumentIdRef,
    userId,
    isAuthenticated,
    accessToken,
    isOnline,
    isSharedDocument,
    isCloudMetadataInBackoff,
    clearCloudMetadataBackoff,
    triggerCloudMetadataBackoff,
    refreshSession,
    metaRef,
    ydocRef,
    accessLevelRef,
    lastLocalPageWidthRef,
  } = deps;

  const pageWidthSeqRef = useRef(0);
  // Latest write sequence per document. Unlike pageWidthSeqRef this is not
  // bumped by document switches, so an in-flight fallback for document A still
  // owns A's newest width after the user visits B.
  const latestWriteByDocumentRef = useRef(new Map<string, number>());
  // Last width whose write succeeded (server or local/queued fallback) or was
  // applied from a collaborator. A rejected write restores this baseline, never
  // an intermediate optimistic value from an overlapping rejected write.
  const acceptedWidthRef = useRef<AcceptedWidthState | null>(null);
  // Bumped only when an external/collaborator value is observed, so an older
  // in-flight write that resolves after the collaborator update cannot accept
  // its own optimistic value as the new baseline.
  const remotePageWidthVersionRef = useRef(0);
  // Last width this hook expects to be displayed (optimistic write, rollback,
  // late-success reconcile, or applied collaborator value). A mismatch with
  // metaRef at the next local selection means a collaborator changed metadata
  // without the Yjs observer callback (e.g. direct metaRef updates).
  const expectedDisplayedWidthRef = useRef<ExpectedDisplayedWidth | null>(null);
  // Latest rolled-back write per document. An older write that succeeds after
  // a newer one failed can reconcile the page back to its successful width
  // unless a newer local/collaborator change happened in the meantime.
  const lastRollbackByDocumentRef = useRef(new Map<string, RolledBackWrite>());

  // Monotonically advance across document switches so an in-flight failure from
  // an earlier visit (including A -> B -> A) can never roll back the new page.
  useEffect(() => {
    pageWidthSeqRef.current += 1;
    acceptedWidthRef.current = null;
    expectedDisplayedWidthRef.current = null;
    lastRollbackByDocumentRef.current.clear();
  }, [resolvedDocumentId]);

  const recordExternalPageWidth = useCallback(
    (documentId: string, ydoc: Y.Doc | null, width: DocumentPageWidth) => {
      remotePageWidthVersionRef.current += 1;
      const accepted = acceptedWidthRef.current;
      if (accepted && accepted.documentId === documentId && accepted.ydoc === ydoc) {
        // Do not bump acceptedSeq: a collaborator update is not proof that any
        // overlapping optimistic local write was accepted.
        accepted.width = width;
      } else {
        acceptedWidthRef.current = {
          documentId,
          ydoc,
          acceptedSeq: pageWidthSeqRef.current,
          width,
        };
      }
      expectedDisplayedWidthRef.current = { documentId, ydoc, width };
      const rollback = lastRollbackByDocumentRef.current.get(documentId);
      if (rollback && rollback.ydoc === ydoc) {
        lastRollbackByDocumentRef.current.delete(documentId);
      }
    },
    []
  );

  const detectExternalPageWidthDrift = useCallback(
    (documentId: string, ydoc: Y.Doc | null): DocumentPageWidth | null => {
      const expected = expectedDisplayedWidthRef.current;
      const currentMeta = metaRef.current;
      if (
        !expected ||
        expected.documentId !== documentId ||
        expected.ydoc !== ydoc ||
        !currentMeta
      ) {
        return null;
      }
      const currentWidth = sanitizeDocumentPageWidth(currentMeta.pageWidth);
      if (currentWidth === expected.width) {
        return null;
      }
      recordExternalPageWidth(documentId, ydoc, currentWidth);
      return currentWidth;
    },
    [metaRef, recordExternalPageWidth]
  );

  const handleRemotePageWidthApplied = useCallback(
    (width: DocumentPageWidth) => {
      if (!isDocumentPageWidth(width)) {
        return;
      }
      recordExternalPageWidth(resolvedDocumentIdRef.current, ydocRef.current, width);
    },
    [recordExternalPageWidth, resolvedDocumentIdRef, ydocRef]
  );

  const updatePageWidth = useCallback(
    (nextWidth: DocumentPageWidth) => {
      const currentMeta = metaRef.current;
      if (!currentMeta) {
        console.warn('Cannot update page width: meta is null');
        return;
      }

      if (isReadOnlyAccessLevel(accessLevelRef.current)) {
        console.warn('Cannot update page width: document is read-only');
        return;
      }

      if (!isDocumentPageWidth(nextWidth)) {
        console.warn('Ignoring invalid page width update.');
        return;
      }

      const targetYdoc = ydocRef.current;
      const previousPageWidth = sanitizeDocumentPageWidth(currentMeta.pageWidth);

      // Sync with a collaborator/metaRef change even when the selection below
      // turns out to be a no-op, so the next rejected write restores it.
      detectExternalPageWidthDrift(resolvedDocumentId, targetYdoc);

      const previousAccepted = acceptedWidthRef.current;
      const acceptedState =
        previousAccepted &&
        previousAccepted.documentId === resolvedDocumentId &&
        previousAccepted.ydoc === targetYdoc
          ? previousAccepted
          : {
              documentId: resolvedDocumentId,
              ydoc: targetYdoc,
              acceptedSeq: pageWidthSeqRef.current,
              width: previousPageWidth,
            };
      acceptedWidthRef.current = acceptedState;

      if (previousPageWidth === nextWidth) {
        return;
      }

      const seq = pageWidthSeqRef.current + 1;
      pageWidthSeqRef.current = seq;
      latestWriteByDocumentRef.current.set(resolvedDocumentId, seq);
      lastRollbackByDocumentRef.current.delete(resolvedDocumentId);
      const remoteVersionAtStart = remotePageWidthVersionRef.current;

      const writeStartedAt = Date.now();
      const updatedAt = new Date().toISOString();
      const updatedMeta: DocumentMeta = {
        ...currentMeta,
        pageWidth: nextWidth,
        updatedAt,
      };

      // Update the ref synchronously so back-to-back calls before React commits
      // (e.g. WIDE -> DEFAULT) see the optimistic value instead of no-oping.
      metaRef.current = updatedMeta;
      dispatch(updateMetaAction({ pageWidth: nextWidth, updatedAt }));
      dispatchDocumentMetaUpdated(resolvedDocumentId, updatedMeta);
      mirrorPageWidthToYjs(targetYdoc, nextWidth, lastLocalPageWidthRef);
      expectedDisplayedWidthRef.current = {
        documentId: resolvedDocumentId,
        ydoc: targetYdoc,
        width: nextWidth,
      };

      const isLatestWriteForDocument = () =>
        latestWriteByDocumentRef.current.get(resolvedDocumentId) === seq;

      let localWriteSkipped = false;

      const mirrorRemoteMetadata = async () => {
        await documentService.updateMetadata(resolvedDocumentId, { pageWidth: nextWidth });
      };

      const persistLocalMetadata = async () => {
        if (!isLatestWriteForDocument()) {
          localWriteSkipped = true;
          return;
        }
        await mirrorRemoteMetadata();
        if (!isLatestWriteForDocument()) {
          localWriteSkipped = true;
          return;
        }
        documentService.emitLocalDocumentsChanged();
      };

      const canQueuePendingWrite = () =>
        (isAuthenticated && !!accessToken) ||
        (!isAuthenticated &&
          (isSharedDocument || documentService.isPublicLinkDocument(resolvedDocumentId)) &&
          (accessLevelRef.current === 'EDIT' || accessLevelRef.current === 'OWNER'));

      const queuePendingSync = () => {
        if (!isLatestWriteForDocument() || !canQueuePendingWrite()) {
          return;
        }
        if (readPendingIconCoverPatch(resolvedDocumentId)) {
          return;
        }
        incrementPendingSyncEdits(resolvedDocumentId);
      };

      const queuePendingPatch = () => {
        if (!isLatestWriteForDocument() || !canQueuePendingWrite()) {
          return;
        }
        mergePendingIconCoverPatch(resolvedDocumentId, { pageWidth: nextWidth });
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
      // A queued create has no cloud row yet: persist locally so the create
      // replay carries the width, and leave the queued patch for after it.
      const hasPendingCreate =
        isAuthenticated && getPendingCloudCreate(resolvedDocumentId, userId ?? null) !== null;
      const cloudToken = route.canCloud && !hasPendingCreate ? accessToken : null;
      const patch = { pageWidth: nextWidth };
      const remoteWrite = cloudToken
        ? runDirectPageWidthWrite(resolvedDocumentId, () =>
            documentService.updateCloudIconCover(resolvedDocumentId, patch, cloudToken)
          )
        : route.canPublic
          ? runDirectPageWidthWrite(resolvedDocumentId, () =>
              documentService.updatePublicIconCover(resolvedDocumentId, patch)
            )
          : null;

      void persistMetaWrite({
        remoteWrite,
        mirrorRemote: mirrorRemoteMetadata,
        persistLocal: persistLocalMetadata,
        queuePendingSync,
        queuePendingPatch,
        onRemoteSuccess: () => {
          const queued = readPendingIconCoverPatch(resolvedDocumentId);
          if (!queued?.pageWidth) {
            return;
          }
          const queuedAt = readPendingPageWidthQueuedAt(resolvedDocumentId);
          if (queuedAt >= writeStartedAt) {
            return;
          }
          if (queuedAt === 0 && queued.pageWidth !== nextWidth) {
            return;
          }
          if (clearPendingIconCoverPatch(resolvedDocumentId, { pageWidth: queued.pageWidth })) {
            acknowledgePendingSyncEdits(resolvedDocumentId);
          }
        },
        triggerBackoff: triggerCloudMetadataBackoff,
        clearBackoff: clearCloudMetadataBackoff,
        refreshSession,
        rollback: () => {
          if (pageWidthSeqRef.current !== seq) {
            return;
          }
          if (resolvedDocumentIdRef.current !== resolvedDocumentId) {
            return;
          }
          if (ydocRef.current !== targetYdoc) {
            return;
          }
          const latestMeta = metaRef.current ?? currentMeta;
          const latestWidth = sanitizeDocumentPageWidth(latestMeta.pageWidth);
          // A remote metadata update arrived after our optimistic write;
          // reverting now would overwrite the collaborator's accepted value.
          if (latestWidth !== nextWidth) {
            const expected = expectedDisplayedWidthRef.current;
            if (
              !expected ||
              expected.documentId !== resolvedDocumentId ||
              expected.ydoc !== targetYdoc ||
              expected.width !== latestWidth
            ) {
              recordExternalPageWidth(resolvedDocumentId, targetYdoc, latestWidth);
            }
            return;
          }
          const liveYjsPageWidth = readYjsPageWidth(targetYdoc);
          if (liveYjsPageWidth !== null && liveYjsPageWidth !== nextWidth) {
            return;
          }
          const accepted = acceptedWidthRef.current;
          const rollbackWidth =
            accepted && accepted.documentId === resolvedDocumentId && accepted.ydoc === targetYdoc
              ? accepted.width
              : previousPageWidth;
          if (rollbackWidth === nextWidth) {
            return;
          }
          const revertedMeta: DocumentMeta = {
            ...latestMeta,
            pageWidth: rollbackWidth,
          };
          metaRef.current = revertedMeta;
          dispatch(
            updateMetaAction({
              pageWidth: rollbackWidth,
              updatedAt: revertedMeta.updatedAt,
            })
          );
          dispatchDocumentMetaUpdated(resolvedDocumentId, revertedMeta);
          revertPageWidthInYjs(targetYdoc, rollbackWidth, lastLocalPageWidthRef);
          expectedDisplayedWidthRef.current = {
            documentId: resolvedDocumentId,
            ydoc: targetYdoc,
            width: rollbackWidth,
          };
          lastRollbackByDocumentRef.current.set(resolvedDocumentId, {
            documentId: resolvedDocumentId,
            ydoc: targetYdoc,
            rollbackSeq: seq,
            width: rollbackWidth,
            remoteVersion: remotePageWidthVersionRef.current,
          });
        },
        logScope: 'page width update',
      })
        .then((persisted) => {
          if (!persisted || localWriteSkipped) {
            return;
          }

          // Detect a direct metaRef collaborator change that landed after the
          // write started but before the provider callback could record it.
          detectExternalPageWidthDrift(resolvedDocumentId, targetYdoc);

          if (remoteVersionAtStart !== remotePageWidthVersionRef.current) {
            return;
          }
          const accepted = acceptedWidthRef.current;
          if (
            !accepted ||
            accepted.documentId !== resolvedDocumentId ||
            accepted.ydoc !== targetYdoc ||
            seq <= accepted.acceptedSeq
          ) {
            return;
          }
          accepted.acceptedSeq = seq;
          accepted.width = nextWidth;

          // An earlier write that lands after a newer write failed and rolled
          // back must reconcile the visible/Yjs width and baseline, but never
          // overwrite a newer local optimistic write or collaborator update.
          const rollback = lastRollbackByDocumentRef.current.get(resolvedDocumentId);
          if (
            !rollback ||
            rollback.documentId !== resolvedDocumentId ||
            rollback.ydoc !== targetYdoc ||
            rollback.rollbackSeq <= seq ||
            rollback.remoteVersion !== remotePageWidthVersionRef.current ||
            pageWidthSeqRef.current !== rollback.rollbackSeq ||
            latestWriteByDocumentRef.current.get(resolvedDocumentId) !== rollback.rollbackSeq ||
            resolvedDocumentIdRef.current !== resolvedDocumentId ||
            ydocRef.current !== targetYdoc
          ) {
            return;
          }
          const currentMeta = metaRef.current;
          if (!currentMeta || sanitizeDocumentPageWidth(currentMeta.pageWidth) !== rollback.width) {
            return;
          }
          const liveYjs = readYjsPageWidth(targetYdoc);
          if (liveYjs !== null && liveYjs !== rollback.width) {
            return;
          }
          lastRollbackByDocumentRef.current.delete(resolvedDocumentId);
          if (rollback.width === nextWidth) {
            return;
          }
          const reconciledMeta: DocumentMeta = {
            ...currentMeta,
            pageWidth: nextWidth,
          };
          metaRef.current = reconciledMeta;
          dispatch(
            updateMetaAction({
              pageWidth: nextWidth,
              updatedAt: reconciledMeta.updatedAt,
            })
          );
          dispatchDocumentMetaUpdated(resolvedDocumentId, reconciledMeta);
          mirrorPageWidthToYjs(targetYdoc, nextWidth, lastLocalPageWidthRef);
          expectedDisplayedWidthRef.current = {
            documentId: resolvedDocumentId,
            ydoc: targetYdoc,
            width: nextWidth,
          };
        })
        .catch((err) => {
          console.error('Failed to finalize page width update:', err);
        });
    },
    [
      dispatch,
      resolvedDocumentId,
      resolvedDocumentIdRef,
      userId,
      isAuthenticated,
      accessToken,
      isOnline,
      isSharedDocument,
      isCloudMetadataInBackoff,
      clearCloudMetadataBackoff,
      triggerCloudMetadataBackoff,
      refreshSession,
      metaRef,
      ydocRef,
      accessLevelRef,
      lastLocalPageWidthRef,
      detectExternalPageWidthDrift,
      recordExternalPageWidth,
    ]
  );

  return { updatePageWidth, onRemotePageWidthApplied: handleRemotePageWidthApplied };
}
