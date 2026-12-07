package com.nextdocs.api.notification.service;

import com.nextdocs.api.notification.entity.MentionNotificationOutcome;
import java.util.UUID;

/**
 * One mention email, fully resolved at build time.
 *
 * <p>Every field is a snapshot: the notice is handed to a send executor after the
 * worker's transaction has ended, so it must not point at an entity or a lazily
 * loaded association.
 *
 * @param mentionId the source row this delivery settles
 * @param recipientEmail the address the account signs in with
 * @param recipientName the recipient's display name, for the greeting
 * @param documentTitle the page title at the moment the notice was built
 * @param authorName who wrote the mentioning text, or null for a document body
 * @param excerpt plain text of the mentioning comment, or null for a document body or
 *     a reader who cannot open the comment rail
 * @param link the page, or the comment thread when the recipient can open it
 */
public record MentionNotice(
        UUID mentionId,
        String recipientEmail,
        String recipientName,
        String documentTitle,
        String authorName,
        String excerpt,
        String link) {

    /**
     * Drops the comment excerpt and thread query parameter when a reader's access is
     * reduced to {@code VIEW} before SMTP transport.
     */
    public MentionNotice withoutCommentDetails() {
        int query = link == null ? -1 : link.indexOf("?comment=");
        String pageLink = query >= 0 ? link.substring(0, query) : link;
        return new MentionNotice(mentionId, recipientEmail, recipientName, documentTitle, authorName, null, pageLink);
    }

    /**
     * The outcome a send reports. A relay failure is retried while the budget lasts;
     * a local queue deferral stays retryable without burning an SMTP attempt;
     * everything else is final for this row.
     */
    public record Result(MentionNotificationOutcome outcome, String error, boolean deferred) {

        public Result(MentionNotificationOutcome outcome, String error) {
            this(outcome, error, false);
        }

        public static Result sent() {
            return new Result(MentionNotificationOutcome.SENT, null, false);
        }

        public static Result of(MentionNotificationOutcome outcome) {
            return new Result(outcome, null, false);
        }

        public static Result failed(String error) {
            return new Result(MentionNotificationOutcome.FAILED, error, false);
        }

        public static Result deferred(String error) {
            return new Result(MentionNotificationOutcome.FAILED, error, true);
        }
    }
}
