package com.nextdocs.api.search.service;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.pageicon.PageIconType;
import com.nextdocs.api.pageicon.dto.response.PageIconResponse;
import com.nextdocs.api.search.config.SearchProperties;
import com.nextdocs.api.search.dto.request.SearchFilters;
import com.nextdocs.api.search.dto.request.SearchScope;
import com.nextdocs.api.search.dto.response.SearchBreadcrumbResponse;
import com.nextdocs.api.search.dto.response.SearchHitResponse;
import com.nextdocs.api.search.dto.response.SearchResponse;
import com.nextdocs.api.search.dto.response.SearchSpaceResponse;
import com.nextdocs.api.search.dto.response.SearchTextSegmentResponse;
import com.nextdocs.api.search.repository.DocumentSearchRepository;
import com.nextdocs.api.search.repository.DocumentSearchRepository.BreadcrumbRow;
import com.nextdocs.api.search.repository.DocumentSearchRepository.SearchRow;
import com.nextdocs.api.space.entity.Space;
import com.nextdocs.api.space.repository.SpaceRepository;
import com.nextdocs.api.space.service.SpaceAccessService;
import com.nextdocs.api.workspace.service.WorkspaceAccessService;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Read path for document search.
 *
 * <p>Membership is the outer gate and the workspace comes from it, never from the
 * request. Access to individual documents is resolved in SQL, so this service never
 * re-implements inheritance, barriers, or space caps in Java.
 */
@Service
@RequiredArgsConstructor
public class SearchService {

    private static final Logger log = LoggerFactory.getLogger(SearchService.class);

    private static final int DEFAULT_LIMIT = 20;
    private static final int MAX_OFFSET = 1000;

    /** Raw query parameters carried together so new filters do not widen the signature. */
    public record SearchQueryParams(
            String query,
            Boolean titleOnly,
            List<String> spaceIds,
            List<String> pageIds,
            Integer limit,
            Integer offset) {}

    private final SearchProperties properties;
    private final WorkspaceAccessService workspaceAccessService;
    private final DocumentSearchRepository repository;
    private final SpaceAccessService spaceAccessService;
    private final SpaceRepository spaceRepository;
    private final SearchScopeAuthorizer scopeAuthorizer;

    @Transactional(readOnly = true)
    public SearchResponse search(UUID userId, SearchQueryParams params) {
        requireEnabled();
        String query = requireQuery(params.query(), 1);
        int pageSize = clamp(params.limit() == null ? DEFAULT_LIMIT : params.limit(), 1, properties.getMaxPageSize());
        int start = params.offset() == null ? 0 : params.offset();
        if (start < 0 || start > MAX_OFFSET) {
            // Clamping would serve the same last page for every offset beyond the ceiling,
            // so a paging client would never see the set end.
            throw new ApiException(ErrorCode.VALIDATION_FAILED, "Offset must be between 0 and " + MAX_OFFSET + ".");
        }
        SearchFilters filters = SearchFilters.from(params.titleOnly(), params.spaceIds(), params.pageIds());
        long startedAt = System.nanoTime();
        long deadline = startedAt
                + Duration.ofMillis(Math.max(1, properties.getStatementTimeoutMs()))
                        .toNanos();
        Runnable beforeStatement = () -> repository.applyRemainingBudget(deadline);
        UUID workspaceId = withSearchTimeout(() -> {
            beforeStatement.run();
            return workspaceAccessService.requireMember(userId).workspace().getId();
        });
        String prefix = SearchQueries.prefixQuery(query);
        withSearchTimeout(() -> {
            scopeAuthorizer.authorize(userId, workspaceId, filters.scope(), beforeStatement);
            return null;
        });
        // One extra row answers hasMore without a COUNT over every match.
        List<SearchRow> rows = withSearchTimeout(
                () -> repository.search(workspaceId, userId, query, prefix, filters, pageSize + 1, start, deadline));
        boolean pageFilled = rows.size() > pageSize;
        List<SearchRow> page = pageFilled ? rows.subList(0, pageSize) : rows;
        // A next page past the offset ceiling cannot be requested, so advertising it would
        // offer a control whose only possible answer is a validation error.
        boolean hasMore = pageFilled && start + pageSize <= MAX_OFFSET;

        Enrichment enrichment = withSearchTimeout(() -> enrich(page, userId, beforeStatement));
        List<SearchHitResponse> items =
                page.stream().map(row -> toHit(row, enrichment)).toList();
        withSearchTimeout(() -> {
            repository.requireRemainingBudget(deadline);
            return null;
        });

        int spaceFilterCount;
        int pageFilterCount;
        switch (filters.scope()) {
            case SearchScope.Workspace ignored -> {
                spaceFilterCount = 0;
                pageFilterCount = 0;
            }
            case SearchScope.Locations locations -> {
                spaceFilterCount = locations.spaceIds().size();
                pageFilterCount = locations.pageIds().size();
            }
        }

        // DEBUG, not INFO: one line per request would be the hottest line in the service once
        // as-you-type search is in use. The query text can hold sensitive strings, so only
        // its shape is logged, at any level.
        log.debug(
                "Search queryLength={} hasPrefix={} titleOnly={} spaceFilterCount={} pageFilterCount={}"
                        + " hits={} hasMore={} tookMs={}",
                query.codePointCount(0, query.length()),
                prefix != null,
                filters.titleOnly(),
                spaceFilterCount,
                pageFilterCount,
                items.size(),
                hasMore,
                (System.nanoTime() - startedAt) / 1_000_000);
        return new SearchResponse(query, items, hasMore, start + items.size(), true);
    }

    private void requireEnabled() {
        if (!properties.isEnabled()) {
            // Masked as absent rather than advertised: a disabled instance should not
            // document that the endpoint exists.
            throw new ApiException(ErrorCode.NOT_FOUND);
        }
    }

    private String requireQuery(String raw, int minCodePoints) {
        String query = raw == null ? "" : raw.trim();
        int length = query.codePointCount(0, query.length());
        if (length < minCodePoints || length > properties.getMaxQueryLength()) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED,
                    "Query must be between " + minCodePoints + " and " + properties.getMaxQueryLength()
                            + " characters.");
        }
        return query;
    }

    private static int clamp(int value, int min, int max) {
        return Math.max(min, Math.min(value, max));
    }

    /**
     * Maps a Postgres statement timeout to the degraded-search answer.
     *
     * <p>The timeout is scoped to the surrounding transaction, so it bounds every statement
     * in the request, not just the ranking query: the recursive breadcrumb walk and the
     * space-name lookup can hit it too. A 500 would tell the caller nothing they can act on,
     * and the retry it invites would fail the same way.
     */
    private static <T> T withSearchTimeout(Supplier<T> query) {
        try {
            return query.get();
        } catch (QueryTimeoutException e) {
            throw new ApiException(ErrorCode.SEARCH_TIMEOUT);
        }
    }

    /**
     * Ancestors and space for one page of hits. A fixed number of queries regardless of
     * page size: the recursive chain carries its own document ids, the distinct space
     * anchors it found are loaded in one lookup, and the visibility check behind those
     * names is one membership read plus one space-membership read.
     */
    private Enrichment enrich(List<SearchRow> rows, UUID userId, Runnable beforeStatement) {
        if (rows.isEmpty()) {
            return new Enrichment(Map.of(), Map.of());
        }
        List<UUID> documentIds = rows.stream().map(SearchRow::documentId).toList();
        beforeStatement.run();
        List<BreadcrumbRow> chain = repository.findBreadcrumbs(documentIds, userId);

        Map<UUID, List<SearchBreadcrumbResponse>> breadcrumbs = new LinkedHashMap<>();
        for (UUID documentId : documentIds) {
            breadcrumbs.put(documentId, new ArrayList<>());
        }
        Map<UUID, UUID> spaceIds = new HashMap<>();
        for (BreadcrumbRow node : chain) {
            // Rows are ordered root-first, so the first link of a document is its root
            // page; only a root carries the space anchor.
            if (!spaceIds.containsKey(node.startId())) {
                spaceIds.put(node.startId(), node.spaceId());
            }
            if (node.depth() > 0) {
                breadcrumbs.get(node.startId()).add(new SearchBreadcrumbResponse(node.id(), node.title()));
            }
        }

        Set<UUID> distinctSpaceIds =
                spaceIds.values().stream().filter(Objects::nonNull).collect(Collectors.toSet());
        Map<UUID, String> spaceNames = visibleSpaceNames(userId, distinctSpaceIds, beforeStatement);
        Map<UUID, SearchSpaceResponse> spaces = new HashMap<>();
        spaceIds.forEach((documentId, spaceId) -> {
            String name = spaceId == null ? null : spaceNames.get(spaceId);
            if (spaceId != null && name != null) {
                spaces.put(documentId, new SearchSpaceResponse(spaceId, name));
            }
        });
        return new Enrichment(Map.copyOf(breadcrumbs), Map.copyOf(spaces));
    }

    /**
     * Names of the spaces among {@code spaceIds} this caller may see, keyed by id. A hit
     * can live in a Custom space the viewer is not a member of — shared with them page by
     * page — so the anchor cannot be named without the same visibility check the space
     * list applies: the name is what would tell them the space exists.
     */
    private Map<UUID, String> visibleSpaceNames(UUID userId, Set<UUID> spaceIds, Runnable beforeStatement) {
        if (spaceIds.isEmpty()) {
            return Map.of();
        }
        beforeStatement.run();
        List<Space> spaces = spaceRepository.findAllById(spaceIds);
        Set<UUID> visible = spaceAccessService.visibleSpaceIds(userId, spaces, beforeStatement);
        if (visible.isEmpty()) {
            return Map.of();
        }
        Map<UUID, String> names = new HashMap<>();
        for (Space space : spaces) {
            if (visible.contains(space.getId())) {
                names.put(space.getId(), space.getName());
            }
        }
        return names;
    }

    private static SearchHitResponse toHit(SearchRow row, Enrichment enrichment) {
        return new SearchHitResponse(
                row.documentId(),
                titleSegments(row),
                TextSegments.parse(row.snippet()),
                enrichment.breadcrumbs().getOrDefault(row.documentId(), List.of()),
                enrichment.spaces().get(row.documentId()),
                PageIconResponse.from(iconType(row.iconType()), row.iconValue(), row.iconColor()),
                row.updatedAt());
    }

    private static List<SearchTextSegmentResponse> titleSegments(SearchRow row) {
        if (row.titleHeadline() != null) {
            List<SearchTextSegmentResponse> segments = TextSegments.parse(row.titleHeadline());
            if (!segments.isEmpty()) {
                return segments;
            }
        }
        return TextSegments.plain(row.title());
    }

    private static PageIconType iconType(String raw) {
        // Stored as the enum name by the icon applier; a null column means no icon. Parse
        // like PageIconValidator.parseType so a legacy mixed-case row renders instead of
        // failing the whole result page, and an unknown value degrades to "no icon".
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            return PageIconType.valueOf(raw.strip().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private record Enrichment(
            Map<UUID, List<SearchBreadcrumbResponse>> breadcrumbs, Map<UUID, SearchSpaceResponse> spaces) {}
}
