package com.nextdocs.api.document.dto.response;

import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentOrderSection;
import com.nextdocs.api.document.entity.DocumentPageWidth;
import com.nextdocs.api.workspace.dto.response.WorkspaceBrandingResponse;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.OffsetDateTime;
import java.util.UUID;

@Schema(description = "Document metadata response; content is read from Yhub separately")
public record DocumentResponse(
        @Schema(description = "Document ID") UUID id,
        @Schema(description = "Document title") String title,

        @Schema(description = "Parent document ID, null for root-level")
        UUID parentId,

        @Schema(
                description = "Space this root page is filed into; null outside a space. "
                        + "Nested pages do not repeat the space: walk to the root.")
        UUID spaceId,

        @Schema(description = "Fractional ordering key") String orderKey,

        @Schema(
                description = "Section whose personal order key this response carries: SHARED on a "
                        + "Shared-section entry. Null from the tree and list endpoints, whose orderKey is "
                        + "the projection's own order (a parent's sibling order, a space's order, or the "
                        + "caller's Private root order).")
        DocumentOrderSection section,

        @Schema(description = "Whether this document has active non-trashed children")
        boolean hasChildren,

        @Schema(description = "Whether this document has external collaborators")
        boolean hasCollaborators,

        @Schema(description = "Effective access level of the requesting user")
        DocumentAccessLevel accessLevel,

        @Schema(
                description = "Whether the requesting user holds the OWNER level here. Only Shared-section "
                        + "responses populate it, so it is absent from the other listings.")
        Boolean owner,

        @Schema(description = "Creation timestamp") OffsetDateTime createdAt,
        @Schema(description = "Last update timestamp") OffsetDateTime updatedAt,

        @Schema(description = "When the document was moved to trash, if applicable")
        OffsetDateTime deletedAt,

        @Schema(description = "When the document will be permanently removed (trash retention)")
        OffsetDateTime purgeAt,

        @Schema(description = "Page icon, null when the document has none")
        DocumentIconResponse icon,

        @Schema(description = "Cover image, null when the document has none")
        DocumentCoverResponse cover,

        @Schema(description = "Reading column width preset") DocumentPageWidth pageWidth,

        @Schema(
                description =
                        "Workspace name and icon for anonymous share pages; null on " + "authenticated and list reads")
        WorkspaceBrandingResponse workspace) {

    /**
     * Member and list projection: workspace branding is only disclosed on a public share
     * page, so everything that is not {@code GET /api/v1/documents/{id}/public} calls this
     * factory instead of passing a null branding argument at each construction.
     *
     * <p>This overload carries no space: Private and Shared pages, and every test fixture.
     */
    public static DocumentResponse withoutBranding(
            UUID id,
            String title,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt,
            OffsetDateTime deletedAt,
            OffsetDateTime purgeAt,
            DocumentIconResponse icon,
            DocumentCoverResponse cover) {
        return withoutBranding(
                id,
                title,
                parentId,
                orderKey,
                hasChildren,
                hasCollaborators,
                accessLevel,
                createdAt,
                updatedAt,
                deletedAt,
                purgeAt,
                icon,
                cover,
                null);
    }

    /** As above, carrying the space a root page is filed into. */
    public static DocumentResponse withoutBranding(
            UUID id,
            String title,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt,
            OffsetDateTime deletedAt,
            OffsetDateTime purgeAt,
            DocumentIconResponse icon,
            DocumentCoverResponse cover,
            UUID spaceId) {
        return withoutBranding(
                id,
                title,
                parentId,
                orderKey,
                hasChildren,
                hasCollaborators,
                accessLevel,
                createdAt,
                updatedAt,
                deletedAt,
                purgeAt,
                icon,
                cover,
                spaceId,
                null);
    }

    /** As above, naming the personal order namespace the key belongs to. */
    public static DocumentResponse withoutBranding(
            UUID id,
            String title,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt,
            OffsetDateTime deletedAt,
            OffsetDateTime purgeAt,
            DocumentIconResponse icon,
            DocumentCoverResponse cover,
            UUID spaceId,
            DocumentOrderSection section) {
        return withoutBranding(
                id,
                title,
                parentId,
                orderKey,
                hasChildren,
                hasCollaborators,
                accessLevel,
                createdAt,
                updatedAt,
                deletedAt,
                purgeAt,
                icon,
                cover,
                spaceId,
                section,
                null);
    }

    /**
     * As above, reporting the OWNER level. Only the Shared section answers it: the same
     * flag is true for every owner of a shared page, not just for the creator.
     */
    public static DocumentResponse withoutBranding(
            UUID id,
            String title,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt,
            OffsetDateTime deletedAt,
            OffsetDateTime purgeAt,
            DocumentIconResponse icon,
            DocumentCoverResponse cover,
            UUID spaceId,
            DocumentOrderSection section,
            Boolean owner) {
        return withoutBranding(
                id,
                title,
                parentId,
                orderKey,
                hasChildren,
                hasCollaborators,
                accessLevel,
                createdAt,
                updatedAt,
                deletedAt,
                purgeAt,
                icon,
                cover,
                spaceId,
                section,
                owner,
                DocumentPageWidth.DEFAULT);
    }

    /** As above, carrying the document's reading column width preset. */
    public static DocumentResponse withoutBranding(
            UUID id,
            String title,
            UUID parentId,
            String orderKey,
            boolean hasChildren,
            boolean hasCollaborators,
            DocumentAccessLevel accessLevel,
            OffsetDateTime createdAt,
            OffsetDateTime updatedAt,
            OffsetDateTime deletedAt,
            OffsetDateTime purgeAt,
            DocumentIconResponse icon,
            DocumentCoverResponse cover,
            UUID spaceId,
            DocumentOrderSection section,
            Boolean owner,
            DocumentPageWidth pageWidth) {
        return new DocumentResponse(
                id,
                title,
                parentId,
                spaceId,
                orderKey,
                section,
                hasChildren,
                hasCollaborators,
                accessLevel,
                owner,
                createdAt,
                updatedAt,
                deletedAt,
                purgeAt,
                icon,
                cover,
                pageWidth != null ? pageWidth : DocumentPageWidth.DEFAULT,
                null);
    }
}
