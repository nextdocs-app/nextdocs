package com.nextdocs.api.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.nextdocs.api.comment.entity.Comment;
import com.nextdocs.api.comment.entity.CommentThread;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.service.PermissionService;
import com.nextdocs.api.mention.entity.CommentMention;
import com.nextdocs.api.mention.entity.DocumentMention;
import com.nextdocs.api.mention.repository.CommentMentionRepository;
import com.nextdocs.api.mention.repository.DocumentMentionRepository;
import com.nextdocs.api.notification.config.MentionNotificationProperties;
import com.nextdocs.api.notification.entity.MentionNotification;
import com.nextdocs.api.notification.entity.MentionNotificationOutcome;
import com.nextdocs.api.notification.repository.MentionNotificationRepository;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.user.repository.UserRepository;
import com.nextdocs.api.workspace.entity.Workspace;
import com.nextdocs.api.workspace.service.WorkspaceAccessService;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionSynchronizationUtils;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

class MentionNotificationServiceTest {

    private static final UUID WORKSPACE_ID = UUID.randomUUID();
    private static final UUID DOCUMENT_ID = UUID.randomUUID();
    private static final UUID THREAD_ID = UUID.randomUUID();
    private static final UUID COMMENT_ID = UUID.randomUUID();
    private static final UUID MENTION_ID = UUID.randomUUID();
    private static final UUID ALICE_ID = UUID.randomUUID();
    private static final UUID BOB_ID = UUID.randomUUID();

    private final CommentMentionRepository commentMentionRepository = mock(CommentMentionRepository.class);
    private final DocumentMentionRepository documentMentionRepository = mock(DocumentMentionRepository.class);
    private final MentionNotificationRepository notificationRepository = mock(MentionNotificationRepository.class);
    private final PermissionService permissionService = mock(PermissionService.class);
    private final WorkspaceAccessService workspaceAccessService = mock(WorkspaceAccessService.class);
    private final UserRepository userRepository = mock(UserRepository.class);
    private final MentionNotifier notifier = mock(MentionNotifier.class);
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final MentionNotificationProperties properties = new MentionNotificationProperties();
    private final TransactionTemplate transactionTemplate = mock(TransactionTemplate.class);

    private final Workspace workspace =
            Workspace.builder().id(WORKSPACE_ID).name("NextDocs").build();
    private final Document document = Document.builder()
            .id(DOCUMENT_ID)
            .title("Roadmap")
            .workspace(workspace)
            .build();
    private final User alice = user(ALICE_ID, "Alice", "alice@example.com");
    private final User bob = user(BOB_ID, "Bob", "bob@example.com");

    private MentionNotificationService service;

    @BeforeEach
    void setUp() {
        properties.setBatchSize(10);
        properties.setLease(Duration.ofMinutes(5));
        properties.setMaxAttempts(3);
        properties.setRetryBaseDelay(Duration.ofSeconds(30));
        properties.setRetryMaxDelay(Duration.ofHours(1));
        service = new MentionNotificationService(
                commentMentionRepository,
                documentMentionRepository,
                notificationRepository,
                permissionService,
                workspaceAccessService,
                userRepository,
                notifier,
                objectMapper,
                properties,
                transactionTemplate);
        ReflectionTestUtils.setField(service, "webBaseUrl", "http://localhost:3000/");

        doAnswer(invocation -> {
                    java.util.function.Consumer<org.springframework.transaction.TransactionStatus> action =
                            invocation.getArgument(0);
                    action.accept(null);
                    return null;
                })
                .when(transactionTemplate)
                .executeWithoutResult(any());
        when(notifier.isDeliveryConfigured()).thenReturn(true);
        when(notificationRepository.settle(any(), any(), any(), any(), any())).thenReturn(1);
        when(notificationRepository.settleFailure(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);
        when(notificationRepository.renewLease(any(), any(), any(), any())).thenReturn(1);
        doAnswer(invocation -> {
                    Supplier<MentionNotifier.SendCheck> beforeSend = invocation.getArgument(1);
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    MentionNotifier.SendCheck check = beforeSend.get();
                    if (check.suppressedOutcome() != null) {
                        onResult.accept(MentionNotice.Result.of(check.suppressedOutcome()));
                    } else if (check.notice() != null) {
                        onResult.accept(MentionNotice.Result.sent());
                    }
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());
        when(documentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of());
    }

    @Test
    void defersDeliveryUntilTheClaimTransactionCommits() {
        CommentMention mention = commentMention();
        stubCommentDelivery(mention, notification(0));

        TransactionSynchronizationManager.initSynchronization();
        try {
            assertThat(service.dispatchPending()).isEqualTo(1);
            verify(notifier, never()).deliver(any(), any(), any());

            TransactionSynchronizationUtils.triggerAfterCommit();

            verify(notifier).deliver(any(), any(), any());
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    @Test
    void aSynchronousResultSettlesInItsOwnTransaction() {
        RecordingTransactionManager transactions = new RecordingTransactionManager();
        TransactionTemplate settlement = new MentionNotifierConfig().mentionSettlementTransactionTemplate(transactions);
        MentionNotificationService subject = new MentionNotificationService(
                commentMentionRepository,
                documentMentionRepository,
                notificationRepository,
                permissionService,
                workspaceAccessService,
                userRepository,
                notifier,
                objectMapper,
                properties,
                settlement);
        ReflectionTestUtils.setField(subject, "webBaseUrl", "http://localhost:3000/");
        stubCommentDelivery(commentMention(), notification(0));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);
        doAnswer(invocation -> {
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    onResult.accept(MentionNotice.Result.deferred("mail queue is full"));
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());

        // dispatchPending would run in this transaction in production. A queue-full result
        // arrives synchronously from afterCommit, while that transaction is committed but
        // still bound, and never acquires a send lease.
        new TransactionTemplate(transactions).executeWithoutResult(status -> subject.dispatchPending());

        assertThat(transactions.commits).isEqualTo(2);
        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(0), any(), any(), eq("mail queue is full"));
    }

    @Test
    void sendsOneAttributedEmailForACommentMention() {
        CommentMention mention = commentMention();
        stubCommentDelivery(mention, notification(0));

        assertThat(service.dispatchPending()).isEqualTo(1);

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().recipientEmail()).isEqualTo("bob@example.com");
        assertThat(notice.getValue().authorName()).isEqualTo("Alice");
        assertThat(notice.getValue().documentTitle()).isEqualTo("Roadmap");
        assertThat(notice.getValue().excerpt()).isEqualTo("@Bob can you check this?");
        assertThat(notice.getValue().link())
                .isEqualTo("http://localhost:3000/doc/" + DOCUMENT_ID + "?comment=" + THREAD_ID);
        verify(notificationRepository).settle(eq(MENTION_ID), eq("SENT"), any(), any(), any());
        verify(commentMentionRepository).markNotified(eq(MENTION_ID), any());
    }

    @Test
    void aViewOnlyRecipientGetsThePageWithoutTheCommentThread() {
        stubCommentDelivery(commentMention(), notification(0));
        when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(BOB_ID), false))
                .thenReturn(Map.of(BOB_ID, DocumentAccessLevel.VIEW));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().excerpt()).isNull();
        assertThat(notice.getValue().link()).isEqualTo("http://localhost:3000/doc/" + DOCUMENT_ID);
    }

    @Test
    void documentMentionIsUnattributedAndLinksThePage() {
        DocumentMention mention = documentMention();
        when(documentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.of(notification(0)));
        when(documentMentionRepository.findForDelivery(MENTION_ID)).thenReturn(Optional.of(mention));
        allow(bob);

        assertThat(service.dispatchPending()).isEqualTo(1);

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().authorName()).isNull();
        assertThat(notice.getValue().excerpt()).isNull();
        assertThat(notice.getValue().link()).isEqualTo("http://localhost:3000/doc/" + DOCUMENT_ID);
        verify(notificationRepository).settle(eq(MENTION_ID), eq("SENT"), any(), any(), any());
    }

    @Test
    void revokedAccessSettlesWithoutSending() {
        stubCommentDelivery(commentMention(), notification(0));
        Map<UUID, DocumentAccessLevel> noAccess = new HashMap<>();
        noAccess.put(BOB_ID, null);
        when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(BOB_ID), false))
                .thenReturn(noAccess);

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("NO_ACCESS"), any(), any(), any());
    }

    @Test
    void aRecipientWithOnlyAPublicCommentLinkIsExcluded() {
        stubCommentDelivery(commentMention(), notification(0));
        when(permissionService.resolveAccess(BOB_ID, DOCUMENT_ID)).thenReturn(DocumentAccessLevel.COMMENT);
        Map<UUID, DocumentAccessLevel> noIdentityAccess = new HashMap<>();
        noIdentityAccess.put(BOB_ID, null);
        when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(BOB_ID), false))
                .thenReturn(noIdentityAccess);

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("NO_ACCESS"), any(), any(), any());
    }

    @Test
    void aNonMemberSettlesWithoutSending() {
        stubCommentDelivery(commentMention(), notification(0));
        when(workspaceAccessService.findMember(BOB_ID)).thenReturn(Optional.empty());

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("NO_ACCESS"), any(), any(), any());
    }

    @Test
    void anInactiveAccountIsUnsubscribable() {
        bob.setActive(false);
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("UNSUBSCRIBABLE"), any(), any(), any());
    }

    @Test
    void transientFailureRearmsTheRowWithBackoff() {
        stubCommentDelivery(commentMention(), notification(0));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);
        failDeliveryWith("relay down");

        service.dispatchPending();

        ArgumentCaptor<OffsetDateTime> nextAttempt = ArgumentCaptor.forClass(OffsetDateTime.class);
        verify(notificationRepository)
                .retryLater(eq(MENTION_ID), eq(1), any(), nextAttempt.capture(), eq("relay down"));
        assertThat(Duration.between(OffsetDateTime.now(), nextAttempt.getValue()))
                .isBetween(Duration.ofSeconds(25), Duration.ofSeconds(35));
        verify(commentMentionRepository, never()).markNotified(any(), any());
    }

    @Test
    void aSpentRetryBudgetGivesUpWithoutRescheduling() {
        stubCommentDelivery(commentMention(), notification(2));
        failDeliveryWith("relay down");

        service.dispatchPending();

        verify(notificationRepository, never()).retryLater(any(), anyInt(), any(), any(), any());
        verify(notificationRepository).settleFailure(eq(MENTION_ID), eq(3), any(), any(), eq("relay down"));
        verify(commentMentionRepository).markNotified(eq(MENTION_ID), any());
    }

    @Test
    void aDeploymentWithoutMailDrainsAsDisabled() {
        when(notifier.isDeliveryConfigured()).thenReturn(false);
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("DISABLED"), any(), any(), any());
    }

    @Test
    void aClaimLostToAnotherWorkerIsLeftAlone() {
        when(commentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(0);
        when(notificationRepository.reclaim(eq(MENTION_ID), any(), any())).thenReturn(0);

        service.dispatchPending();

        verify(commentMentionRepository, never()).findForDelivery(any());
        verify(notifier, never()).deliver(any(), any(), any());
    }

    @Test
    void aMentionRemovedAfterTheCandidateReadIsSettledAsSuppressed() {
        when(commentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.of(notification(0)));
        when(commentMentionRepository.findForDelivery(MENTION_ID)).thenReturn(Optional.empty());

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("SUPPRESSED"), any(), any(), any());
    }

    @Test
    void theClaimLeaseIsTheConfiguredDuration() {
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        ArgumentCaptor<OffsetDateTime> now = ArgumentCaptor.forClass(OffsetDateTime.class);
        ArgumentCaptor<OffsetDateTime> lease = ArgumentCaptor.forClass(OffsetDateTime.class);
        verify(notificationRepository).claim(eq(MENTION_ID), now.capture(), lease.capture());
        assertThat(Duration.between(now.getValue(), lease.getValue())).isEqualTo(Duration.ofMinutes(5));
    }

    @Test
    void aDocumentMentionWithoutReadAccessIsSettledWithoutSending() {
        stubDocumentDelivery(documentMention(), notification(0));
        when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(BOB_ID), false))
                .thenReturn(Map.of(BOB_ID, DocumentAccessLevel.NO_ACCESS));

        assertThat(service.dispatchPending()).isEqualTo(1);

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("NO_ACCESS"), any(), any(), any());
        verify(documentMentionRepository).markNotified(eq(MENTION_ID), any());
    }

    @Test
    void aDocumentCandidateWhoseClaimWasLostIsSkipped() {
        when(documentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(0);
        when(notificationRepository.reclaim(eq(MENTION_ID), any(), any())).thenReturn(0);

        assertThat(service.dispatchPending()).isZero();

        verify(documentMentionRepository, never()).findForDelivery(any());
        verify(notifier, never()).deliver(any(), any(), any());
    }

    @Test
    void aDocumentMentionRemovedAfterTheClaimIsSettledAsSuppressed() {
        when(documentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.of(notification(0)));
        when(documentMentionRepository.findForDelivery(MENTION_ID)).thenReturn(Optional.empty());

        assertThat(service.dispatchPending()).isZero();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("SUPPRESSED"), any(), any(), any());
        verify(documentMentionRepository).markNotified(eq(MENTION_ID), any());
    }

    @Test
    void aClaimWithNoDeliveryRecordIsSkipped() {
        when(commentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.empty());

        assertThat(service.dispatchPending()).isZero();

        verify(commentMentionRepository, never()).findForDelivery(any());
        verify(notifier, never()).deliver(any(), any(), any());
    }

    @Test
    void aDueFailedClaimIsReclaimed() {
        when(commentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(0);
        when(notificationRepository.reclaim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.of(notification(1)));
        when(commentMentionRepository.findForDelivery(MENTION_ID)).thenReturn(Optional.of(commentMention()));
        allow(bob);

        assertThat(service.dispatchPending()).isEqualTo(1);

        verify(notifier).deliver(any(), any(), any());
    }

    @Test
    void aCommentWithoutAnAuthorUsesSomeone() {
        CommentMention mention = commentMention();
        mention.setMentionedByUser(null);
        stubCommentDelivery(mention, notification(0));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().authorName()).isEqualTo("Someone");
    }

    @Test
    void aBlankAuthorNameUsesSomeone() {
        alice.setDisplayName("   ");
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().authorName()).isEqualTo("Someone");
    }

    @Test
    void aBlankDocumentTitleUsesUntitled() {
        document.setTitle("   ");
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().documentTitle()).isEqualTo("Untitled");
    }

    @Test
    void aMissingDocumentTitleUsesUntitled() {
        document.setTitle(null);
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().documentTitle()).isEqualTo("Untitled");
    }

    @Test
    void aMissingRecipientIsUnsubscribable() {
        DocumentMention mention = documentMention();
        mention.setMentionedUser(null);
        stubDocumentDelivery(mention, notification(0));

        service.dispatchPending();

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("UNSUBSCRIBABLE"), any(), any(), any());
    }

    @Test
    void aNotifierThatThrowsIsRecordedAsAFailedAttempt() {
        stubCommentDelivery(commentMention(), notification(0));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);
        doThrow(new RuntimeException("boom")).when(notifier).deliver(any(), any(), any());

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(1), any(), any(), eq("boom"));
    }

    @Test
    void aNotifierFailureWithoutAMessageUsesTheExceptionName() {
        stubCommentDelivery(commentMention(), notification(0));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);
        doThrow(new RuntimeException()).when(notifier).deliver(any(), any(), any());

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(1), any(), any(), eq("RuntimeException"));
    }

    @Test
    void aSentResultThatLosesTheClaimIsNotStamped() {
        stubCommentDelivery(commentMention(), notification(0));
        when(notificationRepository.settle(any(), any(), any(), any(), any())).thenReturn(0);

        service.dispatchPending();

        verify(commentMentionRepository, never()).markNotified(any(), any());
    }

    @Test
    void aRetryThatLosesTheClaimIsNotRecorded() {
        stubCommentDelivery(commentMention(), notification(0));
        failDeliveryWith("relay down");
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(0);

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(1), any(), any(), eq("relay down"));
    }

    @Test
    void aGaveUpRetryThatLosesTheClaimDoesNotReportSuccess() {
        stubCommentDelivery(commentMention(), notification(2));
        failDeliveryWith("relay down");
        when(notificationRepository.settleFailure(any(), anyInt(), any(), any(), any()))
                .thenReturn(0);

        service.dispatchPending();

        verify(notificationRepository).settleFailure(eq(MENTION_ID), eq(3), any(), any(), eq("relay down"));
        verify(commentMentionRepository, never()).markNotified(any(), any());
    }

    @Test
    void backoffIsCappedAtTheConfiguredCeiling() {
        properties.setRetryMaxDelay(Duration.ofSeconds(10));
        stubCommentDelivery(commentMention(), notification(0));
        failDeliveryWith("relay down");
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);

        service.dispatchPending();

        ArgumentCaptor<OffsetDateTime> nextAttempt = ArgumentCaptor.forClass(OffsetDateTime.class);
        verify(notificationRepository)
                .retryLater(eq(MENTION_ID), eq(1), any(), nextAttempt.capture(), eq("relay down"));
        assertThat(nextAttempt.getValue()).isBefore(OffsetDateTime.now().plusSeconds(11));
    }

    @Test
    void aBaseUrlWithoutATrailingSlashIsNotDoubled() {
        ReflectionTestUtils.setField(service, "webBaseUrl", "http://localhost:3000");
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().link())
                .isEqualTo("http://localhost:3000/doc/" + DOCUMENT_ID + "?comment=" + THREAD_ID);
    }

    @Test
    void anUnparseableCommentBodyStillSendsTheNotice() {
        CommentMention mention = commentMention();
        mention.getComment().setBody("{not-json");
        stubCommentDelivery(mention, notification(0));

        service.dispatchPending();

        ArgumentCaptor<MentionNotice> notice = ArgumentCaptor.forClass(MentionNotice.class);
        verify(notifier).deliver(notice.capture(), any(), any());
        assertThat(notice.getValue().excerpt()).isEmpty();
    }

    @Test
    void aBlankFailureReasonIsRecordedAsSendFailed() {
        stubCommentDelivery(commentMention(), notification(0));
        failDeliveryWith("   ");
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(1), any(), any(), eq("send failed"));
    }

    @Test
    void aMissingFailureReasonIsRecordedAsSendFailed() {
        stubCommentDelivery(commentMention(), notification(0));
        failDeliveryWith(null);
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(1), any(), any(), eq("send failed"));
    }

    @Test
    void aLongFailureReasonIsTruncatedToTheColumnLength() {
        stubCommentDelivery(commentMention(), notification(0));
        failDeliveryWith("x".repeat(600));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);

        service.dispatchPending();

        ArgumentCaptor<String> error = ArgumentCaptor.forClass(String.class);
        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(1), any(), any(), error.capture());
        assertThat(error.getValue()).hasSize(500);
    }

    @Test
    void aDisabledDeploymentDrainsDocumentMentionsToo() {
        when(notifier.isDeliveryConfigured()).thenReturn(false);
        stubDocumentDelivery(documentMention(), notification(0));

        assertThat(service.dispatchPending()).isEqualTo(1);

        verify(notifier, never()).deliver(any(), any(), any());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("DISABLED"), any(), any(), any());
        verify(documentMentionRepository).markNotified(eq(MENTION_ID), any());
    }

    @Test
    void aDisabledDeploymentWithoutCandidatesDoesNothing() {
        when(notifier.isDeliveryConfigured()).thenReturn(false);

        assertThat(service.dispatchPending()).isZero();

        verify(notificationRepository, never()).claim(any(), any(), any());
    }

    @Test
    void aDisabledDeploymentCountsOnlyRowsItSettled() {
        when(notifier.isDeliveryConfigured()).thenReturn(false);
        stubCommentDelivery(commentMention(), notification(0));
        stubDocumentDelivery(documentMention(), notification(0));
        when(notificationRepository.settle(any(), any(), any(), any(), any())).thenReturn(0);

        assertThat(service.dispatchPending()).isZero();
    }

    @Test
    void aDeferredQueueRejectionRetriesWithoutConsumingAnAttempt() {
        stubCommentDelivery(commentMention(), notification(2));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenReturn(1);
        doAnswer(invocation -> {
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    onResult.accept(MentionNotice.Result.deferred("mail queue is full"));
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(2), any(), any(), eq("mail queue is full"));
        verify(notificationRepository, never()).settle(any(), any(), any(), any(), any());
    }

    @Test
    void aClaimWhoseLeaseRenewalFailsDoesNotSendOrSettle() {
        stubCommentDelivery(commentMention(), notification(0));
        when(notificationRepository.renewLease(any(), any(), any(), any())).thenReturn(0);

        service.dispatchPending();

        verify(notificationRepository, never()).settle(any(), any(), any(), any(), any());
        verify(notificationRepository, never()).retryLater(any(), anyInt(), any(), any(), any());
    }

    @Test
    void settlingAfterSendUsesTheRenewedSendLease() {
        stubCommentDelivery(commentMention(), notification(0));

        service.dispatchPending();

        ArgumentCaptor<OffsetDateTime> renewedLease = ArgumentCaptor.forClass(OffsetDateTime.class);
        verify(notificationRepository).renewLease(eq(MENTION_ID), any(), any(), renewedLease.capture());
        verify(notificationRepository).settle(eq(MENTION_ID), eq("SENT"), eq(renewedLease.getValue()), any(), any());
    }

    @Test
    void aRecordingFailureOnASynchronousCallbackDoesNotConsumeAnAttempt() {
        stubCommentDelivery(commentMention(), notification(2));
        when(notificationRepository.retryLater(any(), anyInt(), any(), any(), any()))
                .thenThrow(new RuntimeException("db unavailable"));
        doAnswer(invocation -> {
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    onResult.accept(MentionNotice.Result.deferred("mail queue is full"));
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());

        service.dispatchPending();

        verify(notificationRepository).retryLater(eq(MENTION_ID), eq(2), any(), any(), eq("mail queue is full"));
        verify(notificationRepository, never()).settle(any(), any(), any(), any(), any());
        verify(notificationRepository, never()).settleFailure(any(), anyInt(), any(), any(), any());
    }

    @Test
    void accessRevokedWhileQueuedSuppressesDeliveryBeforeSmtp() {
        stubCommentDelivery(commentMention(), notification(0));
        doAnswer(invocation -> {
                    Supplier<MentionNotifier.SendCheck> beforeSend = invocation.getArgument(1);
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    Map<UUID, DocumentAccessLevel> noAccess = new HashMap<>();
                    noAccess.put(BOB_ID, null);
                    when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(BOB_ID), false))
                            .thenReturn(noAccess);
                    MentionNotifier.SendCheck check = beforeSend.get();
                    assertThat(check.suppressedOutcome()).isEqualTo(MentionNotificationOutcome.NO_ACCESS);
                    onResult.accept(MentionNotice.Result.of(check.suppressedOutcome()));
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());

        service.dispatchPending();

        verify(notificationRepository).settle(eq(MENTION_ID), eq("NO_ACCESS"), any(), any(), any());
        verify(commentMentionRepository).markNotified(eq(MENTION_ID), any());
    }

    @Test
    void commentAccessReducedToViewWhileQueuedStripsExcerptAndThreadLink() {
        stubCommentDelivery(commentMention(), notification(0));
        AtomicReference<MentionNotice> sentNotice = new AtomicReference<>();
        doAnswer(invocation -> {
                    Supplier<MentionNotifier.SendCheck> beforeSend = invocation.getArgument(1);
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(BOB_ID), false))
                            .thenReturn(Map.of(BOB_ID, DocumentAccessLevel.VIEW));
                    MentionNotifier.SendCheck check = beforeSend.get();
                    sentNotice.set(check.notice());
                    onResult.accept(MentionNotice.Result.sent());
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());

        service.dispatchPending();

        assertThat(sentNotice.get()).isNotNull();
        assertThat(sentNotice.get().excerpt()).isNull();
        assertThat(sentNotice.get().link()).isEqualTo("http://localhost:3000/doc/" + DOCUMENT_ID);
    }

    private void failDeliveryWith(String reason) {
        doAnswer(invocation -> {
                    Supplier<MentionNotifier.SendCheck> beforeSend = invocation.getArgument(1);
                    Consumer<MentionNotice.Result> onResult = invocation.getArgument(2);
                    MentionNotifier.SendCheck check = beforeSend.get();
                    if (check.suppressedOutcome() != null) {
                        onResult.accept(MentionNotice.Result.of(check.suppressedOutcome()));
                    } else if (check.notice() != null) {
                        onResult.accept(MentionNotice.Result.failed(reason));
                    }
                    return null;
                })
                .when(notifier)
                .deliver(any(), any(), any());
    }

    private void stubCommentDelivery(CommentMention mention, MentionNotification notification) {
        when(commentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.of(notification));
        when(commentMentionRepository.findForDelivery(MENTION_ID)).thenReturn(Optional.of(mention));
        allow(bob);
    }

    private void stubDocumentDelivery(DocumentMention mention, MentionNotification notification) {
        when(documentMentionRepository.findPendingIds(any(), anyInt())).thenReturn(List.of(MENTION_ID));
        when(notificationRepository.claim(eq(MENTION_ID), any(), any())).thenReturn(1);
        when(notificationRepository.findById(MENTION_ID)).thenReturn(Optional.of(notification));
        when(documentMentionRepository.findForDelivery(MENTION_ID)).thenReturn(Optional.of(mention));
        allow(bob);
    }

    private void allow(User user) {
        when(userRepository.findById(user.getId())).thenReturn(Optional.of(user));
        when(workspaceAccessService.findMember(user.getId()))
                .thenReturn(Optional.of(new WorkspaceAccessService.Membership(workspace, null)));
        when(permissionService.resolveAccessForUsers(DOCUMENT_ID, List.of(user.getId()), false))
                .thenReturn(Map.of(user.getId(), DocumentAccessLevel.COMMENT));
    }

    private CommentMention commentMention() {
        CommentThread thread =
                CommentThread.builder().id(THREAD_ID).document(document).build();
        String body = """
                [{"type":"paragraph","content":[
                  {"type":"mention","props":{"userId":"%s","label":"Bob"}},
                  {"type":"text","text":" can you check this?"}]}
                ]
                """.formatted(BOB_ID);
        Comment comment = Comment.builder()
                .id(COMMENT_ID)
                .thread(thread)
                .body(body)
                .createdAt(OffsetDateTime.now())
                .build();
        return CommentMention.builder()
                .id(MENTION_ID)
                .comment(comment)
                .document(document)
                .mentionedUser(bob)
                .mentionedByUser(alice)
                .createdAt(OffsetDateTime.now())
                .build();
    }

    private DocumentMention documentMention() {
        return DocumentMention.builder()
                .id(MENTION_ID)
                .document(document)
                .mentionedUser(bob)
                .createdAt(OffsetDateTime.now())
                .build();
    }

    private static MentionNotification notification(int attempts) {
        return MentionNotification.builder()
                .mentionId(MENTION_ID)
                .outcome(MentionNotificationOutcome.FAILED)
                .attempts(attempts)
                .build();
    }

    /** Tracks transaction starts and commits without touching a database. */
    private static final class RecordingTransactionManager extends AbstractPlatformTransactionManager {

        private final ThreadLocal<Boolean> active = new ThreadLocal<>();
        private int commits;

        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected boolean isExistingTransaction(Object transaction) {
            return active.get() != null;
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
            active.set(Boolean.TRUE);
        }

        @Override
        protected Object doSuspend(Object transaction) {
            active.remove();
            return null;
        }

        @Override
        protected void doResume(Object transaction, Object suspendedResources) {
            active.set(Boolean.TRUE);
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
            commits++;
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
            // The regression path only commits.
        }

        @Override
        protected void doCleanupAfterCompletion(Object transaction) {
            active.remove();
        }
    }

    private static User user(UUID id, String name, String email) {
        return User.builder()
                .id(id)
                .email(email)
                .displayName(name)
                .passwordHash("$2a$12$hash")
                .active(true)
                .build();
    }
}
