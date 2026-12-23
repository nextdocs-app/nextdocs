package com.nextdocs.api.space.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.nextdocs.api.attachment.dto.response.AttachmentResponse;
import com.nextdocs.api.attachment.repository.AttachmentRepository;
import com.nextdocs.api.attachment.repository.AttachmentUsageRepository;
import com.nextdocs.api.pageicon.PageIconType;
import com.nextdocs.api.pageicon.dto.request.PageIconRequest;
import com.nextdocs.api.space.dto.request.SpaceUpdateRequest;
import com.nextdocs.api.space.dto.response.SpaceResponse;
import com.nextdocs.api.space.entity.Space;
import com.nextdocs.api.space.entity.SpaceAccessMode;
import com.nextdocs.api.space.repository.SpaceRepository;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.user.repository.UserRepository;
import com.nextdocs.api.workspace.dto.request.WorkspaceUpdateRequest;
import com.nextdocs.api.workspace.entity.Workspace;
import com.nextdocs.api.workspace.entity.WorkspaceMember;
import com.nextdocs.api.workspace.entity.WorkspaceRole;
import com.nextdocs.api.workspace.repository.WorkspaceMemberRepository;
import com.nextdocs.api.workspace.repository.WorkspaceRepository;
import com.nextdocs.api.workspace.service.WorkspaceService;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;

/**
 * Exercises space icon changes through the real transaction and quota release, mirroring
 * the workspace icon persistence coverage for the shared workspace upload bucket.
 */
@SpringBootTest
class SpaceIconPersistenceTest {

    private static final byte[] PNG_BYTES = {(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};

    @Autowired
    private SpaceService spaceService;

    @Autowired
    private WorkspaceService workspaceService;

    @Autowired
    private UserRepository userRepository;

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

    private User owner;
    private Workspace workspace;
    private Space space;

    @BeforeEach
    void setUp() {
        owner = userRepository.saveAndFlush(User.builder()
                .email("space-icon-" + UUID.randomUUID() + "@example.com")
                .displayName("Space Icon Owner")
                .passwordHash("$2a$12$hash")
                .build());
        workspace = workspaceRepository.saveAndFlush(
                Workspace.builder().name("Space icon workspace").build());
        memberRepository.saveAndFlush(WorkspaceMember.builder()
                .workspace(workspace)
                .user(owner)
                .role(WorkspaceRole.OWNER)
                .build());
        space = spaceRepository.saveAndFlush(Space.builder()
                .workspace(workspace)
                .name("Engineering")
                .accessMode(SpaceAccessMode.CUSTOM)
                .build());
    }

    @Test
    void replacingASpaceUploadWithEmojiPersistsTheReplacementAndDeletesTheUpload() {
        AttachmentResponse upload = uploadSpaceIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        // Space uploads stay private even after adoption: only workspace icon uploads are public branding.
        assertThat(attachmentRepository.findById(upload.id()).orElseThrow().isPublic())
                .isFalse();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);

        SpaceResponse response = applyIcon(new PageIconRequest("EMOJI", "🚀"));

        assertThat(response.icon().type()).isEqualTo("emoji");
        Space stored = spaceRepository.findById(space.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.EMOJI);
        assertThat(stored.getIconValue()).isEqualTo("🚀");
        assertThat(attachmentRepository.findById(upload.id())).isEmpty();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isZero();
    }

    @Test
    void clearingASpaceUploadPersistsTheEmptyIconAndDeletesTheUpload() {
        AttachmentResponse upload = uploadSpaceIcon();
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        SpaceResponse response = applyIcon(new PageIconRequest(null, null));

        assertThat(response.icon()).isNull();
        Space stored = spaceRepository.findById(space.getId()).orElseThrow();
        assertThat(stored.getIconType()).isNull();
        assertThat(stored.getIconValue()).isNull();
        assertThat(stored.getIconColor()).isNull();
        assertThat(attachmentRepository.findById(upload.id())).isEmpty();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isZero();
    }

    @Test
    void replacingASpaceUploadWithAnotherUploadPersistsBothChanges() {
        AttachmentResponse first = uploadSpaceIcon();
        applyIcon(new PageIconRequest("UPLOAD", first.id().toString()));
        AttachmentResponse second = uploadSpaceIcon();

        SpaceResponse response =
                applyIcon(new PageIconRequest("UPLOAD", second.id().toString()));

        assertThat(response.icon().type()).isEqualTo("upload");
        assertThat(response.icon().value()).isEqualTo(second.id().toString());
        Space stored = spaceRepository.findById(space.getId()).orElseThrow();
        assertThat(stored.getIconType()).isEqualTo(PageIconType.UPLOAD);
        assertThat(stored.getIconValue()).isEqualTo(second.id().toString());
        assertThat(attachmentRepository.findById(first.id())).isEmpty();
        assertThat(attachmentRepository.findById(second.id())).isPresent();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
    }

    @Test
    void clearingASpaceIconKeepsTheUploadWhenTheWorkspaceIconStillShowsIt() {
        AttachmentResponse upload = uploadSpaceIcon();
        workspaceService.updateCurrent(
                owner.getId(),
                new WorkspaceUpdateRequest(
                        null, new PageIconRequest("UPLOAD", upload.id().toString())));
        applyIcon(new PageIconRequest("UPLOAD", upload.id().toString()));

        applyIcon(new PageIconRequest(null, null));

        Space storedSpace = spaceRepository.findById(space.getId()).orElseThrow();
        assertThat(storedSpace.getIconType()).isNull();
        assertThat(storedSpace.getIconValue()).isNull();
        var storedUpload = attachmentRepository.findById(upload.id()).orElseThrow();
        assertThat(storedUpload.isPublic()).isTrue();
        assertThat(usageRepository.findById(owner.getId()).orElseThrow().getUsedBytes())
                .isEqualTo(8);
        Workspace storedWorkspace =
                workspaceRepository.findById(workspace.getId()).orElseThrow();
        assertThat(storedWorkspace.getIconType()).isEqualTo(PageIconType.UPLOAD);
        assertThat(storedWorkspace.getIconValue()).isEqualTo(upload.id().toString());
    }

    private SpaceResponse applyIcon(PageIconRequest icon) {
        return spaceService.updateSpace(owner.getId(), space.getId(), new SpaceUpdateRequest(null, icon, null, null));
    }

    private AttachmentResponse uploadSpaceIcon() {
        return spaceService.uploadIconAttachment(
                owner.getId(), new MockMultipartFile("file", "icon.png", "image/png", PNG_BYTES));
    }
}
