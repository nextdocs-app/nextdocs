package com.nextdocs.api.search.dto.request;

import java.util.Set;
import java.util.UUID;

/**
 * Location boundary for a search request. Sealed so adding a new scope causes the
 * compiler to flag authorization, SQL generation, and logging sites.
 */
public sealed interface SearchScope {

    record Workspace() implements SearchScope {
        public static final Workspace INSTANCE = new Workspace();
    }

    /**
     * Union (OR) of selected spaces (their roots and active descendants) and/or page
     * subtrees (each page itself and its active descendants). At least one set is non-empty.
     */
    record Locations(Set<UUID> spaceIds, Set<UUID> pageIds) implements SearchScope {
        public Locations {
            spaceIds = spaceIds == null ? Set.of() : Set.copyOf(spaceIds);
            pageIds = pageIds == null ? Set.of() : Set.copyOf(pageIds);
            if (spaceIds.isEmpty() && pageIds.isEmpty()) {
                throw new IllegalArgumentException("Locations scope requires at least one spaceId or pageId.");
            }
        }
    }
}
