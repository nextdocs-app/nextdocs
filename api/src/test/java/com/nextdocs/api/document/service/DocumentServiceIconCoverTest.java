package com.nextdocs.api.document.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.nextdocs.api.attachment.repository.AttachmentRepository;
import com.nextdocs.api.attachment.service.AttachmentService;
import com.nextdocs.api.attachment.storage.AttachmentStorage;
import com.nextdocs.api.comment.service.CommentCleanup;
import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.document.config.DocumentProperties;
import com.nextdocs.api.document.dto.request.DocumentCoverRequest;
import com.nextdocs.api.document.dto.request.DocumentCreateRequest;
import com.nextdocs.api.document.dto.request.DocumentUpdateRequest;
import com.nextdocs.api.document.dto.response.DocumentCoverResponse;
import com.nextdocs.api.document.dto.response.DocumentIconResponse;
import com.nextdocs.api.document.dto.response.DocumentResponse;
import com.nextdocs.api.document.dto.response.DocumentResponses;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentCoverType;
import com.nextdocs.api.document.entity.DocumentPageWidth;
import com.nextdocs.api.document.repository.AccessGrantRepository;
import com.nextdocs.api.document.repository.DocumentRepository;
import com.nextdocs.api.document.repository.UserDocumentOrderRepository;
import com.nextdocs.api.document.repository.UserSharedOrderRepository;
import com.nextdocs.api.pageicon.PageIconType;
import com.nextdocs.api.pageicon.dto.request.PageIconRequest;
import com.nextdocs.api.pageicon.validation.PageIconValidator;
import com.nextdocs.api.realtime.client.YhubClient;
import com.nextdocs.api.realtime.repository.YhubPurgeOutboxRepository;
import com.nextdocs.api.space.service.SpaceAccessService;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.user.repository.UserRepository;
import com.nextdocs.api.workspace.service.WorkspaceService;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import tools.jackson.databind.ObjectMapper;

/**
 * Icon and cover behavior through {@link DocumentService} with a real validator
 * and a real builtin catalog, so the create/update/public paths are covered
 * together with the validation rules they rely on.
 */
@ExtendWith(MockitoExtension.class)
class DocumentServiceIconCoverTest {

    @Mock
    private DocumentRepository documentRepository;

    @Mock
    private UserRepository userRepository;

    @Mock
    private AccessGrantRepository accessGrantRepository;

    @Mock
    private UserDocumentOrderRepository userDocumentOrderRepository;

    @Mock
    private UserSharedOrderRepository userSharedOrderRepository;

    @Mock
    private SharedSectionService sharedSectionService;

    @Mock
    private PermissionService permissionService;

    @Mock
    private DocumentListQueryHelper queryHelper;

    @Mock
    private AttachmentService attachmentService;

    @Mock
    private CommentCleanup commentCleanup;

    @Mock
    private AttachmentRepository attachmentRepository;

    @Mock
    private AttachmentStorage attachmentStorage;

    @Mock
    private WorkspaceService workspaceService;

    @Mock
    private SpaceAccessService spaceAccessService;

    private DocumentService documentService;

    @Mock
    private AccessGrantSyncService accessGrantSyncService;

    @Mock
    private YhubPurgeOutboxRepository yhubPurgeOutboxRepository;

    @Mock
    private YhubClient yhubClient;

    @Mock
    private org.springframework.context.ApplicationEventPublisher eventPublisher;

    @BeforeEach
    void setUp() {
        DocumentProperties documentProperties = new DocumentProperties();
        documentProperties.setTrashRetentionDays(30);
        DocumentIconService iconService = new DocumentIconService(new ObjectMapper());
        iconService.loadCatalog();
        DocumentIconCoverApplier applier = new DocumentIconCoverApplier(
                new PageIconValidator(iconService, attachmentRepository, attachmentStorage));
        documentService = new DocumentService(
                documentRepository,
                accessGrantRepository,
                userDocumentOrderRepository,
                userSharedOrderRepository,
                accessGrantSyncService,
                sharedSectionService,
                userRepository,
                documentProperties,
                permissionService,
                queryHelper,
                attachmentService,
                commentCleanup,
                applier,
                workspaceService,
                spaceAccessService,
                yhubPurgeOutboxRepository,
                yhubClient,
                eventPublisher);
        org.mockito.Mockito.lenient()
                .when(yhubClient.seed(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any()))
                .thenReturn(true);
    }

    @Test
    void create_persistsIconAndCover() {
        UUID userId = UUID.randomUUID();
        User user = owner(userId);
        DocumentCreateRequest request = new DocumentCreateRequest(
                null,
                "Doc",
                "AQID",
                null,
                null,
                null,
                null,
                new PageIconRequest("emoji", "📝"),
                new DocumentCoverRequest("link", "https://example.com/c.png", 0.25),
                null);

        when(userRepository.findById(userId)).thenReturn(Optional.of(user));
        when(documentRepository.saveAndFlush(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(userDocumentOrderRepository.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentService.CreateDocumentResult result = documentService.create(userId, request);

        assertTrue(result.created());
        ArgumentCaptor<Document> captor = ArgumentCaptor.forClass(Document.class);
        verify(documentRepository).saveAndFlush(captor.capture());
        assertEquals(PageIconType.EMOJI, captor.getValue().getIconType());
        assertEquals("📝", captor.getValue().getIconValue());
        assertEquals(DocumentCoverType.LINK, captor.getValue().getCoverType());
        assertEquals(0.25, captor.getValue().getCoverPosition());
        assertEquals(new DocumentIconResponse("emoji", "📝"), result.document().icon());
        assertEquals(
                new DocumentCoverResponse("link", "https://example.com/c.png", 0.25),
                result.document().cover());
    }

    @Test
    void create_seedsYhubWithTheDecodedInitialState() {
        UUID userId = UUID.randomUUID();
        when(userRepository.findById(userId)).thenReturn(Optional.of(owner(userId)));
        when(documentRepository.saveAndFlush(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(userDocumentOrderRepository.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentService.CreateDocumentResult result = documentService.create(
                userId, new DocumentCreateRequest(null, "Doc", "AQID", null, null, null, null, null, null, null));

        ArgumentCaptor<byte[]> state = ArgumentCaptor.forClass(byte[].class);
        verify(yhubClient)
                .seed(org.mockito.ArgumentMatchers.eq(result.document().id()), state.capture());
        org.junit.jupiter.api.Assertions.assertArrayEquals(new byte[] {1, 2, 3}, state.getValue());
    }

    @Test
    void create_emptyUpdateDoesNotSeedYhub() {
        UUID userId = UUID.randomUUID();
        when(userRepository.findById(userId)).thenReturn(Optional.of(owner(userId)));
        when(documentRepository.saveAndFlush(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(userDocumentOrderRepository.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));

        documentService.create(
                userId, new DocumentCreateRequest(null, "Doc", "AAA=", null, null, null, null, null, null, null));

        // A Yjs v1 update for an empty document is two bytes; the first socket
        // connection creates that room, so creation does not depend on Yhub.
        verify(yhubClient, never()).seed(any(), any());
    }

    @Test
    void create_seedFailureReturns503() {
        UUID userId = UUID.randomUUID();
        when(userRepository.findById(userId)).thenReturn(Optional.of(owner(userId)));
        when(documentRepository.saveAndFlush(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(userDocumentOrderRepository.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));
        when(yhubClient.seed(any(), any())).thenReturn(false);

        ApiException error = assertThrows(
                ApiException.class,
                () -> documentService.create(
                        userId,
                        new DocumentCreateRequest(null, "Doc", "AQID", null, null, null, null, null, null, null)));

        assertEquals(ErrorCode.SERVICE_UNAVAILABLE, error.getErrorCode());
    }

    @Test
    void create_unknownBuiltinIcon_failsBeforeSave() {
        UUID userId = UUID.randomUUID();
        when(userRepository.findById(userId)).thenReturn(Optional.of(owner(userId)));
        DocumentCreateRequest request = new DocumentCreateRequest(
                null,
                "Doc",
                "AQID",
                null,
                null,
                null,
                null,
                new PageIconRequest("builtin", "no-such-icon"),
                null,
                null);

        ApiException ex = assertThrows(ApiException.class, () -> documentService.create(userId, request));

        assertEquals(ErrorCode.VALIDATION_FAILED, ex.getErrorCode());
        verify(documentRepository, never()).saveAndFlush(any(Document.class));
    }

    @Test
    void update_setsBuiltinIconAndClearsCover() {
        UUID userId = UUID.randomUUID();
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(userId, documentId);
        document.setCoverType(DocumentCoverType.LINK);
        document.setCoverValue("https://example.com/old.png");
        document.setCoverPosition(0.1);

        when(documentRepository.findById(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolveAccess(userId, documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse response = documentService.update(
                userId,
                documentId,
                new DocumentUpdateRequest(
                        null,
                        new PageIconRequest("BUILTIN", "add-circle-bold"),
                        new DocumentCoverRequest(null, null, null),
                        null));

        assertEquals(new DocumentIconResponse("builtin", "add-circle-bold"), response.icon());
        assertNull(response.cover());
        assertNull(document.getCoverType());
        assertNull(document.getCoverPosition());
    }

    @Test
    void update_invalidCoverLink_failsWithoutSave() {
        UUID userId = UUID.randomUUID();
        UUID documentId = UUID.randomUUID();
        when(documentRepository.findById(documentId)).thenReturn(Optional.of(activeDoc(userId, documentId)));
        when(permissionService.resolveAccess(userId, documentId)).thenReturn(DocumentAccessLevel.EDIT);

        ApiException ex = assertThrows(
                ApiException.class,
                () -> documentService.update(
                        userId,
                        documentId,
                        new DocumentUpdateRequest(
                                null, null, new DocumentCoverRequest("LINK", "http://example.com/c.png", null), null)));

        assertEquals(ErrorCode.VALIDATION_FAILED, ex.getErrorCode());
        verify(documentRepository, never()).save(any(Document.class));
    }

    @Test
    void update_absentIconAndCover_leaveThemUntouched() {
        UUID userId = UUID.randomUUID();
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(userId, documentId);
        document.setIconType(PageIconType.EMOJI);
        document.setIconValue("📝");

        when(documentRepository.findById(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolveAccess(userId, documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse response =
                documentService.update(userId, documentId, new DocumentUpdateRequest("Renamed", null, null, null));

        assertEquals("Renamed", response.title());
        assertEquals(new DocumentIconResponse("emoji", "📝"), response.icon());
    }

    @Test
    void updatePublic_appliesIconAndCover() {
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(UUID.randomUUID(), documentId);

        when(documentRepository.findByIdAndDeletedAtIsNull(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolvePublicAccess(documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse response = documentService.updatePublic(
                documentId,
                new DocumentUpdateRequest(
                        null,
                        new PageIconRequest("EMOJI", "🚀"),
                        new DocumentCoverRequest("LINK", "https://example.com/c.gif", null),
                        null));

        assertEquals(new DocumentIconResponse("emoji", "🚀"), response.icon());
        assertEquals(new DocumentCoverResponse("link", "https://example.com/c.gif", 0.5), response.cover());
    }

    @Test
    void update_loadsDocumentUnderRowLockBeforeAuthorization() {
        UUID userId = UUID.randomUUID();
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(userId, documentId);

        when(documentRepository.findByIdForOwnershipUpdate(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolveAccess(userId, documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse response = documentService.update(
                userId,
                documentId,
                new DocumentUpdateRequest(
                        null,
                        new PageIconRequest("EMOJI", "📌"),
                        new DocumentCoverRequest("LINK", "https://example.com/c.png", 0.25),
                        null));

        var inOrder = org.mockito.Mockito.inOrder(documentRepository, permissionService);
        inOrder.verify(documentRepository).findByIdForOwnershipUpdate(documentId);
        inOrder.verify(permissionService).resolveAccess(userId, documentId);
        verify(documentRepository, never()).findById(documentId);
        assertEquals(new DocumentIconResponse("emoji", "📌"), response.icon());
        assertEquals(new DocumentCoverResponse("link", "https://example.com/c.png", 0.25), response.cover());
    }

    @Test
    void updatePublic_loadsDocumentUnderRowLockBeforeAuthorization() {
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(UUID.randomUUID(), documentId);

        when(documentRepository.findByIdForOwnershipUpdate(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolvePublicAccess(documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse response = documentService.updatePublic(
                documentId,
                new DocumentUpdateRequest(
                        null,
                        new PageIconRequest("EMOJI", "🚀"),
                        new DocumentCoverRequest("LINK", "https://example.com/c.gif", null),
                        null));

        var inOrder = org.mockito.Mockito.inOrder(documentRepository, permissionService);
        inOrder.verify(documentRepository).findByIdForOwnershipUpdate(documentId);
        inOrder.verify(permissionService).resolvePublicAccess(documentId);
        verify(documentRepository, never()).findByIdAndDeletedAtIsNull(documentId);
        assertEquals(new DocumentIconResponse("emoji", "🚀"), response.icon());
        assertEquals(new DocumentCoverResponse("link", "https://example.com/c.gif", 0.5), response.cover());
    }

    @Test
    void updatePublic_lockedTrashedDocument_throwsNotFoundWithoutFallback() {
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(UUID.randomUUID(), documentId);
        document.setDeletedAt(OffsetDateTime.now(ZoneOffset.UTC));

        when(documentRepository.findByIdForOwnershipUpdate(documentId)).thenReturn(Optional.of(document));

        ApiException ex = assertThrows(
                ApiException.class,
                () -> documentService.updatePublic(documentId, new DocumentUpdateRequest("Nope", null, null, null)));

        assertEquals(ErrorCode.NOT_FOUND, ex.getErrorCode());
        verify(documentRepository, never()).findByIdAndDeletedAtIsNull(documentId);
        verify(permissionService, never()).resolvePublicAccess(documentId);
    }

    @Test
    void create_defaultsPageWidthToDefaultAndHonorsExplicitValue() {
        UUID userId = UUID.randomUUID();
        when(userRepository.findById(userId)).thenReturn(Optional.of(owner(userId)));
        when(documentRepository.saveAndFlush(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));
        when(userDocumentOrderRepository.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentService.CreateDocumentResult defaultResult = documentService.create(
                userId, new DocumentCreateRequest(null, "Doc", "AQID", null, null, null, null, null, null, null));
        DocumentService.CreateDocumentResult wideResult = documentService.create(
                userId,
                new DocumentCreateRequest(
                        null, "Wide Doc", "AQID", null, null, null, null, null, null, DocumentPageWidth.WIDE));

        assertEquals(DocumentPageWidth.DEFAULT, defaultResult.document().pageWidth());
        assertEquals(DocumentPageWidth.WIDE, wideResult.document().pageWidth());
    }

    @Test
    void update_pageWidth_updatesWithoutSearchEventAndPreservesWhenOmitted() {
        UUID userId = UUID.randomUUID();
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(userId, documentId);

        when(documentRepository.findById(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolveAccess(userId, documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse widened = documentService.update(
                userId, documentId, new DocumentUpdateRequest(null, null, null, DocumentPageWidth.FULL));
        assertEquals(DocumentPageWidth.FULL, widened.pageWidth());
        verify(eventPublisher, never())
                .publishEvent(org.mockito.ArgumentMatchers.any(
                        com.nextdocs.api.search.event.DocumentSearchTitleChangedEvent.class));

        DocumentResponse renamed =
                documentService.update(userId, documentId, new DocumentUpdateRequest("Renamed", null, null, null));
        assertEquals(DocumentPageWidth.FULL, renamed.pageWidth());
    }

    @Test
    void updatePublic_pageWidth_appliesWhenEditAllowed() {
        UUID documentId = UUID.randomUUID();
        Document document = activeDoc(UUID.randomUUID(), documentId);

        when(documentRepository.findByIdAndDeletedAtIsNull(documentId)).thenReturn(Optional.of(document));
        when(permissionService.resolvePublicAccess(documentId)).thenReturn(DocumentAccessLevel.EDIT);
        when(documentRepository.save(any(Document.class))).thenAnswer(invocation -> invocation.getArgument(0));

        DocumentResponse response = documentService.updatePublic(
                documentId, new DocumentUpdateRequest(null, null, null, DocumentPageWidth.WIDE));

        assertEquals(DocumentPageWidth.WIDE, response.pageWidth());
    }

    @Test
    void update_pageWidth_rejectsViewerAndTrashedDocument() {
        UUID userId = UUID.randomUUID();
        UUID documentId = UUID.randomUUID();
        Document active = activeDoc(userId, documentId);
        when(documentRepository.findById(documentId)).thenReturn(Optional.of(active));
        when(permissionService.resolveAccess(userId, documentId)).thenReturn(DocumentAccessLevel.VIEW);

        ApiException forbidden = assertThrows(
                ApiException.class,
                () -> documentService.update(
                        userId, documentId, new DocumentUpdateRequest(null, null, null, DocumentPageWidth.WIDE)));
        assertEquals(ErrorCode.FORBIDDEN, forbidden.getErrorCode());

        Document trashed = activeDoc(userId, documentId);
        trashed.setDeletedAt(java.time.OffsetDateTime.now());
        when(documentRepository.findById(documentId)).thenReturn(Optional.of(trashed));
        when(permissionService.resolveTrashAccess(userId, documentId)).thenReturn(DocumentAccessLevel.OWNER);

        ApiException conflict = assertThrows(
                ApiException.class,
                () -> documentService.update(
                        userId, documentId, new DocumentUpdateRequest(null, null, null, DocumentPageWidth.WIDE)));
        assertEquals(ErrorCode.CONFLICT, conflict.getErrorCode());
    }

    @Test
    void documentResponses_forwardPageWidth() {
        Document document = activeDoc(UUID.randomUUID(), UUID.randomUUID());
        document.setPageWidth(DocumentPageWidth.FULL);

        DocumentResponse listItem =
                DocumentResponses.of(document, null, "a0", false, false, DocumentAccessLevel.OWNER, null, null);
        DocumentResponse sharedItem =
                DocumentResponses.shared(document, null, "a0", false, false, DocumentAccessLevel.EDIT, null, false);

        assertEquals(DocumentPageWidth.FULL, listItem.pageWidth());
        assertEquals(DocumentPageWidth.FULL, sharedItem.pageWidth());
    }

    private static User owner(UUID userId) {
        return User.builder()
                .id(userId)
                .email("alice@example.com")
                .displayName("Alice")
                .passwordHash("$2a$12$hash")
                .build();
    }

    private static Document activeDoc(UUID ownerId, UUID documentId) {
        return Document.builder()
                .id(documentId)
                .creator(owner(ownerId))
                .title("Doc")
                .createdAt(OffsetDateTime.now(ZoneOffset.UTC))
                .updatedAt(OffsetDateTime.now(ZoneOffset.UTC))
                .build();
    }
}
