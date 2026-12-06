package com.nextdocs.api.common.mail;

import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;

/**
 * Whether an SMTP relay is configured.
 *
 * <p>Matches only a relay host with content: container runs pass an empty
 * {@code SPRING_MAIL_HOST} through when nothing is set, and a sender pointed at
 * nowhere would fail every delivery. Shared by every feature that sends mail so the
 * definition of "configured" cannot drift.
 */
public final class MailRelayConfigured implements Condition {

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
        String host = context.getEnvironment().getProperty("spring.mail.host", "");
        return host != null && !host.isBlank();
    }
}
