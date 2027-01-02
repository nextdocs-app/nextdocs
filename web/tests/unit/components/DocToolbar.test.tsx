import { render as baseRender, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { Provider } from 'react-redux';
import { combineReducers, configureStore } from '@reduxjs/toolkit';
import { DocToolbar } from '../../../components/DocToolbar';
import sidebarReducer from '../../../stores/sidebar/sidebar.slice';
import sidebarTreeReducer from '../../../stores/sidebarTree/sidebarTree.slice';
import sharedTreeReducer from '../../../stores/sharedTree/sharedTree.slice';
import spaceTreeReducer from '../../../stores/spaceTree/spaceTree.slice';
import authReducer from '../../../stores/auth/auth.slice';
import themeReducer from '../../../stores/theme/theme.slice';
import { documentService } from '../../../services/document.service';
import { OFFLINE_DOCUMENT_SELECT_EVENT } from '../../../lib/offline-navigation.util';

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
    prefetch: jest.fn(),
  }),
}));

jest.mock('../../../components/SharePanel', () => ({
  SharePanel: (props: { canManageSharing?: boolean; isOpen?: boolean; documentId?: string }) => (
    <div
      data-testid="share-panel"
      data-can-manage-sharing={String(props.canManageSharing)}
      data-is-open={String(props.isOpen)}
      data-document-id={props.documentId}
    />
  ),
}));

jest.mock('../../../services/document.service', () => ({
  DocumentServiceApiError: class DocumentServiceApiError extends Error {
    status: number;

    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  documentService: {
    getDocumentBreadcrumbs: jest.fn().mockResolvedValue([]),
    listViewers: jest.fn().mockResolvedValue([]),
    recordView: jest.fn().mockResolvedValue(undefined),
  },
}));

// The toolbar reads the resolved theme for its menu surface.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: jest.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(),
    removeListener: jest.fn(),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

const testReducers = {
  sidebar: sidebarReducer,
  sidebarTree: sidebarTreeReducer,
  sharedTree: sharedTreeReducer,
  spaceTree: spaceTreeReducer,
  auth: authReducer,
  theme: themeReducer,
};

const testRootReducer = combineReducers(testReducers);

type TestRootState = ReturnType<typeof testRootReducer>;

function createTestStore(preloadedState?: Partial<TestRootState>) {
  return configureStore({
    reducer: testRootReducer,
    preloadedState,
  });
}

function renderWithStore(
  ui: React.ReactElement,
  preloadedState?: Partial<TestRootState> | ReturnType<typeof createTestStore>
) {
  const store =
    preloadedState && 'dispatch' in preloadedState
      ? (preloadedState as ReturnType<typeof createTestStore>)
      : createTestStore(preloadedState);
  return {
    ...baseRender(<Provider store={store}>{ui}</Provider>),
    store,
  };
}

describe('DocToolbar trash notice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the restore action for users who can manage the trashed document', () => {
    const onRestore = jest.fn();

    renderWithStore(
      <DocToolbar
        documentId="doc-1"
        isShareEnabled={false}
        isOffline={false}
        showTrashNotice
        canManageTrash
        onRestore={onRestore}
      />
    );

    expect(screen.getByText(/This document is in the trash\./)).toBeInTheDocument();
    const restoreButton = screen.getByRole('button', { name: 'Restore' });
    expect(restoreButton).toBeInTheDocument();

    fireEvent.click(restoreButton);
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it('shows the read-only notice without a restore action for viewers and commenters', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-1"
        isShareEnabled={false}
        isOffline={false}
        showTrashNotice
        canManageTrash={false}
        onRestore={jest.fn()}
      />
    );

    expect(
      screen.getByText(/read-only access and can view it, but only people with edit access/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
  });

  it('shows the trash notice without a restore action when canManageTrash is true but onRestore is undefined', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-1"
        isShareEnabled={false}
        isOffline={false}
        showTrashNotice
        canManageTrash
      />
    );

    expect(screen.getByText(/This document is in the trash\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
  });

  it('shows no trash notice when the document is not trashed', () => {
    renderWithStore(<DocToolbar documentId="doc-1" isShareEnabled={false} isOffline={false} />);

    expect(screen.queryByText(/This document is in the/)).not.toBeInTheDocument();
  });
});

describe('DocToolbar hierarchy breadcrumbs (Notion-style)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders a single root document title when there are no ancestors', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-1"
        documentTitle="My Solo Doc"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    const nav = screen.getByRole('navigation', { name: 'Document hierarchy' });
    expect(nav).toBeInTheDocument();
    expect(screen.getByText('My Solo Doc')).toBeInTheDocument();
  });

  it('renders multi-level hierarchy from local Redux tree nodes', () => {
    const preloadedState = {
      sidebarTree: {
        nodes: {
          'root-doc': {
            id: 'root-doc',
            title: 'Engineering Wiki',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: true,
            isLoading: false,
            children: ['parent-doc'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          'parent-doc': {
            id: 'parent-doc',
            title: 'Frontend Architecture',
            parentId: 'root-doc',
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: true,
            isLoading: false,
            children: ['doc-child'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          'doc-child': {
            id: 'doc-child',
            title: 'Toolbar Component',
            parentId: 'parent-doc',
            orderKey: 'a0',
            hasChildren: false,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
        rootIds: ['root-doc'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    };

    renderWithStore(
      <DocToolbar
        documentId="doc-child"
        documentTitle="Toolbar Component"
        isShareEnabled={false}
        isOffline={false}
      />,
      preloadedState
    );

    expect(screen.getByText('Engineering Wiki')).toBeInTheDocument();
    expect(screen.getByText('Frontend Architecture')).toBeInTheDocument();
    expect(screen.getByText('Toolbar Component')).toBeInTheDocument();
  });

  it('allows clicking an ancestor to navigate to that document', async () => {
    const user = userEvent.setup();
    const onNavigateDocument = jest.fn();

    const preloadedState = {
      sidebarTree: {
        nodes: {
          'root-doc': {
            id: 'root-doc',
            title: 'Parent Project',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: true,
            isLoading: false,
            children: ['doc-child'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          'doc-child': {
            id: 'doc-child',
            title: 'Current Feature',
            parentId: 'root-doc',
            orderKey: 'a0',
            hasChildren: false,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
        rootIds: ['root-doc'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    };

    renderWithStore(
      <DocToolbar
        documentId="doc-child"
        documentTitle="Current Feature"
        onNavigateDocument={onNavigateDocument}
        isShareEnabled={false}
        isOffline={false}
      />,
      preloadedState
    );

    const ancestorButton = screen.getByRole('button', { name: /Parent Project/i });
    expect(ancestorButton).toBeInTheDocument();

    await user.click(ancestorButton);
    expect(onNavigateDocument).toHaveBeenCalledWith('root-doc');
  });

  it('navigates with router.push when onNavigateDocument is not provided', async () => {
    const user = userEvent.setup();

    const preloadedState = {
      sidebarTree: {
        nodes: {
          'root-doc': {
            id: 'root-doc',
            title: 'Main Folder',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: true,
            isLoading: false,
            children: ['doc-child'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          'doc-child': {
            id: 'doc-child',
            title: 'Sub Page',
            parentId: 'root-doc',
            orderKey: 'a0',
            hasChildren: false,
            effectiveAccessLevel: 'OWNER' as const,
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        },
        rootIds: ['root-doc'],
        isRootLoading: false,
        rootHasMore: false,
        rootPage: 0,
      },
    };

    renderWithStore(
      <DocToolbar
        documentId="doc-child"
        documentTitle="Sub Page"
        isShareEnabled={false}
        isOffline={false}
      />,
      preloadedState
    );

    const ancestorButton = screen.getByRole('button', { name: /Main Folder/i });
    await user.click(ancestorButton);

    expect(mockPush).toHaveBeenCalledWith('/doc/root-doc');
  });

  it('collapses deep hierarchies (>3 levels) into an ellipsis menu', async () => {
    const user = userEvent.setup();
    const onNavigateDocument = jest.fn();

    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      { id: 'doc-1', title: 'Workspace Root', parentId: null },
      { id: 'doc-2', title: 'Department', parentId: 'doc-1' },
      { id: 'doc-3', title: 'Project X', parentId: 'doc-2' },
      { id: 'doc-4', title: 'Specifications', parentId: 'doc-3' },
      { id: 'doc-5', title: 'Current Page', parentId: 'doc-4' },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-5"
        documentTitle="Current Page"
        onNavigateDocument={onNavigateDocument}
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Workspace Root')).toBeInTheDocument();
      expect(screen.getByText('Specifications')).toBeInTheDocument();
      expect(screen.getByText('Current Page')).toBeInTheDocument();
    });

    // The intermediate levels should be collapsed behind the ellipsis button
    const ellipsisButton = screen.getByRole('button', {
      name: 'Show intermediate parent documents',
    });
    expect(ellipsisButton).toBeInTheDocument();

    // Click ellipsis to open menu
    await user.click(ellipsisButton);

    expect(screen.getByRole('menuitem', { name: /Department/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Project X/i })).toBeInTheDocument();

    // Click intermediate document in menu
    await user.click(screen.getByRole('menuitem', { name: /Project X/i }));
    expect(onNavigateDocument).toHaveBeenCalledWith('doc-3');
  });

  it('closes the collapsed ancestor menu on Escape', async () => {
    const user = userEvent.setup();

    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      { id: 'doc-1', title: 'Workspace Root', parentId: null },
      { id: 'doc-2', title: 'Department', parentId: 'doc-1' },
      { id: 'doc-3', title: 'Project X', parentId: 'doc-2' },
      { id: 'doc-4', title: 'Specifications', parentId: 'doc-3' },
      { id: 'doc-5', title: 'Current Page', parentId: 'doc-4' },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-5"
        documentTitle="Current Page"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => expect(screen.getByText('Workspace Root')).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Show intermediate parent documents' }));
    expect(screen.getByRole('menuitem', { name: /Department/i })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menuitem', { name: /Department/i })).not.toBeInTheDocument();
  });

  it('updates the active document title reactively in breadcrumbs', () => {
    const { rerender } = renderWithStore(
      <DocToolbar
        documentId="doc-1"
        documentTitle="Original Title"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    expect(screen.getByText('Original Title')).toBeInTheDocument();

    rerender(
      <Provider store={createTestStore()}>
        <DocToolbar
          documentId="doc-1"
          documentTitle="Updated Live Title"
          isShareEnabled={false}
          isOffline={false}
        />
      </Provider>
    );

    expect(screen.getByText('Updated Live Title')).toBeInTheDocument();
  });

  it('does not display private parent documents when collaborator only has access to child', async () => {
    // Server returns only the accessible portion of the hierarchy
    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      { id: 'doc-shared-child', title: 'Shared Child Doc', parentId: null },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-shared-child"
        documentTitle="Shared Child Doc"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Shared Child Doc')).toBeInTheDocument();
    });

    expect(screen.queryByText('Secret Org Root')).not.toBeInTheDocument();
    expect(screen.queryByText('Secret Parent Folder')).not.toBeInTheDocument();
  });

  it('displays hierarchy starting from shared ancestor when collaborator has access from parent level', async () => {
    // Collaborator has access from Project level down to Task
    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      { id: 'doc-shared-parent', title: 'Shared Project', parentId: null },
      { id: 'doc-child-task', title: 'Task Details', parentId: 'doc-shared-parent' },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-child-task"
        documentTitle="Task Details"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Shared Project')).toBeInTheDocument();
      expect(screen.getByText('Task Details')).toBeInTheDocument();
    });

    // Unshared higher-level root must not be visible
    expect(screen.queryByText('Secret Company Root')).not.toBeInTheDocument();
  });

  it('dispatches OFFLINE_DOCUMENT_SELECT_EVENT when navigating in offline mode', async () => {
    const user = userEvent.setup();
    const offlineEventSpy = jest.fn();
    window.addEventListener(OFFLINE_DOCUMENT_SELECT_EVENT, offlineEventSpy);

    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      { id: 'doc-offline-parent', title: 'Parent Offline Doc', parentId: null },
      { id: 'doc-offline-child', title: 'Child Offline Doc', parentId: 'doc-offline-parent' },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-offline-child"
        documentTitle="Child Offline Doc"
        isShareEnabled={false}
        isOffline={true}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Parent Offline Doc')).toBeInTheDocument();
    });

    const parentButton = screen.getByRole('button', { name: /Parent Offline Doc/i });
    await user.click(parentButton);

    expect(offlineEventSpy).toHaveBeenCalledTimes(1);
    expect(offlineEventSpy.mock.calls[0][0].detail).toEqual({ id: 'doc-offline-parent' });
    expect(mockPush).not.toHaveBeenCalled();

    window.removeEventListener(OFFLINE_DOCUMENT_SELECT_EVENT, offlineEventSpy);
  });

  it('falls back gracefully to single document breadcrumb when service rejects with an error', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (documentService.getDocumentBreadcrumbs as jest.Mock).mockRejectedValue(
      new Error('403 Forbidden')
    );

    renderWithStore(
      <DocToolbar
        documentId="doc-err"
        documentTitle="Isolated Document"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Isolated Document')).toBeInTheDocument();
    });

    warnSpy.mockRestore();
  });

  it('renders Open "title" tooltips and aria-labels on ancestor buttons and no tooltip on active page', async () => {
    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      { id: 'doc-parent', title: 'Parent Workspace', parentId: null },
      { id: 'doc-current', title: 'Active Page', parentId: 'doc-parent' },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-current"
        documentTitle="Active Page"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Parent Workspace')).toBeInTheDocument();
      expect(screen.getByText('Active Page')).toBeInTheDocument();
    });

    const parentButton = screen.getByRole('button', { name: 'Open "Parent Workspace"' });
    expect(parentButton).toHaveAttribute('title', 'Open "Parent Workspace"');
    expect(parentButton).toHaveAttribute('aria-label', 'Open "Parent Workspace"');

    const activeItem = screen.getByText('Active Page').closest('span[aria-current="page"]');
    expect(activeItem).toBeInTheDocument();
    expect(activeItem).not.toHaveAttribute('title');
  });

  it('renders space in breadcrumbs when document belongs to a space from server', async () => {
    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      {
        id: 'doc-in-space',
        title: 'Project Roadmap',
        parentId: null,
        space: {
          id: 'space-eng',
          name: 'Engineering',
          icon: { type: 'builtin', value: 'layers', color: 'blue' },
        },
      },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-in-space"
        documentTitle="Project Roadmap"
        isShareEnabled={false}
        isOffline={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Space "Engineering"' })).toBeInTheDocument();
      expect(screen.getByText('Engineering')).toBeInTheDocument();
      expect(screen.getByText('Project Roadmap')).toBeInTheDocument();
    });
  });

  it('renders space in breadcrumbs from local Redux tree nodes', () => {
    const preloadedState = {
      spaceTree: {
        trees: {
          'space-prod': {
            nodes: {
              'doc-root': {
                id: 'doc-root',
                title: 'Product Specs',
                parentId: null,
                orderKey: 'a0',
                hasChildren: false,
                effectiveAccessLevel: 'OWNER' as const,
                isExpanded: false,
                isLoading: false,
                children: [],
                childrenLoaded: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
              },
            },
            rootIds: ['doc-root'],
            isRootLoading: false,
          },
        },
        spaces: {
          'space-prod': {
            id: 'space-prod',
            name: 'Product',
            icon: { type: 'emoji', value: '🚀' } as const,
          },
        },
      },
    };

    renderWithStore(
      <DocToolbar
        documentId="doc-root"
        documentTitle="Product Specs"
        isShareEnabled={false}
        isOffline={false}
      />,
      preloadedState
    );

    expect(screen.getByRole('button', { name: 'Space "Product"' })).toBeInTheDocument();
    expect(screen.getByText('Product')).toBeInTheDocument();
    expect(screen.getByText('Product Specs')).toBeInTheDocument();
  });

  it('expands collapsed sidebar and spaces section when space breadcrumb is clicked', async () => {
    const user = userEvent.setup();
    const store = createTestStore({
      sidebar: {
        isCollapsed: true,
        panelMode: null,
        searchQuery: '',
        isPrivateOpen: true,
        isSharedOpen: true,
        isSpacesOpen: false,
        expandedSpaceIds: [],
        docActionsAnchor: null,
        isMobileNavOpen: false,
      },
      spaceTree: {
        trees: {},
        spaces: {
          'space-1': {
            id: 'space-1',
            name: 'Operations',
            icon: null,
          },
        },
      },
    });

    (documentService.getDocumentBreadcrumbs as jest.Mock).mockResolvedValue([
      {
        id: 'doc-ops',
        title: 'Runbook',
        parentId: null,
        space: { id: 'space-1', name: 'Operations', icon: null },
      },
    ]);

    renderWithStore(
      <DocToolbar
        documentId="doc-ops"
        documentTitle="Runbook"
        isShareEnabled={false}
        isOffline={false}
      />,
      store
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Space "Operations"' })).toBeInTheDocument();
    });

    const spaceButton = screen.getByRole('button', { name: 'Space "Operations"' });
    await user.click(spaceButton);

    expect(store.getState().sidebar.isCollapsed).toBe(false);
    expect(store.getState().sidebar.isSpacesOpen).toBe(true);
  });
});

describe('DocToolbar sidebar toggle', () => {
  const closedSidebarState = {
    isCollapsed: true,
    panelMode: null,
    searchQuery: '',
    isPrivateOpen: true,
    isSharedOpen: true,
    isSpacesOpen: true,
    expandedSpaceIds: [],
    docActionsAnchor: null,
    isMobileNavOpen: false,
  };

  it('leaves the navigation toggle to the app shell', () => {
    renderWithStore(<DocToolbar documentId="doc-1" isShareEnabled={false} isOffline={false} />, {
      sidebar: closedSidebarState,
    });

    expect(screen.queryByRole('button', { name: 'Open sidebar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument();
  });
});

describe('DocToolbar share panel integration', () => {
  it('passes canManageSharing to SharePanel when isShareEnabled is true', async () => {
    const user = userEvent.setup();
    renderWithStore(
      <DocToolbar
        documentId="doc-test-share"
        isShareEnabled={true}
        canManageSharing={true}
        isOffline={false}
      />
    );

    const sharePanel = screen.getByTestId('share-panel');
    expect(sharePanel).toHaveAttribute('data-can-manage-sharing', 'true');
    expect(sharePanel).toHaveAttribute('data-is-open', 'false');

    const shareBtn = screen.getByRole('button', { name: /share/i });
    await user.click(shareBtn);

    expect(sharePanel).toHaveAttribute('data-is-open', 'true');
  });

  it('passes canManageSharing=false when not provided or false', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-test-share"
        isShareEnabled={true}
        canManageSharing={false}
        isOffline={false}
      />
    );

    const sharePanel = screen.getByTestId('share-panel');
    expect(sharePanel).toHaveAttribute('data-can-manage-sharing', 'false');
  });
});

describe('DocToolbar document actions menu', () => {
  it('opens from the top-right and offers version history only', async () => {
    const user = userEvent.setup();
    const onVersionHistoryToggle = jest.fn();

    renderWithStore(
      <DocToolbar
        documentId="doc-version-history"
        isShareEnabled={false}
        isOffline={false}
        canViewVersionHistory
        onVersionHistoryToggle={onVersionHistoryToggle}
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));

    const menu = screen.getByRole('menu', { name: 'Document actions' });
    expect(menu).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    expect(screen.queryByRole('menuitem', { name: 'Page width' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: /Version history/ }));
    expect(onVersionHistoryToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: 'Document actions' })).not.toBeInTheDocument();
  });

  it('opens a Page width submenu to the left and keeps menus open on selection', async () => {
    const user = userEvent.setup();
    const onPageWidthChange = jest.fn();

    renderWithStore(
      <DocToolbar
        documentId="doc-page-width"
        isShareEnabled={false}
        isOffline={false}
        pageWidth="DEFAULT"
        canEditPageWidth
        onPageWidthChange={onPageWidthChange}
        canViewVersionHistory
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));

    const widthItem = screen.getByRole('menuitem', { name: 'Page width' });
    expect(widthItem).toHaveAttribute('aria-haspopup', 'menu');
    expect(widthItem).toHaveAttribute('aria-expanded', 'false');
    expect(widthItem.parentElement).toHaveClass('hidden', 'lg:block');
    expect(screen.queryByRole('menu', { name: 'Page width' })).not.toBeInTheDocument();

    await user.click(widthItem);

    expect(widthItem).toHaveAttribute('aria-expanded', 'true');
    const submenu = screen.getByRole('menu', { name: 'Page width' });
    expect(submenu).toBeInTheDocument();
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(3);
    expect(screen.getByRole('menuitemradio', { name: 'Default' })).toHaveAttribute(
      'aria-checked',
      'true'
    );

    await user.click(screen.getByRole('menuitemradio', { name: 'Wide' }));

    expect(onPageWidthChange).toHaveBeenCalledWith('WIDE');
    expect(screen.getByRole('menu', { name: 'Document actions' })).toBeInTheDocument();
    expect(screen.getByRole('menu', { name: 'Page width' })).toBeInTheDocument();

    // First Escape closes only the submenu and returns focus to Page width.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Page width' })).not.toBeInTheDocument();
    expect(screen.getByRole('menu', { name: 'Document actions' })).toBeInTheDocument();
    expect(widthItem).toHaveFocus();

    // ArrowLeft opens the submenu on the checked option; ArrowDown/Home/End move focus.
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('menuitemradio', { name: 'Default' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: 'Wide' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitemradio', { name: 'Full' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitemradio', { name: 'Default' })).toHaveFocus();

    // ArrowRight returns to the parent row.
    await user.keyboard('{ArrowRight}');
    expect(screen.queryByRole('menu', { name: 'Page width' })).not.toBeInTheDocument();
    expect(widthItem).toHaveFocus();

    // Second Escape closes the main menu.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Document actions' })).not.toBeInTheDocument();
  });

  it('focuses the checked option when keyboard-activating an already open submenu', async () => {
    const user = userEvent.setup();

    renderWithStore(
      <DocToolbar
        documentId="doc-page-width-keyboard-open"
        isShareEnabled={false}
        isOffline={false}
        pageWidth="WIDE"
        canEditPageWidth
        onPageWidthChange={jest.fn()}
        canViewVersionHistory
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));
    const widthItem = screen.getByRole('menuitem', { name: 'Page width' });
    await user.click(widthItem);

    expect(screen.getByRole('menu', { name: 'Page width' })).toBeInTheDocument();
    expect(widthItem).toHaveFocus();

    // The submenu is already visible, so keyboard activation must still move
    // focus to its checked option instead of requiring a close/reopen first.
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('menuitemradio', { name: 'Wide' })).toHaveFocus();
  });

  it('closes the Page width submenu when hovering Version history', async () => {
    const user = userEvent.setup();

    renderWithStore(
      <DocToolbar
        documentId="doc-page-width-hover"
        isShareEnabled={false}
        isOffline={false}
        pageWidth="WIDE"
        canEditPageWidth
        onPageWidthChange={jest.fn()}
        canViewVersionHistory
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));
    await user.hover(screen.getByRole('menuitem', { name: 'Page width' }));
    expect(screen.getByRole('menu', { name: 'Page width' })).toBeInTheDocument();

    await user.hover(screen.getByRole('menuitem', { name: /Version history/ }));
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: 'Page width' })).not.toBeInTheDocument();
    });
  });

  it('closes the Page width submenu when the viewport drops below lg', async () => {
    const user = userEvent.setup();
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: query === '(min-width: 64rem)',
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          listeners.add(listener);
        },
        removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
          listeners.delete(listener);
        },
        dispatchEvent: jest.fn(),
      })),
    });

    try {
      renderWithStore(
        <DocToolbar
          documentId="doc-page-width-resize"
          isShareEnabled={false}
          isOffline={false}
          pageWidth="DEFAULT"
          canEditPageWidth
          onPageWidthChange={jest.fn()}
          canViewVersionHistory
        />
      );

      await user.click(screen.getByRole('button', { name: 'More document actions' }));
      await user.click(screen.getByRole('menuitem', { name: 'Page width' }));
      expect(screen.getByRole('menu', { name: 'Page width' })).toBeInTheDocument();

      for (const listener of listeners) {
        listener({ matches: false } as MediaQueryListEvent);
      }

      await waitFor(() => {
        expect(screen.getByRole('menu', { name: 'Document actions' })).toBeInTheDocument();
        expect(screen.queryByRole('menu', { name: 'Page width' })).not.toBeInTheDocument();
      });

      await user.keyboard('{Escape}');
      expect(screen.queryByRole('menu', { name: 'Document actions' })).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('keeps the main menu open when pressing inside the submenu and closes both on outside press', async () => {
    const user = userEvent.setup();

    renderWithStore(
      <DocToolbar
        documentId="doc-page-width-dismiss"
        isShareEnabled={false}
        isOffline={false}
        pageWidth="DEFAULT"
        canEditPageWidth
        onPageWidthChange={jest.fn()}
        canViewVersionHistory
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Page width' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Full' }));

    expect(screen.getByRole('menu', { name: 'Document actions' })).toBeInTheDocument();
    expect(screen.getByRole('menu', { name: 'Page width' })).toBeInTheDocument();

    await user.click(document.body);

    expect(screen.queryByRole('menu', { name: 'Page width' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menu', { name: 'Document actions' })).not.toBeInTheDocument();
  });

  it('keeps version history disabled when history cannot open', async () => {
    const user = userEvent.setup();

    renderWithStore(
      <DocToolbar
        documentId="doc-version-history"
        isShareEnabled={false}
        isOffline={false}
        canViewVersionHistory={false}
        onVersionHistoryToggle={jest.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));
    expect(screen.getByRole('menuitem', { name: /Version history/ })).toBeDisabled();
  });

  it('replaces the actions menu with the history controls slot', () => {
    const versionHistoryActionsRef = jest.fn();

    renderWithStore(
      <DocToolbar
        documentId="doc-version-history"
        isShareEnabled={false}
        isOffline={false}
        canViewVersionHistory
        isVersionHistoryOpen
        onVersionHistoryToggle={jest.fn()}
        versionHistoryActionsRef={versionHistoryActionsRef}
      />
    );

    expect(screen.queryByRole('button', { name: 'More document actions' })).not.toBeInTheDocument();
    expect(screen.getByTestId('version-history-toolbar-actions')).toBeInTheDocument();
    expect(versionHistoryActionsRef).toHaveBeenCalledWith(expect.any(HTMLDivElement));
  });

  it('closes the actions menu on Escape', async () => {
    const user = userEvent.setup();

    renderWithStore(
      <DocToolbar
        documentId="doc-version-history"
        isShareEnabled={false}
        isOffline={false}
        canViewVersionHistory
        onVersionHistoryToggle={jest.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'More document actions' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Document actions' })).not.toBeInTheDocument();
  });
});

describe('DocToolbar reader stack', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the viewer group beside Share when someone else has read it', async () => {
    (documentService.listViewers as jest.Mock).mockResolvedValue([
      {
        userId: 'user-2',
        displayName: 'Bob',
        avatarUrl: null,
        lastViewedAt: '2026-01-02T00:00:00Z',
      },
    ]);

    renderWithStore(<DocToolbar documentId="doc-readers" isShareEnabled isOffline={false} />, {
      auth: {
        user: {
          id: 'user-1',
          email: 'ada@example.com',
          displayName: 'Ada',
          avatarUrl: null,
        },
        accessToken: 'access-token',
        expiresAt: Date.now() + 60_000,
        lastSilentRefreshAt: null,
        sessionId: 0,
        isInitializing: false,
      },
    });

    expect(
      await screen.findByRole('group', { name: 'People who accessed this document' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "View Bob's profile" })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Document hierarchy' })).toHaveClass(
      'max-w-[calc(100vw-17rem)]'
    );
  });
});

describe('DocToolbar last edited label', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('reads a recent edit relatively', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-edited"
        isShareEnabled={false}
        isOffline={false}
        updatedAt={new Date(Date.now() - 5 * 60_000).toISOString()}
      />
    );

    expect(screen.getByText('Edited 5 mins ago')).toBeInTheDocument();
  });

  it('reads an older edit as a calendar date', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-06-15T12:00:00.000Z'));
    try {
      const updatedAt = '2026-01-05T00:00:00.000Z';
      renderWithStore(
        <DocToolbar
          documentId="doc-edited"
          isShareEnabled={false}
          isOffline={false}
          updatedAt={updatedAt}
        />
      );

      const expected = new Date(updatedAt).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
      });
      expect(screen.getByText(`Edited ${expected}`)).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows no label without an edit timestamp', () => {
    renderWithStore(
      <DocToolbar documentId="doc-edited" isShareEnabled={false} isOffline={false} />
    );

    expect(screen.queryByText(/^Edited /)).not.toBeInTheDocument();
  });
});

describe('DocToolbar comments toggle', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('opens the sidebar from the resting control', () => {
    const onCommentsToggle = jest.fn();
    renderWithStore(
      <DocToolbar
        documentId="doc-comments"
        isShareEnabled={false}
        isOffline={false}
        showCommentsButton
        onCommentsToggle={onCommentsToggle}
      />
    );

    const button = screen.getByRole('button', {
      name: 'Open comments sidebar. No open threads.',
    });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(button);
    expect(onCommentsToggle).toHaveBeenCalledTimes(1);
  });

  it('closes an open sidebar and counts its threads', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-comments"
        isShareEnabled={false}
        isOffline={false}
        showCommentsButton
        isCommentsSidebarOpen
        openCommentsCount={1}
        onCommentsToggle={jest.fn()}
      />
    );

    const button = screen.getByRole('button', {
      name: 'Close comments sidebar. 1 open thread.',
    });
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });

  it('disables the control when the page has no comment handler', () => {
    renderWithStore(
      <DocToolbar
        documentId="doc-comments"
        isShareEnabled={false}
        isOffline={false}
        showCommentsButton
      />
    );

    expect(
      screen.getByRole('button', { name: 'Open comments sidebar. No open threads.' })
    ).toBeDisabled();
  });
});
