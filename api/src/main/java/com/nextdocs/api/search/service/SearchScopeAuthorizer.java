package com.nextdocs.api.search.service;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.repository.DocumentRepository;
import com.nextdocs.api.document.service.PermissionService;
import com.nextdocs.api.search.dto.request.SearchScope;
import com.nextdocs.api.space.service.SpaceAccessService;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

/**
 * Authorizes location-scoped search filters using the same identity-only contract
 * as search itself. Denied, trashed, cross-workspace, and missing targets fail closed
 * as 404 to preserve existence privacy. Query count stays constant for any selection
 * within {@code SearchFilters.MAX_SCOPE_FILTERS}.
 */
@Component
@RequiredArgsConstructor
class SearchScopeAuthorizer {

    private final SpaceAccessService spaceAccessService;
    private final DocumentRepository documentRepository;
    private final PermissionService permissionService;

    void authorize(UUID userId, UUID workspaceId, SearchScope scope) {
        authorize(userId, workspaceId, scope, () -> {});
    }

    void authorize(UUID userId, UUID workspaceId, SearchScope scope, Runnable beforeStatement) {
        switch (scope) {
            case SearchScope.Workspace ignored -> {}
            case SearchScope.Locations locations -> {
                spaceAccessService.requireContentReadAll(userId, locations.spaceIds(), beforeStatement);
                authorizePages(userId, workspaceId, locations.pageIds(), beforeStatement);
            }
        }
    }

    private void authorizePages(UUID userId, UUID workspaceId, Set<UUID> pageIds, Runnable beforeStatement) {
        if (pageIds.isEmpty()) {
            return;
        }
        beforeStatement.run();
        List<Document> docs = documentRepository.findAllById(pageIds);
        if (docs.size() != pageIds.size()) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }
        for (Document doc : docs) {
            if (doc.getDeletedAt() != null
                    || doc.getWorkspace() == null
                    || !workspaceId.equals(doc.getWorkspace().getId())) {
                throw new ApiException(ErrorCode.NOT_FOUND);
            }
        }
        // Identity channel only: a share-link-only reader must not confirm a page
        // exists or probe a subtree search never returns link-only hits from.
        Map<UUID, DocumentAccessLevel> levels =
                permissionService.resolveIdentityAccessBatch(userId, pageIds, beforeStatement);
        if (levels.size() != pageIds.size()) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }
    }
}
