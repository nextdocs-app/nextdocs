'use client';

import { useCallback } from 'react';
import type * as Y from '@y/y';
import { documentService, iconCoverPatch } from '@/services/document.service';
import {
  sanitizeDocumentCover,
  sanitizeDocumentIcon,
  toCoverRequestPayload,
  toIconRequestPayload,
  type CoverRequestPayload,
  type IconRequestPayload,
} from '@/lib/document-icon.util';
import {
  determineMetaWriteRoute,
  mirrorIconCoverToYjs,
  persistMetaWrite,
  revertIconCoverInYjs,
} from '@/lib/document-meta-sync.util';
import { runDirectMetaWrite } from '@/lib/document-meta-write-queue.util';
import { dispatchDocumentMetaUpdated } from '@/lib/document-meta-event.util';
import {
  acknowledgePendingSyncEdits,
  clearPendingIconCoverPatch,
  incrementPendingSyncEdits,
  mergePendingIconCoverPatch,
  readPendingIconCoverPatch,
  type PendingIconCoverPatch,
} from '@/lib/offline-sync.util';
import { isReadOnlyAccessLevel } from '@/lib/realtime.util';
import type { AppDispatch } from '@/stores/store';
import { updateMeta as updateMetaAction } from '@/stores/document/document.slice';
import type { DocumentAccessLevel } from '@/services/document.service';
import type { DocumentMeta } from '@/types/document.types';

export interface DocumentIconCoverDeps {
  dispatch: AppDispatch;
  resolvedDocumentId: string;
  isAuthenticated: boolean;
  accessToken: string | null;
  isOnline: boolean;
  isSharedDocument: boolean;
  isCloudMetadataInBackoff: () => boolean;
  clearCloudMetadataBackoff: () => void;
  triggerCloudMetadataBackoff: () => void;
  /** Silent re-auth when a write hits an expired access token. */
  refreshSession: () => void;
  metaRef: React.MutableRefObject<DocumentMeta | null>;
  ydocRef: React.MutableRefObject<Y.Doc | null>;
  accessLevelRef: React.MutableRefObject<DocumentAccessLevel | null>;
  updateMetaSeqRef: React.MutableRefObject<number>;
  lastLocalIconRef: React.MutableRefObject<string | null | undefined>;
  lastLocalCoverRef: React.MutableRefObject<string | null | undefined>;
}

/**
 * Page icon/cover writes for the open document.
 *
 * Extracted from `useDocument` so the 9-concept hook delegates the whole
 * icon/cover pipeline. Persists through the shared `persistMetaWrite`
 * dispatcher — the same one `updateMeta` uses — so the title and icon/cover
 * pipelines cannot drift on backoff/fallback/rollback behavior.
 */
export function useDocumentIconCover(deps: DocumentIconCoverDeps) {
  const {
    dispatch,
    resolvedDocumentId,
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
    updateMetaSeqRef,
    lastLocalIconRef,
    lastLocalCoverRef,
  } = deps;

  /**
   * Writes the page icon/cover. Shares `updateMeta`'s shape — optimistic
   * dispatch, fan-out to the sidebar/breadcrumbs, durable write, rollback on
   * failure — but goes through the icon/cover endpoints, which need an explicit
   * null payload to clear a value (an absent one means "leave unchanged").
   */
  const commitIconCover = useCallback(
    (
      apply: (meta: DocumentMeta) => DocumentMeta,
      buildPatch: () => { icon?: IconRequestPayload; cover?: CoverRequestPayload }
    ) => {
      const currentMeta = metaRef.current;
      if (!currentMeta) {
        console.warn('Cannot update page icon/cover: meta is null');
        return;
      }

      if (isReadOnlyAccessLevel(accessLevelRef.current)) {
        console.warn('Cannot update page icon/cover: document is read-only');
        return;
      }

      // Shares the title's write sequence so a stale failure can never roll
      // back a newer page-metadata write.
      const seq = updateMetaSeqRef.current + 1;
      updateMetaSeqRef.current = seq;

      const previousIcon = currentMeta.icon;
      const previousCover = currentMeta.cover;
      const previousUpdatedAt = currentMeta.updatedAt;
      const appliedMeta = apply(currentMeta);

      // Sanitize once before fan-out: picker output mirrors into Yjs before REST
      // validates, so unsanitized values would reach peers and local render.
      // Changed-but-invalid values are dropped (the update is ignored) rather
      // than clearing a good value or mirroring garbage; unchanged stale values
      // that no longer validate are cleared.
      const sanitizedIcon = appliedMeta.icon ? sanitizeDocumentIcon(appliedMeta.icon) : undefined;
      const sanitizedCover = appliedMeta.cover
        ? sanitizeDocumentCover(appliedMeta.cover)
        : undefined;
      const iconChanged =
        JSON.stringify(appliedMeta.icon ?? null) !== JSON.stringify(previousIcon ?? null);
      const coverChanged =
        JSON.stringify(appliedMeta.cover ?? null) !== JSON.stringify(previousCover ?? null);
      if (iconChanged && appliedMeta.icon !== undefined && sanitizedIcon === undefined) {
        console.warn('Ignoring invalid page icon update: sanitization rejected the value.');
        return;
      }
      if (coverChanged && appliedMeta.cover !== undefined && sanitizedCover === undefined) {
        console.warn('Ignoring invalid page cover update: sanitization rejected the value.');
        return;
      }
      const updatedMeta: DocumentMeta = {
        ...appliedMeta,
        icon: sanitizedIcon,
        cover: sanitizedCover,
      };
      // Previous JSON for a full undo: the optimistic mirror already reached
      // peers, so a server rejection must restore Yjs as well as Redux.
      // Re-sanitized so a stale pre-validation payload never rebroadcasts
      // garbage (the observer would ignore it, but peers should not see the
      // transaction at all).
      const prevIcon = previousIcon ? (sanitizeDocumentIcon(previousIcon) ?? null) : null;
      const prevCover = previousCover ? (sanitizeDocumentCover(previousCover) ?? null) : null;
      const prevIconJson = prevIcon ? JSON.stringify(prevIcon) : null;
      const prevCoverJson = prevCover ? JSON.stringify(prevCover) : null;

      dispatch(
        updateMetaAction({
          icon: updatedMeta.icon,
          cover: updatedMeta.cover,
          updatedAt: updatedMeta.updatedAt,
        })
      );
      dispatchDocumentMetaUpdated(resolvedDocumentId, updatedMeta);

      // Mirror icon/cover into the shared Yjs map for instant cross-client
      // sync, parallel to the title mirror in updateMeta. The map observer
      // ignores this echo, and remote applies never write back, so no loop
      // is possible. REST below remains the durable persist.
      mirrorIconCoverToYjs(
        ydocRef.current,
        updatedMeta.icon ? JSON.stringify(updatedMeta.icon) : null,
        updatedMeta.cover ? JSON.stringify(updatedMeta.cover) : null,
        lastLocalIconRef,
        lastLocalCoverRef
      );

      const persistLocalMetadata = async () => {
        await documentService.updateMetadata(resolvedDocumentId, {
          icon: updatedMeta.icon,
          cover: updatedMeta.cover,
        });
        documentService.emitLocalDocumentsChanged();
      };

      const queuePendingSync = () => {
        if (!isAuthenticated || !accessToken) {
          return;
        }
        // One queued patch is replayed and receipted once, however many icon or
        // cover edits merge into it. Counting each edit would leave stale markers.
        if (readPendingIconCoverPatch(resolvedDocumentId)) {
          return;
        }
        incrementPendingSyncEdits(resolvedDocumentId);
      };

      // The counter alone cannot replay a clear: a cleared icon is absent from the
      // queued meta, and the API reads an absent icon as "leave unchanged". The
      // explicit patch travels with it so the reconnect can send the same
      // `{ type: null }` payload the online path sends.
      const queuePendingPatch = () => {
        if (isAuthenticated && accessToken) {
          mergePendingIconCoverPatch(resolvedDocumentId, patch);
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

      // Rebuild the PATCH from the sanitized meta so Yjs, Redux, IndexedDB, and
      // REST all carry the same safe values (the closure over picker output may
      // hold unsanitized values). Single builder: `iconCoverPatch` owns the
      // null-vs-absent shape, so this never drifts from it.
      const rawPatch = buildPatch();
      const patch = iconCoverPatch({
        ...('icon' in rawPatch ? { icon: updatedMeta.icon ?? null } : {}),
        ...('cover' in rawPatch ? { cover: updatedMeta.cover ?? null } : {}),
      });
      // Snapshot the queued patch before the direct PATCH starts so a later
      // success can tell the older queued copy apart from a newer edit merged
      // while this request was in flight.
      const queuedPatchAtStart = readPendingIconCoverPatch(resolvedDocumentId);
      // Reconcile inside the serialized direct write, before releasing the
      // replay barrier: a replay waiting for active direct writes to drain must
      // see a stale field already cleared instead of replaying the older value.
      const reconcileStaleQueuedFields = () => {
        const queuedNow = readPendingIconCoverPatch(resolvedDocumentId);
        if (!queuedNow) {
          return;
        }
        const staleFields: PendingIconCoverPatch = {};
        if (
          'icon' in patch &&
          queuedNow.icon !== undefined &&
          queuedPatchAtStart?.icon !== undefined &&
          JSON.stringify(queuedNow.icon) === JSON.stringify(queuedPatchAtStart.icon)
        ) {
          staleFields.icon = queuedNow.icon;
        }
        if (
          'cover' in patch &&
          queuedNow.cover !== undefined &&
          queuedPatchAtStart?.cover !== undefined &&
          JSON.stringify(queuedNow.cover) === JSON.stringify(queuedPatchAtStart.cover)
        ) {
          staleFields.cover = queuedNow.cover;
        }
        if (staleFields.icon === undefined && staleFields.cover === undefined) {
          return;
        }
        if (clearPendingIconCoverPatch(resolvedDocumentId, staleFields)) {
          acknowledgePendingSyncEdits(resolvedDocumentId);
        }
      };
      const remoteWrite = cloudToken
        ? runDirectMetaWrite(resolvedDocumentId, async () => {
            await documentService.updateCloudIconCover(resolvedDocumentId, patch, cloudToken);
            reconcileStaleQueuedFields();
          })
        : route.canPublic
          ? runDirectMetaWrite(resolvedDocumentId, async () => {
              await documentService.updatePublicIconCover(resolvedDocumentId, patch);
              reconcileStaleQueuedFields();
            })
          : null;

      persistMetaWrite({
        remoteWrite,
        mirrorRemote: persistLocalMetadata,
        persistLocal: persistLocalMetadata,
        queuePendingSync,
        queuePendingPatch,
        triggerBackoff: triggerCloudMetadataBackoff,
        clearBackoff: clearCloudMetadataBackoff,
        refreshSession,
        rollback: () => {
          if (updateMetaSeqRef.current === seq) {
            const rollbackValues: Partial<DocumentMeta> = {};
            if (iconChanged) {
              rollbackValues.icon = previousIcon;
            }
            if (coverChanged) {
              rollbackValues.cover = previousCover;
            }
            const revertedMeta: DocumentMeta = {
              ...(metaRef.current ?? currentMeta),
              ...rollbackValues,
              updatedAt: previousUpdatedAt,
            };
            metaRef.current = revertedMeta;
            // Spread alone omits absent keys, which would leave an optimistic
            // add in place; pass changed icon/cover explicitly so rolling back
            // an add clears it (explicit undefined) rather than keeping it.
            dispatch(
              updateMetaAction({
                ...rollbackValues,
                updatedAt: previousUpdatedAt,
              })
            );
            // Local trees/breadcrumbs only listen to the fan-out event, so
            // they need it too — otherwise the local sidebar keeps the
            // rejected icon even though the header was fixed.
            dispatchDocumentMetaUpdated(resolvedDocumentId, revertedMeta);
            // Undo everywhere, not just locally: the optimistic Yjs mirror
            // already broadcast the rejected value to collaborators.
            revertIconCoverInYjs(
              ydocRef.current,
              iconChanged ? prevIconJson : undefined,
              coverChanged ? prevCoverJson : undefined,
              lastLocalIconRef,
              lastLocalCoverRef
            );
          }
        },
        logScope: 'page icon/cover update',
      });
    },
    [
      dispatch,
      resolvedDocumentId,
      isAuthenticated,
      accessToken,
      isOnline,
      isCloudMetadataInBackoff,
      clearCloudMetadataBackoff,
      triggerCloudMetadataBackoff,
      refreshSession,
      isSharedDocument,
      metaRef,
      ydocRef,
      accessLevelRef,
      updateMetaSeqRef,
      lastLocalIconRef,
      lastLocalCoverRef,
    ]
  );

  const updateIcon = useCallback(
    (icon: DocumentMeta['icon'] | null) => {
      commitIconCover(
        (current) => ({
          ...current,
          icon: icon ?? undefined,
          updatedAt: new Date().toISOString(),
        }),
        () => ({ icon: toIconRequestPayload(icon ?? null) })
      );
    },
    [commitIconCover]
  );

  const updateCover = useCallback(
    (cover: DocumentMeta['cover'] | null) => {
      commitIconCover(
        (current) => ({
          ...current,
          cover: cover ?? undefined,
          updatedAt: new Date().toISOString(),
        }),
        () => ({ cover: toCoverRequestPayload(cover ?? null) })
      );
    },
    [commitIconCover]
  );

  return { commitIconCover, updateIcon, updateCover };
}
