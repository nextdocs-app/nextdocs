package com.nextdocs.api.search.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nextdocs.api.PostgresTestSupport;
import com.nextdocs.api.search.config.SearchProperties;
import com.nextdocs.api.search.dto.request.SearchFilters;
import java.sql.Connection;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

/**
 * PostgreSQL coverage for V55 {@code title_tsv} migration/upserts, title-only search,
 * and the shared timeout budget.
 */
class DocumentSearchFilterPostgresTest extends AbstractDocumentSearchPostgresTest {

    @Test
    void v55BackfillRebuildsTitleTsvFromWeightALexemesPreservingPhrasePositions() throws Exception {
        String v55Schema = "pgtest_search_v55_" + UUID.randomUUID().toString().replace("-", "");
        String v55Url = PostgresTestSupport.resolveUrl();
        String v55User = PostgresTestSupport.resolveUsername();
        String v55Password = PostgresTestSupport.resolvePassword();
        try (Connection v55Conn = PostgresTestSupport.connect(v55Url, v55User, v55Password)) {
            try {
                Flyway.configure()
                        .dataSource(v55Url, v55User, v55Password)
                        .schemas(v55Schema)
                        .defaultSchema(v55Schema)
                        .createSchemas(true)
                        .locations("classpath:db/migration")
                        .target("54")
                        .load()
                        .migrate();

                try (Statement stmt = v55Conn.createStatement()) {
                    stmt.execute("SET search_path TO " + v55Schema + ", public");
                }
                NamedParameterJdbcTemplate v55Jdbc =
                        new NamedParameterJdbcTemplate(new SingleConnectionDataSource(v55Conn, true));
                UUID v55WorkspaceId = insertWorkspace(v55Conn);
                UUID v55OwnerId = insertMember(v55Conn, v55WorkspaceId, "OWNER");
                UUID documentId = insertDocument(v55Conn, v55Jdbc, v55WorkspaceId, v55OwnerId, "Quick brown fox");

                // Insert a pre-V55 row: tsv carries title (A) and body (B); title_tsv does not exist yet.
                v55Jdbc.update(
                        "INSERT INTO document_search (document_id, content, tsv)"
                                + " SELECT id, 'quick fox extra body',"
                                + " setweight(to_tsvector('english', unaccent('unaccent', title)), 'A')"
                                + " || setweight(to_tsvector('english', 'quick fox extra body'), 'B')"
                                + " FROM documents WHERE id = :id",
                        new MapSqlParameterSource("id", documentId));

                // Execute the actual V55 migration against the pre-V55 row.
                Flyway.configure()
                        .dataSource(v55Url, v55User, v55Password)
                        .schemas(v55Schema)
                        .defaultSchema(v55Schema)
                        .locations("classpath:db/migration")
                        .load()
                        .migrate();

                String titleTsv = storedTitleTsv(v55Jdbc, documentId);
                assertThat(titleTsv).isNotBlank().doesNotContain("B");
                assertThat(titleTsv)
                        .isEqualTo(v55Jdbc.queryForObject(
                                "SELECT ts_filter(tsv, '{a}')::text FROM document_search WHERE document_id = :id",
                                new MapSqlParameterSource("id", documentId),
                                String.class));

                DocumentSearchRepository v55Repository = new DocumentSearchRepository(v55Jdbc, new SearchProperties());
                // Phrase order and adjacency survive ts_filter; body terms never match title-only.
                assertThat(searchIds(v55Repository, v55WorkspaceId, v55OwnerId, "\"quick brown\"", null, true))
                        .containsExactly(documentId);
                assertThat(searchIds(v55Repository, v55WorkspaceId, v55OwnerId, "\"brown quick\"", null, true))
                        .isEmpty();
                assertThat(searchIds(v55Repository, v55WorkspaceId, v55OwnerId, "extra", "extra:*", true))
                        .isEmpty();
                assertThat(searchIds(v55Repository, v55WorkspaceId, v55OwnerId, "extra", "extra:*", false))
                        .containsExactly(documentId);
            } finally {
                try (Statement stmt = v55Conn.createStatement()) {
                    stmt.execute("DROP SCHEMA IF EXISTS " + v55Schema + " CASCADE");
                }
            }
        }
    }

    @Test
    void allThreeUpsertsMaintainTitleTsvAndOlderRetriesCannotRevertIt() throws Exception {
        UUID documentId = insertDocument(ownerId, "Alpha title");
        OffsetDateTime t1 = instant("2026-01-01T00:00:00Z");
        OffsetDateTime t2 = instant("2026-01-02T00:00:00Z");

        // Content upsert (insert path) writes title_tsv separately from body terms.
        repository.upsertContent(documentId, "alpha bodytext", false, t1, t1);
        assertThat(storedTitleTsv(documentId)).contains("alpha").doesNotContain("bodytext");
        assertThat(search(ownerId, "bodytext", "bodytext:*", true)).isEmpty();

        // Title upsert updates title_tsv and keeps the indexed body in tsv.
        jdbc.update(
                "UPDATE documents SET title = 'Beta title' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));
        repository.upsertTitle(documentId);
        assertThat(storedTitleTsv(documentId)).contains("beta").doesNotContain("alpha");
        assertThat(search(ownerId, "beta", "beta:*", true)).containsExactly(documentId);
        assertThat(search(ownerId, "bodytext", "bodytext:*", false)).containsExactly(documentId);

        // An older content retry is rejected by the ordering guard, so title_tsv is not reverted.
        repository.upsertContent(documentId, "stale bodytext", false, t1.minusHours(1), now());
        assertThat(storedTitleTsv(documentId)).contains("beta").doesNotContain("stale");

        // Content-version upsert on conflict leaves title_tsv and tsv untouched.
        repository.upsertContentVersion(documentId, t2.plusDays(5));
        assertThat(storedTitleTsv(documentId)).contains("beta").doesNotContain("bodytext");

        // Content-version upsert on insert creates a title-searchable row with title_tsv populated.
        UUID freshId = insertDocument(ownerId, "Fresh title");
        repository.upsertContentVersion(freshId, now());
        assertThat(search(ownerId, "fresh", "fresh:*", true)).containsExactly(freshId);
    }

    @Test
    void titleOnlyExcludesBodyOnlyAndSplitTitleBodyMatchesAndReturnsNullSnippet() throws Exception {
        UUID titleDoc = insertDocument(ownerId, "Authentication guide");
        UUID bodyDoc = insertDocument(ownerId, "Deployment notes");
        repository.upsertContent(titleDoc, "token rotation", false, now(), now());
        repository.upsertContent(bodyDoc, "Authentication setup steps", false, now(), now());

        List<DocumentSearchRepository.SearchRow> rows =
                repository.search(workspaceId, ownerId, "authentication", "authentication:*", titleOnly(), 10, 0);
        assertThat(rows)
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(titleDoc);
        assertThat(rows.get(0).snippet()).isNull();
        assertThat(rows.get(0).titleHeadline()).contains("\u0001");

        // "authentication" lives in title of A and body of B; "token" only in A's body: the combined
        // query must not match either under titleOnly, while default search still matches A.
        assertThat(search(ownerId, "authentication token", "authentication & token:*", true))
                .isEmpty();
        assertThat(search(ownerId, "authentication token", "authentication & token:*", false))
                .containsExactly(titleDoc);
    }

    @Test
    void titleOnlyKeepsNegatedQueriesExactWhenNegatedTermIsOnlyInBody() throws Exception {
        UUID documentId = insertDocument(ownerId, "Auth guide");
        repository.upsertContent(documentId, "draft notes inside body", false, now(), now());

        assertThat(search(ownerId, "auth -draft", null, true)).containsExactly(documentId);
        assertThat(search(ownerId, "auth -draft", null, false)).isEmpty();
    }

    @Test
    void titleOnlyHighlightsTitlePrefixEvenWhenBodyHasExactTerm() throws Exception {
        UUID documentId = insertDocument(ownerId, "Catalog");
        repository.upsertContent(documentId, "cat food and cat litter", false, now(), now());

        List<DocumentSearchRepository.SearchRow> rows =
                repository.search(workspaceId, ownerId, "cat", "cat:*", titleOnly(), 10, 0);

        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).titleHeadline()).contains("\u0001Catalog\u0002");
        assertThat(rows.get(0).snippet()).isNull();
    }

    @Test
    void titleOnlyMatchesStopwordSymbolAndEmojiLiveTitles() throws Exception {
        UUID stopword = insertDocument(ownerId, "an");
        insertDocument(ownerId, "Andrew");
        UUID symbol = insertDocument(ownerId, "# Roadmap");
        UUID emoji = insertDocument(ownerId, "🚀 Launch");
        UUID percent = insertDocument(ownerId, "% complete");
        insertDocument(ownerId, "100% complete");

        assertThat(search(ownerId, "an", "an:*", true)).contains(stopword);
        assertThat(search(ownerId, "#", null, true)).containsExactly(symbol);
        assertThat(search(ownerId, "🚀", null, true)).containsExactly(emoji);
        assertThat(search(ownerId, "%", null, true)).containsExactly(percent);
    }

    @Test
    void titleOnlyScoreAndOrderIgnoreBodyTermFrequency() throws Exception {
        UUID denseBody = insertDocument(ownerId, "Cat");
        UUID sparseBody = insertDocument(ownerId, "Cat");
        repository.upsertContent(denseBody, "cat", false, now(), now());
        repository.upsertContent(sparseBody, "", false, now(), now());
        // Give sparseBody a newer updated_at so equal title scores break ties toward it.
        jdbc.update(
                "UPDATE documents SET updated_at = now() - interval '2 days' WHERE id = :id",
                new MapSqlParameterSource("id", denseBody));
        jdbc.update(
                "UPDATE documents SET updated_at = now() - interval '1 day' WHERE id = :id",
                new MapSqlParameterSource("id", sparseBody));

        assertThat(search(ownerId, "cat", "cat:*", true)).containsExactly(sparseBody, denseBody);

        // Flooding one title's body with repetitions must not change title-only ordering.
        repository.upsertContent(denseBody, "cat ".repeat(500), false, now().plusSeconds(1), now().plusSeconds(1));
        assertThat(search(ownerId, "cat", "cat:*", true)).containsExactly(sparseBody, denseBody);
    }

    @Test
    void titleOnlyRanksExactTitleAboveTitlePrefix() throws Exception {
        UUID exactTitle = insertDocument(ownerId, "Cat");
        UUID prefixTitle = insertDocument(ownerId, "Catalog");
        repository.upsertContent(exactTitle, "", false, now(), now());
        repository.upsertContent(prefixTitle, "cat ".repeat(500), false, now(), now());
        // Give the prefix match a newer updated_at so only tier 5 > tier 4 puts exactTitle first.
        jdbc.update(
                "UPDATE documents SET updated_at = now() - interval '2 days' WHERE id = :id",
                new MapSqlParameterSource("id", exactTitle));
        jdbc.update(
                "UPDATE documents SET updated_at = now() - interval '1 hour' WHERE id = :id",
                new MapSqlParameterSource("id", prefixTitle));

        assertThat(search(ownerId, "cat", "cat:*", true)).containsExactly(exactTitle, prefixTitle);
    }

    @Test
    void titleOnlyNeverReturnsAStaleTitleVectorWhoseLiveTitleNoLongerMatches() throws Exception {
        UUID documentId = insertDocument(ownerId, "Zebra migration");
        repository.upsertContent(documentId, "", false, now(), now());

        // Simulate a lagging projection row: documents.title moved, title_tsv did not yet.
        jdbc.update(
                "UPDATE documents SET title = 'Completely renamed' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));

        assertThat(search(ownerId, "zebra", "zebra:*", true)).isEmpty();

        repository.upsertTitle(documentId);
        assertThat(search(ownerId, "completely", "completely:*", true)).containsExactly(documentId);
        assertThat(search(ownerId, "zebra", "zebra:*", true)).isEmpty();
    }

    @Test
    void applyRemainingBudgetRejectsExpiredDeadline() {
        long expired = System.nanoTime() - 1;
        assertThatThrownBy(() -> repository.applyRemainingBudget(expired)).isInstanceOf(QueryTimeoutException.class);
    }

    private static SearchFilters titleOnly() {
        return new SearchFilters(true);
    }

    private List<UUID> search(UUID userId, String query, String prefix, boolean titleOnly) {
        return searchIds(repository, workspaceId, userId, query, prefix, titleOnly);
    }

    private static List<UUID> searchIds(
            DocumentSearchRepository repo,
            UUID workspaceId,
            UUID userId,
            String query,
            String prefix,
            boolean titleOnly) {
        return repo.search(workspaceId, userId, query, prefix, new SearchFilters(titleOnly), 50, 0).stream()
                .map(DocumentSearchRepository.SearchRow::documentId)
                .toList();
    }

    private String storedTitleTsv(UUID documentId) {
        return storedTitleTsv(jdbc, documentId);
    }

    private static String storedTitleTsv(NamedParameterJdbcTemplate jdbc, UUID documentId) {
        return jdbc.queryForObject(
                "SELECT title_tsv::text FROM document_search WHERE document_id = :id",
                new MapSqlParameterSource("id", documentId),
                String.class);
    }
}
