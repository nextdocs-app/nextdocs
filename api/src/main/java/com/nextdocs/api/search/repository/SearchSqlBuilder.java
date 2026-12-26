package com.nextdocs.api.search.repository;

import com.nextdocs.api.document.config.DocumentProperties;
import com.nextdocs.api.search.dto.request.SearchFilters;
import com.nextdocs.api.search.dto.request.SearchScope;
import com.nextdocs.api.search.service.SearchQueries;
import com.nextdocs.api.search.service.TextSegments;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;

/**
 * Composable SQL assembly for {@code GET /api/v1/search}.
 *
 * <p>Every filter combination goes through the same five stages — scope CTEs, candidate
 * branches, scoring, ordering, and access-checked projection — so a predicate added to
 * {@code candidateWhere} reaches every {@code UNION} branch and the scoring pass at once.
 * Only fixed SQL fragments are concatenated; every value travels as a {@code :named}
 * parameter, and inactive filters emit no CTEs, joins, or parameters of their own.
 */
final class SearchSqlBuilder {

    private static final String TITLE_PREFIX_LIKE =
            "(CAST(:titlePrefix AS text) IS NOT NULL AND unaccent('unaccent', lower(d.title))"
                    + " LIKE unaccent('unaccent', CAST(:titlePrefix AS text)) ESCAPE '\\')";

    private static final String TITLE_EXACT = "(unaccent('unaccent', lower(d.title)) ="
            + " unaccent('unaccent', lower(CAST(:query AS text))) OR tv.document @@ q.web)";

    private static final String TITLE_PREFIX_MATCH =
            "((q.prefix IS NOT NULL AND tv.document @@ q.prefix) OR " + TITLE_PREFIX_LIKE + ")";

    private static final String READABLE_PREDICATE =
            "resolve_identity_access(:userId, r.document_id, 'ACTIVE') IN ('VIEW', 'COMMENT', 'EDIT', 'OWNER')";

    private SearchSqlBuilder() {}

    record BuiltSearchQuery(String sql, MapSqlParameterSource parameters) {}

    private record ScopeSql(String withKeyword, String ctes, String join, String accessPredicate) {}

    static BuiltSearchQuery build(
            UUID workspaceId,
            UUID userId,
            String query,
            String prefix,
            SearchFilters filters,
            int limit,
            int offset,
            int resolveWindow,
            String language) {
        boolean titleOnly = filters.titleOnly();

        MapSqlParameterSource parameters = new MapSqlParameterSource()
                .addValue("workspaceId", workspaceId)
                .addValue("userId", userId)
                .addValue("query", query)
                .addValue("prefix", prefix)
                .addValue("titlePrefix", SearchQueries.titlePrefix(query, prefix))
                .addValue("limit", limit)
                .addValue("offset", offset)
                .addValue("resolveWindow", resolveWindow)
                .addValue("language", language)
                .addValue("titleOptions", TextSegments.titleOptions());
        if (!titleOnly) {
            parameters.addValue("snippetOptions", TextSegments.snippetOptions());
        }

        ScopeSql scopeSql = scopeSql(filters.scope(), parameters);

        // Shared across candidates and scored so no branch can miss a common predicate.
        String candidateWhere = "d.workspace_id = :workspaceId AND d.deleted_at IS NULL";

        StringBuilder sql = new StringBuilder();
        sql.append(scopeSql.withKeyword())
                .append(" q AS (")
                .append(" SELECT websearch_to_tsquery(CAST(:language AS regconfig),")
                .append(" unaccent('unaccent', CAST(:query AS text))) AS web,")
                .append(" CASE WHEN CAST(:prefix AS text) IS NULL THEN NULL")
                .append(" ELSE COALESCE(NULLIF(to_tsquery(CAST(:language AS regconfig),")
                .append(" unaccent('unaccent', CAST(:prefix AS text))), ''::tsquery),")
                // A typing prefix like a:* or and:* must not disappear as an English stopword.
                .append(" to_tsquery('simple', unaccent('unaccent', CAST(:prefix AS text)))) END AS prefix")
                .append(")");

        sql.append(scopeSql.ctes());
        sql.append(candidateBranches(titleOnly, candidateWhere, scopeSql.join()));
        sql.append(scored(titleOnly, candidateWhere));
        sql.append(ordering());
        sql.append(accessAndProjection(titleOnly, scopeSql.accessPredicate()));

        return new BuiltSearchQuery(sql.toString(), parameters);
    }

    private static ScopeSql scopeSql(SearchScope scope, MapSqlParameterSource parameters) {
        return switch (scope) {
            case SearchScope.Workspace ignored -> new ScopeSql("WITH", "", "", READABLE_PREDICATE);
            case SearchScope.Locations locations -> {
                parameters.addValue("maxTreeDepth", DocumentProperties.MAX_TREE_DEPTH);
                String spaceIdsParam = null;
                String pageIdsParam = null;
                if (!locations.spaceIds().isEmpty()) {
                    parameters.addValue("scopeSpaceIds", List.copyOf(locations.spaceIds()));
                    spaceIdsParam = ":scopeSpaceIds";
                }
                if (!locations.pageIds().isEmpty()) {
                    parameters.addValue("scopePageIds", List.copyOf(locations.pageIds()));
                    pageIdsParam = ":scopePageIds";
                }
                String accessPredicate = "CASE WHEN " + READABLE_PREDICATE + " THEN EXISTS ("
                        + barrierContinuityCte(spaceIdsParam, pageIdsParam) + ") ELSE FALSE END";
                yield new ScopeSql(
                        "WITH RECURSIVE",
                        scopeCtes(spaceIdsParam, pageIdsParam),
                        " JOIN scope_doc_ids sd ON sd.id = d.id",
                        accessPredicate);
            }
        };
    }

    /** Stage 1: recursive location CTEs for scoped searches. */
    private static String scopeCtes(String spaceIdsParam, String pageIdsParam) {
        List<String> seeds = new ArrayList<>();
        if (spaceIdsParam != null) {
            seeds.add("(d.space_id IN (" + spaceIdsParam + ") AND d.parent_id IS NULL)");
        }
        if (pageIdsParam != null) {
            seeds.add("d.id IN (" + pageIdsParam + ")");
        }
        return ", scope_docs AS ("
                + " SELECT d.id, 0 AS depth FROM documents d"
                + " WHERE d.workspace_id = :workspaceId AND d.deleted_at IS NULL"
                + " AND (" + String.join(" OR ", seeds) + ")"
                // UNION deduplicates identical (id, depth) pairs; a page selected at depth 0
                // and also reached via an ancestor at depth k is still walked at each distinct
                // depth, and scope_doc_ids deduplicates the final set.
                + " UNION"
                + " SELECT child.id, s.depth + 1 FROM documents child"
                + " JOIN scope_docs s ON child.parent_id = s.id"
                + " WHERE child.workspace_id = :workspaceId AND child.deleted_at IS NULL"
                + " AND s.depth < :maxTreeDepth"
                + "), scope_doc_ids AS ("
                + " SELECT DISTINCT id FROM scope_docs"
                + ")";
    }

    /** Stage 2: index lookup plus live-title prefix, sharing one candidateWhere. */
    private static String candidateBranches(boolean titleOnly, String candidateWhere, String scopeJoin) {
        String vectorColumn = titleOnly ? "s.title_tsv" : "s.tsv";
        return ", candidates AS ("
                + " SELECT s.document_id FROM document_search s"
                + " JOIN documents d ON d.id = s.document_id"
                + scopeJoin
                + " CROSS JOIN q"
                + " WHERE " + candidateWhere
                + " AND (" + vectorColumn + " @@ q.web OR (q.prefix IS NOT NULL AND " + vectorColumn + " @@ q.prefix))"
                + " UNION"
                + " SELECT d.id FROM documents d"
                + scopeJoin
                + " WHERE " + candidateWhere
                + " AND " + TITLE_PREFIX_LIKE
                + ")";
    }

    /** Stage 3: ranking tiers and scores, before headlines. */
    private static String scored(boolean titleOnly, String candidateWhere) {
        if (titleOnly) {
            return ", scored AS MATERIALIZED ("
                    + " SELECT d.id AS document_id,"
                    + " CASE WHEN " + TITLE_EXACT + " THEN 5 ELSE 4 END AS tier,"
                    + " GREATEST(ts_rank_cd(tv.document, q.web, 32),"
                    + " COALESCE(ts_rank_cd(tv.document, q.prefix, 32), 0)) AS score,"
                    + " tv.document @@ q.web AS title_exact,"
                    + " d.updated_at"
                    + " FROM candidates c"
                    + " JOIN documents d ON d.id = c.document_id"
                    + " CROSS JOIN q"
                    + " CROSS JOIN LATERAL (SELECT to_tsvector(CAST(:language AS regconfig),"
                    + " unaccent('unaccent', d.title)) AS document) tv"
                    // Re-check against the live title so a transiently stale title_tsv
                    // row can never return a page whose current title does not match.
                    + " WHERE " + candidateWhere
                    + " AND (tv.document @@ q.web OR (q.prefix IS NOT NULL AND tv.document @@ q.prefix)"
                    + " OR " + TITLE_PREFIX_LIKE + ")"
                    + ")";
        }
        return ", scored AS MATERIALIZED ("
                + " SELECT d.id AS document_id,"
                + " CASE WHEN " + TITLE_EXACT + " THEN 5"
                + " WHEN " + TITLE_PREFIX_MATCH + " THEN 4"
                + " WHEN s.tsv @@ q.web THEN 3"
                + " WHEN q.prefix IS NOT NULL AND s.tsv @@ q.prefix THEN 2 ELSE 1 END AS tier,"
                + " GREATEST(ts_rank_cd(tv.document, q.web, 32),"
                + " COALESCE(ts_rank_cd(tv.document, q.prefix, 32), 0),"
                + " ts_rank_cd(s.tsv, q.web, 32),"
                + " COALESCE(ts_rank_cd(s.tsv, q.prefix, 32), 0)) AS score,"
                + " d.updated_at"
                + " FROM candidates c"
                + " JOIN documents d ON d.id = c.document_id"
                + " LEFT JOIN document_search s ON s.document_id = d.id"
                + " CROSS JOIN q"
                + " CROSS JOIN LATERAL (SELECT to_tsvector(CAST(:language AS regconfig),"
                + " unaccent('unaccent', d.title)) AS document) tv"
                + " WHERE " + candidateWhere
                + ")";
    }

    /** Stage 4: relevance ordering seam and bounded resolve window. */
    private static String ordering() {
        return ", ranked AS MATERIALIZED ("
                + " SELECT scored.*, row_number() OVER (ORDER BY tier DESC, score DESC, updated_at DESC,"
                + " document_id) AS sort_rank"
                + " FROM scored"
                + "), resolve_window AS MATERIALIZED ("
                + " SELECT * FROM ranked WHERE sort_rank <= :resolveWindow"
                + "), window_size AS MATERIALIZED (SELECT count(*) AS size FROM resolve_window)";
    }

    /**
     * Stage 5: per-row access resolution and headline projection. Scoped searches also
     * require an unbroken readable chain from the hit to a selected page or space root,
     * so a {@code NO_ACCESS} barrier on an ancestor cannot be crossed into a selected
     * scope. {@code CASE} guarantees the ancestor walk is skipped for unreadable rows.
     */
    private static String accessAndProjection(boolean titleOnly, String accessPredicate) {
        String titleMatch = titleOnly
                ? "COALESCE(CASE WHEN r.title_exact THEN q.web END, q.prefix, q.web)"
                : "COALESCE(CASE WHEN s.tsv @@ q.web THEN q.web END, q.prefix, q.web)";
        String snippet = titleOnly
                ? "CAST(NULL AS text) AS snippet"
                : "ts_headline(CAST(:language AS regconfig), s.content,"
                        + " COALESCE(CASE WHEN s.tsv @@ q.web THEN q.web END, q.prefix, q.web), :snippetOptions) AS snippet";
        String searchJoin = titleOnly ? "" : " LEFT JOIN document_search s ON s.document_id = r.document_id";

        return " SELECT (SELECT size FROM window_size) AS window_size,"
                + " p.document_id, p.title, p.updated_at, p.icon_type, p.icon_value, p.icon_color,"
                + " p.title_headline, p.snippet"
                + " FROM window_size w"
                + " LEFT JOIN LATERAL ("
                + " SELECT r.document_id, d.title, d.updated_at, d.icon_type, d.icon_value, d.icon_color,"
                + " ts_headline(CAST(:language AS regconfig), d.title,"
                + " " + titleMatch + ", :titleOptions) AS title_headline,"
                + " " + snippet + ","
                + " r.sort_rank"
                + " FROM resolve_window r"
                + searchJoin
                + " JOIN documents d ON d.id = r.document_id"
                + " CROSS JOIN q"
                + " WHERE " + accessPredicate
                + " ORDER BY r.sort_rank"
                + " LIMIT :limit OFFSET :offset"
                + ") p ON TRUE"
                + " ORDER BY p.sort_rank";
    }

    private static String barrierContinuityCte(String spaceIdsParam, String pageIdsParam) {
        StringBuilder recursionStops = new StringBuilder();
        if (pageIdsParam != null) {
            // Never walk above a selected page: its own ancestors are outside the scope.
            recursionStops.append(" AND v.id NOT IN (").append(pageIdsParam).append(")");
        }
        // Space roots need no explicit stop: V24 enforces CHECK (space_id IS NULL OR parent_id IS NULL),
        // so JOIN vis_anc v ON p.id = v.parent_id already terminates at every root.

        List<String> terminals = new ArrayList<>();
        if (pageIdsParam != null) {
            terminals.add("id IN (" + pageIdsParam + ")");
        }
        if (spaceIdsParam != null) {
            terminals.add("space_id IN (" + spaceIdsParam + ")");
        }

        return "WITH RECURSIVE vis_anc AS ("
                + " SELECT d2.id, d2.parent_id, d2.space_id, 0 AS depth"
                + " FROM documents d2"
                + " WHERE d2.id = r.document_id AND d2.deleted_at IS NULL"
                + " UNION ALL"
                + " SELECT p.id, p.parent_id, p.space_id, v.depth + 1"
                + " FROM documents p"
                + " JOIN vis_anc v ON p.id = v.parent_id"
                + " WHERE v.depth < :maxTreeDepth"
                + recursionStops
                + " AND p.deleted_at IS NULL"
                + " AND resolve_identity_access(:userId, p.id, 'ACTIVE')"
                + " IN ('VIEW', 'COMMENT', 'EDIT', 'OWNER')"
                + ") SELECT 1 FROM vis_anc WHERE " + String.join(" OR ", terminals);
    }
}
