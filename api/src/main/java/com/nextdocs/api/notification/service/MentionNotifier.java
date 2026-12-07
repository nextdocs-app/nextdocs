package com.nextdocs.api.notification.service;

import com.nextdocs.api.notification.entity.MentionNotificationOutcome;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Delivery seam for mention notices.
 *
 * <p>A notice is prepared after checking the recipient's access, and implementations that
 * queue work asynchronously run a pre-send check right before touching the transport so
 * revoked or downgraded grants never leak stale content. Unlike the invitation notifier,
 * a failure here is not the end of the story: the worker keeps the row and retries it
 * until the budget is spent.
 */
public interface MentionNotifier {

    /**
     * Decision returned immediately before transport: proceed with the (possibly
     * redacted) notice, suppress delivery with a terminal outcome, or abort silently
     * when the claim lease was lost.
     */
    record SendCheck(MentionNotice notice, MentionNotificationOutcome suppressedOutcome) {

        public static SendCheck send(MentionNotice notice) {
            return new SendCheck(notice, null);
        }

        public static SendCheck suppress(MentionNotificationOutcome outcome) {
            return new SendCheck(null, outcome);
        }

        public static SendCheck abort() {
            return new SendCheck(null, null);
        }
    }

    /**
     * Whether this deployment has a transport at all. Without one the worker still
     * settles rows as {@code DISABLED} instead of leaving them pending forever.
     */
    boolean isDeliveryConfigured();

    /**
     * Sends on the notifier's own executor, so one slow relay call cannot hold the
     * worker's transaction.
     *
     * @param notice the message to send
     * @param onResult called once with the outcome; a queue rejection must be reported
     *     rather than dropped, or the row stays claimed with nothing running
     */
    void deliver(MentionNotice notice, Consumer<MentionNotice.Result> onResult);

    /**
     * Sends after evaluating {@code beforeSend} immediately before touching the
     * transport. Returning {@link SendCheck#abort()} skips transport without calling
     * {@code onResult}, while {@link SendCheck#suppress(MentionNotificationOutcome)}
     * skips transport and settles the returned outcome.
     */
    default void deliver(
            MentionNotice notice, Supplier<SendCheck> beforeSend, Consumer<MentionNotice.Result> onResult) {
        SendCheck check = beforeSend.get();
        if (check == null || (check.notice() == null && check.suppressedOutcome() == null)) {
            return;
        }
        if (check.suppressedOutcome() != null) {
            onResult.accept(MentionNotice.Result.of(check.suppressedOutcome()));
            return;
        }
        deliver(check.notice(), onResult);
    }
}
