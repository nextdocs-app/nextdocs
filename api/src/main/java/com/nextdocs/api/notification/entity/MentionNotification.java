package com.nextdocs.api.notification.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

/**
 * How one mention row left the pending queue.
 *
 * <p>The id is the source mention's id, not a foreign key: the mention tables own
 * their own delete paths, and this row is only the delivery record for an id that
 * may no longer exist by the time a retry runs.
 */
@Entity
@Table(name = "mention_notifications")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class MentionNotification {

    @Id
    private UUID mentionId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private MentionNotificationOutcome outcome;

    @Column(nullable = false)
    @Builder.Default
    private int attempts = 0;

    /** When a FAILED row becomes eligible again; null for every settled outcome. */
    @Column(name = "next_attempt_at")
    private OffsetDateTime nextAttemptAt;

    @Column(name = "last_error", length = 500)
    private String lastError;

    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @Column(name = "handled_at")
    private OffsetDateTime handledAt;

    /** The H2 test schema is built by Hibernate, so the service supplies the time. */
    @PrePersist
    void applyCreatedAt() {
        if (createdAt == null) {
            createdAt = OffsetDateTime.now(ZoneOffset.UTC);
        }
    }
}
