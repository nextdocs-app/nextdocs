package com.nextdocs.api.mention.repository;

import com.nextdocs.api.mention.entity.DocumentMention;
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
public interface DocumentMentionRepository extends JpaRepository<DocumentMention, UUID> {

    /** The current mention set for one document, with each person loaded. */
    @EntityGraph(attributePaths = "mentionedUser")
    List<DocumentMention> findAllByDocument_Id(UUID documentId);

    /** Marks a source row as terminally handled; a retrying send leaves it pending. */
    @Transactional
    @Modifying(clearAutomatically = true)
    @Query("UPDATE DocumentMention m SET m.notifiedAt = :notifiedAt WHERE m.id = :id AND m.notifiedAt IS NULL")
    int markNotified(@Param("id") UUID id, @Param("notifiedAt") OffsetDateTime notifiedAt);

    /** One pending claimed row with the document and workspace its notice needs. */
    @EntityGraph(attributePaths = {"mentionedUser", "document", "document.workspace"})
    @Query("SELECT m FROM DocumentMention m WHERE m.id = :id AND m.notifiedAt IS NULL")
    Optional<DocumentMention> findForDelivery(@Param("id") UUID id);

    /**
     * Ids of undelivered document mentions, oldest first; see
     * {@link CommentMentionRepository#findPendingIds} for the claim rule.
     */
    @Query(value = """
            SELECT m.id FROM document_mentions m
                 LEFT JOIN mention_notifications n ON n.mention_id = m.id
             WHERE m.notified_at IS NULL
               AND (n.mention_id IS NULL OR (n.outcome = 'FAILED' AND n.next_attempt_at <= :now))
             ORDER BY m.created_at ASC
             LIMIT :limit
            """, nativeQuery = true)
    List<UUID> findPendingIds(@Param("now") OffsetDateTime now, @Param("limit") int limit);
}
