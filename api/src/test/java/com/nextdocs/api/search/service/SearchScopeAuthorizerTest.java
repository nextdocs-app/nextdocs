package com.nextdocs.api.search.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.repository.DocumentRepository;
import com.nextdocs.api.document.service.PermissionService;
import com.nextdocs.api.search.dto.request.SearchScope;
import com.nextdocs.api.space.service.SpaceAccessService;
import com.nextdocs.api.workspace.entity.Workspace;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class SearchScopeAuthorizerTest {

    @Mock
    private SpaceAccessService spaceAccessService;

    @Mock
    private DocumentRepository documentRepository;

    @Mock
    private PermissionService permissionService;

    @InjectMocks
    private SearchScopeAuthorizer authorizer;

    @Test
    void workspaceScopeIsANoOp() {
        authorizer.authorize(UUID.randomUUID(), UUID.randomUUID(), SearchScope.Workspace.INSTANCE);

        verifyNoInteractions(spaceAccessService, documentRepository, permissionService);
    }

    @Test
    void locationsBatchSpaceAndPageChecks() {
        UUID userId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        Set<UUID> spaceIds = Set.of(UUID.randomUUID(), UUID.randomUUID());
        UUID p1 = UUID.randomUUID();
        UUID p2 = UUID.randomUUID();
        Set<UUID> pageIds = Set.of(p1, p2);

        when(documentRepository.findAllById(pageIds))
                .thenReturn(List.of(document(p1, workspaceId, null), document(p2, workspaceId, null)));
        when(permissionService.resolveIdentityAccessBatch(userId, pageIds))
                .thenReturn(Map.of(p1, DocumentAccessLevel.VIEW, p2, DocumentAccessLevel.OWNER));

        authorizer.authorize(userId, workspaceId, new SearchScope.Locations(spaceIds, pageIds));

        verify(spaceAccessService).requireContentReadAll(userId, spaceIds);
        verify(documentRepository).findAllById(pageIds);
        verify(permissionService).resolveIdentityAccessBatch(userId, pageIds);
    }

    @Test
    void spacesOnlyDoesNotQueryDocuments() {
        UUID userId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        Set<UUID> spaceIds = Set.of(UUID.randomUUID());

        authorizer.authorize(userId, workspaceId, new SearchScope.Locations(spaceIds, Set.of()));

        verify(spaceAccessService).requireContentReadAll(userId, spaceIds);
        verifyNoInteractions(documentRepository, permissionService);
    }

    @Test
    void propagatesSpaceGateNotFound() {
        UUID userId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        Set<UUID> spaceIds = Set.of(UUID.randomUUID());
        org.mockito.Mockito.doThrow(new ApiException(ErrorCode.NOT_FOUND))
                .when(spaceAccessService)
                .requireContentReadAll(userId, spaceIds);

        assertNotFound(() -> authorizer.authorize(userId, workspaceId, new SearchScope.Locations(spaceIds, Set.of())));
    }

    @Test
    void failsClosedWhenAnyPageIsMissingTrashedOrCrossWorkspace() {
        UUID userId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID otherWorkspaceId = UUID.randomUUID();
        UUID good = UUID.randomUUID();
        UUID bad = UUID.randomUUID();
        Set<UUID> pageIds = Set.of(good, bad);

        // Missing: one row returned for two requested ids.
        when(documentRepository.findAllById(pageIds)).thenReturn(List.of(document(good, workspaceId, null)));
        assertNotFound(() -> authorizer.authorize(userId, workspaceId, new SearchScope.Locations(Set.of(), pageIds)));

        // Trashed.
        when(documentRepository.findAllById(pageIds))
                .thenReturn(
                        List.of(document(good, workspaceId, null), document(bad, workspaceId, OffsetDateTime.now())));
        assertNotFound(() -> authorizer.authorize(userId, workspaceId, new SearchScope.Locations(Set.of(), pageIds)));

        // Cross-workspace.
        when(documentRepository.findAllById(pageIds))
                .thenReturn(List.of(document(good, workspaceId, null), document(bad, otherWorkspaceId, null)));
        assertNotFound(() -> authorizer.authorize(userId, workspaceId, new SearchScope.Locations(Set.of(), pageIds)));

        // No workspace reference at all.
        when(documentRepository.findAllById(pageIds))
                .thenReturn(List.of(
                        document(good, workspaceId, null),
                        Document.builder().id(bad).build()));
        assertNotFound(() -> authorizer.authorize(userId, workspaceId, new SearchScope.Locations(Set.of(), pageIds)));

        verify(permissionService, never())
                .resolveIdentityAccessBatch(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());
    }

    @Test
    void failsClosedWhenAnyPageLacksIdentityReadAccess() {
        UUID userId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID allowed = UUID.randomUUID();
        UUID deniedOrLinkOnly = UUID.randomUUID();
        Set<UUID> pageIds = Set.of(allowed, deniedOrLinkOnly);

        when(documentRepository.findAllById(pageIds))
                .thenReturn(
                        List.of(document(allowed, workspaceId, null), document(deniedOrLinkOnly, workspaceId, null)));
        // resolveIdentityAccessBatch omits NO_ACCESS and non-read levels, and link-only
        // access never enters the identity channel, so one id is absent.
        when(permissionService.resolveIdentityAccessBatch(userId, pageIds))
                .thenReturn(Map.of(allowed, DocumentAccessLevel.VIEW));

        assertNotFound(() -> authorizer.authorize(userId, workspaceId, new SearchScope.Locations(Set.of(), pageIds)));
    }

    @Test
    void passesWhenEveryPageHasIdentityReadAccess() {
        UUID userId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID pageId = UUID.randomUUID();

        when(documentRepository.findAllById(Set.of(pageId))).thenReturn(List.of(document(pageId, workspaceId, null)));
        when(permissionService.resolveIdentityAccessBatch(userId, Set.of(pageId)))
                .thenReturn(Map.of(pageId, DocumentAccessLevel.COMMENT));

        assertThatCode(() ->
                        authorizer.authorize(userId, workspaceId, new SearchScope.Locations(Set.of(), Set.of(pageId))))
                .doesNotThrowAnyException();
    }

    private static void assertNotFound(org.assertj.core.api.ThrowableAssert.ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).getErrorCode()).isEqualTo(ErrorCode.NOT_FOUND));
    }

    private static Document document(UUID id, UUID workspaceId, OffsetDateTime deletedAt) {
        Workspace workspace = Workspace.builder().id(workspaceId).name("ws").build();
        return Document.builder()
                .id(id)
                .workspace(workspace)
                .deletedAt(deletedAt)
                .build();
    }
}
