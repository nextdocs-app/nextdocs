package com.nextdocs.api.search.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nextdocs.api.PostgresTestSupport;
import com.nextdocs.api.search.config.SearchProperties;
import com.nextdocs.api.search.dto.request.SearchFilters;
import com.nextdocs.api.search.dto.request.SearchScope;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

/**
 * PostgreSQL coverage for V55 {@code title_tsv} migration/upserts, title-only search,
 * recursive space/page scopes, barrier continuity, and the shared timeout budget.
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
                assertThat(searchIds(
                                v55Repository,
                                v55WorkspaceId,
                                v55OwnerId,
                                "\"quick brown\"",
                                null,
                                true,
                                SearchScope.Workspace.INSTANCE))
                        .containsExactly(documentId);
                assertThat(searchIds(
                                v55Repository,
                                v55WorkspaceId,
                                v55OwnerId,
                                "\"brown quick\"",
                                null,
                                true,
                                SearchScope.Workspace.INSTANCE))
                        .isEmpty();
                assertThat(searchIds(
                                v55Repository,
                                v55WorkspaceId,
                                v55OwnerId,
                                "extra",
                                "extra:*",
                                true,
                                SearchScope.Workspace.INSTANCE))
                        .isEmpty();
                assertThat(searchIds(
                                v55Repository,
                                v55WorkspaceId,
                                v55OwnerId,
                                "extra",
                                "extra:*",
                                false,
                                SearchScope.Workspace.INSTANCE))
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
        assertThat(search(ownerId, "bodytext", "bodytext:*", true, SearchScope.Workspace.INSTANCE))
                .isEmpty();

        // Title upsert updates title_tsv and keeps the indexed body in tsv.
        jdbc.update(
                "UPDATE documents SET title = 'Beta title' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));
        repository.upsertTitle(documentId);
        assertThat(storedTitleTsv(documentId)).contains("beta").doesNotContain("alpha");
        assertThat(search(ownerId, "beta", "beta:*", true, SearchScope.Workspace.INSTANCE))
                .containsExactly(documentId);
        assertThat(search(ownerId, "bodytext", "bodytext:*", false, SearchScope.Workspace.INSTANCE))
                .containsExactly(documentId);

        // An older content retry is rejected by the ordering guard, so title_tsv is not reverted.
        repository.upsertContent(documentId, "stale bodytext", false, t1.minusHours(1), now());
        assertThat(storedTitleTsv(documentId)).contains("beta").doesNotContain("stale");

        // Content-version upsert on conflict leaves title_tsv and tsv untouched.
        repository.upsertContentVersion(documentId, t2.plusDays(5));
        assertThat(storedTitleTsv(documentId)).contains("beta").doesNotContain("bodytext");

        // Content-version upsert on insert creates a title-searchable row with title_tsv populated.
        UUID freshId = insertDocument(ownerId, "Fresh title");
        repository.upsertContentVersion(freshId, now());
        assertThat(search(ownerId, "fresh", "fresh:*", true, SearchScope.Workspace.INSTANCE))
                .containsExactly(freshId);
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
        assertThat(search(
                        ownerId,
                        "authentication token",
                        "authentication & token:*",
                        true,
                        SearchScope.Workspace.INSTANCE))
                .isEmpty();
        assertThat(search(
                        ownerId,
                        "authentication token",
                        "authentication & token:*",
                        false,
                        SearchScope.Workspace.INSTANCE))
                .containsExactly(titleDoc);
    }

    @Test
    void titleOnlyKeepsNegatedQueriesExactWhenNegatedTermIsOnlyInBody() throws Exception {
        UUID documentId = insertDocument(ownerId, "Auth guide");
        repository.upsertContent(documentId, "draft notes inside body", false, now(), now());

        assertThat(search(ownerId, "auth -draft", null, true, SearchScope.Workspace.INSTANCE))
                .containsExactly(documentId);
        assertThat(search(ownerId, "auth -draft", null, false, SearchScope.Workspace.INSTANCE))
                .isEmpty();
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

        assertThat(search(ownerId, "an", "an:*", true, SearchScope.Workspace.INSTANCE))
                .contains(stopword);
        assertThat(search(ownerId, "#", null, true, SearchScope.Workspace.INSTANCE))
                .containsExactly(symbol);
        assertThat(search(ownerId, "🚀", null, true, SearchScope.Workspace.INSTANCE))
                .containsExactly(emoji);
        assertThat(search(ownerId, "%", null, true, SearchScope.Workspace.INSTANCE))
                .containsExactly(percent);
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

        assertThat(search(ownerId, "cat", "cat:*", true, SearchScope.Workspace.INSTANCE))
                .containsExactly(sparseBody, denseBody);

        // Flooding one title's body with repetitions must not change title-only ordering.
        repository.upsertContent(denseBody, "cat ".repeat(500), false, now().plusSeconds(1), now().plusSeconds(1));
        assertThat(search(ownerId, "cat", "cat:*", true, SearchScope.Workspace.INSTANCE))
                .containsExactly(sparseBody, denseBody);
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

        assertThat(search(ownerId, "cat", "cat:*", true, SearchScope.Workspace.INSTANCE))
                .containsExactly(exactTitle, prefixTitle);
    }

    @Test
    void titleOnlyNeverReturnsAStaleTitleVectorWhoseLiveTitleNoLongerMatches() throws Exception {
        UUID documentId = insertDocument(ownerId, "Zebra migration");
        repository.upsertContent(documentId, "", false, now(), now());

        // Simulate a lagging projection row: documents.title moved, title_tsv did not yet.
        jdbc.update(
                "UPDATE documents SET title = 'Completely renamed' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));

        assertThat(search(ownerId, "zebra", "zebra:*", true, SearchScope.Workspace.INSTANCE))
                .isEmpty();

        repository.upsertTitle(documentId);
        assertThat(search(ownerId, "completely", "completely:*", true, SearchScope.Workspace.INSTANCE))
                .containsExactly(documentId);
        assertThat(search(ownerId, "zebra", "zebra:*", true, SearchScope.Workspace.INSTANCE))
                .isEmpty();
    }

    @Test
    void scopedSpacesReturnUnionOfRootsAndDescendantsExcludingUnselectedPrivateAndTrashed() throws Exception {
        UUID s1 = insertSpace("PUBLIC");
        UUID s2 = insertSpace("PUBLIC");
        UUID s3 = insertSpace("PUBLIC");
        UUID r1 = insertSpaceRoot(ownerId, "Lumina root one", s1);
        UUID c1 = insertDocument(ownerId, "Lumina child one");
        setParent(c1, r1);
        UUID r2 = insertSpaceRoot(ownerId, "Lumina root two", s2);
        UUID r3 = insertSpaceRoot(ownerId, "Lumina root three", s3);
        UUID privateDoc = insertDocument(ownerId, "Lumina private root");
        UUID trashedChild = insertDocument(ownerId, "Lumina trashed child");
        setParent(trashedChild, r1);
        jdbc.update(
                "UPDATE documents SET deleted_at = now() WHERE id = :id",
                new MapSqlParameterSource("id", trashedChild));
        for (UUID id : List.of(r1, c1, r2, r3, privateDoc, trashedChild)) {
            repository.upsertContent(id, "", false, now(), now());
        }

        SearchScope scope = new SearchScope.Locations(Set.of(s1, s2), Set.of());
        assertThat(search(ownerId, "lumina", "lumina:*", false, scope)).containsExactlyInAnyOrder(r1, c1, r2);

        // An empty readable space yields an empty list (not an error).
        UUID emptySpace = insertSpace("PUBLIC");
        assertThat(search(
                        ownerId, "lumina", "lumina:*", false, new SearchScope.Locations(Set.of(emptySpace), Set.of())))
                .isEmpty();
    }

    @Test
    void scopedPagesReturnEachSelectedPageAndItsDescendantsExcludingSiblingsAndParents() throws Exception {
        UUID root = insertDocument(ownerId, "Nebula root");
        UUID p1 = insertDocument(ownerId, "Nebula selected one");
        UUID sibling = insertDocument(ownerId, "Nebula sibling");
        setParent(p1, root);
        setParent(sibling, root);
        UUID c1 = insertDocument(ownerId, "Nebula child");
        setParent(c1, p1);
        UUID g1 = insertDocument(ownerId, "Nebula grandchild");
        setParent(g1, c1);

        UUID p2 = insertDocument(ownerId, "Nebula selected two");
        UUID outside = insertDocument(ownerId, "Nebula outside");
        for (UUID id : List.of(root, p1, sibling, c1, g1, p2, outside)) {
            repository.upsertContent(id, "", false, now(), now());
        }

        assertThat(search(ownerId, "nebula", "nebula:*", false, new SearchScope.Locations(Set.of(), Set.of(p1, p2))))
                .containsExactlyInAnyOrder(p1, c1, g1, p2);
    }

    @Test
    void mixedLocationsAreUnionWithoutDuplicatesEvenWhenSeedsOverlap() throws Exception {
        UUID s1 = insertSpace("PUBLIC");
        UUID s2 = insertSpace("PUBLIC");
        UUID r1 = insertSpaceRoot(ownerId, "Comet root in s1", s1);
        UUID c1 = insertDocument(ownerId, "Comet child in s1");
        setParent(c1, r1);
        UUID r2 = insertSpaceRoot(ownerId, "Comet root in s2", s2);
        for (UUID id : List.of(r1, c1, r2)) {
            repository.upsertContent(id, "", false, now(), now());
        }

        // c1 lives inside s1 and inside r1, and both c1 and r1 are also explicit page filters.
        assertThat(search(ownerId, "comet", "comet:*", false, new SearchScope.Locations(Set.of(s1), Set.of(c1, r1))))
                .containsExactlyInAnyOrder(r1, c1);

        // Mixing a space and an unrelated page outside it unions both.
        assertThat(search(ownerId, "comet", "comet:*", false, new SearchScope.Locations(Set.of(s1), Set.of(r2))))
                .containsExactlyInAnyOrder(r1, c1, r2);
    }

    @Test
    void noAccessBarrierBlocksContinuityIntoScopeAndSkipsDirectlyGrantedDescendants() throws Exception {
        UUID s1 = insertSpace("CUSTOM");
        UUID root = insertSpaceRoot(ownerId, "Barrier root", s1);
        UUID barrier = insertDocument(ownerId, "Barrier middle");
        setParent(barrier, root);
        UUID leaf = insertDocument(ownerId, "Barrier leaf");
        setParent(leaf, barrier);
        UUID siblingBranch = insertDocument(ownerId, "Barrier sibling branch");
        setParent(siblingBranch, root);
        UUID siblingLeaf = insertDocument(ownerId, "Barrier sibling leaf");
        setParent(siblingLeaf, siblingBranch);

        // readerId can read root, siblingBranch and both leaves via direct grants, but NOT barrier.
        grant(root, readerId, "VIEW");
        grant(siblingBranch, readerId, "VIEW");
        grant(leaf, readerId, "VIEW");
        grant(siblingLeaf, readerId, "VIEW");
        deny(barrier, readerId);
        for (UUID id : List.of(root, barrier, leaf, siblingBranch, siblingLeaf)) {
            repository.upsertContent(id, "barrierterm", false, now(), now());
        }

        // Sanity: leaf itself IS readable by identity (grant below DENY re-opens), and
        // unscoped search returns it; its restricted ancestors are simply not visible.
        assertThat(search(readerId, "barrierterm", "barrierterm:*", false, SearchScope.Workspace.INSTANCE))
                .containsExactlyInAnyOrder(leaf, siblingLeaf, siblingBranch, root);

        // Scoping to root (or to space s1) must NOT leak leaf across the barrier, while
        // siblingLeaf is still reached through its own readable path.
        assertThat(search(
                        readerId,
                        "barrierterm",
                        "barrierterm:*",
                        false,
                        new SearchScope.Locations(Set.of(), Set.of(root))))
                .containsExactlyInAnyOrder(root, siblingBranch, siblingLeaf);
        assertThat(search(
                        readerId,
                        "barrierterm",
                        "barrierterm:*",
                        false,
                        new SearchScope.Locations(Set.of(s1), Set.of())))
                .containsExactlyInAnyOrder(root, siblingBranch, siblingLeaf);

        // Selecting the barrier's sibling branch as a page works directly without touching barrier.
        assertThat(search(
                        readerId,
                        "barrierterm",
                        "barrierterm:*",
                        false,
                        new SearchScope.Locations(Set.of(), Set.of(siblingBranch))))
                .containsExactlyInAnyOrder(siblingBranch, siblingLeaf);

        // Root itself denied for the reader: nothing under it leaks even with direct leaf grant.
        deny(root, readerId);
        assertThat(search(
                        readerId,
                        "barrierterm",
                        "barrierterm:*",
                        false,
                        new SearchScope.Locations(Set.of(), Set.of(root))))
                .isEmpty();
    }

    @Test
    void widenFillsPagesWhenBarrierFilteredRowsConsumeTheResolveWindow() throws Exception {
        UUID s1 = insertSpace("PUBLIC");
        UUID root = insertSpaceRoot(ownerId, "Widen root", s1);
        UUID barrier = insertDocument(ownerId, "Widen barrier");
        setParent(barrier, root);
        UUID visibleParent = insertDocument(ownerId, "Widen visible branch");
        setParent(visibleParent, root);
        deny(barrier, readerId);
        grant(visibleParent, readerId, "VIEW");

        int hiddenCount = DocumentSearchRepository.RESOLVE_WINDOW_SLACK + 20;
        for (int i = 0; i < hiddenCount; i++) {
            UUID hidden = insertDocument(ownerId, "Widen plan " + i);
            setParent(hidden, barrier);
            grant(hidden, readerId, "VIEW");
            repository.upsertContent(hidden, "widensearch", false, now(), now());
            jdbc.update(
                    "UPDATE documents SET updated_at = now() WHERE id = :id", new MapSqlParameterSource("id", hidden));
        }
        UUID visible = insertDocument(ownerId, "Widen plan visible");
        setParent(visible, visibleParent);
        grant(visible, readerId, "VIEW");
        repository.upsertContent(visible, "widensearch", false, now(), now());
        jdbc.update(
                "UPDATE documents SET updated_at = now() - interval '1 day' WHERE id = :id",
                new MapSqlParameterSource("id", visible));

        assertThat(search(
                        readerId,
                        "widensearch",
                        "widensearch:*",
                        false,
                        new SearchScope.Locations(Set.of(s1), Set.of())))
                .containsExactly(visible);
    }

    @Test
    void titleOnlyCombinesWithSpacePageAndMixedScopes() throws Exception {
        UUID s1 = insertSpace("PUBLIC");
        UUID s2 = insertSpace("PUBLIC");
        UUID r1 = insertSpaceRoot(ownerId, "Kite title", s1);
        repository.upsertContent(r1, "kitebody", false, now(), now());
        UUID r2 = insertSpaceRoot(ownerId, "Kite title two", s2);
        repository.upsertContent(r2, "other words", false, now(), now());
        UUID outside = insertDocument(ownerId, "Kite outside");
        repository.upsertContent(outside, "kitebody", false, now(), now());

        // Title-only inside s1 matches only r1's title, never r1's body or outside.
        assertThat(search(ownerId, "kite", "kite:*", true, new SearchScope.Locations(Set.of(s1), Set.of())))
                .containsExactly(r1);
        assertThat(search(ownerId, "kitebody", "kitebody:*", true, new SearchScope.Locations(Set.of(s1), Set.of())))
                .isEmpty();

        // Page + space mix under titleOnly unions r2's subtree with s1.
        assertThat(search(ownerId, "kite", "kite:*", true, new SearchScope.Locations(Set.of(s1), Set.of(r2))))
                .containsExactlyInAnyOrder(r1, r2);
    }

    @Test
    void applyRemainingBudgetRejectsExpiredDeadline() {
        long expired = System.nanoTime() - 1;
        assertThatThrownBy(() -> repository.applyRemainingBudget(expired)).isInstanceOf(QueryTimeoutException.class);
    }

    private static SearchFilters titleOnly() {
        return new SearchFilters(true, SearchScope.Workspace.INSTANCE);
    }

    private List<UUID> search(UUID userId, String query, String prefix, boolean titleOnly, SearchScope scope) {
        return searchIds(repository, workspaceId, userId, query, prefix, titleOnly, scope);
    }

    private static List<UUID> searchIds(
            DocumentSearchRepository repo,
            UUID workspaceId,
            UUID userId,
            String query,
            String prefix,
            boolean titleOnly,
            SearchScope scope) {
        return repo.search(workspaceId, userId, query, prefix, new SearchFilters(titleOnly, scope), 50, 0).stream()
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

    private UUID insertSpace(String accessMode) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO spaces (id, workspace_id, name, access_mode, everyone_access_level, created_at, updated_at)"
                        + " VALUES (?, ?, 'Space', ?, 'VIEW', now(), now())")) {
            stmt.setObject(1, id);
            stmt.setObject(2, workspaceId);
            stmt.setString(3, accessMode);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertSpaceRoot(UUID creatorId, String title, UUID spaceId) throws SQLException {
        UUID id = insertDocument(creatorId, title);
        jdbc.update(
                "UPDATE documents SET space_id = :spaceId,"
                        + " sibling_order_key = to_char(now() AT TIME ZONE 'UTC',"
                        + " 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') WHERE id = :id",
                new MapSqlParameterSource(Map.of("spaceId", spaceId, "id", id)));
        return id;
    }

    private void deny(UUID documentId, UUID userId) {
        jdbc.update(
                "DELETE FROM access_grants WHERE document_id = :documentId AND user_id = :userId",
                new MapSqlParameterSource(Map.of("documentId", documentId, "userId", userId)));
        jdbc.update(
                "INSERT INTO access_grants (workspace_id, document_id, user_id, effect, access_level)"
                        + " VALUES (:workspaceId, :documentId, :userId, 'DENY', NULL)",
                new MapSqlParameterSource(
                        Map.of("workspaceId", workspaceId, "documentId", documentId, "userId", userId)));
    }
}
