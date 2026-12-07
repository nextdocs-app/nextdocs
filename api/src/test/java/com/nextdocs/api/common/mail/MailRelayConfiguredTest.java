package com.nextdocs.api.common.mail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.env.Environment;

class MailRelayConfiguredTest {

    private final ConditionContext context = mock(ConditionContext.class);
    private final Environment environment = mock(Environment.class);
    private final MailRelayConfigured condition = new MailRelayConfigured();

    @Test
    void treatsAMissingHostAsUnconfigured() {
        when(context.getEnvironment()).thenReturn(environment);
        when(environment.getProperty("spring.mail.host", "")).thenReturn(null);

        assertThat(condition.matches(context, null)).isFalse();
    }

    @Test
    void treatsABlankHostAsUnconfigured() {
        when(context.getEnvironment()).thenReturn(environment);
        when(environment.getProperty("spring.mail.host", "")).thenReturn("   ");

        assertThat(condition.matches(context, null)).isFalse();
    }

    @Test
    void requiresAHostWithContent() {
        when(context.getEnvironment()).thenReturn(environment);
        when(environment.getProperty("spring.mail.host", "")).thenReturn("smtp.example.com");

        assertThat(condition.matches(context, null)).isTrue();
    }
}
