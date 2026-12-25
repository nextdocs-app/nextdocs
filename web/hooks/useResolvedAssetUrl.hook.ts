'use client';

import { useEffect, useRef, useState } from 'react';
import { attachmentService } from '@/services/attachment.service';
import { useNetworkStatus } from '@/hooks/useNetworkStatus.hook';
import { getAttachmentCacheIdentity } from '@/lib/attachment.util';
import { isAttachmentId, isHttpsUrl, storedAttachmentUrl } from '@/lib/document-icon.util';
import type { DocumentCover, DocumentIcon } from '@/types/document.types';

/** Anything renderable as a page image: an icon's or cover's type/value pair. */
export type ResolvableAsset =
  Pick<DocumentIcon, 'type' | 'value'> | Pick<DocumentCover, 'type' | 'value'> | null | undefined;

function isUnauthorizedAttachmentError(error: unknown): boolean {
  // Match by name instead of instanceof: some component tests mock attachment.service
  // without exporting AttachmentServiceApiError.
  return (
    error instanceof Error &&
    error.name === 'AttachmentServiceApiError' &&
    (error as { status?: unknown }).status === 401
  );
}

/**
 * Displayable URL for a page icon/cover value.
 *
 * Links are already absolute. Uploads are stored as attachment ids, so their
 * short-lived signed URL is minted on demand — and re-minted when it expires —
 * through the same cached resolver file blocks use.
 *
 * The resolved URL is kept next to the key it was minted for, so a resolution
 * that lands after the icon/cover changed is discarded instead of flashing a
 * stale image.
 */
export function useResolvedAssetUrl(
  asset: ResolvableAsset,
  accessToken: string | null
): string | null {
  const type = asset?.type ?? null;
  const rawValue = asset?.value ?? null;
  // Re-validate here instead of trusting pre-sanitized input: a hand-crafted Yjs
  // value bypasses REST validation, so a path-ish upload id or a
  // javascript:/data: link must never reach fetch or img src.
  const trimmedValue = typeof rawValue === 'string' ? rawValue.trim() : '';
  const safeUploadValue = type === 'upload' && isAttachmentId(trimmedValue) ? trimmedValue : null;
  const isUpload = safeUploadValue !== null;
  const identityKey = getAttachmentCacheIdentity(accessToken);
  const cacheKey = isUpload ? `${safeUploadValue}\n${identityKey}` : null;
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null);
  const { isOnline } = useNetworkStatus();
  // Bumped on offline→online transitions so an offline failure (which stores
  // url: null for the key — a negative cache with no TTL at this layer) is
  // re-attempted on reconnect instead of stranding the placeholder.
  const [retryGeneration, setRetryGeneration] = useState(0);
  const wasOnlineRef = useRef(isOnline);
  const accessTokenRef = useRef(accessToken);
  const unauthorizedRef = useRef<{ key: string; token: string | null } | null>(null);

  useEffect(() => {
    accessTokenRef.current = accessToken;
    // A same-user token rotation normally leaves resolved assets untouched, but
    // if the previous token failed with 401 the rotated token must retry once.
    // Clear stale 401 state when switching keys so returning later does not fire
    // an extra retry on top of the key-change fetch.
    if (unauthorizedRef.current) {
      if (unauthorizedRef.current.key !== cacheKey) {
        unauthorizedRef.current = null;
      } else if (unauthorizedRef.current.token !== accessToken) {
        unauthorizedRef.current = null;
        setRetryGeneration((prev) => prev + 1);
      }
    }
  }, [accessToken, cacheKey]);

  useEffect(() => {
    if (!wasOnlineRef.current && isOnline) {
      setRetryGeneration((prev) => prev + 1);
    }
    wasOnlineRef.current = isOnline;
  }, [isOnline]);

  useEffect(() => {
    if (!cacheKey || !safeUploadValue) {
      return;
    }
    // Don't burn a resolution attempt while offline: it can only fail, and
    // the failure would negative-cache (here and in the service) a URL that
    // would have resolved a moment later.
    if (!isOnline) {
      return;
    }

    const requestToken = accessTokenRef.current;
    if (unauthorizedRef.current?.key === cacheKey) {
      unauthorizedRef.current = null;
    }

    let cancelled = false;
    attachmentService
      .resolveAttachmentUrl(storedAttachmentUrl(safeUploadValue), requestToken)
      .then((url) => {
        if (!cancelled) {
          setResolved({ key: cacheKey, url });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.warn('Failed to resolve page image:', error);
          if (isUnauthorizedAttachmentError(error)) {
            if (accessTokenRef.current !== requestToken) {
              // A rotated token arrived while this 401 was in flight; retry now.
              setRetryGeneration((prev) => prev + 1);
            } else {
              unauthorizedRef.current = { key: cacheKey, token: requestToken };
            }
          }
          setResolved({ key: cacheKey, url: null });
        }
      });

    return () => {
      cancelled = true;
    };
    // `isOnline` drives `retryGeneration` above rather than appearing here, so
    // a reconnect re-attempts exactly once instead of firing one run per dep.
    // `accessToken` is read through `accessTokenRef` so rotating the JWT for the
    // same identity never clears or re-mints an already-resolved asset URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, safeUploadValue, retryGeneration]);

  if (type === 'link') {
    return trimmedValue && isHttpsUrl(trimmedValue) ? trimmedValue : null;
  }
  if (!cacheKey) {
    return null;
  }
  return resolved?.key === cacheKey ? resolved.url : null;
}
