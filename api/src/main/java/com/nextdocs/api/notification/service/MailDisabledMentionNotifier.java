package com.nextdocs.api.notification.service;

import java.util.function.Consumer;

/**
 * Fallback notifier for deployments without SMTP.
 *
 * <p>It never sends, but it still reports an outcome: the worker must drain the queue
 * as {@code DISABLED} rather than leave every mention pending forever on an instance
 * that could never deliver it.
 */
public class MailDisabledMentionNotifier implements MentionNotifier {

    @Override
    public boolean isDeliveryConfigured() {
        return false;
    }

    @Override
    public void deliver(MentionNotice notice, Consumer<MentionNotice.Result> onResult) {
        onResult.accept(
                MentionNotice.Result.of(com.nextdocs.api.notification.entity.MentionNotificationOutcome.DISABLED));
    }
}
