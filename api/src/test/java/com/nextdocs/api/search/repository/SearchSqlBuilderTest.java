package com.nextdocs.api.search.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.nextdocs.api.search.dto.request.SearchFilters;
import com.nextdocs.api.search.dto.request.SearchScope;
import java.util.Set;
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
                .doesNotContain("scope_docs")
                .doesNotContain("scope_doc_ids")
                .doesNotContain("vis_anc")
                .doesNotContain(":maxTreeDepth")
                .doesNotContain("s.title_tsv")
                .doesNotContain("CASE WHEN resolve_identity_access")
                .contains("s.tsv @@ q.web")
                .contains("LEFT JOIN document_search s")
                .contains("ts_headline(CAST(:language AS regconfig), s.content")
                .contains("WHERE resolve_identity_access(:userId, r.document_id, 'ACTIVE')");
        assertThat(built.parameters().getValue("workspaceId")).isEqualTo(WORKSPACE_ID);
        assertThat(built.parameters().getValue("userId")).isEqualTo(USER_ID);
        assertThat(built.parameters().getValues()).doesNotContainKeys("maxTreeDepth", "scopeSpaceIds", "scopePageIds");
    }

    @Test
    void titleOnlyReadsTitleTsvAndSkipsBodyJoinsRanksAndSnippets() {
        SearchFilters filters = new SearchFilters(true, SearchScope.Workspace.INSTANCE);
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
                .doesNotContain(":snippetOptions")
                .doesNotContain("scope_docs")
                .doesNotContain("vis_anc");
        assertThat(built.parameters().getValues()).doesNotContainKey("snippetOptions");
    }

    @Test
    void spaceOnlyLocationsEmitSpaceSeedAndContinuityCheck() {
        UUID s1 = UUID.randomUUID();
        UUID s2 = UUID.randomUUID();
        SearchFilters filters = new SearchFilters(false, new SearchScope.Locations(Set.of(s1, s2), Set.of()));

        SearchSqlBuilder.BuiltSearchQuery built =
                SearchSqlBuilder.build(WORKSPACE_ID, USER_ID, "plan", "plan:*", filters, 20, 0, 120, "english");

        assertThat(built.sql())
                .startsWith("WITH RECURSIVE q AS (")
                .contains("scope_docs AS (")
                .contains("(d.space_id IN (:scopeSpaceIds) AND d.parent_id IS NULL)")
                .contains("UNION")
                .contains("scope_doc_ids AS (")
                .contains("JOIN scope_doc_ids sd ON sd.id = d.id")
                .contains("AND s.depth < :maxTreeDepth")
                .doesNotContain("scopePageIds")
                .doesNotContain("IN ()")
                .contains("s.tsv");
        assertThat(built.sql())
                .contains("CASE WHEN resolve_identity_access")
                .contains("vis_anc")
                .contains("ELSE FALSE END")
                .doesNotContain("AND v.space_id IS NULL")
                .doesNotContain("AND v.id NOT IN")
                .contains("WHERE space_id IN (:scopeSpaceIds)");
        assertThat(built.sql().indexOf("CASE WHEN resolve_identity_access"))
                .isLessThan(built.sql().indexOf("vis_anc"));
        assertThat((java.util.List<?>) built.parameters().getValue("scopeSpaceIds"))
                .hasSize(2);
        assertThat(built.parameters().getValue("maxTreeDepth")).isEqualTo(100);
        assertThat(built.parameters().getValues()).doesNotContainKey("scopePageIds");
    }

    @Test
    void pageOnlyLocationsEmitPageSeedAndStopAtSelectedPages() {
        UUID p1 = UUID.randomUUID();
        SearchFilters filters = new SearchFilters(true, new SearchScope.Locations(Set.of(), Set.of(p1)));

        SearchSqlBuilder.BuiltSearchQuery built =
                SearchSqlBuilder.build(WORKSPACE_ID, USER_ID, "cat", "cat:*", filters, 20, 0, 120, "english");

        assertThat(built.sql())
                .contains("d.id IN (:scopePageIds)")
                .doesNotContain("d.parent_id IS NULL)")
                .doesNotContain("scopeSpaceIds")
                .doesNotContain("IN ()")
                .contains("JOIN scope_doc_ids sd ON sd.id = d.id")
                .contains("AND v.id NOT IN (:scopePageIds)")
                .doesNotContain("AND v.space_id IS NULL")
                .contains("WHERE id IN (:scopePageIds)")
                .contains("s.title_tsv");
        assertThat(built.parameters().getValue("scopePageIds")).isEqualTo(java.util.List.of(p1));
        assertThat(built.parameters().getValues()).doesNotContainKey("scopeSpaceIds");
    }

    @Test
    void mixedLocationsEmitBothSeedsAndOrTerminals() {
        UUID s1 = UUID.randomUUID();
        UUID p1 = UUID.randomUUID();
        SearchFilters filters = new SearchFilters(false, new SearchScope.Locations(Set.of(s1), Set.of(p1)));

        SearchSqlBuilder.BuiltSearchQuery built =
                SearchSqlBuilder.build(WORKSPACE_ID, USER_ID, "plan", "plan:*", filters, 20, 0, 120, "english");

        assertThat(built.sql())
                .contains("(d.space_id IN (:scopeSpaceIds) AND d.parent_id IS NULL) OR d.id IN (:scopePageIds)")
                .contains("AND v.id NOT IN (:scopePageIds)")
                .doesNotContain("AND v.space_id IS NULL")
                .contains("WHERE id IN (:scopePageIds) OR space_id IN (:scopeSpaceIds)")
                .doesNotContain("IN ()");
    }
}
