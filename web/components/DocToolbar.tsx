'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Awareness } from '@y/protocols/awareness';
import { SharePanel } from '@/components/SharePanel';
import { Comments, MoreHorizontal, Share } from '@/icons/index';
import { ViewerStack } from '@/components/ViewerStack';
import { useDocumentViewers } from '@/hooks/useDocumentViewers.hook';
import { formatRelativeTime } from '@/lib/relative-time.util';
import { useAppDispatch, useAppSelector } from '@/stores/hooks';
import { setCollapsed, toggleSpacesOpen } from '@/stores/sidebar/sidebar.slice';
import { useIsMobileLayout } from '@/hooks/useMediaQuery.hook';
import { useDocumentBreadcrumbs } from '@/hooks/useDocumentBreadcrumbs.hook';
import { OFFLINE_DOCUMENT_SELECT_EVENT } from '@/lib/offline-navigation.util';
import { PageIcon } from '@/components/page/PageIcon';
import { DocToolbarMenu } from '@/components/DocToolbarMenu';
import { useDismissableMenu } from '@/components/sidebar/useDismissableMenu';
import {
  WorkspaceIconTile,
  workspaceIconTileStyle,
} from '@/components/workspace/WorkspaceIconTile';
import type { DocumentBreadcrumbItem, DocumentSpaceSummary } from '@/services/document.service';
import type { DocumentIcon, DocumentPageWidth } from '@/types/document.types';

/** "Edited 5 mins ago"; anything older than yesterday reads as a calendar date. */
function formatLastEdited(dateStr: string | undefined | null): string {
  const relative = formatRelativeTime(dateStr, { maxRelativeDays: 1 });
  return relative ? `Edited ${relative}` : '';
}

interface DocToolbarProps {
  /** documentId used for share panel and hierarchy */
  documentId: string;
  /** Current document title for live breadcrumb updates */
  documentTitle?: string;
  /** Current document icon, rendered ahead of the active crumb */
  documentIcon?: DocumentIcon | null;
  /** Optional navigation callback */
  onNavigateDocument?: (id: string) => void;
  /** Whether the authenticated user can open the share panel */
  isShareEnabled: boolean;
  /** ISO string of when the document was last edited */
  updatedAt?: string | null;
  /** Whether the browser is offline and edits may need local sync fallback */
  isOffline: boolean;
  /** Number of local edits pending sync (shown in offline tooltip) */
  pendingEdits?: number;
  /** Whether to show the comments sidebar toggle button */
  showCommentsButton?: boolean;
  /** Whether the comments sidebar is currently open */
  isCommentsSidebarOpen?: boolean;
  /** Number of currently open threads */
  openCommentsCount?: number;
  /** Callback to toggle the comments sidebar */
  onCommentsToggle?: () => void;
  /** Whether to show a guest-access notice in the top toolbar */
  showGuestNotice?: boolean;
  /** Callback for the guest notice auth CTA */
  onGuestNoticeCtaClick?: () => void;
  /** Whether to show a trash notice in the top toolbar */
  showTrashNotice?: boolean;
  /** Whether the viewer may restore/purge the trashed document (EDIT access or owner) */
  canManageTrash?: boolean;
  /** Whether the viewer may manage sharing settings (OWNER access, directly or inherited) */
  canManageSharing?: boolean;
  /** Space context for the share panel when the page lives in a space */
  documentSpace?: DocumentSpaceSummary | null;
  /** Callback to restore the document from trash */
  onRestore?: () => void;
  /** Current document reading column width preset */
  pageWidth?: DocumentPageWidth;
  /** Whether the viewer may change the document's saved page width */
  canEditPageWidth?: boolean;
  /** Callback to update the document's reading column width preset */
  onPageWidthChange?: (width: DocumentPageWidth) => void;
  /** Whether version history can be opened (signed in, online, not trashed, realtime available) */
  canViewVersionHistory?: boolean;
  /** Whether the version history rail is currently open */
  isVersionHistoryOpen?: boolean;
  /** Callback to toggle the version history rail */
  onVersionHistoryToggle?: () => void;
  /** Receives the element where the history panel mounts Restore/Close. */
  versionHistoryActionsRef?: (node: HTMLDivElement | null) => void;
  /** Yjs awareness instance for live peer presence */
  awareness?: Awareness | null;
}

export function DocToolbar({
  documentId,
  documentTitle,
  documentIcon,
  onNavigateDocument,
  isShareEnabled,
  updatedAt,
  isOffline,
  pendingEdits = 0,
  showCommentsButton = false,
  isCommentsSidebarOpen = false,
  openCommentsCount = 0,
  onCommentsToggle,
  showGuestNotice = false,
  onGuestNoticeCtaClick,
  showTrashNotice = false,
  canManageTrash = false,
  canManageSharing = false,
  documentSpace = null,
  onRestore,
  pageWidth = 'DEFAULT',
  canEditPageWidth = false,
  onPageWidthChange,
  canViewVersionHistory = false,
  isVersionHistoryOpen = false,
  onVersionHistoryToggle,
  versionHistoryActionsRef,
  awareness,
}: DocToolbarProps) {
  const router = useRouter();
  const isMobileLayout = useIsMobileLayout();
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [showOfflineTooltip, setShowOfflineTooltip] = useState(false);
  const [isOverflowMenuOpen, setIsOverflowMenuOpen] = useState(false);
  // Presence is not a sharing feature: Yhub awareness carries who is here now, and
  // `/viewers` carries who has been here. The hook decides both on its own.
  const viewers = useDocumentViewers({ documentId, awareness });
  const hasOtherViewers = viewers.some((viewer) => !viewer.isCurrentUser);
  const showViewerStack = isShareEnabled && !isVersionHistoryOpen && hasOtherViewers;

  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);

  const dispatch = useAppDispatch();
  const isSidebarCollapsed = useAppSelector((state) => state?.sidebar?.isCollapsed ?? false);
  const isSpacesOpen = useAppSelector((state) => state?.sidebar?.isSpacesOpen ?? true);
  const accessToken = useAppSelector((state) => state?.auth?.accessToken ?? null);

  // Hook to get full document hierarchy (reactive to live title edits and tree updates)
  const { breadcrumbs, space } = useDocumentBreadcrumbs(documentId, documentTitle, documentIcon);

  const handleSpaceClick = useCallback(() => {
    if (isSidebarCollapsed) {
      dispatch(setCollapsed(false));
    }
    if (!isSpacesOpen) {
      dispatch(toggleSpacesOpen());
    }
  }, [dispatch, isSidebarCollapsed, isSpacesOpen]);

  const handleShareToggle = useCallback(() => {
    setIsShareOpen((prev) => !prev);
  }, []);

  const handleNavigate = useCallback(
    (targetId: string) => {
      if (targetId === documentId) return;
      setIsOverflowMenuOpen(false);

      if (onNavigateDocument) {
        onNavigateDocument(targetId);
        return;
      }

      if (isOffline || (typeof window !== 'undefined' && !navigator.onLine)) {
        window.dispatchEvent(
          new CustomEvent(OFFLINE_DOCUMENT_SELECT_EVENT, {
            detail: { id: targetId },
          })
        );
        return;
      }

      router.push(`/doc/${targetId}`);
    },
    [documentId, onNavigateDocument, isOffline, router]
  );

  useDismissableMenu({
    isOpen: isOverflowMenuOpen,
    triggerRef: overflowMenuRef,
    popupRef: overflowMenuRef,
    onDismiss: () => setIsOverflowMenuOpen(false),
  });

  const lastEditedLabel = formatLastEdited(updatedAt);
  const offlineTooltipId = 'doc-offline-tooltip';
  const offlineTooltipText =
    pendingEdits > 0
      ? `${pendingEdits} edit${pendingEdits === 1 ? '' : 's'} pending sync`
      : 'No local edits pending sync';
  const isCommentsButtonDisabled = !onCommentsToggle;
  const commentsSummary =
    openCommentsCount > 0
      ? `${openCommentsCount} open thread${openCommentsCount === 1 ? '' : 's'}`
      : 'No open threads';
  const shouldShowGuestNotice = showGuestNotice && !!onGuestNoticeCtaClick;
  const isOfflineTooltipOpen = isOffline && showOfflineTooltip;

  // Breadcrumbs rendering:
  // When hierarchy is > 3 levels: [First Root] / [...] / [Immediate Parent] / [Current Doc]
  const shouldCollapseBreadcrumbs = breadcrumbs.length > 3;
  const rootItem = shouldCollapseBreadcrumbs ? breadcrumbs[0] : null;
  const intermediateItems = shouldCollapseBreadcrumbs ? breadcrumbs.slice(1, -2) : [];
  const parentItem = shouldCollapseBreadcrumbs ? breadcrumbs[breadcrumbs.length - 2] : null;
  const currentItem =
    breadcrumbs.length > 0
      ? breadcrumbs[breadcrumbs.length - 1]
      : { id: documentId, title: documentTitle || 'Untitled', icon: documentIcon ?? null };

  const spaceTile = workspaceIconTileStyle(space?.icon);

  // Left offset tracking: aligns pixel-perfectly with the left sidebar edge.
  // While history is open that rail replaces the navigation sidebar, so the
  // toolbar follows the history width even when the navigation was collapsed.
  const showsExpandedLeftRail = isVersionHistoryOpen || !isSidebarCollapsed;
  const leftPositionStyle = {
    left: isMobileLayout
      ? 'calc(0.5rem + env(safe-area-inset-left, 0px) + 2.375rem)'
      : showsExpandedLeftRail
        ? 'calc(var(--nd-sidebar-width, 256px) + 12px)'
        : 'var(--nd-doc-toolbar-collapsed-left)',
  };

  return (
    <>
      {/* Where the page ends under this row: the document scrolls beneath the
          toolbar, so its own background has to take over here. */}
      <div aria-hidden="true" className="nd-doc-toolbar-fade" />

      {/* ── Left most toolbar: Document Hierarchy Breadcrumbs (Notion-style) ── */}
      <div
        className={`
          nd-doc-toolbar-left fixed top-2 z-40
          flex items-center gap-0.5 min-w-0
          ${showViewerStack ? 'max-w-[calc(100vw-17rem)]' : 'max-w-[calc(100vw-6.5rem)]'}
          ${
            showsExpandedLeftRail
              ? 'md:max-w-[calc(100vw-var(--nd-sidebar-width,256px)-260px)]'
              : 'md:max-w-[var(--nd-doc-toolbar-collapsed-max-width)]'
          }
          h-9 md:h-7 select-none pointer-events-auto
          transition-[left] duration-300
        `}
        style={leftPositionStyle}
        role="navigation"
        aria-label="Document hierarchy"
      >
        {space && (
          <>
            <button
              type="button"
              onClick={handleSpaceClick}
              title={`Space "${space.name}"`}
              aria-label={`Space "${space.name}"`}
              className="
                hidden md:inline-flex
                group/crumb items-center gap-1.5 rounded-sm px-1.5 py-0.5
                text-[14px] font-normal leading-normal text-muted-foreground
                hover:text-foreground hover:bg-[var(--nd-toolbar-hover-bg)]
                transition-colors duration-150 max-w-[130px] sm:max-w-[170px]
                cursor-pointer shrink-0
                focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring
              "
            >
              <span
                style={spaceTile.style}
                className={`flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center overflow-hidden rounded-[4px] ${spaceTile.className}`}
                data-testid={space.icon ? undefined : 'space-placeholder'}
              >
                <WorkspaceIconTile
                  icon={space.icon}
                  size={18}
                  fallback="space"
                  accessToken={accessToken}
                />
              </span>
              <span className="truncate leading-normal">{space.name}</span>
            </button>

            <span
              className="hidden md:inline text-muted-foreground/35 select-none text-[13px] font-light px-0.5 shrink-0"
              aria-hidden="true"
            >
              /
            </span>
          </>
        )}

        {shouldCollapseBreadcrumbs ? (
          <>
            {/* Root Document */}
            {rootItem && (
              <button
                type="button"
                onClick={() => handleNavigate(rootItem.id)}
                title={`Open "${rootItem.title || 'Untitled'}"`}
                aria-label={`Open "${rootItem.title || 'Untitled'}"`}
                className="
                  hidden md:inline-flex
                  group/crumb items-center gap-2 rounded-sm px-1.5 py-0.5
                  text-[14px] font-normal leading-normal text-muted-foreground
                  hover:text-foreground hover:bg-[var(--nd-toolbar-hover-bg)]
                  transition-colors duration-150 max-w-[130px] sm:max-w-[170px]
                  cursor-pointer shrink-0
                  focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring
                "
              >
                {rootItem.icon ? (
                  <PageIcon icon={rootItem.icon} size={16} className="flex-shrink-0" />
                ) : null}
                <span className="truncate leading-normal">{rootItem.title || 'Untitled'}</span>
              </button>
            )}

            <span
              className="hidden md:inline text-muted-foreground/35 select-none text-[13px] font-light px-0.5 shrink-0"
              aria-hidden="true"
            >
              /
            </span>

            {/* Collapsed Ellipsis with Dropdown */}
            <div
              className="relative hidden md:inline-flex items-center shrink-0"
              ref={overflowMenuRef}
            >
              <button
                type="button"
                onClick={() => setIsOverflowMenuOpen((prev) => !prev)}
                aria-haspopup="menu"
                aria-expanded={isOverflowMenuOpen}
                aria-label="Show intermediate parent documents"
                title="Show intermediate parent documents"
                className="
                  inline-flex items-center justify-center rounded-sm px-1 py-1
                  text-muted-foreground hover:text-foreground hover:bg-[var(--nd-toolbar-hover-bg)]
                  transition-colors duration-150 cursor-pointer shrink-0
                  focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring
                "
              >
                <MoreHorizontal size={16} wide />
              </button>

              {isOverflowMenuOpen && (
                <div
                  role="menu"
                  className="
                    absolute top-full left-0 mt-1.5 min-w-[180px] max-w-[260px]
                    rounded-md border border-border/80 bg-popover p-1 shadow-md
                    z-50 animate-in fade-in duration-100
                  "
                >
                  {intermediateItems.map((item: DocumentBreadcrumbItem) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      onClick={() => handleNavigate(item.id)}
                      title={`Open "${item.title || 'Untitled'}"`}
                      aria-label={`Open "${item.title || 'Untitled'}"`}
                      className="
                        w-full rounded-sm px-2 py-1.5 text-left text-[13.5px] leading-normal
                        text-popover-foreground hover:bg-accent hover:text-accent-foreground
                        transition-colors flex items-center gap-2 cursor-pointer
                      "
                    >
                      {item.icon ? (
                        <PageIcon icon={item.icon} size={16} className="flex-shrink-0" />
                      ) : null}
                      <span className="truncate leading-normal">{item.title || 'Untitled'}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <span
              className="hidden md:inline text-muted-foreground/35 select-none text-[13px] font-light px-0.5 shrink-0"
              aria-hidden="true"
            >
              /
            </span>

            {/* Immediate Parent Document */}
            {parentItem && (
              <button
                type="button"
                onClick={() => handleNavigate(parentItem.id)}
                title={`Open "${parentItem.title || 'Untitled'}"`}
                aria-label={`Open "${parentItem.title || 'Untitled'}"`}
                className="
                  hidden md:inline-flex
                  group/crumb items-center gap-2 rounded-sm px-1.5 py-0.5
                  text-[14px] font-normal leading-normal text-muted-foreground
                  hover:text-foreground hover:bg-[var(--nd-toolbar-hover-bg)]
                  transition-colors duration-150 max-w-[130px] sm:max-w-[170px]
                  cursor-pointer shrink-0
                  focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring
                "
              >
                {parentItem.icon ? (
                  <PageIcon icon={parentItem.icon} size={16} className="flex-shrink-0" />
                ) : null}
                <span className="truncate leading-normal">{parentItem.title || 'Untitled'}</span>
              </button>
            )}

            <span
              className="hidden md:inline text-muted-foreground/35 select-none text-[13px] font-light px-0.5 shrink-0"
              aria-hidden="true"
            >
              /
            </span>

            {/* Current Active Document */}
            <span
              aria-current="page"
              className="
                inline-flex items-center gap-2 rounded-sm px-1.5 py-0.5
                text-[14px] font-medium leading-normal text-foreground
                min-w-0 sm:max-w-[220px] md:max-w-[280px]
                md:shrink-0 select-none
              "
            >
              {currentItem.icon ? (
                <PageIcon icon={currentItem.icon} size={16} className="flex-shrink-0" />
              ) : null}
              <span className="truncate leading-normal">{currentItem.title || 'Untitled'}</span>
            </span>
          </>
        ) : (
          breadcrumbs.map((item, index) => {
            const isCurrent = index === breadcrumbs.length - 1;
            return (
              // Only the active document survives on mobile; the trail is
              // readable in the navigation drawer.
              <span
                key={item.id}
                className={`min-w-0 md:shrink-0 items-center ${
                  isCurrent ? 'inline-flex' : 'hidden md:inline-flex'
                }`}
              >
                {isCurrent ? (
                  <span
                    aria-current="page"
                    className="
                      inline-flex items-center gap-2 rounded-sm px-1.5 py-0.5
                      text-[14px] font-medium leading-normal text-foreground
                      min-w-0 sm:max-w-[220px] md:max-w-[280px]
                      md:shrink-0 select-none
                    "
                  >
                    {item.icon ? (
                      <PageIcon icon={item.icon} size={16} className="flex-shrink-0" />
                    ) : null}
                    <span className="truncate leading-normal">{item.title || 'Untitled'}</span>
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => handleNavigate(item.id)}
                      title={`Open "${item.title || 'Untitled'}"`}
                      aria-label={`Open "${item.title || 'Untitled'}"`}
                      className="
                        group/crumb inline-flex items-center gap-2 rounded-sm px-1.5 py-0.5
                        text-[14px] font-normal leading-normal text-muted-foreground
                        hover:text-foreground hover:bg-[var(--nd-toolbar-hover-bg)]
                        transition-colors duration-150 max-w-[130px] sm:max-w-[170px]
                        cursor-pointer shrink-0
                        focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring
                      "
                    >
                      {item.icon ? (
                        <PageIcon icon={item.icon} size={16} className="flex-shrink-0" />
                      ) : null}
                      <span className="truncate leading-normal">{item.title || 'Untitled'}</span>
                    </button>
                    <span
                      className="text-muted-foreground/35 select-none text-[13px] font-light px-0.5 shrink-0"
                      aria-hidden="true"
                    >
                      /
                    </span>
                  </>
                )}
              </span>
            );
          })
        )}

        {/* ── Offline badge ── */}
        {isOffline && (
          <div
            className="relative inline-flex items-center ml-1.5 pointer-events-auto shrink-0"
            role="button"
            tabIndex={0}
            aria-label="Offline sync status"
            aria-expanded={isOfflineTooltipOpen}
            aria-describedby={isOfflineTooltipOpen ? offlineTooltipId : undefined}
            onMouseEnter={() => setShowOfflineTooltip(true)}
            onMouseLeave={() => setShowOfflineTooltip(false)}
            onFocus={() => setShowOfflineTooltip(true)}
            onBlur={() => setShowOfflineTooltip(false)}
            onClick={() => setShowOfflineTooltip((prev) => !prev)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                setShowOfflineTooltip(true);
              }
              if (event.key === 'Escape') {
                setShowOfflineTooltip(false);
              }
            }}
          >
            <div
              className="
                inline-flex items-center gap-1.5 rounded-full
                border border-border/60 bg-background/80 backdrop-blur-sm
                px-2 py-0.5
                text-[12px] text-muted-foreground
                select-none cursor-default
                transition-colors duration-150
                hover:bg-[var(--nd-toolbar-hover-bg)]
              "
            >
              <span
                className="h-1.5 w-1.5 rounded-full bg-muted-foreground/50"
                aria-hidden="true"
              />
              <span className="hidden sm:inline">Offline</span>
            </div>

            {isOfflineTooltipOpen && (
              <div
                id={offlineTooltipId}
                role="tooltip"
                className="
                  absolute top-full mt-1.5 left-0
                  rounded-lg border border-border/60
                  bg-background shadow-lg shadow-black/10
                  px-3 py-2.5
                  whitespace-nowrap
                  pointer-events-none
                  animate-in fade-in duration-100
                  z-50
                "
              >
                <div className="text-[12px] font-medium text-foreground">Offline changes</div>
                <div className="mt-0.5 text-[12px] text-muted-foreground">{offlineTooltipText}</div>
              </div>
            )}
          </div>
        )}
      </div>

      {/*
        ── Top-right toolbar ──
        `order` swaps the notices and the controls below `md`: mobile gets a
        single row of controls with the notices wrapped underneath, instead of a
        notice pushing the controls off the screen edge.
      */}
      <div className="nd-doc-toolbar fixed top-2 right-2 z-40 flex items-center gap-1.5 h-9 md:h-[30px]">
        {!isVersionHistoryOpen && showTrashNotice && canManageTrash && (
          <div
            className="
              order-2 md:order-1
              inline-flex items-center gap-1.5 rounded-lg
              border border-border/70 bg-background/85 backdrop-blur-sm
              px-2.5 py-1 sm:px-3
              text-[12.5px] sm:text-[13px] text-muted-foreground
              shadow-sm text-left leading-snug
              max-w-[calc(100vw-1rem)] sm:max-w-none
              sm:whitespace-nowrap
            "
          >
            <span>This document is in the trash.</span>
            {onRestore && (
              <>
                <button
                  type="button"
                  onClick={onRestore}
                  className="
                    rounded-sm px-0.5
                    font-medium text-foreground
                    underline decoration-foreground/30 underline-offset-3
                    hover:text-primary hover:decoration-primary/60
                    focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50
                    transition-colors cursor-pointer
                  "
                >
                  Restore
                </button>
                <span>it to make edits.</span>
              </>
            )}
          </div>
        )}

        {!isVersionHistoryOpen && showTrashNotice && !canManageTrash && (
          <div
            className="
              order-2 md:order-1
              inline-flex items-center gap-1.5 rounded-lg
              border border-border/70 bg-background/85 backdrop-blur-sm
              px-2.5 py-1 sm:px-3
              text-[12.5px] sm:text-[13px] text-muted-foreground
              shadow-sm text-left leading-snug
              max-w-[calc(100vw-1rem)] sm:max-w-none
              sm:whitespace-nowrap
            "
          >
            <span className="sm:hidden">
              This document is in the owner&apos;s trash. You have read-only access.
            </span>
            <span className="hidden sm:inline">
              This document is in the owner&apos;s trash. You have read-only access and can view it,
              but only people with edit access can restore or delete it.
            </span>
          </div>
        )}

        {!isVersionHistoryOpen && shouldShowGuestNotice && (
          <div
            className="
              order-2 md:order-1
              inline-flex items-center gap-1.5 rounded-lg
              border border-border/70 bg-background/85 backdrop-blur-sm
              px-2.5 py-1 sm:px-3
              text-[12.5px] sm:text-[13px] text-muted-foreground
              shadow-sm text-left leading-snug
              max-w-[calc(100vw-1rem)] sm:max-w-none
              sm:whitespace-nowrap
            "
          >
            <span>You are viewing a shared document as a guest.</span>
            <button
              type="button"
              onClick={() => onGuestNoticeCtaClick?.()}
              className="
                rounded-sm px-0.5
                font-medium text-foreground
                underline decoration-foreground/30 underline-offset-3
                hover:text-primary hover:decoration-primary/60
                focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50
                transition-colors cursor-pointer
              "
            >
              Sign in
            </button>
            <span className="hidden lg:inline">to access your own documents.</span>
          </div>
        )}

        {/* One gap for the whole cluster: every control is a 30px-tall box with
            its glyph inked edge to edge (see MoreHorizontal), and the Share pill
            keeps a sliver of its own air outside its outline (md:mx-0.5). */}
        <div className="order-1 md:order-2 flex items-center gap-1.5 md:gap-2 shrink-0">
          {/* Last edited: history previews a frozen version, so the live
              "edited" timestamp would describe the wrong content. It carries the
              same horizontal padding as the Share button below it. */}
          {!isVersionHistoryOpen && lastEditedLabel && (
            <span className="text-[13.5px] text-muted-foreground/80 select-none hidden sm:block md:px-1">
              {lastEditedLabel}
            </span>
          )}

          {showViewerStack && <ViewerStack viewers={viewers} />}

          {/* Share button (history owns the toolbar's right side) */}
          {isShareEnabled && !isVersionHistoryOpen && (
            <button
              ref={shareButtonRef}
              id="doc-share-btn"
              type="button"
              onClick={handleShareToggle}
              aria-haspopup="dialog"
              aria-expanded={isShareOpen}
              aria-label="Share document"
              className="
                inline-flex items-center justify-center rounded-sm
                h-9 w-8
                md:w-auto md:gap-1.5
                md:mx-0.5
                md:border md:border-border md:bg-background
                md:px-2 md:h-[30px] md:py-[5px]
                text-[13.5px] font-medium leading-none text-foreground
                transition-colors duration-150
                hover:bg-[var(--nd-toolbar-hover-bg)]
                cursor-pointer
              "
            >
              <Share />
              <span className="hidden md:inline">Share</span>
            </button>
          )}

          {/* Comments toggle sits after Share so the reading actions cluster. */}
          {showCommentsButton && (
            <button
              id="doc-comments-btn"
              type="button"
              onClick={onCommentsToggle}
              disabled={isCommentsButtonDisabled}
              aria-pressed={isCommentsSidebarOpen}
              aria-label={`${isCommentsSidebarOpen ? 'Close' : 'Open'} comments sidebar. ${commentsSummary}.`}
              className={[
                // 36px on touch, 30px under a mouse. Same box as the actions
                // menu, which is what keeps the cluster's gaps even.
                'inline-flex items-center justify-center rounded-sm transition-colors duration-150 h-9 w-8 md:h-[30px] md:w-[30px] md:px-0 md:py-0',
                isCommentsButtonDisabled
                  ? 'text-muted-foreground opacity-60 cursor-not-allowed'
                  : isCommentsSidebarOpen
                    ? 'text-primary bg-[var(--nd-toolbar-hover-bg)] cursor-pointer'
                    : 'text-foreground hover:text-primary hover:bg-[var(--nd-toolbar-hover-bg)] cursor-pointer',
              ].join(' ')}
            >
              <Comments />
            </button>
          )}

          {isVersionHistoryOpen ? (
            // Restore / close are portaled here from the editor so they can read
            // the Yhub version controller without mounting a second editor view.
            <div
              ref={versionHistoryActionsRef}
              data-testid="version-history-toolbar-actions"
              className="flex items-center gap-1.5"
            />
          ) : (
            <DocToolbarMenu
              pageWidth={pageWidth}
              canEditPageWidth={canEditPageWidth}
              onPageWidthChange={onPageWidthChange}
              canViewVersionHistory={canViewVersionHistory}
              onVersionHistoryToggle={onVersionHistoryToggle}
            />
          )}
        </div>
      </div>

      {/* ── Share panel (dropdown) ── */}
      {isShareEnabled && (
        <SharePanel
          documentId={documentId}
          isOpen={isShareOpen}
          onClose={() => setIsShareOpen(false)}
          anchorRef={shareButtonRef}
          canManageSharing={canManageSharing}
          documentSpace={documentSpace}
          onNavigate={handleNavigate}
        />
      )}
    </>
  );
}
