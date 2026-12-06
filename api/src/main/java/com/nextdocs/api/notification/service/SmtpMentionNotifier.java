package com.nextdocs.api.notification.service;

import com.nextdocs.api.common.mail.EmailTemplates;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Consumer;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.mail.javamail.MimeMessagePreparator;
import org.springframework.web.util.HtmlUtils;

/**
 * Delivers mention notices over SMTP; the config activates it when a relay is set.
 *
 * <p>The message is built on the worker thread and sent on the notifier's own bounded
 * executor, so one slow relay call cannot hold the database transaction that claimed
 * the mention. The outcome travels back through the callback rather than an exception:
 * the worker owns the retry policy and the delivery record, not the transport.
 *
 * <p>Names, titles and comment excerpts are stored user input, so every interpolated
 * value is HTML-escaped and control characters are stripped from the Subject header to
 * prevent header injection. The notice never logs the body or the link.
 */
@Slf4j
public class SmtpMentionNotifier implements MentionNotifier {

    private final JavaMailSender mailSender;
    private final String from;
    private final Executor executor;

    public SmtpMentionNotifier(JavaMailSender mailSender, String from, Executor executor) {
        this.mailSender = mailSender;
        this.from = from;
        this.executor = executor;
    }

    @Override
    public boolean isDeliveryConfigured() {
        return true;
    }

    @Override
    public void deliver(MentionNotice notice, Consumer<MentionNotice.Result> onResult) {
        deliver(notice, () -> SendCheck.send(notice), onResult);
    }

    @Override
    public void deliver(MentionNotice notice, Supplier<SendCheck> beforeSend, Consumer<MentionNotice.Result> onResult) {
        try {
            executor.execute(() -> {
                SendCheck check;
                try {
                    check = beforeSend.get();
                } catch (RuntimeException e) {
                    log.debug(
                            "Mention email {} could not verify claim or access: {}",
                            notice.mentionId(),
                            e.getMessage());
                    return;
                }
                if (check == null || (check.notice() == null && check.suppressedOutcome() == null)) {
                    log.debug(
                            "Mention email {} skipped because its claim expired or was taken over", notice.mentionId());
                    return;
                }
                if (check.suppressedOutcome() != null) {
                    log.debug(
                            "Mention email {} suppressed before SMTP transport ({})",
                            notice.mentionId(),
                            check.suppressedOutcome());
                    onResult.accept(MentionNotice.Result.of(check.suppressedOutcome()));
                    return;
                }
                MimeMessagePreparator message = message(check.notice());
                try {
                    mailSender.send(message);
                } catch (RuntimeException e) {
                    // A transport can fail with more than MailException; the row is
                    // claimed either way, so every failure has to reach the retry policy.
                    log.debug("Mention email {} was refused: {}", notice.mentionId(), e.getMessage());
                    onResult.accept(MentionNotice.Result.failed(e.getMessage()));
                    return;
                }
                // Outside the catch so a settlement failure is not reported as a send
                // failure and retried twice for the same message.
                onResult.accept(MentionNotice.Result.sent());
            });
        } catch (RejectedExecutionException e) {
            // The configured executor wraps a full queue in TaskRejectedException, but a
            // row is claimed either way: defer it without burning an SMTP attempt.
            log.debug("Mention email {} could not be queued: {}", notice.mentionId(), e.getMessage());
            onResult.accept(MentionNotice.Result.deferred("mail queue is full"));
        }
    }

    private MimeMessagePreparator message(MentionNotice notice) {
        boolean comment = notice.authorName() != null;
        String title = subjectPart(notice.documentTitle());
        String author = comment ? subjectPart(notice.authorName()) : null;
        String subject = comment ? author + " mentioned you in " + title : "You were mentioned in " + title;

        String plainBody = plainBody(notice, comment);
        String htmlBody = htmlBody(notice, comment);

        return mimeMessage -> {
            MimeMessageHelper helper = new MimeMessageHelper(mimeMessage, true, StandardCharsets.UTF_8.name());
            helper.setFrom(from);
            helper.setTo(notice.recipientEmail());
            helper.setSubject(subject);
            helper.setText(plainBody, htmlBody);
        };
    }

    private static String plainBody(MentionNotice notice, boolean comment) {
        StringBuilder body = new StringBuilder();
        body.append(greeting(notice.recipientName())).append("\n\n");
        if (comment) {
            body.append(notice.authorName())
                    .append(" mentioned you in \"")
                    .append(notice.documentTitle())
                    .append("\".");
        } else {
            body.append("You were mentioned in \"")
                    .append(notice.documentTitle())
                    .append("\".");
        }
        if (comment && notice.excerpt() != null && !notice.excerpt().isBlank()) {
            body.append("\n\n> ").append(notice.excerpt());
        }
        String ctaLabel = hasThreadLink(notice) ? "View comment" : "Open page";
        body.append("\n\n").append(ctaLabel).append(": ").append(notice.link()).append("\n");
        return body.toString();
    }

    private static String htmlBody(MentionNotice notice, boolean comment) {
        StringBuilder body = new StringBuilder();
        body.append("<p style=\"margin:0 0 12px 0;color:#52525b;font-size:14px;\">")
                .append(HtmlUtils.htmlEscape(greeting(notice.recipientName())))
                .append("</p>");
        if (comment) {
            body.append("<p style=\"margin:0;color:#18181b;\"><strong>")
                    .append(HtmlUtils.htmlEscape(notice.authorName()))
                    .append("</strong> mentioned you in <strong>")
                    .append(HtmlUtils.htmlEscape(notice.documentTitle()))
                    .append("</strong>.</p>");
            if (notice.excerpt() != null && !notice.excerpt().isBlank()) {
                body.append(EmailTemplates.quote(notice.excerpt()));
            }
        } else {
            body.append("<p style=\"margin:0;color:#18181b;\">You were mentioned in <strong>")
                    .append(HtmlUtils.htmlEscape(notice.documentTitle()))
                    .append("</strong>.</p>");
        }
        String ctaLabel = hasThreadLink(notice) ? "View comment" : "Open page";
        return EmailTemplates.card(
                body.toString(),
                ctaLabel,
                notice.link(),
                "You received this notification because you were mentioned on NextDocs.");
    }

    private static boolean hasThreadLink(MentionNotice notice) {
        return notice.link() != null && notice.link().contains("?comment=");
    }

    private static String greeting(String recipientName) {
        return recipientName == null || recipientName.isBlank() ? "Hi," : "Hi " + recipientName.strip() + ",";
    }

    /** CR/LF in a stored name would otherwise start a new header. */
    private static String subjectPart(String value) {
        return value == null ? "" : value.replaceAll("\\p{Cntrl}+", " ").strip();
    }
}
