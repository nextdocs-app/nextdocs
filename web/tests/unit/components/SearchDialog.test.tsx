import {
  act,
  fireEvent,
  render as baseRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { useRouter } from 'next/navigation';
import { SearchDialog } from '../../../components/search/SearchDialog';
import { useAuth } from '../../../hooks/useAuth.hook';
import { useNetworkStatus } from '../../../hooks/useNetworkStatus.hook';
import { ApiError } from '../../../services/api-client';
import { documentService } from '../../../services/document.service';
import { searchService } from '../../../services/search.service';
import { spaceApiService } from '../../../services/space.service';
import authReducer from '../../../stores/auth/auth.slice';
import documentReducer from '../../../stores/document/document.slice';
import documentListReducer from '../../../stores/documentList/documentList.slice';
import sharedTreeReducer from '../../../stores/sharedTree/sharedTree.slice';
import sidebarReducer from '../../../stores/sidebar/sidebar.slice';
import sidebarTreeReducer from '../../../stores/sidebarTree/sidebarTree.slice';
import spaceTreeReducer from '../../../stores/spaceTree/spaceTree.slice';
import uiReducer from '../../../stores/ui/ui.slice';
import type {
  LocalDocumentEntry,
  SharedDocumentEntry,
} from '../../../stores/documentList/documentList.types';
import type { Space } from '../../../types/space.types';

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(),
}));
jest.mock('../../../hooks/useAuth.hook', () => ({
  useAuth: jest.fn(),
}));
jest.mock('../../../hooks/useNetworkStatus.hook', () => ({
  useNetworkStatus: jest.fn(),
}));
jest.mock('../../../services/search.service', () => ({
  MAX_SEARCH_QUERY_LENGTH: 200,
  DEFAULT_SEARCH_LIMIT: 20,
  MAX_SEARCH_SCOPE_FILTERS: 20,
  searchService: {
    search: jest.fn(),
  },
}));
jest.mock('../../../services/space.service', () => ({
  spaceApiService: {
    list: jest.fn(),
  },
}));

const mockPush = jest.fn();

function createTestStore(
  preloadedDocuments: LocalDocumentEntry[] = [
    {
      id: 'recent-1',
      parentId: null,
      accessLevel: 'OWNER',
      meta: {
        title: 'Quarterly Planning',
        createdAt: '2026-10-01T10:00:00Z',
        updatedAt: '2026-10-10T10:00:00Z',
      },
    },
    {
      id: 'recent-2',
      parentId: null,
      accessLevel: 'OWNER',
      meta: {
        title: 'Design System',
        createdAt: '2026-10-01T10:00:00Z',
        updatedAt: '2026-10-09T10:00:00Z',
      },
    },
  ],
  preloadedSharedDocuments: SharedDocumentEntry[] = [],
  preloadedLocalAllDocs: LocalDocumentEntry[] = [],
  currentDocument?: { id: string; title: string; deletedAt?: string }
) {
  const docListInit = documentListReducer(undefined, { type: '@@init' });
  const docInit = documentReducer(undefined, { type: '@@init' });
  const uiInit = uiReducer(undefined, { type: '@@init' });
  return configureStore({
    reducer: {
      auth: authReducer,
      document: documentReducer,
      documentList: documentListReducer,
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      ui: {
        ...uiInit,
        isSearchDialogOpen: true,
      },
      document: currentDocument
        ? {
            ...docInit,
            currentDocumentId: currentDocument.id,
            meta: {
              title: currentDocument.title,
              createdAt: '2026-10-01T10:00:00Z',
              updatedAt: '2026-10-10T10:00:00Z',
              deletedAt: currentDocument.deletedAt,
            },
          }
        : docInit,
      documentList: {
        ...docListInit,
        documents: preloadedDocuments,
        sharedWithMeDocuments: preloadedSharedDocuments,
        localAllDocs: preloadedLocalAllDocs,
      },
    },
  });
}

function renderDialog(store = createTestStore()) {
  const renderTree = () => (
    <Provider store={store}>
      <SearchDialog />
    </Provider>
  );
  const utils = baseRender(renderTree());
  return { ...utils, store, rerenderDialog: () => utils.rerender(renderTree()) };
}

describe('SearchDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    (useRouter as jest.Mock).mockReturnValue({ push: mockPush });
    (useAuth as jest.Mock).mockReturnValue({
      user: { id: 'user-1', displayName: 'Alice', email: 'alice@example.com' },
      isAuthenticated: true,
      accessToken: 'token-1',
    });
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: true });
    (spaceApiService.list as jest.Mock).mockResolvedValue([]);
    jest.spyOn(documentService, 'getDocumentBreadcrumbs').mockResolvedValue([]);

    HTMLDialogElement.prototype.showModal = jest.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.close = jest.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });
  });

  it('shows recent documents when the query is empty and navigates on click', async () => {
    const user = userEvent.setup();
    const { store } = renderDialog();

    expect(screen.getByText('Recent documents')).toBeInTheDocument();
    expect(screen.getByRole('listbox', { name: 'Recent documents' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Quarterly Planning/i })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Design System/i })).toBeInTheDocument();

    await user.click(screen.getByRole('option', { name: /Quarterly Planning/i }));

    expect(mockPush).toHaveBeenCalledWith('/doc/recent-1');
    expect(store.getState().ui.isSearchDialogOpen).toBe(false);
  });

  it('searches from the first character and retains title and body highlights', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'a',
      hasMore: false,
      nextOffset: 1,
      items: [
        {
          documentId: 'hit-search',
          title: [
            { text: 'Project ', match: false },
            { text: 'Alpha', match: true },
          ],
          snippet: [
            { text: 'Launch ', match: false },
            { text: 'alpha', match: true },
            { text: ' checklist', match: false },
          ],
          breadcrumb: [{ id: 'parent-1', title: 'Initiatives' }],
          space: { id: 'space-1', name: 'Product' },
          icon: { type: 'emoji', value: '📄' },
          updatedAt: '2026-10-12T10:00:00Z',
        },
      ],
    });

    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });

    await user.type(input, 'a');

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'a', {
        limit: 20,
        offset: 0,
        signal: expect.any(AbortSignal),
      });
    });
    // No minimum-length gate: the first character is already a real query.
    expect(searchService.search).toHaveBeenCalledTimes(1);

    expect(await screen.findByText('Best matches')).toBeInTheDocument();
    expect(await screen.findByRole('listbox', { name: 'Best matches' })).toBeInTheDocument();
    expect(screen.getByText('Product')).toBeInTheDocument();
    expect(screen.getByText('Initiatives')).toBeInTheDocument();
    const marks = document.querySelectorAll('mark.nd-search-mark');
    expect(Array.from(marks).map((el) => el.textContent)).toEqual(['Alpha', 'alpha']);
  });

  it('resolves the path of recent documents whose ancestors are not loaded', async () => {
    jest.spyOn(documentService, 'getDocumentBreadcrumbs').mockResolvedValue([
      { id: 'parent-1', title: 'Team Notes' },
      { id: 'nested-1', title: 'Nested Doc' },
    ]);
    const store = createTestStore([
      {
        id: 'nested-1',
        parentId: 'parent-1',
        meta: {
          title: 'Nested Doc',
          createdAt: '2026-10-01T10:00:00Z',
          updatedAt: '2026-10-10T10:00:00Z',
        },
      },
    ]);
    renderDialog(store);

    expect(await screen.findByText('Team Notes')).toBeInTheDocument();
    const option = screen.getByRole('option', { name: /Nested Doc/i });
    expect(within(option).queryByText('Private')).not.toBeInTheDocument();
  });

  it('marks only the caller’s own private roots as Private', () => {
    const store = createTestStore(undefined, [
      {
        id: 'shared-1',
        relationship: 'collaborator',
        parentId: 'unreadable-parent',
        meta: {
          title: 'Shared Page',
          createdAt: '2026-10-01T10:00:00Z',
          updatedAt: '2026-10-11T10:00:00Z',
        },
      },
    ]);
    renderDialog(store);

    const sharedOption = screen.getByRole('option', { name: /Shared Page/i });
    expect(within(sharedOption).queryByText('Private')).not.toBeInTheDocument();

    const privateOption = screen.getByRole('option', { name: /Quarterly Planning/i });
    expect(within(privateOption).getByText('Private')).toBeInTheDocument();
  });

  it('does not mark a cached document whose location and ownership are unknown as Private', () => {
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: false });
    const store = createTestStore(
      [],
      [],
      [
        {
          id: 'cached-private',
          meta: {
            title: 'Cached Page',
            createdAt: '2026-10-01T10:00:00Z',
            updatedAt: '2026-10-10T10:00:00Z',
          },
        },
      ]
    );
    renderDialog(store);

    fireEvent.change(screen.getByRole('combobox', { name: /Search documents and content/i }), {
      target: { value: 'Cached' },
    });

    // Offline search reads localAllDocs, which stores neither a parent link nor an access
    // level. A missing parent is unknown, not root-level, so the cache cannot prove the
    // page is private and the label must stay off.
    const option = screen.getByRole('option', { name: /Cached Page/i });
    expect(within(option).queryByText('Private')).not.toBeInTheDocument();
  });

  it('stops loading when remote search becomes unavailable mid-query', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock).mockReturnValue(new Promise(() => {}));
    const { rerenderDialog } = renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });

    await user.type(input, 'kk');

    // Connectivity drops after the request was scheduled: no response will ever
    // arrive, so the skeletons have to give way to the local fallback.
    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: false });
    rerenderDialog();

    expect(await screen.findByText('No results for “kk”')).toBeInTheDocument();
    expect(document.querySelectorAll('.animate-pulse')).toHaveLength(0);
  });

  it('fails a search that never settles instead of loading forever', async () => {
    jest.useFakeTimers();
    try {
      (searchService.search as jest.Mock).mockImplementation(
        (_token: string, _query: string, options: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })
      );
      renderDialog();
      const input = screen.getByRole('combobox', { name: /Search documents and content/i });
      fireEvent.change(input, { target: { value: 'kk' } });

      await act(async () => {
        jest.advanceTimersByTime(200);
      });
      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });

      expect(screen.getByText('Search failed')).toBeInTheDocument();
      expect(screen.getByText(/taking too long/i)).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('supports keyboard ArrowDown/ArrowUp/Enter navigation and guards IME Enter', async () => {
    const user = userEvent.setup();
    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });

    // IME composition Enter must not navigate
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(mockPush).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(mockPush).not.toHaveBeenCalled();

    // Move selection to second recent item and open it
    await user.keyboard('{ArrowDown}{Enter}');
    expect(mockPush).toHaveBeenCalledWith('/doc/recent-2');
  });

  it('does not select retained results hidden by a refresh error', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'sync',
        hasMore: false,
        nextOffset: 1,
        items: [
          {
            documentId: 'hit-1',
            title: [{ text: 'Sync One', match: true }],
            snippet: [],
            breadcrumb: [],
            space: null,
            icon: null,
            updatedAt: null,
          },
        ],
      })
      .mockRejectedValueOnce(new ApiError('Internal Server Error', 500));
    const { rerenderDialog, store } = renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, 'sync');
    expect(await screen.findByText('Sync One')).toBeInTheDocument();

    (useAuth as jest.Mock).mockReturnValue({
      user: { id: 'user-1' },
      isAuthenticated: true,
      accessToken: 'refreshed-token',
    });
    rerenderDialog();
    expect(await screen.findByText('Search failed')).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-activedescendant');

    await user.keyboard('{Enter}');
    expect(mockPush).not.toHaveBeenCalled();
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);
  });

  it.each(['a', 'sync'])('loads additional paginated results for "%s"', async (query) => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query,
        hasMore: true,
        nextOffset: 1,
        items: [
          {
            documentId: 'hit-1',
            title: [{ text: 'Sync One', match: true }],
            snippet: [],
            breadcrumb: [],
            space: null,
            icon: null,
            updatedAt: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        query,
        hasMore: false,
        nextOffset: 2,
        items: [
          {
            documentId: 'hit-2',
            title: [{ text: 'Sync Two', match: true }],
            snippet: [],
            breadcrumb: [],
            space: null,
            icon: null,
            updatedAt: null,
          },
        ],
      });

    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, query);

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more results/i });
    await user.click(loadMoreBtn);

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', query, {
        limit: 20,
        offset: 1,
        signal: expect.any(AbortSignal),
      });
    });
    expect(await screen.findByText('Sync Two')).toBeInTheDocument();
  });

  it('keeps the loaded page when loading the next one fails', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock)
      .mockResolvedValueOnce({
        query: 'sync',
        hasMore: true,
        nextOffset: 1,
        items: [
          {
            documentId: 'hit-1',
            title: [{ text: 'Sync One', match: true }],
            snippet: [],
            breadcrumb: [],
            space: null,
            icon: null,
            updatedAt: null,
          },
        ],
      })
      .mockRejectedValueOnce(new ApiError('Gateway Timeout', 504));

    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, 'sync');
    await user.click(await screen.findByRole('button', { name: /Load more results/i }));

    // A failed next page is a paging error, not a failed search: the rows the user already
    // has stay on screen, and the paging button remains the retry.
    expect(await screen.findByText('Gateway Timeout')).toBeInTheDocument();
    expect(screen.getByText('Sync One')).toBeInTheDocument();
    expect(screen.queryByText('Search failed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Load more results/i })).toBeEnabled();
  });

  it('falls back to local title matches when server search is disabled (404) or offline', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock).mockRejectedValue(new ApiError('Not Found', 404));

    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, 'Planning');

    expect(
      await screen.findByText(/Full-text search is unavailable — showing matching titles/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Quarterly Planning/i })).toBeInTheDocument();
  });

  it('shows retry UI on unexpected API errors and closes cleanly via Close button', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock)
      .mockRejectedValueOnce(new ApiError('Internal Server Error', 500))
      .mockResolvedValueOnce({
        query: 'err',
        hasMore: false,
        nextOffset: 0,
        items: [],
      });

    const { store } = renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, 'err');

    expect(await screen.findByText('Search failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/i }));

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/No results for “err”/i)).toBeInTheDocument();

    await act(async () => {
      await user.click(screen.getByRole('button', { name: /Close search/i }));
    });
    expect(store.getState().ui.isSearchDialogOpen).toBe(false);
  });

  it('keeps the newest results when an older request settles last', async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: unknown) => void;
    const firstResponse = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    (searchService.search as jest.Mock).mockReturnValueOnce(firstResponse).mockResolvedValueOnce({
      query: 'ab',
      hasMore: false,
      nextOffset: 1,
      items: [
        {
          documentId: 'hit-new',
          title: [{ text: 'Newer result', match: false }],
          snippet: [],
          breadcrumb: [],
          space: null,
          icon: null,
          updatedAt: null,
        },
      ],
    });

    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });

    await user.type(input, 'a');
    await waitFor(() => expect(searchService.search).toHaveBeenCalledTimes(1));
    await user.type(input, 'b');
    await waitFor(() => expect(searchService.search).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Newer result')).toBeInTheDocument();

    // The first query answers only now. Whatever settles last must not decide
    // what the list shows: the second query owns the results.
    await act(async () => {
      resolveFirst({
        query: 'a',
        hasMore: false,
        nextOffset: 1,
        items: [
          {
            documentId: 'hit-old',
            title: [{ text: 'Stale result', match: false }],
            snippet: [],
            breadcrumb: [],
            space: null,
            icon: null,
            updatedAt: null,
          },
        ],
      });
    });

    expect(screen.queryByText('Stale result')).not.toBeInTheDocument();
    expect(screen.getByText('Newer result')).toBeInTheDocument();
  });

  it('toggles Title only filter and sends titleOnly to searchService', async () => {
    const user = userEvent.setup();
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'roadmap',
      hasMore: false,
      nextOffset: 0,
      filtersApplied: true,
      items: [],
    });

    renderDialog();
    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    const titleToggle = screen.getByRole('button', { name: /Title only/i });

    expect(titleToggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(titleToggle);
    expect(titleToggle).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveAttribute('placeholder', 'Search document titles...');

    await user.type(input, 'roadmap');

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'roadmap', {
        limit: 20,
        offset: 0,
        titleOnly: true,
        signal: expect.any(AbortSignal),
      });
    });

    expect(await screen.findByText(/No results for “roadmap”/i)).toBeInTheDocument();
    expect(screen.getByText(/broaden your filters/i)).toBeInTheDocument();

    // Clearing from the empty state resets filters and restores focus to the input.
    await user.click(screen.getByRole('button', { name: /Clear filters/i }));
    expect(titleToggle).toHaveAttribute('aria-pressed', 'false');
    expect(input).toHaveFocus();
  });

  it('loads only readable spaces, supports multi-select location chips, and escapes picker without closing dialog', async () => {
    const user = userEvent.setup();
    const mockSpaces: Space[] = [
      {
        id: 'space-eng',
        name: 'Engineering',
        icon: null,
        accessMode: 'CUSTOM',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'EDIT',
        canAdminister: false,
        memberCount: 5,
        pageCount: 12,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'space-admin-only',
        name: 'Executive Secrets',
        icon: null,
        accessMode: 'CUSTOM',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: null,
        canAdminister: true,
        memberCount: 2,
        pageCount: 4,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    (spaceApiService.list as jest.Mock).mockResolvedValue(mockSpaces);
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'spec',
      hasMore: false,
      nextOffset: 1,
      filtersApplied: true,
      items: [
        {
          documentId: 'hit-1',
          title: [{ text: 'API Spec', match: true }],
          snippet: [],
          breadcrumb: [],
          space: { id: 'space-eng', name: 'Engineering' },
          icon: null,
          updatedAt: null,
        },
      ],
    });

    const store = createTestStore(undefined, [], [], {
      id: 'recent-1',
      title: 'Quarterly Planning',
    });
    renderDialog(store);

    await user.click(screen.getByRole('button', { name: /^Location/ }));

    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    const locationInput = within(picker).getByRole('searchbox', {
      name: /Filter spaces or pages/i,
    });
    expect(locationInput).toHaveFocus();
    expect(await within(picker).findByRole('button', { name: 'Engineering' })).toBeInTheDocument();
    // Workspace admin spaces without content membership must never be offered.
    expect(
      within(picker).queryByRole('button', { name: 'Executive Secrets' })
    ).not.toBeInTheDocument();
    expect(within(picker).getByText('Current')).toBeInTheDocument();

    await user.click(within(picker).getByRole('button', { name: 'Engineering' }));
    await user.click(within(picker).getByRole('button', { name: /Quarterly Planning/i }));

    // The old picker footer is gone; selections live as pills on the Location control.
    expect(within(picker).queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    expect(within(picker).queryByText(/Includes sub-pages/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Engineering filter' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove Quarterly Planning filter' })
    ).toBeInTheDocument();
    expect(locationInput).toHaveAttribute('placeholder', 'Add more…');

    // Pressing Escape inside the picker's search input must still close only the popover.
    await user.type(locationInput, 'eng');
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);

    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, 'spec');

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'spec', {
        limit: 20,
        offset: 0,
        spaceIds: ['space-eng'],
        pageIds: ['recent-1'],
        signal: expect.any(AbortSignal),
      });
    });

    // Remove one pill from the Location control and verify focus returns to its trigger.
    const locationTrigger = screen.getByRole('button', { name: /^Location:/ });
    await user.click(screen.getByRole('button', { name: 'Remove Engineering filter' }));
    expect(locationTrigger).toHaveFocus();
    expect(
      screen.queryByRole('button', { name: 'Remove Engineering filter' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove Quarterly Planning filter' })
    ).toBeInTheDocument();
  });

  it('uses remote title-only lookup when filtering pages inside the location picker', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([]);
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'deep',
      hasMore: false,
      nextOffset: 1,
      filtersApplied: true,
      items: [
        {
          documentId: 'deep-doc',
          title: [{ text: 'Deep Nested Page', match: true }],
          snippet: [],
          breadcrumb: [{ id: 'parent-1', title: 'Handbook' }],
          space: { id: 'space-1', name: 'Product' },
          icon: null,
          updatedAt: null,
        },
      ],
    });

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));

    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    const locationInput = within(picker).getByRole('searchbox', {
      name: /Filter spaces or pages/i,
    });
    await user.type(locationInput, 'deep');

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'deep', {
        titleOnly: true,
        limit: 10,
        signal: expect.any(AbortSignal),
      });
    });

    const pageOption = await within(picker).findByRole('button', { name: /Deep Nested Page/i });
    expect(within(pageOption).getByText('Product / Handbook')).toBeInTheDocument();
    await user.click(pageOption);
    expect(
      screen.getByRole('button', { name: 'Remove Deep Nested Page filter' })
    ).toBeInTheDocument();
    expect(locationInput).toHaveAttribute('placeholder', 'Add more…');
  });

  it('omits the Current page badge when the active page is not identity-known', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([]);
    const store = createTestStore(undefined, [], [], {
      id: 'link-only-doc',
      title: 'Shared via link',
    });

    renderDialog(store);
    await user.click(screen.getByRole('button', { name: /^Location/ }));

    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    expect(within(picker).queryByText('Shared via link')).not.toBeInTheDocument();
    expect(within(picker).queryByText('Current')).not.toBeInTheDocument();
  });

  it('enforces the 20-location cap across spaces and pages combined', async () => {
    const user = userEvent.setup();
    const manySpaces: Space[] = Array.from({ length: 21 }, (_, index) => ({
      id: `space-${index + 1}`,
      name: `Space ${index + 1}`,
      icon: null,
      accessMode: 'PUBLIC',
      everyoneAccessLevel: 'VIEW',
      myAccessLevel: 'VIEW',
      canAdminister: false,
      memberCount: 1,
      pageCount: 1,
      archivedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }));
    (spaceApiService.list as jest.Mock).mockResolvedValue(manySpaces);

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });

    for (let index = 1; index <= 20; index += 1) {
      await user.click(await within(picker).findByRole('button', { name: `Space ${index}` }));
    }

    expect(within(picker).getByText('Limit reached (20 / 20)')).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Space 21' })).toBeDisabled();
    expect(within(picker).getByRole('button', { name: 'Space 1' })).toBeEnabled();
  });

  it('reveals overflow location pills in a hover popover below the +N badge', async () => {
    const user = userEvent.setup();
    const mockSpaces: Space[] = ['One', 'Two', 'Three'].map((name, index) => ({
      id: `space-${index + 1}`,
      name: `Space ${name}`,
      icon: null,
      accessMode: 'PUBLIC',
      everyoneAccessLevel: 'VIEW',
      myAccessLevel: 'VIEW',
      canAdminister: false,
      memberCount: 1,
      pageCount: 1,
      archivedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }));
    (spaceApiService.list as jest.Mock).mockResolvedValue(mockSpaces);

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    for (const name of ['Space One', 'Space Two', 'Space Three']) {
      await user.click(await within(picker).findByRole('button', { name }));
    }
    await user.keyboard('{Escape}');

    const overflowBadge = screen.getByRole('button', {
      name: 'Show 1 more selected location',
    });
    expect(overflowBadge).toHaveTextContent('+1');
    expect(
      screen.queryByRole('button', { name: 'Remove Space Three filter' })
    ).not.toBeInTheDocument();

    await user.hover(overflowBadge);

    const morePopover = await screen.findByRole('dialog', {
      name: 'More selected locations',
    });
    expect(morePopover).toHaveClass('pointer-events-auto');
    expect(within(morePopover).getByText('Space Three')).toBeInTheDocument();
    expect(
      within(morePopover).getByRole('button', { name: 'Remove Space Three filter' })
    ).toBeInTheDocument();

    await user.click(
      within(morePopover).getByRole('button', { name: 'Remove Space Three filter' })
    );
    expect(
      screen.queryByRole('dialog', { name: 'More selected locations' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Show 1 more selected location' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^Location: Space One, Space Two$/ })
    ).toBeInTheDocument();
  });

  it('keeps the overflow popover pinned after clicking +N until clicking outside or toggling +N', async () => {
    const user = userEvent.setup();
    const mockSpaces: Space[] = ['One', 'Two', 'Three'].map((name, index) => ({
      id: `space-${index + 1}`,
      name: `Space ${name}`,
      icon: null,
      accessMode: 'PUBLIC',
      everyoneAccessLevel: 'VIEW',
      myAccessLevel: 'VIEW',
      canAdminister: false,
      memberCount: 1,
      pageCount: 1,
      archivedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }));
    (spaceApiService.list as jest.Mock).mockResolvedValue(mockSpaces);

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    for (const name of ['Space One', 'Space Two', 'Space Three']) {
      await user.click(await within(picker).findByRole('button', { name }));
    }
    await user.keyboard('{Escape}');

    const overflowBadge = screen.getByRole('button', {
      name: 'Show 1 more selected location',
    });

    // Hover opens unpinned: moving into the popover keeps it open, leaving both closes it.
    await user.hover(overflowBadge);
    const hoveredPopover = await screen.findByRole('dialog', {
      name: 'More selected locations',
    });
    await user.unhover(overflowBadge);
    await user.hover(hoveredPopover);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.getByRole('dialog', { name: 'More selected locations' })).toBeInTheDocument();

    await user.unhover(hoveredPopover);
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'More selected locations' })
      ).not.toBeInTheDocument()
    );

    // Hovering then clicking +N pins it open even after moving away and blurring.
    await user.hover(overflowBadge);
    await screen.findByRole('dialog', { name: 'More selected locations' });
    await user.click(overflowBadge);
    await user.unhover(overflowBadge);
    fireEvent.blur(overflowBadge);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.getByRole('dialog', { name: 'More selected locations' })).toBeInTheDocument();

    // Pressing Escape dismisses the pinned popover without closing the search dialog.
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'More selected locations' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Search documents' })).toBeInTheDocument();

    // Moving focus between badge and unpinned popover keeps it open; blurring outside closes it.
    await user.hover(overflowBadge);
    const refocusPopover = await screen.findByRole('dialog', {
      name: 'More selected locations',
    });
    const removeThree = within(refocusPopover).getByRole('button', {
      name: 'Remove Space Three filter',
    });
    fireEvent.blur(overflowBadge, { relatedTarget: removeThree });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.getByRole('dialog', { name: 'More selected locations' })).toBeInTheDocument();
    fireEvent.blur(refocusPopover, { relatedTarget: screen.getByRole('combobox') });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'More selected locations' })
      ).not.toBeInTheDocument()
    );

    // Clicking outside closes a pinned popover.
    await user.click(overflowBadge);
    expect(
      await screen.findByRole('dialog', { name: 'More selected locations' })
    ).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole('combobox'));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'More selected locations' })
      ).not.toBeInTheDocument()
    );

    // Clicking +N pins it again, and clicking +N a second time toggles it closed.
    await user.click(overflowBadge);
    expect(
      await screen.findByRole('dialog', { name: 'More selected locations' })
    ).toBeInTheDocument();
    await user.click(overflowBadge);
    expect(
      screen.queryByRole('dialog', { name: 'More selected locations' })
    ).not.toBeInTheDocument();
  });

  it('shows Filter target unavailable with Clear filters when a scoped search returns 404', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([
      {
        id: 'space-stale',
        name: 'Stale Space',
        icon: null,
        accessMode: 'CUSTOM',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'VIEW',
        canAdminister: false,
        memberCount: 1,
        pageCount: 1,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    (searchService.search as jest.Mock).mockRejectedValueOnce(new ApiError('Not Found', 404));

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    await user.click(await within(picker).findByRole('button', { name: 'Stale Space' }));
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();

    const input = screen.getByRole('combobox', { name: /Search documents and content/i });
    await user.type(input, 'notes');

    expect(await screen.findByText('Filter target unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/Full-text search is unavailable/i)).not.toBeInTheDocument();

    (searchService.search as jest.Mock).mockResolvedValueOnce({
      query: 'notes',
      hasMore: false,
      nextOffset: 0,
      items: [],
    });
    await user.click(screen.getByRole('button', { name: /Clear filters/i }));

    await waitFor(() => {
      expect(searchService.search).toHaveBeenLastCalledWith('token-1', 'notes', {
        limit: 20,
        offset: 0,
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('hides the filter bar for guest users', () => {
    (useAuth as jest.Mock).mockReturnValue({
      user: null,
      isAuthenticated: false,
      accessToken: null,
    });

    renderDialog();
    expect(screen.queryByRole('group', { name: /Search filters/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Title only/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Location/ })).not.toBeInTheDocument();
  });

  it('offers Retry when loading spaces fails inside the location picker', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock)
      .mockRejectedValueOnce(new ApiError('Server Error', 500))
      .mockResolvedValueOnce([
        {
          id: 'space-recovered',
          name: 'Product',
          icon: null,
          accessMode: 'PUBLIC',
          everyoneAccessLevel: 'VIEW',
          myAccessLevel: 'VIEW',
          canAdminister: false,
          memberCount: 2,
          pageCount: 3,
          archivedAt: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ]);

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });

    expect(await within(picker).findByText('Could not load spaces.')).toBeInTheDocument();
    await user.click(within(picker).getByRole('button', { name: 'Retry' }));
    expect(await within(picker).findByRole('button', { name: 'Product' })).toBeInTheDocument();
  });

  it('omits the Current page badge when the active page is trashed before list refresh', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([]);
    const store = createTestStore(undefined, [], [], {
      id: 'recent-1',
      title: 'Quarterly Planning',
      deletedAt: '2026-10-12T00:00:00Z',
    });

    renderDialog(store);
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });

    expect(within(picker).queryByRole('group', { name: 'Current page' })).not.toBeInTheDocument();
    expect(within(picker).queryByText('Current')).not.toBeInTheDocument();
  });

  it('enforces the 20-location cap across mixed spaces and pages', async () => {
    const user = userEvent.setup();
    const nineteenSpaces: Space[] = Array.from({ length: 19 }, (_, index) => ({
      id: `space-${index + 1}`,
      name: `Space ${index + 1}`,
      icon: null,
      accessMode: 'PUBLIC',
      everyoneAccessLevel: 'VIEW',
      myAccessLevel: 'VIEW',
      canAdminister: false,
      memberCount: 1,
      pageCount: 1,
      archivedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }));
    (spaceApiService.list as jest.Mock).mockResolvedValue(nineteenSpaces);
    const store = createTestStore(
      [
        {
          id: 'page-1',
          parentId: null,
          accessLevel: 'OWNER',
          meta: {
            title: 'Page One',
            createdAt: '2026-10-01T10:00:00Z',
            updatedAt: '2026-10-10T10:00:00Z',
          },
        },
        {
          id: 'page-2',
          parentId: null,
          accessLevel: 'OWNER',
          meta: {
            title: 'Page Two',
            createdAt: '2026-10-01T10:00:00Z',
            updatedAt: '2026-10-09T10:00:00Z',
          },
        },
      ],
      [],
      [],
      { id: 'page-1', title: 'Page One' }
    );

    renderDialog(store);
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });

    for (let index = 1; index <= 19; index += 1) {
      await user.click(await within(picker).findByRole('button', { name: `Space ${index}` }));
    }
    await user.click(within(picker).getByRole('button', { name: /Page One/i }));

    expect(within(picker).getByText('Limit reached (20 / 20)')).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: /Page Two/i })).toBeDisabled();
    expect(within(picker).getByRole('button', { name: /Page One/i })).toBeEnabled();
  });

  it('omits the Pages heading when a filter query matches spaces but zero pages', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([
      {
        id: 'space-eng',
        name: 'Engineering',
        icon: null,
        accessMode: 'PUBLIC',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'EDIT',
        canAdminister: false,
        memberCount: 5,
        pageCount: 12,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'eng',
      hasMore: false,
      nextOffset: 0,
      filtersApplied: true,
      items: [],
    });

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    await user.type(
      within(picker).getByRole('searchbox', { name: /Filter spaces or pages/i }),
      'eng'
    );

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'eng', {
        titleOnly: true,
        limit: 10,
        signal: expect.any(AbortSignal),
      });
    });

    expect(within(picker).getByRole('button', { name: 'Engineering' })).toBeInTheDocument();
    expect(within(picker).queryByRole('heading', { name: 'Pages' })).not.toBeInTheDocument();
  });

  it('keeps loaded spaces visible when a refresh fails after a token change', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock)
      .mockResolvedValueOnce([
        {
          id: 'space-eng',
          name: 'Engineering',
          icon: null,
          accessMode: 'PUBLIC',
          everyoneAccessLevel: 'VIEW',
          myAccessLevel: 'EDIT',
          canAdminister: false,
          memberCount: 5,
          pageCount: 12,
          archivedAt: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ])
      .mockRejectedValueOnce(new ApiError('Server Error', 500));

    const store = createTestStore();
    const { rerender } = renderDialog(store);
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    expect(await within(picker).findByRole('button', { name: 'Engineering' })).toBeInTheDocument();

    (useAuth as jest.Mock).mockReturnValue({
      user: { id: 'user-1', email: 'alice@nextdocs.test', displayName: 'Alice' },
      isAuthenticated: true,
      accessToken: 'token-2',
    });
    rerender(
      <Provider store={store}>
        <SearchDialog />
      </Provider>
    );

    expect(await within(picker).findByText('Could not refresh spaces.')).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Engineering' })).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('keeps the dialog open when clicking outside with either popover open and keeps overflow open until the last item is removed', async () => {
    const user = userEvent.setup();
    const mockSpaces: Space[] = ['One', 'Two', 'Three', 'Four'].map((name, index) => ({
      id: `space-${index + 1}`,
      name: `Space ${name}`,
      icon: null,
      accessMode: 'PUBLIC',
      everyoneAccessLevel: 'VIEW',
      myAccessLevel: 'VIEW',
      canAdminister: false,
      memberCount: 1,
      pageCount: 1,
      archivedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }));
    (spaceApiService.list as jest.Mock).mockResolvedValue(mockSpaces);

    const store = createTestStore();
    renderDialog(store);
    const dialog = screen.getByRole('dialog', { name: 'Search documents' });
    jest.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 500,
      bottom: 400,
      width: 500,
      height: 400,
      toJSON: () => ({}),
    });

    await user.click(screen.getByRole('button', { name: /^Location/ }));
    await screen.findByRole('dialog', { name: /Filter by space or page/i });

    // Outside click while location popover is open dismisses only the popover.
    fireEvent.pointerDown(dialog, { clientX: 600, clientY: 10 });
    fireEvent.pointerUp(dialog, { clientX: 600, clientY: 10 });
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const reopened = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    for (const name of ['Space One', 'Space Two', 'Space Three', 'Space Four']) {
      await user.click(await within(reopened).findByRole('button', { name }));
    }
    await user.keyboard('{Escape}');

    const overflowBadge = screen.getByRole('button', {
      name: 'Show 2 more selected locations',
    });
    await user.hover(overflowBadge);
    const morePopover = await screen.findByRole('dialog', {
      name: 'More selected locations',
    });
    expect(morePopover).toHaveAttribute('data-search-popover');

    // Clicking inside the overflow popover even when its coordinates lie outside the
    // dialog rect must keep the dialog open.
    const removeFour = within(morePopover).getByRole('button', {
      name: 'Remove Space Four filter',
    });
    fireEvent.pointerDown(removeFour, { clientX: 700, clientY: 450 });
    fireEvent.pointerUp(removeFour, { clientX: 700, clientY: 450 });
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);

    // Outside click while overflow popover is open leaves the dialog open too.
    fireEvent.pointerDown(dialog, { clientX: 600, clientY: 10 });
    fireEvent.pointerUp(dialog, { clientX: 600, clientY: 10 });
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);

    // Reopen overflow and remove one of two items: popover stays open for the second removal.
    await user.click(overflowBadge);
    const activeMore = await screen.findByRole('dialog', {
      name: 'More selected locations',
    });
    await user.click(within(activeMore).getByRole('button', { name: 'Remove Space Four filter' }));
    expect(screen.getByRole('dialog', { name: 'More selected locations' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show 1 more selected location' })).toBeVisible();

    await user.click(
      within(screen.getByRole('dialog', { name: 'More selected locations' })).getByRole('button', {
        name: 'Remove Space Three filter',
      })
    );
    expect(
      screen.queryByRole('dialog', { name: 'More selected locations' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Location: Space One, Space Two$/ })).toHaveFocus();
  });

  it('syncs open state with native popover toggle events when showPopover is available', async () => {
    const origShow = (HTMLElement.prototype as { showPopover?: () => void }).showPopover;
    const origHide = (HTMLElement.prototype as { hidePopover?: () => void }).hidePopover;
    const openSet = new WeakSet<Element>();
    const origMatches = HTMLElement.prototype.matches;

    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      value: jest.fn(function (this: HTMLElement) {
        openSet.add(this);
      }),
    });
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      value: jest.fn(function (this: HTMLElement) {
        openSet.delete(this);
      }),
    });
    const matchesSpy = jest.spyOn(HTMLElement.prototype, 'matches').mockImplementation(function (
      this: HTMLElement,
      selector: string
    ) {
      if (selector === ':popover-open') {
        return openSet.has(this);
      }
      return origMatches.call(this, selector);
    });

    try {
      const mockSpaces: Space[] = ['One', 'Two', 'Three'].map((name, index) => ({
        id: `space-${index + 1}`,
        name: `Space ${name}`,
        icon: null,
        accessMode: 'PUBLIC',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'VIEW',
        canAdminister: false,
        memberCount: 1,
        pageCount: 1,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }));
      (spaceApiService.list as jest.Mock).mockResolvedValue(mockSpaces);
      renderDialog();
      const trigger = screen.getByRole('button', { name: /^Location/ });
      const popover = document.getElementById(trigger.getAttribute('aria-controls') || '');
      expect(popover).toHaveAttribute('popover', 'auto');

      await act(async () => {
        const event = new Event('toggle') as Event & { newState?: string };
        event.newState = 'open';
        popover?.dispatchEvent(event);
      });
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      // Pressing Escape on an open native popover calls hidePopover().
      openSet.add(popover!);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(HTMLElement.prototype.hidePopover).toHaveBeenCalled();

      await act(async () => {
        const event = new Event('toggle') as Event & { newState?: string };
        event.newState = 'closed';
        popover?.dispatchEvent(event);
      });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      // Native manual overflow popover promotes via showPopover() and hides via hidePopover().
      const user = userEvent.setup();
      await user.click(trigger);
      await act(async () => {
        const event = new Event('toggle') as Event & { newState?: string };
        event.newState = 'open';
        popover?.dispatchEvent(event);
      });
      for (const name of ['Space One', 'Space Two', 'Space Three']) {
        await user.click(await within(popover!).findByRole('button', { name }));
      }
      fireEvent.keyDown(document, { key: 'Escape' });
      await act(async () => {
        const event = new Event('toggle') as Event & { newState?: string };
        event.newState = 'closed';
        popover?.dispatchEvent(event);
      });

      const overflowBadge = screen.getByRole('button', {
        name: 'Show 1 more selected location',
      });
      await user.click(overflowBadge);
      const morePopover = await screen.findByRole('dialog', {
        name: 'More selected locations',
      });
      expect(morePopover).toHaveAttribute('popover', 'manual');
      expect(HTMLElement.prototype.showPopover).toHaveBeenCalled();
      expect(openSet.has(morePopover)).toBe(true);

      await user.click(overflowBadge);
      expect(
        screen.queryByRole('dialog', { name: 'More selected locations' })
      ).not.toBeInTheDocument();
    } finally {
      matchesSpy.mockRestore();
      if (origShow === undefined) {
        delete (HTMLElement.prototype as { showPopover?: () => void }).showPopover;
      } else {
        Object.defineProperty(HTMLElement.prototype, 'showPopover', {
          configurable: true,
          value: origShow,
        });
      }
      if (origHide === undefined) {
        delete (HTMLElement.prototype as { hidePopover?: () => void }).hidePopover;
      } else {
        Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
          configurable: true,
          value: origHide,
        });
      }
    }
  });

  it('falls back to cached pages on remote picker error, clears filter query, and handles scoped offline search', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([
      {
        id: 'space-eng',
        name: 'Engineering',
        icon: null,
        accessMode: 'PUBLIC',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'VIEW',
        canAdminister: false,
        memberCount: 1,
        pageCount: 1,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    (searchService.search as jest.Mock).mockRejectedValueOnce(new Error('boom'));

    const store = createTestStore();
    store.dispatch({
      type: 'spaceTree/setStoredSpaces',
      payload: [{ id: 'space-eng', name: 'Engineering', icon: null }],
    });
    store.dispatch({
      type: 'spaceTree/fetchRoots/pending',
      meta: { arg: { spaceId: 'space-eng' } },
    });
    store.dispatch({
      type: 'spaceTree/fetchRoots/fulfilled',
      payload: {
        spaceId: 'space-eng',
        nodes: [
          {
            id: 'eng-plan',
            title: 'Engineering Plan',
            parentId: null,
            orderKey: 'a0',
            hasChildren: false,
            effectiveAccessLevel: 'EDIT',
            createdAt: '2026-10-01T10:00:00Z',
            updatedAt: '2026-10-10T10:00:00Z',
          },
        ],
      },
    });
    const { rerenderDialog } = renderDialog(store);

    const trigger = screen.getByRole('button', { name: /^Location/ });
    await user.click(trigger);
    await screen.findByRole('dialog', { name: /Filter by space or page/i });

    // Second click on the fallback trigger closes the picker.
    await user.click(trigger);
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();

    await user.click(trigger);
    const reopened = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    const filterInput = within(reopened).getByLabelText('Filter spaces or pages');
    await user.type(filterInput, 'Quarterly');

    expect(await within(reopened).findByText('Cached')).toBeInTheDocument();
    expect(within(reopened).getByRole('button', { name: 'Quarterly Planning' })).toBeVisible();

    await user.click(within(reopened).getByRole('button', { name: 'Clear filter search' }));
    expect(filterInput).toHaveValue('');

    // Selecting a space and removing its inline pill clears the scope cleanly.
    await user.click(await within(reopened).findByRole('button', { name: 'Engineering' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Remove Engineering filter' }));
    expect(screen.getByRole('button', { name: /^Location$/ })).toBeInTheDocument();

    // Offline + scoped search shows scoped cached copy and offline notice.
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const scopedPicker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    await user.click(await within(scopedPicker).findByRole('button', { name: 'Engineering' }));
    await user.keyboard('{Escape}');

    (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: false });
    rerenderDialog();
    try {
      await user.type(screen.getByRole('combobox'), 'Plan');

      expect(
        screen.getByText(/Offline — searching cached document titles in selected filters/i)
      ).toBeInTheDocument();
      expect(screen.getByText('Matching cached titles in selected filters')).toBeInTheDocument();
    } finally {
      (useNetworkStatus as jest.Mock).mockReturnValue({ isOnline: true });
    }
  });

  it('dismisses only the overflow preview on Escape while keeping the picker query', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue(
      ['One', 'Two', 'Three', 'Four'].map((name, index) => ({
        id: `space-${index + 1}`,
        name: `Space ${name}`,
        icon: null,
        accessMode: 'PUBLIC',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'VIEW',
        canAdminister: false,
        memberCount: 1,
        pageCount: 1,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }))
    );
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'One',
      hasMore: false,
      nextOffset: 0,
      filtersApplied: true,
      items: [],
    });

    const store = createTestStore();
    renderDialog(store);
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    for (const name of ['Space One', 'Space Two', 'Space Three', 'Space Four']) {
      await user.click(await within(picker).findByRole('button', { name }));
    }
    const pickerInput = within(picker).getByRole('searchbox', {
      name: /Filter spaces or pages/i,
    });
    await user.type(pickerInput, 'One');

    const overflowBadge = screen.getByRole('button', {
      name: 'Show 2 more selected locations',
    });
    await user.hover(overflowBadge);
    expect(
      await screen.findByRole('dialog', { name: 'More selected locations' })
    ).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: 'More selected locations' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: /Filter by space or page/i })).toBeInTheDocument();
    expect(pickerInput).toHaveValue('One');
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);

    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();
    expect(store.getState().ui.isSearchDialogOpen).toBe(true);
  });

  it('shows Retry when loading spaces misses its request deadline', async () => {
    jest.useFakeTimers();
    try {
      (spaceApiService.list as jest.Mock).mockImplementation(
        (_token: string, options?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })
      );

      renderDialog();
      fireEvent.click(screen.getByRole('button', { name: /^Location/ }));
      const picker = screen.getByRole('dialog', { name: /Filter by space or page/i });

      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });

      expect(within(picker).getByText('Could not load spaces.')).toBeInTheDocument();
      expect(within(picker).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to cached pages when picker page search misses its deadline', async () => {
    jest.useFakeTimers();
    try {
      (searchService.search as jest.Mock).mockImplementation(
        (_token: string, _query: string, options?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })
      );

      renderDialog();
      fireEvent.click(screen.getByRole('button', { name: /^Location/ }));
      const picker = screen.getByRole('dialog', { name: /Filter by space or page/i });
      const filterInput = within(picker).getByRole('searchbox', {
        name: /Filter spaces or pages/i,
      });
      fireEvent.change(filterInput, { target: { value: 'Plan' } });

      await act(async () => {
        jest.advanceTimersByTime(180);
      });
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'Plan', {
        titleOnly: true,
        limit: 10,
        signal: expect.any(AbortSignal),
      });

      await act(async () => {
        jest.advanceTimersByTime(10_000);
      });

      expect(within(picker).getByText('Cached')).toBeInTheDocument();
      expect(within(picker).getByRole('button', { name: 'Quarterly Planning' })).toBeVisible();
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to cached pages when picker title search does not confirm filters', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue([]);
    (searchService.search as jest.Mock).mockResolvedValue({
      query: 'Plan',
      hasMore: false,
      nextOffset: 1,
      filtersApplied: false,
      items: [
        {
          documentId: 'remote-doc',
          title: [{ text: 'Remote Plan', match: true }],
          snippet: [],
          breadcrumb: [],
          space: null,
          icon: null,
          updatedAt: null,
        },
      ],
    });

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    await user.type(
      within(picker).getByRole('searchbox', { name: /Filter spaces or pages/i }),
      'Plan'
    );

    await waitFor(() => {
      expect(searchService.search).toHaveBeenCalledWith('token-1', 'Plan', {
        titleOnly: true,
        limit: 10,
        signal: expect.any(AbortSignal),
      });
    });

    expect(await within(picker).findByText('Cached')).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: 'Quarterly Planning' })).toBeVisible();
    expect(within(picker).queryByRole('button', { name: /Remote Plan/i })).not.toBeInTheDocument();
  });

  it('closes the picker on Escape after clearing filters while the overflow preview is open', async () => {
    const user = userEvent.setup();
    (spaceApiService.list as jest.Mock).mockResolvedValue(
      ['One', 'Two', 'Three'].map((name, index) => ({
        id: `space-${index + 1}`,
        name: `Space ${name}`,
        icon: null,
        accessMode: 'PUBLIC',
        everyoneAccessLevel: 'VIEW',
        myAccessLevel: 'VIEW',
        canAdminister: false,
        memberCount: 1,
        pageCount: 1,
        archivedAt: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }))
    );

    renderDialog();
    await user.click(screen.getByRole('button', { name: /^Location/ }));
    const picker = await screen.findByRole('dialog', { name: /Filter by space or page/i });
    for (const name of ['Space One', 'Space Two', 'Space Three']) {
      await user.click(await within(picker).findByRole('button', { name }));
    }
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();

    const overflowBadge = screen.getByRole('button', {
      name: 'Show 1 more selected location',
    });
    await user.click(overflowBadge);
    expect(
      await screen.findByRole('dialog', { name: 'More selected locations' })
    ).toBeInTheDocument();

    // Clearing filters unmounts the overflow popover without its own close callback; the
    // stale open request must not swallow the next Escape intended for the picker.
    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    expect(
      screen.queryByRole('dialog', { name: 'More selected locations' })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Location$/ }));
    expect(
      await screen.findByRole('dialog', { name: /Filter by space or page/i })
    ).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('dialog', { name: /Filter by space or page/i })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Search documents' })).toBeInTheDocument();
  });
});
