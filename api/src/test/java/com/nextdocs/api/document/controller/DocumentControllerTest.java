package com.nextdocs.api.document.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.document.dto.request.DocumentCreateRequest;
import com.nextdocs.api.document.dto.request.DocumentMoveRequest;
import com.nextdocs.api.document.dto.request.DocumentUpdateRequest;
import com.nextdocs.api.document.dto.response.DocumentBreadcrumbResponse;
import com.nextdocs.api.document.dto.response.DocumentCoverResponse;
import com.nextdocs.api.document.dto.response.DocumentIconResponse;
import com.nextdocs.api.document.dto.response.DocumentResponse;
import com.nextdocs.api.document.dto.response.DocumentViewerResponse;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentPageWidth;
import com.nextdocs.api.document.service.DocumentService;
import com.nextdocs.api.document.service.DocumentTreeService;
import com.nextdocs.api.document.service.DocumentViewService;
import com.nextdocs.api.pageicon.dto.response.PageIconResponse;
import com.nextdocs.api.security.JwtTokenProvider;
import com.nextdocs.api.security.UserPrincipal;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.workspace.dto.response.WorkspaceBrandingResponse;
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
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(DocumentController.class)
@Import({
    com.nextdocs.api.security.SecurityConfig.class,
    com.nextdocs.api.common.cache.CaffeineCacheStore.class,
    com.nextdocs.api.security.ratelimit.InMemoryRateLimiter.class
})
class DocumentControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private DocumentService documentService;

    @MockitoBean
    private DocumentTreeService documentTreeService;

    @MockitoBean
    private DocumentViewService documentViewService;

    @MockitoBean
    private JwtTokenProvider jwtTokenProvider;

    @MockitoBean
    private WorkspaceMemberRepository memberRepository;

    private UserPrincipal principal;
    private UUID userId;
    private UUID documentId;

    @BeforeEach
    void setUp() {
        User user = User.builder()
                .email("alice@example.com")
                .displayName("Alice")
                .passwordHash("$2a$12$hash")
                .build();

        userId = UUID.randomUUID();
        user.setId(userId);
        principal = UserPrincipal.from(user);
        documentId = UUID.randomUUID();
    }

    @Test
    void create_success_returns201() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "My Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        when(documentService.create(eq(userId), any()))
                .thenReturn(new DocumentService.CreateDocumentResult(response, true));

        mockMvc.perform(post("/api/v1/documents")
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "My Doc",
                          "yjsState": "AQID"
                        }
                        """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.id").value(documentId.toString()))
                .andExpect(jsonPath("$.message").value("Document created."));
    }

    @Test
    void create_existingClientDocument_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "My Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        when(documentService.create(eq(userId), any()))
                .thenReturn(new DocumentService.CreateDocumentResult(response, false));

        mockMvc.perform(post("/api/v1/documents")
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "id": "%s",
                          "title": "My Doc",
                          "yjsState": "AQID"
                        }
                        """.formatted(documentId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.id").value(documentId.toString()))
                .andExpect(jsonPath("$.message").value("Document already exists."));
    }

    @Test
    void list_default_success_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "My Doc",
                null,
                "a0",
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        Page<DocumentResponse> page = new PageImpl<>(List.of(response), PageRequest.of(0, 20), 1);
        when(documentService.list(eq(userId), eq(null), eq("all"), eq(null), eq(null), any()))
                .thenReturn(page);

        mockMvc.perform(get("/api/v1/documents").with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content[0].id").value(documentId.toString()))
                .andExpect(jsonPath("$.data.content[0].hasChildren").value(false))
                .andExpect(jsonPath("$.data.content[0].accessLevel").value("OWNER"));
    }

    @Test
    void list_rootPrivate_success_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Root Private",
                null,
                "a0",
                true,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        Page<DocumentResponse> page = new PageImpl<>(List.of(response), PageRequest.of(0, 50), 1);
        when(documentService.list(eq(userId), eq("root"), eq("private"), eq(null), eq(null), any()))
                .thenReturn(page);

        mockMvc.perform(get("/api/v1/documents")
                        .param("parentId", "root")
                        .param("scope", "private")
                        .with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content[0].id").value(documentId.toString()))
                .andExpect(jsonPath("$.data.content[0].hasChildren").value(true))
                .andExpect(jsonPath("$.data.content[0].hasCollaborators").value(false));
    }

    @Test
    void list_rootShared_success_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Root Shared",
                null,
                "a0",
                false,
                true,
                DocumentAccessLevel.EDIT,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        Page<DocumentResponse> page = new PageImpl<>(List.of(response), PageRequest.of(0, 50), 1);
        when(documentService.list(eq(userId), eq("root"), eq("shared"), eq(null), eq(null), any()))
                .thenReturn(page);

        mockMvc.perform(get("/api/v1/documents")
                        .param("parentId", "root")
                        .param("scope", "shared")
                        .with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content[0].id").value(documentId.toString()))
                .andExpect(jsonPath("$.data.content[0].hasCollaborators").value(true))
                .andExpect(jsonPath("$.data.content[0].accessLevel").value("EDIT"));
    }

    @Test
    void list_children_success_returns200() throws Exception {
        UUID parentId = UUID.randomUUID();
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Child Doc",
                parentId,
                "a0",
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        Page<DocumentResponse> page = new PageImpl<>(List.of(response), PageRequest.of(0, 50), 1);
        when(documentService.list(eq(userId), eq(parentId.toString()), eq("all"), eq(null), eq(null), any()))
                .thenReturn(page);

        mockMvc.perform(get("/api/v1/documents")
                        .param("parentId", parentId.toString())
                        .with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content[0].parentId").value(parentId.toString()));
    }

    @Test
    void list_trashed_success_returns200() throws Exception {
        OffsetDateTime deleted = OffsetDateTime.parse("2025-01-01T00:00:00Z");
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Trashed",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                deleted,
                deleted.plusDays(30),
                null,
                null);

        Page<DocumentResponse> page = new PageImpl<>(List.of(response), PageRequest.of(0, 20), 1);
        when(documentService.list(eq(userId), eq(null), eq("all"), eq(true), eq(null), any()))
                .thenReturn(page);

        mockMvc.perform(get("/api/v1/documents").param("trashed", "true").with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content[0].deletedAt").exists());
    }

    @Test
    void get_success_returns200() throws Exception {
        when(documentService.get(eq(userId), eq(documentId), eq(false))).thenReturn(documentResponse(null));

        mockMvc.perform(get("/api/v1/documents/{id}", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.id").value(documentId.toString()));
    }

    @Test
    void get_notFound_returns404() throws Exception {
        when(documentService.get(eq(userId), eq(documentId), eq(false)))
                .thenThrow(new ApiException(ErrorCode.NOT_FOUND));

        mockMvc.perform(get("/api/v1/documents/{id}", documentId).with(user(principal)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.success").value(false));
    }

    @Test
    void recordView_activeDocument_recordsVisitAndReturns204() throws Exception {
        when(documentService.get(eq(userId), eq(documentId), eq(true))).thenReturn(documentResponse(null));

        mockMvc.perform(post("/api/v1/documents/{id}/view", documentId).with(user(principal)))
                .andExpect(status().isNoContent());

        verify(documentViewService).recordView(documentId, userId);
    }

    @Test
    void recordView_trashedDocument_skipsWriteAndReturns204() throws Exception {
        when(documentService.get(eq(userId), eq(documentId), eq(true)))
                .thenReturn(documentResponse(OffsetDateTime.now()));

        mockMvc.perform(post("/api/v1/documents/{id}/view", documentId).with(user(principal)))
                .andExpect(status().isNoContent());

        verify(documentViewService, never()).recordView(any(), any());
    }

    @Test
    void recordView_unreadableDocument_returns404() throws Exception {
        when(documentService.get(eq(userId), eq(documentId), eq(true)))
                .thenThrow(new ApiException(ErrorCode.NOT_FOUND));

        mockMvc.perform(post("/api/v1/documents/{id}/view", documentId).with(user(principal)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.success").value(false));

        verify(documentViewService, never()).recordView(any(), any());
    }

    @Test
    void viewers_returnsHistoryForAnyReader() throws Exception {
        OffsetDateTime viewedAt = OffsetDateTime.now();
        when(documentViewService.viewers(userId, documentId))
                .thenReturn(List.of(new DocumentViewerResponse(userId, "Alice", null, viewedAt)));

        mockMvc.perform(get("/api/v1/documents/{id}/viewers", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].userId").value(userId.toString()))
                .andExpect(jsonPath("$.data[0].displayName").value("Alice"))
                // View history names people without exposing their contact details.
                .andExpect(jsonPath("$.data[0].email").doesNotExist());
    }

    @Test
    void viewers_unreadableDocument_returns404() throws Exception {
        when(documentViewService.viewers(userId, documentId)).thenThrow(new ApiException(ErrorCode.NOT_FOUND));

        mockMvc.perform(get("/api/v1/documents/{id}/viewers", documentId).with(user(principal)))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.success").value(false));
    }

    private DocumentResponse documentResponse(OffsetDateTime deletedAt) {
        return DocumentResponse.withoutBranding(
                documentId,
                "My Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                deletedAt,
                null,
                null,
                null);
    }

    @Test
    void update_success_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Updated",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        when(documentService.update(eq(userId), eq(documentId), any())).thenReturn(response);

        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "Updated"
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.title").value("Updated"));
    }

    @Test
    void update_iconAndCover_deserializesAndReturnsThem() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                new DocumentIconResponse("emoji", "📝"),
                new DocumentCoverResponse("link", "https://example.com/c.png", 0.5));

        when(documentService.update(eq(userId), eq(documentId), any())).thenReturn(response);

        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "icon": {"type": "EMOJI", "value": "📝"},
                          "cover": {"type": "LINK", "value": "https://example.com/c.png", "position": 0.5}
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.icon.type").value("emoji"))
                .andExpect(jsonPath("$.data.icon.value").value("📝"))
                .andExpect(jsonPath("$.data.cover.type").value("link"))
                .andExpect(jsonPath("$.data.cover.position").value(0.5));

        ArgumentCaptor<DocumentUpdateRequest> captor = ArgumentCaptor.forClass(DocumentUpdateRequest.class);
        verify(documentService).update(eq(userId), eq(documentId), captor.capture());
        assertEquals("EMOJI", captor.getValue().icon().type());
        assertEquals("📝", captor.getValue().icon().value());
        assertEquals("LINK", captor.getValue().cover().type());
        assertEquals(0.5, captor.getValue().cover().position());
    }

    @Test
    void update_titleLongerThanTheColumn_returns400() throws Exception {

        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"" + "t".repeat(256) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false));

        verify(documentService, never()).update(eq(userId), eq(documentId), any());
    }

    @Test
    void delete_success_returns204() throws Exception {
        doNothing().when(documentService).delete(userId, documentId, false);

        mockMvc.perform(delete("/api/v1/documents/{id}", documentId).with(user(principal)))
                .andExpect(status().isNoContent());
    }

    @Test
    void restore_success_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Restored",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        when(documentService.restore(eq(userId), eq(documentId))).thenReturn(response);

        mockMvc.perform(post("/api/v1/documents/{id}/restore", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.title").value("Restored"));
    }

    @Test
    void move_success_returns200() throws Exception {
        DocumentResponse moved = DocumentResponse.withoutBranding(
                documentId,
                "Moved",
                null,
                "a1",
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        when(documentTreeService.move(eq(userId), eq(documentId), any(DocumentMoveRequest.class)))
                .thenReturn(moved);

        mockMvc.perform(post("/api/v1/documents/{id}/move", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "newParentId": null,
                          "prevSiblingId": null,
                          "nextSiblingId": null
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.id").value(documentId.toString()))
                .andExpect(jsonPath("$.data.orderKey").value("a1"));
    }

    @Test
    void create_pageWidth_deserializesAndReturnsIt() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Wide Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                DocumentPageWidth.WIDE);

        when(documentService.create(eq(userId), any()))
                .thenReturn(new DocumentService.CreateDocumentResult(response, true));

        mockMvc.perform(post("/api/v1/documents")
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "Wide Doc",
                          "pageWidth": "WIDE"
                        }
                        """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.pageWidth").value("WIDE"));

        ArgumentCaptor<DocumentCreateRequest> captor = ArgumentCaptor.forClass(DocumentCreateRequest.class);
        verify(documentService).create(eq(userId), captor.capture());
        assertEquals(DocumentPageWidth.WIDE, captor.getValue().pageWidth());
    }

    @Test
    void update_pageWidth_deserializesAndReturnsIt() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.OWNER,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                DocumentPageWidth.WIDE);

        when(documentService.update(eq(userId), eq(documentId), any())).thenReturn(response);

        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "pageWidth": "WIDE"
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.pageWidth").value("WIDE"));

        ArgumentCaptor<DocumentUpdateRequest> captor = ArgumentCaptor.forClass(DocumentUpdateRequest.class);
        verify(documentService).update(eq(userId), eq(documentId), captor.capture());
        assertEquals(DocumentPageWidth.WIDE, captor.getValue().pageWidth());
    }

    @Test
    void update_invalidPageWidth_returns400() throws Exception {
        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .with(user(principal))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "pageWidth": "GIANT"
                        }
                        """))
                .andExpect(status().isBadRequest());
    }

    @Test
    void updatePublic_pageWidth_deserializesAndReturnsIt() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Doc",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.EDIT,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null,
                null,
                null,
                null,
                DocumentPageWidth.FULL);

        when(documentService.updatePublic(eq(documentId), any())).thenReturn(response);

        mockMvc.perform(patch("/api/v1/documents/{id}/public", documentId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "pageWidth": "FULL"
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.pageWidth").value("FULL"));

        ArgumentCaptor<DocumentUpdateRequest> captor = ArgumentCaptor.forClass(DocumentUpdateRequest.class);
        verify(documentService).updatePublic(eq(documentId), captor.capture());
        assertEquals(DocumentPageWidth.FULL, captor.getValue().pageWidth());
    }

    @Test
    void getBreadcrumbs_success_returns200() throws Exception {
        UUID rootId = UUID.randomUUID();
        DocumentBreadcrumbResponse root = new DocumentBreadcrumbResponse(rootId, "Root Page", null, null);
        DocumentBreadcrumbResponse child = new DocumentBreadcrumbResponse(documentId, "Child Page", null, rootId);

        when(documentService.getBreadcrumbs(eq(userId), eq(documentId))).thenReturn(List.of(root, child));

        mockMvc.perform(get("/api/v1/documents/{id}/path", documentId).with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].id").value(rootId.toString()))
                .andExpect(jsonPath("$.data[0].title").value("Root Page"))
                .andExpect(jsonPath("$.data[1].id").value(documentId.toString()))
                .andExpect(jsonPath("$.data[1].title").value("Child Page"));
    }

    @Test
    void getPublic_success_includesWorkspaceBranding() throws Exception {
        WorkspaceBrandingResponse branding = new WorkspaceBrandingResponse("Acme", new PageIconResponse("emoji", "🐧"));
        DocumentResponse response = new DocumentResponse(
                documentId,
                "Public Doc",
                null,
                null,
                null,
                null,
                false,
                false,
                DocumentAccessLevel.VIEW,
                null,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null,
                DocumentPageWidth.DEFAULT,
                branding);

        when(documentService.getPublic(eq(documentId))).thenReturn(response);

        mockMvc.perform(get("/api/v1/documents/{id}/public", documentId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.workspace.name").value("Acme"))
                .andExpect(jsonPath("$.data.workspace.icon.type").value("emoji"))
                .andExpect(jsonPath("$.data.workspace.icon.value").value("🐧"));
    }

    @Test
    void getPublicBreadcrumbs_success_returns200() throws Exception {
        DocumentBreadcrumbResponse item = new DocumentBreadcrumbResponse(documentId, "Public Doc", null, null);

        when(documentService.getPublicBreadcrumbs(eq(documentId))).thenReturn(List.of(item));

        mockMvc.perform(get("/api/v1/documents/{id}/public/path", documentId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data[0].id").value(documentId.toString()))
                .andExpect(jsonPath("$.data[0].title").value("Public Doc"));
    }

    @Test
    void listPublicChildren_success_returns200() throws Exception {
        DocumentResponse child = DocumentResponse.withoutBranding(
                UUID.randomUUID(),
                "Public Child",
                documentId,
                "a0",
                false,
                false,
                DocumentAccessLevel.VIEW,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);
        Page<DocumentResponse> page = new PageImpl<>(List.of(child));

        when(documentService.listPublicChildren(eq(documentId), any())).thenReturn(page);

        mockMvc.perform(get("/api/v1/documents/{id}/public/children", documentId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.content[0].title").value("Public Child"));
    }

    @Test
    void updatePublic_success_returns200() throws Exception {
        DocumentResponse response = DocumentResponse.withoutBranding(
                documentId,
                "Guest edit",
                null,
                null,
                false,
                false,
                DocumentAccessLevel.EDIT,
                OffsetDateTime.now(),
                OffsetDateTime.now(),
                null,
                null,
                null,
                null);

        when(documentService.updatePublic(eq(documentId), any())).thenReturn(response);

        mockMvc.perform(patch("/api/v1/documents/{id}/public", documentId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "Guest edit"
                        }
                        """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.title").value("Guest edit"));
    }

    @Test
    void updatePublic_titleLongerThanTheColumn_returns400() throws Exception {
        // Reachable without an account: the bound has to answer 400 here rather than
        // letting the anonymous write reach the database's VARCHAR(255).
        mockMvc.perform(patch("/api/v1/documents/{id}/public", documentId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"" + "t".repeat(256) + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false));

        verify(documentService, never()).updatePublic(eq(documentId), any());
    }

    @Test
    void updatePublic_privateDoc_returns404() throws Exception {
        when(documentService.updatePublic(eq(documentId), any())).thenThrow(new ApiException(ErrorCode.NOT_FOUND));

        mockMvc.perform(patch("/api/v1/documents/{id}/public", documentId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "Nope"
                        }
                        """))
                .andExpect(status().isNotFound());
    }

    @Test
    void updatePublic_commentLink_returns403() throws Exception {
        when(documentService.updatePublic(eq(documentId), any())).thenThrow(new ApiException(ErrorCode.FORBIDDEN));

        mockMvc.perform(patch("/api/v1/documents/{id}/public", documentId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "Nope"
                        }
                        """))
                .andExpect(status().isForbidden());
    }

    @Test
    void retiredTreeEndpoints_return404() throws Exception {
        mockMvc.perform(get("/api/v1/documents/tree/root").with(user(principal)))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/documents/tree/shared").with(user(principal)))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/documents/{id}/children", UUID.randomUUID())
                        .with(user(principal)))
                .andExpect(status().isNotFound());
    }

    @Test
    void endpoints_withoutAuthentication_return401() throws Exception {
        mockMvc.perform(get("/api/v1/documents")).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/documents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                        {
                          "title": "My Doc",
                          "yjsState": "AQID"
                        }
                        """))
                .andExpect(status().isUnauthorized());
    }
}
