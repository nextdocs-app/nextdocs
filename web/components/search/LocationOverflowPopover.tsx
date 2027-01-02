'use client';

import { useCallback, useEffect, useId, useRef, type FocusEvent, type MouseEvent } from 'react';
import { PageIcon } from '@/components/page/PageIcon';
import {
  WorkspaceIconTile,
  workspaceIconTileStyle,
} from '@/components/workspace/WorkspaceIconTile';
import { Close, DocumentText } from '@/icons';
import type { SearchPageFilter, SearchSpaceFilter } from '@/types/search.types';
import { useTrackedPopoverPosition } from './search-popover-position.util';

const MORE_POPOVER_OPTIONS = {
  width: 240,
  maxHeight: 220,
  flipMinSpace: 100,
};

export type TriggerPill =
  | {
      kind: 'space';
      id: string;
      label: string;
      item: SearchSpaceFilter;
    }
  | {
      kind: 'page';
      id: string;
      label: string;
      item: SearchPageFilter;
    };

export const PILL_REMOVE_CLASS =
  'pointer-events-auto relative inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-100 hover:bg-sidebar-accent hover:text-sidebar-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

const MORE_POPOVER_SURFACE_CLASS =
  'nd-search-more-popover pointer-events-auto overflow-y-auto overscroll-contain rounded-xl border border-border bg-card p-1.5 text-sidebar-foreground shadow-[0_8px_24px_-4px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.08)] dark:border-white/10 dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.55)]';

export function SpaceRowIcon({
  icon,
  accessToken,
}: {
  icon: SearchSpaceFilter['icon'];
  accessToken: string | null;
}) {
  const tile = workspaceIconTileStyle(icon);
  return (
    <span
      aria-hidden="true"
      style={tile.style}
      className={`inline-flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center overflow-hidden rounded-[4px] ${tile.className}`}
    >
      <WorkspaceIconTile icon={icon} size={18} accessToken={accessToken} fallback="space" />
    </span>
  );
}

export function PageRowIcon({
  icon,
  accessToken,
}: {
  icon: SearchPageFilter['icon'];
  accessToken: string | null;
}) {
  const isMedia = icon?.type === 'upload' || icon?.type === 'link';
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center overflow-hidden text-muted-foreground"
    >
      {icon ? (
        <PageIcon icon={icon} size={isMedia ? 18 : 15} accessToken={accessToken} />
      ) : (
        <DocumentText size={15} strokeWidth={1.75} className="opacity-80" />
      )}
    </span>
  );
}

export function LocationPillIcon({
  pill,
  accessToken,
}: {
  pill: TriggerPill;
  accessToken: string | null;
}) {
  return (
    <span className="flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center">
      {pill.kind === 'space' ? (
        <SpaceRowIcon icon={pill.item.icon} accessToken={accessToken} />
      ) : (
        <PageRowIcon icon={pill.item.icon} accessToken={accessToken} />
      )}
    </span>
  );
}

export interface LocationOverflowPopoverProps {
  hiddenPills: TriggerPill[];
  accessToken: string | null;
  supportsNativePopover: boolean;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onRemovePill: (pill: TriggerPill, options: { isLastOverflow: boolean }) => void;
}

/**
 * Overflow `+N` badge and hover/focus popover listing selected locations beyond
 * the inline pill budget. Clicking the badge pins the popover open until an
 * outside click, Escape, a second badge click, or removing the last item.
 * Marks itself with `data-search-popover` so the search dialog's non-`closedBy`
 * fallback treats clicks inside it as inside the dialog.
 */
export function LocationOverflowPopover({
  hiddenPills,
  accessToken,
  supportsNativePopover,
  isOpen,
  onOpenChange,
  onRemovePill,
}: LocationOverflowPopoverProps) {
  const badgeRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isPinnedRef = useRef(false);
  const popoverId = `${useId()}-more-locations`;

  const showPanel = isOpen && hiddenPills.length > 0;
  const { style: popoverStyle, measure: measurePosition } = useTrackedPopoverPosition(
    badgeRef,
    popoverRef,
    showPanel,
    MORE_POPOVER_OPTIONS,
    hiddenPills.length
  );

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeNow = useCallback(() => {
    cancelClose();
    isPinnedRef.current = false;
    onOpenChange(false);
  }, [cancelClose, onOpenChange]);

  const scheduleClose = useCallback(() => {
    if (isPinnedRef.current) {
      return;
    }
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      if (isPinnedRef.current) {
        return;
      }
      closeTimerRef.current = null;
      onOpenChange(false);
    }, 140);
  }, [cancelClose, onOpenChange]);

  const openNow = useCallback(() => {
    if (hiddenPills.length === 0) {
      return;
    }
    cancelClose();
    measurePosition();
    onOpenChange(true);
  }, [hiddenPills.length, cancelClose, measurePosition, onOpenChange]);

  useEffect(() => {
    if (!showPanel) {
      isPinnedRef.current = false;
      cancelClose();
    }
  }, [showPanel, cancelClose]);

  useEffect(() => {
    if (!supportsNativePopover) {
      return;
    }
    const popover = popoverRef.current;
    if (!popover) {
      return;
    }
    try {
      if (showPanel && !popover.matches(':popover-open')) {
        popover.showPopover();
      } else if (!showPanel && popover.matches(':popover-open')) {
        popover.hidePopover();
      }
    } catch {
      // Fall back silently if the browser rejects manual popover promotion.
    }
  }, [showPanel, supportsNativePopover]);

  useEffect(() => {
    if (!showPanel) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (badgeRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      closeNow();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closeNow();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [showPanel, closeNow]);

  useEffect(() => cancelClose, [cancelClose]);

  const handleRemove = (event: MouseEvent, pill: TriggerPill) => {
    event.stopPropagation();
    const isLastOverflow = hiddenPills.length <= 1;
    if (isLastOverflow) {
      closeNow();
    } else {
      cancelClose();
    }
    onRemovePill(pill, { isLastOverflow });
  };

  const handlePopoverBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && (popoverRef.current?.contains(next) || badgeRef.current?.contains(next))) {
      return;
    }
    scheduleClose();
  };

  const overflowLabel =
    hiddenPills.length === 1
      ? 'Show 1 more selected location'
      : `Show ${hiddenPills.length} more selected locations`;

  return (
    <>
      <button
        ref={badgeRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={showPanel}
        aria-controls={popoverId}
        aria-label={overflowLabel}
        onMouseEnter={openNow}
        onMouseLeave={scheduleClose}
        onFocus={openNow}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (next && popoverRef.current?.contains(next)) {
            return;
          }
          scheduleClose();
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (hiddenPills.length === 0) {
            return;
          }
          if (showPanel && isPinnedRef.current) {
            closeNow();
            return;
          }
          isPinnedRef.current = true;
          openNow();
        }}
        className="pointer-events-auto inline-flex h-[22px] flex-shrink-0 cursor-pointer items-center rounded-full border border-border/80 bg-background px-2 text-[12px] font-medium leading-none text-muted-foreground transition-colors duration-100 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring dark:border-white/15 dark:bg-white/10"
      >
        +{hiddenPills.length}
      </button>

      {showPanel && (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label="More selected locations"
          data-search-popover=""
          popover={supportsNativePopover ? 'manual' : undefined}
          style={popoverStyle}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          onFocus={cancelClose}
          onBlur={handlePopoverBlur}
          className={`${MORE_POPOVER_SURFACE_CLASS}${
            supportsNativePopover ? '' : ' nd-search-more-popover-fallback'
          }`}
        >
          <div className="flex flex-col gap-1.5">
            {hiddenPills.map((pill) => (
              <span
                key={`more-pill-${pill.kind}-${pill.id}`}
                title={pill.label}
                className="flex w-full min-w-0 items-center gap-2 rounded-full border border-border/80 bg-background py-1 pl-2 pr-1.5 text-[13px] font-medium leading-tight text-sidebar-foreground dark:border-white/15 dark:bg-white/10"
              >
                <LocationPillIcon pill={pill} accessToken={accessToken} />
                <span className="min-w-0 flex-1 truncate">{pill.label}</span>
                <button
                  type="button"
                  onClick={(event) => handleRemove(event, pill)}
                  aria-label={`Remove ${pill.label} filter`}
                  className={PILL_REMOVE_CLASS}
                >
                  <Close size={10} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
