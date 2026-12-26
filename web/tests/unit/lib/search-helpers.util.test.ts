import type { SidebarTreeNode } from '../../../types/tree.types';
import {
  buildLocalSearchHits,
  buildMatchSegments,
  EMPTY_SEARCH_FILTERS,
  formatRelativeSearchTime,
  formatSearchPlaceholder,
  getRecentDocumentIds,
  getScopeFilterCount,
  hasActiveSearchFilters,
  hasScopeFilters,
  isEditorLinkShortcutTarget,
  recordRecentDocumentVisit,
  segmentsToPlainText,
  serializeSearchFiltersKey,
} from '@/lib/search-helpers.util';

describe('search-helpers.util', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  describe('buildMatchSegments', () => {
    it('splits all case-insensitive substring matches', () => {
      expect(buildMatchSegments('API Design and api Specs', 'api')).toEqual([
        { text: 'API', match: true },
        { text: ' Design and ', match: false },
        { text: 'api', match: true },
        { text: ' Specs', match: false },
      ]);
    });

    it('returns plain segment when query is blank', () => {
      expect(buildMatchSegments('Hello', '   ')).toEqual([{ text: 'Hello', match: false }]);
    });
  });

  describe('recent document storage', () => {
    it('records visits deduplicated and most-recent first per user', () => {
      recordRecentDocumentVisit('user-1', 'doc-a');
      recordRecentDocumentVisit('user-1', 'doc-b');
      recordRecentDocumentVisit('user-1', 'doc-a');
      recordRecentDocumentVisit('user-2', 'doc-c');

      expect(getRecentDocumentIds('user-1')).toEqual(['doc-a', 'doc-b']);
      expect(getRecentDocumentIds('user-2')).toEqual(['doc-c']);
    });
  });

  describe('formatRelativeSearchTime', () => {
    it('formats recent intervals cleanly', () => {
      const now = Date.now();
      expect(formatRelativeSearchTime(new Date(now - 20_000).toISOString())).toBe(
        'Edited just now'
      );
      expect(formatRelativeSearchTime(new Date(now - 5 * 60_000).toISOString())).toBe(
        'Edited 5m ago'
      );
      expect(formatRelativeSearchTime(new Date(now - 3 * 3600_000).toISOString())).toBe(
        'Edited 3h ago'
      );
      expect(formatRelativeSearchTime(new Date(now - 25 * 3600_000).toISOString())).toBe(
        'Edited yesterday'
      );
      expect(formatRelativeSearchTime(null)).toBe('');
    });
  });

  describe('buildLocalSearchHits', () => {
    it('orders recent documents first when query is empty and excludes trashed documents', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'doc-old',
            meta: {
              title: 'Older Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          },
          {
            id: 'doc-new',
            meta: {
              title: 'Newer Page',
              createdAt: '2026-05-01T00:00:00Z',
              updatedAt: '2026-05-01T00:00:00Z',
            },
          },
          {
            id: 'doc-trashed',
            meta: {
              title: 'Deleted Page',
              createdAt: '2026-06-01T00:00:00Z',
              updatedAt: '2026-06-01T00:00:00Z',
            },
          },
        ],
        trashedDocuments: [
          {
            id: 'doc-trashed',
            meta: {
              title: 'Deleted Page',
              createdAt: '2026-06-01T00:00:00Z',
              updatedAt: '2026-06-01T00:00:00Z',
            },
          },
        ],
        recentIds: ['doc-old'],
        query: '',
      });

      expect(hits.map((hit) => hit.documentId)).toEqual(['doc-old', 'doc-new']);
    });

    it('keeps the newer title when a stale sidebar copy is merged last', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'doc-1',
            meta: {
              title: 'Renamed page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-03-01T00:00:00Z',
              icon: { type: 'emoji', value: '🆕' },
            },
          },
        ],
        sidebarNodes: {
          'doc-1': {
            id: 'doc-1',
            title: 'Old title',
            parentId: null,
            orderKey: 'a0',
            hasChildren: false,
            effectiveAccessLevel: 'EDIT',
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-02-01T00:00:00Z',
            icon: { type: 'emoji', value: '🕰️' },
          },
        },
        query: 'page',
      });

      // The sidebar node is processed after the listing, but it is the stale copy: the
      // merge must not let arrival order rename the row back.
      expect(hits.map((hit) => hit.title.map((segment) => segment.text).join(''))).toEqual([
        'Renamed page',
      ]);
      // Presence is not recency: the stale copy carries an icon the newer entry replaced.
      expect(hits[0].icon).toMatchObject({ type: 'emoji', value: '🆕' });
    });

    it('takes the fresher entry’s explicit root over a stale parent link', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'doc-1',
            parentId: null,
            meta: {
              title: 'Moved to root',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-03-01T00:00:00Z',
            },
          },
        ],
        sidebarNodes: {
          'doc-1': {
            id: 'doc-1',
            title: 'Moved to root',
            parentId: 'parent-1',
            orderKey: 'a0',
            hasChildren: false,
            effectiveAccessLevel: 'OWNER',
            isExpanded: false,
            isLoading: false,
            children: [],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-02-01T00:00:00Z',
          },
          'parent-1': {
            id: 'parent-1',
            title: 'Old parent',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'OWNER',
            isExpanded: true,
            isLoading: false,
            children: ['doc-1'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-02-01T00:00:00Z',
          },
        },
        query: 'moved',
      });

      // The newer listing says the page is root-level; the stale sidebar copy still points
      // at the tree it was moved out of. An explicit null is a location, not a missing value.
      expect(hits[0].breadcrumb).toEqual([]);
    });

    it('excludes cached documents whose own metadata is already trashed', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'doc-deleted',
            meta: {
              title: 'Deleted page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-04-01T00:00:00Z',
              deletedAt: '2026-04-01T00:00:00Z',
            },
          },
          {
            id: 'doc-active',
            meta: {
              title: 'Active page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-03-01T00:00:00Z',
            },
          },
        ],
        query: 'page',
      });

      // The trash listing was not refreshed, but the cached metadata already knows.
      expect(hits.map((hit) => hit.documentId)).toEqual(['doc-active']);
    });

    it('resolves space and breadcrumb ancestors and ranks prefix matches first', () => {
      const hits = buildLocalSearchHits({
        documents: [],
        spaceTrees: {
          'space-1': {
            isRootLoading: false,
            rootIds: ['parent-1'],
            nodes: {
              'parent-1': {
                id: 'parent-1',
                title: 'Engineering',
                parentId: null,
                orderKey: 'a0',
                hasChildren: true,
                effectiveAccessLevel: 'EDIT',
                isExpanded: true,
                isLoading: false,
                children: ['child-1'],
                childrenLoaded: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
              },
              'child-1': {
                id: 'child-1',
                title: 'Search Architecture',
                parentId: 'parent-1',
                orderKey: 'a0',
                hasChildren: false,
                effectiveAccessLevel: 'EDIT',
                isExpanded: false,
                isLoading: false,
                children: [],
                childrenLoaded: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-02-01T00:00:00Z',
              },
              'other-1': {
                id: 'other-1',
                title: 'Deep Search Notes',
                parentId: null,
                orderKey: 'a1',
                hasChildren: false,
                effectiveAccessLevel: 'EDIT',
                isExpanded: false,
                isLoading: false,
                children: [],
                childrenLoaded: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-03-01T00:00:00Z',
              },
            },
          },
        },
        spaces: {
          'space-1': { id: 'space-1', name: 'Core Team', icon: null },
        },
        query: 'Search',
      });

      expect(hits.map((hit) => hit.documentId)).toEqual(['child-1', 'other-1']);
      expect(hits[0].space).toEqual({ id: 'space-1', name: 'Core Team' });
      expect(hits[0].breadcrumb).toEqual([{ id: 'parent-1', title: 'Engineering' }]);
      expect(hits[0].title).toEqual([
        { text: 'Search', match: true },
        { text: ' Architecture', match: false },
      ]);
    });
  });

  describe('isEditorLinkShortcutTarget', () => {
    function addEditable() {
      const editable = document.createElement('div');
      editable.setAttribute('contenteditable', 'true');
      const child = document.createElement('span');
      editable.appendChild(child);
      document.body.appendChild(editable);
      return child;
    }

    afterEach(() => {
      jest.restoreAllMocks();
      document.body.innerHTML = '';
    });

    it('yields Mod+K when text is selected inside an editable', () => {
      const child = addEditable();
      jest.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);

      expect(isEditorLinkShortcutTarget(child)).toBe(true);
      expect(isEditorLinkShortcutTarget(document.body)).toBe(false);
    });

    it('does not yield when the caret is collapsed', () => {
      const child = addEditable();
      jest.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: true } as Selection);

      expect(isEditorLinkShortcutTarget(child)).toBe(false);
    });

    it('does not yield outside editable surfaces', () => {
      const button = document.createElement('button');
      document.body.appendChild(button);
      jest.spyOn(window, 'getSelection').mockReturnValue({ isCollapsed: false } as Selection);

      expect(isEditorLinkShortcutTarget(button)).toBe(false);
    });
  });

  describe('search filter helpers', () => {
    it('tracks active counts and produces an order-independent filter key', () => {
      expect(getScopeFilterCount(EMPTY_SEARCH_FILTERS)).toBe(0);
      expect(hasScopeFilters(EMPTY_SEARCH_FILTERS)).toBe(false);
      expect(hasActiveSearchFilters(EMPTY_SEARCH_FILTERS)).toBe(false);

      const titleOnly = { ...EMPTY_SEARCH_FILTERS, titleOnly: true };
      expect(hasScopeFilters(titleOnly)).toBe(false);
      expect(hasActiveSearchFilters(titleOnly)).toBe(true);
      expect(formatSearchPlaceholder(titleOnly)).toBe('Search document titles...');

      const a = {
        titleOnly: true,
        spaces: [
          { id: 's-2', name: 'Design', icon: null },
          { id: 's-1', name: 'Engineering', icon: null },
        ],
        pages: [{ id: 'p-1', title: 'API Spec', icon: null }],
      };
      const b = {
        titleOnly: true,
        spaces: [
          { id: 's-1', name: 'Engineering', icon: null },
          { id: 's-2', name: 'Design', icon: null },
        ],
        pages: [{ id: 'p-1', title: 'API Spec', icon: null }],
      };

      expect(getScopeFilterCount(a)).toBe(3);
      expect(serializeSearchFiltersKey(a)).toBe(serializeSearchFiltersKey(b));
      expect(formatSearchPlaceholder(a)).toBe('Search titles in 3 locations...');
      expect(
        formatSearchPlaceholder({
          titleOnly: false,
          spaces: [{ id: 's-1', name: 'Engineering', icon: null }],
          pages: [],
        })
      ).toBe('Search in Engineering...');
      expect(
        formatSearchPlaceholder({
          titleOnly: true,
          spaces: [],
          pages: [{ id: 'p-1', title: 'API Spec', icon: null }],
        })
      ).toBe('Search titles in API Spec...');
      expect(
        formatSearchPlaceholder({
          titleOnly: false,
          spaces: [
            { id: 's-1', name: 'Engineering', icon: null },
            { id: 's-2', name: 'Design', icon: null },
          ],
          pages: [],
        })
      ).toBe('Search in 2 locations...');
      expect(
        segmentsToPlainText([
          { text: 'API ', match: false },
          { text: 'Spec', match: true },
        ])
      ).toBe('API Spec');
    });

    it('filters local hits by a union of selected spaces and page subtrees', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'private-root',
            parentId: null,
            meta: {
              title: 'Private Note',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-05-01T00:00:00Z',
            },
          },
          {
            id: 'private-child',
            parentId: 'private-root',
            meta: {
              title: 'Nested Private Note',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-05-02T00:00:00Z',
            },
          },
        ],
        sidebarNodes: {
          'private-root': {
            id: 'private-root',
            title: 'Private Note',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'OWNER',
            isExpanded: true,
            isLoading: false,
            children: ['private-child'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-05-01T00:00:00Z',
          },
        },
        spaceTrees: {
          'space-eng': {
            isRootLoading: false,
            rootIds: ['eng-doc'],
            nodes: {
              'eng-doc': {
                id: 'eng-doc',
                title: 'Eng Note',
                parentId: null,
                orderKey: 'a0',
                hasChildren: false,
                effectiveAccessLevel: 'EDIT',
                isExpanded: false,
                isLoading: false,
                children: [],
                childrenLoaded: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-05-03T00:00:00Z',
              },
            },
          },
          'space-other': {
            isRootLoading: false,
            rootIds: ['other-doc'],
            nodes: {
              'other-doc': {
                id: 'other-doc',
                title: 'Other Note',
                parentId: null,
                orderKey: 'a0',
                hasChildren: false,
                effectiveAccessLevel: 'EDIT',
                isExpanded: false,
                isLoading: false,
                children: [],
                childrenLoaded: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-05-04T00:00:00Z',
              },
            },
          },
        },
        spaces: {
          'space-eng': { id: 'space-eng', name: 'Engineering', icon: null },
          'space-other': { id: 'space-other', name: 'Other', icon: null },
        },
        query: 'Note',
        filterSpaceIds: ['space-eng'],
        filterPageIds: ['private-root'],
      });

      expect(hits.map((hit) => hit.documentId)).toEqual([
        'eng-doc',
        'private-child',
        'private-root',
      ]);
    });

    it('matches a selected page ancestor that is not a loaded tree node', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'selected-root',
            parentId: null,
            meta: {
              title: 'Root Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          },
          {
            id: 'child-doc',
            parentId: 'selected-root',
            meta: {
              title: 'Child Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-02-01T00:00:00Z',
            },
          },
          {
            id: 'other-doc',
            parentId: 'other-root',
            meta: {
              title: 'Other Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-03-01T00:00:00Z',
            },
          },
        ],
        query: 'Page',
        filterPageIds: ['selected-root'],
      });

      expect(hits.map((hit) => hit.documentId)).toEqual(['child-doc', 'selected-root']);
    });

    it('walks cached candidate parent links through unloaded ancestors', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'leaf-doc',
            parentId: 'mid-doc',
            meta: {
              title: 'Leaf Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-03-01T00:00:00Z',
            },
          },
          {
            id: 'mid-doc',
            parentId: 'selected-root',
            meta: {
              title: 'Middle Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-02-01T00:00:00Z',
            },
          },
          {
            id: 'other-doc',
            parentId: 'other-root',
            meta: {
              title: 'Other Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-04-01T00:00:00Z',
            },
          },
        ],
        query: 'Page',
        filterPageIds: ['selected-root'],
      });

      expect(hits.map((hit) => hit.documentId)).toEqual(['leaf-doc', 'mid-doc']);
    });

    it('uses the freshest merged location at every hop across loaded and cached sources', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'leaf-doc',
            parentId: 'mid-doc',
            meta: {
              title: 'Leaf Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-03-01T00:00:00Z',
            },
          },
          {
            id: 'mid-doc',
            parentId: 'selected-root',
            meta: {
              title: 'Middle Page',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          },
        ],
        sidebarNodes: {
          'mid-doc': {
            id: 'mid-doc',
            title: 'Middle Page',
            parentId: null,
            orderKey: 'a0',
            hasChildren: true,
            effectiveAccessLevel: 'EDIT',
            isExpanded: false,
            isLoading: false,
            children: ['leaf-doc'],
            childrenLoaded: true,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-02-01T00:00:00Z',
          },
        },
        query: 'Page',
        filterPageIds: ['selected-root'],
      });

      // The newer loaded sidebar node says mid-doc is root-level; the older cached listing
      // still points it at selected-root. Walking the merged map drops both mid-doc and
      // its child rather than trusting a stale cached parent link.
      expect(hits).toEqual([]);
    });

    it('matches selected ancestors through nested chains beyond the display breadcrumb cap', () => {
      const sidebarNodes: Record<string, SidebarTreeNode> = {};
      const rootId = 'deep-root';
      let parentId: string | null = null;
      for (let depth = 0; depth <= 20; depth += 1) {
        const id = depth === 0 ? rootId : depth === 20 ? 'deep-leaf' : `deep-node-${depth}`;
        sidebarNodes[id] = {
          id,
          title: depth === 20 ? 'Target Leaf' : `Node ${depth}`,
          parentId,
          orderKey: `a${String(depth).padStart(2, '0')}`,
          hasChildren: depth < 20,
          effectiveAccessLevel: 'EDIT',
          isExpanded: depth < 20,
          isLoading: false,
          children: [],
          childrenLoaded: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        };
        parentId = id;
      }

      const hits = buildLocalSearchHits({
        documents: [],
        sidebarNodes,
        query: 'Target',
        filterPageIds: [rootId],
      });

      expect(hits.map((hit) => hit.documentId)).toEqual(['deep-leaf']);
      expect(hits[0].breadcrumb).toHaveLength(16);
    });

    it('terminates page-scope matching on a cyclic ancestor chain', () => {
      const hits = buildLocalSearchHits({
        documents: [
          {
            id: 'cycle-a',
            parentId: 'cycle-b',
            meta: {
              title: 'Cycle Page A',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          },
          {
            id: 'cycle-b',
            parentId: 'cycle-a',
            meta: {
              title: 'Cycle Page B',
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          },
        ],
        query: 'Cycle',
        filterPageIds: ['missing-selected-page'],
      });

      expect(hits).toEqual([]);
    });
  });
});
