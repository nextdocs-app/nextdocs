package com.nextdocs.api.document.dto.request;

import com.nextdocs.api.document.entity.DocumentPageWidth;
import com.nextdocs.api.pageicon.dto.request.PageIconRequest;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.constraints.Size;

@Schema(description = "Request body for updating document metadata")
public record DocumentUpdateRequest(
        @Schema(description = "Document title") @Size(max = 255, message = "Title must be at most 255 characters")
        String title,

        @Schema(
                description = "Page icon assignment. Absent leaves the icon unchanged; "
                        + "a value with a null type clears it.")
        PageIconRequest icon,

        @Schema(
                description = "Cover image assignment. Absent leaves the cover unchanged; "
                        + "a value with a null type clears it.")
        DocumentCoverRequest cover,

        @Schema(description = "Reading column width preset. Absent leaves the width unchanged.")
        DocumentPageWidth pageWidth) {}
