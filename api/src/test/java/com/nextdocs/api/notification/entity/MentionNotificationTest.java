package com.nextdocs.api.notification.entity;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class MentionNotificationTest {

    @Test
    void suppliesACreationTimeWhenOneWasNotSet() {
        MentionNotification notification = new MentionNotification();

        notification.applyCreatedAt();

        assertThat(notification.getCreatedAt()).isNotNull();
    }

    @Test
    void keepsAnExplicitCreationTime() {
        OffsetDateTime createdAt = OffsetDateTime.of(2026, 1, 2, 3, 4, 5, 0, ZoneOffset.UTC);
        MentionNotification notification = new MentionNotification();
        notification.setCreatedAt(createdAt);

        notification.applyCreatedAt();

        assertThat(notification.getCreatedAt()).isEqualTo(createdAt);
    }
}
