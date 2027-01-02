'use client';

import { useContext, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ReactReduxContext } from 'react-redux';
import { ChevronRight, Layers, Lock } from '@/icons';
import { DocumentGlyph } from '@/components/page/DocumentGlyph';
import { PageIcon } from '@/components/page/PageIcon';
import { workspaceIconTileStyle } from '@/components/workspace/WorkspaceIconTile';
import type {
  Collaborator,
  DocumentBreadcrumbItem,
  DocumentSpaceSummary,
} from '@/services/document.service';
import type { DocumentIcon } from '@/types/document.types';
import type { RootState } from '@/stores/store';
import { CollaboratorRow } from './CollaboratorRow';
import { getPersonDetail, type PeopleGroup, type PeopleGroupKind } from './peopleGroups';
import type { CollaboratorDropdownValue } from './shareOptions';

interface PeopleSectionProps {
  pinned: Collaborator | null;
  flat: Collaborator[];
  groups: PeopleGroup[];
  canManageSharing: boolean;
  currentUserId?: string | null;
  spaceId?: string | null;
  documentSpace?: DocumentSpaceSummary | null;
  breadcrumbs?: DocumentBreadcrumbItem[];
  accessToken?: string | null;
  hasEffectivePublicLink: boolean;
  effectiveLinkAction: string;
  recentlyAddedUserIds: ReadonlySet<string>;
  onAccessSelect: (collab: Collaborator, value: CollaboratorDropdownValue) => void;
  onNavigate: (documentId: string) => void;
  /** Opens the space or page an inherited group came from. */
  onOpenSource?: (sourceId: string, kind: PeopleGroupKind) => void;
}

function findIconInState(
  state: RootState | undefined,
  sourceId: string | null,
  kind: PeopleGroupKind
): DocumentIcon | null | undefined {
  if (!state || !sourceId) return undefined;

  if (kind === 'space') {
    const spaceSummary = state.spaceTree?.spaces?.[sourceId];
    if (spaceSummary) return spaceSummary.icon ?? null;
    return undefined;
  }

  if (kind === 'document') {
    const privateNode = state.sidebarTree?.nodes?.[sourceId];
    if (privateNode) return privateNode.icon ?? null;

    const sharedNode = state.sharedTree?.nodes?.[sourceId];
    if (sharedNode) return sharedNode.icon ?? null;

    const trees = state.spaceTree?.trees;
    if (trees) {
      for (const tree of Object.values(trees)) {
        const node = tree?.nodes?.[sourceId];
        if (node) return node.icon ?? null;
      }
    }
  }

  return undefined;
}

function useStoreIcon(
  sourceId: string | null,
  kind: PeopleGroupKind
): DocumentIcon | null | undefined {
  const context = useContext(ReactReduxContext);
  const store = context?.store;

  return useSyncExternalStore(
    store ? store.subscribe : () => () => {},
    store ? () => findIconInState(store.getState() as RootState, sourceId, kind) : () => undefined,
    () => undefined
  );
}

function GroupSourceIcon({
  kind,
  icon,
  accessToken,
}: {
  kind: PeopleGroupKind;
  icon?: DocumentIcon | null;
  accessToken?: string | null;
}) {
  if (kind === 'space') {
    const tile = workspaceIconTileStyle(icon);
    return (
      <span
        style={tile.style}
        className={`inline-flex h-8 w-8 flex-shrink-0 items-center justify-center overflow-hidden rounded-md select-none ${tile.className}`}
        data-testid={icon ? undefined : 'space-placeholder'}
      >
        {icon ? (
          <PageIcon
            icon={icon}
            size={icon.type === 'upload' || icon.type === 'link' ? 32 : 18}
            accessToken={accessToken ?? undefined}
          />
        ) : (
          <Layers size={17} />
        )}
      </span>
    );
  }

  if (kind === 'document') {
    return <DocumentGlyph icon={icon} accessToken={accessToken} className="!h-8 !w-8" />;
  }

  return (
    <span className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-md bg-sidebar-accent text-muted-foreground select-none">
      <Lock size={17} strokeWidth={1.75} />
    </span>
  );
}

function PeopleGroupBlock({
  group,
  accessToken,
  documentSpace,
  breadcrumbs,
  onOpenSource,
  children,
}: {
  group: PeopleGroup;
  accessToken?: string | null;
  documentSpace?: DocumentSpaceSummary | null;
  breadcrumbs?: DocumentBreadcrumbItem[];
  onOpenSource?: (sourceId: string, kind: PeopleGroupKind) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const countLabel = `${group.people.length} ${group.people.length === 1 ? 'person' : 'people'}`;
  const subtitle =
    group.kind === 'blocked'
      ? countLabel
      : `${group.kind === 'space' ? 'Space' : 'Document'} · ${countLabel}`;

  const storeIcon = useStoreIcon(group.sourceId, group.kind);

  const resolvedIcon = (() => {
    if (breadcrumbs && group.sourceId) {
      if (group.kind === 'document') {
        const crumb = breadcrumbs.find((b) => b.id === group.sourceId);
        if (crumb && crumb.icon !== undefined) return crumb.icon;
      } else if (group.kind === 'space') {
        const crumb = breadcrumbs.find((b) => b.space?.id === group.sourceId);
        if (crumb?.space && crumb.space.icon !== undefined) return crumb.space.icon;
      }
    }
    if (
      group.kind === 'space' &&
      group.sourceId &&
      documentSpace &&
      documentSpace.id === group.sourceId &&
      'icon' in documentSpace &&
      (documentSpace as { icon?: DocumentIcon | null }).icon !== undefined
    ) {
      return (documentSpace as { icon?: DocumentIcon | null }).icon ?? null;
    }
    return storeIcon;
  })();

  const sourceId = group.sourceId;
  const handleOpenSource =
    sourceId && onOpenSource ? () => onOpenSource(sourceId, group.kind) : null;

  const toggleOpen = () => setOpen((current) => !current);

  return (
    <section className="mt-1.5">
      <div
        onClick={toggleOpen}
        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left hover:bg-sidebar-accent/40 transition-colors group/group-block cursor-pointer"
      >
        <GroupSourceIcon kind={group.kind} icon={resolvedIcon} accessToken={accessToken} />

        <span className="min-w-0 flex-1">
          {handleOpenSource ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenSource();
              }}
              aria-label={`${group.title}, open ${group.kind === 'space' ? 'space settings' : 'page'}`}
              title={group.title}
              className="block max-w-full truncate rounded-sm text-left text-[14px] font-medium leading-5 text-sidebar-foreground underline-offset-2 transition-colors hover:underline focus-visible:nd-focus-outline cursor-pointer"
            >
              {group.title}
            </button>
          ) : (
            <span className="block truncate text-[14px] font-medium leading-5 text-sidebar-foreground">
              {group.title}
            </span>
          )}
          <span className="block truncate text-[13px] leading-4 text-muted-foreground">
            {subtitle}
          </span>
        </span>

        <button
          type="button"
          aria-label={group.title}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={(e) => {
            e.stopPropagation();
            toggleOpen();
          }}
          className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-150 hover:text-sidebar-foreground focus-visible:nd-focus-outline cursor-pointer"
        >
          <ChevronRight
            size={14}
            className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
          />
        </button>
      </div>

      {open && (
        <ul id={listId} className="mt-1 space-y-1.5 pl-4">
          {children}
        </ul>
      )}
    </section>
  );
}

/**
 * Notion's list shape: the viewer first, then direct people, then a collapsible
 * `From “…”` row for every inherited source, even when it holds one person.
 */
export function PeopleSection({
  pinned,
  flat,
  groups,
  canManageSharing,
  currentUserId,
  spaceId,
  documentSpace,
  breadcrumbs,
  accessToken,
  hasEffectivePublicLink,
  effectiveLinkAction,
  recentlyAddedUserIds,
  onAccessSelect,
  onNavigate,
  onOpenSource,
}: PeopleSectionProps) {
  const renderRow = (collab: Collaborator) => {
    const isSelf = collab.userId === currentUserId;
    const sourceId = collab.inheritedFromId || (collab.inherited && spaceId ? spaceId : null);

    return (
      <CollaboratorRow
        key={collab.userId}
        collab={collab}
        isSelf={isSelf}
        canManageSharing={canManageSharing}
        spaceArchived={Boolean(documentSpace?.archived)}
        detail={
          isSelf
            ? null
            : getPersonDetail(collab, {
                recentlyAddedUserIds,
              })
        }
        onDetailClick={sourceId ? () => onNavigate(sourceId) : undefined}
        hasEffectivePublicLink={hasEffectivePublicLink}
        effectiveLinkAction={effectiveLinkAction}
        onAccessSelect={(value) => onAccessSelect(collab, value)}
      />
    );
  };

  const topRows = [...(pinned ? [pinned] : []), ...flat];

  return (
    <div>
      {topRows.length > 0 && <ul className="space-y-1.5">{topRows.map(renderRow)}</ul>}

      {groups.map((group) => (
        <PeopleGroupBlock
          key={group.key}
          group={group}
          accessToken={accessToken}
          documentSpace={documentSpace}
          breadcrumbs={breadcrumbs}
          onOpenSource={onOpenSource}
        >
          {group.people.map(renderRow)}
        </PeopleGroupBlock>
      ))}
    </div>
  );
}
