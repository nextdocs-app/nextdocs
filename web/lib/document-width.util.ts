import type { DocumentPageWidth } from '@/types/document.types';

export const DEFAULT_DOCUMENT_PAGE_WIDTH: DocumentPageWidth = 'DEFAULT';

export const DOCUMENT_PAGE_WIDTH_VALUES: readonly DocumentPageWidth[] = ['DEFAULT', 'WIDE', 'FULL'];

export interface DocumentWidthOption {
  value: DocumentPageWidth;
  label: string;
}

export const DOCUMENT_WIDTH_OPTIONS: readonly DocumentWidthOption[] = [
  { value: 'DEFAULT', label: 'Default' },
  { value: 'WIDE', label: 'Wide' },
  { value: 'FULL', label: 'Full' },
];

export function isDocumentPageWidth(value: unknown): value is DocumentPageWidth {
  return (
    typeof value === 'string' && DOCUMENT_PAGE_WIDTH_VALUES.includes(value as DocumentPageWidth)
  );
}

/** Untrusted or absent values (older IndexedDB/Yjs records) degrade to Default. */
export function sanitizeDocumentPageWidth(value: unknown): DocumentPageWidth {
  return isDocumentPageWidth(value) ? value : DEFAULT_DOCUMENT_PAGE_WIDTH;
}
