package com.nextdocs.api.document.dto.response;

import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentOrderSection;
import java.time.OffsetDateTime;
import java.util.UUID;

/**
 * Builds the list/tree projection of a {@link Document}.
 *
 * <p>The page icon and cover come from {@link DocumentIconCoverMapper}, so every
 * call site goes through one place and the enum-to-wire pair cannot be forgotten
 * or reordered — it used to be spelled out verbatim at each construction.
 */
public final class DocumentResponses {

    private DocumentResponses() {}

    /**
     * A document's metadata, for list and tree responses. Content is read from Yhub
     * separately, on demand.
     *
     * @param parentId the row's parent, or null for root-level
     * @param deletedAt when the document was trashed, or null
     * @param purgeAt when it will be purged, or null
     */
    public static DocumentResponse of(
            Document document,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            OffsetDateTime deletedAt,
            OffsetDateTime purgeAt) {
        return DocumentResponse.withoutBranding(
                document.getId(),
                document.getTitle(),
                parentId,
                orderKey,
                hasChildren,
                hasCollaborators,
                accessLevel,
                document.getCreatedAt(),
                document.getUpdatedAt(),
                deletedAt,
                purgeAt,
                DocumentIconCoverMapper.toIconResponse(document),
                DocumentIconCoverMapper.toCoverResponse(document),
                spaceIdOf(document),
                null,
                null,
                document.getPageWidth());
    }

    /**
     * A Shared-section entry: the page plus the space it is filed into, if any.
     *
     * <p>{@code owner} stays separate from {@code accessLevel}: a section entry can be the
     * caller's own page, or someone else's page shared at any level up to OWNER.
     */
    public static DocumentResponse shared(
            Document document,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            UUID spaceId,
            boolean owner) {
        return DocumentResponse.withoutBranding(
                document.getId(),
                document.getTitle(),
                parentId,
                orderKey,
                hasChildren,
                hasCollaborators,
                accessLevel,
                document.getCreatedAt(),
                document.getUpdatedAt(),
                null,
                null,
                DocumentIconCoverMapper.toIconResponse(document),
                DocumentIconCoverMapper.toCoverResponse(document),
                spaceId,
                DocumentOrderSection.SHARED,
                owner,
                document.getPageWidth());
    }

    /**
     * The space anchor, or null. Reading the id off a lazy association does not
     * initialize the proxy, so listing pages never pays a select per row.
     */
    private static UUID spaceIdOf(Document document) {
        return document.getSpace() != null ? document.getSpace().getId() : null;
    }
}
