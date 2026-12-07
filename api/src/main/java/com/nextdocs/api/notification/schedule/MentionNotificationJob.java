package com.nextdocs.api.notification.schedule;

import com.nextdocs.api.notification.service.MentionNotificationService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Drains the mention notification queue.
 *
 * <p>The service does the work transactionally and hands sends to its own executor, so
 * a healthy pass is quick even when the relay is slow. The interval is short because a
 * mention is only useful while the reader is still looking at the page; the initial
 * delay keeps startup from competing with the first requests.
 */
@Slf4j
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "app.mention-notifications.email-enabled", havingValue = "true", matchIfMissing = true)
public class MentionNotificationJob {

    private final MentionNotificationService notificationService;

    @Scheduled(
            fixedDelayString = "${app.mention-notifications.interval-ms:5000}",
            initialDelayString = "${app.mention-notifications.initial-delay-ms:10000}")
    public void drain() {
        try {
            int handled = notificationService.dispatchPending();
            if (handled > 0) {
                log.debug("Handled {} mention notifications", handled);
            }
        } catch (RuntimeException e) {
            // A bad row or a transient database error must not stop the schedule.
            log.error("Mention notification pass failed: {}", e.getMessage(), e);
        }
    }
}
