package com.nextdocs.api.common.mail;

import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;

/**
 * The inverse of {@link MailRelayConfigured}, for the fallback notifier.
 *
 * <p>An inverse condition makes the SMTP and fallback beans mutually exclusive without
 * relying on the order in which a configuration class declares them.
 */
public final class MailRelayNotConfigured implements Condition {

    private final MailRelayConfigured configured = new MailRelayConfigured();

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
        return !configured.matches(context, metadata);
    }
}
