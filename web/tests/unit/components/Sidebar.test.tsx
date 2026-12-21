import {
  act,
  fireEvent,
  render as baseRender,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import sidebarReducer from '../../../stores/sidebar/sidebar.slice';
import sidebarTreeReducer from '../../../stores/sidebarTree/sidebarTree.slice';
import sharedTreeReducer from '../../../stores/sharedTree/sharedTree.slice';
import spaceTreeReducer from '../../../stores/spaceTree/spaceTree.slice';
import authReducer from '../../../stores/auth/auth.slice';
import documentListReducer from '../../../stores/documentList/documentList.slice';
import uiReducer from '../../../stores/ui/ui.slice';
import userEvent from '@testing-library/user-event';
import Sidebar, {
  collectMatchingTreeIds,
  resolveSharedPanelAction,
  resolveSharedPanelTreeAction,
  resolveSharedRowAction,
} from '../../../components/sidebar/Sidebar';
import { useDocumentList } from '../../../hooks/useDocumentList.hook';
import { DocumentServiceApiError, documentService } from '../../../services/document.service';
import { useRouter, useParams } from 'next/navigation';
import { useAuth } from '../../../hooks/useAuth.hook';
import { useTheme } from '../../../hooks/useTheme.hook';
import { useIsMobileLayout } from '../../../hooks/useMediaQuery.hook';
import { useWorkspace } from '../../../hooks/useWorkspace.hook';
import { OFFLINE_DOCUMENT_SELECT_EVENT } from '../../../lib/offline-navigation.util';
import { listPendingCloudCreates } from '../../../lib/pending-cloud-create.util';
import { resolveRootDocumentId } from '../../../lib/root-document.util';
import * as Y from '@y/y';

const mockTreeNodes = {
  'id-1': {
    id: 'id-1',
    title: 'Doc 1',
    parentId: null,
    orderKey: 'a0',
    hasChildren: false,
    effectiveAccessLevel: 'OWNER' as const,
    isExpanded: false,
    isLoading: false,
    children: [],
    childrenLoaded: true,
    createdAt: '2024-01-01T10:00:00Z',
    updatedAt: '2024-01-01T10:00:00Z',
  },
  'id-2': {
    id: 'id-2',
    title: 'Untitled',
    parentId: null,
    orderKey: 'a1',
    hasChildren: false,
    effectiveAccessLevel: 'OWNER' as const,
    isExpanded: false,
    isLoading: false,
    children: [],
    childrenLoaded: true,
    createdAt: '2024-01-01T10:00:00Z',
    updatedAt: '2024-01-01T11:00:00Z',
  },
};

const signedInAuthState = {
  ...authReducer(undefined, { type: '@@init' }),
  user: {
    displayName: 'Alice',
    id: '1',
    email: 'a@b.com',
    avatarUrl: null,
  },
  accessToken: 'token-1',
  isInitializing: false,
};

const render = (
  ui: React.ReactElement,
  store: unknown = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      auth: signedInAuthState,
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  }),
  options?: Parameters<typeof baseRender>[1]
) => {
  return baseRender(ui, {
    wrapper: ({ children }) => (
      <Provider store={store as ReturnType<typeof configureStore>}>{children}</Provider>
    ),
    ...options,
  });
};

// A tree row exposes its title plus aria-labelled action buttons, so title
// lookups match both; the row is the draggable one.
function getTreeNodeRow(name: RegExp, root: HTMLElement = document.body): HTMLElement {
  const row = within(root)
    .getAllByRole('button', { name })
    .find((element) => element.getAttribute('aria-roledescription') === 'draggable');
  if (!row) {
    throw new Error(`No tree row matching ${name}`);
  }
  return row;
}

jest.mock('../../../hooks/useDocumentList.hook');
jest.mock('next/navigation');
jest.mock('../../../services/document.service');
jest.mock('../../../hooks/useAuth.hook');
jest.mock('../../../hooks/useTheme.hook');
jest.mock('../../../hooks/useMediaQuery.hook', () => ({ useIsMobileLayout: jest.fn() }));
jest.mock('../../../hooks/useWorkspace.hook');
jest.mock('../../../lib/root-document.util', () => ({
  resolveRootDocumentId: jest.fn(),
}));
jest.mock('../../../components/settings/SettingsDialog', () => ({
  SettingsDialog: ({
    onClose,
    initialEntryId,
    returnFocusRef,
  }: {
    onClose: () => void;
    initialEntryId?: string | null;
    returnFocusRef?: React.RefObject<HTMLElement | null>;
  }) => (
    <div data-testid="settings-dialog" data-initial-entry-id={initialEntryId ?? undefined}>
      <button
        onClick={() => {
          onClose();
          returnFocusRef?.current?.focus();
        }}
      >
        Close Settings
      </button>
    </div>
  ),
}));

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockRefresh = jest.fn();
const mockShowAllDocuments = jest.fn();
const mockShowAllSharedDocuments = jest.fn();
const mockLoadMore = jest.fn();
const mockLoadMoreSharedDocuments = jest.fn();
const mockShowTrashDocuments = jest.fn();
const mockLoadMoreTrashDocuments = jest.fn();
const mockRefreshTrash = jest.fn();
const mockLogout = jest.fn();

const mockDocs = [
  {
    id: 'id-1',
    meta: { title: 'Doc 1', updatedAt: '2024-01-01T10:00:00Z', createdAt: '2024-01-01T10:00:00Z' },
  },
  {
    id: 'id-2',
    meta: {
      title: 'Untitled',
      updatedAt: '2024-01-01T11:00:00Z',
      createdAt: '2024-01-01T10:00:00Z',
    },
  },
];

function setupDefault() {
  (useRouter as jest.Mock).mockReturnValue({ push: mockPush, replace: mockReplace });
  (useParams as jest.Mock).mockReturnValue({ id: 'id-1' });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isSharedLoadingMore: false,
    sharedHasMore: false,
    isShowingAllShared: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (useTheme as jest.Mock).mockReturnValue({ resolvedTheme: 'light' });
  (useIsMobileLayout as jest.Mock).mockReturnValue(false);
  (useWorkspace as jest.Mock).mockReturnValue({
    id: 'workspace-1',
    name: 'NextDocs',
    icon: null,
    role: 'OWNER',
    memberCount: 2,
  });
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (resolveRootDocumentId as jest.Mock).mockResolvedValue('resolved-root-id');
  if (documentService.getAllDocumentsMeta) {
    (documentService.getAllDocumentsMeta as jest.Mock).mockResolvedValue(
      mockDocs.map((d) => ({ id: d.id, meta: d.meta }))
    );
  }
  if (documentService.listRootTreeNodes) {
    (documentService.listRootTreeNodes as jest.Mock).mockResolvedValue({
      items: mockDocs.map((doc, index) => ({
        id: doc.id,
        title: doc.meta.title,
        parentId: null,
        orderKey: `a${index}`,
        hasChildren: false,
        effectiveAccessLevel: 'OWNER',
        createdAt: doc.meta.createdAt,
        updatedAt: doc.meta.updatedAt,
        icon: null,
      })),
      hasMore: false,
      page: 0,
    });
  }
  if (documentService.listChildTreeNodes) {
    (documentService.listChildTreeNodes as jest.Mock).mockResolvedValue({
      items: [],
      hasMore: false,
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  setupDefault();
});

it('renders the document list', () => {
  render(<Sidebar />);
  expect(getTreeNodeRow(/Doc 1/i)).toBeInTheDocument();
  expect(getTreeNodeRow(/Untitled/i)).toBeInTheDocument();
});

it('labels the rail with the workspace identity', () => {
  (useWorkspace as jest.Mock).mockReturnValue({
    id: 'workspace-1',
    name: 'Acme Docs',
    icon: { type: 'emoji', value: '📚' },
    role: 'OWNER',
    memberCount: 3,
  });

  render(<Sidebar />);

  expect(screen.getByTitle('Acme Docs')).toBeInTheDocument();
  expect(screen.getByText('📚')).toBeInTheDocument();
});

it('uses a neutral placeholder when the workspace has no icon', () => {
  render(<Sidebar />);

  expect(screen.getByTestId('workspace-placeholder')).toBeInTheDocument();
});

it('removes the rail from the page when collapsed', async () => {
  const user = userEvent.setup();
  render(<Sidebar />);

  expect(screen.getByTitle('NextDocs')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));

  expect(screen.queryByTitle('NextDocs')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Search Documents' })).not.toBeInTheDocument();
});

it('disables the rail width transition while the resize handle is dragged', () => {
  render(<Sidebar />);
  const rail = document.querySelector('.nd-left-sidebar');
  const resizeHandle = document.querySelector('.nd-sidebar-resize-handle');
  expect(rail).toHaveClass('transition-[width]');

  fireEvent.pointerDown(resizeHandle as Element);

  expect(rail).toHaveClass('transition-none');
  expect(rail).not.toHaveClass('transition-[width]');

  act(() => {
    window.dispatchEvent(new MouseEvent('mouseup'));
  });
  expect(rail).toHaveClass('transition-[width]');
});

it('keeps the mobile drawer mounted when the desktop rail is collapsed', () => {
  (useIsMobileLayout as jest.Mock).mockReturnValue(true);
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      auth: signedInAuthState,
      sidebar: {
        isCollapsed: true,
        panelMode: null,
        searchQuery: '',
        isPrivateOpen: true,
        isSharedOpen: true,
        isSpacesOpen: true,
        expandedSpaceIds: [],
        docActionsAnchor: null,
        isMobileNavOpen: false,
      },
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  });

  render(<Sidebar />, store);

  expect(screen.getByRole('button', { name: 'Search Documents' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Close navigation' })).toBeInTheDocument();
});

it('navigates to the selected document', async () => {
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(getTreeNodeRow(/Untitled/i));
  expect(mockPush).toHaveBeenCalledWith('/doc/id-2');
});

it('dispatches offline document select event instead of route navigation when browser is offline', async () => {
  const user = userEvent.setup();
  const dispatchEventSpy = jest.spyOn(window, 'dispatchEvent');
  const originalOnLine = navigator.onLine;

  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value: false,
  });

  try {
    render(<Sidebar />);
    await user.click(getTreeNodeRow(/Untitled/i));

    expect(mockPush).not.toHaveBeenCalled();
    expect(dispatchEventSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'nextdocs-open-local-document',
        detail: { id: 'id-2' },
      })
    );
  } finally {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: originalOnLine,
    });
    dispatchEventSpy.mockRestore();
  }
});

it('updates sidebar active focus from offline document selection event without route change', () => {
  render(<Sidebar />);

  const docOneButton = getTreeNodeRow(/Doc 1/i);
  const docTwoButton = getTreeNodeRow(/Untitled/i);

  expect(docOneButton).toHaveClass('bg-sidebar-accent/70');
  expect(docTwoButton).not.toHaveClass('bg-sidebar-accent/70');

  act(() => {
    window.dispatchEvent(
      new CustomEvent(OFFLINE_DOCUMENT_SELECT_EVENT, {
        detail: { id: 'id-2' },
      })
    );
  });

  expect(docTwoButton).toHaveClass('bg-sidebar-accent/70');
  expect(docOneButton).not.toHaveClass('bg-sidebar-accent/70');
});

it('drops the local copy when the server rejects the create', async () => {
  const user = userEvent.setup();
  (useAuth as jest.Mock).mockReturnValue({
    user: { id: 'user-1' },
    isAuthenticated: true,
    accessToken: 'token',
    logout: mockLogout,
  });
  (documentService.createDocument as jest.Mock).mockResolvedValue({
    ydoc: new Y.Doc(),
    meta: { title: 'Untitled', createdAt: '...', updatedAt: '...' },
  });
  (documentService.saveDocument as jest.Mock).mockResolvedValue(undefined);
  (documentService.deleteDocument as jest.Mock).mockResolvedValue(undefined);
  const forbidden = new DocumentServiceApiError('Forbidden', 403);
  // The automatic module mock does not run the error constructor, so restore
  // the status the real class assigns.
  Object.assign(forbidden, { status: 403 });
  (documentService.createCloudDocument as jest.Mock).mockRejectedValue(forbidden);

  try {
    render(<Sidebar />);
    await user.click(screen.getAllByRole('button', { name: /New document/i })[0]);

    await waitFor(() => expect(documentService.deleteDocument).toHaveBeenCalled());
    // A node left behind would open a document the account does not have.
    expect(document.querySelectorAll('[aria-roledescription="draggable"]')).toHaveLength(2);
    expect(listPendingCloudCreates('user-1')).toEqual([]);
  } finally {
    // clearAllMocks keeps implementations, so a rejection here would leak into
    // the create tests below.
    (documentService.createCloudDocument as jest.Mock).mockReset();
  }
});

it('creates a new document and navigates to it', async () => {
  const user = userEvent.setup();
  const mockYdoc = new Y.Doc();
  (documentService.createDocument as jest.Mock).mockResolvedValue({
    ydoc: mockYdoc,
    meta: { title: 'Untitled', createdAt: '...', updatedAt: '...' },
  });
  (documentService.saveDocument as jest.Mock).mockResolvedValue(undefined);

  render(<Sidebar />);
  const newDocumentButtons = screen.getAllByRole('button', { name: /New document/i });
  await user.click(newDocumentButtons[0]);

  await waitFor(() => {
    expect(documentService.createDocument).toHaveBeenCalled();
    expect(documentService.saveDocument).toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith(expect.stringMatching(/\/doc\/.+/));
  });
});

it('creates and opens a document in place when offline', async () => {
  const user = userEvent.setup();
  const mockYdoc = new Y.Doc();
  (useAuth as jest.Mock).mockReturnValue({
    user: { id: 'user-1' },
    isAuthenticated: true,
    accessToken: 'token',
    logout: mockLogout,
  });
  (documentService.createDocument as jest.Mock).mockClear();
  (documentService.saveDocument as jest.Mock).mockClear();
  (documentService.createCloudDocument as jest.Mock).mockClear();
  mockPush.mockClear();
  (documentService.createDocument as jest.Mock).mockResolvedValue({
    ydoc: mockYdoc,
    meta: { title: 'Untitled', createdAt: '...', updatedAt: '...' },
  });
  (documentService.saveDocument as jest.Mock).mockResolvedValue(undefined);
  const dispatchEventSpy = jest.spyOn(window, 'dispatchEvent');
  const originalOnLine = navigator.onLine;
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });

  try {
    render(<Sidebar />);
    await user.click(screen.getAllByRole('button', { name: /New document/i })[0]);

    await waitFor(() => {
      expect(documentService.saveDocument).toHaveBeenCalled();
    });

    const newId = (documentService.saveDocument as jest.Mock).mock.calls[0][0];
    const offlineEvent = dispatchEventSpy.mock.calls
      .map(([event]) => event as Event)
      .find((event) => event.type === OFFLINE_DOCUMENT_SELECT_EVENT) as CustomEvent | undefined;

    expect(mockPush).not.toHaveBeenCalled();
    expect(documentService.createCloudDocument).not.toHaveBeenCalled();
    expect(offlineEvent?.detail).toEqual({ id: newId });
    expect(listPendingCloudCreates('user-1')).toEqual([
      expect.objectContaining({ id: newId, userId: 'user-1', parentId: null }),
    ]);
  } finally {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: originalOnLine,
    });
    window.localStorage.clear();
    dispatchEventSpy.mockRestore();
  }
});

it('queues the cloud create and opens in place when the API is unreachable', async () => {
  const user = userEvent.setup();
  const mockYdoc = new Y.Doc();
  (useAuth as jest.Mock).mockReturnValue({
    user: { id: 'user-1' },
    isAuthenticated: true,
    accessToken: 'token',
    logout: mockLogout,
  });
  (documentService.createDocument as jest.Mock).mockClear();
  (documentService.saveDocument as jest.Mock).mockClear();
  (documentService.createCloudDocument as jest.Mock).mockClear();
  mockPush.mockClear();
  (documentService.createDocument as jest.Mock).mockResolvedValue({
    ydoc: mockYdoc,
    meta: { title: 'Untitled', createdAt: '...', updatedAt: '...' },
  });
  (documentService.saveDocument as jest.Mock).mockResolvedValue(undefined);
  (documentService.createCloudDocument as jest.Mock).mockRejectedValue(
    new TypeError('Failed to fetch')
  );
  const dispatchEventSpy = jest.spyOn(window, 'dispatchEvent');

  try {
    render(<Sidebar />);
    await user.click(screen.getAllByRole('button', { name: /New document/i })[0]);

    await waitFor(() => {
      expect(documentService.createCloudDocument).toHaveBeenCalled();
      expect(listPendingCloudCreates('user-1')).toHaveLength(1);
    });

    const newId = (documentService.saveDocument as jest.Mock).mock.calls[0][0];
    const offlineEvent = dispatchEventSpy.mock.calls
      .map(([event]) => event as Event)
      .find((event) => event.type === OFFLINE_DOCUMENT_SELECT_EVENT) as CustomEvent | undefined;

    expect(mockPush).not.toHaveBeenCalled();
    expect(offlineEvent?.detail).toEqual({ id: newId });
  } finally {
    window.localStorage.clear();
    dispatchEventSpy.mockRestore();
  }
});

it('queues the cloud create when the access token is stale', async () => {
  const user = userEvent.setup();
  const mockYdoc = new Y.Doc();
  (useAuth as jest.Mock).mockReturnValue({
    user: { id: 'user-1' },
    isAuthenticated: true,
    accessToken: 'stale-token',
    logout: mockLogout,
  });
  (documentService.createDocument as jest.Mock).mockResolvedValue({
    ydoc: mockYdoc,
    meta: { title: 'Untitled', createdAt: '...', updatedAt: '...' },
  });
  (documentService.saveDocument as jest.Mock).mockResolvedValue(undefined);
  (documentService.deleteDocument as jest.Mock).mockResolvedValue(undefined);
  const staleToken = new DocumentServiceApiError('Unauthorized', 401);
  // The automatic module mock does not run the error constructor, so restore
  // the status the real class assigns.
  Object.assign(staleToken, { status: 401 });
  (documentService.createCloudDocument as jest.Mock).mockRejectedValue(staleToken);

  try {
    render(<Sidebar />);
    await user.click(screen.getAllByRole('button', { name: /New document/i })[0]);

    await waitFor(() => expect(listPendingCloudCreates('user-1')).toHaveLength(1));
    expect(documentService.deleteDocument).not.toHaveBeenCalled();
  } finally {
    // clearAllMocks keeps implementations, so a rejection here would leak into
    // later create tests.
    (documentService.createCloudDocument as jest.Mock).mockReset();
    window.localStorage.clear();
  }
});

it('queues the cloud create when the response fails to parse', async () => {
  const user = userEvent.setup();
  const mockYdoc = new Y.Doc();
  (useAuth as jest.Mock).mockReturnValue({
    user: { id: 'user-1' },
    isAuthenticated: true,
    accessToken: 'token',
    logout: mockLogout,
  });
  (documentService.createDocument as jest.Mock).mockResolvedValue({
    ydoc: mockYdoc,
    meta: { title: 'Untitled', createdAt: '...', updatedAt: '...' },
  });
  (documentService.saveDocument as jest.Mock).mockResolvedValue(undefined);
  (documentService.deleteDocument as jest.Mock).mockResolvedValue(undefined);
  // A malformed body is not a verdict on the document: the local copy is the
  // only one that exists, so it must stay queued for another attempt.
  (documentService.createCloudDocument as jest.Mock).mockRejectedValue(
    new Error('Unexpected token < in JSON')
  );

  try {
    render(<Sidebar />);
    await user.click(screen.getAllByRole('button', { name: /New document/i })[0]);

    await waitFor(() => expect(listPendingCloudCreates('user-1')).toHaveLength(1));
    expect(documentService.deleteDocument).not.toHaveBeenCalled();
  } finally {
    (documentService.createCloudDocument as jest.Mock).mockReset();
    window.localStorage.clear();
  }
});

it('collapses and expands the document list', async () => {
  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /Private/i }));
  expect(screen.queryByRole('button', { name: /Doc 1/i })).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: /Private/i }));
  expect(getTreeNodeRow(/Doc 1/i)).toBeInTheDocument();
});

function useGuestAuth() {
  (useAuth as jest.Mock).mockReturnValue({
    user: null,
    isAuthenticated: false,
    accessToken: null,
    logout: mockLogout,
  });
}

it('sends a guest to the sign-in page from the account menu', async () => {
  useGuestAuth();
  // Reading a shared document as a guest: signing in returns them here.
  window.history.replaceState(null, '', '/doc/shared-doc?share=1');
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(screen.getByRole('button', { name: /Guest User/i }));
  await user.click(screen.getByRole('menuitem', { name: /Log in/i }));
  expect(mockPush).toHaveBeenCalledWith(
    `/login?next=${encodeURIComponent('/doc/shared-doc?share=1')}`
  );
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  window.history.replaceState(null, '', '/');
});

it('sends a guest to the sign-in page instead of creating a document', async () => {
  useGuestAuth();
  window.history.replaceState(null, '', '/doc/shared-doc?share=1');
  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getAllByRole('button', { name: /New document/i })[0]);

  expect(mockPush).toHaveBeenCalledWith(
    `/login?next=${encodeURIComponent('/doc/shared-doc?share=1')}`
  );
  expect(documentService.createDocument).not.toHaveBeenCalled();
  window.history.replaceState(null, '', '/');
});

it('calls logout when "Log out" is selected from the account menu', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  const user = userEvent.setup();
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      auth: signedInAuthState,
      sidebar: {
        ...sidebarReducer(undefined, { type: '@@init' }),
        expandedSpaceIds: ['space-1'],
      },
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  });
  render(<Sidebar />, store);
  await user.click(screen.getByRole('button', { name: /Alice/i }));
  await user.click(screen.getByRole('menuitem', { name: /Log out/i }));
  expect(mockLogout).toHaveBeenCalledTimes(1);
  expect(store.getState().sidebar.expandedSpaceIds).toEqual([]);
  // Signed out there is no private root to resolve; the home route prompts
  // for sign-in instead of creating a guest document.
  expect(resolveRootDocumentId).not.toHaveBeenCalled();
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('opens the settings dialog from the footer settings button', async () => {
  useGuestAuth();
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByTestId('settings-dialog')).toBeInTheDocument();
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('returns focus to the footer settings button when the settings dialog closes', async () => {
  useGuestAuth();
  const user = userEvent.setup();
  render(<Sidebar />);
  const settingsButton = screen.getByRole('button', { name: 'Settings' });
  await user.click(settingsButton);
  await user.click(screen.getByRole('button', { name: 'Close Settings' }));
  expect(settingsButton).toHaveFocus();
});

it('opens the settings dialog on profile when "Profile" is selected from the account menu', async () => {
  useGuestAuth();
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(screen.getByRole('button', { name: /Guest User/i }));
  await user.click(screen.getByRole('menuitem', { name: /Profile/i }));
  const dialog = screen.getByTestId('settings-dialog');
  expect(dialog).toBeInTheDocument();
  expect(dialog).toHaveAttribute('data-initial-entry-id', 'profile');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('opens the settings dialog on preferences when "Preferences" is selected from the account menu', async () => {
  useGuestAuth();
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(screen.getByRole('button', { name: /Guest User/i }));
  await user.click(screen.getByRole('menuitem', { name: /Preferences/i }));
  const dialog = screen.getByTestId('settings-dialog');
  expect(dialog).toBeInTheDocument();
  expect(dialog).toHaveAttribute('data-initial-entry-id', 'preferences');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('opens the workspace menu when workspace button is clicked and shows "Manage people" for an owner', async () => {
  (useWorkspace as jest.Mock).mockReturnValue({
    id: 'workspace-1',
    name: 'Acme Docs',
    icon: { type: 'emoji', value: '📚' },
    role: 'OWNER',
    memberCount: 3,
  });
  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /Acme Docs workspace options/i }));
  expect(screen.getByRole('menu', { name: 'Workspace options' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Workspace settings' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Manage people' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Trash' })).toBeInTheDocument();

  await user.click(screen.getByRole('menuitem', { name: 'Manage people' }));
  const dialog = screen.getByTestId('settings-dialog');
  expect(dialog).toBeInTheDocument();
  expect(dialog).toHaveAttribute('data-initial-entry-id', 'workspace-people');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('closes the workspace menu when Escape is pressed', async () => {
  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /NextDocs workspace options/i }));
  expect(screen.getByRole('menu', { name: 'Workspace options' })).toBeInTheDocument();

  await user.keyboard('{Escape}');

  expect(screen.queryByRole('menu', { name: 'Workspace options' })).not.toBeInTheDocument();
});

it('swaps the workspace menu for the account menu when the account trigger is pressed', async () => {
  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /NextDocs workspace options/i }));
  await user.click(screen.getByRole('button', { name: /Alice/i }));

  expect(screen.getByRole('menu', { name: 'Account options' })).toBeInTheDocument();
  expect(screen.queryByRole('menu', { name: 'Workspace options' })).not.toBeInTheDocument();
});

it('leaves the workspace lockup as a plain label for guests', () => {
  useGuestAuth();
  render(<Sidebar />);

  expect(screen.queryByRole('button', { name: /workspace options/i })).not.toBeInTheDocument();
  expect(screen.getByTitle('NextDocs')).toBeInTheDocument();
});

it('renders account menu with profile and preferences, and without settings or trash', async () => {
  useGuestAuth();
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(screen.getByRole('button', { name: /Guest User/i }));
  expect(screen.getByRole('menuitem', { name: 'Profile' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Preferences' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Settings' })).not.toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: /Trash/i })).not.toBeInTheDocument();
});

it('shows "People" without manage prefix when user is a plain member', async () => {
  (useWorkspace as jest.Mock).mockReturnValue({
    id: 'workspace-1',
    name: 'Acme Docs',
    icon: { type: 'emoji', value: '📚' },
    role: 'MEMBER',
    memberCount: 3,
  });
  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /Acme Docs workspace options/i }));
  expect(screen.getByRole('menuitem', { name: 'People' })).toBeInTheDocument();
  expect(screen.queryByRole('menuitem', { name: 'Manage people' })).not.toBeInTheDocument();

  await user.click(screen.getByRole('menuitem', { name: 'Workspace settings' }));
  const dialog = screen.getByTestId('settings-dialog');
  expect(dialog).toBeInTheDocument();
  expect(dialog).toHaveAttribute('data-initial-entry-id', 'workspace-general');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('closes the account menu when Escape is pressed', async () => {
  useGuestAuth();
  const user = userEvent.setup();
  render(<Sidebar />);
  await user.click(screen.getByRole('button', { name: /Guest User/i }));
  expect(screen.getByRole('menu')).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('opens the full-text search dialog when Search Documents is clicked', async () => {
  const user = userEvent.setup();
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      auth: signedInAuthState,
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  });

  render(<Sidebar />, store);
  expect(store.getState().ui.isSearchDialogOpen).toBe(false);

  await user.click(screen.getByRole('button', { name: /Search Documents/i }));

  expect(store.getState().ui.isSearchDialogOpen).toBe(true);
});

it('opens the private documents panel when "show all documents" is clicked', async () => {
  const user = userEvent.setup();
  const manyItems = Array.from({ length: 8 }, (_, index) => ({
    id: `private-${index + 1}`,
    title: `Doc ${index + 1}`,
    parentId: null,
    orderKey: `a${index}`,
    hasChildren: false,
    effectiveAccessLevel: 'OWNER' as const,
    createdAt: '2024-01-01T10:00:00Z',
    updatedAt: '2024-01-01T10:00:00Z',
  }));
  const manyNodes = Object.fromEntries(
    manyItems.map((item) => [
      item.id,
      { ...item, isExpanded: false, isLoading: false, children: [], childrenLoaded: true },
    ])
  );
  (documentService.listRootTreeNodes as jest.Mock).mockResolvedValue({
    items: manyItems,
    hasMore: false,
    page: 0,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: true,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: true,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  render(
    <Sidebar />,
    configureStore({
      reducer: {
        sidebar: sidebarReducer,
        sidebarTree: sidebarTreeReducer,
        sharedTree: sharedTreeReducer,
        spaceTree: spaceTreeReducer,
        auth: authReducer,
        ui: uiReducer,
        documentList: documentListReducer,
      },
      preloadedState: {
        auth: signedInAuthState,
        sidebarTree: {
          nodes: manyNodes,
          rootIds: Object.keys(manyNodes),
          isRootLoading: false,
          rootHasMore: false,
          rootPage: 0,
        },
      },
    })
  );
  await user.click(screen.getByRole('button', { name: /Show all documents/i }));

  expect(mockShowAllDocuments).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('dialog', { name: /Private documents/i })).toBeInTheDocument();
});

it('opens all documents panel with search and closes with back', async () => {
  const user = userEvent.setup();
  const manyItems = Array.from({ length: 8 }, (_, index) => ({
    id: `private-${index + 1}`,
    title: `Doc ${index + 1}`,
    parentId: null,
    orderKey: `a${index}`,
    hasChildren: false,
    effectiveAccessLevel: 'OWNER' as const,
    createdAt: '2024-01-01T10:00:00Z',
    updatedAt: '2024-01-01T10:00:00Z',
  }));
  const manyNodes = Object.fromEntries(
    manyItems.map((item) => [
      item.id,
      { ...item, isExpanded: false, isLoading: false, children: [], childrenLoaded: true },
    ])
  );
  (documentService.listRootTreeNodes as jest.Mock).mockResolvedValue({
    items: manyItems,
    hasMore: false,
    page: 0,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: true,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: true,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  render(
    <Sidebar />,
    configureStore({
      reducer: {
        sidebar: sidebarReducer,
        sidebarTree: sidebarTreeReducer,
        sharedTree: sharedTreeReducer,
        spaceTree: spaceTreeReducer,
        auth: authReducer,
        ui: uiReducer,
        documentList: documentListReducer,
      },
      preloadedState: {
        auth: signedInAuthState,
        sidebarTree: {
          nodes: manyNodes,
          rootIds: Object.keys(manyNodes),
          isRootLoading: false,
          rootHasMore: false,
          rootPage: 0,
        },
      },
    })
  );

  await user.click(screen.getByRole('button', { name: /Show all documents/i }));

  const dialog = screen.getByRole('dialog', { name: /Private documents/i });
  expect(dialog).toBeInTheDocument();
  expect(within(dialog).getByPlaceholderText(/Search documents/i)).toBeInTheDocument();

  await user.type(within(dialog).getByPlaceholderText(/Search documents/i), 'Doc 1');
  expect(getTreeNodeRow(/Doc 1/i, dialog)).toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: /Back/i }));
  expect(screen.queryByRole('dialog', { name: /Private documents/i })).not.toBeInTheDocument();
});

it('renders skeleton rows instead of a loading badge while loading more in the documents panel', async () => {
  (documentService.listRootTreeNodes as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isSharedLoadingMore: false,
    sharedHasMore: false,
    isShowingAllShared: false,
    isLoadingMore: true,
    hasMore: true,
    isShowingAll: true,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: true,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  render(
    <Sidebar />,
    configureStore({
      reducer: {
        sidebar: sidebarReducer,
        sidebarTree: sidebarTreeReducer,
        sharedTree: sharedTreeReducer,
        spaceTree: spaceTreeReducer,
        auth: authReducer,
        ui: uiReducer,
      },
      preloadedState: {
        sidebar: {
          ...sidebarReducer(undefined, { type: '@@init' }),
          panelMode: 'all' as const,
        },
        sidebarTree: {
          nodes: mockTreeNodes,
          rootIds: ['id-1', 'id-2'],
          isRootLoading: true,
          rootHasMore: false,
          rootPage: 0,
        },
        auth: {
          user: null,
          accessToken: 'test-token',
          expiresAt: null,
          sessionId: 0,
          isLoading: false,
          isInitializing: false,
          error: null,
        },
      },
    })
  );

  expect(screen.getByRole('dialog', { name: /Private documents/i })).toBeInTheDocument();
  expect(screen.getByTestId('documents-panel-loading-more-skeleton')).toBeInTheDocument();
  expect(screen.queryByText(/Loading more/i)).not.toBeInTheDocument();
});

it('opens shared documents panel from shared section show all', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: Array.from({ length: 8 }, (_, i) => ({
      id: `shared-collab-${i + 1}`,
      relationship: 'collaborator' as const,
      meta: {
        title: `Collaborator Shared Doc ${i + 1}`,
        updatedAt: '2024-01-01T11:00:00Z',
        createdAt: '2024-01-01T10:00:00Z',
      },
    })),
    isLoading: false,
    isSharedLoading: false,
    isSharedLoadingMore: false,
    sharedHasMore: false,
    isShowingAllShared: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /show all/i }));

  expect(mockShowAllSharedDocuments).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog', { name: /Shared documents/i })).toBeInTheDocument();
});

it('lets collaborator leave shared document from shared panel row actions menu', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-collab-1',
        relationship: 'collaborator',
        meta: {
          title: 'Collaborator Shared Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `shared-filler-${i + 1}`,
        relationship: 'collaborator' as const,
        meta: {
          title: `Shared Filler Doc ${i + 1}`,
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      })),
    ],
    isLoading: false,
    isSharedLoading: false,
    isSharedLoadingMore: false,
    sharedHasMore: false,
    isShowingAllShared: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.leaveSharedDocument as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /show all/i }));

  const dialog = screen.getByRole('dialog', { name: /Shared documents/i });
  await user.click(
    within(dialog).getByRole('button', { name: /Document actions for Collaborator Shared Doc/i })
  );
  await user.click(screen.getByRole('menuitem', { name: /Leave shared document/i }));

  await waitFor(() => {
    expect(documentService.leaveSharedDocument).toHaveBeenCalledWith('shared-collab-1', 'token-1');
  });
  expect(mockRefresh).toHaveBeenCalled();
});

it('offers Leave page to a shared-panel creator below Can edit', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-owner-view',
        relationship: 'owner',
        accessLevel: 'VIEW',
        meta: {
          title: 'Demoted Creator Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `shared-filler-${i + 1}`,
        relationship: 'collaborator' as const,
        meta: {
          title: `Shared Filler Doc ${i + 1}`,
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      })),
    ],
    isLoading: false,
    isSharedLoading: false,
    isSharedLoadingMore: false,
    sharedHasMore: false,
    isShowingAllShared: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /show all/i }));

  const dialog = screen.getByRole('dialog', { name: /Shared documents/i });
  expect(within(dialog).getByText('Demoted Creator Doc')).toBeInTheDocument();
  await user.click(
    within(dialog).getByRole('button', {
      name: /Document actions for Demoted Creator Doc/i,
    })
  );
  await user.click(screen.getByRole('menuitem', { name: /Leave shared document/i }));
  await waitFor(() => {
    expect(documentService.leaveSharedDocument).toHaveBeenCalledWith(
      'shared-owner-view',
      'token-1'
    );
  });
  // The other rows still offer their menu.
  expect(
    within(dialog).getByRole('button', { name: /Document actions for Shared Filler Doc 1/i })
  ).toBeInTheDocument();
});

it('shows trash option for authenticated user and opens trash panel', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: mockDocs,
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /workspace options/i }));
  await user.click(screen.getByRole('menuitem', { name: /^Trash$/i }));

  expect(mockShowTrashDocuments).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog', { name: /Trash documents/i })).toBeInTheDocument();
});

it('moves a document to trash from row actions menu', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (documentService.moveCloudDocumentToTrash as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /Document actions for Doc 1/i }));
  await user.click(screen.getByRole('menuitem', { name: /Move to Trash/i }));

  await waitFor(() => {
    expect(documentService.moveCloudDocumentToTrash).toHaveBeenCalledWith('id-1', 'token-1');
  });
  expect(resolveRootDocumentId).toHaveBeenCalledWith({
    isAuthenticated: true,
    accessToken: 'token-1',
    excludedDocumentIds: ['id-1'],
    userId: '1',
  });
  expect(mockReplace).toHaveBeenCalledWith('/doc/resolved-root-id');
  expect(mockRefresh).toHaveBeenCalled();
  expect(mockRefreshTrash).toHaveBeenCalled();
});

it('anchors the row actions menu on the sidebar edge, below the (...)', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  const domRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      toJSON: () => ({}),
    }) as DOMRect;

  // jsdom reports zero geometry for every element, so the three rects the menu
  // placement depends on are stubbed here; anything else keeps jsdom's defaults.
  const rectSpy = jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('nd-left-sidebar')) {
        return domRect(0, 0, 256, 800);
      }
      if (this.getAttribute('role') === 'menu') {
        return domRect(0, 0, 184, 46);
      }
      if (this.getAttribute('aria-label')?.startsWith('Document actions for')) {
        return domRect(220, 300, 24, 24);
      }
      return domRect(0, 0, 0, 0);
    });

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /Document actions for Doc 1/i }));

  const menu = screen.getByRole('menu');
  // Half of the 184px menu covers the 256px sidebar, the rest the page beside it.
  expect(menu.style.left).toBe('164px');
  // Opens just under the row instead of covering it.
  expect(menu.style.top).toBe('330px');

  rectSpy.mockRestore();
});

it('moves a document to trash from show all documents panel row actions menu', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: true,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: true,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.moveCloudDocumentToTrash as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      auth: signedInAuthState,
      sidebar: {
        ...sidebarReducer(undefined, { type: '@@init' }),
        panelMode: 'all' as const,
      },
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  });
  render(<Sidebar />, store);

  const dialog = screen.getByRole('dialog', { name: /Private documents/i });
  await user.click(within(dialog).getByRole('button', { name: /Document actions for Doc 1/i }));
  await user.click(screen.getByRole('menuitem', { name: /Move to Trash/i }));

  await waitFor(() => {
    expect(documentService.moveCloudDocumentToTrash).toHaveBeenCalledWith('id-1', 'token-1');
  });
  expect(mockRefresh).toHaveBeenCalled();
  expect(mockRefreshTrash).toHaveBeenCalled();
});

it('renders private panel with hasMore true when there are fewer than 7 private docs', async () => {
  const sparseNodes = {
    'sparse-1': {
      id: 'sparse-1',
      title: 'Sparse Doc 1',
      parentId: null,
      orderKey: 'a0',
      hasChildren: false,
      effectiveAccessLevel: 'OWNER' as const,
      isExpanded: false,
      isLoading: false,
      children: [],
      childrenLoaded: true,
      createdAt: '2024-01-01T10:00:00Z',
      updatedAt: '2024-01-01T10:00:00Z',
    },
    'sparse-2': {
      id: 'sparse-2',
      title: 'Sparse Doc 2',
      parentId: null,
      orderKey: 'a1',
      hasChildren: false,
      effectiveAccessLevel: 'OWNER' as const,
      isExpanded: false,
      isLoading: false,
      children: [],
      childrenLoaded: true,
      createdAt: '2024-01-01T10:00:00Z',
      updatedAt: '2024-01-01T11:00:00Z',
    },
  };

  const customStore = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      auth: signedInAuthState,
      sidebar: {
        ...sidebarReducer(undefined, { type: '@@init' }),
        panelMode: 'all' as const,
      },
      sidebarTree: {
        nodes: sparseNodes,
        rootIds: ['sparse-1', 'sparse-2'],
        isRootLoading: false,
        rootHasMore: true,
        rootPage: 0,
      },
    },
  });

  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: [],
    sharedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: true,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  (documentService.getAllDocumentsMeta as jest.Mock).mockResolvedValue([
    {
      id: 'sparse-1',
      meta: {
        title: 'Sparse Doc 1',
        createdAt: '2024-01-01T10:00:00Z',
        updatedAt: '2024-01-01T10:00:00Z',
      },
    },
    {
      id: 'sparse-2',
      meta: {
        title: 'Sparse Doc 2',
        createdAt: '2024-01-01T10:00:00Z',
        updatedAt: '2024-01-01T11:00:00Z',
      },
    },
  ]);

  (documentService.listRootTreeNodes as jest.Mock).mockResolvedValue({
    items: [
      {
        id: 'sparse-1',
        title: 'Sparse Doc 1',
        parentId: null,
        orderKey: 'a0',
        hasChildren: false,
        effectiveAccessLevel: 'OWNER',
        createdAt: '2024-01-01T10:00:00Z',
        updatedAt: '2024-01-01T10:00:00Z',
      },
      {
        id: 'sparse-2',
        title: 'Sparse Doc 2',
        parentId: null,
        orderKey: 'a1',
        hasChildren: false,
        effectiveAccessLevel: 'OWNER',
        createdAt: '2024-01-01T10:00:00Z',
        updatedAt: '2024-01-01T11:00:00Z',
      },
    ],
    hasMore: true,
    page: 0,
  });

  render(<Sidebar />, customStore);

  const dialog = screen.getByRole('dialog', { name: /Private documents/i });
  expect(dialog).toBeInTheDocument();
  await waitFor(() => {
    expect(within(dialog).getByText('Sparse Doc 1')).toBeInTheDocument();
    expect(within(dialog).getByText('Sparse Doc 2')).toBeInTheDocument();
  });
});

it('moves a child document to trash in shared tree when user has edit access', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  const mockSharedDocs = [
    {
      id: 'shared-root',
      relationship: 'collaborator' as const,
      parentId: null,
      orderKey: 'a0',
      meta: {
        title: 'Shared Root',
        updatedAt: '2024-01-01T10:00:00Z',
        createdAt: '2024-01-01T10:00:00Z',
      },
    },
  ];
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: [],
    sharedDocuments: mockSharedDocs,
    isLoading: false,
    isSharedLoading: false,
    isSharedLoadingMore: false,
    sharedHasMore: false,
    isShowingAllShared: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    trashedDocuments: [],
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.moveCloudDocumentToTrash as jest.Mock).mockResolvedValue(undefined);

  const customStore = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      auth: authReducer,
      ui: uiReducer,
    },
    preloadedState: {
      sidebar: {
        isCollapsed: false,
        isPrivateOpen: true,
        isSharedOpen: true,
        isSpacesOpen: true,
        panelMode: null,
        searchQuery: '',
        expandedSpaceIds: [],
        docActionsAnchor: null,
        isMobileNavOpen: false,
      },
      sharedTree: {
        nodes: {
          'shared-root': {
            id: 'shared-root',
            title: 'Shared Root',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'EDIT' as const,
            isExpanded: true,
            isLoading: false,
            children: ['child-doc-1'],
            childrenLoaded: true,
            createdAt: '2024-01-01T10:00:00Z',
            updatedAt: '2024-01-01T10:00:00Z',
          },
          'child-doc-1': {
            id: 'child-doc-1',
            title: 'Child Doc 1',
            parentId: 'shared-root',
            orderKey: 'b0',
            hasChildren: false,
            effectiveAccessLevel: 'EDIT' as const,
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: false,
            createdAt: '2024-01-01T10:00:00Z',
            updatedAt: '2024-01-01T10:00:00Z',
          },
        },
        rootIds: ['shared-root'],
      },
    },
  });

  const user = userEvent.setup();
  render(<Sidebar />, customStore);

  await user.click(screen.getByRole('button', { name: /Document actions for Child Doc 1/i }));
  await user.click(screen.getByRole('menuitem', { name: /Move to Trash/i }));

  await waitFor(() => {
    expect(documentService.moveCloudDocumentToTrash).toHaveBeenCalledWith('child-doc-1', 'token-1');
  });
  expect(mockRefresh).toHaveBeenCalled();
  expect(mockRefreshTrash).toHaveBeenCalled();
});

it('restores a document from trash panel row actions', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: mockDocs,
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.restoreCloudDocumentFromTrash as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /workspace options/i }));
  await user.click(screen.getByRole('menuitem', { name: /^Trash$/i }));
  await user.click(screen.getByRole('button', { name: /Restore Doc 1/i }));

  await waitFor(() => {
    expect(documentService.restoreCloudDocumentFromTrash).toHaveBeenCalledWith('id-1', 'token-1');
  });
  expect(mockRefresh).toHaveBeenCalled();
  expect(mockRefreshTrash).toHaveBeenCalled();
});

it('permanently deletes a document from trash panel after confirmation', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: mockDocs,
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.deleteCloudDocumentPermanently as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /workspace options/i }));
  await user.click(screen.getByRole('menuitem', { name: /^Trash$/i }));
  await user.click(screen.getByRole('button', { name: /Delete permanently Doc 1/i }));

  const confirmationDialog = screen.getByRole('dialog', { name: /Delete permanently\?/i });
  expect(confirmationDialog).toBeInTheDocument();
  await user.click(
    within(confirmationDialog).getByRole('button', { name: /^Delete Permanently$/i })
  );

  await waitFor(() => {
    expect(documentService.deleteCloudDocumentPermanently).toHaveBeenCalledWith('id-1', 'token-1');
  });
  expect(resolveRootDocumentId).toHaveBeenCalledWith({
    isAuthenticated: true,
    accessToken: 'token-1',
    excludedDocumentIds: ['id-1'],
    userId: '1',
  });
  expect(mockReplace).toHaveBeenCalledWith('/doc/resolved-root-id');
  expect(mockRefresh).toHaveBeenCalled();
  expect(mockRefreshTrash).toHaveBeenCalled();
});

it('shows restore button for child document in trash when trashHasMore is true and parent is not in trash', async () => {
  const trashedChildDoc = {
    id: 'child-trash-id',
    parentId: 'active-parent-id',
    meta: {
      title: 'Trashed Child Doc',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      deletedAt: '2024-01-02T00:00:00.000Z',
    },
  };

  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: [trashedChildDoc],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: true,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.restoreCloudDocumentFromTrash as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /workspace options/i }));
  await user.click(screen.getByRole('menuitem', { name: /^Trash$/i }));

  const restoreBtn = screen.getByRole('button', { name: /Restore Trashed Child Doc/i });
  expect(restoreBtn).toBeInTheDocument();
  await user.click(restoreBtn);

  await waitFor(() => {
    expect(documentService.restoreCloudDocumentFromTrash).toHaveBeenCalledWith(
      'child-trash-id',
      'token-1'
    );
  });
});

it('moves an owner-shared document to trash from shared section row actions menu', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-owner-1',
        relationship: 'owner',
        accessLevel: 'OWNER',
        meta: {
          title: 'Owner Shared Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.moveCloudDocumentToTrash as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(screen.getByRole('button', { name: /Document actions for Owner Shared Doc/i }));
  await user.click(screen.getByRole('menuitem', { name: /Move to Trash/i }));

  await waitFor(() => {
    expect(documentService.moveCloudDocumentToTrash).toHaveBeenCalledWith(
      'shared-owner-1',
      'token-1'
    );
  });
  expect(mockRefresh).toHaveBeenCalled();
  expect(mockRefreshTrash).toHaveBeenCalled();
});

it('offers Leave page to a page creator who stepped below Can edit', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-owner-view',
        relationship: 'owner',
        accessLevel: 'VIEW',
        meta: {
          title: 'Demoted Creator Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  (documentService.leaveSharedDocument as jest.Mock).mockResolvedValue(undefined);
  const user = userEvent.setup();
  render(<Sidebar />);

  // A creator below Can edit cannot trash the page, but they still hold a normal
  // grant row and can leave it.
  expect(screen.getByText('Demoted Creator Doc')).toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: /Document actions for Demoted Creator Doc/i })
  );
  await user.click(screen.getByRole('menuitem', { name: /Leave shared document/i }));
  await waitFor(() => {
    expect(documentService.leaveSharedDocument).toHaveBeenCalledWith(
      'shared-owner-view',
      'token-1'
    );
  });
});

it('keeps Move to Trash for a page creator who still has edit access', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-owner-edit',
        relationship: 'owner',
        accessLevel: 'EDIT',
        meta: {
          title: 'Editor Creator Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.moveCloudDocumentToTrash as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(
    screen.getByRole('button', { name: /Document actions for Editor Creator Doc/i })
  );
  await user.click(screen.getByRole('menuitem', { name: /Move to Trash/i }));

  await waitFor(() => {
    expect(documentService.moveCloudDocumentToTrash).toHaveBeenCalledWith(
      'shared-owner-edit',
      'token-1'
    );
  });
});

it('lets collaborator leave shared document from shared section row actions menu', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-collab-1',
        relationship: 'collaborator',
        meta: {
          title: 'Collaborator Shared Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.leaveSharedDocument as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(
    screen.getByRole('button', { name: /Document actions for Collaborator Shared Doc/i })
  );
  await user.click(screen.getByRole('menuitem', { name: /Leave shared document/i }));

  await waitFor(() => {
    expect(documentService.leaveSharedDocument).toHaveBeenCalledWith('shared-collab-1', 'token-1');
  });
  expect(mockRefresh).toHaveBeenCalled();
});

it('resolves a replacement document when leaving the active shared document', async () => {
  (useParams as jest.Mock).mockReturnValue({ id: 'shared-collab-1' });
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-collab-1',
        relationship: 'collaborator',
        meta: {
          title: 'Collaborator Shared Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    hasMore: false,
    isShowingAll: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    canShowAll: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
  (documentService.leaveSharedDocument as jest.Mock).mockResolvedValue(undefined);

  const user = userEvent.setup();
  render(<Sidebar />);

  await user.click(
    screen.getByRole('button', { name: /Document actions for Collaborator Shared Doc/i })
  );
  await user.click(screen.getByRole('menuitem', { name: /Leave shared document/i }));

  expect(documentService.leaveSharedDocument).toHaveBeenCalledWith('shared-collab-1', 'token-1');

  await waitFor(() => {
    expect(resolveRootDocumentId).toHaveBeenCalledWith({
      isAuthenticated: true,
      accessToken: 'token-1',
      excludedDocumentIds: ['shared-collab-1'],
      userId: '1',
    });
    expect(mockReplace).toHaveBeenCalledWith('/doc/resolved-root-id');
  });
});

it('excludes shared documents from the private section', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      { id: 'id-1', relationship: 'owner' as const, parentId: null, meta: mockDocs[0].meta },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const documentListInitialState = documentListReducer(undefined, { type: '@@init' });
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
      documentList: {
        ...documentListInitialState,
        sharedWithMeDocuments: [
          { id: 'id-1', relationship: 'owner' as const, parentId: null, meta: mockDocs[0].meta },
        ],
      },
    },
  });

  render(<Sidebar />, store);

  // "Doc 1" is shared by the owner, so it must only appear in the Shared section
  expect(screen.getAllByRole('button', { name: 'Doc 1' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Untitled' })).toBeInTheDocument();
});

it('excludes shared documents from the private documents panel', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      { id: 'id-1', relationship: 'owner' as const, parentId: null, meta: mockDocs[0].meta },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const documentListInitialState = documentListReducer(undefined, { type: '@@init' });
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      sidebar: {
        ...sidebarReducer(undefined, { type: '@@init' }),
        panelMode: 'all' as const,
      },
      sidebarTree: {
        nodes: mockTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
      documentList: {
        ...documentListInitialState,
        sharedWithMeDocuments: [
          { id: 'id-1', relationship: 'owner' as const, parentId: null, meta: mockDocs[0].meta },
        ],
      },
    },
  });

  render(<Sidebar />, store);

  const dialog = screen.getByRole('dialog', { name: /Private documents/i });
  // "Doc 1" is shared by the owner, so it must not appear in the private panel
  expect(within(dialog).queryByRole('button', { name: 'Doc 1' })).not.toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: 'Untitled' })).toBeInTheDocument();
});

it('floats a nested owner-shared document whose parent is not shared', async () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'id-3',
        relationship: 'owner' as const,
        parentId: 'id-1',
        meta: {
          title: 'Nested Shared Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const nestedTreeNodes = {
    ...mockTreeNodes,
    'id-1': {
      ...mockTreeNodes['id-1'],
      title: 'Parent Doc',
      isExpanded: true,
      hasChildren: false,
      children: [],
    },
  };

  const documentListInitialState = documentListReducer(undefined, { type: '@@init' });
  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
      documentList: documentListReducer,
    },
    preloadedState: {
      sidebarTree: {
        nodes: nestedTreeNodes,
        rootIds: ['id-1', 'id-2'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
      documentList: documentListInitialState,
    },
  });

  render(<Sidebar />, store);

  // The parent is not shared, so the nested page has no place in the Private tree
  // and floats at the root of the Shared section exactly once.
  expect(screen.getAllByRole('button', { name: 'Nested Shared Doc' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Parent Doc' })).toBeInTheDocument();
  expect(screen.queryByText('No shared documents')).not.toBeInTheDocument();
});

it('shows "Show More" in the private section only when more than 7 root documents exist', async () => {
  const user = userEvent.setup();
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const manyRootIds = Array.from({ length: 9 }, (_, i) => `root-${i + 1}`);
  const manyNodes = Object.fromEntries(
    manyRootIds.map((id, i) => [id, { ...mockTreeNodes['id-1'], id, title: `Doc ${i + 1}` }])
  );

  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      sidebarTree: {
        nodes: manyNodes,
        rootIds: manyRootIds,
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  });

  render(<Sidebar />, store);

  const showMoreButton = await screen.findByRole('button', { name: /Show all documents/i });
  for (let i = 1; i <= 7; i += 1) {
    expect(screen.getByRole('button', { name: `Doc ${i}` })).toBeInTheDocument();
  }
  expect(screen.queryByRole('button', { name: 'Doc 8' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Doc 9' })).not.toBeInTheDocument();
  await user.click(showMoreButton);
  expect(mockShowAllDocuments).toHaveBeenCalledTimes(1);
});

it('keeps the open document visible when it sorts past the visible root limit', async () => {
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const manyRootIds = Array.from({ length: 9 }, (_, i) => `root-${i + 1}`);
  const manyNodes = Object.fromEntries(
    manyRootIds.map((id, i) => [id, { ...mockTreeNodes['id-1'], id, title: `Doc ${i + 1}` }])
  );
  (useParams as jest.Mock).mockReturnValue({ id: 'root-9' });

  const store = configureStore({
    reducer: {
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      sidebarTree: {
        nodes: manyNodes,
        rootIds: manyRootIds,
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    },
  });

  render(<Sidebar />, store);

  expect(await screen.findByRole('button', { name: 'Doc 9' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Doc 1' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Doc 7' })).not.toBeInTheDocument();
});

it('does not show "Show More" in the private section when at most 7 root documents exist', () => {
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  render(<Sidebar />);

  expect(screen.queryByRole('button', { name: /Show all documents/i })).not.toBeInTheDocument();
});

it('does not show "Show More" in the shared section when at most 7 root documents exist and nothing more is available', () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });

  (useDocumentList as jest.Mock).mockReturnValue({
    documents: mockDocs,
    sharedDocuments: [
      {
        id: 'shared-collab-1',
        relationship: 'collaborator' as const,
        meta: {
          title: 'Collaborator Shared Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  render(<Sidebar />);

  expect(
    screen.queryByRole('button', { name: /Show all shared documents/i })
  ).not.toBeInTheDocument();
});

it('renders the "Add a document inside" button for a collaborator document with EDIT access', () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: [],
    sharedDocuments: [
      {
        id: 'collab-edit-doc',
        relationship: 'collaborator' as const,
        accessLevel: 'EDIT' as const,
        parentId: null,
        meta: {
          title: 'Collab Edit Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const customStore = configureStore({
    reducer: {
      auth: authReducer,
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      sharedTree: {
        nodes: {
          'collab-edit-doc': {
            id: 'collab-edit-doc',
            title: 'Collab Edit Doc',
            parentId: null,
            orderKey: 'shared:collab-edit-doc',
            hasChildren: false,
            effectiveAccessLevel: 'EDIT' as const,
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: false,
            createdAt: '2024-01-01T10:00:00Z',
            updatedAt: '2024-01-01T11:00:00Z',
          },
        },
        rootIds: ['collab-edit-doc'],
      },
    },
  });

  render(<Sidebar />, customStore);

  expect(screen.getByRole('button', { name: /Add a document inside/i })).toBeInTheDocument();
});

it('does not render the "Add a document inside" button for a collaborator document with VIEW access', () => {
  (useAuth as jest.Mock).mockReturnValue({
    user: {
      displayName: 'Alice',
      id: '1',
      email: 'a@b.com',
      avatarUrl: null,
    },
    isAuthenticated: true,
    accessToken: 'token-1',
    logout: mockLogout,
  });
  (useDocumentList as jest.Mock).mockReturnValue({
    documents: [],
    sharedDocuments: [
      {
        id: 'collab-view-doc',
        relationship: 'collaborator' as const,
        accessLevel: 'VIEW' as const,
        parentId: null,
        meta: {
          title: 'Collab View Doc',
          updatedAt: '2024-01-01T11:00:00Z',
          createdAt: '2024-01-01T10:00:00Z',
        },
      },
    ],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });

  const customStore = configureStore({
    reducer: {
      auth: authReducer,
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      sharedTree: {
        nodes: {
          'collab-view-doc': {
            id: 'collab-view-doc',
            title: 'Collab View Doc',
            parentId: null,
            orderKey: 'shared:collab-view-doc',
            hasChildren: false,
            effectiveAccessLevel: 'VIEW' as const,
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: false,
            createdAt: '2024-01-01T10:00:00Z',
            updatedAt: '2024-01-01T11:00:00Z',
          },
        },
        rootIds: ['collab-view-doc'],
      },
    },
  });

  render(<Sidebar />, customStore);

  expect(screen.queryByRole('button', { name: /Add a document inside/i })).not.toBeInTheDocument();
});

// ---------------------------------------------------------------------------
// Guest (anonymous share-link) shared section
// ---------------------------------------------------------------------------

type GuestTreeNode = {
  id: string;
  title: string;
  parentId: string | null;
  orderKey: string;
  hasChildren: boolean;
  effectiveAccessLevel: 'VIEW' | 'COMMENT' | 'EDIT' | 'OWNER';
  isExpanded: boolean;
  isLoading: boolean;
  children: string[];
  childrenLoaded: boolean;
  createdAt: string;
  updatedAt: string;
};

function makeGuestNode(overrides: Partial<GuestTreeNode> & { id: string }): GuestTreeNode {
  return {
    title: overrides.id,
    parentId: null,
    orderKey: `shared:${overrides.id}`,
    hasChildren: false,
    effectiveAccessLevel: 'VIEW',
    isExpanded: false,
    isLoading: false,
    children: [],
    childrenLoaded: true,
    createdAt: '2024-01-01T10:00:00Z',
    updatedAt: '2024-01-01T11:00:00Z',
    ...overrides,
  };
}

/** Guest store: no account, so the Shared section is the only tree in play. */
function makeGuestStore(options: {
  sharedNodes?: Record<string, GuestTreeNode>;
  sharedRootIds?: string[];
  privateNodes?: Record<string, GuestTreeNode>;
  privateRootIds?: string[];
}) {
  return configureStore({
    reducer: {
      auth: authReducer,
      sidebar: sidebarReducer,
      sidebarTree: sidebarTreeReducer,
      sharedTree: sharedTreeReducer,
      spaceTree: spaceTreeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      sidebarTree: {
        nodes: options.privateNodes ?? {},
        rootIds: options.privateRootIds ?? [],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
      sharedTree: {
        nodes: options.sharedNodes ?? {},
        rootIds: options.sharedRootIds ?? [],
      },
    },
  });
}

function mockGuestAuth() {
  (useAuth as jest.Mock).mockReturnValue({
    user: null,
    isAuthenticated: false,
    accessToken: null,
    logout: mockLogout,
  });
}

function makeGuestDocumentList(documents: unknown[] = []) {
  (useDocumentList as jest.Mock).mockReturnValue({
    documents,
    sharedDocuments: [],
    trashedDocuments: [],
    isLoading: false,
    isSharedLoading: false,
    isLoadingMore: false,
    isSharedLoadingMore: false,
    hasMore: false,
    sharedHasMore: false,
    isShowingAll: false,
    isShowingAllShared: false,
    isTrashLoading: false,
    isTrashLoadingMore: false,
    trashHasMore: false,
    refresh: mockRefresh,
    refreshTrash: mockRefreshTrash,
    showAllDocuments: mockShowAllDocuments,
    showAllSharedDocuments: mockShowAllSharedDocuments,
    showTrashDocuments: mockShowTrashDocuments,
    loadMore: mockLoadMore,
    loadMoreSharedDocuments: mockLoadMoreSharedDocuments,
    loadMoreTrashDocuments: mockLoadMoreTrashDocuments,
  });
}

it('expands a guest shared document through the anonymous children endpoint', async () => {
  const user = userEvent.setup();
  mockGuestAuth();
  makeGuestDocumentList();
  (useParams as jest.Mock).mockReturnValue({ id: 'guest-root' });
  (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
    {
      id: 'guest-root',
      title: 'Guest Root',
      parentId: null,
      orderKey: 'order-root',
      accessLevel: 'VIEW',
    },
  ]);
  (documentService.listPublicChildren as jest.Mock).mockResolvedValue({
    items: [makeGuestNode({ id: 'guest-child', title: 'Guest Child', parentId: 'guest-root' })],
    page: 0,
    size: 50,
    totalElements: 1,
    totalPages: 1,
    hasMore: false,
  });

  // The guest tree lives inside the sidebar's unified DnD context, so its rows
  // route through sidebarTreeApi: expanding there must not reach for the
  // authenticated children endpoint, which has no token and answers empty.
  const store = makeGuestStore({
    sharedNodes: {
      'guest-root': makeGuestNode({ id: 'guest-root', title: 'Guest Root', hasChildren: true }),
    },
    sharedRootIds: ['guest-root'],
  });

  render(<Sidebar />, store);

  await user.click(screen.getAllByRole('button', { name: 'Expand' })[0]);

  await waitFor(() => {
    expect(documentService.listPublicChildren).toHaveBeenCalledWith('guest-root', 0, 50);
  });
  expect(documentService.listChildTreeNodes).not.toHaveBeenCalled();
  expect(await screen.findByRole('button', { name: /Guest Child/i })).toBeInTheDocument();
});

it('shows the Shared section skeleton while guest roots are still loading', () => {
  mockGuestAuth();
  makeGuestDocumentList();
  (useParams as jest.Mock).mockReturnValue({ id: 'guest-pending' });
  // Never resolves: the guest section stays in its first-load state.
  (documentService.getDocumentBreadcrumbs as jest.Mock).mockImplementation(
    () => new Promise(() => {})
  );

  const { container } = render(<Sidebar />, makeGuestStore({}));

  expect(screen.getByRole('button', { name: /Shared/i })).toBeInTheDocument();
  expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
  expect(screen.queryByText('No shared documents')).not.toBeInTheDocument();
});

it('hides the \"Add a document inside\" button from a guest with EDIT access', async () => {
  mockGuestAuth();
  makeGuestDocumentList();

  const store = makeGuestStore({
    sharedNodes: {
      'guest-edit-doc': makeGuestNode({
        id: 'guest-edit-doc',
        title: 'Guest Edit Doc',
        effectiveAccessLevel: 'EDIT',
      }),
    },
    sharedRootIds: ['guest-edit-doc'],
  });

  render(<Sidebar />, store);

  expect(screen.getByRole('button', { name: /Guest Edit Doc/i })).toBeInTheDocument();
  // Creating inside someone else's tree needs an account, so the button that
  // used to no-op is gone.
  expect(screen.queryByRole('button', { name: /Add a document inside/i })).not.toBeInTheDocument();
});

it('does not render a private section for a guest', () => {
  mockGuestAuth();
  makeGuestDocumentList();

  const store = makeGuestStore({
    privateNodes: {
      'local-owner-doc': makeGuestNode({
        id: 'local-owner-doc',
        title: 'Local Owner Doc',
        effectiveAccessLevel: 'OWNER',
      }),
    },
    privateRootIds: ['local-owner-doc'],
  });

  render(<Sidebar />, store);

  // Guests have no private workspace: creating documents needs an account, so
  // only the Shared section (share-link documents) is offered.
  expect(screen.queryByRole('button', { name: /Private/i })).not.toBeInTheDocument();
  expect(screen.queryByText('Local Owner Doc')).not.toBeInTheDocument();
});

it('marks guest shared rows as non-draggable', () => {
  mockGuestAuth();
  makeGuestDocumentList();

  const store = makeGuestStore({
    sharedNodes: {
      'guest-edit-doc': makeGuestNode({
        id: 'guest-edit-doc',
        title: 'Guest Edit Doc',
        effectiveAccessLevel: 'EDIT',
      }),
    },
    sharedRootIds: ['guest-edit-doc'],
  });

  render(<Sidebar />, store);

  // A drag would land on a move endpoint that requires a token; dnd-kit marks
  // the disabled draggable, so the guest never gets a drop line to follow.
  expect(screen.getByRole('button', { name: /Guest Edit Doc/i })).toHaveAttribute(
    'aria-disabled',
    'true'
  );
});

it('renders the account menu outside the scrollable tree container', () => {
  render(<Sidebar />);

  const accountButton = screen.getByRole('button', { name: /Alice/i });
  const accountFooter = accountButton.closest('div.border-t');
  expect(accountFooter).toBeInTheDocument();

  // The scrollable container is a preceding sibling, not an ancestor of the profile footer
  const scrollContainer = accountFooter?.previousElementSibling;
  expect(scrollContainer).toHaveClass('overflow-y-auto');
  expect(scrollContainer?.contains(accountButton)).toBe(false);
});

describe('panel tree search filtering', () => {
  it('skips ids that the loaded tree does not contain and keeps ancestors of matches', () => {
    const nodes = {
      root: {
        id: 'root',
        title: 'Root',
        parentId: null,
        children: ['child'],
      },
      child: {
        id: 'child',
        title: 'Matching child',
        parentId: 'root',
        children: [],
      },
    } as never;

    const visible = collectMatchingTreeIds(nodes, ['missing', 'root'], 'matching');

    expect([...visible]).toEqual(['child', 'root']);
  });

  it('visits every sibling instead of stopping at the first matching child', () => {
    const nodes = {
      root: {
        id: 'root',
        title: 'Root',
        parentId: null,
        children: ['match-1', 'match-2'],
      },
      'match-1': {
        id: 'match-1',
        title: 'Match one',
        parentId: 'root',
        children: [],
      },
      'match-2': {
        id: 'match-2',
        title: 'Match two',
        parentId: 'root',
        children: [],
      },
    } as never;

    const visible = collectMatchingTreeIds(nodes, ['root'], 'match');

    expect([...visible].sort()).toEqual(['match-1', 'match-2', 'root']);
  });

  it('matches an untitled node by its Untitled fallback', () => {
    const nodes = {
      root: {
        id: 'root',
        title: '',
        parentId: null,
        children: [],
      },
    } as never;

    expect([...collectMatchingTreeIds(nodes, ['root'], 'untitled')]).toEqual(['root']);
  });
});

describe('shared section row actions', () => {
  it('trashes a local entry and leaves a collaborator', () => {
    expect(resolveSharedRowAction({ id: 'local' } as never)).toBe('move-to-trash');
    expect(resolveSharedRowAction({ relationship: 'collaborator' } as never)).toBe('leave-shared');
  });

  it('lets an owner trash only while they can still edit', () => {
    expect(resolveSharedRowAction({ relationship: 'owner', accessLevel: 'OWNER' } as never)).toBe(
      'move-to-trash'
    );
    expect(resolveSharedRowAction({ relationship: 'owner', accessLevel: 'EDIT' } as never)).toBe(
      'move-to-trash'
    );
    expect(resolveSharedRowAction({ relationship: 'owner', accessLevel: 'VIEW' } as never)).toBe(
      'leave-shared'
    );
  });

  it('keeps a nested shared-node row in the trash action', () => {
    expect(
      resolveSharedPanelTreeAction(true, {
        parentId: 'parent',
        effectiveAccessLevel: 'EDIT',
      } as never)
    ).toBe('move-to-trash');
    expect(
      resolveSharedPanelTreeAction(true, {
        parentId: null,
        effectiveAccessLevel: 'OWNER',
      } as never)
    ).toBe('move-to-trash');
    expect(
      resolveSharedPanelTreeAction(true, {
        parentId: null,
        effectiveAccessLevel: 'VIEW',
      } as never)
    ).toBe('leave-shared');
    expect(resolveSharedPanelTreeAction(false, undefined)).toBe('move-to-trash');
  });

  it('uses the shared row rule only in the shared panel', () => {
    expect(resolveSharedPanelAction(false, { id: 'local' } as never)).toBe('move-to-trash');
    expect(resolveSharedPanelAction(true, { id: 'local' } as never)).toBe('move-to-trash');
    expect(resolveSharedPanelAction(true, { relationship: 'collaborator' } as never)).toBe(
      'leave-shared'
    );
  });
});
