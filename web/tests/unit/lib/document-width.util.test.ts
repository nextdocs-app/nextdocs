import {
  DEFAULT_DOCUMENT_PAGE_WIDTH,
  DOCUMENT_WIDTH_OPTIONS,
  isDocumentPageWidth,
  sanitizeDocumentPageWidth,
} from '@/lib/document-width.util';

describe('document-width.util', () => {
  it('exposes Default, Wide, and Full presets in order', () => {
    expect(DOCUMENT_WIDTH_OPTIONS.map((option) => [option.value, option.label])).toEqual([
      ['DEFAULT', 'Default'],
      ['WIDE', 'Wide'],
      ['FULL', 'Full'],
    ]);
  });

  it('validates only canonical uppercase presets', () => {
    expect(isDocumentPageWidth('DEFAULT')).toBe(true);
    expect(isDocumentPageWidth('WIDE')).toBe(true);
    expect(isDocumentPageWidth('FULL')).toBe(true);
    expect(isDocumentPageWidth('wide')).toBe(false);
    expect(isDocumentPageWidth('NARROW')).toBe(false);
    expect(isDocumentPageWidth(null)).toBe(false);
    expect(isDocumentPageWidth(undefined)).toBe(false);
  });

  it('falls back to DEFAULT for missing or invalid values', () => {
    expect(sanitizeDocumentPageWidth('WIDE')).toBe('WIDE');
    expect(sanitizeDocumentPageWidth('FULL')).toBe('FULL');
    expect(sanitizeDocumentPageWidth('bogus')).toBe(DEFAULT_DOCUMENT_PAGE_WIDTH);
    expect(sanitizeDocumentPageWidth(42)).toBe(DEFAULT_DOCUMENT_PAGE_WIDTH);
    expect(sanitizeDocumentPageWidth(undefined)).toBe(DEFAULT_DOCUMENT_PAGE_WIDTH);
  });
});
