package com.nextdocs.api.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import org.junit.jupiter.api.Test;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

class MentionNotifierConfigTest {

    private final MentionNotifierConfig config = new MentionNotifierConfig();

    @Test
    void buildsABoundedMailExecutor() {
        ThreadPoolTaskExecutor executor = config.mentionMailExecutor(3);

        assertThat(executor.getCorePoolSize()).isEqualTo(3);
        assertThat(executor.getMaxPoolSize()).isEqualTo(3);
        assertThat(executor.getThreadNamePrefix()).isEqualTo("mention-mail-");
        executor.shutdown();
    }

    @Test
    void buildsTheSmtpNotifier() {
        SmtpMentionNotifier notifier =
                config.smtpMentionNotifier(mock(JavaMailSender.class), "from@example.com", Runnable::run);

        assertThat(notifier).isNotNull();
    }

    @Test
    void buildsTheDisabledNotifier() {
        assertThat(config.mailDisabledMentionNotifier()).isInstanceOf(MailDisabledMentionNotifier.class);
    }
}
