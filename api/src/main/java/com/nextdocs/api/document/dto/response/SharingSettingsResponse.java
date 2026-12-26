package com.nextdocs.api.document.dto.response;

import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentGeneralAccessMode;
import com.nextdocs.api.document.entity.DocumentWorkspaceAccessMode;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.OffsetDateTime;
import java.util.UUID;

@Schema(description = "Document sharing settings")
public record SharingSettingsResponse(
        @Schema(description = "General access mode") DocumentGeneralAccessMode generalAccessMode,

        @Schema(description = "Access level for share links")
        DocumentAccessLevel linkAccessLevel,

        @Schema(description = "Whether an active share link exists")
        boolean hasActiveLink,

        @Schema(description = "Whether general access is inherited from an ancestor")
        boolean inherited,

        @Schema(description = "ID of the ancestor document from which general access is inherited")
        UUID inheritedFromId,

        @Schema(description = "Title of the ancestor document from which general access is inherited")
        String inheritedFromTitle,

        @Schema(
                description = "Whether this document blocks share-link inheritance for itself and "
                        + "its descendants (general-access analogue of a NO_ACCESS breakpoint). "
                        + "This is the effective state, not an echo of the request: a block that "
                        + "would shadow no ancestor link grant is normalized away and reports false.")
        boolean linkInheritBlocked,

        @Schema(description = "When the own share link lapses; null when it does not")
        OffsetDateTime linkExpiresAt,

        @Schema(description = "General access for signed-in workspace members")
        DocumentWorkspaceAccessMode workspaceAccessMode,

        @Schema(description = "Access level for signed-in workspace members")
        DocumentAccessLevel workspaceAccessLevel,

        @Schema(description = "Whether this document blocks inherited workspace-member access")
        boolean workspaceInheritBlocked,

        @Schema(description = "Whether workspace-member access is inherited from an ancestor")
        boolean workspaceInherited,

        @Schema(
                description = "What supplies the inherited workspace-member access: an ancestor page,"
                        + " or the space that anchors the page. Null when nothing is inherited or the"
                        + " caller may not see the source.")
        SharingSourceKind workspaceInheritedFromKind,

        @Schema(description = "ID of the ancestor page or space that provides workspace-member access")
        UUID workspaceInheritedFromId,

        @Schema(description = "Title of the ancestor page or name of the space that provides workspace-member access")
        String workspaceInheritedFromTitle,

        @Schema(
                description = "Access level of the nearest reachable ancestor link, even when this"
                        + " page overrides or blocks it or the caller may not see the source")
        DocumentAccessLevel inheritedLinkAccessLevel,

        @Schema(description = "Expiry of the nearest reachable ancestor link, compared by instant")
        OffsetDateTime inheritedLinkExpiresAt,

        @Schema(
                description = "Access level inherited on the workspace-member channel from the"
                        + " nearest ancestor page or anchoring public space")
        DocumentAccessLevel workspaceInheritedAccessLevel) {

    public SharingSettingsResponse(
            DocumentGeneralAccessMode generalAccessMode, DocumentAccessLevel linkAccessLevel, boolean hasActiveLink) {
        this(
                generalAccessMode,
                linkAccessLevel,
                hasActiveLink,
                false,
                null,
                null,
                false,
                null,
                null,
                null,
                false,
                false,
                null,
                null,
                null,
                null,
                null,
                null);
    }

    public SharingSettingsResponse(
            DocumentGeneralAccessMode generalAccessMode,
            DocumentAccessLevel linkAccessLevel,
            boolean hasActiveLink,
            boolean inherited,
            UUID inheritedFromId,
            String inheritedFromTitle,
            boolean linkInheritBlocked) {
        this(
                generalAccessMode,
                linkAccessLevel,
                hasActiveLink,
                inherited,
                inheritedFromId,
                inheritedFromTitle,
                linkInheritBlocked,
                null,
                null,
                null,
                false,
                false,
                null,
                null,
                null,
                null,
                null,
                null);
    }
}
