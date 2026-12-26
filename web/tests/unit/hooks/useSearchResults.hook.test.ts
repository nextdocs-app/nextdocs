import { act, renderHook, waitFor } from '@testing-library/react';
import { useSearchResults } from '../../../hooks/useSearchResults.hook';
import { EMPTY_SEARCH_FILTERS } from '../../../lib/search-helpers.util';
import { ApiError } from '../../../services/api-client';
import { searchService } from '../../../services/search.service';
import type { SearchFilters } from '../../../types/search.types';

jest.mock('../../../services/search.service', () => ({
  DEFAULT_SEARCH_LIMIT: 20,
  MAX_SEARCH_QUERY_LENGTH: 200,
  MAX_SEARCH_SCOPE_FILTERS: 20,
  searchService: {
    search: jest.fn(),
  },
}));

const hit = (documentId: string) => ({
  documentId,
  title: [{ text: documentId, match: false }],
  snippet: [],
  breadcrumb: [],
  space: null,
  icon: null,
  updatedAt: null,
});

function setup(
  query: string,
  accessToken: string | null = 'token-1',
  filters: SearchFilters = EMPTY_SEARCH_FILTERS
) {
  return renderHook(
    ({
      currentQuery,
      token,
      currentFilters,
    }: {
      currentQuery: string;
      token: string | null;
      currentFilters: SearchFilters;
    }) =>
      useSearchResults({
        query: currentQuery,
        filters: currentFilters,
        accessToken: token,
        isAuthenticated: token !== null,
        isOnline: true,
      }),
    { initialProps: { currentQuery: query, token: accessToken, currentFilters: filters } }
  );
}

describe('useSearchResults', () => {
  beforeEach(() => {
    // reset, not clear: a leftover one-shot response from the previous test would answer
    // the next test's first request.
    jest.resetAllMocks();
  });

  it('hides results that belong to a previous query until the new one settles', async () => {
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'a',
        items: [hit('a-1')],
        hasMore: false,
        nextOffset: 1,
      })
      .mockReturnValueOnce(new Promise(() => {}));

    const { result, rerender } = setup('a');
    await waitFor(() => expect(result.current.hits).toHaveLength(1));

    rerender({ currentQuery: 'ab', token: 'token-1', currentFilters: EMPTY_SEARCH_FILTERS });

    expect(result.current.hits).toEqual([]);
    expect(result.current.hasMore).toBe(false);
  });

  it('clears an earlier fallback when the same query later succeeds', async () => {
    (searchService.search as jest.Mock)
      .mockRejectedValueOnce(new ApiError('Not Found', 404))
      .mockResolvedValueOnce({
        query: 'docs',
        items: [hit('docs-1')],
        hasMore: false,
        nextOffset: 1,
      });

    const { result } = setup('docs');

    await waitFor(() => expect(result.current.mode).toBe('offline'));
    expect(result.current.fallbackNotice).toMatch(/unavailable/i);

    act(() => result.current.retry());

    // The retry proves server search works again: the old fallback must not keep the
    // fresh hits behind the offline view.
    await waitFor(() => expect(result.current.mode).toBe('search'));
    expect(result.current.hits).toEqual([hit('docs-1')]);
    expect(result.current.fallbackNotice).toBeNull();
  });

  it('keeps the offline fallback visible when a retry fails again', async () => {
    (searchService.search as jest.Mock)
      .mockRejectedValueOnce(new ApiError('Not Found', 404))
      .mockRejectedValueOnce(new ApiError('Server Error', 500));

    const { result } = setup('docs');
    await waitFor(() => expect(result.current.mode).toBe('offline'));

    act(() => result.current.retry());

    await waitFor(() => expect(searchService.search).toHaveBeenCalledTimes(2));
    // The fallback is still the answer, so its cached matches must not be hidden by an
    // error that only the remote mode owns.
    expect(result.current.mode).toBe('offline');
    expect(result.current.fallbackNotice).toMatch(/unavailable/i);
    expect(result.current.errorMessage).toBeNull();
  });

  it('holds pagination while a token refresh reloads the first page', async () => {
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'sync',
        items: [hit('sync-1')],
        hasMore: true,
        nextOffset: 1,
      })
      .mockReturnValueOnce(new Promise(() => {}));

    const { result, rerender } = setup('sync');
    await waitFor(() => expect(result.current.hits).toHaveLength(1));
    expect(result.current.isLoading).toBe(false);

    rerender({ currentQuery: 'sync', token: 'token-2', currentFilters: EMPTY_SEARCH_FILTERS });

    // The query still matches its results, but the refresh owns the list: paging must wait
    // for it instead of racing it with a second request at the old offset.
    await waitFor(() => expect(result.current.isLoading).toBe(true));
    await act(async () => {
      await result.current.loadMore();
    });

    // The refresh is the only request that runs, and it starts at offset 0. A paging call
    // that raced it would be the second call, at the old offset.
    await waitFor(() => expect(searchService.search).toHaveBeenCalledTimes(2));
    expect((searchService.search as jest.Mock).mock.calls[1][2]).toMatchObject({ offset: 0 });
    expect(result.current.isLoadingMore).toBe(false);
  });

  it('fails a load-more that never settles and allows another attempt', async () => {
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'sync',
        items: [hit('sync-1')],
        hasMore: true,
        nextOffset: 1,
      })
      .mockImplementationOnce(
        (_token: string, _query: string, options: { signal?: AbortSignal }): Promise<never> =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })
      );

    const { result } = setup('sync');
    await waitFor(() => expect(result.current.hits).toHaveLength(1));

    jest.useFakeTimers();
    try {
      let pending: Promise<void> = Promise.resolve();
      await act(async () => {
        pending = result.current.loadMore();
      });
      expect(result.current.isLoadingMore).toBe(true);

      await act(async () => {
        jest.advanceTimersByTime(10_000);
        await Promise.resolve();
      });
      await pending;

      expect(result.current.isLoadingMore).toBe(false);
      expect(result.current.loadMoreError).toMatch(/taking too long/i);
      // The rows above the paging control survive the failed page.
      expect(result.current.hits).toHaveLength(1);

      (searchService.search as jest.Mock).mockResolvedValueOnce({
        query: 'sync',
        items: [hit('sync-2')],
        hasMore: false,
        nextOffset: 2,
      });
      await act(async () => {
        await result.current.loadMore();
      });

      // The timeout must release the flag, or the paging control could never retry.
      expect(result.current.hits).toHaveLength(2);
      expect(result.current.loadMoreError).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('drops previous hits immediately when filters change and sends updated filter options', async () => {
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'roadmap',
        items: [hit('body-hit')],
        hasMore: false,
        nextOffset: 1,
      })
      .mockReturnValueOnce(new Promise(() => {}));

    const { result, rerender } = setup('roadmap');
    await waitFor(() => expect(result.current.hits).toEqual([hit('body-hit')]));

    const nextFilters: SearchFilters = {
      titleOnly: true,
      spaces: [{ id: 'space-1', name: 'Product', icon: null }],
      pages: [{ id: 'page-1', title: 'Specs', icon: null }],
    };
    rerender({ currentQuery: 'roadmap', token: 'token-1', currentFilters: nextFilters });

    expect(result.current.hits).toEqual([]);
    expect(result.current.isLoading).toBe(true);

    await waitFor(() =>
      expect(searchService.search).toHaveBeenLastCalledWith('token-1', 'roadmap', {
        limit: 20,
        offset: 0,
        titleOnly: true,
        spaceIds: ['space-1'],
        pageIds: ['page-1'],
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('reports a scoped 404 as an unavailable filter target instead of offline fallback', async () => {
    (searchService.search as jest.Mock).mockRejectedValueOnce(new ApiError('Not Found', 404));

    const scopedFilters: SearchFilters = {
      titleOnly: false,
      spaces: [{ id: 'space-gone', name: 'Deleted Space', icon: null }],
      pages: [],
    };
    const { result } = setup('roadmap', 'token-1', scopedFilters);

    await waitFor(() => expect(result.current.errorKind).toBe('scope-not-found'));
    expect(result.current.mode).toBe('search');
    expect(result.current.fallbackNotice).toBeNull();
    expect(result.current.errorMessage).toMatch(/selected spaces or pages is no longer available/i);
  });

  it('clears an earlier fallback when the same scoped request returns 404', async () => {
    (searchService.search as jest.Mock)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiError('Not Found', 404));

    const scopedFilters: SearchFilters = {
      titleOnly: false,
      spaces: [{ id: 'space-gone', name: 'Deleted Space', icon: null }],
      pages: [],
    };
    const { result } = setup('roadmap', 'token-1', scopedFilters);

    await waitFor(() => expect(result.current.mode).toBe('offline'));
    expect(result.current.fallbackNotice).toMatch(/offline/i);

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.errorKind).toBe('scope-not-found'));
    expect(result.current.mode).toBe('search');
    expect(result.current.fallbackNotice).toBeNull();
    expect(result.current.errorMessage).toMatch(/selected spaces or pages is no longer available/i);
  });

  it('does not present unfiltered hits from an older server as a scoped result', async () => {
    (searchService.search as jest.Mock).mockResolvedValueOnce({
      query: 'roadmap',
      items: [hit('unfiltered-hit')],
      hasMore: false,
      nextOffset: 1,
    });

    const scopedFilters: SearchFilters = {
      titleOnly: false,
      spaces: [{ id: 'space-1', name: 'Product', icon: null }],
      pages: [],
    };
    const { result } = setup('roadmap', 'token-1', scopedFilters);

    await waitFor(() => expect(result.current.mode).toBe('offline'));
    expect(result.current.fallbackNotice).toMatch(/Filtered search is unavailable/i);
    expect(result.current.hits).toEqual([]);
    expect(result.current.errorMessage).toBeNull();
  });

  it('keeps loaded rows when loadMore hits a scoped 404', async () => {
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'roadmap',
        items: [hit('hit-1')],
        hasMore: true,
        nextOffset: 1,
        filtersApplied: true,
      })
      .mockRejectedValueOnce(new ApiError('Not Found', 404));

    const scopedFilters: SearchFilters = {
      titleOnly: false,
      spaces: [{ id: 'space-1', name: 'Product', icon: null }],
      pages: [],
    };
    const { result } = setup('roadmap', 'token-1', scopedFilters);
    await waitFor(() => expect(result.current.hits).toEqual([hit('hit-1')]));

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.hits).toEqual([hit('hit-1')]);
    expect(result.current.loadMoreError).toMatch(
      /selected spaces or pages is no longer available/i
    );
  });

  it('reports an older server on loadMore instead of appending unfiltered hits', async () => {
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'roadmap',
        items: [hit('hit-1')],
        hasMore: true,
        nextOffset: 1,
        filtersApplied: true,
      })
      .mockResolvedValueOnce({
        query: 'roadmap',
        items: [hit('unfiltered-hit')],
        hasMore: false,
        nextOffset: 2,
      });

    const scopedFilters: SearchFilters = {
      titleOnly: false,
      spaces: [{ id: 'space-1', name: 'Product', icon: null }],
      pages: [],
    };
    const { result } = setup('roadmap', 'token-1', scopedFilters);
    await waitFor(() => expect(result.current.hits).toEqual([hit('hit-1')]));

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.hits).toEqual([hit('hit-1')]);
    expect(result.current.loadMoreError).toMatch(/cannot filter search results/i);
  });

  it('debounces query edits by 180ms while dispatching filter toggles immediately', async () => {
    jest.useFakeTimers();
    try {
      (searchService.search as jest.Mock).mockResolvedValue({
        query: 'roadmap',
        items: [],
        hasMore: false,
        nextOffset: 0,
        filtersApplied: true,
      });

      const { rerender } = setup('roadmap');
      expect(searchService.search).not.toHaveBeenCalled();

      await act(async () => {
        jest.advanceTimersByTime(179);
      });
      expect(searchService.search).not.toHaveBeenCalled();

      await act(async () => {
        jest.advanceTimersByTime(1);
        await Promise.resolve();
      });
      expect(searchService.search).toHaveBeenCalledTimes(1);

      rerender({
        currentQuery: 'roadmap',
        token: 'token-1',
        currentFilters: { ...EMPTY_SEARCH_FILTERS, titleOnly: true },
      });
      await act(async () => {
        jest.advanceTimersByTime(0);
        await Promise.resolve();
      });
      expect(searchService.search).toHaveBeenCalledTimes(2);
      expect(searchService.search).toHaveBeenLastCalledWith('token-1', 'roadmap', {
        limit: 20,
        offset: 0,
        titleOnly: true,
        signal: expect.any(AbortSignal),
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
