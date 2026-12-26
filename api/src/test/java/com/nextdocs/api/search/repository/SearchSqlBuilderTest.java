package com.nextdocs.api.search.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.nextdocs.api.search.dto.request.SearchFilters;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class SearchSqlBuilderTest {

    private static final UUID WORKSPACE_ID = UUID.randomUUID();
    private static final UUID USER_ID = UUID.randomUUID();

    @Test
    void defaultFiltersEmitOnlyTheBaseWorkspaceQuery() {
        SearchSqlBuilder.BuiltSearchQuery built = SearchSqlBuilder.build(
                WORKSPACE_ID, USER_ID, "auth", "auth:*", SearchFilters.DEFAULT, 21, 0, 121, "english");

        assertThat(built.sql())
                .startsWith("WITH q AS (")
                .doesNotContain("s.title_tsv")
                .contains("s.tsv @@ q.web")
                .contains("LEFT JOIN document_search s")
                .contains("ts_headline(CAST(:language AS regconfig), s.content")
                .contains("WHERE resolve_identity_access(:userId, r.document_id, 'ACTIVE')");
        assertThat(built.parameters().getValue("workspaceId")).isEqualTo(WORKSPACE_ID);
        assertThat(built.parameters().getValue("userId")).isEqualTo(USER_ID);
    }

    @Test
    void titleOnlyReadsTitleTsvAndSkipsBodyJoinsRanksAndSnippets() {
        SearchFilters filters = new SearchFilters(true);
        SearchSqlBuilder.BuiltSearchQuery built =
                SearchSqlBuilder.build(WORKSPACE_ID, USER_ID, "cat", "cat:*", filters, 20, 0, 120, "english");

        assertThat(built.sql())
                .contains("s.title_tsv @@ q.web")
                .doesNotContain("s.tsv")
                .doesNotContain("LEFT JOIN document_search")
                .doesNotContain("s.content")
                .contains("tv.document @@ q.web AS title_exact")
                .contains("THEN 5 ELSE 4 END AS tier")
                .doesNotContain("THEN 4 ELSE 4")
                .contains("CASE WHEN r.title_exact THEN q.web END")
                .contains("CAST(NULL AS text) AS snippet")
                .doesNotContain(":snippetOptions");
        assertThat(built.parameters().getValues()).doesNotContainKey("snippetOptions");
    }
}
