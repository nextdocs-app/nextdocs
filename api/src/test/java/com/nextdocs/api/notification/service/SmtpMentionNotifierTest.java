package com.nextdocs.api.notification.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import com.nextdocs.api.notification.entity.MentionNotificationOutcome;
import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;
import jakarta.mail.internet.MimeMultipart;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessagePreparator;
import org.springframework.test.util.ReflectionTestUtils;

class SmtpMentionNotifierTest {

    private static final String LINK = "http://localhost:3000/doc/abc?comment=thread-1";

    private final JavaMailSender mailSender = mock(JavaMailSender.class);
    private final SmtpMentionNotifier notifier =
            new SmtpMentionNotifier(mailSender, "NextDocs <no-reply@example.com>", Runnable::run);

    @Test
    void isDeliveryConfigured_isTrue() {
        assertThat(notifier.isDeliveryConfigured()).isTrue();
    }

    @Test
    void commentNoticeNamesTheAuthorAndQuotesTheComment() throws Exception {
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(commentNotice(), result::set);

        MimeMessage message = preparedMessage();
        assertThat(message.getSubject()).isEqualTo("Alice mentioned you in Roadmap");
        assertThat(message.getFrom()[0].toString()).isEqualTo("NextDocs <no-reply@example.com>");
        assertThat(message.getAllRecipients()[0].toString()).isEqualTo("bob@example.com");
        assertThat(bodyParts(message))
                .hasSize(2)
                .allSatisfy(part -> assertThat(part)
                        .contains("Alice", "Roadmap", "can you check?", "View comment", LINK)
                        .doesNotContain("You need access"));
        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.SENT);
    }

    @Test
    void documentNoticeIsUnattributedAndLinksThePage() throws Exception {
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(documentNotice(), result::set);

        MimeMessage message = preparedMessage();
        assertThat(message.getSubject()).isEqualTo("You were mentioned in Roadmap");
        assertThat(bodyParts(message))
                .hasSize(2)
                .allSatisfy(part -> assertThat(part)
                        .contains("You were mentioned", "Roadmap", "Open page")
                        .doesNotContain("You need access"));
        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.SENT);
    }

    @Test
    void stripsControlCharactersFromTheSubject() throws Exception {
        MentionNotice notice = new MentionNotice(
                UUID.randomUUID(), "bob@example.com", "Bob", "Evil\r\nBcc: attacker@example.com", "Alice", "hi", LINK);

        notifier.deliver(notice, result -> {});

        String subject = preparedMessage().getSubject();
        assertThat(subject).isEqualTo("Alice mentioned you in Evil Bcc: attacker@example.com");
        assertThat(subject).doesNotContain("\r", "\n");
    }

    @Test
    void escapesHtmlInStoredNamesAndTitles() throws Exception {
        MentionNotice notice = new MentionNotice(
                UUID.randomUUID(),
                "bob@example.com",
                "Bob",
                "<b>Roadmap</b>",
                "Alice & Co",
                "<script>alert(1)</script>",
                LINK);

        notifier.deliver(notice, result -> {});

        List<String> parts = bodyParts(preparedMessage());
        // The text alternative is plain text, so only the HTML one must be escaped.
        assertThat(parts.get(1))
                .contains("&lt;b&gt;Roadmap&lt;/b&gt;", "Alice &amp; Co", "&lt;script&gt;alert(1)&lt;/script&gt;")
                .doesNotContain("<script>alert(1)</script>");
    }

    @Test
    void reportsARelayFailureInsteadOfThrowing() {
        doThrow(new MailSendException("Mail server connection failed"))
                .when(mailSender)
                .send(any(MimeMessagePreparator.class));
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(commentNotice(), result::set);

        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.FAILED);
        assertThat(result.get().error()).contains("Mail server connection failed");
    }

    @Test
    void reportsAnUnexpectedTransportFailureInsteadOfLosingTheClaim() {
        doThrow(new IllegalStateException("bad message")).when(mailSender).send(any(MimeMessagePreparator.class));
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(commentNotice(), result::set);

        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.FAILED);
        assertThat(result.get().error()).contains("bad message");
    }

    @Test
    void reportsARejectedQueueAsADeferral() {
        SmtpMentionNotifier overloaded =
                new SmtpMentionNotifier(mailSender, "NextDocs <no-reply@example.com>", command -> {
                    throw new TaskRejectedException("queue full");
                });
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        overloaded.deliver(commentNotice(), () -> MentionNotifier.SendCheck.send(commentNotice()), result::set);

        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.FAILED);
        assertThat(result.get().deferred()).isTrue();
        verify(mailSender, org.mockito.Mockito.never()).send(any(MimeMessagePreparator.class));
    }

    @Test
    void skipsSmtpWhenBeforeSendDeclinesTheClaim() {
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(commentNotice(), MentionNotifier.SendCheck::abort, result::set);

        assertThat(result.get()).isNull();
        verify(mailSender, org.mockito.Mockito.never()).send(any(MimeMessagePreparator.class));
    }

    @Test
    void suppressesSmtpAndReportsOutcomeWhenAccessWasRevokedBeforeSend() {
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();

        notifier.deliver(
                commentNotice(),
                () -> MentionNotifier.SendCheck.suppress(MentionNotificationOutcome.NO_ACCESS),
                result::set);

        assertThat(result.get()).isEqualTo(MentionNotice.Result.of(MentionNotificationOutcome.NO_ACCESS));
        verify(mailSender, org.mockito.Mockito.never()).send(any(MimeMessagePreparator.class));
    }

    @Test
    void sendsPageOnlyNoticeWhenAccessDropsToViewBeforeSend() throws Exception {
        AtomicReference<MentionNotice.Result> result = new AtomicReference<>();
        MentionNotice notice = commentNotice();

        notifier.deliver(notice, () -> MentionNotifier.SendCheck.send(notice.withoutCommentDetails()), result::set);

        assertThat(result.get().outcome()).isEqualTo(MentionNotificationOutcome.SENT);
        assertThat(bodyParts(preparedMessage()))
                .hasSize(2)
                .allSatisfy(part -> assertThat(part)
                        .contains("Alice", "Roadmap", "Open page", "http://localhost:3000/doc/abc")
                        .doesNotContain("can you check?", "?comment=", "View comment", "blockquote"));
    }

    @Test
    void commentNoticeWithoutAnExcerptOmitsTheQuote() throws Exception {
        MentionNotice notice =
                new MentionNotice(UUID.randomUUID(), "bob@example.com", "Bob", "Roadmap", "Alice", null, LINK);

        notifier.deliver(notice, result -> {});

        assertThat(bodyParts(preparedMessage()))
                .hasSize(2)
                .allSatisfy(part -> assertThat(part).doesNotContain("blockquote"));
    }

    @Test
    void commentNoticeWithABlankExcerptOmitsTheQuote() throws Exception {
        MentionNotice notice =
                new MentionNotice(UUID.randomUUID(), "bob@example.com", "Bob", "Roadmap", "Alice", "   ", LINK);

        notifier.deliver(notice, result -> {});

        assertThat(bodyParts(preparedMessage()))
                .hasSize(2)
                .allSatisfy(part -> assertThat(part).doesNotContain("blockquote"));
    }

    @Test
    void handlesMissingRecipientNameWithoutPrintingNull() throws Exception {
        MentionNotice notice =
                new MentionNotice(UUID.randomUUID(), "bob@example.com", null, "Roadmap", "Alice", "hi", LINK);

        notifier.deliver(notice, result -> {});

        assertThat(bodyParts(preparedMessage()))
                .hasSize(2)
                .allSatisfy(part -> assertThat(part).contains("Hi,").doesNotContain("null"));
    }

    @Test
    void aMissingSubjectPartIsEmpty() {
        String subjectPart = ReflectionTestUtils.invokeMethod(notifier, "subjectPart", (Object) null);

        assertThat(subjectPart).isEmpty();
    }

    private static MentionNotice commentNotice() {
        return new MentionNotice(
                UUID.randomUUID(), "bob@example.com", "Bob", "Roadmap", "Alice", "Alice: can you check?", LINK);
    }

    private static MentionNotice documentNotice() {
        return new MentionNotice(
                UUID.randomUUID(), "bob@example.com", "Bob", "Roadmap", null, null, "http://localhost:3000/doc/abc");
    }

    private MimeMessage preparedMessage() throws Exception {
        ArgumentCaptor<MimeMessagePreparator> preparator = ArgumentCaptor.forClass(MimeMessagePreparator.class);
        verify(mailSender).send(preparator.capture());
        MimeMessage message = new MimeMessage(Session.getInstance(new Properties()));
        preparator.getValue().prepare(message);
        return message;
    }

    private List<String> bodyParts(MimeMessage message) throws Exception {
        return textParts(message.getContent());
    }

    private List<String> textParts(Object content) throws Exception {
        List<String> parts = new ArrayList<>();
        if (content instanceof MimeMultipart multipart) {
            for (int i = 0; i < multipart.getCount(); i++) {
                parts.addAll(textParts(multipart.getBodyPart(i).getContent()));
            }
        } else if (content instanceof String text) {
            parts.add(text);
        }
        return parts;
    }
}
