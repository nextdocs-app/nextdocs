package com.nextdocs.api.mention.repository;

import com.nextdocs.api.mention.entity.CommentMention;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.EntityGraph;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
public interface CommentMentionRepository extends JpaRepository<CommentMention, UUID> {

    /** The current index rows for one comment, with the mentioned person loaded. */
    @EntityGraph(attributePaths = "mentionedUser")
    List<CommentMention> findAllByComment_Id(UUID commentId);

    /** Marks a source row as terminally handled; a retrying send leaves it pending. */
    @Transactional
    @Modifying(clearAutomatically = true)
    @Query("UPDATE CommentMention m SET m.notifiedAt = :notifiedAt WHERE m.id = :id AND m.notifiedAt IS NULL")
    int markNotified(@Param("id") UUID id, @Param("notifiedAt") OffsetDateTime notifiedAt);

    /** One claimed row with every association a notice reads; lazy loading ends with the claim transaction. */
    @EntityGraph(
            attributePaths = {"mentionedUser", "mentionedByUser", "comment.thread", "document", "document.workspace"})
    @Query("SELECT m FROM CommentMention m WHERE m.id = :id")
    Optional<CommentMention> findForDelivery(@Param("id") UUID id);

    /**
     * Ids of undelivered comment mentions, oldest first.
     *
     * <p>The delivery record is authoritative: a mention with no record is unclaimed,
     * and one whose record is FAILED and due is a retry or a crashed claim. Every other
     * outcome is settled and never selected again. The claim itself is the INSERT in
     * {@link com.nextdocs.api.notification.repository.MentionNotificationRepository},
     * so this query deliberately takes no row lock: a second replica may read the same
     * ids and simply lose the claim.
     */
    @Query(value = """
            SELECT m.id FROM comment_mentions m
                 LEFT JOIN mention_notifications n ON n.mention_id = m.id
             WHERE m.notified_at IS NULL
               AND (n.mention_id IS NULL OR (n.outcome = 'FAILED' AND n.next_attempt_at <= :now))
             ORDER BY m.created_at ASC
             LIMIT :limit
            """, nativeQuery = true)
    List<UUID> findPendingIds(@Param("now") OffsetDateTime now, @Param("limit") int limit);
}
