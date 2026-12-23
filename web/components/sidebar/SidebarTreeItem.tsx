import { useCallback, useMemo } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { ChevronRight, MoreHorizontal, Plus } from '@/icons';
import { DocRowIcon } from './DocRowIcon';
import {
  MAX_PUBLIC_CHILDREN_PAGES,
  PUBLIC_CHILDREN_PAGE_SIZE,
} from '@/stores/sharedTree/sharedTree.slice';
import { useTreeDndOptional } from './SidebarTreeDndContext';
import type { TreeApi } from './SidebarTreeDndContext';
import type { DocActionsAnchor, DocActionType } from './types';

export interface SidebarTreeItemProps {
  nodeId: string;
  depth: number;
  activeDocId: string;
  onSelectDocument: (id: string) => void;
  onCreateChild: (parentId: string) => void;
  isActionsEnabled: boolean;
  docActionsAnchor: DocActionsAnchor | null;
  onToggleDocumentActions: (
    event: React.MouseEvent<HTMLButtonElement>,
    documentId: string,
    actionType: DocActionType
  ) => void;
  resolveActionType?: (documentId: string) => DocActionType;
  /** Node ids (e.g. shared documents) that must not render inside this tree. */
  excludedNodeIds?: ReadonlySet<string>;
  /** Tree data when rendered outside a SidebarTreeDndContext (e.g. the panel). */
  treeApi?: TreeApi;
  /** Render without drag-and-drop affordances (used by the documents panel). */
  dndDisabled?: boolean;
  /** When searching, only these node ids are rendered (matching nodes + ancestors). */
  visibleIds?: ReadonlySet<string> | null;
  /** When searching, children are shown regardless of the collapsed state. */
  forceShowChildren?: boolean;
  /** Allow root-level reordering even when the node's access level would
   * otherwise gate editing; used by the shared tree where reordering the
   * user's own navigation is allowed for every collaborator. */
  reorderEnabled?: boolean;
  /** Render the "add child" button. Off where the host tree cannot create
   * documents (the guest Shared section: creating needs an account), while the
   * guest's own local documents keep it. */
  canCreateChildren?: boolean;
}

function zoneId(nodeId: string, zone: string) {
  return `${nodeId}__${zone}`;
}

const EMPTY_DROP_STATE = {
  lineAt: null,
  highlightNodeId: null,
  lineInEmptyOf: null,
};

export function SidebarTreeItem({
  nodeId,
  depth,
  activeDocId,
  onSelectDocument,
  onCreateChild,
  isActionsEnabled,
  docActionsAnchor,
  onToggleDocumentActions,
  resolveActionType,
  excludedNodeIds,
  treeApi: treeApiProp,
  dndDisabled = false,
  visibleIds,
  forceShowChildren = false,
  reorderEnabled = false,
  canCreateChildren = true,
}: SidebarTreeItemProps) {
  const dndContext = useTreeDndOptional();
  const treeApi = treeApiProp ?? dndContext?.treeApi ?? null;
  const node = treeApi?.nodes[nodeId];
  const dropState = dndContext && !dndDisabled ? dndContext.dropState : EMPTY_DROP_STATE;
  const { lineAt, highlightNodeId, lineInEmptyOf } = dropState;
  const visibleChildren = useMemo(() => {
    let children = node?.children.filter((childId) => !excludedNodeIds?.has(childId)) ?? [];
    if (visibleIds) {
      children = children.filter((childId) => visibleIds.has(childId));
    }
    return children;
  }, [node, excludedNodeIds, visibleIds]);
  const canEdit = node?.effectiveAccessLevel === 'EDIT' || node?.effectiveAccessLevel === 'OWNER';
  const canCreate = canEdit && canCreateChildren;

  const canReorder = canEdit || (reorderEnabled && node?.parentId == null);

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: nodeId,
    disabled: dndDisabled || !canReorder,
  });

  const { setNodeRef: setTopZoneRef } = useDroppable({ id: zoneId(nodeId, 'top') });
  const { setNodeRef: setMidZoneRef } = useDroppable({ id: zoneId(nodeId, 'mid') });
  const { setNodeRef: setBottomZoneRef } = useDroppable({ id: zoneId(nodeId, 'bottom') });
  const { setNodeRef: setEmptyZoneRef } = useDroppable({ id: zoneId(nodeId, 'empty') });

  const handleToggleExpand = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!node) return;

      if (!node.isExpanded && !node.childrenLoaded && !node.isLoading) {
        treeApi?.fetchChildren(nodeId);
      }
      treeApi?.toggleExpanded(nodeId);
    },
    [node, nodeId, treeApi]
  );

  const handleCreateChild = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!node) return;
      if (!node.isExpanded && !node.childrenLoaded && !node.isLoading) {
        treeApi?.fetchChildren(nodeId);
      }
      onCreateChild(nodeId);
    },
    [node, nodeId, treeApi, onCreateChild]
  );

  if (!node || !treeApi) {
    return null;
  }

  const isActive = node.id === activeDocId;
  const indentPx = 8 + depth * 12;
  const isDropTarget = highlightNodeId === node.id;
  const showLineTop = lineAt?.nodeId === node.id && lineAt.position === 'top';
  const showLineBottom = lineAt?.nodeId === node.id && lineAt.position === 'bottom';
  const showEmptyLine = lineInEmptyOf === node.id;
  const actionType = resolveActionType ? resolveActionType(node.id) : 'move-to-trash';
  const showChildren = forceShowChildren || node.isExpanded;
  const hasExpandedChildren = showChildren && visibleChildren.length > 0;
  const isSticky = hasExpandedChildren && depth < 3;
  const stickyZIndex = 10;
  const isMenuOpen = docActionsAnchor?.documentId === node.id;
  const hasTwoActions = canCreate && isActionsEnabled;
  // Mobile always shows the row actions (no hover), so the title must
  // permanently reserve room for them or long titles run underneath the (+).
  // The reserves match the action cluster's right offset and touch-sized
  // buttons, leaving just a few px between the ellipsis and the icon ink.
  const mobileTitlePr = hasTwoActions
    ? 'pointer-coarse:pr-[62px]'
    : canCreate || isActionsEnabled
      ? 'pointer-coarse:pr-[34px]'
      : 'pointer-coarse:pr-0';

  const rowStyle: React.CSSProperties = {
    paddingLeft: `${indentPx}px`,
    ...(isSticky
      ? {
          // Every level of a stuck stack sits one rendered row pitch below its
          // parent, so the multiplier has to be the measured pitch, not 32px.
          top: `calc(var(--nd-sticky-base, var(--nd-sticky-header, 30px)) + var(--nd-sticky-row-pitch, 34px) * ${depth})`,
          zIndex: stickyZIndex,
        }
      : undefined),
  };

  return (
    <li
      ref={setNodeRef}
      className="relative flex flex-col gap-px"
      style={{ opacity: isDragging ? 0.35 : 1 }}
      data-doc-actions-root={node.id}
    >
      <div
        {...attributes}
        {...listeners}
        role="button"
        tabIndex={0}
        data-sidebar-row=""
        className={`group/tree-item-row relative w-full flex items-center gap-2 py-1.5 pointer-coarse:py-2.5 px-2.5 rounded-sm text-left transition-colors duration-100 cursor-pointer ${
          // The 1px flex gap below a stuck row is part of the stack pitch, so it
          // has to be painted over or the rows sliding underneath show through it.
          isSticky ? 'sticky [box-shadow:0_1px_0_0_var(--color-sidebar)]' : ''
        } ${
          isDropTarget
            ? 'nd-tree-drop-highlight'
            : isActive
              ? isSticky
                ? 'bg-sidebar-accent text-sidebar-foreground font-medium hover:bg-sidebar-accent hover:text-sidebar-foreground'
                : 'bg-sidebar-accent/70 text-sidebar-foreground font-medium hover:bg-sidebar-accent hover:text-sidebar-foreground'
              : isSticky
                ? 'bg-sidebar text-sidebar-foreground/90 hover:bg-sidebar-accent hover:text-sidebar-foreground'
                : 'text-sidebar-foreground/90 hover:bg-sidebar-accent hover:text-sidebar-foreground'
        }`}
        style={rowStyle}
        onClick={() => onSelectDocument(node.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectDocument(node.id);
          }
        }}
      >
        {/*
          Touch devices have no hover, so the chevron that swaps in over the
          document icon above can never be reached. Give coarse pointers their
          own always-visible slot; the wrapper is rendered for every row so
          siblings keep a consistent indent.
        */}
        <span className="hidden pointer-coarse:inline-flex h-[17px] w-[17px] flex-shrink-0 items-center justify-center">
          <button
            type="button"
            onClick={handleToggleExpand}
            className="flex h-[22px] w-[22px] items-center justify-center rounded-sm text-sidebar-foreground/60 hover:text-sidebar-foreground hover:bg-sidebar-foreground/10 cursor-pointer"
            aria-label={node.isExpanded ? 'Collapse' : 'Expand'}
          >
            <ChevronRight
              size={17}
              className={`transition-transform duration-150 ${
                node.isExpanded ? 'rotate-90' : 'rotate-0'
              }`}
            />
          </button>
        </span>

        {/* Icon - page icon when set, document glyph otherwise; chevron swaps in
            on hover for expandable items. The icon stays visible on touch (left
            of the title); only the hover-swap chevron is desktop-only since
            coarse pointers have their own always-visible chevron slot above. */}
        <div className="relative flex h-[17px] w-[17px] flex-shrink-0 items-center justify-center">
          <DocRowIcon
            icon={node.icon}
            className="absolute inset-0 flex items-center justify-center opacity-80 transition-opacity group-hover/tree-item-row:opacity-0"
            glyphClassName="absolute inset-0 opacity-80 group-hover/tree-item-row:opacity-0 transition-opacity"
          />
          <button
            type="button"
            onClick={handleToggleExpand}
            className="absolute -inset-0.5 flex items-center justify-center rounded-sm text-sidebar-foreground/60 opacity-0 group-hover/tree-item-row:opacity-100 transition-opacity hover:text-sidebar-foreground hover:bg-sidebar-foreground/10 cursor-pointer pointer-coarse:hidden"
            aria-label={node.isExpanded ? 'Collapse' : 'Expand'}
          >
            <ChevronRight
              size={17}
              className={`transition-transform duration-150 ${
                node.isExpanded ? 'rotate-90' : 'rotate-0'
              }`}
            />
          </button>
        </div>

        {/* Title */}
        <span
          className={`text-[14px] truncate flex-1 min-w-0 ${mobileTitlePr} ${
            isMenuOpen
              ? hasTwoActions
                ? 'pr-11'
                : 'pr-6'
              : hasTwoActions
                ? 'group-hover/tree-item-row:pr-11'
                : 'group-hover/tree-item-row:pr-6'
          }`}
        >
          {node.title || 'Untitled'}
        </span>

        {/* Action buttons on hover, always visible on touch. */}
        <div
          className={`absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5 pointer-coarse:gap-0 bg-transparent transition-opacity pointer-coarse:opacity-100 ${
            docActionsAnchor?.documentId === node.id
              ? 'opacity-100'
              : 'opacity-0 group-hover/tree-item-row:opacity-100'
          }`}
        >
          {canCreate && (
            <button
              type="button"
              onClick={handleCreateChild}
              title="Add a document inside"
              aria-label="Add a document inside"
              className="p-1 -m-0.5 rounded-sm hover:bg-sidebar-foreground/15 text-sidebar-foreground/70 hover:text-sidebar-foreground transition-colors cursor-pointer pointer-coarse:p-1.5 pointer-coarse:m-0"
            >
              <Plus size={16} />
            </button>
          )}

          {isActionsEnabled && (
            <button
              type="button"
              aria-label={`Document actions for ${node.title || 'Untitled'}`}
              onClick={(e) => onToggleDocumentActions(e, node.id, actionType)}
              className="p-1 -m-0.5 rounded-sm hover:bg-sidebar-foreground/15 text-sidebar-foreground/70 hover:text-sidebar-foreground transition-colors cursor-pointer pointer-coarse:p-1.5 pointer-coarse:m-0"
            >
              <MoreHorizontal size={16} />
            </button>
          )}
        </div>

        {/* Drop zones: top/bottom for reordering (line), middle for reparenting (highlight) */}
        {!dndDisabled && (
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            <div ref={setTopZoneRef} className="absolute left-0 right-0 top-0 h-[30%]" />
            <div ref={setMidZoneRef} className="absolute left-0 right-0 top-[30%] h-[40%]" />
            <div ref={setBottomZoneRef} className="absolute left-0 right-0 bottom-0 h-[30%]" />
          </div>
        )}

        {/* Reorder drop line at the top edge */}
        {!dndDisabled && showLineTop && (
          <div className="nd-tree-drop-line pointer-events-none absolute left-2 right-2 -top-px h-[3px] rounded-full z-20" />
        )}

        {/* Reorder drop line at the bottom edge */}
        {!dndDisabled && showLineBottom && (
          <div className="nd-tree-drop-line pointer-events-none absolute left-2 right-2 -bottom-px h-[3px] rounded-full z-20" />
        )}
      </div>

      {/* Recursive Child List */}
      {showChildren && (
        <ul className="flex flex-col gap-px relative z-0">
          {node.isLoading ? (
            <div
              className="flex items-center gap-2 py-1"
              style={{ paddingLeft: `${indentPx + 20}px` }}
            >
              <div className="h-[17px] w-[17px] rounded bg-sidebar-foreground/10 animate-pulse" />
              <div className="h-3 w-28 rounded bg-sidebar-foreground/10 animate-pulse" />
            </div>
          ) : node.childrenLoaded && visibleChildren.length === 0 ? (
            !forceShowChildren && (
              <div
                ref={setEmptyZoneRef}
                className="relative min-h-[26px] py-1 text-[13px] text-muted-foreground/50 italic select-none"
                style={{ paddingLeft: `${indentPx + 24}px` }}
              >
                No documents inside
                {!dndDisabled && showEmptyLine && (
                  <div className="nd-tree-drop-line pointer-events-none absolute left-2 right-2 -bottom-px h-[3px] rounded-full z-20" />
                )}
              </div>
            )
          ) : (
            visibleChildren.map((childId) => (
              <SidebarTreeItem
                key={childId}
                nodeId={childId}
                depth={depth + 1}
                activeDocId={activeDocId}
                onSelectDocument={onSelectDocument}
                onCreateChild={onCreateChild}
                isActionsEnabled={isActionsEnabled}
                canCreateChildren={canCreateChildren}
                docActionsAnchor={docActionsAnchor}
                onToggleDocumentActions={onToggleDocumentActions}
                resolveActionType={resolveActionType}
                excludedNodeIds={excludedNodeIds}
                treeApi={treeApiProp}
                dndDisabled={dndDisabled}
                visibleIds={visibleIds}
                forceShowChildren={forceShowChildren}
                reorderEnabled={reorderEnabled}
              />
            ))
          )}
          {node.childrenTruncated && !node.isLoading && (
            <div
              className="py-1 text-[13px] text-muted-foreground/50 italic select-none"
              style={{ paddingLeft: `${indentPx + 24}px` }}
            >
              Showing the first {MAX_PUBLIC_CHILDREN_PAGES * PUBLIC_CHILDREN_PAGE_SIZE} documents
            </div>
          )}
        </ul>
      )}
    </li>
  );
}

// NOTE: deliberately not memo()ed. Rows subscribe to the DnD context (treeApi
// + dropState), and context updates re-render consumers regardless of props
// memo — every store write mints a new `nodes` identity, so memo would only
// skip parent-only re-renders while implying a per-row isolation that does
// not exist. URL minting itself is already deduped and bounded in
// attachment.service.
