'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EMPTY_SEARCH_FILTERS, serializeSearchFiltersKey } from '@/lib/search-helpers.util';
import { ApiError } from '@/services/api-client';
import {
  DEFAULT_SEARCH_LIMIT,
  searchService,
  type SearchRequestOptions,
} from '@/services/search.service';
import type { SearchFilters, SearchHit } from '@/types/search.types';

export type SearchMode = 'recent' | 'search' | 'offline' | 'guest';
export type SearchErrorKind = 'general' | 'scope-not-found';

/** A message that only applies to the query + filter combination it was produced for. */
interface RequestScopedMessage {
  key: string;
  message: string;
  kind?: SearchErrorKind;
}

const SEARCH_DEBOUNCE_MS = 180;
/** A search that never settles must not leave the skeletons up forever. */
const SEARCH_TIMEOUT_MS = 10_000;
const SCOPE_NOT_FOUND_MESSAGE =
  'One of the selected spaces or pages is no longer available. Update or clear your filters and try again.';

export interface SearchResultsState {
  hits: SearchHit[];
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  /**
   * A paging failure only. Kept apart from `errorMessage` so a failed next page cannot
   * replace results the user already has on screen.
   */
  loadMoreError: string | null;
  errorMessage: string | null;
  errorKind: SearchErrorKind | null;
  fallbackNotice: string | null;
  mode: SearchMode;
  loadMore: () => Promise<void>;
  retry: () => void;
}

function parseFilterKey(filterKey: string): {
  titleOnly: boolean;
  spaceIds: string[];
  pageIds: string[];
} {
  return JSON.parse(filterKey) as {
    titleOnly: boolean;
    spaceIds: string[];
    pageIds: string[];
  };
}

function buildSearchOptions(
  parsedFilters: { titleOnly: boolean; spaceIds: string[]; pageIds: string[] },
  offset: number,
  signal: AbortSignal
): SearchRequestOptions {
  const options: SearchRequestOptions = {
    limit: DEFAULT_SEARCH_LIMIT,
    offset,
    signal,
  };
  if (parsedFilters.titleOnly) {
    options.titleOnly = true;
  }
  if (parsedFilters.spaceIds.length > 0) {
    options.spaceIds = parsedFilters.spaceIds;
  }
  if (parsedFilters.pageIds.length > 0) {
    options.pageIds = parsedFilters.pageIds;
  }
  return options;
}

/**
 * Owns the remote search lifecycle for the quick-search dialog: debounce,
 * cancellation, pagination, and the request-scoped error/fallback messages.
 *
 * Everything the caller renders is derived from the current query and filter
 * selection, so a stale response or a message from a previous request can never
 * surface: `hits` count as current only when `resultsKey` matches, and
 * errors/fallbacks carry the key they were produced for.
 */
export function useSearchResults({
  query,
  filters = EMPTY_SEARCH_FILTERS,
  accessToken,
  isAuthenticated,
  isOnline,
}: {
  query: string;
  filters?: SearchFilters;
  accessToken: string | null;
  isAuthenticated: boolean;
  isOnline: boolean;
}): SearchResultsState {
  const trimmedQuery = query.trim();
  const filterKey = serializeSearchFiltersKey(filters);
  const parsedFilters = useMemo(() => parseFilterKey(filterKey), [filterKey]);
  const hasScope = parsedFilters.spaceIds.length > 0 || parsedFilters.pageIds.length > 0;
  const hasActiveFilters = parsedFilters.titleOnly || hasScope;
  const requestKey = `${trimmedQuery}\0${filterKey}`;
  const canUseRemoteSearch = Boolean(isAuthenticated && accessToken && isOnline);

  const [hits, setHits] = useState<SearchHit[]>([]);
  const [resultsKey, setResultsKey] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState(0);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<RequestScopedMessage | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<RequestScopedMessage | null>(null);
  const [fallback, setFallback] = useState<RequestScopedMessage | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const prevQueryRef = useRef('');

  // True from the moment a first-page request is scheduled until it settles. An
  // accessToken refresh refetches without changing the query, so `resultsAreCurrent`
  // cannot stand in for this: the refresh would be invisible and paging could race it.
  const [isFirstPagePending, setIsFirstPagePending] = useState(false);

  const fallbackNotice = fallback && fallback.key === requestKey ? fallback.message : null;

  const mode: SearchMode = !trimmedQuery
    ? 'recent'
    : !isAuthenticated || !accessToken
      ? 'guest'
      : !isOnline || fallbackNotice
        ? 'offline'
        : 'search';

  // A remote failure is only this view's problem while remote search is the mode. In the
  // offline fallback the cached matches are the answer, so an error must not hide them.
  const activeError = mode === 'search' && error && error.key === requestKey ? error : null;
  const errorMessage = activeError?.message ?? null;
  const errorKind = activeError?.kind ?? null;
  const loadMoreErrorMessage =
    loadMoreError && loadMoreError.key === requestKey ? loadMoreError.message : null;

  const resultsAreCurrent = resultsKey === requestKey;
  const isLoading =
    mode === 'search' && !errorMessage && (isFirstPagePending || !resultsAreCurrent);

  const settleWithFallback = useCallback(
    (message: string) => {
      setFallback({ key: requestKey, message });
      setHits([]);
      setResultsKey(requestKey);
      setHasMore(false);
    },
    [requestKey]
  );

  useEffect(() => {
    abortControllerRef.current?.abort();

    if (!trimmedQuery || !canUseRemoteSearch || !accessToken) {
      prevQueryRef.current = trimmedQuery;
      setIsFirstPagePending(false);
      return;
    }

    // Typing debounces so keystrokes do not flood the API, while toggling a filter
    // or retrying on the same query feels immediate.
    const debounceMs = trimmedQuery === prevQueryRef.current ? 0 : SEARCH_DEBOUNCE_MS;
    prevQueryRef.current = trimmedQuery;

    const requestId = ++requestSeqRef.current;
    setIsFirstPagePending(true);

    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      let timedOut = false;
      const timeoutTimer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, SEARCH_TIMEOUT_MS);

      const run = async () => {
        // A new request owns the list: a pending "load more" and its failure belong to the old
        // one, so neither may survive into the new result set.
        setIsLoadingMore(false);
        setLoadMoreError(null);

        try {
          const response = await searchService.search(
            accessToken,
            trimmedQuery,
            buildSearchOptions(parsedFilters, 0, controller.signal)
          );
          if (controller.signal.aborted || requestSeqRef.current !== requestId) {
            return;
          }
          // Older servers ignore unknown filter params and answer with unfiltered
          // results. Only present remote hits as filtered when the server confirms it
          // honored the filters; otherwise fall back to locally filtered titles.
          if (hasActiveFilters && response.filtersApplied !== true) {
            setError(null);
            settleWithFallback(
              'Filtered search is unavailable — showing matching titles on this device.'
            );
            return;
          }
          setHits(response.items);
          setResultsKey(requestKey);
          setHasMore(response.hasMore);
          setNextOffset(response.nextOffset);
          // A message produced for an earlier attempt at this same request must not outlive
          // its success: the fallback mode would keep the fresh hits off the screen, and a
          // stale error would leave the failure panel up over them.
          setError(null);
          setFallback(null);
        } catch (requestError) {
          if (requestSeqRef.current !== requestId) {
            return;
          }
          if (timedOut) {
            setError({
              key: requestKey,
              kind: 'general',
              message: 'Search is taking too long. Check your connection and try again.',
            });
            return;
          }
          if (controller.signal.aborted) {
            return;
          }
          if (requestError instanceof DOMException && requestError.name === 'AbortError') {
            return;
          }
          if (requestError instanceof ApiError && requestError.status === 404) {
            // Scoped searches fail closed as 404 when a selected space or page is
            // missing, trashed, or no longer readable. Falling back to local titles
            // would falsely claim search is disabled and hide the broken filter.
            if (hasScope) {
              setFallback(null);
              setError({
                key: requestKey,
                kind: 'scope-not-found',
                message: SCOPE_NOT_FOUND_MESSAGE,
              });
              return;
            }
            settleWithFallback('Full-text search is unavailable — showing matching titles.');
            return;
          }
          if (requestError instanceof TypeError) {
            settleWithFallback('Offline — showing matching titles on this device.');
            return;
          }
          setError({
            key: requestKey,
            kind: 'general',
            message:
              requestError instanceof Error
                ? requestError.message
                : 'Unable to search documents right now.',
          });
        } finally {
          window.clearTimeout(timeoutTimer);
          // A newer request owns the flag; only the request still holding the sequence may
          // report that the first page settled.
          if (requestSeqRef.current === requestId) {
            setIsFirstPagePending(false);
          }
        }
      };

      void run();
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      abortControllerRef.current?.abort();
    };
  }, [
    trimmedQuery,
    requestKey,
    parsedFilters,
    hasScope,
    hasActiveFilters,
    canUseRemoteSearch,
    accessToken,
    retryNonce,
    settleWithFallback,
  ]);

  const loadMore = useCallback(async () => {
    if (
      !accessToken ||
      !canUseRemoteSearch ||
      !trimmedQuery ||
      !hasMore ||
      isLoading ||
      isFirstPagePending ||
      isLoadingMore ||
      !resultsAreCurrent
    ) {
      return;
    }

    const requestId = requestSeqRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    let timedOut = false;
    const timeoutTimer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SEARCH_TIMEOUT_MS);
    setIsLoadingMore(true);

    try {
      const response = await searchService.search(
        accessToken,
        trimmedQuery,
        buildSearchOptions(parsedFilters, nextOffset, controller.signal)
      );
      if (controller.signal.aborted || requestSeqRef.current !== requestId) {
        return;
      }
      if (hasActiveFilters && response.filtersApplied !== true) {
        setLoadMoreError({
          key: requestKey,
          message: 'This server cannot filter search results yet.',
        });
        return;
      }
      setHits((previous) => {
        const seen = new Set(previous.map((item) => item.documentId));
        const appended = response.items.filter((item) => !seen.has(item.documentId));
        return [...previous, ...appended];
      });
      setHasMore(response.hasMore);
      setNextOffset(response.nextOffset);
      setLoadMoreError(null);
    } catch (requestError) {
      // Checked before the abort below: the timeout aborts the same controller, and a
      // silent return would leave the paging control waiting forever.
      if (timedOut) {
        setLoadMoreError({
          key: requestKey,
          message: 'Loading more results is taking too long. Try again.',
        });
        return;
      }
      if (controller.signal.aborted || requestSeqRef.current !== requestId) {
        return;
      }
      if (requestError instanceof DOMException && requestError.name === 'AbortError') {
        return;
      }
      // A failed next page is not a failed search: report it where the paging control is
      // and keep the results the user already has.
      setLoadMoreError({
        key: requestKey,
        message:
          hasScope && requestError instanceof ApiError && requestError.status === 404
            ? SCOPE_NOT_FOUND_MESSAGE
            : requestError instanceof Error
              ? requestError.message
              : 'Unable to load more search results.',
      });
    } finally {
      // Always settle: an aborted or timed-out page has no other owner to clear the flag.
      window.clearTimeout(timeoutTimer);
      setIsLoadingMore(false);
    }
  }, [
    accessToken,
    canUseRemoteSearch,
    trimmedQuery,
    requestKey,
    parsedFilters,
    hasScope,
    hasActiveFilters,
    hasMore,
    isLoading,
    isFirstPagePending,
    isLoadingMore,
    resultsAreCurrent,
    nextOffset,
  ]);

  const retry = useCallback(() => {
    setError(null);
    setLoadMoreError(null);
    setRetryNonce((value) => value + 1);
  }, []);

  return {
    // Another query or filter selection's rows are not this request's results: rendering
    // them would show stale hits under the new criteria, so return empty until settled.
    hits: resultsAreCurrent ? hits : [],
    hasMore: resultsAreCurrent ? hasMore : false,
    isLoading,
    isLoadingMore,
    loadMoreError: loadMoreErrorMessage,
    errorMessage,
    errorKind,
    fallbackNotice,
    mode,
    loadMore,
    retry,
  };
}
