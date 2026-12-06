package com.nextdocs.api.notification.config;

import java.time.Duration;
import lombok.Getter;
import lombok.Setter;
import org.springframework.boot.context.properties.ConfigurationProperties;

/** Tuning for the mention email worker. */
@ConfigurationProperties(prefix = "app.mention-notifications")
@Getter
@Setter
public class MentionNotificationProperties {

    /** Mentions claimed in one pass, per source. */
    private int batchSize = 50;

    /** Failed sends before a mention is given up on. */
    private int maxAttempts = 3;

    /** First retry delay; doubles per failed attempt. */
    private Duration retryBaseDelay = Duration.ofSeconds(30);

    /** Cap for the exponential backoff, so a long relay outage stays bounded. */
    private Duration retryMaxDelay = Duration.ofHours(1);

    /**
     * How long a claim is honoured before another worker may take it over. This covers
     * queue wait, not just one relay call: with two send workers, a 200-task queue and
     * the 5 s SMTP connect/read/write timeouts, draining a full queue can take about
     * 25 minutes. Too short re-sends queued mail; too long leaves a crashed claim stuck.
     */
    private Duration lease = Duration.ofMinutes(30);
}
