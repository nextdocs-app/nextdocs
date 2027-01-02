import type { DocumentIcon } from '@/types/document.types';

export interface SearchTextSegment {
  text: string;
  match: boolean;
}

export interface SearchBreadcrumb {
  id: string;
  title: string;
}

export interface SearchSpace {
  id: string;
  name: string;
}

export interface SearchSpaceFilter {
  id: string;
  name: string;
  icon: DocumentIcon | null;
}

export interface SearchPageFilter {
  id: string;
  title: string;
  icon: DocumentIcon | null;
}

export interface SearchFilters {
  titleOnly: boolean;
  spaces: SearchSpaceFilter[];
  pages: SearchPageFilter[];
}

export interface SearchHit {
  documentId: string;
  title: SearchTextSegment[];
  snippet: SearchTextSegment[];
  breadcrumb: SearchBreadcrumb[];
  space: SearchSpace | null;
  icon: DocumentIcon | null;
  updatedAt: string | null;
}

export interface SearchResponse {
  query: string;
  items: SearchHit[];
  hasMore: boolean;
  nextOffset: number;
  /**
   * Whether the server confirmed it honored the sent filters. Older APIs omit this
   * field and ignore unknown filter params, so their hits must not be presented as
   * filtered.
   */
  filtersApplied: boolean;
}
