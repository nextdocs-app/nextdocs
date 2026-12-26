package com.nextdocs.api.document.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.nextdocs.api.document.dto.request.SharingSettingsUpdateRequest;
import com.nextdocs.api.document.dto.response.AccessExplainResponse;
import com.nextdocs.api.document.dto.response.CollaboratorResponse;
import com.nextdocs.api.document.dto.response.DocumentAccessResponse;
import com.nextdocs.api.document.dto.response.SharingSettingsResponse;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentGeneralAccessMode;
import com.nextdocs.api.document.entity.DocumentWorkspaceAccessMode;
import com.nextdocs.api.document.service.DocumentSharingService;
import com.nextdocs.api.document.service.DocumentSharingSettingsService;
import com.nextdocs.api.document.service.PermissionService;
import com.nextdocs.api.security.JwtTokenProvider;
import com.nextdocs.api.security.UserPrincipal;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.workspace.repository.WorkspaceMemberRepository;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(DocumentSharingController.class)
@Import({
    com.nextdocs.api.security.SecurityConfig.class,
    com.nextdocs.api.common.cache.CaffeineCacheStore.class,
    com.nextdocs.api.security.ratelimit.InMemoryRateLimiter.class
})
class DocumentSharingControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private DocumentSharingService sharingService;

    @MockitoBean
    private DocumentSharingSettingsService settingsService;

    @MockitoBean
    private PermissionService permissionService;

    @MockitoBean
    private JwtTokenProvider jwtTokenProvider;

    @MockitoBean
    private WorkspaceMemberRepository memberRepository;

    private UserPrincipal principal;
    private UUID userId;
    private UUID documentId;
    private UUID collaboratorUserId;

    @BeforeEach
    void setUp() {
        User user = User.builder()
                .email("owner@example.com")
                .displayName("Owner")
                .passwordHash("$2a$12$hash")
                .build();

        userId = UUID.randomUUID();
        user.setId(userId);
        principal = UserPrincipal.from(user);
        documentId = UUID.randomUUID();
        collaboratorUserId = UUID.randomUUID();
    }

    @Test
    void listCollaborators_success_returns200() throws Exception {
        List<CollaboratorResponse> response = List.of(new CollaboratorResponse(
                userId,
                "owner@example.com",
                "Owner",
                "/api/v1/users/" + userId + "/avatar?v=" + userId,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now()));

        when(sharingService.listCollaborators(userId, documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/collaborators", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].accessLevel").value("OWNER"));
    }

    @Test
    void explainAccess_success_returnsRawLevelsAndWinningChannel() throws Exception {
        when(permissionService.explainAccess(userId, documentId))
                .thenReturn(new AccessExplainResponse(documentId, "EDIT", "NO_ACCESS", "EDIT", "LINK", false, true));

        mockMvc.perform(get("/api/v1/documents/{id}/access/explain", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.effectiveLevel").value("EDIT"))
                .andExpect(jsonPath("$.data.identityLevel").value("NO_ACCESS"))
                .andExpect(jsonPath("$.data.linkLevel").value("EDIT"))
                .andExpect(jsonPath("$.data.channel").value("LINK"))
                .andExpect(jsonPath("$.data.denied").value(false))
                .andExpect(jsonPath("$.data.identityDenied").value(true));

        verify(permissionService).requireSharingAdminAccess(userId, documentId);
    }

    @Test
    void hasHiddenSharingSources_returnsTheFlag() throws Exception {
        when(sharingService.hasHiddenSharingSources(userId, documentId)).thenReturn(true);

        mockMvc.perform(get("/api/v1/documents/{id}/collaborators/hidden-sources", documentId)
                        .with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data").value(true));
    }

    @Test
    void myAccess_authenticated_returnsMyAccess() throws Exception {
        DocumentAccessResponse response = new DocumentAccessResponse(documentId, true, DocumentAccessLevel.OWNER, true);

        when(sharingService.getMyAccess(userId, documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/my-access", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.accessLevel").value("OWNER"))
                .andExpect(jsonPath("$.data.owner").value(true));

        verify(sharingService).getMyAccess(userId, documentId);
    }

    @Test
    void upsertCollaborator_success_returns201WithRecalculatedList() throws Exception {
        CollaboratorResponse saved = new CollaboratorResponse(
                collaboratorUserId, "alice@example.com", "Alice", null, DocumentAccessLevel.EDIT, OffsetDateTime.now());

        when(sharingService.upsertCollaborator(eq(userId), eq(documentId), any()))
                .thenReturn(saved);
        when(sharingService.listCollaborators(userId, documentId)).thenReturn(List.of(saved));

        mockMvc.perform(post("/api/v1/documents/{id}/collaborators", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "email": "alice@example.com",
                          "accessLevel": "EDIT"
                        }
                        """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].email").value("alice@example.com"));
    }

    @Test
    void upsertCollaborator_ownerPayload_success_returns201() throws Exception {
        CollaboratorResponse saved = new CollaboratorResponse(
                collaboratorUserId, "bob@example.com", "Bob", null, DocumentAccessLevel.OWNER, OffsetDateTime.now());

        when(sharingService.upsertCollaborator(eq(userId), eq(documentId), any()))
                .thenReturn(saved);
        when(sharingService.listCollaborators(userId, documentId)).thenReturn(List.of(saved));

        mockMvc.perform(post("/api/v1/documents/{id}/collaborators", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "email": "bob@example.com",
                          "accessLevel": "OWNER"
                        }
                        """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].email").value("bob@example.com"))
                .andExpect(jsonPath("$.data[0].accessLevel").value("OWNER"));
    }

    @Test
    void updateCollaboratorAccess_success_returnsTheList_butRejectsPut() throws Exception {
        doNothing()
                .when(sharingService)
                .updateCollaboratorAccess(eq(userId), eq(documentId), eq(collaboratorUserId), any());
        CollaboratorResponse updated = new CollaboratorResponse(
                collaboratorUserId, "alice@example.com", "Alice", null, DocumentAccessLevel.VIEW, OffsetDateTime.now());
        when(sharingService.listCollaborators(userId, documentId)).thenReturn(List.of(updated));

        mockMvc.perform(patch(
                                "/api/v1/documents/{id}/collaborators/{collaboratorUserId}",
                                documentId,
                                collaboratorUserId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "accessLevel": "VIEW"
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].accessLevel").value("VIEW"));

        // The body changes one field, so only the partial-update verb is mapped: a
        // broadened mapping would silently accept a full-replacement PUT as well.
        mockMvc.perform(put("/api/v1/documents/{id}/collaborators/{collaboratorUserId}", documentId, collaboratorUserId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "accessLevel": "VIEW"
                        }
                        """))
                .andExpect(status().isMethodNotAllowed());
    }

    @Test
    void removeCollaborator_success_returns200WithRecalculatedList() throws Exception {
        doNothing().when(sharingService).removeCollaborator(userId, documentId, collaboratorUserId);
        CollaboratorResponse inherited = new CollaboratorResponse(
                collaboratorUserId,
                "alice@example.com",
                "Alice",
                null,
                DocumentAccessLevel.VIEW,
                OffsetDateTime.now(),
                true,
                UUID.randomUUID(),
                "Parent Wiki",
                DocumentAccessLevel.VIEW);
        when(sharingService.listCollaborators(userId, documentId)).thenReturn(List.of(inherited));

        mockMvc.perform(delete(
                                "/api/v1/documents/{id}/collaborators/{collaboratorUserId}",
                                documentId,
                                collaboratorUserId)
                        .with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].inherited").value(true))
                .andExpect(jsonPath("$.data[0].inheritedFromTitle").value("Parent Wiki"));
    }

    @Test
    void leaveSharedDocument_success_returns204() throws Exception {
        doNothing().when(sharingService).leaveSharedDocument(userId, documentId);

        mockMvc.perform(delete("/api/v1/documents/{id}/collaborators/me", documentId)
                        .with(user(principal)))
                .andExpect(status().isNoContent());
    }

    @Test
    void getSharingSettings_success_returns200() throws Exception {
        SharingSettingsResponse response =
                new SharingSettingsResponse(DocumentGeneralAccessMode.RESTRICTED, DocumentAccessLevel.VIEW, false);

        when(settingsService.getSharingSettings(userId, documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/sharing", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.generalAccessMode").value("RESTRICTED"));
    }

    @Test
    void getSharingSettings_serializesInheritedProjectionFields() throws Exception {
        OffsetDateTime expiry = OffsetDateTime.now().plusDays(3).withNano(0);
        SharingSettingsResponse response = new SharingSettingsResponse(
                DocumentGeneralAccessMode.ANYONE_WITH_LINK,
                DocumentAccessLevel.EDIT,
                true,
                false,
                UUID.randomUUID(),
                "Parent Wiki",
                false,
                null,
                DocumentWorkspaceAccessMode.WORKSPACE_MEMBERS,
                DocumentAccessLevel.VIEW,
                false,
                false,
                null,
                null,
                null,
                DocumentAccessLevel.COMMENT,
                expiry,
                DocumentAccessLevel.EDIT);

        when(settingsService.getSharingSettings(userId, documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/sharing", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.inheritedLinkAccessLevel").value("COMMENT"))
                .andExpect(jsonPath("$.data.inheritedLinkExpiresAt").exists())
                .andExpect(jsonPath("$.data.workspaceInheritedAccessLevel").value("EDIT"));
    }

    @Test
    void updateSharingSettings_success_returns200() throws Exception {
        SharingSettingsResponse response =
                new SharingSettingsResponse(DocumentGeneralAccessMode.ANYONE_WITH_LINK, DocumentAccessLevel.EDIT, true);

        when(settingsService.updateSharingSettings(eq(userId), eq(documentId), any()))
                .thenReturn(response);

        mockMvc.perform(patch("/api/v1/documents/{id}/sharing", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "generalAccessMode": "ANYONE_WITH_LINK",
                          "linkAccessLevel": "EDIT"
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.linkAccessLevel").value("EDIT"));
    }

    @Test
    void updateSharingSettings_workspaceOnlyPatchDoesNotRequireGeneralAccessFields() throws Exception {
        when(settingsService.updateSharingSettings(eq(userId), eq(documentId), any()))
                .thenReturn(new SharingSettingsResponse(
                        DocumentGeneralAccessMode.RESTRICTED, DocumentAccessLevel.VIEW, false));

        mockMvc.perform(patch("/api/v1/documents/{id}/sharing", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "workspaceAccessMode": "WORKSPACE_MEMBERS",
                          "workspaceAccessLevel": "VIEW"
                        }
                        """))
                .andExpect(status().isOk());

        ArgumentCaptor<SharingSettingsUpdateRequest> captor =
                ArgumentCaptor.forClass(SharingSettingsUpdateRequest.class);
        verify(settingsService).updateSharingSettings(eq(userId), eq(documentId), captor.capture());
        assertThat(captor.getValue().workspaceAccessMode()).isEqualTo(DocumentWorkspaceAccessMode.WORKSPACE_MEMBERS);
        assertThat(captor.getValue().workspaceAccessLevel()).isEqualTo(DocumentAccessLevel.VIEW);
    }

    @Test
    void updateSharingSettings_anyoneWithLink_withoutLinkAccessLevel_returns400() throws Exception {
        mockMvc.perform(patch("/api/v1/documents/{id}/sharing", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                                                                                {
                                                                                                        "generalAccessMode": "ANYONE_WITH_LINK"
                                                                                                }
                                                                                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.message")
                        .value(org.hamcrest.Matchers.containsString(
                                "linkAccessLevel is required when generalAccessMode is ANYONE_WITH_LINK.")));

        verifyNoInteractions(sharingService, settingsService);
    }

    @Test
    void updateSharingSettings_restricted_withLinkAccessLevel_returns400() throws Exception {
        mockMvc.perform(patch("/api/v1/documents/{id}/sharing", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                                                                                {
                                                                                                        "generalAccessMode": "RESTRICTED",
                                                                                                        "linkAccessLevel": "VIEW"
                                                                                                }
                                                                                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.message")
                        .value(org.hamcrest.Matchers.containsString(
                                "linkAccessLevel must be omitted unless generalAccessMode is ANYONE_WITH_LINK.")));

        verifyNoInteractions(sharingService, settingsService);
    }

    @Test
    void updateSharingSettings_anyoneWithLink_withBlockedTrue_returns400() throws Exception {
        mockMvc.perform(patch("/api/v1/documents/{id}/sharing", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                                                                                {
                                                                                                        "generalAccessMode": "ANYONE_WITH_LINK",
                                                                                                        "linkAccessLevel": "VIEW",
                                                                                                        "linkInheritBlocked": true
                                                                                                }
                                                                                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(
                        jsonPath("$.message")
                                .value(
                                        org.hamcrest.Matchers.containsString(
                                                "linkInheritBlocked must be omitted or false when generalAccessMode is ANYONE_WITH_LINK.")));

        verifyNoInteractions(sharingService, settingsService);
    }

    @Test
    void accessCheck_success_returns200() throws Exception {
        DocumentAccessResponse response = new DocumentAccessResponse(documentId, true, DocumentAccessLevel.EDIT, false);

        when(sharingService.accessCheck(userId, documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/access-check", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.allowed").value(true))
                .andExpect(jsonPath("$.data.accessLevel").value("EDIT"));
    }

    @Test
    void accessCheck_withoutAuthentication_returnsPublicAccess() throws Exception {
        DocumentAccessResponse response = new DocumentAccessResponse(documentId, true, DocumentAccessLevel.VIEW, false);

        when(sharingService.accessCheckPublic(documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/access-check", documentId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.allowed").value(true))
                .andExpect(jsonPath("$.data.accessLevel").value("VIEW"));
    }

    @Test
    void myAccess_withoutAuthentication_returnsPublicAccess() throws Exception {
        DocumentAccessResponse response = new DocumentAccessResponse(documentId, true, DocumentAccessLevel.EDIT, false);

        when(sharingService.accessCheckPublic(documentId)).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/my-access", documentId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.accessLevel").value("EDIT"));
    }

    @Test
    void accessCheck_withStaleBearerToken_returns401InsteadOfPublicAccess() throws Exception {
        mockMvc.perform(get("/api/v1/documents/{id}/access-check", documentId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer expired-token"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.success").value(false));

        verifyNoInteractions(sharingService);
    }

    @Test
    void myAccess_withStaleBearerToken_returns401InsteadOfPublicAccess() throws Exception {
        mockMvc.perform(get("/api/v1/documents/{id}/my-access", documentId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer expired-token"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.success").value(false));

        verifyNoInteractions(sharingService);
    }

    @Test
    void accessCheck_withLowercaseBearerScheme_returns401InsteadOfPublicAccess() throws Exception {
        // RFC 7235: the scheme name is case-insensitive, so "bearer" is the same
        // stale credential and must not fall through to the share-link level.
        mockMvc.perform(get("/api/v1/documents/{id}/access-check", documentId)
                        .header(HttpHeaders.AUTHORIZATION, "bearer expired-token"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.success").value(false));

        verifyNoInteractions(sharingService);
    }

    @Test
    void myAccess_withLowercaseBearerScheme_returns401InsteadOfPublicAccess() throws Exception {
        mockMvc.perform(get("/api/v1/documents/{id}/my-access", documentId)
                        .header(HttpHeaders.AUTHORIZATION, "bEaReR expired-token"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.success").value(false));

        verifyNoInteractions(sharingService);
    }

    @Test
    void endpoints_withoutAuthentication_return401() throws Exception {
        mockMvc.perform(get("/api/v1/documents/{id}/collaborators", documentId)).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/v1/documents/{id}/sharing", documentId)).andExpect(status().isUnauthorized());
    }
}
