package com.nextdocs.api.document.service;

import static com.nextdocs.api.document.config.DocumentProperties.MAX_TREE_DEPTH;

import com.nextdocs.api.attachment.service.AttachmentService;
import com.nextdocs.api.comment.service.CommentCleanup;
import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.document.config.DocumentProperties;
import com.nextdocs.api.document.dto.request.DocumentCreateRequest;
import com.nextdocs.api.document.dto.request.DocumentUpdateRequest;
import com.nextdocs.api.document.dto.response.BreadcrumbSpaceResponse;
import com.nextdocs.api.document.dto.response.DocumentBreadcrumbResponse;
import com.nextdocs.api.document.dto.response.DocumentIconCoverMapper;
import com.nextdocs.api.document.dto.response.DocumentResponse;
import com.nextdocs.api.document.dto.response.DocumentResponses;
import com.nextdocs.api.document.entity.AccessGrant;
import com.nextdocs.api.document.entity.AccessGrantEffect;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.entity.DocumentOrderSection;
import com.nextdocs.api.document.entity.DocumentPageWidth;
import com.nextdocs.api.document.entity.UserDocumentOrder;
import com.nextdocs.api.document.repository.AccessGrantRepository;
import com.nextdocs.api.document.repository.DocumentRepository;
import com.nextdocs.api.document.repository.UserDocumentOrderRepository;
import com.nextdocs.api.document.repository.UserSharedOrderRepository;
import com.nextdocs.api.document.util.FractionalIndex;
import com.nextdocs.api.document.util.OrderPositionConflict;
import com.nextdocs.api.pageicon.dto.response.PageIconResponse;
import com.nextdocs.api.realtime.client.YhubClient;
import com.nextdocs.api.realtime.entity.YhubPurgeOutbox;
import com.nextdocs.api.realtime.event.DocumentAccessChangedEvent;
import com.nextdocs.api.realtime.event.DocumentPurgedEvent;
import com.nextdocs.api.realtime.repository.YhubPurgeOutboxRepository;
import com.nextdocs.api.search.event.DocumentSearchTitleChangedEvent;
import com.nextdocs.api.space.entity.Space;
import com.nextdocs.api.space.service.SpaceAccessService;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.user.repository.UserRepository;
import com.nextdocs.api.workspace.dto.response.WorkspaceBrandingResponse;
import com.nextdocs.api.workspace.entity.Workspace;
import com.nextdocs.api.workspace.service.WorkspaceService;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Slf4j
@Service
@RequiredArgsConstructor
public class DocumentService {

    public record CreateDocumentResult(DocumentResponse document, boolean created) {}

    private static final int MAX_CREATE_ATTEMPTS = 3;
    private static final int MAX_RESTORE_ATTEMPTS = 3;

    // Expired-trash roots purged per transaction. Bounds the attachment key list and the
    // tree walk held in memory during one purge run; each batch commits independently.
    private static final int PURGE_ROOTS_PER_BATCH = 100;

    // Anonymous public child listings fan out to per-row resolve_public_access CTEs;
    // an unauthenticated caller must not be able to ask for thousands of rows per request.
    static final int MAX_PUBLIC_CHILDREN_PAGE_SIZE = 50;

    // Mirrors documents.title VARCHAR(255) in V2 and the DTOs' @Size bound.
    static final int MAX_TITLE_LENGTH = 255;

    /**
     * The room key the realtime broker accepts, mirrored from its UUID_REGEX.
     *
     * The broker keys a room by the exact docid string and admits only versions 1-5
     * with an RFC 4122 variant. A client-generated v6-v8 id would create a document
     * whose room can never open a socket, so the create is rejected while the caller
     * can still retry with a usable id.
     */
    private static final Pattern REALTIME_DOCUMENT_ID =
            Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$");

    private final DocumentRepository documentRepository;
    private final AccessGrantRepository accessGrantRepository;
    private final UserDocumentOrderRepository userDocumentOrderRepository;
    private final UserSharedOrderRepository userSharedOrderRepository;
    private final AccessGrantSyncService accessGrantSyncService;
    private final SharedSectionService sharedSectionService;
    private final UserRepository userRepository;
    private final DocumentProperties documentProperties;
    private final PermissionService permissionService;
    private final DocumentListQueryHelper queryHelper;
    private final AttachmentService attachmentService;
    private final CommentCleanup commentCleanup;
    private final DocumentIconCoverApplier iconCoverApplier;
    private final WorkspaceService workspaceService;
    private final SpaceAccessService spaceAccessService;
    private final YhubPurgeOutboxRepository yhubPurgeOutboxRepository;
    private final YhubClient yhubClient;

    /**
     * Required, not optional: an instance built without a publisher silently skips the
     * access-changed and purged events, leaving open sockets authorized until the next
     * sweep. Constructor injection makes that a startup failure instead.
     */
    private final ApplicationEventPublisher eventPublisher;

    @Autowired
    @Lazy
    private DocumentService selfProxy;

    public CreateDocumentResult create(UUID userId, DocumentCreateRequest request) {
        int attempt = 0;
        while (true) {
            try {
                return selfProxy != null ? selfProxy.insertDocument(userId, request) : insertDocument(userId, request);
            } catch (DataIntegrityViolationException ex) {
                if (request.id() != null) {
                    Document existing =
                            documentRepository.findById(request.id()).orElse(null);
                    if (existing != null) {
                        return existingDocumentForCreate(existing, userId);
                    }
                }
                // Retrying only helps a duplicate position. A NOT NULL or foreign-key
                // failure fails the same way three times and then surfaces as a stale
                // position, which points the caller at the wrong problem.
                if (!OrderPositionConflict.isRetryable(ex)) {
                    throw ex;
                }
                attempt++;
                if (attempt >= MAX_CREATE_ATTEMPTS) {
                    throw new ApiException(
                            ErrorCode.CONFLICT, "Could not assign a unique tree position. Please retry.");
                }
            }
        }
    }

    /**
     * Idempotent handling when a client-provided ID already exists. Anyone who still
     * holds access gets the existing document back; strangers get a conflict.
     */
    private CreateDocumentResult existingDocumentForCreate(Document existing, UUID userId) {
        if (existing.getDeletedAt() != null) {
            throw new ApiException(
                    ErrorCode.CONFLICT,
                    "A trashed document already exists with this ID. Restore or permanently delete it first.");
        }
        if (permissionService.resolveAccess(userId, existing.getId()) == null) {
            throw new ApiException(ErrorCode.CONFLICT, "A document already exists with this ID.");
        }
        return new CreateDocumentResult(toResponse(existing, userId), false);
    }

    @Transactional
    public CreateDocumentResult insertDocument(UUID userId, DocumentCreateRequest request) {
        // Pure request validation first: a page cannot be rooted in a space and nested under
        // a parent at once, and rejecting it needs no lookup.
        if (request.spaceId() != null && request.parentId() != null) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED,
                    "A page cannot be created inside a space and under a parent at once; "
                            + "create it at the space root and nest it there.");
        }
        if (request.id() != null
                && !REALTIME_DOCUMENT_ID.matcher(request.id().toString()).matches()) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED,
                    "Document ID must be a UUID version 1 through 5 with an RFC 4122 variant.");
        }
        User user = userRepository.findById(userId).orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));
        // Decode before any database work: invalid base64 must not create a row.
        byte[] initialState = decodeBase64State(request.yjsState());

        UUID documentId = request.id() != null ? request.id() : UUID.randomUUID();

        if (request.id() != null) {
            Document existing = documentRepository.findById(documentId).orElse(null);
            if (existing != null) {
                return existingDocumentForCreate(existing, userId);
            }
            // A purge outbox row is the permanent reservation for this id. Yhub keeps a
            // hard tombstone after a purge, so a room recreated under the same id could
            // never accept content again. Completed rows are therefore never pruned, and
            // both a pending and a completed row block reuse with a permanent verdict:
            // the offline create queue must stop retrying a rejected id.
            if (yhubPurgeOutboxRepository.existsByDocumentId(documentId)) {
                throw new ApiException(
                        ErrorCode.CONFLICT, "This document ID was permanently deleted and cannot be reused.");
            }
        }

        Document parent = null;
        String siblingOrderKey = null;
        Space space = null;
        if (request.spaceId() != null) {
            // Creating content is content write, so a workspace admin who is not a space
            // member is not exempt: the space grant has to allow editing.
            space = spaceAccessService.requireEdit(userId, request.spaceId()).space();
        }
        if (request.parentId() != null) {
            parent = permissionService.requireEditAccess(userId, request.parentId());
            // The purge walk, breadcrumbs, and access resolution all assume chains of
            // at most MAX_TREE_DEPTH documents; reject the nesting here instead of
            // letting an over-deep subtree wedge the nightly trash purge.
            int parentAncestors =
                    documentRepository.findAncestorChainIds(parent.getId()).size();
            if (parentAncestors >= MAX_TREE_DEPTH - 1) {
                throw tooDeep();
            }
            siblingOrderKey = resolveInitialSiblingOrderKey(
                    request.parentId(), request.prevSiblingId(), request.nextSiblingId(), documentId);
        } else if (space != null) {
            // Space-root pages share one order for every member, so the key lives on the
            // document just like a nested page's key, not in the caller's personal table.
            siblingOrderKey = resolveInitialSpaceSiblingOrderKey(
                    space.getId(), request.prevSiblingId(), request.nextSiblingId(), documentId);
        }

        Space targetSpace = space != null ? space : (parent != null ? permissionService.resolveSpace(parent) : null);
        Workspace workspace = targetSpace != null
                ? targetSpace.getWorkspace()
                : (parent != null && parent.getWorkspace() != null
                        ? parent.getWorkspace()
                        : workspaceService.requireWorkspaceForStandaloneCreate(userId));

        Document document = Document.builder()
                .id(documentId)
                // Creator attribution is the real caller; access comes from the grant
                // written below, never from this column.
                .creator(user)
                .title(normalizeTitle(request.title()))
                .parent(parent)
                .space(space)
                .workspace(workspace)
                .siblingOrderKey(siblingOrderKey)
                .pageWidth(request.pageWidth() != null ? request.pageWidth() : DocumentPageWidth.DEFAULT)
                .build();

        iconCoverApplier.applyIconForCreate(document, request.icon());
        iconCoverApplier.applyCoverForCreate(document, request.cover());

        Document saved = documentRepository.saveAndFlush(document);

        // A standalone root's creator owns it through a real grant row; space content
        // takes its access from the space and nested pages from their ancestors.
        if (space == null && parent == null) {
            accessGrantSyncService.upsertUserGrant(saved, user, DocumentAccessLevel.OWNER, user);
        }

        // After commit, not here: search is derived, so an index failure must never roll
        // back a create. The listener also gives a brand-new page a searchable title
        // before its first compaction.
        eventPublisher.publishEvent(new DocumentSearchTitleChangedEvent(saved.getId()));

        if (parent == null) {
            // A space page's sidebar position comes from the shared key above. Its personal
            // row only matters if the page is later detached, so it is placed at the top of
            // the caller's private navigation instead of using the space siblings' keys.
            String userOrderKey = space != null
                    ? resolveInitialUserOrderKey(userId, null, null, documentId)
                    : resolveInitialUserOrderKey(userId, request.prevSiblingId(), request.nextSiblingId(), documentId);
            UserDocumentOrder udo = UserDocumentOrder.builder()
                    .user(user)
                    .document(saved)
                    .orderKey(userOrderKey)
                    .build();
            userDocumentOrderRepository.saveAndFlush(udo);
        }

        // Yhub owns content; applying the initial update is the only content write this
        // endpoint performs. It runs after every row write so a failed seed rolls back
        // the whole create and the offline queue can retry its only copy.
        //
        // The seed holds this transaction open for the Yhub round trip (up to the
        // client's 5s timeout), so create throughput is bounded by Yhub's latency and
        // the document row lock lives for the same window. Accepted: the alternative is
        // a create that commits a document whose content seed can fail permanently,
        // which is exactly the state the offline queue cannot repair. Revisit only if
        // create throughput becomes a measured problem.
        seedInitialContent(saved.getId(), initialState);

        return new CreateDocumentResult(toResponse(saved, userId), true);
    }

    @Transactional(readOnly = true)
    public Page<DocumentResponse> list(
            UUID userId, String parentId, String scope, Boolean trashed, String spaceId, Pageable pageable) {
        return queryHelper.list(userId, parentId, scope, trashed, spaceId, pageable);
    }

    @Transactional(readOnly = true)
    public DocumentResponse get(UUID userId, UUID documentId, boolean includeTrashed) {
        Document document;
        if (includeTrashed) {
            document = documentRepository.findById(documentId).orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));

            if (document.getDeletedAt() != null) {
                // Document is in trash - readable (read-only) for anyone who held any
                // pre-trash access; restore/purge remain EDIT-gated elsewhere.
                DocumentAccessLevel access = permissionService.resolveTrashAccess(userId, documentId);
                if (access == null) {
                    throw new ApiException(ErrorCode.NOT_FOUND);
                }
            } else {
                // Active document - check if user has access
                DocumentAccessLevel access = permissionService.resolveAccess(userId, documentId);
                if (access == null) {
                    throw new ApiException(ErrorCode.NOT_FOUND);
                }
            }
        } else {
            document = permissionService.requireReadAccess(userId, documentId);
        }
        return toResponse(document, userId);
    }

    @Transactional(readOnly = true)
    public DocumentResponse getPublic(UUID documentId) {
        Document document = documentRepository
                .findByIdAndDeletedAtIsNull(documentId)
                .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));

        DocumentAccessLevel publicAccess = permissionService.resolvePublicAccess(documentId);
        if (publicAccess == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }

        return toResponse(
                document,
                null,
                publicAccess,
                workspaceService.findPublicBranding().orElse(null));
    }

    @Transactional(readOnly = true)
    public Page<DocumentResponse> listPublicChildren(UUID parentId, Pageable pageable) {
        Document parent = documentRepository
                .findByIdAndDeletedAtIsNull(parentId)
                .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));

        if (permissionService.resolvePublicAccess(parentId) == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }

        Pageable clampedPageable = clampPageSize(pageable, MAX_PUBLIC_CHILDREN_PAGE_SIZE);
        Page<Document> page = documentRepository.findPublicChildren(parent.getId(), clampedPageable);
        if (page.isEmpty()) {
            return Page.empty(clampedPageable);
        }

        List<Document> children = page.getContent();
        List<UUID> childIds = children.stream().map(Document::getId).toList();

        Map<UUID, Long> childCounts = fetchPublicChildCounts(childIds);
        Map<UUID, DocumentAccessLevel> accessLevels = permissionService.resolvePublicAccessBatch(childIds);
        // Parent links in one query instead of one lazy select per child.
        Map<UUID, UUID> parentById = new HashMap<>();
        for (Object[] row : documentRepository.findParentIdsByIdIn(childIds)) {
            Object rawParent = row[1];
            parentById.put(
                    (UUID) row[0],
                    rawParent instanceof UUID u
                            ? u
                            : (rawParent != null ? UUID.fromString(rawParent.toString()) : null));
        }

        return page.map(child -> {
            boolean hasChildren = childCounts.getOrDefault(child.getId(), 0L) > 0;
            boolean hasCollaborators = false;
            DocumentAccessLevel accessLevel = accessLevels.get(child.getId());
            OffsetDateTime deletedAt = child.getDeletedAt();
            OffsetDateTime purgeAt =
                    deletedAt != null ? deletedAt.plusDays(documentProperties.getTrashRetentionDays()) : null;

            return DocumentResponses.of(
                    child,
                    parentById.getOrDefault(child.getId(), parentId),
                    child.getSiblingOrderKey(),
                    hasChildren,
                    hasCollaborators,
                    accessLevel,
                    deletedAt,
                    purgeAt);
        });
    }

    private Map<UUID, Long> fetchPublicChildCounts(Collection<UUID> docIds) {
        if (docIds.isEmpty()) return Map.of();
        Map<UUID, Long> childCounts = new HashMap<>();
        for (Object[] row : documentRepository.countPublicChildrenByParentIds(docIds)) {
            if (row[0] != null && row[1] != null) {
                UUID pId = row[0] instanceof UUID u ? u : UUID.fromString(row[0].toString());
                long count = ((Number) row[1]).longValue();
                childCounts.put(pId, count);
            }
        }
        return childCounts;
    }

    private static Pageable clampPageSize(Pageable pageable, int maxSize) {
        if (pageable == null) {
            return PageRequest.of(0, maxSize);
        }
        // PUBLIC_CHILDREN_SQL pins its own ORDER BY, so any client-supplied
        // sort must be dropped; native queries would otherwise apply it.
        return PageRequest.of(pageable.getPageNumber(), Math.min(pageable.getPageSize(), maxSize));
    }

    private Map<UUID, Long> fetchChildCounts(Collection<UUID> docIds) {
        if (docIds.isEmpty()) return Map.of();
        Map<UUID, Long> childCounts = new HashMap<>();
        for (Object[] row : documentRepository.countNonTrashedChildrenByParentIds(docIds)) {
            if (row[0] != null && row[1] != null) {
                UUID pId = row[0] instanceof UUID u ? u : UUID.fromString(row[0].toString());
                long count = ((Number) row[1]).longValue();
                childCounts.put(pId, count);
            }
        }
        return childCounts;
    }

    /**
     * Anonymous metadata save for share links. Anyone holding a link whose effective
     * (possibly inherited) access allows editing may persist the title without signing
     * in — the link UUID itself is the capability, like polished self-hostable docs
     * (Docmost/Outline public edit links). Comment-only and view-only links cannot save
     * here; comments still sync live over the realtime channel where per-key write
     * guards apply.
     *
     * <p>Content is not written here: Yhub owns the document body, and a REST snapshot
     * write would race the websocket the guest is editing through, silently replacing
     * live edits with a stale base64 blob.
     */
    @Transactional
    public DocumentResponse updatePublic(UUID documentId, DocumentUpdateRequest request) {
        Document document = loadActiveForMetadataUpdate(documentId);

        DocumentAccessLevel access = permissionService.resolvePublicAccess(documentId);
        if (access == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }
        if (!access.allowsEdit()) {
            throw new ApiException(ErrorCode.FORBIDDEN);
        }

        boolean titleChanged = false;
        if (request.title() != null) {
            String title = normalizeTitle(request.title());
            titleChanged = !title.equals(document.getTitle());
            document.setTitle(title);
        }

        iconCoverApplier.applyIcon(document, request.icon());
        iconCoverApplier.applyCover(document, request.cover());
        if (request.pageWidth() != null) {
            document.setPageWidth(request.pageWidth());
        }

        Document saved = documentRepository.save(document);
        // An icon or cover save is not a title change; rebuilding the tsvector over the
        // whole body for a colour would be pure amplification.
        if (titleChanged) {
            eventPublisher.publishEvent(new DocumentSearchTitleChangedEvent(saved.getId()));
        }
        // The EDIT gate above already resolved the public level: reuse it instead
        // of resolving a second time inside toResponse.
        return toResponse(saved, null, access);
    }

    /**
     * Ancestors the caller may see, stopping at the first denied node.
     *
     * <p>Search needs the same rule for a page of hits in one query; if this walk changes,
     * {@code DocumentSearchRepository.BREADCRUMB_SQL} has to change with it.
     */
    @Transactional(readOnly = true)
    public List<DocumentBreadcrumbResponse> getBreadcrumbs(UUID userId, UUID documentId) {
        Document target =
                documentRepository.findById(documentId).orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));
        DocumentAccessLevel currentAccess = target.getDeletedAt() != null
                ? permissionService.resolveTrashAccess(userId, documentId)
                : permissionService.resolveAccess(userId, documentId);
        if (currentAccess == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }

        // Fixed query count whatever the depth: one ancestor-chain query, one
        // entity load, and one access batch per scope (active/trash).
        List<UUID> chainIds = documentRepository.findAncestorChainIds(documentId);
        List<UUID> allIds = new ArrayList<>(chainIds.size() + 1);
        allIds.add(documentId);
        allIds.addAll(chainIds);
        Map<UUID, Document> docsById = new HashMap<>();
        for (Document doc : documentRepository.findAllById(allIds)) {
            docsById.put(doc.getId(), doc);
        }
        Map<UUID, DocumentAccessLevel> accessById = permissionService.resolveAccessBatch(userId, allIds);
        Map<UUID, DocumentAccessLevel> trashAccessById = permissionService.resolveTrashAccessBatch(userId, allIds);
        BreadcrumbSpaceResponse space = resolveBreadcrumbSpace(userId, docsById.values());

        List<DocumentBreadcrumbResponse> path = new ArrayList<>();
        List<UUID> orderedIds = new ArrayList<>(allIds);
        int depth = 0;
        for (int i = 0; i < orderedIds.size(); i++) {
            UUID currentId = orderedIds.get(i);
            if (depth >= MAX_TREE_DEPTH) {
                break;
            }
            Document current = docsById.get(currentId);
            if (current == null) {
                break;
            }
            DocumentAccessLevel level =
                    current.getDeletedAt() != null ? trashAccessById.get(currentId) : accessById.get(currentId);
            if (level == null && !currentId.equals(documentId)) {
                break;
            }
            if (currentId.equals(documentId)) {
                level = currentAccess;
            }
            UUID parentId = null;
            int currentIndex = i;
            if (currentIndex + 1 < orderedIds.size()) {
                UUID candidateParentId = orderedIds.get(currentIndex + 1);
                Document candidateParent = docsById.get(candidateParentId);
                if (candidateParent != null) {
                    DocumentAccessLevel parentLevel = candidateParent.getDeletedAt() != null
                            ? trashAccessById.get(candidateParentId)
                            : accessById.get(candidateParentId);
                    if (parentLevel != null) {
                        parentId = candidateParentId;
                    }
                }
            }

            path.add(new DocumentBreadcrumbResponse(
                    current.getId(),
                    formatBreadcrumbTitle(current.getTitle()),
                    DocumentIconCoverMapper.toIconResponse(current),
                    parentId,
                    current.getSiblingOrderKey(),
                    level,
                    current.getCreatedAt(),
                    current.getUpdatedAt(),
                    space));

            if (parentId == null) {
                break;
            }
            depth++;
        }
        Collections.reverse(path);
        return path;
    }

    /**
     * Breadcrumbs for an anonymous share-link viewer.
     *
     * <p>The space is never named here: the viewer holds no workspace identity, so every
     * space is one they cannot open. A public page published out of a space must not
     * disclose that space's name or icon to whoever has the link.
     */
    @Transactional(readOnly = true)
    public List<DocumentBreadcrumbResponse> getPublicBreadcrumbs(UUID documentId) {
        Document target = documentRepository
                .findByIdAndDeletedAtIsNull(documentId)
                .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));

        DocumentAccessLevel currentAccess = permissionService.resolvePublicAccess(documentId);
        if (currentAccess == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }

        List<UUID> chainIds = documentRepository.findAncestorChainIds(documentId);
        List<UUID> allIds = new ArrayList<>(chainIds.size() + 1);
        allIds.add(documentId);
        allIds.addAll(chainIds);
        Map<UUID, Document> docsById = new HashMap<>();
        for (Document doc : documentRepository.findAllById(allIds)) {
            if (doc.getDeletedAt() == null) {
                docsById.put(doc.getId(), doc);
            }
        }
        Map<UUID, DocumentAccessLevel> publicAccessById = permissionService.resolvePublicAccessBatch(allIds);

        List<DocumentBreadcrumbResponse> path = new ArrayList<>();
        int depth = 0;
        for (int i = 0; i < allIds.size(); i++) {
            UUID currentId = allIds.get(i);
            if (depth >= MAX_TREE_DEPTH) {
                break;
            }
            Document current = docsById.get(currentId);
            if (current == null) {
                break;
            }
            DocumentAccessLevel level = currentId.equals(documentId) ? currentAccess : publicAccessById.get(currentId);
            if (level == null) {
                break;
            }
            UUID parentId = null;
            int currentIndex = i;
            if (currentIndex + 1 < allIds.size()) {
                UUID candidateParentId = allIds.get(currentIndex + 1);
                if (publicAccessById.get(candidateParentId) != null && docsById.containsKey(candidateParentId)) {
                    parentId = candidateParentId;
                }
            }

            path.add(new DocumentBreadcrumbResponse(
                    current.getId(),
                    formatBreadcrumbTitle(current.getTitle()),
                    DocumentIconCoverMapper.toIconResponse(current),
                    parentId,
                    current.getSiblingOrderKey(),
                    level,
                    current.getCreatedAt(),
                    current.getUpdatedAt(),
                    null));

            if (parentId == null) {
                break;
            }
            depth++;
        }

        Collections.reverse(path);
        return path;
    }

    @Transactional
    public DocumentResponse update(UUID userId, UUID documentId, DocumentUpdateRequest request) {
        Document document = loadForMetadataUpdate(documentId);

        if (document.getDeletedAt() != null) {
            // Users with any pre-trash access recognize the document; nobody may edit it in trash.
            if (permissionService.resolveTrashAccess(userId, documentId) != null) {
                throw new ApiException(ErrorCode.CONFLICT, "Cannot update a document in trash. Restore it first.");
            }
            throw new ApiException(ErrorCode.NOT_FOUND);
        }

        // Active document: require edit access
        DocumentAccessLevel access = permissionService.resolveAccess(userId, documentId);
        if (access == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }
        if (!access.allowsEdit()) {
            throw new ApiException(ErrorCode.FORBIDDEN);
        }

        boolean titleChanged = false;
        if (request.title() != null) {
            String title = normalizeTitle(request.title());
            titleChanged = !title.equals(document.getTitle());
            document.setTitle(title);
        }

        iconCoverApplier.applyIcon(document, request.icon());
        iconCoverApplier.applyCover(document, request.cover());
        if (request.pageWidth() != null) {
            document.setPageWidth(request.pageWidth());
        }

        Document saved = documentRepository.save(document);
        // Only a real rename needs the title vector rebuilt; icon and cover saves must
        // not re-index the body.
        if (titleChanged) {
            eventPublisher.publishEvent(new DocumentSearchTitleChangedEvent(saved.getId()));
        }
        return toResponse(saved, userId);
    }

    /**
     * Loads a document under a pessimistic row lock so the metadata groups written by
     * {@link #update} (icon, cover, page width) persist atomically instead of interleaving
     * under {@code @DynamicUpdate}. The plain lookup is only a fallback for the empty
     * result: JPA returns the existing row from the locked query.
     */
    private Document loadForMetadataUpdate(UUID documentId) {
        return documentRepository
                .findByIdForOwnershipUpdate(documentId)
                .or(() -> documentRepository.findById(documentId))
                .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));
    }

    /**
     * Active-row variant of {@link #loadForMetadataUpdate}. A locked row found in trash
     * still answers NOT_FOUND, matching {@code updatePublic}'s public-link semantics.
     */
    private Document loadActiveForMetadataUpdate(UUID documentId) {
        Optional<Document> locked = documentRepository.findByIdForOwnershipUpdate(documentId);
        if (locked.isPresent()) {
            Document document = locked.get();
            if (document.getDeletedAt() != null) {
                throw new ApiException(ErrorCode.NOT_FOUND);
            }
            return document;
        }
        return documentRepository
                .findByIdAndDeletedAtIsNull(documentId)
                .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));
    }

    @Transactional
    public void delete(UUID userId, UUID documentId, boolean permanent) {
        if (permanent) {
            // Verify the explicit resource ID against the caller's permission chain before purging.
            Document document = permissionService.requireTrashEditAccess(userId, documentId);
            if (document.getDeletedAt() == null) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED,
                        "Permanent delete is only allowed for documents already in trash.");
            }
            if (document.getParent() != null && document.getParent().getDeletedAt() != null) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED,
                        "Cannot permanently delete a child of a trashed document directly. Delete the parent document instead.");
            }

            purgeSubtrees(List.of(documentId));
            return;
        }

        Document document = permissionService.requireEditAccess(userId, documentId);
        trashSubtree(document);
    }

    /**
     * Soft-deletes a page and its active descendants. {@link #delete} runs the permission
     * check and owns the transaction, so this must stay inside that call.
     */
    private void trashSubtree(Document document) {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        document.setDeletedAt(now);
        userDocumentOrderRepository.deleteByDocument_Id(document.getId());
        documentRepository.save(document);

        // Cascade soft delete to all active descendants
        List<Document> descendants = collectAllDescendants(document.getId());
        for (Document descendant : descendants) {
            if (descendant.getDeletedAt() == null) {
                descendant.setDeletedAt(now);
                userDocumentOrderRepository.deleteByDocument_Id(descendant.getId());
                documentRepository.save(descendant);
            }
        }
        // The whole subtree changed state: every descendant socket has to re-authorize.
        eventPublisher.publishEvent(new DocumentAccessChangedEvent(document.getId()));
    }

    /**
     * Files a root page into a space. Requires EDIT on the page and space administration:
     * moving a page into a space changes who can read it, which is a sharing decision.
     * The owner keeps the page; access to it now flows from the space. The caller must
     * hold the space row lock ({@code SpaceService.attachPage} does), so an archive or
     * delete cannot commit between this gate and the write.
     */
    @Transactional
    public DocumentResponse assignSpace(UUID userId, UUID documentId, UUID spaceId) {
        // Gate the space before the page: an archived space must answer 409, not the
        // page's capped VIEW grant answering 403 for a change the space itself forbids.
        Space space =
                spaceAccessService.requireActiveAdministration(userId, spaceId).space();
        Document document = permissionService.requireEditAccess(userId, documentId);
        if (document.getParent() != null) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED,
                    "Only root pages can live in a space. Move the page to the root first.");
        }
        if (document.getSpace() != null) {
            if (document.getSpace().getId().equals(spaceId)) {
                return toResponse(document, userId);
            }
            throw new ApiException(ErrorCode.CONFLICT, "The page already belongs to another space.");
        }
        // Append inside the space's shared order. The page may have carried a sibling key
        // from a space it left earlier, but only the unique active keys of this space matter.
        String maxKey = documentRepository
                .findMaxSpaceSiblingOrderKey(spaceId, documentId)
                .filter(FractionalIndex::isValidOrderKey)
                .orElse(null);
        // Workspaces are single-tenant per instance (V19), so the document and space
        // share the same workspace; subtree workspace IDs are already consistent.
        document.setSpace(space);
        document.setWorkspace(space.getWorkspace());
        document.setSiblingOrderKey(FractionalIndex.keyBetween(maxKey, null));
        return toResponse(documentRepository.save(document), userId);
    }

    /**
     * Detaches a page from the space it names, returning it to the owner's Private
     * section. Requires EDIT on the page and administration of that space; the caller
     * must hold the space row lock ({@code SpaceService.detachPage} does).
     */
    @Transactional
    public void clearSpace(UUID userId, UUID documentId, UUID spaceId) {
        // Same ordering as assignSpace: the space-state answer (409) wins over the
        // page-level grant check for a change the archived space forbids.
        spaceAccessService.requireActiveAdministration(userId, spaceId);
        Document document = permissionService.requireEditAccess(userId, documentId);
        if (document.getSpace() == null || !document.getSpace().getId().equals(spaceId)) {
            throw new ApiException(ErrorCode.NOT_FOUND, "The page is not in this space.");
        }
        document.setSpace(null);
        // Root-page ordering outside a space is the caller's personal navigation row,
        // so the shared key has no meaning once the page is detached.
        document.setSiblingOrderKey(null);
        documentRepository.save(document);
        // Leaving a space turns space content into a standalone root, so the page needs an
        // OWNER row; the space grant no longer applies. Preserve the owner the page already
        // has: creator attribution is not authority, and re-granting the creator would
        // undo a demotion or a No access row. Only a page with no OWNER left gets one, and
        // then the administrator performing the detach holds it, matching the anonymous
        // create fallback that kept the page from landing ownerless.
        User owner = accessGrantRepository.findPositiveUserGrantsByDocumentId(documentId).stream()
                .filter(grant -> grant.getAccessLevel() == DocumentAccessLevel.OWNER)
                .map(AccessGrant::getUser)
                .findFirst()
                .orElse(null);
        if (owner == null) {
            // The creator object is attribution, not a restored grant: use it only when
            // the detaching administrator is that same account, never to resurrect a
            // demoted or removed creator.
            owner = document.getCreator();
            if (owner == null || !owner.getId().equals(userId)) {
                owner = userRepository.findById(userId).orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND));
            }
            accessGrantSyncService.upsertUserGrant(document, owner, DocumentAccessLevel.OWNER, owner);
        }
        // The page lands in the owner's Private section (or Shared while other holders
        // remain), where its position is personal: give it a fresh slot.
        ensurePersonalOrderRow(owner, document);
    }

    public DocumentResponse restore(UUID userId, UUID documentId) {
        int attempt = 0;
        while (true) {
            try {
                return selfProxy != null
                        ? selfProxy.restoreAndPersist(userId, documentId, attempt > 0)
                        : restoreAndPersist(userId, documentId, attempt > 0);
            } catch (DataIntegrityViolationException ex) {
                // Only a duplicate position can be rebuilt and retried. A NOT NULL or
                // foreign-key failure would fail the same way and then report a position
                // conflict, pointing the caller at the wrong problem.
                if (!OrderPositionConflict.isRetryable(ex)) {
                    throw ex;
                }
                attempt++;
                if (attempt >= MAX_RESTORE_ATTEMPTS) {
                    throw new ApiException(
                            ErrorCode.CONFLICT, "Could not restore the document to a unique position. Please retry.");
                }
            }
        }
    }

    @Transactional
    public DocumentResponse restoreAndPersist(UUID userId, UUID documentId, boolean forceRegenerate) {
        Document document = permissionService.requireTrashEditAccess(userId, documentId);
        if (document.getDeletedAt() == null) {
            throw new ApiException(ErrorCode.NOT_FOUND);
        }

        if (document.getParent() != null && document.getParent().getDeletedAt() != null) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED,
                    "Cannot restore a child of a trashed document directly. Restore the parent document instead.");
        }

        document.setDeletedAt(null);

        // Collaborator rows are collected across the whole subtree and written in one batch
        // per user: each page used to take the page lock and the account lock on its own.
        Map<UUID, User> sharedOrderUsers = new HashMap<>();
        Map<UUID, List<Document>> sharedOrderDocuments = new HashMap<>();

        if (document.getParent() != null) {
            if (forceRegenerate || !FractionalIndex.isValidOrderKey(document.getSiblingOrderKey())) {
                String maxKey = documentRepository
                        .findMaxSiblingOrderKey(document.getParent().getId(), document.getId())
                        .filter(FractionalIndex::isValidOrderKey)
                        .orElse(null);
                document.setSiblingOrderKey(FractionalIndex.keyBetween(maxKey, null));
            }
        } else {
            if (document.getSpace() != null) {
                // A space page's position is shared and unique among active pages of that
                // space. A valid key may still collide if another page took the position
                // while this one sat in trash; that retries with forceRegenerate after the
                // unique index rejects the flush.
                if (forceRegenerate || !FractionalIndex.isValidOrderKey(document.getSiblingOrderKey())) {
                    String maxKey = documentRepository
                            .findMaxSpaceSiblingOrderKey(document.getSpace().getId(), document.getId())
                            .filter(FractionalIndex::isValidOrderKey)
                            .orElse(null);
                    document.setSiblingOrderKey(FractionalIndex.keyBetween(maxKey, null));
                }
            } else {
                // A root restored from trash goes back to Private for its owner, so the
                // personal position belongs to the first OWNER row. A page with another
                // holder restores into Shared, but it still needs its position when the
                // grant list is empty (attribution fallback) or when the owner is the
                // creator.
                User privateOwner = accessGrantRepository.findPositiveUserGrantsByDocumentId(documentId).stream()
                        .filter(grant -> grant.getAccessLevel() == DocumentAccessLevel.OWNER)
                        .map(AccessGrant::getUser)
                        .findFirst()
                        .orElse(document.getCreator());
                if (privateOwner != null) {
                    UUID ownerId = privateOwner.getId();
                    java.util.Optional<UserDocumentOrder> existingOpt =
                            userDocumentOrderRepository.findByUser_IdAndDocument_Id(ownerId, documentId);
                    String existingKey =
                            existingOpt.map(UserDocumentOrder::getOrderKey).orElse(null);
                    boolean needsRegenerate =
                            forceRegenerate || existingOpt.isEmpty() || !FractionalIndex.isValidOrderKey(existingKey);
                    if (needsRegenerate) {
                        String maxKey = userDocumentOrderRepository
                                .findMaxOrderKeyByUserId(ownerId, documentId)
                                .filter(FractionalIndex::isValidOrderKey)
                                .orElse(null);
                        String newKey = FractionalIndex.keyBetween(maxKey, null);
                        UserDocumentOrder udo = existingOpt.orElseGet(() -> UserDocumentOrder.builder()
                                .user(privateOwner)
                                .document(document)
                                .build());
                        udo.setOrderKey(newKey);
                        userDocumentOrderRepository.saveAndFlush(udo);
                    }
                }
            }

            for (AccessGrant grant : accessGrantRepository.findPositiveUserGrantsByDocumentId(documentId)) {
                collectCollaboratorOrderRow(sharedOrderUsers, sharedOrderDocuments, document, grant);
            }
        }

        Document savedRoot = documentRepository.saveAndFlush(document);

        // Restore all descendants that were in trash
        List<Document> descendants = collectAllDescendants(documentId);
        for (Document descendant : descendants) {
            if (descendant.getDeletedAt() != null) {
                descendant.setDeletedAt(null);
                if (!FractionalIndex.isValidOrderKey(descendant.getSiblingOrderKey())) {
                    String maxKey = documentRepository
                            .findMaxSiblingOrderKey(descendant.getParent().getId(), descendant.getId())
                            .filter(FractionalIndex::isValidOrderKey)
                            .orElse(null);
                    descendant.setSiblingOrderKey(FractionalIndex.keyBetween(maxKey, null));
                }
                documentRepository.saveAndFlush(descendant);

                // Soft delete removes the subtree's Private order rows only; a
                // collaborator's Shared row survives it. Re-ensuring is idempotent and keeps
                // a restore from depending on every grant writer having seeded its row.
                for (AccessGrant grant : accessGrantRepository.findPositiveUserGrantsByDocumentId(descendant.getId())) {
                    collectCollaboratorOrderRow(sharedOrderUsers, sharedOrderDocuments, descendant, grant);
                }
            }
        }

        // ensureOrderRows locks one collaborator's order namespace, so the collaborators are
        // visited in a fixed id order: a HashMap's iteration order would let two concurrent
        // restores that share collaborators take those locks in opposite orders and deadlock.
        sharedOrderDocuments.keySet().stream()
                .sorted()
                .forEach(collaboratorId -> sharedSectionService.ensureOrderRows(
                        sharedOrderUsers.get(collaboratorId), sharedOrderDocuments.get(collaboratorId)));

        eventPublisher.publishEvent(new DocumentAccessChangedEvent(documentId));

        return toResponse(savedRoot, userId);
    }

    /**
     * Purges documents whose trash retention has elapsed, one bounded page of expired roots
     * per transaction. Roots are re-read from the front each round: a purged root is gone,
     * so the query advances instead of paging by offset through a shrinking table.
     */
    public int purgeExpiredTrash(OffsetDateTime asOfUtc) {
        int days = documentProperties.getTrashRetentionDays();
        OffsetDateTime cutoff = asOfUtc.minusDays(days);

        int purged = 0;
        Set<UUID> skipped = new HashSet<>();
        while (true) {
            List<UUID> fetched = documentRepository.findExpiredTrashRoots(
                    cutoff, PageRequest.of(0, PURGE_ROOTS_PER_BATCH + skipped.size()));
            List<UUID> roots = fetched.stream()
                    .filter(id -> !skipped.contains(id))
                    .limit(PURGE_ROOTS_PER_BATCH)
                    .toList();
            if (roots.isEmpty()) {
                break;
            }
            try {
                int before = purged;
                purged += (selfProxy != null ? selfProxy : this).purgeSubtrees(roots);
                if (purged == before) {
                    // The query still returns rows but nothing was removed. Skip instead of
                    // spinning on roots that cannot be deleted (e.g. foreign-key stragglers).
                    log.warn("Trash purge made no progress for {} root document(s); skipping them.", roots.size());
                    skipped.addAll(roots);
                }
            } catch (RuntimeException batchFailure) {
                log.warn(
                        "Trash purge batch failed for {} root document(s); retrying individually.",
                        roots.size(),
                        batchFailure);
                for (UUID root : roots) {
                    try {
                        purged += (selfProxy != null ? selfProxy : this).purgeSubtrees(List.of(root));
                    } catch (RuntimeException rootFailure) {
                        log.warn("Skipping trash purge for root {} after failure.", root, rootFailure);
                        skipped.add(root);
                    }
                }
            }
        }
        return purged;
    }

    public int purgeExpiredTrash() {
        return purgeExpiredTrash(OffsetDateTime.now(ZoneOffset.UTC));
    }

    /**
     * Permanently removes the given roots, all of their descendants, their collaborator and
     * ordering rows, and their attachment rows; stored files follow once the transaction
     * commits.
     *
     * <p>Descendants are walked by id only: loading {@link Document} entities would pull
     * every descendant row into heap just to delete it.
     * Levels are removed deepest-first, so no row ever loses its children implicitly.
     */
    @Transactional
    public int purgeSubtrees(Collection<UUID> rootIds) {
        if (rootIds == null || rootIds.isEmpty()) {
            return 0;
        }
        List<UUID> roots = List.copyOf(rootIds);

        List<List<UUID>> levels = new ArrayList<>();
        List<UUID> frontier = roots;
        int depth = 0;
        while (!frontier.isEmpty()) {
            if (depth++ >= MAX_TREE_DEPTH) {
                throw new ApiException(ErrorCode.VALIDATION_FAILED, "Document tree is too deep or contains a cycle.");
            }
            List<UUID> children = documentRepository.findIdsByParent_IdIn(frontier);
            if (children.isEmpty()) {
                break;
            }
            levels.add(children);
            frontier = children;
        }

        List<UUID> allIds = new ArrayList<>(roots);
        for (List<UUID> level : levels) {
            allIds.addAll(level);
        }

        // Attachment rows reference their document, so they must be removed before it;
        // keys and per-user sizes must be read while the rows still exist.
        List<String> attachmentStorageKeys = attachmentService.findStorageKeysForDocuments(allIds);
        attachmentService.releaseQuotaForDocuments(allIds);
        attachmentService.deleteForDocuments(allIds);

        for (int i = levels.size() - 1; i >= 0; i--) {
            deleteDocumentLevel(levels.get(i));
        }
        deleteDocumentLevel(roots);

        // Yhub content is deleted by the outbox drain, not inline: a purge must not be
        // able to leave orphaned content behind when Yhub is unreachable at commit time.
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        List<YhubPurgeOutbox> outbox = allIds.stream()
                .map(id -> YhubPurgeOutbox.builder()
                        .id(UUID.randomUUID())
                        .documentId(id)
                        .nextAttemptAt(now)
                        .createdAt(now)
                        .build())
                .toList();
        yhubPurgeOutboxRepository.saveAll(outbox);

        attachmentService.deleteStoredFilesAfterCommit(attachmentStorageKeys);

        eventPublisher.publishEvent(new DocumentPurgedEvent(List.copyOf(allIds)));
        return allIds.size();
    }

    private void deleteDocumentLevel(List<UUID> documentIds) {
        if (documentIds.isEmpty()) {
            return;
        }
        accessGrantRepository.deleteGrantsByDocumentIdIn(documentIds);
        // Comments have no soft-delete lifecycle: they go with the page. The comment
        // rows must be removed before the document row on engines without the
        // migration's cascade (H2 in tests).
        commentCleanup.deleteForDocuments(documentIds);
        userDocumentOrderRepository.deleteByDocument_IdIn(documentIds);
        userSharedOrderRepository.deleteByDocument_IdIn(documentIds);
        documentRepository.deleteByIdIn(documentIds);
    }

    /**
     * Blank titles fall back to Untitled. Over-long titles are rejected here as well as at the
     * request boundary ({@code @Size}): the column is VARCHAR(255), so a title that slipped past
     * the DTO would otherwise surface as a 500 from the database instead of a validation error.
     */
    private static String normalizeTitle(String title) {
        String value = title == null ? "" : title.strip();
        if (value.isBlank()) {
            return "Untitled";
        }
        if (value.length() > MAX_TITLE_LENGTH) {
            throw new ApiException(
                    ErrorCode.VALIDATION_FAILED, "Title must be at most " + MAX_TITLE_LENGTH + " characters.");
        }
        return value;
    }

    private static String formatBreadcrumbTitle(String title) {
        return (title == null || title.isBlank()) ? "Untitled" : title.strip();
    }

    /**
     * The space a breadcrumb anchors at, or null when the caller cannot see that space.
     * A page can be shared directly out of a Custom space the viewer is not a member of;
     * naming the space would confirm a container they can neither open nor find.
     */
    private BreadcrumbSpaceResponse resolveBreadcrumbSpace(UUID userId, Collection<Document> documents) {
        for (Document doc : documents) {
            if (doc != null && doc.getSpace() != null) {
                Space space = doc.getSpace();
                if (!spaceAccessService.visibleSpaceIds(userId, List.of(space)).contains(space.getId())) {
                    return null;
                }
                return new BreadcrumbSpaceResponse(
                        space.getId(),
                        space.getName(),
                        PageIconResponse.from(space.getIconType(), space.getIconValue(), space.getIconColor()));
            }
        }
        return null;
    }

    private static ApiException tooDeep() {
        return new ApiException(
                ErrorCode.VALIDATION_FAILED,
                "Documents cannot be nested more than " + MAX_TREE_DEPTH + " levels deep.");
    }

    private static byte[] decodeBase64State(String yjsState) {
        if (yjsState == null) {
            return null;
        }

        try {
            return Base64.getDecoder().decode(yjsState);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(ErrorCode.VALIDATION_FAILED, "yjsState must be valid base64.");
        }
    }

    /**
     * Applies an initial Yjs update to the Yhub room. The bytes never enter Postgres.
     *
     * <p>A Yjs v1 update for an empty document is exactly two bytes; seeding it would
     * create an empty room and make creation depend on Yhub needlessly, so the first
     * socket connection creates the room instead.
     *
     * <p>The call runs inside the create transaction so a rejected seed rolls the whole
     * create back. The mirror-image window - a seed that succeeds and a commit that then
     * fails - leaves a Yhub room that no row or outbox entry knows about. That is
     * accepted: the initial update is idempotent, so the retry recreates the same content
     * under the same id, and a row that never committed cannot own a purge.
     */
    private void seedInitialContent(UUID documentId, byte[] state) {
        if (state == null || state.length <= 2) {
            return;
        }
        if (!yhubClient.seed(documentId, state)) {
            throw new ApiException(
                    ErrorCode.SERVICE_UNAVAILABLE, "Could not store the document content. Please retry.");
        }
    }

    private DocumentResponse toResponse(Document document) {
        return toResponse(document, null, null, null);
    }

    private DocumentResponse toResponse(Document document, UUID callerUserId) {
        return toResponse(document, callerUserId, null, null);
    }

    private DocumentResponse toResponse(Document document, UUID callerUserId, DocumentAccessLevel publicAccessHint) {
        return toResponse(document, callerUserId, publicAccessHint, null);
    }

    /**
     * Converts a single Document entity to DocumentResponse DTO.
     * Note: This method accesses document.getParent() lazily and makes individual permission checks,
     * so it MUST be executed within an active @Transactional context. It is intended solely for
     * single-document operations (create, get, update, reorder); batch listings must use batch queries
     * via DocumentListQueryHelper instead.
     *
     * @param publicAccessHint already-resolved public level for anonymous single-document
     *     reads, so callers that resolved it for gating do not pay a second CTE.
     * @param workspaceBranding workspace name and icon to disclose on an anonymous share read,
     *     or null everywhere else.
     */
    private DocumentResponse toResponse(
            Document document,
            UUID callerUserId,
            DocumentAccessLevel publicAccessHint,
            WorkspaceBrandingResponse workspaceBranding) {
        OffsetDateTime deletedAt = document.getDeletedAt();
        OffsetDateTime purgeAt = null;
        if (deletedAt != null) {
            purgeAt = deletedAt.plusDays(documentProperties.getTrashRetentionDays());
        }

        String orderKey;
        DocumentOrderSection section = null;
        // Resolve the section once, up front: it decides which table owns the personal
        // key, and a shape check alone cannot tell an owned shared root from a private one.
        boolean inSharedSection =
                callerUserId != null && sharedSectionService.isInSection(callerUserId, document.getId());
        if (inSharedSection) {
            orderKey = userSharedOrderRepository
                    .findOrderKeyByUserIdAndDocumentId(callerUserId, document.getId())
                    .orElse(null);
            section = DocumentOrderSection.SHARED;
        } else if (document.getParent() == null && document.getSpace() != null) {
            // Space pages are shared content: the space's key wins for every caller,
            // including the owner and collaborators who also carry a personal row.
            orderKey = document.getSiblingOrderKey();
        } else if (document.getParent() != null) {
            orderKey = document.getSiblingOrderKey();
        } else if (callerUserId != null) {
            orderKey = userDocumentOrderRepository
                    .findOrderKeyByUserIdAndDocumentId(callerUserId, document.getId())
                    .orElse(null);
            section = DocumentOrderSection.PRIVATE;
        } else {
            orderKey = null;
        }

        boolean hasChildren = callerUserId == null
                // Share-link guests must not learn about children they cannot
                // open: filter by public readability like listPublicChildren
                // instead of counting every non-trashed child.
                ? !documentRepository
                        .countPublicChildrenByParentIds(List.of(document.getId()))
                        .isEmpty()
                : documentRepository.existsNonTrashedChildrenByParentId(document.getId());
        // Anonymous readers (share-link guests) must not learn whether a document has
        // collaborators: listPublicChildren answers false for the same reason, and only a
        // signed-in caller has a roster to compare the flag against.
        boolean hasCollaborators =
                callerUserId != null && accessGrantRepository.existsPositiveGrantByDocumentId(document.getId());
        DocumentAccessLevel accessLevel;
        if (callerUserId == null) {
            accessLevel = publicAccessHint != null
                    ? publicAccessHint
                    : permissionService.resolvePublicAccess(document.getId());
        } else if (document.getDeletedAt() != null) {
            accessLevel = permissionService.resolveTrashAccess(callerUserId, document.getId());
        } else {
            // Resolve through SQL even for the owner: an archived space caps every level,
            // ownership included, at VIEW. A short-circuit here would advertise a write
            // grant that /my-access and realtime have already revoked.
            accessLevel = permissionService.resolveAccess(callerUserId, document.getId());
        }

        return new DocumentResponse(
                document.getId(),
                document.getTitle(),
                document.getParent() != null ? document.getParent().getId() : null,
                document.getSpace() != null ? document.getSpace().getId() : null,
                orderKey,
                section,
                hasChildren,
                hasCollaborators,
                accessLevel,
                // Ownership is classified on the Shared listing, which is the only response
                // that has to tell the caller's own page from a shared one.
                null,
                document.getCreatedAt(),
                document.getUpdatedAt(),
                deletedAt,
                purgeAt,
                DocumentIconCoverMapper.toIconResponse(document),
                DocumentIconCoverMapper.toCoverResponse(document),
                document.getPageWidth() != null ? document.getPageWidth() : DocumentPageWidth.DEFAULT,
                workspaceBranding);
    }

    private List<Document> collectAllDescendants(UUID rootId) {
        List<Document> allDescendants = new ArrayList<>();
        List<UUID> currentParentIds = List.of(rootId);
        int depth = 0;
        while (!currentParentIds.isEmpty()) {
            if (depth >= MAX_TREE_DEPTH) {
                // Cycles are prevented by move validation, but concurrent moves could race past
                // the check-then-act window. Bail out instead of looping forever.
                throw new ApiException(ErrorCode.VALIDATION_FAILED, "Document tree is too deep or contains a cycle.");
            }
            List<Document> children = documentRepository.findAllByParent_IdIn(currentParentIds);
            if (children.isEmpty()) {
                break;
            }
            allDescendants.addAll(children);
            currentParentIds = children.stream().map(Document::getId).toList();
            depth++;
        }
        return allDescendants;
    }

    private void collectCollaboratorOrderRow(
            Map<UUID, User> users, Map<UUID, List<Document>> documents, Document document, AccessGrant grant) {
        if (grant.getEffect() != AccessGrantEffect.ALLOW) {
            return;
        }
        // A collaborator's position is a Shared-section position, never Private: the
        // two namespaces are separate so a personal drag cannot reindex the other.
        User collaborator = grant.getUser();
        users.putIfAbsent(collaborator.getId(), collaborator);
        documents.computeIfAbsent(collaborator.getId(), id -> new ArrayList<>()).add(document);
    }

    /** Gives a user without a personal navigation row a fresh position at the top. */
    private void ensurePersonalOrderRow(User user, Document document) {
        if (userDocumentOrderRepository.existsByUser_IdAndDocument_Id(user.getId(), document.getId())) {
            return;
        }
        String minKey = userDocumentOrderRepository
                .findMinOrderKeyByUserId(user.getId(), document.getId())
                .filter(FractionalIndex::isValidOrderKey)
                .orElse(null);
        userDocumentOrderRepository.saveAndFlush(UserDocumentOrder.builder()
                .user(user)
                .document(document)
                .orderKey(FractionalIndex.keyBetween(null, minKey))
                .build());
    }

    private String resolveInitialSiblingOrderKey(UUID parentId, UUID prevSiblingId, UUID nextSiblingId, UUID selfId) {
        String prevKey = null;
        if (prevSiblingId != null) {
            Document prevDoc = documentRepository
                    .findByIdAndDeletedAtIsNull(prevSiblingId)
                    .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND, "prevSiblingId not found."));
            if (prevDoc.getParent() == null || !prevDoc.getParent().getId().equals(parentId)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "prevSiblingId does not belong to the specified parent.");
            }
            String rawPrev = prevDoc.getSiblingOrderKey();
            if (rawPrev == null || !FractionalIndex.isValidOrderKey(rawPrev)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "prevSiblingId has an invalid order key; reindex required.");
            }
            prevKey = rawPrev;
        }

        String nextKey = null;
        if (nextSiblingId != null) {
            Document nextDoc = documentRepository
                    .findByIdAndDeletedAtIsNull(nextSiblingId)
                    .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND, "nextSiblingId not found."));
            if (nextDoc.getParent() == null || !nextDoc.getParent().getId().equals(parentId)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "nextSiblingId does not belong to the specified parent.");
            }
            String rawNext = nextDoc.getSiblingOrderKey();
            if (rawNext == null || !FractionalIndex.isValidOrderKey(rawNext)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "nextSiblingId has an invalid order key; reindex required.");
            }
            nextKey = rawNext;
        }

        if (prevKey != null && nextKey != null) {
            if (prevKey.compareTo(nextKey) > 0) {
                String temp = prevKey;
                prevKey = nextKey;
                nextKey = temp;
            } else if (prevKey.equals(nextKey)) {
                throw new ApiException(ErrorCode.CONFLICT, "Sibling order keys are identical. Please retry.");
            }
        }

        if (prevKey == null && nextKey == null) {
            String minKey = documentRepository
                    .findMinSiblingOrderKey(parentId, selfId)
                    .filter(FractionalIndex::isValidOrderKey)
                    .orElse(null);
            return FractionalIndex.keyBetween(null, minKey);
        }

        try {
            return FractionalIndex.keyBetween(prevKey, nextKey);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(ErrorCode.CONFLICT, "The sibling ordering has changed concurrently. Please retry.");
        }
    }

    private String resolveInitialSpaceSiblingOrderKey(
            UUID spaceId, UUID prevSiblingId, UUID nextSiblingId, UUID selfId) {
        String prevKey = null;
        if (prevSiblingId != null) {
            Document prevDoc = documentRepository
                    .findByIdAndDeletedAtIsNull(prevSiblingId)
                    .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND, "prevSiblingId not found."));
            validateSpaceSibling(prevDoc, spaceId, "prevSiblingId");
            String rawPrev = prevDoc.getSiblingOrderKey();
            if (rawPrev == null || !FractionalIndex.isValidOrderKey(rawPrev)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "prevSiblingId has an invalid order key; reindex required.");
            }
            prevKey = rawPrev;
        }

        String nextKey = null;
        if (nextSiblingId != null) {
            Document nextDoc = documentRepository
                    .findByIdAndDeletedAtIsNull(nextSiblingId)
                    .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND, "nextSiblingId not found."));
            validateSpaceSibling(nextDoc, spaceId, "nextSiblingId");
            String rawNext = nextDoc.getSiblingOrderKey();
            if (rawNext == null || !FractionalIndex.isValidOrderKey(rawNext)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "nextSiblingId has an invalid order key; reindex required.");
            }
            nextKey = rawNext;
        }

        if (prevKey != null && nextKey != null) {
            if (prevKey.compareTo(nextKey) > 0) {
                String temp = prevKey;
                prevKey = nextKey;
                nextKey = temp;
            } else if (prevKey.equals(nextKey)) {
                throw new ApiException(ErrorCode.CONFLICT, "Sibling order keys are identical. Please retry.");
            }
        }

        if (prevKey == null && nextKey == null) {
            String minKey = documentRepository
                    .findMinSpaceSiblingOrderKey(spaceId, selfId)
                    .filter(FractionalIndex::isValidOrderKey)
                    .orElse(null);
            return FractionalIndex.keyBetween(null, minKey);
        }

        try {
            return FractionalIndex.keyBetween(prevKey, nextKey);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(ErrorCode.CONFLICT, "The sibling ordering has changed concurrently. Please retry.");
        }
    }

    private static void validateSpaceSibling(Document sibling, UUID spaceId, String label) {
        if (sibling.getParent() != null
                || sibling.getSpace() == null
                || !sibling.getSpace().getId().equals(spaceId)) {
            throw new ApiException(ErrorCode.VALIDATION_FAILED, label + " does not belong to the specified space.");
        }
    }

    private String resolveInitialUserOrderKey(UUID userId, UUID prevSiblingId, UUID nextSiblingId, UUID selfId) {
        String prevKey = null;
        if (prevSiblingId != null) {
            documentRepository
                    .findByIdAndDeletedAtIsNull(prevSiblingId)
                    .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND, "prevSiblingId not found."));
            String rawPrev = userDocumentOrderRepository
                    .findOrderKeyByUserIdAndDocumentId(userId, prevSiblingId)
                    .orElseThrow(() -> new ApiException(
                            ErrorCode.VALIDATION_FAILED, "sibling does not belong to root navigation"));
            if (!FractionalIndex.isValidOrderKey(rawPrev)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "prevSiblingId has an invalid order key; reindex required.");
            }
            prevKey = rawPrev;
        }

        String nextKey = null;
        if (nextSiblingId != null) {
            documentRepository
                    .findByIdAndDeletedAtIsNull(nextSiblingId)
                    .orElseThrow(() -> new ApiException(ErrorCode.NOT_FOUND, "nextSiblingId not found."));
            String rawNext = userDocumentOrderRepository
                    .findOrderKeyByUserIdAndDocumentId(userId, nextSiblingId)
                    .orElseThrow(() -> new ApiException(
                            ErrorCode.VALIDATION_FAILED, "sibling does not belong to root navigation"));
            if (!FractionalIndex.isValidOrderKey(rawNext)) {
                throw new ApiException(
                        ErrorCode.VALIDATION_FAILED, "nextSiblingId has an invalid order key; reindex required.");
            }
            nextKey = rawNext;
        }

        if (prevKey != null && nextKey != null) {
            if (prevKey.compareTo(nextKey) > 0) {
                String temp = prevKey;
                prevKey = nextKey;
                nextKey = temp;
            } else if (prevKey.equals(nextKey)) {
                throw new ApiException(ErrorCode.CONFLICT, "Sibling order keys are identical. Please retry.");
            }
        }

        if (prevKey == null && nextKey == null) {
            String minKey = userDocumentOrderRepository
                    .findMinOrderKeyByUserId(userId, selfId)
                    .filter(FractionalIndex::isValidOrderKey)
                    .orElse(null);
            return FractionalIndex.keyBetween(null, minKey);
        }

        try {
            return FractionalIndex.keyBetween(prevKey, nextKey);
        } catch (IllegalArgumentException ex) {
            throw new ApiException(ErrorCode.CONFLICT, "The sibling ordering has changed concurrently. Please retry.");
        }
    }
}
