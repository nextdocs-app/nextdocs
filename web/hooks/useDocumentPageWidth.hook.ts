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
import { dispatchDocumentMetaUpdated } from '@/lib/document-meta-event.util';
import {
  acknowledgePendingSyncEdits,
  clearPendingIconCoverPatch,
  incrementPendingSyncEdits,
  mergePendingIconCoverPatch,
  readPendingIconCoverPatch,
  readPendingPageWidthQueuedAt,
} from '@/lib/offline-sync.util';
import { isReadOnlyAccessLevel } from '@/lib/realtime.util';
import { getYjsStringMap } from '@/lib/yjs.util';
import type { AppDispatch } from '@/stores/store';
import { updateMeta as updateMetaAction } from '@/stores/document/document.slice';
import type { DocumentMeta, DocumentPageWidth } from '@/types/document.types';

export interface DocumentPageWidthDeps {
  dispatch: AppDispatch;
  resolvedDocumentId: string;
  resolvedDocumentIdRef: React.MutableRefObject<string>;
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

  // Monotonically advance across document switches so an in-flight failure from
  // an earlier visit (including A -> B -> A) can never roll back the new page.
  useEffect(() => {
    pageWidthSeqRef.current += 1;
  }, [resolvedDocumentId]);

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

      const previousPageWidth = sanitizeDocumentPageWidth(currentMeta.pageWidth);
      if (previousPageWidth === nextWidth) {
        return;
      }

      const seq = pageWidthSeqRef.current + 1;
      pageWidthSeqRef.current = seq;
      const targetYdoc = ydocRef.current;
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

      const mirrorRemoteMetadata = async () => {
        await documentService.updateMetadata(resolvedDocumentId, { pageWidth: nextWidth });
      };

      const persistLocalMetadata = async () => {
        await mirrorRemoteMetadata();
        documentService.emitLocalDocumentsChanged();
      };

      const queuePendingSync = () => {
        if (!isAuthenticated || !accessToken) {
          return;
        }
        if (readPendingIconCoverPatch(resolvedDocumentId)) {
          return;
        }
        incrementPendingSyncEdits(resolvedDocumentId);
      };

      const queuePendingPatch = () => {
        if (isAuthenticated && accessToken) {
          mergePendingIconCoverPatch(resolvedDocumentId, { pageWidth: nextWidth });
        }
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
      const cloudToken = route.canCloud ? accessToken : null;
      const patch = { pageWidth: nextWidth };
      const remoteWrite = cloudToken
        ? documentService.updateCloudIconCover(resolvedDocumentId, patch, cloudToken)
        : route.canPublic
          ? documentService.updatePublicIconCover(resolvedDocumentId, patch)
          : null;

      persistMetaWrite({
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
          // A remote Yjs update arrived after our optimistic write; reverting
          // now would overwrite the collaborator's accepted value.
          if (sanitizeDocumentPageWidth(latestMeta.pageWidth) !== nextWidth) {
            return;
          }
          const liveYjsPageWidth = readYjsPageWidth(targetYdoc);
          if (liveYjsPageWidth !== null && liveYjsPageWidth !== nextWidth) {
            return;
          }
          const revertedMeta: DocumentMeta = {
            ...latestMeta,
            pageWidth: previousPageWidth,
          };
          metaRef.current = revertedMeta;
          dispatch(
            updateMetaAction({
              pageWidth: previousPageWidth,
              updatedAt: revertedMeta.updatedAt,
            })
          );
          dispatchDocumentMetaUpdated(resolvedDocumentId, revertedMeta);
          revertPageWidthInYjs(targetYdoc, previousPageWidth, lastLocalPageWidthRef);
        },
        logScope: 'page width update',
      });
    },
    [
      dispatch,
      resolvedDocumentId,
      resolvedDocumentIdRef,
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
    ]
  );

  return { updatePageWidth };
}
