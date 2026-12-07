package com.nextdocs.api.notification.service;

import com.nextdocs.api.common.mail.MailRelayConfigured;
import com.nextdocs.api.common.mail.MailRelayNotConfigured;
import java.util.concurrent.Executor;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Chooses how mention notices travel: over SMTP when a relay is configured, and a
 * notifier that drains the queue as undeliverable otherwise.
 *
 * <p>The fallback uses the inverse relay condition rather than relying on bean-method
 * declaration order, and still yields to an explicitly supplied notifier. The relay
 * condition is shared with the invite notifier so both agree on what "configured" means.
 */
@Configuration
public class MentionNotifierConfig {

    /**
     * Sends outlive the worker pass that queued them, so they get their own bounded
     * pool: a slow relay must starve neither HTTP workers nor the worker itself. The
     * queue holds two capped batches; the claim lease in MentionNotificationProperties
     * is sized above the worst-case time to drain it.
     */
    @Bean
    @Conditional(MailRelayConfigured.class)
    public ThreadPoolTaskExecutor mentionMailExecutor(@Value("${app.mail.mention-send-workers:2}") int workers) {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(workers);
        executor.setMaxPoolSize(workers);
        executor.setQueueCapacity(200);
        executor.setThreadNamePrefix("mention-mail-");
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(30);
        return executor;
    }

    /**
     * A synchronous notifier can report from {@code afterCommit}, when the committed claim
     * transaction is still bound to the thread. Settlement must start its own transaction;
     * joining that one would run the update after its commit and lose it.
     */
    @Bean
    public TransactionTemplate mentionSettlementTransactionTemplate(PlatformTransactionManager transactionManager) {
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        return template;
    }

    @Bean
    @Conditional(MailRelayConfigured.class)
    public SmtpMentionNotifier smtpMentionNotifier(
            JavaMailSender mailSender,
            @Value("${app.mail.from}") String from,
            @Qualifier("mentionMailExecutor") Executor mentionMailExecutor) {
        return new SmtpMentionNotifier(mailSender, from, mentionMailExecutor);
    }

    @Bean
    @Conditional(MailRelayNotConfigured.class)
    @ConditionalOnMissingBean(MentionNotifier.class)
    public MailDisabledMentionNotifier mailDisabledMentionNotifier() {
        return new MailDisabledMentionNotifier();
    }
}
