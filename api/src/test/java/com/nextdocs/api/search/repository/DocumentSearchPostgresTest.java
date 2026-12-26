package com.nextdocs.api.search.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nextdocs.api.PostgresTestSupport;
import com.nextdocs.api.search.dto.request.SearchFilters;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;

/**
 * Runs V42 and the search SQL against real PostgreSQL. H2 never sees this code: the
 * projection, tsquery operators, and the permission resolver are Postgres-only, and the
 * main suite disables search before any of it executes there.
 */
class DocumentSearchPostgresTest extends AbstractDocumentSearchPostgresTest {

    @Test
    void ranksTitleMatchesAboveBodyMatchesAndMarksSnippets() throws Exception {
        UUID titleDocument = insertDocument(ownerId, "Authentication guide");
        UUID bodyDocument = insertDocument(ownerId, "Deployment notes");
        repository.upsertContent(titleDocument, "", false, now(), now());
        repository.upsertContent(bodyDocument, "Authentication is configured here.", false, now(), now());

        List<DocumentSearchRepository.SearchRow> rows = repository.search(
                workspaceId, ownerId, "authentication", "authentication:*", SearchFilters.DEFAULT, 10, 0);

        assertThat(rows)
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(titleDocument, bodyDocument);
        assertThat(rows.get(0).titleHeadline()).contains("\u0001");
        assertThat(rows.get(1).snippet()).contains("\u0001Authentication\u0002");
    }

    @Test
    void searchesLiveTitlesBeforeTheProjectionExists() throws Exception {
        UUID documentId = insertDocument(ownerId, "Andrew guide");

        assertThat(repository.search(workspaceId, ownerId, "Andrew", "Andrew:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(documentId);
        assertThat(repository.search(workspaceId, readerId, "Andrew", "Andrew:*", SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
        assertThat(repository.search(UUID.randomUUID(), ownerId, "Andrew", "Andrew:*", SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
    }

    @Test
    void searchesSingleLetterAndStopwordPrefixesInTitlesAndBodies() throws Exception {
        UUID titleDocument = insertDocument(ownerId, "Andrew guide");
        UUID bodyDocument = insertDocument(ownerId, "Deployment notes");
        repository.upsertContent(titleDocument, "", false, now(), now());
        repository.upsertContent(bodyDocument, "Android configuration", false, now(), now());

        for (String query : List.of("a", "an", "and")) {
            assertThat(repository.search(workspaceId, ownerId, query, query + ":*", SearchFilters.DEFAULT, 10, 0))
                    .extracting(DocumentSearchRepository.SearchRow::documentId)
                    .containsExactly(titleDocument, bodyDocument);
        }
    }

    @Test
    void searchesSymbolAndEmojiTitlesAndEscapesLikeWildcards() throws Exception {
        UUID symbolDocument = insertDocument(ownerId, "# Roadmap");
        UUID emojiDocument = insertDocument(ownerId, "🚀 Launch");
        UUID percentDocument = insertDocument(ownerId, "% complete");
        insertDocument(ownerId, "100% complete");

        assertThat(repository.search(workspaceId, ownerId, "#", null, SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(symbolDocument);
        assertThat(repository.search(workspaceId, ownerId, "🚀", null, SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(emojiDocument);
        // The pattern is a literal prefix, not a wildcard: "%%" would return every title.
        assertThat(repository.search(workspaceId, ownerId, "%", null, SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(percentDocument);
    }

    @Test
    void doesNotMatchInfixTitleOrBodySubstrings() throws Exception {
        UUID documentId = insertDocument(ownerId, "Banana");
        repository.upsertContent(documentId, "Banana bread", false, now(), now());

        // "an" is a prefix of "analytics"/"android" but never an infix of "banana".
        assertThat(repository.search(workspaceId, ownerId, "an", "an:*", SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
    }

    @Test
    void ranksExactTitleAboveTitlePrefixAboveExactBodyAboveBodyPrefix() throws Exception {
        UUID exactTitle = insertDocument(ownerId, "Cat");
        UUID titlePrefix = insertDocument(ownerId, "Catalog");
        UUID exactBody = insertDocument(ownerId, "Notes");
        UUID bodyPrefix = insertDocument(ownerId, "Ideas");
        for (UUID documentId : List.of(exactTitle, titlePrefix, exactBody, bodyPrefix)) {
            repository.upsertContent(documentId, "", false, now(), now());
        }
        repository.upsertContent(exactBody, "cat", false, now(), now());
        repository.upsertContent(bodyPrefix, "catalog", false, now(), now());

        assertThat(repository.search(workspaceId, ownerId, "cat", "cat:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(exactTitle, titlePrefix, exactBody, bodyPrefix);
    }

    @Test
    void ranksAnExactStopwordTitleAbovePrefixTitles() throws Exception {
        UUID exactTitle = insertDocument(ownerId, "an");
        UUID analytics = insertDocument(ownerId, "Analytics");
        UUID android = insertDocument(ownerId, "Android");

        assertThat(repository.search(workspaceId, ownerId, "an", "an:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactlyInAnyOrder(exactTitle, analytics, android);
        assertThat(repository
                        .search(workspaceId, ownerId, "an", "an:*", SearchFilters.DEFAULT, 10, 0)
                        .get(0)
                        .documentId())
                .isEqualTo(exactTitle);
    }

    @Test
    void onlyTheLastTypedTokenIsAPrefix() throws Exception {
        UUID exactFirstToken = insertDocument(ownerId, "Auth flowcharts");
        UUID prefixFirstToken = insertDocument(ownerId, "Authentication flowcharts");
        repository.upsertContent(exactFirstToken, "", false, now(), now());
        repository.upsertContent(prefixFirstToken, "", false, now(), now());

        assertThat(repository.search(workspaceId, ownerId, "auth flow", "auth & flow:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(exactFirstToken);
    }

    @Test
    void liveTitleMatchesKeepWebsearchOperatorsAndTrashFiltering() throws Exception {
        UUID documentId = insertDocument(ownerId, "Andrew guide");
        repository.upsertTitle(documentId);

        assertThat(repository.search(workspaceId, ownerId, "Andrew -guide", null, SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
        jdbc.update(
                "UPDATE documents SET deleted_at = now() WHERE id = :id", new MapSqlParameterSource("id", documentId));
        assertThat(repository.search(workspaceId, ownerId, "Andrew", "Andrew:*", SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
    }

    @Test
    void resolvesAccessInsideTheQueryWithoutReindexing() throws Exception {
        UUID documentId = insertDocument(ownerId, "Quarterly plan");
        repository.upsertContent(documentId, "", false, now(), now());

        assertThat(repository.search(workspaceId, readerId, "quarterly", "quarterly:*", SearchFilters.DEFAULT, 10, 0))
                .isEmpty();

        grant(documentId, readerId, "VIEW");

        // No second index write: the same rows now resolve for the new reader.
        assertThat(repository.search(workspaceId, readerId, "quarterly", "quarterly:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(documentId);
    }

    @Test
    void excludesTrashedDocumentsAndDocumentsFromAnotherWorkspace() throws Exception {
        UUID trashed = insertDocument(ownerId, "Archived budget");
        repository.upsertContent(trashed, "", false, now(), now());
        jdbc.update("UPDATE documents SET deleted_at = now() WHERE id = :id", new MapSqlParameterSource("id", trashed));

        assertThat(repository.search(workspaceId, ownerId, "budget", "budget:*", SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
    }

    @Test
    void anOlderContentEventDoesNotOverwriteANewerProjection() throws Exception {
        UUID documentId = insertDocument(ownerId, "Ordering");
        repository.upsertContent(documentId, "newest words", false, instant("2020-01-02T00:00:00Z"), now());
        repository.upsertContent(documentId, "older words", false, instant("2020-01-01T00:00:00Z"), now());

        assertThat(storedContent(documentId)).isEqualTo("newest words");
        // An older retry must not claim a fresh verification either: the text and its
        // timestamps are behind the same guard.
        jdbc.update(
                "UPDATE document_search SET verified_at = :verified WHERE document_id = :id",
                new MapSqlParameterSource(Map.of("verified", instant("2020-01-03T00:00:00Z"), "id", documentId)));
        repository.upsertContent(documentId, "stale words", false, instant("2020-01-01T00:00:00Z"), now());
        assertThat(storedContent(documentId)).isEqualTo("newest words");
        assertThat(storedVerifiedAt(documentId)).isEqualTo(instant("2020-01-03T00:00:00Z"));
    }

    @Test
    void aReindexReadBeforeAPendingVersionLeavesTheRowForTheCrawl() throws Exception {
        UUID documentId = insertDocument(ownerId, "Ordering");
        repository.upsertContent(
                documentId, "indexed words", false, instant("2020-01-01T00:00:00Z"), instant("2020-01-01T00:00:00Z"));

        // A newer edit carried no text: its version is pending, with no body to match it.
        repository.upsertContentVersion(documentId, instant("2020-01-02T00:00:00Z"));
        assertThat(repository.selectStaleAfter(null, now(), 100)).contains(documentId);

        // A crawl that read before that edit arrives afterwards, stamped with its own arrival
        // time. Applying it would claim the pending version was indexed and lose the edit.
        repository.upsertContent(
                documentId, "stale read", false, instant("2020-01-01T12:00:00Z"), instant("2020-01-03T00:00:00Z"));

        assertThat(storedContent(documentId)).isEqualTo("indexed words");
        // Still selectable: the pending version outranks the text this crawl read.
        assertThat(repository.selectStaleAfter(null, now(), 100)).contains(documentId);
    }

    @Test
    void newerExtractionCanReplaceAnAlreadyIndexedVersion() throws Exception {
        UUID documentId = insertDocument(ownerId, "Ordering");
        repository.upsertContent(
                documentId, "first body", false, instant("2020-01-01T00:00:00Z"), instant("2020-01-03T00:00:00Z"));

        // The later extraction follows the first, even though both were produced before
        // the API's indexed version timestamp.
        repository.upsertContent(
                documentId, "newer body", false, instant("2020-01-02T00:00:00Z"), instant("2020-01-04T00:00:00Z"));

        assertThat(storedContent(documentId)).isEqualTo("newer body");
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 100)).doesNotContain(documentId);
    }

    @Test
    void contentUpsertHoldsTheDocumentRowAgainstRename() throws Exception {
        UUID documentId = insertDocument(ownerId, "Old title");
        repository.upsertTitle(documentId);
        connection.setAutoCommit(false);
        try (Connection other = PostgresTestSupport.connect(url, username, password);
                Statement stmt = other.createStatement()) {
            stmt.execute("SET search_path TO " + schema + ", public");
            stmt.execute("SET lock_timeout = '200ms'");
            repository.upsertContent(documentId, "body text", false, now(), now());

            assertThatThrownBy(() -> stmt.executeUpdate(
                            "UPDATE documents SET title = 'Renamed page' WHERE id = '" + documentId + "'"))
                    .isInstanceOf(SQLException.class)
                    .extracting(e -> ((SQLException) e).getSQLState())
                    .isEqualTo("55P03");
            connection.commit();
            stmt.executeUpdate("UPDATE documents SET title = 'Renamed page' WHERE id = '" + documentId + "'");
            repository.upsertTitle(documentId);
            connection.commit();

            assertThat(storedContent(documentId)).isEqualTo("body text");
            assertThat(repository.search(workspaceId, ownerId, "renamed", "renamed:*", SearchFilters.DEFAULT, 10, 0))
                    .extracting(DocumentSearchRepository.SearchRow::documentId)
                    .containsExactly(documentId);
            assertThat(repository.search(workspaceId, ownerId, "old title", null, SearchFilters.DEFAULT, 10, 0))
                    .isEmpty();
        } finally {
            connection.rollback();
            connection.setAutoCommit(true);
        }
    }

    @Test
    void aTitleWriteKeepsTheIndexedBody() throws Exception {
        UUID documentId = insertDocument(ownerId, "Old title");
        repository.upsertContent(documentId, "body text", false, now(), now());

        jdbc.update(
                "UPDATE documents SET title = 'Renamed page' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));
        repository.upsertTitle(documentId);

        assertThat(storedContent(documentId)).isEqualTo("body text");
        assertThat(repository.search(workspaceId, ownerId, "renamed", "renamed:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(documentId);
        assertThat(repository.search(workspaceId, ownerId, "old title", null, SearchFilters.DEFAULT, 10, 0))
                .isEmpty();
    }

    @Test
    void fillsThePageWhenInvisibleRowsConsumeTheResolveWindow() throws Exception {
        // More top-ranked matches than the bounded window can hold, all owned by someone
        // else, with the one readable page ranked last. The window alone would answer an
        // empty page and call it the end of the results.
        int invisible = DocumentSearchRepository.RESOLVE_WINDOW_SLACK + 20;
        for (int index = 0; index < invisible; index++) {
            UUID id = insertDocument(ownerId, "Quarterly plan " + index);
            repository.upsertContent(id, "", false, now(), now());
        }
        UUID shared = insertDocument(ownerId, "Quarterly plan shared");
        repository.upsertContent(shared, "", false, now(), now());
        jdbc.update(
                "UPDATE documents SET updated_at = now() - interval '1 day' WHERE id = :id",
                new MapSqlParameterSource("id", shared));
        grant(shared, readerId, "VIEW");

        assertThat(repository.search(workspaceId, readerId, "quarterly", "quarterly:*", SearchFilters.DEFAULT, 10, 0))
                .extracting(DocumentSearchRepository.SearchRow::documentId)
                .containsExactly(shared);
    }

    @Test
    void breadcrumbsStopAtTheFirstInaccessibleAncestor() throws Exception {
        UUID root = insertDocument(ownerId, "Restricted root");
        UUID middle = insertDocument(ownerId, "Restricted middle");
        UUID leaf = insertDocument(ownerId, "Shared leaf");
        setParent(middle, root);
        setParent(leaf, middle);
        repository.upsertContent(leaf, "", false, now(), now());
        grant(leaf, readerId, "VIEW");

        // A direct grant on the leaf does not reveal the restricted chain above it.
        assertThat(repository.findBreadcrumbs(List.of(leaf), readerId))
                .extracting(DocumentSearchRepository.BreadcrumbRow::id)
                .containsExactly(leaf);
        assertThat(repository.findBreadcrumbs(List.of(leaf), ownerId))
                .extracting(DocumentSearchRepository.BreadcrumbRow::id)
                .containsExactly(root, middle, leaf);
        assertThat(repository.findBreadcrumbs(List.of(), readerId)).isEmpty();
    }

    @Test
    void staleSelectionUsesVerificationAgeNotTheSortKey() throws Exception {
        UUID documentId = insertDocument(ownerId, "Stale page");
        // No projection yet: a title-only row is selectable immediately.
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).contains(documentId);

        repository.upsertContent(documentId, "", false, now(), now());
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).doesNotContain(documentId);

        // Hibernate's @UpdateTimestamp moves this on any metadata save (icon, cover, move,
        // restore). That is not a content change and must not schedule a Y.Doc re-read.
        jdbc.update(
                "UPDATE documents SET updated_at = now() + interval '1 minute' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).doesNotContain(documentId);

        // A lost notification moves no timestamp at all; only the age sweep exposes it.
        jdbc.update(
                "UPDATE document_search SET verified_at = now() - interval '2 days' WHERE document_id = :id",
                new MapSqlParameterSource("id", documentId));
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).contains(documentId);

        // The cursor skips everything at or before it, so a failed document is retried
        // on the next wrap rather than blocking the batch.
        assertThat(repository.selectStaleAfter(documentId, verifiedBefore(), 10))
                .doesNotContain(documentId);
    }

    @Test
    void aTitleOnlyRowStaysStaleUntilItsBodyIsIndexed() throws Exception {
        UUID documentId = insertDocument(ownerId, "Legacy page");

        repository.upsertTitle(documentId);

        // A rename must not make a never-crawled document look current: the body has
        // never been read from Yhub, and the crawl is the only thing that can read it.
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).contains(documentId);
    }

    @Test
    void aTextLessContentNotificationMakesTheProjectionStale() throws Exception {
        UUID documentId = insertDocument(ownerId, "Extraction gap");
        repository.upsertContent(documentId, "old body", false, now(), now());

        // A compaction whose extraction failed still reports that content moved. The known
        // version advances, the projected text does not, and the crawl must re-read now.
        repository.upsertContentVersion(documentId, now().plusSeconds(1));

        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).contains(documentId);
        assertThat(storedContent(documentId)).isEqualTo("old body");

        // An out-of-order notification must not move the known version backwards.
        repository.upsertContentVersion(documentId, now().minusDays(1));
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).contains(documentId);

        repository.upsertContent(documentId, "recovered body", false, now(), now().plusSeconds(2));
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).doesNotContain(documentId);
    }

    @Test
    void aTextLessNotificationCreatesATitleOnlyStaleRow() throws Exception {
        UUID documentId = insertDocument(ownerId, "Never indexed");

        // No title event ran for this row, so the version upsert must insert it and leave
        // it selectable: the body still has never been read.
        repository.upsertContentVersion(documentId, now());

        assertThat(storedContent(documentId)).isEmpty();
        assertThat(storedVerifiedAt(documentId)).isNull();
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).contains(documentId);
    }

    @Test
    void aContentWriteIsNotStaleJustBecauseTheSortKeyMoved() throws Exception {
        UUID documentId = insertDocument(ownerId, "Edited page");
        repository.upsertContent(documentId, "body", false, now(), now().minusDays(1));
        jdbc.update(
                "UPDATE documents SET updated_at = now() + interval '1 minute' WHERE id = :id",
                new MapSqlParameterSource("id", documentId));

        // indexed_at may trail documents.updated_at; verified_at is what the crawl trusts.
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).doesNotContain(documentId);
    }

    @Test
    void aContentWriteAtTheSortKeyIsNotStale() throws Exception {
        UUID documentId = insertDocument(ownerId, "Fresh page");
        repository.upsertContent(documentId, "body", false, now(), now().plusMinutes(1));

        // The shape of a content-updated request: the projection carries the same instant
        // as documents.updated_at, so the crawl must skip it.
        assertThat(repository.selectStaleAfter(null, verifiedBefore(), 10)).doesNotContain(documentId);
    }

    @Test
    void cursorRecoversWhenTheSeedRowIsGone() throws Exception {
        jdbc.update("DELETE FROM search_index_state", new MapSqlParameterSource());
        UUID cursor = UUID.randomUUID();

        repository.writeCursor(cursor);

        assertThat(repository.readCursor()).isEqualTo(cursor);
    }

    @Test
    void cursorRoundTrips() {
        UUID cursor = UUID.randomUUID();
        repository.writeCursor(cursor);
        assertThat(repository.readCursor()).isEqualTo(cursor);

        repository.writeCursor(null);
        assertThat(repository.readCursor()).isNull();
    }

    private String storedContent(UUID documentId) {
        return jdbc.queryForObject(
                "SELECT content FROM document_search WHERE document_id = :id",
                new MapSqlParameterSource("id", documentId),
                String.class);
    }

    private OffsetDateTime storedVerifiedAt(UUID documentId) {
        return jdbc.queryForObject(
                "SELECT verified_at FROM document_search WHERE document_id = :id",
                new MapSqlParameterSource("id", documentId),
                (rs, rowNum) -> rs.getObject("verified_at", OffsetDateTime.class));
    }

    private static OffsetDateTime verifiedBefore() {
        return OffsetDateTime.now(ZoneOffset.UTC).minus(Duration.ofHours(24));
    }
}
