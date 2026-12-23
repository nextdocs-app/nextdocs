package com.nextdocs.api.workspace.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.nextdocs.api.attachment.dto.response.AttachmentResponse;
import com.nextdocs.api.attachment.entity.Attachment;
import com.nextdocs.api.attachment.repository.AttachmentRepository;
import com.nextdocs.api.attachment.repository.AttachmentUsageRepository;
import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.pageicon.PageIconType;
import com.nextdocs.api.pageicon.dto.request.PageIconRequest;
import com.nextdocs.api.pageicon.validation.PageIconValidator;
import com.nextdocs.api.space.dto.request.SpaceUpdateRequest;
import com.nextdocs.api.space.entity.Space;
import com.nextdocs.api.space.entity.SpaceAccessMode;
import com.nextdocs.api.space.repository.SpaceRepository;
import com.nextdocs.api.space.service.SpaceService;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.user.repository.UserRepository;
import com.nextdocs.api.workspace.dto.request.WorkspaceUpdateRequest;
import com.nextdocs.api.workspace.dto.response.WorkspaceResponse;
import com.nextdocs.api.workspace.entity.Workspace;
import com.nextdocs.api.workspace.entity.WorkspaceMember;
import com.nextdocs.api.workspace.entity.WorkspaceRole;
import com.nextdocs.api.workspace.repository.WorkspaceMemberRepository;
import com.nextdocs.api.workspace.repository.WorkspaceRepository;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * Exercises icon changes through the real Spring transaction, attachment cleanup, and
 * quota release. Mock-based service tests miss a persistence-context clear inside the
 * quota release detaching the managed workspace before its new icon is flushed.
 */
@SpringBootTest
class WorkspaceIconPersistenceTest {

    private static final byte[] PNG_BYTES = {(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
    private static final String BUILTIN_SLUG = "accounting-calculator-1";

    @Autowired
    private WorkspaceService workspaceService;

    @Autowired
    private SpaceService spaceService;

    @Autowired
    private UserRepository userRepository;

    @MockitoSpyBean
    private PageIconValidator pageIconValidator;

    @Autowired
    private WorkspaceRepository workspaceRepository;

    @Autowired
    private WorkspaceMemberRepository memberRepository;

    @Autowired
    private SpaceRepository spaceRepository;

    @Autowired
    private AttachmentRepository attachmentRepository;

    @Autowired
    private AttachmentUsageRepository usageRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    private User owner;
    private Workspace workspace;

    @BeforeEach
    void setUp() {
        owner = userRepository.saveAndFlush(User.builder()
                .email("icon-owner-" + UUID.randomUUID() + "@example.com")
                .displayName("Icon Owner")
                .passwordHash("$2a$12$hash")
                .build());
        workspace = workspaceRepository.saveAndFlush(
                Workspace.builder().name("Icon workspace").build());
        memberRepository.saveAndFlush(WorkspaceMember.builder()
                .workspace(workspace)
                .user(owner)
                .role(WorkspaceRole.OWNER)
                .build());
    }

    @Test
    void replacingAnUploadWithEmojiPersistsTheReplacementAndDeletesTheUpload() {
        AttachmentResponse upload = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        assertAttachmentPersisted(upload.id(), true);
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);

        WorkspaceResponse response = applyIcon(new PageIconRequest("EMOJI", "📝"));

        assertThat(response.icon().type()).isEqualTo("emoji");
        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.EMOJI);
        assertThat(stored.getIconValue()).isEqualTo("📝");
        assertThat(stored.getIconColor()).isNull();
        assertThat(attachmentRepository.findById(upload.id())).isEmpty();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isZero();
    }

    @Test
    void replacingAnUploadWithBuiltinPersistsTheIconAndColor() {
        AttachmentResponse upload = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        WorkspaceResponse response = applyIcon(new PageIconRequest("BUILTIN", BUILTIN_SLUG, "blue"));

        assertThat(response.icon().type()).isEqualTo("builtin");
        assertThat(response.icon().color()).isEqualTo("blue");
        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.BUILTIN);
        assertThat(stored.getIconValue()).isEqualTo(BUILTIN_SLUG);
        assertThat(stored.getIconColor()).isEqualTo("blue");
        assertThat(attachmentRepository.findById(upload.id())).isEmpty();
    }

    @Test
    void replacingAnUploadWithLinkPersistsTheIcon() {
        AttachmentResponse upload = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        applyIcon(new PageIconRequest("LINK", "https://example.com/icon.png"));

        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.LINK);
        assertThat(stored.getIconValue()).isEqualTo("https://example.com/icon.png");
        assertThat(attachmentRepository.findById(upload.id())).isEmpty();
    }

    @Test
    void clearingAnUploadPersistsTheEmptyIconAndDeletesTheUpload() {
        AttachmentResponse upload = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        WorkspaceResponse response = applyIcon(new PageIconRequest(null, null));

        assertThat(response.icon()).isNull();
        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconType()).isNull();
        assertThat(stored.getIconValue()).isNull();
        assertThat(stored.getIconColor()).isNull();
        assertThat(attachmentRepository.findById(upload.id())).isEmpty();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isZero();
    }

    @Test
    void replacingAnUploadWithAnotherUploadPersistsAdoptionAndCleanup() {
        AttachmentResponse first = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", first.id().toString()));
        AttachmentResponse second = uploadIcon();

        WorkspaceResponse response =
                applyIcon(new PageIconRequest("UPLOAD", second.id().toString()));

        assertThat(response.icon().type()).isEqualTo("upload");
        assertThat(response.icon().value()).isEqualTo(second.id().toString());
        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.UPLOAD);
        assertThat(stored.getIconValue()).isEqualTo(second.id().toString());
        assertThat(attachmentRepository.findById(first.id())).isEmpty();
        assertAttachmentPersisted(second.id(), true);
        // The replacement upload's reservation replaced the released one.
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
    }

    @Test
    void resubmittingTheSameUploadKeepsTheFilePublicAndQuotaReserved() {
        AttachmentResponse upload = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconValue()).isEqualTo(upload.id().toString());
        assertAttachmentPersisted(upload.id(), true);
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
    }

    @Test
    void resubmittingAnUploadDeletedBeforeTheLockIsRejectedAndKeepsTheCurrentUpload() throws Exception {
        AttachmentResponse first = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", first.id().toString()));
        Space space = spaceWithUploadIcon(first.id());
        AttachmentResponse second = uploadIcon();

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            AtomicReference<Runnable> concurrentChange = new AtomicReference<>(() -> {
                // Saving the second upload keeps the first for the space but makes it
                // private, and clearing the space then deletes the first row.
                applyIcon(new PageIconRequest("UPLOAD", second.id().toString()));
                spaceService.updateSpace(
                        owner.getId(),
                        space.getId(),
                        new SpaceUpdateRequest(null, new PageIconRequest(null, null), null, null));
            });
            doAnswer(invocation -> {
                        Object validated = invocation.callRealMethod();
                        // The pre-lock validation has cached the first upload; let the concurrent
                        // transaction commit before updateCurrent asks for the workspace lock.
                        Runnable change = concurrentChange.getAndSet(null);
                        if (change != null) {
                            await(pool.submit(change));
                        }
                        return validated;
                    })
                    .when(pageIconValidator)
                    .validateIcon(any(), any());

            assertThatThrownBy(() ->
                            applyIcon(new PageIconRequest("UPLOAD", first.id().toString())))
                    .isInstanceOf(ApiException.class)
                    .satisfies(ex ->
                            assertThat(((ApiException) ex).getErrorCode()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        } finally {
            pool.shutdownNow();
        }

        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconValue()).isEqualTo(second.id().toString());
        assertThat(attachmentRepository.findById(first.id())).isEmpty();
        assertAttachmentPersisted(second.id(), true);
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
    }

    @Test
    void resubmittingAnUploadRestrictedBeforeTheLockPublishesTheFreshRowAgain() throws Exception {
        AttachmentResponse first = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", first.id().toString()));
        spaceWithUploadIcon(first.id());
        AttachmentResponse second = uploadIcon();

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            AtomicReference<Runnable> concurrentChange = new AtomicReference<>(
                    () -> applyIcon(new PageIconRequest("UPLOAD", second.id().toString())));
            doAnswer(invocation -> {
                        Object validated = invocation.callRealMethod();
                        // The pre-lock validation has cached the first upload; let the concurrent
                        // transaction commit before updateCurrent asks for the workspace lock.
                        Runnable change = concurrentChange.getAndSet(null);
                        if (change != null) {
                            await(pool.submit(change));
                        }
                        return validated;
                    })
                    .when(pageIconValidator)
                    .validateIcon(any(), any());

            // The first upload still exists for the space but is private now. Resubmitting it
            // has to see the committed visibility and write PUBLIC again.
            applyIcon(new PageIconRequest("UPLOAD", first.id().toString()));
        } finally {
            pool.shutdownNow();
        }

        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconValue()).isEqualTo(first.id().toString());
        assertAttachmentPersisted(first.id(), true);
        assertThat(attachmentRepository.findById(second.id())).isEmpty();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
    }

    private Space spaceWithUploadIcon(UUID uploadId) {
        return spaceRepository.saveAndFlush(Space.builder()
                .workspace(workspace)
                .name("Design")
                .accessMode(SpaceAccessMode.CUSTOM)
                .iconType(PageIconType.UPLOAD)
                .iconValue(uploadId.toString())
                .build());
    }

    private static void await(Future<?> future) {
        try {
            future.get(30, TimeUnit.SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(ex);
        } catch (ExecutionException | TimeoutException ex) {
            throw new IllegalStateException(ex);
        }
    }

    @Test
    void purgeAbandonedIconUploads_deletesSeveralOldUploadsWithoutDetachingTheWorkspace() {
        AttachmentResponse live = uploadIcon();
        applyIcon(new PageIconRequest("UPLOAD", live.id().toString()));
        AttachmentResponse abandonedOne = uploadIcon();
        AttachmentResponse abandonedTwo = uploadIcon();
        Timestamp old = Timestamp.from(Instant.now().minusSeconds(48 * 3600));
        jdbcTemplate.update(
                "UPDATE attachments SET created_at = ? WHERE id IN (?, ?)", old, abandonedOne.id(), abandonedTwo.id());

        int purged = workspaceService.purgeAbandonedIconUploads();

        assertThat(purged).isEqualTo(2);
        Workspace stored = workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.UPLOAD);
        assertThat(stored.getIconValue()).isEqualTo(live.id().toString());
        assertThat(attachmentRepository.findById(abandonedOne.id())).isEmpty();
        assertThat(attachmentRepository.findById(abandonedTwo.id())).isEmpty();
        assertAttachmentPersisted(live.id(), true);
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
    }

    private WorkspaceResponse applyIcon(PageIconRequest icon) {
        return workspaceService.updateCurrent(owner.getId(), new WorkspaceUpdateRequest(null, icon));
    }

    private AttachmentResponse uploadIcon() {
        return workspaceService.uploadAttachment(
                owner.getId(), new MockMultipartFile("file", "icon.png", "image/png", PNG_BYTES));
    }

    private void assertAttachmentPersisted(UUID attachmentId, boolean isPublic) {
        Attachment stored = attachmentRepository.findById(attachmentId).orElseThrow();
        assertThat(stored.isPublic()).isEqualTo(isPublic);
    }
}
