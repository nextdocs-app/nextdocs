package com.nextdocs.api.search.repository;

import com.nextdocs.api.search.dto.request.SearchFilters;
import com.nextdocs.api.search.service.SearchQueries;
import com.nextdocs.api.search.service.TextSegments;
import java.util.UUID;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;

/**
 * Composable SQL assembly for {@code GET /api/v1/search}.
 *
 * <p>Every filter combination goes through the same stages — candidate branches, scoring,
 * ordering, and access-checked projection — so a predicate added to {@code candidateWhere}
 * reaches every {@code UNION} branch and the scoring pass at once. Only fixed SQL fragments
 * are concatenated; every value travels as a {@code :named} parameter, and inactive filters
 * emit no joins or parameters of their own.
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

        // Shared across candidates and scored so no branch can miss a common predicate.
        String candidateWhere = "d.workspace_id = :workspaceId AND d.deleted_at IS NULL";

        StringBuilder sql = new StringBuilder();
        sql.append("WITH q AS (")
                .append(" SELECT websearch_to_tsquery(CAST(:language AS regconfig),")
                .append(" unaccent('unaccent', CAST(:query AS text))) AS web,")
                .append(" CASE WHEN CAST(:prefix AS text) IS NULL THEN NULL")
                .append(" ELSE COALESCE(NULLIF(to_tsquery(CAST(:language AS regconfig),")
                .append(" unaccent('unaccent', CAST(:prefix AS text))), ''::tsquery),")
                // A typing prefix like a:* or and:* must not disappear as an English stopword.
                .append(" to_tsquery('simple', unaccent('unaccent', CAST(:prefix AS text)))) END AS prefix")
                .append(")");

        sql.append(candidateBranches(titleOnly, candidateWhere));
        sql.append(scored(titleOnly, candidateWhere));
        sql.append(ordering());
        sql.append(accessAndProjection(titleOnly));

        return new BuiltSearchQuery(sql.toString(), parameters);
    }

    /** Candidate stage: index lookup plus live-title prefix, sharing one candidateWhere. */
    private static String candidateBranches(boolean titleOnly, String candidateWhere) {
        String vectorColumn = titleOnly ? "s.title_tsv" : "s.tsv";
        return ", candidates AS ("
                + " SELECT s.document_id FROM document_search s"
                + " JOIN documents d ON d.id = s.document_id"
                + " CROSS JOIN q"
                + " WHERE " + candidateWhere
                + " AND (" + vectorColumn + " @@ q.web OR (q.prefix IS NOT NULL AND " + vectorColumn + " @@ q.prefix))"
                + " UNION"
                + " SELECT d.id FROM documents d"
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

    /** Per-row access resolution and headline projection. */
    private static String accessAndProjection(boolean titleOnly) {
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
                + " WHERE " + READABLE_PREDICATE
                + " ORDER BY r.sort_rank"
                + " LIMIT :limit OFFSET :offset"
                + ") p ON TRUE"
                + " ORDER BY p.sort_rank";
    }
}
