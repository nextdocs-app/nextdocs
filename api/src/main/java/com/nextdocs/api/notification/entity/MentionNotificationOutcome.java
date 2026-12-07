package com.nextdocs.api.notification.entity;

/**
 * The terminal state of one mention delivery, plus the two states that are retried.
 *
 * <p>Only a {@link #FAILED} row whose lease has expired is picked up again, so a row
 * that was already sent can never be re-claimed into a second email by a crashed
 * worker or a second replica.
 */
public enum MentionNotificationOutcome {

    /** The email reached the relay. */
    SENT,

    /** Never queued for delivery: a repair crawl, or a body with no attributable author. */
    SUPPRESSED,

    /** The recipient can no longer read the page, or left the workspace. */
    NO_ACCESS,

    /** The account was deleted or deactivated after the mention was indexed. */
    UNSUBSCRIBABLE,

    /** This deployment has no mail transport; the queue is drained without sending. */
    DISABLED,

    /** A claim in progress, a failed attempt awaiting its backoff, or a spent budget. */
    FAILED
}
