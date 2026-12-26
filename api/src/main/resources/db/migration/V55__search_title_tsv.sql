-- Dedicated title-only vector so title-only search hits a GIN index and stays exact
-- for negated queries (e.g. `auth -draft` where `draft` occurs only in the body).
-- Keeping DEFAULT ''::tsvector avoids breaking older API instances during a rolling
-- deploy; PostgreSQL 11+ applies the constant default as a metadata-only operation.
-- Rows written by older instances during rollout keep ''::tsvector (with verified_at
-- stamped now()), so non-prefix title-only hits on them wait until their next rename,
-- content update, or 24 h reconcile sweep.
ALTER TABLE document_search
    ADD COLUMN title_tsv TSVECTOR NOT NULL DEFAULT ''::tsvector;

-- Backfill from existing weight-'A' positions without re-reading Yhub or hardcoding
-- app.search.language. ts_filter preserves exact title positions for phrase matching.
-- Runs in the migration transaction alongside the non-CONCURRENTLY GIN build below
-- (matching V42/V43), so writes to document_search block for the migration duration.
UPDATE document_search
SET title_tsv = ts_filter(tsv, '{a}')
WHERE tsv <> ''::tsvector;

CREATE INDEX idx_document_search_title_tsv
    ON document_search USING GIN (title_tsv);
