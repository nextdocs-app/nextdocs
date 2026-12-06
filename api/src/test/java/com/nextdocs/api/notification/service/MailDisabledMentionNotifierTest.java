package com.nextdocs.api.notification.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.nextdocs.api.notification.entity.MentionNotificationOutcome;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class MailDisabledMentionNotifierTest {

    private final MailDisabledMentionNotifier notifier = new MailDisabledMentionNotifier();

    @Test
    void reportsThatDeliveryIsNotConfigured() {
        assertThat(notifier.isDeliveryConfigured()).isFalse();
    }

    @Test
    void reportsADisabledOutcomeWithoutSending() {
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(notice(), result::set);

        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.DISABLED);
        assertThat(result.get().error()).isNull();
    }

    private static MentionNotice notice() {
        return new MentionNotice(
                UUID.randomUUID(), "bob@example.com", "Bob", "Roadmap", null, null, "http://localhost:3000/doc/1");
    }
}
