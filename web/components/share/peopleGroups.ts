import type { Collaborator } from '@/services/document.service';
import { normalizeTitle } from './shareOptions';

export type PeopleGroupKind = 'document' | 'space' | 'blocked';

export interface PeopleGroup {
  key: string;
  kind: PeopleGroupKind;
  /** `From “Product docs”`, or `Blocked`. */
  title: string;
  sourceId: string | null;
  sourceTitle: string | null;
  people: Collaborator[];
}

export interface PeopleGrouping {
  /** The viewer, pinned above the list. Falls back to the owner for readers. */
  pinned: Collaborator | null;
  /** Direct people, rendered as ordinary rows. */
  flat: Collaborator[];
  /** Every inherited source (even one person), plus Blocked. */
  groups: PeopleGroup[];
}

const GROUP_ORDER: Record<PeopleGroupKind, number> = {
  document: 0,
  space: 1,
  blocked: 2,
};

export function isSpaceSource(collab: Collaborator, spaceId?: string | null): boolean {
  return Boolean(spaceId && collab.inheritedFromId === spaceId);
}

/**
 * Notion's shape: pin the viewer, then show direct people as a flat list and
 * put every inherited source in its own collapsible `From “…”` group, even
 * when only one person comes from it. Direct grants are never a group — the
 * row's `Overrides` / `Added just now` badge says what is special about it.
 */
export function getPeopleGroups(
  collaborators: Collaborator[],
  options: {
    spaceId?: string | null;
    pinnedUserId?: string | null;
  } = {}
): PeopleGrouping {
  const { spaceId = null, pinnedUserId = null } = options;
  const pinned =
    (pinnedUserId
      ? collaborators.find(
          (collab) => collab.userId === pinnedUserId && collab.accessLevel !== 'NO_ACCESS'
        )
      : undefined) ??
    collaborators.find((collab) => collab.accessLevel === 'OWNER') ??
    null;

  const buckets = new Map<
    string,
    {
      key: string;
      kind: 'document' | 'space';
      title: string;
      sourceId: string | null;
      people: Collaborator[];
    }
  >();
  const blocked: Collaborator[] = [];

  for (const collab of collaborators) {
    if (collab === pinned) continue;

    if (collab.accessLevel === 'NO_ACCESS') {
      blocked.push(collab);
      continue;
    }

    if (!collab.inherited) {
      continue;
    }

    const isSpace = isSpaceSource(collab, spaceId);
    const sourceTitle = normalizeTitle(
      collab.inheritedFromTitle,
      isSpace ? 'Untitled space' : 'Untitled'
    );
    const key = `${isSpace ? 'space' : 'document'}:${collab.inheritedFromId ?? sourceTitle}`;

    const existing = buckets.get(key);
    if (existing) {
      existing.people.push(collab);
    } else {
      buckets.set(key, {
        key,
        kind: isSpace ? 'space' : 'document',
        title: sourceTitle,
        sourceId: collab.inheritedFromId ?? null,
        people: [collab],
      });
    }
  }

  const flat = collaborators.filter(
    (collab) => collab !== pinned && collab.accessLevel !== 'NO_ACCESS' && !collab.inherited
  );

  const groups: PeopleGroup[] = [];
  for (const bucket of buckets.values()) {
    groups.push({
      key: bucket.key,
      kind: bucket.kind,
      title: `From “${bucket.title}”`,
      sourceId: bucket.sourceId,
      sourceTitle: bucket.title,
      people: bucket.people,
    });
  }
  groups.sort((a, b) => GROUP_ORDER[a.kind] - GROUP_ORDER[b.kind]);

  if (blocked.length > 0) {
    groups.push({
      key: 'blocked',
      kind: 'blocked',
      title: 'Blocked',
      sourceId: null,
      sourceTitle: null,
      people: blocked,
    });
  }

  return { pinned, flat, groups };
}

/**
 * One metadata badge, only when a direct row has something to explain.
 * Inherited rows live under a `From “…”` header and need no provenance note;
 * direct rows say what changed (`Overrides “…”`, `Added just now`).
 */
export function getPersonDetail(
  collab: Collaborator,
  options: { recentlyAddedUserIds?: ReadonlySet<string> } = {}
): string | null {
  const { recentlyAddedUserIds = new Set<string>() } = options;

  const source = normalizeTitle(collab.inheritedFromTitle, '');

  if (collab.accessLevel === 'NO_ACCESS') {
    if (!source) return 'No access on this page';
    return `Blocks “${source}”`;
  }

  if (collab.inherited) return null;

  if (source) return `Overrides “${source}”`;
  if (recentlyAddedUserIds.has(collab.userId)) return 'Added just now';
  return null;
}
