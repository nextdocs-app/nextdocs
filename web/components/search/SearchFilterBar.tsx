'use client';

import { hasActiveSearchFilters } from '@/lib/search-helpers.util';
import type { SearchFilters, SearchPageFilter, SearchSpaceFilter } from '@/types/search.types';
import { SearchLocationPicker, type SearchPageCandidate } from './SearchLocationPicker';

export interface SearchFilterBarProps {
  filters: SearchFilters;
  accessToken: string | null;
  isOnline: boolean;
  currentPage?: SearchPageCandidate | null;
  recentPages: SearchPageCandidate[];
  onToggleTitleOnly: () => void;
  onToggleSpace: (space: SearchSpaceFilter) => void;
  onTogglePage: (page: SearchPageFilter) => void;
  onClearAll: () => void;
}

const FILTER_CONTROL_CLASS =
  'inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-sm px-2 text-[13.5px] font-medium transition-colors duration-100 cursor-pointer pointer-coarse:h-9 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

/**
 * Compact filter row below the search input for narrowing queries to titles
 * and/or a union of spaces and page subtrees. The location control expands to
 * `Location: <pills>` once locations are selected so selections live on the
 * control instead of as a separate chip row.
 */
export function SearchFilterBar({
  filters,
  accessToken,
  isOnline,
  currentPage = null,
  recentPages,
  onToggleTitleOnly,
  onToggleSpace,
  onTogglePage,
  onClearAll,
}: SearchFilterBarProps) {
  const hasFilters = hasActiveSearchFilters(filters);

  return (
    <div
      role="group"
      aria-label="Search filters"
      className="flex max-h-32 flex-shrink-0 flex-wrap items-center gap-1 overflow-y-auto overscroll-contain px-3 pb-2.5 pt-1"
    >
      <button
        type="button"
        aria-pressed={filters.titleOnly}
        onClick={onToggleTitleOnly}
        className={`${FILTER_CONTROL_CLASS} ${
          filters.titleOnly ? 'bg-accent text-foreground' : 'text-foreground hover:bg-accent'
        }`}
      >
        <span
          aria-hidden="true"
          className="inline-flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center text-[12px] font-semibold leading-none tracking-tight opacity-85"
        >
          Aa
        </span>
        <span>Title only</span>
      </button>

      <SearchLocationPicker
        selectedSpaces={filters.spaces}
        selectedPages={filters.pages}
        onToggleSpace={onToggleSpace}
        onTogglePage={onTogglePage}
        accessToken={accessToken}
        isOnline={isOnline}
        currentPage={currentPage}
        recentPages={recentPages}
      />

      {hasFilters && (
        <button
          type="button"
          onClick={onClearAll}
          aria-label="Clear all filters"
          className="ml-auto inline-flex h-8 flex-shrink-0 items-center rounded-sm px-2 text-[13px] font-medium text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground cursor-pointer pointer-coarse:h-9 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          Clear
        </button>
      )}
    </div>
  );
}
