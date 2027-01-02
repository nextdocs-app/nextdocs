'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { SectionHeading } from '@/components/SectionHeading';
import { Check, ChevronDown, Close, Layers, Search } from '@/icons';
import { MAX_SEARCH_SCOPE_FILTERS } from '@/services/search.service';
import type { SearchPageFilter, SearchSpaceFilter } from '@/types/search.types';
import {
  LocationOverflowPopover,
  LocationPillIcon,
  PageRowIcon,
  PILL_REMOVE_CLASS,
  SpaceRowIcon,
  type TriggerPill,
} from './LocationOverflowPopover';
import {
  emptySubscribe,
  getSupportsNativePopover,
  getSupportsPositionArea,
  useTrackedPopoverPosition,
} from './search-popover-position.util';
import { useLocationPickerData, type SearchPageCandidate } from './useLocationPickerData.hook';

export type { SearchPageCandidate };

const MAX_TRIGGER_PILLS = 2;

const PICKER_POSITION_OPTIONS = {
  width: 320,
  maxHeight: 360,
  flipMinSpace: 240,
};

const PILL_CLASS =
  'inline-flex min-w-0 max-w-full flex-shrink items-center gap-1.5 rounded-full border border-border/80 bg-background py-0.5 pl-1 pr-1 text-[13px] font-medium leading-tight text-sidebar-foreground shadow-[0_1px_1px_rgba(0,0,0,0.03)] animate-in fade-in zoom-in-95 duration-100 dark:border-white/15 dark:bg-white/10';

const POPOVER_SURFACE_CLASS =
  'nd-search-location-popover rounded-xl border border-border bg-card p-1.5 text-sidebar-foreground shadow-[0_8px_24px_-4px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.08)] dark:border-white/10 dark:shadow-[0_8px_24px_-4px_rgba(0,0,0,0.55)]';

const ROW_BASE_CLASS =
  'flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-100 pointer-coarse:py-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

const ROW_STATE_CLASS = (isSelected: boolean, isDisabled: boolean) =>
  isSelected
    ? 'cursor-pointer bg-sidebar-accent/70 text-sidebar-foreground dark:bg-white/10'
    : isDisabled
      ? 'cursor-not-allowed text-muted-foreground opacity-50'
      : 'cursor-pointer text-sidebar-foreground hover:bg-sidebar-accent/50 dark:hover:bg-white/5';

const HINT_BADGE_CLASS =
  'flex-shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-muted-foreground';

export interface SearchLocationPickerProps {
  selectedSpaces: SearchSpaceFilter[];
  selectedPages: SearchPageFilter[];
  onToggleSpace: (space: SearchSpaceFilter) => void;
  onTogglePage: (page: SearchPageFilter) => void;
  accessToken: string | null;
  isOnline: boolean;
  currentPage?: SearchPageCandidate | null;
  recentPages: SearchPageCandidate[];
}

/**
 * Multi-select location filter popover ("Spaces & pages") rendered inside the
 * native search `<dialog>`. Selected locations appear as pills directly on the
 * control, overflowing into `LocationOverflowPopover` past `MAX_TRIGGER_PILLS`.
 * Uses the Popover API and CSS Anchor Positioning where supported, with tracked
 * viewport-clamped fixed positioning for Firefox, Safari, and older browsers.
 */
export function SearchLocationPicker({
  selectedSpaces,
  selectedPages,
  onToggleSpace,
  onTogglePage,
  accessToken,
  isOnline,
  currentPage = null,
  recentPages,
}: SearchLocationPickerProps) {
  const supportsNativePopover = useSyncExternalStore(
    emptySubscribe,
    getSupportsNativePopover,
    () => false
  );
  const supportsPositionArea = useSyncExternalStore(
    emptySubscribe,
    getSupportsPositionArea,
    () => false
  );
  const needsFallbackPosition = !supportsNativePopover || !supportsPositionArea;

  const [isOpen, setIsOpen] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const baseId = useId();
  const popoverId = `${baseId}-location-popover`;
  const inputId = `${baseId}-location-input`;

  const trimmedQuery = pickerQuery.trim();
  const selectedCount = selectedSpaces.length + selectedPages.length;
  const atLimit = selectedCount >= MAX_SEARCH_SCOPE_FILTERS;

  const selectedSpaceIds = useMemo(
    () => new Set(selectedSpaces.map((space) => space.id)),
    [selectedSpaces]
  );
  const selectedPageIds = useMemo(
    () => new Set(selectedPages.map((page) => page.id)),
    [selectedPages]
  );

  const triggerPills = useMemo<TriggerPill[]>(
    () => [
      ...selectedSpaces.map((space) => ({
        kind: 'space' as const,
        id: space.id,
        label: space.name || 'Untitled',
        item: space,
      })),
      ...selectedPages.map((page) => ({
        kind: 'page' as const,
        id: page.id,
        label: page.title || 'Untitled',
        item: page,
      })),
    ],
    [selectedPages, selectedSpaces]
  );

  const visibleTriggerPills = triggerPills.slice(0, MAX_TRIGGER_PILLS);
  const hiddenTriggerPills = triggerPills.slice(MAX_TRIGGER_PILLS);
  // The overflow popover unmounts when the last hidden pill disappears without calling
  // onOpenChange(false). Derive its open state from the remaining pills and clear the
  // stale request so a later selection cannot reopen it and Escape is never swallowed.
  const isOverflowOpen = isMoreOpen && hiddenTriggerPills.length > 0;

  useEffect(() => {
    if (hiddenTriggerPills.length === 0 && isMoreOpen) {
      setIsMoreOpen(false);
    }
  }, [hiddenTriggerPills.length, isMoreOpen]);

  const {
    spaces,
    isLoadingSpaces,
    spacesError,
    retrySpaces,
    remotePages,
    isLoadingPages,
    pagesUsingCache,
    resetPageSearch,
  } = useLocationPickerData({ isOpen, trimmedQuery, accessToken, isOnline });

  const {
    style: fallbackStyle,
    measure: measureFallbackPosition,
    clear: clearFallbackPosition,
  } = useTrackedPopoverPosition(
    triggerRef,
    popoverRef,
    isOpen && needsFallbackPosition,
    PICKER_POSITION_OPTIONS,
    selectedCount
  );

  const closePicker = useCallback(
    (restoreFocus: boolean) => {
      setIsOpen(false);
      setPickerQuery('');
      resetPageSearch();
      clearFallbackPosition();

      if (supportsNativePopover) {
        const popover = popoverRef.current;
        if (popover) {
          try {
            if (popover.matches(':popover-open')) {
              popover.hidePopover();
            }
          } catch {
            // Ignore browsers that reject hiding an already dismissed popover.
          }
        }
      }

      if (restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [supportsNativePopover, resetPageSearch, clearFallbackPosition]
  );

  const handleTriggerPointerDown = useCallback(() => {
    if (needsFallbackPosition && !isOpen) {
      measureFallbackPosition();
    }
  }, [needsFallbackPosition, isOpen, measureFallbackPosition]);

  const handleTriggerClick = useCallback(() => {
    setIsMoreOpen(false);
    if (supportsNativePopover) {
      return;
    }
    if (isOpen) {
      closePicker(false);
      return;
    }
    measureFallbackPosition();
    setIsOpen(true);
  }, [supportsNativePopover, isOpen, closePicker, measureFallbackPosition]);

  // Keep React open state in sync with native popover toggles and light dismiss.
  useEffect(() => {
    if (!supportsNativePopover) {
      return;
    }
    const popover = popoverRef.current;
    if (!popover) {
      return;
    }

    const handleToggle = (event: Event) => {
      const isNowOpen = (event as ToggleEvent).newState === 'open';
      setIsOpen(isNowOpen);
      if (isNowOpen) {
        setIsMoreOpen(false);
        if (needsFallbackPosition) {
          measureFallbackPosition();
        }
      } else {
        setPickerQuery('');
        resetPageSearch();
        clearFallbackPosition();
      }
    };

    popover.addEventListener('toggle', handleToggle);
    return () => popover.removeEventListener('toggle', handleToggle);
  }, [
    supportsNativePopover,
    needsFallbackPosition,
    measureFallbackPosition,
    resetPageSearch,
    clearFallbackPosition,
  ]);

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen]);

  // Dismiss on outside pointer-down (fallback) and consume Escape before the dialog.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return;
      }
      closePicker(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      // The overflow preview owns Escape while open: dismiss only that preview and
      // leave the picker open with its query intact for the next Escape.
      if (event.key !== 'Escape' || isOverflowOpen) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closePicker(true);
    };

    if (!supportsNativePopover) {
      document.addEventListener('pointerdown', handlePointerDown);
    }
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, isOverflowOpen, closePicker, supportsNativePopover]);

  const handleQueryChange = useCallback(
    (nextValue: string) => {
      setPickerQuery(nextValue);
      if (!nextValue.trim()) {
        resetPageSearch();
      }
    },
    [resetPageSearch]
  );

  const selectSpace = useCallback(
    (space: SearchSpaceFilter) => {
      onToggleSpace(space);
      setPickerQuery('');
      resetPageSearch();
      inputRef.current?.focus();
    },
    [onToggleSpace, resetPageSearch]
  );

  const selectPage = useCallback(
    (page: SearchPageFilter) => {
      onTogglePage(page);
      setPickerQuery('');
      resetPageSearch();
      inputRef.current?.focus();
    },
    [onTogglePage, resetPageSearch]
  );

  const togglePill = useCallback(
    (pill: TriggerPill) => {
      if (pill.kind === 'space') {
        onToggleSpace(pill.item);
      } else {
        onTogglePage(pill.item);
      }
    },
    [onToggleSpace, onTogglePage]
  );

  const removeVisiblePill = useCallback(
    (event: React.MouseEvent, pill: TriggerPill) => {
      event.stopPropagation();
      setIsMoreOpen(false);
      togglePill(pill);
      triggerRef.current?.focus();
    },
    [togglePill]
  );

  const removeOverflowPill = useCallback(
    (pill: TriggerPill, { isLastOverflow }: { isLastOverflow: boolean }) => {
      togglePill(pill);
      if (isLastOverflow) {
        triggerRef.current?.focus();
      }
    },
    [togglePill]
  );

  const localPagePool = useMemo(() => {
    const seen = new Set<string>();
    const pool: SearchPageCandidate[] = [];
    if (currentPage) {
      seen.add(currentPage.id);
      pool.push(currentPage);
    }
    for (const page of recentPages) {
      if (!seen.has(page.id)) {
        seen.add(page.id);
        pool.push(page);
      }
    }
    return pool;
  }, [currentPage, recentPages]);

  const needle = trimmedQuery.toLowerCase();

  // Keep spaces in stable order so clicking several in a row never jumps items away
  // from the pointer or scrolls selected rows out of view.
  const visibleSpaces = useMemo(() => {
    const list = spaces ?? [];
    return needle ? list.filter((space) => space.name.toLowerCase().includes(needle)) : list;
  }, [spaces, needle]);

  const visiblePages = useMemo(() => {
    if (!needle) {
      const seen = new Set<string>();
      const list: SearchPageCandidate[] = [];
      if (currentPage) {
        seen.add(currentPage.id);
      }
      // Keep any page picked via remote search visible at the top of Pages so it can
      // be unchecked even after clearing the picker query.
      for (const page of selectedPages) {
        if (!seen.has(page.id)) {
          seen.add(page.id);
          list.push(page);
        }
      }
      for (const page of localPagePool) {
        if (!seen.has(page.id)) {
          seen.add(page.id);
          list.push(page);
        }
      }
      return list;
    }
    return !pagesUsingCache && accessToken && isOnline
      ? remotePages
      : localPagePool.filter((page) => page.title.toLowerCase().includes(needle));
  }, [
    needle,
    currentPage,
    selectedPages,
    localPagePool,
    pagesUsingCache,
    accessToken,
    isOnline,
    remotePages,
  ]);

  const showCurrentSection = !needle && currentPage !== null;
  const showSpacesSection =
    isLoadingSpaces || spacesError || visibleSpaces.length > 0 || (!needle && spaces === null);
  const showPagesSection =
    isLoadingPages ||
    visiblePages.length > 0 ||
    Boolean(needle && !isLoadingPages && visibleSpaces.length === 0 && !isLoadingSpaces);
  const hasAnyResults = showCurrentSection || visibleSpaces.length > 0 || visiblePages.length > 0;
  const selectedSummary = triggerPills.map((pill) => pill.label).join(', ');

  const triggerShellClass = `relative inline-flex min-h-8 max-w-full min-w-0 flex-shrink-0 items-center rounded-sm text-[13.5px] font-medium transition-colors duration-100 pointer-coarse:min-h-9 ${
    selectedCount > 0 || isOpen ? 'bg-accent text-foreground' : 'text-foreground hover:bg-accent'
  }`;

  const renderSpaceRetry = (message: string) => (
    <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-[13px] text-muted-foreground">
      <span>{message}</span>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={retrySpaces}
        className="rounded-md px-2 py-1 text-[13px] font-medium text-sidebar-foreground transition-colors duration-100 hover:bg-sidebar-accent cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        Retry
      </button>
    </div>
  );

  const popoverContent = (
    <>
      <div className="relative flex-shrink-0">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center text-muted-foreground"
        >
          {isLoadingPages ? (
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground/80" />
          ) : (
            <Search size={15} />
          )}
        </span>
        <label htmlFor={inputId} className="sr-only">
          Filter spaces or pages
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="search"
          value={pickerQuery}
          autoComplete="off"
          spellCheck={false}
          placeholder={selectedCount === 0 ? 'Search pages and spaces…' : 'Add more…'}
          onChange={(event) => handleQueryChange(event.target.value)}
          className="min-h-9 w-full appearance-none rounded-lg border border-border bg-muted/40 py-1 pl-8 pr-8 text-[14px] leading-5 text-sidebar-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-foreground/30 focus:bg-background dark:border-white/10 dark:bg-muted/20 [&::-webkit-search-cancel-button]:hidden"
        />
        {pickerQuery && (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              handleQueryChange('');
              inputRef.current?.focus();
            }}
            aria-label="Clear filter search"
            className="absolute right-1.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors duration-100 hover:bg-sidebar-accent hover:text-sidebar-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Close size={12} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="mt-1 min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain py-0.5">
        {atLimit && (
          <p className="px-2 pb-1 pt-1.5 text-[12.5px] font-medium text-destructive">
            Limit reached ({selectedCount} / {MAX_SEARCH_SCOPE_FILTERS})
          </p>
        )}

        {showCurrentSection && currentPage && (
          <div role="group" aria-label="Current page" className="pb-1">
            <div className="px-2 pb-1 pt-1.5">
              <SectionHeading as="h3">Current page</SectionHeading>
            </div>
            {(() => {
              const isSelected = selectedPageIds.has(currentPage.id);
              const isDisabled = !isSelected && atLimit;
              return (
                <button
                  type="button"
                  aria-pressed={isSelected}
                  disabled={isDisabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() =>
                    selectPage({
                      id: currentPage.id,
                      title: currentPage.title,
                      icon: currentPage.icon,
                    })
                  }
                  className={`${ROW_BASE_CLASS} ${ROW_STATE_CLASS(isSelected, isDisabled)}`}
                >
                  <PageRowIcon icon={currentPage.icon} accessToken={accessToken} />
                  <span className="min-w-0 flex-1 truncate text-[14px] font-medium leading-snug">
                    {currentPage.title || 'Untitled'}
                  </span>
                  <span className={HINT_BADGE_CLASS}>Current</span>
                  {isSelected && (
                    <Check
                      size={15}
                      strokeWidth={2.25}
                      aria-hidden="true"
                      className="flex-shrink-0 text-sidebar-foreground"
                    />
                  )}
                </button>
              );
            })()}
          </div>
        )}

        {showSpacesSection && (
          <div role="group" aria-label="Spaces" className="pb-1">
            <div className="px-2 pb-1 pt-1.5">
              <SectionHeading as="h3">Spaces</SectionHeading>
            </div>
            {isLoadingSpaces && spaces === null ? (
              <div className="space-y-1 px-1 py-0.5" aria-hidden="true">
                <div className="h-8 animate-pulse rounded-lg bg-muted" />
                <div className="h-8 animate-pulse rounded-lg bg-muted/70" />
              </div>
            ) : spacesError && spaces === null ? (
              renderSpaceRetry('Could not load spaces.')
            ) : (
              <>
                {spacesError && renderSpaceRetry('Could not refresh spaces.')}
                <div className="flex flex-col gap-0.5">
                  {visibleSpaces.map((space) => {
                    const isSelected = selectedSpaceIds.has(space.id);
                    const isDisabled = !isSelected && atLimit;
                    return (
                      <button
                        key={space.id}
                        type="button"
                        aria-pressed={isSelected}
                        disabled={isDisabled}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectSpace(space)}
                        className={`${ROW_BASE_CLASS} ${ROW_STATE_CLASS(isSelected, isDisabled)}`}
                      >
                        <SpaceRowIcon icon={space.icon} accessToken={accessToken} />
                        <span className="min-w-0 flex-1 truncate text-[14px] font-medium leading-snug">
                          {space.name}
                        </span>
                        {isSelected && (
                          <Check
                            size={15}
                            strokeWidth={2.25}
                            aria-hidden="true"
                            className="flex-shrink-0 text-sidebar-foreground"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {showPagesSection && (
          <div role="group" aria-label="Pages">
            <div className="flex items-center justify-between gap-2 px-2 pb-1 pt-1.5">
              <SectionHeading as="h3">Pages</SectionHeading>
              {needle && pagesUsingCache && <span className={HINT_BADGE_CLASS}>Cached</span>}
            </div>

            {isLoadingPages && visiblePages.length === 0 ? (
              <div className="space-y-1 px-1 py-0.5" aria-hidden="true">
                <div className="h-8 animate-pulse rounded-lg bg-muted" />
                <div className="h-8 animate-pulse rounded-lg bg-muted/70" />
              </div>
            ) : visiblePages.length > 0 ? (
              <div className="flex flex-col gap-0.5">
                {visiblePages.map((page) => {
                  const isSelected = selectedPageIds.has(page.id);
                  const isDisabled = !isSelected && atLimit;
                  const isCurrent = Boolean(!needle && currentPage && page.id === currentPage.id);
                  return (
                    <button
                      key={page.id}
                      type="button"
                      aria-pressed={isSelected}
                      disabled={isDisabled}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() =>
                        selectPage({ id: page.id, title: page.title, icon: page.icon })
                      }
                      className={`${ROW_BASE_CLASS} items-start ${ROW_STATE_CLASS(
                        isSelected,
                        isDisabled
                      )}`}
                    >
                      <span className="mt-0.5 flex flex-shrink-0 items-center">
                        <PageRowIcon icon={page.icon} accessToken={accessToken} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium leading-snug">
                          {page.title || 'Untitled'}
                        </span>
                        {page.pathLabel && (
                          <span className="mt-0.5 block truncate text-[13px] leading-4 text-muted-foreground">
                            {page.pathLabel}
                          </span>
                        )}
                      </span>
                      {isCurrent && <span className={`${HINT_BADGE_CLASS} mt-0.5`}>Current</span>}
                      {isSelected && (
                        <Check
                          size={15}
                          strokeWidth={2.25}
                          aria-hidden="true"
                          className="mt-0.5 flex-shrink-0 text-sidebar-foreground"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : !isLoadingSpaces && !hasAnyResults && !spacesError ? (
              <p className="px-2 py-5 text-center text-[13px] text-muted-foreground">
                No matching spaces or pages
              </p>
            ) : needle && visibleSpaces.length === 0 ? (
              <p className="px-2 py-5 text-center text-[13px] text-muted-foreground">
                No matching pages
              </p>
            ) : null}
          </div>
        )}

        {!showCurrentSection && !showSpacesSection && !showPagesSection && (
          <p className="px-2 py-5 text-center text-[13px] text-muted-foreground">
            No spaces or pages available
          </p>
        )}
      </div>
    </>
  );

  return (
    <div className={triggerShellClass}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={popoverId}
        popoverTarget={supportsNativePopover ? popoverId : undefined}
        onPointerDown={handleTriggerPointerDown}
        onClick={handleTriggerClick}
        className="absolute inset-0 rounded-sm cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span className="sr-only">
          {selectedCount > 0 ? `Location: ${selectedSummary}` : 'Location'}
        </span>
      </button>

      <span className="pointer-events-none relative flex min-w-0 max-w-full flex-nowrap items-center gap-1.5 whitespace-nowrap px-2 py-1">
        <Layers
          size={15}
          strokeWidth={1.85}
          aria-hidden="true"
          className="flex-shrink-0 opacity-80"
        />
        <span className="flex-shrink-0">{selectedCount > 0 ? 'Location:' : 'Location'}</span>

        {visibleTriggerPills.map((pill) => (
          <span key={`pill-${pill.kind}-${pill.id}`} title={pill.label} className={PILL_CLASS}>
            <LocationPillIcon pill={pill} accessToken={accessToken} />
            <span className="min-w-0 max-w-[100px] flex-shrink truncate">{pill.label}</span>
            <button
              type="button"
              onClick={(event) => removeVisiblePill(event, pill)}
              aria-label={`Remove ${pill.label} filter`}
              className={PILL_REMOVE_CLASS}
            >
              <Close size={10} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </span>
        ))}

        {hiddenTriggerPills.length > 0 && (
          <LocationOverflowPopover
            hiddenPills={hiddenTriggerPills}
            accessToken={accessToken}
            supportsNativePopover={supportsNativePopover}
            isOpen={isOverflowOpen}
            onOpenChange={setIsMoreOpen}
            onRemovePill={removeOverflowPill}
          />
        )}

        <ChevronDown
          size={13}
          strokeWidth={2}
          aria-hidden="true"
          className={`flex-shrink-0 opacity-60 transition-transform duration-150 ${
            isOpen ? 'rotate-180' : 'rotate-0'
          }`}
        />
      </span>

      {(supportsNativePopover || isOpen) && (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label="Filter by space or page"
          data-search-popover=""
          popover={supportsNativePopover ? 'auto' : undefined}
          style={needsFallbackPosition ? fallbackStyle : undefined}
          className={`${POPOVER_SURFACE_CLASS}${
            supportsNativePopover ? '' : ' nd-search-location-popover-fallback'
          }`}
        >
          {popoverContent}
        </div>
      )}
    </div>
  );
}
