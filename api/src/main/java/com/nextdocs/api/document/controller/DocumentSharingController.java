package com.nextdocs.api.document.controller;

import static com.nextdocs.api.security.BearerTokens.rejectInvalidBearer;

import com.nextdocs.api.common.response.ApiResponse;
import com.nextdocs.api.document.dto.request.CollaboratorAccessUpdateRequest;
import com.nextdocs.api.document.dto.request.CollaboratorUpsertRequest;
import com.nextdocs.api.document.dto.request.SharingSettingsUpdateRequest;
import com.nextdocs.api.document.dto.response.AccessExplainResponse;
import com.nextdocs.api.document.dto.response.CollaboratorResponse;
import com.nextdocs.api.document.dto.response.DocumentAccessResponse;
import com.nextdocs.api.document.dto.response.SharingSettingsResponse;
import com.nextdocs.api.document.service.DocumentSharingService;
import com.nextdocs.api.document.service.DocumentSharingSettingsService;
import com.nextdocs.api.document.service.PermissionService;
import com.nextdocs.api.security.UserPrincipal;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Sharing surfaces. Every endpoint here answers 409 for a page anchored in an archived
 * space, read-only views included: the archive freezes sharing, so a settings read would
 * advertise edits the space refuses. Restore the space first.
 */
@Tag(name = "Document Sharing", description = "Document collaboration and sharing endpoints")
@RestController
@RequestMapping("/api/v1/documents")
@RequiredArgsConstructor
@SecurityRequirement(name = "bearerAuth")
public class DocumentSharingController {

    private final DocumentSharingService sharingService;
    private final DocumentSharingSettingsService settingsService;
    private final PermissionService permissionService;

    @Operation(
            summary = "List document collaborators",
            description = "Returns the owner and all collaborators for the specified document.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Collaborators returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document not found")
            })
    @GetMapping("/{id}/collaborators")
    public ResponseEntity<ApiResponse<List<CollaboratorResponse>>> listCollaborators(
            @AuthenticationPrincipal UserPrincipal principal, @PathVariable UUID id) {
        return ResponseEntity.ok(ApiResponse.ok(sharingService.listCollaborators(principal.getId(), id)));
    }

    @Operation(
            summary = "Check for sharing sources the caller cannot view",
            description = "True when the page inherits from an ancestor or space the caller cannot open. "
                    + "The roster omits those sources instead of naming them, so the panel can warn that more "
                    + "people may have access without disclosing where their access comes from.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Hidden-source flag returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document not found or roster not visible")
            })
    @GetMapping("/{id}/collaborators/hidden-sources")
    public ResponseEntity<ApiResponse<Boolean>> hasHiddenSharingSources(
            @AuthenticationPrincipal UserPrincipal principal, @PathVariable UUID id) {
        return ResponseEntity.ok(ApiResponse.ok(sharingService.hasHiddenSharingSources(principal.getId(), id)));
    }

    @Operation(
            summary = "Add or update a collaborator",
            description = "Creates or updates collaborator access for an existing workspace member on the specified "
                    + "document by email and returns the recalculated collaborator list, so a client never has to "
                    + "follow the write with a read to see inherited rows appear or disappear.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "201",
                        description = "Collaborator saved, collaborator list returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "400",
                        description = "Invalid request payload"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document or user not found")
            })
    @PostMapping("/{id}/collaborators")
    public ResponseEntity<ApiResponse<List<CollaboratorResponse>>> upsertCollaborator(
            @AuthenticationPrincipal UserPrincipal principal,
            @PathVariable UUID id,
            @Valid @RequestBody CollaboratorUpsertRequest request) {
        sharingService.upsertCollaborator(principal.getId(), id, request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(ApiResponse.ok(sharingService.listCollaborators(principal.getId(), id), "Collaborator saved."));
    }

    @Operation(
            summary = "Update collaborator access level",
            description = "Updates an existing collaborator's access level for the specified document or creates "
                    + "an override, and returns the recalculated collaborator list. Ownership is a level like "
                    + "any other: the page creator's row is updated the same way, any page owner may lower "
                    + "their own level, and a standalone page must keep at least one owner. No access is refused "
                    + "for yourself (leave the page instead), and for an owner whose access is inherited.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Collaborator access updated, collaborator list returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "400",
                        description = "Invalid request payload"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document or collaborator not found"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "409",
                        description =
                                "Last owner on a standalone page, inherited owner at No access, " + "or self No access")
            })
    @PatchMapping("/{id}/collaborators/{userId}")
    public ResponseEntity<ApiResponse<List<CollaboratorResponse>>> updateCollaboratorAccess(
            @AuthenticationPrincipal UserPrincipal principal,
            @PathVariable UUID id,
            @PathVariable UUID userId,
            @Valid @RequestBody CollaboratorAccessUpdateRequest request) {
        sharingService.updateCollaboratorAccess(principal.getId(), id, userId, request);
        return ResponseEntity.ok(ApiResponse.ok(sharingService.listCollaborators(principal.getId(), id)));
    }

    @Operation(
            summary = "Remove a collaborator",
            description = "Removes collaborator access from the specified document and returns the recalculated "
                    + "collaborator list: dropping a direct row can surface an inherited one.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Collaborator removed, collaborator list returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document or collaborator not found")
            })
    @DeleteMapping("/{id}/collaborators/{userId}")
    public ResponseEntity<ApiResponse<List<CollaboratorResponse>>> removeCollaborator(
            @AuthenticationPrincipal UserPrincipal principal, @PathVariable UUID id, @PathVariable UUID userId) {
        sharingService.removeCollaborator(principal.getId(), id, userId);
        return ResponseEntity.ok(ApiResponse.ok(sharingService.listCollaborators(principal.getId(), id)));
    }

    @Operation(
            summary = "Leave a shared document",
            description = "Removes the authenticated user's grant from the specified shared document. "
                    + "Ownership is a level like any other, so the creator leaves by the same route. The last "
                    + "owner of a standalone page cannot leave.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "204",
                        description = "Left shared document"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document or collaborator entry not found")
            })
    @DeleteMapping("/{id}/collaborators/me")
    public ResponseEntity<Void> leaveSharedDocument(
            @AuthenticationPrincipal UserPrincipal principal, @PathVariable UUID id) {
        sharingService.leaveSharedDocument(principal.getId(), id);
        return ResponseEntity.noContent().build();
    }

    @Operation(
            summary = "Get sharing settings",
            description = "Returns general access and link permissions for the specified document. "
                    + "Readable by anyone who can read the page and see its roster; updates remain "
                    + "restricted to sharing administrators.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Sharing settings returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document not found")
            })
    @GetMapping("/{id}/sharing")
    public ResponseEntity<ApiResponse<SharingSettingsResponse>> getSharingSettings(
            @AuthenticationPrincipal UserPrincipal principal, @PathVariable UUID id) {
        return ResponseEntity.ok(ApiResponse.ok(settingsService.getSharingSettings(principal.getId(), id)));
    }

    @Operation(
            summary = "Update sharing settings",
            description = "Updates general access mode and link access level for the specified document.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Sharing settings updated"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "400",
                        description = "Invalid request payload"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document not found")
            })
    @PatchMapping("/{id}/sharing")
    public ResponseEntity<ApiResponse<SharingSettingsResponse>> updateSharingSettings(
            @AuthenticationPrincipal UserPrincipal principal,
            @PathVariable UUID id,
            @Valid @RequestBody SharingSettingsUpdateRequest request) {
        return ResponseEntity.ok(ApiResponse.ok(settingsService.updateSharingSettings(principal.getId(), id, request)));
    }

    @Operation(
            summary = "Explain access",
            description = "Returns the raw identity and link levels, the winning channel, and whether "
                    + "the page is denied or only its identity channel is denied. Sharing administrators only.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Access explanation returned"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "401",
                        description = "Authentication required"),
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "404",
                        description = "Document not found")
            })
    @GetMapping("/{id}/access/explain")
    public ResponseEntity<ApiResponse<AccessExplainResponse>> explainAccess(
            @AuthenticationPrincipal UserPrincipal principal, @PathVariable UUID id) {
        permissionService.requireSharingAdminAccess(principal.getId(), id);
        return ResponseEntity.ok(ApiResponse.ok(permissionService.explainAccess(principal.getId(), id)));
    }

    @Operation(
            summary = "Get my effective access",
            description = "Returns the caller's effective access level for the specified document. "
                    + "Unauthenticated callers receive the anonymous share-link access (if any).",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Access returned")
            })
    @GetMapping("/{id}/my-access")
    public ResponseEntity<ApiResponse<DocumentAccessResponse>> myAccess(
            @AuthenticationPrincipal UserPrincipal principal,
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorization,
            @PathVariable UUID id) {
        if (principal == null) {
            rejectInvalidBearer(authorization);
            return ResponseEntity.ok(ApiResponse.ok(sharingService.accessCheckPublic(id)));
        }
        return ResponseEntity.ok(ApiResponse.ok(sharingService.getMyAccess(principal.getId(), id)));
    }

    @Operation(
            summary = "Check effective access",
            description = "Returns whether the caller can access the specified document and at what level. "
                    + "Unauthenticated callers are evaluated against share-link (general access) grants, "
                    + "including inherited ancestor links, so guest realtime connections can be gated here.",
            responses = {
                @io.swagger.v3.oas.annotations.responses.ApiResponse(
                        responseCode = "200",
                        description = "Access check returned")
            })
    @GetMapping("/{id}/access-check")
    public ResponseEntity<ApiResponse<DocumentAccessResponse>> accessCheck(
            @AuthenticationPrincipal UserPrincipal principal,
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorization,
            @PathVariable UUID id) {
        if (principal == null) {
            rejectInvalidBearer(authorization);
            return ResponseEntity.ok(ApiResponse.ok(sharingService.accessCheckPublic(id)));
        }
        return ResponseEntity.ok(ApiResponse.ok(sharingService.accessCheck(principal.getId(), id)));
    }
}
