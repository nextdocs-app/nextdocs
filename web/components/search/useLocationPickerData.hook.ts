'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { segmentsToPlainText } from '@/lib/search-helpers.util';
import { searchService } from '@/services/search.service';
import { spaceApiService } from '@/services/space.service';
import type { SearchPageFilter, SearchSpaceFilter } from '@/types/search.types';

const PICKER_SEARCH_DEBOUNCE_MS = 180;
const PICKER_PAGE_LIMIT = 10;

export interface SearchPageCandidate extends SearchPageFilter {
  pathLabel?: string;
}

interface SpacesState {
  token: string;
  items: SearchSpaceFilter[];
}

interface SpacesFailure {
  token: string;
  attempt: number;
}

interface PageSearchState {
  token: string;
  query: string;
  items: SearchPageCandidate[];
  failed: boolean;
}

export interface LocationPickerData {
  spaces: SearchSpaceFilter[] | null;
  isLoadingSpaces: boolean;
  spacesError: boolean;
  retrySpaces: () => void;
  remotePages: SearchPageCandidate[];
  isLoadingPages: boolean;
  pagesUsingCache: boolean;
  resetPageSearch: () => void;
}

/**
 * Loads readable active spaces and runs debounced title-only remote page search
 * for `SearchLocationPicker`. Loading and fallback flags are derived from the
 * settled result metadata so effects never need synchronous `setState` calls.
 */
export function useLocationPickerData({
  isOpen,
  trimmedQuery,
  accessToken,
  isOnline,
}: {
  isOpen: boolean;
  trimmedQuery: string;
  accessToken: string | null;
  isOnline: boolean;
}): LocationPickerData {
  const [spacesState, setSpacesState] = useState<SpacesState | null>(null);
  const [spacesFailure, setSpacesFailure] = useState<SpacesFailure | null>(null);
  const [spacesRetryNonce, setSpacesRetryNonce] = useState(0);
  const [pageState, setPageState] = useState<PageSearchState | null>(null);

  const pageAbortRef = useRef<AbortController | null>(null);
  const pageSeqRef = useRef(0);

  const spacesLoadedForToken = Boolean(accessToken && spacesState?.token === accessToken);
  const spacesError = Boolean(
    accessToken &&
    spacesFailure &&
    spacesFailure.token === accessToken &&
    spacesFailure.attempt === spacesRetryNonce
  );
  const isLoadingSpaces = Boolean(
    isOpen && accessToken && isOnline && !spacesLoadedForToken && !spacesError
  );

  // Lazily load readable active spaces when the picker opens. Workspace admins receive
  // spaces they cannot read content from (`myAccessLevel === null`), and the search API
  // fails closed as 404 for those, so exclude them here.
  useEffect(() => {
    if (!isOpen || !accessToken || !isOnline || spacesLoadedForToken || spacesError) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    const attempt = spacesRetryNonce;

    spaceApiService
      .list(accessToken, { signal: controller.signal })
      .then((items) => {
        if (cancelled) {
          return;
        }
        const readable: SearchSpaceFilter[] = items
          .filter((space) => space.myAccessLevel != null)
          .map((space) => ({
            id: space.id,
            name: space.name,
            icon: space.icon ?? null,
          }));
        setSpacesState({ token: accessToken, items: readable });
        setSpacesFailure(null);
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setSpacesFailure({ token: accessToken, attempt });
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOpen, accessToken, isOnline, spacesLoadedForToken, spacesError, spacesRetryNonce]);

  const canSearchRemotePages = Boolean(isOpen && trimmedQuery && accessToken && isOnline);
  const matchesCurrentPageSearch = Boolean(
    canSearchRemotePages && pageState?.token === accessToken && pageState.query === trimmedQuery
  );
  const isLoadingPages = canSearchRemotePages && !matchesCurrentPageSearch;
  const pagesUsingCache = Boolean(
    isOpen &&
    trimmedQuery &&
    (!accessToken || !isOnline || (matchesCurrentPageSearch && pageState?.failed))
  );
  const remotePages =
    matchesCurrentPageSearch && pageState && !pageState.failed ? pageState.items : [];

  // Live title-only page search inside the picker so deeply nested or unloaded pages
  // are selectable; falls back to cached pages when offline or if remote search fails.
  useEffect(() => {
    pageAbortRef.current?.abort();

    if (!canSearchRemotePages || !accessToken) {
      return;
    }

    const requestId = ++pageSeqRef.current;

    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      pageAbortRef.current = controller;

      searchService
        .search(accessToken, trimmedQuery, {
          titleOnly: true,
          limit: PICKER_PAGE_LIMIT,
          signal: controller.signal,
        })
        .then((response) => {
          if (controller.signal.aborted || pageSeqRef.current !== requestId) {
            return;
          }
          const nextPages: SearchPageCandidate[] = response.items.map((hit) => {
            const pathParts: string[] = [];
            if (hit.space) {
              pathParts.push(hit.space.name);
            }
            for (const crumb of hit.breadcrumb) {
              pathParts.push(crumb.title || 'Untitled');
            }
            return {
              id: hit.documentId,
              title: segmentsToPlainText(hit.title) || 'Untitled',
              icon: hit.icon,
              pathLabel: pathParts.length > 0 ? pathParts.join(' / ') : undefined,
            };
          });
          setPageState({
            token: accessToken,
            query: trimmedQuery,
            items: nextPages,
            failed: false,
          });
        })
        .catch((error) => {
          if (controller.signal.aborted || pageSeqRef.current !== requestId) {
            return;
          }
          if (error instanceof DOMException && error.name === 'AbortError') {
            return;
          }
          setPageState({
            token: accessToken,
            query: trimmedQuery,
            items: [],
            failed: true,
          });
        });
    }, PICKER_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      pageAbortRef.current?.abort();
    };
  }, [canSearchRemotePages, trimmedQuery, accessToken]);

  const retrySpaces = useCallback(() => {
    setSpacesRetryNonce((n) => n + 1);
  }, []);

  const resetPageSearch = useCallback(() => {
    setPageState(null);
  }, []);

  return {
    spaces: spacesState?.items ?? null,
    isLoadingSpaces,
    spacesError,
    retrySpaces,
    remotePages,
    isLoadingPages,
    pagesUsingCache,
    resetPageSearch,
  };
}
