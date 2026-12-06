package com.nextdocs.api.notification.repository;

import com.nextdocs.api.notification.entity.MentionNotification;
import java.time.OffsetDateTime;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
public interface MentionNotificationRepository extends JpaRepository<MentionNotification, UUID> {

    /**
     * Claims a mention for this worker and holds the lease until {@code leaseUntil}.
     *
     * <p>Insert-only on purpose: an existing row means another worker owns the mention
     * or it was already settled, so this call loses and must leave it alone. That is
     * what makes two replicas safe without locking the source table.
     *
     * @return 1 when this call owns the delivery
     */
    @Transactional
    @Modifying
    @Query(value = """
            INSERT INTO mention_notifications
                (mention_id, outcome, attempts, next_attempt_at, created_at)
            VALUES (:mentionId, 'FAILED', 0, :leaseUntil, :now)
            ON CONFLICT (mention_id) DO NOTHING
            """, nativeQuery = true)
    int claim(
            @Param("mentionId") UUID mentionId,
            @Param("now") OffsetDateTime now,
            @Param("leaseUntil") OffsetDateTime leaseUntil);

    /**
     * Takes over a retry whose lease has expired, or whose backoff has elapsed.
     *
     * <p>The outcome and deadline guard is the whole point: a worker that was slow
     * enough to lose its lease cannot take a row the new owner is already sending, and
     * a settled row is never reopened. The attempt count is left alone because it
     * counts failed sends, which only the worker that observed the failure can record.
     *
     * @return 1 when this call owns the delivery
     */
    @Transactional
    @Modifying
    @Query(value = """
            UPDATE mention_notifications
               SET next_attempt_at = :leaseUntil
             WHERE mention_id = :mentionId
               AND outcome = 'FAILED'
               AND next_attempt_at <= :now
            """, nativeQuery = true)
    int reclaim(
            @Param("mentionId") UUID mentionId,
            @Param("now") OffsetDateTime now,
            @Param("leaseUntil") OffsetDateTime leaseUntil);

    /**
     * Extends an active claim lease right before submitting to SMTP, fencing the send
     * against concurrent reclaim if queue wait brought the original deadline close.
     *
     * @return 1 when the claim was still valid and extended to {@code sendLeaseUntil}
     */
    @Transactional
    @Modifying
    @Query(value = """
            UPDATE mention_notifications
               SET next_attempt_at = :sendLeaseUntil
             WHERE mention_id = :mentionId
               AND outcome = 'FAILED'
               AND next_attempt_at = :leaseUntil
               AND next_attempt_at > :now
            """, nativeQuery = true)
    int renewLease(
            @Param("mentionId") UUID mentionId,
            @Param("leaseUntil") OffsetDateTime leaseUntil,
            @Param("now") OffsetDateTime now,
            @Param("sendLeaseUntil") OffsetDateTime sendLeaseUntil);

    /**
     * Settles a row this worker still owns. The lease guard keeps a late report from a
     * worker whose lease was taken over from renaming the attempt the new owner runs.
     *
     * @return 1 when the row was still this worker's
     */
    @Transactional
    @Modifying
    @Query(value = """
            UPDATE mention_notifications
               SET outcome = :outcome,
                   next_attempt_at = NULL,
                   handled_at = :now,
                   last_error = :error
             WHERE mention_id = :mentionId
               AND outcome = 'FAILED'
               AND next_attempt_at = :leaseUntil
            """, nativeQuery = true)
    int settle(
            @Param("mentionId") UUID mentionId,
            @Param("outcome") String outcome,
            @Param("leaseUntil") OffsetDateTime leaseUntil,
            @Param("now") OffsetDateTime now,
            @Param("error") String error);

    /**
     * Settles a row as terminally {@code FAILED} after the retry budget is spent,
     * persisting the final failed-send count under the same lease fence.
     *
     * @return 1 when the row was still this worker's
     */
    @Transactional
    @Modifying
    @Query(value = """
            UPDATE mention_notifications
               SET outcome = 'FAILED',
                   attempts = :attempts,
                   next_attempt_at = NULL,
                   handled_at = :now,
                   last_error = :error
             WHERE mention_id = :mentionId
               AND outcome = 'FAILED'
               AND next_attempt_at = :leaseUntil
            """, nativeQuery = true)
    int settleFailure(
            @Param("mentionId") UUID mentionId,
            @Param("attempts") int attempts,
            @Param("leaseUntil") OffsetDateTime leaseUntil,
            @Param("now") OffsetDateTime now,
            @Param("error") String error);

    /**
     * Re-arms a failed send for its backoff deadline. Kept separate from
     * {@link #settle} because the row must stay claimable, and a terminal FAILED row
     * with a null deadline must never look claimable again.
     *
     * @return 1 when the row was still this worker's
     */
    @Transactional
    @Modifying
    @Query(value = """
            UPDATE mention_notifications
               SET outcome = 'FAILED',
                   attempts = :attempts,
                   next_attempt_at = :nextAttemptAt,
                   last_error = :error
             WHERE mention_id = :mentionId
               AND outcome = 'FAILED'
               AND next_attempt_at = :leaseUntil
            """, nativeQuery = true)
    int retryLater(
            @Param("mentionId") UUID mentionId,
            @Param("attempts") int attempts,
            @Param("leaseUntil") OffsetDateTime leaseUntil,
            @Param("nextAttemptAt") OffsetDateTime nextAttemptAt,
            @Param("error") String error);
}
