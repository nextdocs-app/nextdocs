package com.nextdocs.api.search.dto.request;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Immutable, validated filter criteria passed as a single argument from service to
 * repository. Future facet fields (e.g. updatedAfter, createdBy) extend this record
 * without rippling through method signatures.
 */
public record SearchFilters(boolean titleOnly, SearchScope scope) {

    public static final int MAX_SCOPE_FILTERS = 20;

    public static final SearchFilters DEFAULT = new SearchFilters(false, SearchScope.Workspace.INSTANCE);

    public SearchFilters {
        scope = scope == null ? SearchScope.Workspace.INSTANCE : scope;
    }

    /**
     * Parses raw HTTP parameters, deduplicates IDs, and enforces bounds before any
     * database lookup so validation errors cannot confirm resource existence.
     */
    public static SearchFilters from(Boolean rawTitleOnly, List<String> rawSpaceIds, List<String> rawPageIds) {
        boolean titleOnly = Boolean.TRUE.equals(rawTitleOnly);
        Set<UUID> spaceIds = parseUuidSet(rawSpaceIds, "spaceId");
        Set<UUID> pageIds = parseUuidSet(rawPageIds, "pageId");

        // Enforce cap across the combined selection before hitting the DB.
        if (spaceIds.size() + pageIds.size() > MAX_SCOPE_FILTERS) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED,
                    "At most " + MAX_SCOPE_FILTERS + " space and page filters may be selected.");
        }

        SearchScope scope = (spaceIds.isEmpty() && pageIds.isEmpty())
                ? SearchScope.Workspace.INSTANCE
                : new SearchScope.Locations(spaceIds, pageIds);
        return new SearchFilters(titleOnly, scope);
    }

    private static Set<UUID> parseUuidSet(List<String> rawValues, String paramName) {
        if (rawValues == null || rawValues.isEmpty()) {
            return Set.of();
        }
        Set<UUID> ids = new LinkedHashSet<>();
        for (String raw : rawValues) {
            if (raw == null || raw.isBlank()) {
                continue;
            }
            try {
                ids.add(UUID.fromString(raw.trim()));
            } catch (IllegalArgumentException ex) {
                throw new ApiException(ErrorCode.VALIDATION_FAILED, paramName + " must be a valid UUID.");
            }
        }
        return ids;
    }
}
