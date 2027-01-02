package com.nextdocs.api.document.service;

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
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

/** Shared read-only page-chain helpers used by roster and sharing-settings projections. */
final class SharingDocuments {

    private SharingDocuments() {}

    /**
     * Reachable ancestor chain, closest first, stopping before the first trashed ancestor
     * (mirrors resolve_effective_access, whose grants never resolve above a trash bundle) or
     * a concurrently deleted one. One recursive id query plus one batch load, instead of a
     * lazy parent select per level.
     *
     * <p>Stopping at trash is deliberate and differs from
     * {@link com.nextdocs.api.document.repository.AccessGrantRepository#hasPositiveIdentityGrant},
     * which walks through trash so a NO_ACCESS breakpoint survives a trashed grant and
     * re-arms when the ancestor is restored. What is displayed here is the chain a reader
     * can browse, so a trashed ancestor is not part of it even when its grants still govern
     * the breakpoint table.
     */
    static List<Document> loadReachableAncestors(DocumentRepository documentRepository, Document doc) {
        // Traversal bound: the query stops at the same 100 levels the resolution
        // functions use, so a cycle or a pathologically deep tree cannot run away.
        List<UUID> ancestorIds = documentRepository.findAncestorChainIds(doc.getId());
        if (ancestorIds == null || ancestorIds.isEmpty()) {
            return List.of();
        }

        Map<UUID, Document> byId = new HashMap<>();
        for (Document ancestor : documentRepository.findAllForChainByIdIn(ancestorIds)) {
            byId.put(ancestor.getId(), ancestor);
        }

        List<Document> reachable = new ArrayList<>();
        for (UUID ancestorId : ancestorIds) {
            Document ancestor = byId.get(ancestorId);
            if (ancestor == null || ancestor.getDeletedAt() != null) {
                break;
            }
            reachable.add(ancestor);
        }
        return reachable;
    }

    /**
     * The space that anchors a page's tree: its own space when it is a space root, else
     * the first reachable ancestor's space. Never crosses a trashed ancestor.
     */
    static Space resolveAnchoringSpace(Document doc, List<Document> reachableAncestors) {
        if (doc.getSpace() != null) {
            return doc.getSpace();
        }
        if (reachableAncestors == null) {
            return null;
        }
        return reachableAncestors.stream()
                .map(Document::getSpace)
                .filter(Objects::nonNull)
                .findFirst()
                .orElse(null);
    }

    static boolean isLiveLink(Document doc, OffsetDateTime now) {
        return doc.getGeneralAccessMode() == DocumentGeneralAccessMode.ANYONE_WITH_LINK
                && (doc.getLinkExpiresAt() == null || doc.getLinkExpiresAt().isAfter(now));
    }

    /**
     * Nearest reachable ancestor that holds its own live ANYONE_WITH_LINK grant.
     *
     * <p>Reachable mirrors resolve_public_access: trashed ancestors stop resolution
     * (grants above the trash bundle never apply) and a blocked ancestor shadows
     * everything above it, so nothing below can inherit or shadow a grant from higher up.
     * An expired own link is not a grant and does not stop the walk.
     */
    static Optional<LinkGrant> findNearestLinkGrant(
            DocumentRepository documentRepository, Document doc, OffsetDateTime now) {
        for (Document ancestor : loadReachableAncestors(documentRepository, doc)) {
            if (isLiveLink(ancestor, now)) {
                return Optional.of(new LinkGrant(
                        ancestor.getId(),
                        titleOrUntitled(ancestor),
                        ancestor.getLinkAccessLevel(),
                        ancestor.getLinkExpiresAt()));
            }
            if (ancestor.isLinkInheritBlocked()) {
                return Optional.empty();
            }
        }
        return Optional.empty();
    }

    /**
     * Nearest reachable ancestor with workspace general access, stopping at a block. A
     * public space's everyone level is the outermost such ancestor, above the space root,
     * so every page in the chain can override or block it.
     */
    static Optional<WorkspaceGrant> findNearestWorkspaceGrant(DocumentRepository documentRepository, Document doc) {
        List<Document> ancestors = loadReachableAncestors(documentRepository, doc);
        for (Document ancestor : ancestors) {
            if (ancestor.isWorkspaceInheritBlocked()) {
                return Optional.empty();
            }
            if (ancestor.getWorkspaceAccessMode() == DocumentWorkspaceAccessMode.WORKSPACE_MEMBERS) {
                return Optional.of(new WorkspaceGrant(
                        SharingSourceKind.PAGE,
                        ancestor.getId(),
                        titleOrUntitled(ancestor),
                        ancestor.getWorkspaceAccessLevel(),
                        null));
            }
        }
        Space space = resolveAnchoringSpace(doc, ancestors);
        if (space != null
                && space.getAccessMode() == SpaceAccessMode.PUBLIC
                && space.getEveryoneAccessLevel() != null) {
            return Optional.of(new WorkspaceGrant(
                    SharingSourceKind.SPACE, space.getId(), space.getName(), space.getEveryoneAccessLevel(), space));
        }
        return Optional.empty();
    }

    static DocumentAccessLevel levelOf(AccessGrant grant) {
        return grant.getEffect() == AccessGrantEffect.DENY || grant.getAccessLevel() == null
                ? DocumentAccessLevel.NO_ACCESS
                : grant.getAccessLevel();
    }

    static String titleOrUntitled(Document doc) {
        return doc.getTitle() != null && !doc.getTitle().isBlank() ? doc.getTitle() : "Untitled";
    }

    record LinkGrant(UUID docId, String title, DocumentAccessLevel linkAccessLevel, OffsetDateTime expiresAt) {}

    /**
     * One workspace-audience source. {@code space} is only set for
     * {@link SharingSourceKind#SPACE}, where the visibility check needs the container.
     */
    record WorkspaceGrant(SharingSourceKind kind, UUID id, String title, DocumentAccessLevel level, Space space) {}
}
