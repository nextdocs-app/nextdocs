-- Per-document reading column width preset.
ALTER TABLE documents
    ADD COLUMN page_width VARCHAR(16) NOT NULL DEFAULT 'DEFAULT';

ALTER TABLE documents
    ADD CONSTRAINT chk_documents_page_width
    CHECK (page_width IN ('DEFAULT', 'WIDE', 'FULL'));
