import { sanitizeDocumentIcon } from '@/lib/document-icon.util';
import { formatRelativeTime } from '@/lib/relative-time.util';
import { toSortableTimestamp } from '@/lib/timestamp.util';
import type { LocalDocumentEntry } from '@/stores/documentList/documentList.types';
import type { SpaceSummary, SpaceTree } from '@/stores/spaceTree/spaceTree.slice';
import type {
  SearchBreadcrumb,
  SearchFilters,
  SearchHit,
  SearchSpace,
  SearchTextSegment,
} from '@/types/search.types';
import type { SidebarTreeNode } from '@/types/tree.types';

const RECENT_STORAGE_PREFIX = 'nextdocs:recent-docs:';
const MAX_RECENT_DOCUMENT_IDS = 15;

function recentStorageKey(userId: string | null | undefined): string {
  return `${RECENT_STORAGE_PREFIX}${userId || 'guest'}`;
}

export function getRecentDocumentIds(userId: string | null | undefined): string[] {
  if (typeof window === 'undefined') {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(recentStorageKey(userId));
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
  } catch {
    return [];
  }
}

export function recordRecentDocumentVisit(
  userId: string | null | undefined,
  documentId: string
): void {
  if (typeof window === 'undefined' || !documentId) {
    return;
  }
  try {
    const current = getRecentDocumentIds(userId).filter((id) => id !== documentId);
    const next = [documentId, ...current].slice(0, MAX_RECENT_DOCUMENT_IDS);
    window.localStorage.setItem(recentStorageKey(userId), JSON.stringify(next));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

/**
 * True when a Mod+K press belongs to the editor's create-link shortcut instead
 * of the app-wide search shortcut. BlockNote advertises Mod+K on its link
 * button, and the link action only makes sense over a selection, so the window
 * listener must not siphon the keystroke while text is selected.
 */
export function isEditorLinkShortcutTarget(target: EventTarget | null): boolean {
  if (typeof window === 'undefined' || !(target instanceof Element)) {
    return false;
  }
  const editable = target.closest('[contenteditable="true"], .bn-editor, .ProseMirror');
  if (!editable) {
    return false;
  }
  const selection = window.getSelection();
  return selection !== null && selection.isCollapsed === false;
}

/**
 * Splits `text` into plain and matched segments for case-insensitive substring
 * matches. Used for offline fallback hits and their breadcrumb paths.
 */
export function buildMatchSegments(text: string, query: string): SearchTextSegment[] {
  if (!text) {
    return [];
  }
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [{ text, match: false }];
  }

  const haystack = text.toLowerCase();
  const segments: SearchTextSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const matchIndex = haystack.indexOf(needle, cursor);
    if (matchIndex < 0) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (matchIndex > cursor) {
      segments.push({ text: text.slice(cursor, matchIndex), match: false });
    }
    segments.push({
      text: text.slice(matchIndex, matchIndex + needle.length),
      match: true,
    });
    cursor = matchIndex + needle.length;
  }

  return segments;
}

export const EMPTY_SEARCH_FILTERS: SearchFilters = {
  titleOnly: false,
  spaces: [],
  pages: [],
};

export function getScopeFilterCount(filters: SearchFilters): number {
  return filters.spaces.length + filters.pages.length;
}

export function hasScopeFilters(filters: SearchFilters): boolean {
  return filters.spaces.length > 0 || filters.pages.length > 0;
}

export function hasActiveSearchFilters(filters: SearchFilters): boolean {
  return filters.titleOnly || hasScopeFilters(filters);
}

/**
 * Deterministic identity for a filter selection so `useSearchResults` treats
 * reordered IDs or fresh wrapper objects as the same request.
 */
export function serializeSearchFiltersKey(filters: SearchFilters): string {
  const spaceIds = [...new Set(filters.spaces.map((space) => space.id))].sort();
  const pageIds = [...new Set(filters.pages.map((page) => page.id))].sort();
  return JSON.stringify({
    titleOnly: filters.titleOnly,
    spaceIds,
    pageIds,
  });
}

export function segmentsToPlainText(segments: SearchTextSegment[]): string {
  return segments.map((segment) => segment.text).join('');
}

export function formatSearchPlaceholder(filters: SearchFilters): string {
  const scopeCount = getScopeFilterCount(filters);
  if (scopeCount === 0) {
    return filters.titleOnly ? 'Search document titles...' : 'Search documents and content...';
  }
  if (scopeCount === 1) {
    const label = filters.spaces[0]?.name || filters.pages[0]?.title || 'Untitled';
    return filters.titleOnly ? `Search titles in ${label}...` : `Search in ${label}...`;
  }
  return filters.titleOnly
    ? `Search titles in ${scopeCount} locations...`
    : `Search in ${scopeCount} locations...`;
}

/** Formats an ISO timestamp as a compact "Edited 2m ago" label for a result row. */
export function formatRelativeSearchTime(value: string | null | undefined): string {
  const relative = formatRelativeTime(value, { style: 'compact' });
  return relative ? `Edited ${relative}` : '';
}

interface CandidateDocument {
  id: string;
  title: string;
  /** A missing value is unknown, which is not the same claim as an explicit root. */
  parentId: string | null | undefined;
  icon: SearchHit['icon'];
  updatedAt: string | null;
  space: SearchSpace | null;
}

/** Matches the API's maximum document nesting depth; guards against malformed chains. */
const MAX_PAGE_SCOPE_ANCESTORS = 100;

function findLoadedTreeNode(
  id: string,
  nodeMaps: Record<string, SidebarTreeNode>[]
): SidebarTreeNode | undefined {
  for (const map of nodeMaps) {
    const node = map[id];
    if (node) {
      return node;
    }
  }
  return undefined;
}

function resolveTreeBreadcrumbs(
  parentId: string | null,
  nodeMaps: Record<string, SidebarTreeNode>[]
): SearchBreadcrumb[] {
  const chain: SearchBreadcrumb[] = [];
  const visited = new Set<string>();
  let currentId = parentId;

  while (currentId && !visited.has(currentId) && chain.length < 16) {
    visited.add(currentId);
    const node = findLoadedTreeNode(currentId, nodeMaps);
    if (!node) {
      break;
    }
    chain.unshift({ id: node.id, title: node.title || 'Untitled' });
    currentId = node.parentId;
  }

  return chain;
}

/**
 * Whether a selected page is an ancestor of `doc`. Walks the merged candidate map,
 * which already resolves the freshest location per document across listings, sidebar
 * trees, and space trees, so every hop uses the same authority. Kept separate from
 * `resolveTreeBreadcrumbs` because membership must not stop at its 16-link display cap.
 */
function hasSelectedPageAncestor(
  doc: CandidateDocument,
  selectedPageIds: Set<string>,
  candidates: Map<string, CandidateDocument>
): boolean {
  const visited = new Set<string>();
  let currentId = doc.parentId ?? null;
  let depth = 0;

  while (currentId && depth < MAX_PAGE_SCOPE_ANCESTORS && !visited.has(currentId)) {
    visited.add(currentId);
    depth += 1;
    if (selectedPageIds.has(currentId)) {
      return true;
    }
    currentId = candidates.get(currentId)?.parentId ?? null;
  }

  return false;
}

export interface BuildLocalSearchHitsInput {
  documents: LocalDocumentEntry[];
  sharedDocuments?: LocalDocumentEntry[];
  trashedDocuments?: LocalDocumentEntry[];
  sidebarNodes?: Record<string, SidebarTreeNode>;
  sharedNodes?: Record<string, SidebarTreeNode>;
  spaceTrees?: Record<string, SpaceTree>;
  spaces?: Record<string, SpaceSummary>;
  recentIds?: string[];
  query: string;
  filterSpaceIds?: string[];
  filterPageIds?: string[];
  limit?: number;
}

/**
 * Builds `SearchHit` entries from documents already cached in Redux (for the
 * initial "Recent documents" view, guest browsing, and offline title fallback).
 */
export function buildLocalSearchHits({
  documents,
  sharedDocuments = [],
  trashedDocuments = [],
  sidebarNodes = {},
  sharedNodes = {},
  spaceTrees = {},
  spaces = {},
  recentIds = [],
  query,
  filterSpaceIds = [],
  filterPageIds = [],
  limit = 10,
}: BuildLocalSearchHitsInput): SearchHit[] {
  const trashedIds = new Set([
    ...trashedDocuments.map((doc) => doc.id),
    // A cached listing can predate the trash refresh: its own metadata already says the
    // document is gone, so it must not surface as an active result.
    ...documents.filter((doc) => Boolean(doc.meta.deletedAt)).map((doc) => doc.id),
    ...sharedDocuments.filter((doc) => Boolean(doc.meta.deletedAt)).map((doc) => doc.id),
  ]);
  const candidates = new Map<string, CandidateDocument>();

  const upsert = (entry: CandidateDocument) => {
    if (!entry.id || trashedIds.has(entry.id)) {
      return;
    }
    const existing = candidates.get(entry.id);
    if (!existing) {
      candidates.set(entry.id, entry);
      return;
    }
    // Whichever entry is newer owns the title: sources are merged in arrival order, so a
    // stale sidebar copy must not rename a row a fresh listing just updated.
    const entryIsNewer =
      toSortableTimestamp(entry.updatedAt) >= toSortableTimestamp(existing.updatedAt);
    const fresher = entryIsNewer ? entry : existing;
    const older = entryIsNewer ? existing : entry;
    candidates.set(entry.id, {
      id: entry.id,
      title: entryIsNewer ? entry.title || existing.title : existing.title || entry.title,
      // The fresher entry's location wins when it states one, including an explicit null
      // for a root; only an unknown parent inherits the older entry's location.
      parentId: fresher.parentId !== undefined ? fresher.parentId : older.parentId,
      // Recency, not presence: a newer entry with no icon means the icon was removed.
      icon: fresher.icon,
      updatedAt: fresher.updatedAt ?? older.updatedAt,
      space: entry.space ?? existing.space,
    });
  };

  for (const doc of documents) {
    upsert({
      id: doc.id,
      title: doc.meta.title || 'Untitled',
      parentId: doc.parentId,
      icon: sanitizeDocumentIcon(doc.meta.icon) ?? null,
      updatedAt: doc.meta.updatedAt ?? null,
      space: null,
    });
  }

  for (const doc of sharedDocuments) {
    upsert({
      id: doc.id,
      title: doc.meta.title || 'Untitled',
      parentId: doc.parentId,
      icon: sanitizeDocumentIcon(doc.meta.icon) ?? null,
      updatedAt: doc.meta.updatedAt ?? null,
      space: null,
    });
  }

  for (const node of Object.values(sidebarNodes)) {
    upsert({
      id: node.id,
      title: node.title || 'Untitled',
      parentId: node.parentId,
      icon: sanitizeDocumentIcon(node.icon) ?? null,
      updatedAt: node.updatedAt ?? null,
      space: null,
    });
  }

  for (const node of Object.values(sharedNodes)) {
    upsert({
      id: node.id,
      title: node.title || 'Untitled',
      parentId: node.parentId,
      icon: sanitizeDocumentIcon(node.icon) ?? null,
      updatedAt: node.updatedAt ?? null,
      space: null,
    });
  }

  const spaceNodeMaps: Record<string, SidebarTreeNode>[] = [];
  for (const [spaceId, tree] of Object.entries(spaceTrees)) {
    spaceNodeMaps.push(tree.nodes);
    const spaceMeta = spaces[spaceId];
    const spaceSummary: SearchSpace | null = spaceMeta
      ? { id: spaceMeta.id, name: spaceMeta.name }
      : null;
    for (const node of Object.values(tree.nodes)) {
      upsert({
        id: node.id,
        title: node.title || 'Untitled',
        parentId: node.parentId,
        icon: sanitizeDocumentIcon(node.icon) ?? null,
        updatedAt: node.updatedAt ?? null,
        space: spaceSummary,
      });
    }
  }

  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const recentOrder = new Map(recentIds.map((id, index) => [id, index]));
  const nodeMaps = [sidebarNodes, sharedNodes, ...spaceNodeMaps];
  const spaceIdFilter = new Set(filterSpaceIds);
  const pageIdFilter = new Set(filterPageIds);
  const hasLocationFilter = spaceIdFilter.size > 0 || pageIdFilter.size > 0;

  // Resolve breadcrumbs lazily once per candidate for returned rows; page-scope
  // membership walks ancestors separately so it can pass the display breadcrumb cap.
  const breadcrumbsById = new Map<string, SearchBreadcrumb[]>();
  const getBreadcrumbs = (doc: CandidateDocument): SearchBreadcrumb[] => {
    const cached = breadcrumbsById.get(doc.id);
    if (cached) {
      return cached;
    }
    const chain = resolveTreeBreadcrumbs(doc.parentId ?? null, nodeMaps);
    breadcrumbsById.set(doc.id, chain);
    return chain;
  };

  const filtered = Array.from(candidates.values()).filter((doc) => {
    if (needle && !doc.title.toLowerCase().includes(needle)) {
      return false;
    }
    if (!hasLocationFilter) {
      return true;
    }
    if (doc.space && spaceIdFilter.has(doc.space.id)) {
      return true;
    }
    if (pageIdFilter.has(doc.id)) {
      return true;
    }
    if (pageIdFilter.size > 0 && hasSelectedPageAncestor(doc, pageIdFilter, candidates)) {
      return true;
    }
    return false;
  });

  filtered.sort((a, b) => {
    if (needle) {
      const aStarts = a.title.toLowerCase().startsWith(needle) ? 0 : 1;
      const bStarts = b.title.toLowerCase().startsWith(needle) ? 0 : 1;
      if (aStarts !== bStarts) {
        return aStarts - bStarts;
      }
    } else {
      const aRecent = recentOrder.get(a.id);
      const bRecent = recentOrder.get(b.id);
      if (aRecent !== undefined && bRecent !== undefined) {
        return aRecent - bRecent;
      }
      if (aRecent !== undefined) return -1;
      if (bRecent !== undefined) return 1;
    }

    return toSortableTimestamp(b.updatedAt) - toSortableTimestamp(a.updatedAt);
  });

  return filtered.slice(0, limit).map((doc) => ({
    documentId: doc.id,
    title: needle ? buildMatchSegments(doc.title, trimmed) : [{ text: doc.title, match: false }],
    snippet: [],
    breadcrumb: getBreadcrumbs(doc),
    space: doc.space,
    icon: doc.icon,
    updatedAt: doc.updatedAt,
  }));
}
