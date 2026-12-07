package com.nextdocs.api.notification.service;

import com.nextdocs.api.comment.util.CommentPlainText;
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
import com.nextdocs.api.workspace.service.WorkspaceAccessService;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Turns pending mention rows into emails.
 *
 * <p>The source tables are the queue: a mention is pending while {@code notified_at} is
 * null. A pass claims each candidate by inserting its {@code mention_notifications}
 * row, so two replicas cannot both send it, then re-checks access at delivery time
 * because a grant can be revoked long after the mention was indexed. The send itself
 * runs on the notifier's executor; this method only builds snapshots, so no entity is
 * touched once the claim transaction ends.
 *
 * <p>Failures are retried with exponential backoff until {@code max-attempts}, and a
 * crash between claim and send is recovered by the lease: an unsettled row becomes
 * eligible again after {@code lease}. Delivery is therefore at-least-once, which is the
 * right trade for a notice: a rare duplicate is better than a mention that silently
 * disappears when the API stops mid-pass. Settling a claim also stamps the source
 * row's {@code notified_at}, so the partial pending index only holds live work.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class MentionNotificationService {

    private final CommentMentionRepository commentMentionRepository;
    private final DocumentMentionRepository documentMentionRepository;
    private final MentionNotificationRepository notificationRepository;
    private final PermissionService permissionService;
    private final WorkspaceAccessService workspaceAccessService;
    private final UserRepository userRepository;
    private final MentionNotifier notifier;
    private final ObjectMapper objectMapper;
    private final MentionNotificationProperties properties;
    private final TransactionTemplate mentionSettlementTransactionTemplate;

    @Value("${app.web.base-url}")
    private String webBaseUrl;

    /**
     * One worker pass. Transactional so the claims and the pending reads see one
     * consistent queue. Sends are queued only after this transaction commits, so a
     * delivery can never settle a claim the worker itself cannot see yet.
     *
     * @return mentions this pass claimed (queued, suppressed, drained or given up on);
     *     candidates whose claim or access check was lost are not counted
     */
    @Transactional
    public int dispatchPending() {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        int limit = Math.max(1, properties.getBatchSize());
        List<Claimed<CommentMention>> comments = claimComments(now, limit);
        List<Claimed<DocumentMention>> documents = claimDocuments(now, limit);

        if (!notifier.isDeliveryConfigured()) {
            int drained = 0;
            for (Claimed<CommentMention> claimed : comments) {
                drained += settle(claimed, MentionNotificationOutcome.DISABLED, now, null) ? 1 : 0;
            }
            for (Claimed<DocumentMention> claimed : documents) {
                drained += settle(claimed, MentionNotificationOutcome.DISABLED, now, null) ? 1 : 0;
            }
            if (drained > 0) {
                log.debug("Drained {} mention notifications without mail delivery configured", drained);
            }
            return drained;
        }

        int handled = 0;
        List<Prepared> prepared = new ArrayList<>();
        for (Claimed<CommentMention> claimed : comments) {
            Prepared notice = prepareComment(claimed, now);
            if (notice == null) {
                handled++;
            } else {
                prepared.add(notice);
            }
        }
        for (Claimed<DocumentMention> claimed : documents) {
            Prepared notice = prepareDocument(claimed, now);
            if (notice == null) {
                handled++;
            } else {
                prepared.add(notice);
            }
        }
        sendAllAfterCommit(prepared);
        return handled + prepared.size();
    }

    private List<Claimed<CommentMention>> claimComments(OffsetDateTime now, int limit) {
        List<Claimed<CommentMention>> claimed = new ArrayList<>();
        for (UUID id : commentMentionRepository.findPendingIds(now, limit)) {
            Claimed<CommentMention> entry = claim(id, now, true);
            if (entry == null) {
                continue;
            }
            // The claim exists but the source row may have been removed by an edit
            // between the candidate read and the claim; settle rather than retry.
            CommentMention mention =
                    commentMentionRepository.findForDelivery(id).orElse(null);
            if (mention == null) {
                settle(id, entry.leaseUntil(), MentionNotificationOutcome.SUPPRESSED, now, null, true);
                continue;
            }
            claimed.add(new Claimed<>(id, mention, entry.notification(), entry.leaseUntil(), true));
        }
        return claimed;
    }

    private List<Claimed<DocumentMention>> claimDocuments(OffsetDateTime now, int limit) {
        List<Claimed<DocumentMention>> claimed = new ArrayList<>();
        for (UUID id : documentMentionRepository.findPendingIds(now, limit)) {
            Claimed<DocumentMention> entry = claim(id, now, false);
            if (entry == null) {
                continue;
            }
            DocumentMention mention =
                    documentMentionRepository.findForDelivery(id).orElse(null);
            if (mention == null) {
                settle(id, entry.leaseUntil(), MentionNotificationOutcome.SUPPRESSED, now, null, false);
                continue;
            }
            claimed.add(new Claimed<>(id, mention, entry.notification(), entry.leaseUntil(), false));
        }
        return claimed;
    }

    /**
     * Claims a candidate, or takes over a due retry. A null answer means another worker
     * owns it or it is settled, and this pass must not touch it.
     */
    private <T> Claimed<T> claim(UUID mentionId, OffsetDateTime now, boolean comment) {
        OffsetDateTime leaseUntil = now.plus(properties.getLease());
        if (notificationRepository.claim(mentionId, now, leaseUntil) == 0
                && notificationRepository.reclaim(mentionId, now, leaseUntil) == 0) {
            return null;
        }
        MentionNotification notification =
                notificationRepository.findById(mentionId).orElse(null);
        if (notification == null) {
            return null;
        }
        return new Claimed<>(mentionId, null, notification, leaseUntil, comment);
    }

    private Prepared prepareComment(Claimed<CommentMention> claimed, OffsetDateTime now) {
        CommentMention mention = claimed.value();
        User recipient = mention.getMentionedUser();
        Document document = mention.getDocument();

        RecipientAccess access = recipientAccess(recipient, document);
        if (access.ineligible() != null) {
            settle(claimed, access.ineligible(), now, null);
            return null;
        }

        String title = title(document);
        String author = mention.getMentionedByUser() == null
                ? "Someone"
                : safe(mention.getMentionedByUser().getDisplayName(), "Someone");
        // A VIEW-only reader has no comments rail, so a ?comment= link would point at
        // a thread the page never opens. Send the page instead, without the excerpt.
        boolean commentReadable = access.level().allowsComment();
        String excerpt = commentReadable
                ? CommentPlainText.excerpt(parse(mention.getComment().getBody()))
                : null;
        String link = baseUrl() + "/doc/" + document.getId()
                + (commentReadable
                        ? "?comment=" + mention.getComment().getThread().getId()
                        : "");

        MentionNotice notice = new MentionNotice(
                mention.getId(), recipient.getEmail(), recipient.getDisplayName(), title, author, excerpt, link);
        return prepared(notice, recipient, document, claimed);
    }

    private Prepared prepareDocument(Claimed<DocumentMention> claimed, OffsetDateTime now) {
        DocumentMention mention = claimed.value();
        User recipient = mention.getMentionedUser();
        Document document = mention.getDocument();

        RecipientAccess access = recipientAccess(recipient, document);
        if (access.ineligible() != null) {
            settle(claimed, access.ineligible(), now, null);
            return null;
        }

        MentionNotice notice = new MentionNotice(
                mention.getId(),
                recipient.getEmail(),
                recipient.getDisplayName(),
                title(document),
                null,
                null,
                baseUrl() + "/doc/" + document.getId());
        return prepared(notice, recipient, document, claimed);
    }

    /**
     * Evaluates recipient eligibility and effective identity access when preparing a notice
     * and again immediately before SMTP transport. Membership or a grant can change while
     * a notice sits queued on the send executor, so failing either check suppresses
     * delivery without leaking page existence, and dropping to {@code VIEW} removes
     * comment excerpts and thread links before the message is built.
     */
    private RecipientAccess recipientAccess(User recipient, Document document) {
        return recipientAccess(recipient, document.getWorkspace().getId(), document.getId());
    }

    private RecipientAccess recipientAccess(User recipient, UUID workspaceId, UUID documentId) {
        if (recipient == null || !recipient.isActive()) {
            return new RecipientAccess(MentionNotificationOutcome.UNSUBSCRIBABLE, null);
        }
        boolean member = workspaceAccessService
                .findMember(recipient.getId())
                .map(membership -> membership.workspace().getId().equals(workspaceId))
                .orElse(false);
        DocumentAccessLevel level = permissionService
                .resolveAccessForUsers(documentId, List.of(recipient.getId()), false)
                .get(recipient.getId());
        if (!member || level == null || !level.allowsRead()) {
            return new RecipientAccess(MentionNotificationOutcome.NO_ACCESS, null);
        }
        return new RecipientAccess(null, level);
    }

    private static Prepared prepared(MentionNotice notice, User recipient, Document document, Claimed<?> claimed) {
        return new Prepared(
                notice,
                recipient.getId(),
                document.getWorkspace().getId(),
                document.getId(),
                claimed.notification().getAttempts(),
                claimed.leaseUntil(),
                claimed.comment());
    }

    /**
     * Queues sends after the claim transaction commits. A callback that settles a row
     * the worker could not see yet would silently lose the claim until its lease expires.
     */
    private void sendAllAfterCommit(List<Prepared> prepared) {
        if (prepared.isEmpty()) {
            return;
        }
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    prepared.forEach(MentionNotificationService.this::send);
                }
            });
        } else {
            prepared.forEach(this::send);
        }
    }

    private void send(Prepared prepared) {
        MentionNotice notice = prepared.notice();
        AtomicReference<OffsetDateTime> activeLease = new AtomicReference<>(prepared.leaseUntil());
        AtomicBoolean callbackReported = new AtomicBoolean(false);
        try {
            notifier.deliver(notice, () -> verifyBeforeSend(prepared, activeLease), result -> {
                callbackReported.set(true);
                record(notice.mentionId(), activeLease.get(), prepared.attempts(), prepared.comment(), result);
            });
        } catch (RuntimeException e) {
            if (callbackReported.get()) {
                // Recording a synchronous callback (such as queue-full deferral) failed;
                // leave the claim untouched for lease recovery instead of turning it into
                // a failed send attempt.
                log.warn(
                        "Failed to record delivery outcome for mention notification {}: {}",
                        notice.mentionId(),
                        describe(e));
                return;
            }
            // A notifier that throws instead of reporting must not leave the row
            // claimed until the lease expires.
            record(
                    notice.mentionId(),
                    activeLease.get(),
                    prepared.attempts(),
                    prepared.comment(),
                    MentionNotice.Result.failed(describe(e)));
        }
    }

    private MentionNotifier.SendCheck verifyBeforeSend(Prepared prepared, AtomicReference<OffsetDateTime> activeLease) {
        UUID mentionId = prepared.notice().mentionId();
        OffsetDateTime expectedLease = activeLease.get();
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        OffsetDateTime sendLease = now.plus(properties.getLease());
        AtomicReference<MentionNotifier.SendCheck> decision = new AtomicReference<>(MentionNotifier.SendCheck.abort());
        mentionSettlementTransactionTemplate.executeWithoutResult(status -> {
            if (notificationRepository.renewLease(mentionId, expectedLease, now, sendLease) == 0) {
                return;
            }
            User recipient = userRepository.findById(prepared.recipientId()).orElse(null);
            RecipientAccess access = recipientAccess(recipient, prepared.workspaceId(), prepared.documentId());
            if (access.ineligible() != null) {
                decision.set(MentionNotifier.SendCheck.suppress(access.ineligible()));
                return;
            }
            MentionNotice readyNotice = prepared.comment() && !access.level().allowsComment()
                    ? prepared.notice().withoutCommentDetails()
                    : prepared.notice();
            decision.set(MentionNotifier.SendCheck.send(readyNotice));
        });
        MentionNotifier.SendCheck result = decision.get();
        if (result.notice() != null || result.suppressedOutcome() != null) {
            activeLease.set(sendLease);
        }
        return result;
    }

    private void record(
            UUID mentionId, OffsetDateTime leaseUntil, int attempts, boolean comment, MentionNotice.Result result) {
        // The executor thread has no transaction, and the notification row and its
        // source stamp must commit together. A queue-full result arrives synchronously
        // from afterCommit, while the completed claim transaction is still bound to the
        // thread, so this must open a new transaction rather than join that one.
        mentionSettlementTransactionTemplate.executeWithoutResult(
                status -> recordInTransaction(mentionId, leaseUntil, attempts, comment, result));
    }

    private void recordInTransaction(
            UUID mentionId, OffsetDateTime leaseUntil, int attempts, boolean comment, MentionNotice.Result result) {
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
        if (result.outcome() != MentionNotificationOutcome.FAILED) {
            if (!settle(mentionId, leaseUntil, result.outcome(), now, null, comment)) {
                log.debug("Mention notification {} was settled by another worker", mentionId);
            }
            return;
        }

        String error = truncate(describe(result.error()));
        if (result.deferred()) {
            OffsetDateTime nextAttemptAt = now.plus(properties.getRetryBaseDelay());
            if (notificationRepository.retryLater(mentionId, attempts, leaseUntil, nextAttemptAt, error) == 0) {
                log.debug("Mention notification {} was taken over before its deferral was recorded", mentionId);
            }
            return;
        }

        int failedAttempts = attempts + 1;
        if (failedAttempts >= Math.max(1, properties.getMaxAttempts())) {
            if (settleFailure(mentionId, failedAttempts, leaseUntil, now, error, comment)) {
                log.warn("Gave up on mention notification {} after {} attempts: {}", mentionId, failedAttempts, error);
            }
            return;
        }

        OffsetDateTime nextAttemptAt = now.plus(backoff(failedAttempts));
        if (notificationRepository.retryLater(mentionId, failedAttempts, leaseUntil, nextAttemptAt, error) == 0) {
            log.debug("Mention notification {} was taken over before its retry was recorded", mentionId);
        }
    }

    private boolean settle(Claimed<?> claimed, MentionNotificationOutcome outcome, OffsetDateTime now, String error) {
        return settle(claimed.mentionId(), claimed.leaseUntil(), outcome, now, error, claimed.comment());
    }

    private boolean settle(
            UUID mentionId,
            OffsetDateTime leaseUntil,
            MentionNotificationOutcome outcome,
            OffsetDateTime now,
            String error,
            boolean comment) {
        if (notificationRepository.settle(mentionId, outcome.name(), leaseUntil, now, error) == 0) {
            return false;
        }
        markSourceNotified(mentionId, now, comment);
        return true;
    }

    private boolean settleFailure(
            UUID mentionId,
            int failedAttempts,
            OffsetDateTime leaseUntil,
            OffsetDateTime now,
            String error,
            boolean comment) {
        if (notificationRepository.settleFailure(mentionId, failedAttempts, leaseUntil, now, error) == 0) {
            return false;
        }
        markSourceNotified(mentionId, now, comment);
        return true;
    }

    private void markSourceNotified(UUID mentionId, OffsetDateTime now, boolean comment) {
        // A terminal outcome closes the source row in the same transaction, so the
        // pending index shrinks instead of keeping every mention ever created.
        if (comment) {
            commentMentionRepository.markNotified(mentionId, now);
        } else {
            documentMentionRepository.markNotified(mentionId, now);
        }
    }

    /** Capped exponential backoff: 30 s, 1 min, 2 min, ... up to the configured ceiling. */
    private Duration backoff(int failedAttempts) {
        Duration base = properties.getRetryBaseDelay();
        int shift = Math.min(Math.max(0, failedAttempts - 1), 20);
        Duration delay = base.multipliedBy(1L << shift);
        return delay.compareTo(properties.getRetryMaxDelay()) > 0 ? properties.getRetryMaxDelay() : delay;
    }

    private String baseUrl() {
        return webBaseUrl.endsWith("/") ? webBaseUrl.substring(0, webBaseUrl.length() - 1) : webBaseUrl;
    }

    private String title(Document document) {
        return safe(document.getTitle(), "Untitled");
    }

    private static String safe(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value.strip();
    }

    private JsonNode parse(String body) {
        try {
            return objectMapper.readTree(body);
        } catch (RuntimeException e) {
            // The body was validated on write, so this only happens to legacy rows.
            log.debug("Could not parse a comment body for a mention excerpt: {}", e.getMessage());
            return null;
        }
    }

    private static String describe(RuntimeException e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    private static String describe(String error) {
        return error == null || error.isBlank() ? "send failed" : error;
    }

    private static String truncate(String value) {
        return value.length() <= 500 ? value : value.substring(0, 500);
    }

    /** The delivery-time check and the level it resolved, reused to shape the link. */
    private record RecipientAccess(MentionNotificationOutcome ineligible, DocumentAccessLevel level) {}

    /** A claimed source row plus the delivery record that names its lease. */
    private record Claimed<T>(
            UUID mentionId, T value, MentionNotification notification, OffsetDateTime leaseUntil, boolean comment) {}

    /** A message built inside the claim transaction, delivered after it commits. */
    private record Prepared(
            MentionNotice notice,
            UUID recipientId,
            UUID workspaceId,
            UUID documentId,
            int attempts,
            OffsetDateTime leaseUntil,
            boolean comment) {}
}
