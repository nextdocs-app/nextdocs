package com.nextdocs.api.search.dto.request;

/**
 * Immutable, validated filter criteria passed as a single argument from service to
 * repository. Future facet fields (e.g. location scope, updatedAfter, createdBy) extend
 * this record without rippling through method signatures.
 */
public record SearchFilters(boolean titleOnly) {

    public static final SearchFilters DEFAULT = new SearchFilters(false);

    public static SearchFilters from(Boolean rawTitleOnly) {
        return new SearchFilters(Boolean.TRUE.equals(rawTitleOnly));
    }
}
