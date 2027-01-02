package com.nextdocs.api.document.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.when;

import com.nextdocs.api.document.dto.response.SharingSourceKind;
import com.nextdocs.api.document.entity.AccessGrant;
import com.nextdocs.api.document.entity.AccessGrantEffect;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentGeneralAccessMode;
import com.nextdocs.api.document.entity.DocumentWorkspaceAccessMode;
import com.nextdocs.api.document.repository.DocumentRepository;
import com.nextdocs.api.space.entity.Space;
import com.nextdocs.api.space.entity.SpaceAccessMode;
import com.nextdocs.api.user.entity.User;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class SharingDocumentsTest {

    @Mock
    private DocumentRepository documentRepository;

    private static User user(UUID id) {
        return User.builder()
                .id(id)
                .email(id + "@example.com")
                .displayName("User")
                .passwordHash("hash")
                .build();
    }

    private static Document doc(UUID id, Document parent, Space space) {
        return Document.builder()
                .id(id)
                .parent(parent)
                .space(space)
                .creator(user(UUID.randomUUID()))
                .title("Doc")
                .build();
    }

    @Test
    void loadReachableAncestors_returnsEmptyWhenNoAncestorIds() {
        Document doc = doc(UUID.randomUUID(), null, null);
        when(documentRepository.findAncestorChainIds(doc.getId())).thenReturn(null);
        assertTrue(
                SharingDocuments.loadReachableAncestors(documentRepository, doc).isEmpty());

        when(documentRepository.findAncestorChainIds(doc.getId())).thenReturn(List.of());
        assertTrue(
                SharingDocuments.loadReachableAncestors(documentRepository, doc).isEmpty());
    }

    @Test
    void loadReachableAncestors_stopsAtMissingAncestor() {
        Document doc = doc(UUID.randomUUID(), null, null);
        Document first = doc(UUID.randomUUID(), null, null);
        Document skipped = doc(UUID.randomUUID(), null, null);
        Document third = doc(UUID.randomUUID(), null, null);
        List<UUID> ids = List.of(first.getId(), skipped.getId(), third.getId());
        when(documentRepository.findAncestorChainIds(doc.getId())).thenReturn(ids);
        when(documentRepository.findAllForChainByIdIn(ids)).thenReturn(List.of(first, third));

        assertEquals(List.of(first), SharingDocuments.loadReachableAncestors(documentRepository, doc));
    }

    @Test
    void loadReachableAncestors_stopsAtTrashedAncestor() {
        Document doc = doc(UUID.randomUUID(), null, null);
        Document first = doc(UUID.randomUUID(), null, null);
        Document trashed = doc(UUID.randomUUID(), null, null);
        trashed.setDeletedAt(OffsetDateTime.now(ZoneOffset.UTC));
        List<UUID> ids = List.of(first.getId(), trashed.getId());
        when(documentRepository.findAncestorChainIds(doc.getId())).thenReturn(ids);
        when(documentRepository.findAllForChainByIdIn(ids)).thenReturn(List.of(first, trashed));

        assertEquals(List.of(first), SharingDocuments.loadReachableAncestors(documentRepository, doc));
    }

    @Test
    void resolveAnchoringSpace_usesOwnSpaceOrFallsBackToNearestAncestorSpace() {
        Space own = Space.builder().id(UUID.randomUUID()).name("Own").build();
        Document rooted = doc(UUID.randomUUID(), null, own);
        assertEquals(own, SharingDocuments.resolveAnchoringSpace(rooted, null));

        Document nested = doc(UUID.randomUUID(), null, null);
        assertNull(SharingDocuments.resolveAnchoringSpace(nested, null));

        Space ancestorSpace =
                Space.builder().id(UUID.randomUUID()).name("Ancestor").build();
        Document ancestorWithoutSpace = doc(UUID.randomUUID(), null, null);
        Document ancestorWithSpace = doc(UUID.randomUUID(), null, ancestorSpace);
        assertEquals(
                ancestorSpace,
                SharingDocuments.resolveAnchoringSpace(nested, List.of(ancestorWithoutSpace, ancestorWithSpace)));
    }

    @Test
    void isLiveLink_requiresLinkModeAndUnexpiredOrNoExpiry() {
        Document doc = doc(UUID.randomUUID(), null, null);
        assertFalse(SharingDocuments.isLiveLink(doc, OffsetDateTime.now(ZoneOffset.UTC)));

        doc.setGeneralAccessMode(DocumentGeneralAccessMode.ANYONE_WITH_LINK);
        assertTrue(SharingDocuments.isLiveLink(doc, OffsetDateTime.now(ZoneOffset.UTC)));

        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        doc.setLinkExpiresAt(now.plusMinutes(1));
        assertTrue(SharingDocuments.isLiveLink(doc, now));
        doc.setLinkExpiresAt(now.minusMinutes(1));
        assertFalse(SharingDocuments.isLiveLink(doc, now));
    }

    @Test
    void findNearestLinkGrant_returnsAncestorLinkOrStopsAtBlock() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        OffsetDateTime expiry = now.plusDays(1);
        Document doc = doc(UUID.randomUUID(), null, null);
        Document parent = doc(UUID.randomUUID(), null, null);
        parent.setGeneralAccessMode(DocumentGeneralAccessMode.ANYONE_WITH_LINK);
        parent.setLinkAccessLevel(DocumentAccessLevel.EDIT);
        parent.setLinkExpiresAt(expiry);
        parent.setTitle("Parent");
        List<UUID> ids = List.of(parent.getId());
        when(documentRepository.findAncestorChainIds(doc.getId())).thenReturn(ids);
        when(documentRepository.findAllForChainByIdIn(ids)).thenReturn(List.of(parent));

        Optional<SharingDocuments.LinkGrant> grant =
                SharingDocuments.findNearestLinkGrant(documentRepository, doc, now);
        assertTrue(grant.isPresent());
        assertEquals(parent.getId(), grant.get().docId());
        assertEquals("Parent", grant.get().title());
        assertEquals(DocumentAccessLevel.EDIT, grant.get().linkAccessLevel());
        assertEquals(expiry, grant.get().expiresAt());

        parent.setLinkInheritBlocked(true);
        parent.setGeneralAccessMode(DocumentGeneralAccessMode.RESTRICTED);
        assertTrue(SharingDocuments.findNearestLinkGrant(documentRepository, doc, now)
                .isEmpty());
    }

    @Test
    void findNearestWorkspaceGrant_returnsAncestorPageOrPublicSpaceOrStopsAtBlock() {
        Document doc = doc(UUID.randomUUID(), null, null);
        Document parent = doc(UUID.randomUUID(), null, null);
        parent.setWorkspaceAccessMode(DocumentWorkspaceAccessMode.WORKSPACE_MEMBERS);
        parent.setWorkspaceAccessLevel(DocumentAccessLevel.COMMENT);
        parent.setTitle("Parent");
        List<UUID> ids = List.of(parent.getId());
        when(documentRepository.findAncestorChainIds(doc.getId())).thenReturn(ids);
        when(documentRepository.findAllForChainByIdIn(ids)).thenReturn(List.of(parent));

        Optional<SharingDocuments.WorkspaceGrant> pageGrant =
                SharingDocuments.findNearestWorkspaceGrant(documentRepository, doc);
        assertTrue(pageGrant.isPresent());
        assertEquals(SharingSourceKind.PAGE, pageGrant.get().kind());
        assertEquals(parent.getId(), pageGrant.get().id());
        assertEquals("Parent", pageGrant.get().title());
        assertEquals(DocumentAccessLevel.COMMENT, pageGrant.get().level());
        assertNull(pageGrant.get().space());

        parent.setWorkspaceInheritBlocked(true);
        assertTrue(SharingDocuments.findNearestWorkspaceGrant(documentRepository, doc)
                .isEmpty());

        parent.setWorkspaceInheritBlocked(false);
        parent.setWorkspaceAccessMode(DocumentWorkspaceAccessMode.RESTRICTED);
        Space space = Space.builder()
                .id(UUID.randomUUID())
                .name("Public Space")
                .accessMode(SpaceAccessMode.PUBLIC)
                .everyoneAccessLevel(DocumentAccessLevel.VIEW)
                .build();
        Document spaceDoc = doc(UUID.randomUUID(), null, space);
        when(documentRepository.findAncestorChainIds(spaceDoc.getId())).thenReturn(List.of());

        Optional<SharingDocuments.WorkspaceGrant> spaceGrant =
                SharingDocuments.findNearestWorkspaceGrant(documentRepository, spaceDoc);
        assertTrue(spaceGrant.isPresent());
        assertEquals(SharingSourceKind.SPACE, spaceGrant.get().kind());
        assertEquals(space.getId(), spaceGrant.get().id());
        assertEquals("Public Space", spaceGrant.get().title());
        assertEquals(DocumentAccessLevel.VIEW, spaceGrant.get().level());
        assertEquals(space, spaceGrant.get().space());

        Space customSpace = Space.builder()
                .id(UUID.randomUUID())
                .name("Custom Space")
                .accessMode(SpaceAccessMode.CUSTOM)
                .everyoneAccessLevel(DocumentAccessLevel.EDIT)
                .build();
        Document customDoc = doc(UUID.randomUUID(), null, customSpace);
        when(documentRepository.findAncestorChainIds(customDoc.getId())).thenReturn(List.of());
        assertTrue(SharingDocuments.findNearestWorkspaceGrant(documentRepository, customDoc)
                .isEmpty());
    }

    @Test
    void levelOf_mapsDenyAndMissingLevelToNoAccess() {
        Document doc = doc(UUID.randomUUID(), null, null);
        User target = user(UUID.randomUUID());
        AccessGrant deny = AccessGrant.builder()
                .document(doc)
                .user(target)
                .effect(AccessGrantEffect.DENY)
                .accessLevel(DocumentAccessLevel.EDIT)
                .build();
        AccessGrant missingLevel = AccessGrant.builder()
                .document(doc)
                .user(target)
                .effect(AccessGrantEffect.ALLOW)
                .build();
        AccessGrant allowed = AccessGrant.builder()
                .document(doc)
                .user(target)
                .effect(AccessGrantEffect.ALLOW)
                .accessLevel(DocumentAccessLevel.COMMENT)
                .build();

        assertEquals(DocumentAccessLevel.NO_ACCESS, SharingDocuments.levelOf(deny));
        assertEquals(DocumentAccessLevel.NO_ACCESS, SharingDocuments.levelOf(missingLevel));
        assertEquals(DocumentAccessLevel.COMMENT, SharingDocuments.levelOf(allowed));
    }

    @Test
    void titleOrUntitled_fallsBackForNullAndBlankTitles() {
        Document doc = doc(UUID.randomUUID(), null, null);
        doc.setTitle(null);
        assertEquals("Untitled", SharingDocuments.titleOrUntitled(doc));
        doc.setTitle("   ");
        assertEquals("Untitled", SharingDocuments.titleOrUntitled(doc));
        doc.setTitle("Title");
        assertEquals("Title", SharingDocuments.titleOrUntitled(doc));
    }
}
