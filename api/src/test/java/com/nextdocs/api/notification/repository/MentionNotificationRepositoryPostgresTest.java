package com.nextdocs.api.notification.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.nextdocs.api.PostgresTestSupport;
import com.nextdocs.api.comment.entity.Comment;
import com.nextdocs.api.comment.entity.CommentThread;
import com.nextdocs.api.document.entity.Document;
import com.nextdocs.api.mention.entity.CommentMention;
import com.nextdocs.api.mention.entity.DocumentMention;
import com.nextdocs.api.mention.repository.CommentMentionRepository;
import com.nextdocs.api.mention.repository.DocumentMentionRepository;
import com.nextdocs.api.notification.entity.MentionNotification;
import com.nextdocs.api.notification.entity.MentionNotificationOutcome;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.workspace.entity.Workspace;
import jakarta.persistence.EntityManager;
import java.sql.Connection;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.annotation.Transactional;

/**
 * Exercises the claim/lease SQL against PostgreSQL. H2 cannot run the
 * {@code ON CONFLICT} upsert, and the H2 suite builds its schema from entities, so
 * this also validates the entity mapping against the real Flyway tables.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.NONE)
@Transactional
class MentionNotificationRepositoryPostgresTest {

    private static final String SCHEMA =
            "mention_notifications_" + UUID.randomUUID().toString().replace("-", "");
    private static boolean migrated;

    @Autowired
    private MentionNotificationRepository notifications;

    @Autowired
    private CommentMentionRepository commentMentions;

    @Autowired
    private DocumentMentionRepository documentMentions;

    @Autowired
    private EntityManager em;

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        String url = PostgresTestSupport.resolveUrl();
        String username = PostgresTestSupport.resolveUsername();
        String password = PostgresTestSupport.resolvePassword();
        migrate(url, username, password);

        String separator = url.contains("?") ? "&" : "?";
        registry.add("spring.datasource.url", () -> url + separator + "currentSchema=" + SCHEMA);
        registry.add("spring.datasource.username", () -> username);
        registry.add("spring.datasource.password", () -> password);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.jpa.properties.hibernate.default_schema", () -> SCHEMA);
        registry.add("spring.flyway.enabled", () -> false);
    }

    private static synchronized void migrate(String url, String username, String password) {
        if (migrated) {
            return;
        }
        Flyway.configure()
                .dataSource(url, username, password)
                .schemas(SCHEMA)
                .defaultSchema(SCHEMA)
                .createSchemas(true)
                .locations("classpath:db/migration")
                .load()
                .migrate();
        migrated = true;
    }

    @AfterAll
    static void dropSchema() throws Exception {
        try (Connection connection = PostgresTestSupport.connect(
                        PostgresTestSupport.resolveUrl(),
                        PostgresTestSupport.resolveUsername(),
                        PostgresTestSupport.resolvePassword());
                Statement stmt = connection.createStatement()) {
            stmt.execute("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    @Test
    void claimInsertsOnceAndOnlyOneWorkerWins() {
        UUID mentionId = seedMention();
        OffsetDateTime now = at("2026-01-01T00:00:00Z");
        OffsetDateTime lease = now.plusMinutes(5);

        assertThat(notifications.claim(mentionId, now, lease)).isEqualTo(1);
        assertThat(notifications.claim(mentionId, now, lease)).isZero();

        MentionNotification row = notifications.findById(mentionId).orElseThrow();
        assertThat(row.getOutcome()).isEqualTo(MentionNotificationOutcome.FAILED);
        assertThat(row.getAttempts()).isZero();
        assertThat(row.getNextAttemptAt()).isEqualTo(lease);
        assertThat(row.getHandledAt()).isNull();
    }

    @Test
    void aPendingMentionLeavesTheCandidateQueryOnlyAfterItIsClaimed() {
        UUID mentionId = seedMention();
        OffsetDateTime now = at("2026-01-01T00:00:00Z");

        assertThat(commentMentions.findPendingIds(now, 10)).containsExactly(mentionId);

        notifications.claim(mentionId, now, now.plusMinutes(5));
        em.flush();
        em.clear();

        assertThat(commentMentions.findPendingIds(now, 10)).isEmpty();
    }

    @Test
    void stampingASourceRowRemovesItFromThePendingIndex() {
        UUID mentionId = seedMention();
        OffsetDateTime now = at("2026-01-01T00:00:00Z");

        assertThat(commentMentions.markNotified(mentionId, now)).isEqualTo(1);
        em.flush();
        em.clear();

        assertThat(commentMentions.findPendingIds(now, 10)).isEmpty();
    }

    @Test
    void settleClearsTheLeaseAndRecordsTheOutcome() {
        UUID mentionId = seedMention();
        OffsetDateTime now = at("2026-01-01T00:00:00Z");
        OffsetDateTime lease = now.plusMinutes(5);
        notifications.claim(mentionId, now, lease);

        assertThat(notifications.settle(mentionId, "SENT", lease, now.plusMinutes(1), null))
                .isEqualTo(1);
        em.clear();

        MentionNotification row = notifications.findById(mentionId).orElseThrow();
        assertThat(row.getOutcome()).isEqualTo(MentionNotificationOutcome.SENT);
        assertThat(row.getNextAttemptAt()).isNull();
        assertThat(row.getHandledAt()).isNotNull();
    }

    @Test
    void aRetryWaitsForItsBackoffThenCanBeReclaimed() {
        UUID mentionId = seedMention();
        OffsetDateTime now = at("2026-01-01T00:00:00Z");
        OffsetDateTime lease = now.plusMinutes(5);
        OffsetDateTime nextAttempt = now.plusSeconds(30);
        notifications.claim(mentionId, now, lease);
        assertThat(notifications.retryLater(mentionId, 1, lease, nextAttempt, "relay down"))
                .isEqualTo(1);

        assertThat(notifications.reclaim(mentionId, now.plusSeconds(29), now.plusMinutes(6)))
                .isZero();
        assertThat(notifications.reclaim(mentionId, nextAttempt, now.plusMinutes(6)))
                .isEqualTo(1);

        em.clear();
        MentionNotification row = notifications.findById(mentionId).orElseThrow();
        assertThat(row.getAttempts()).isEqualTo(1);
        assertThat(row.getNextAttemptAt()).isEqualTo(now.plusMinutes(6));
    }

    @Test
    void aWorkerThatLostItsLeaseCannotSettleTheRow() {
        UUID mentionId = seedMention();
        OffsetDateTime pastLease = at("2026-01-01T00:00:00Z");
        OffsetDateTime takeover = at("2026-01-01T00:05:00Z");
        notifications.claim(mentionId, pastLease.minusMinutes(5), pastLease);
        assertThat(notifications.reclaim(mentionId, takeover, takeover.plusMinutes(5)))
                .isEqualTo(1);

        assertThat(notifications.settle(mentionId, "SENT", pastLease, takeover, null))
                .isZero();
        assertThat(notifications.settle(mentionId, "SENT", takeover.plusMinutes(5), takeover, null))
                .isEqualTo(1);
    }

    @Test
    void aTerminalFailureIsNeverReclaimed() {
        UUID mentionId = seedMention();
        OffsetDateTime now = at("2026-01-01T00:00:00Z");
        OffsetDateTime lease = now.plusMinutes(5);
        notifications.claim(mentionId, now, lease);

        assertThat(notifications.settleFailure(mentionId, 3, lease.plusMinutes(1), now, "stale"))
                .isZero();
        assertThat(notifications.settleFailure(mentionId, 3, lease, now, "gave up"))
                .isEqualTo(1);
        assertThat(notifications.reclaim(mentionId, now.plusDays(1), now.plusDays(1)))
                .isZero();

        em.clear();
        MentionNotification row = notifications.findById(mentionId).orElseThrow();
        assertThat(row.getOutcome()).isEqualTo(MentionNotificationOutcome.FAILED);
        assertThat(row.getAttempts()).isEqualTo(3);
        assertThat(row.getNextAttemptAt()).isNull();
        assertThat(row.getHandledAt()).isNotNull();
        assertThat(row.getLastError()).isEqualTo("gave up");
    }

    @Test
    void renewLeaseExtendsAnActiveClaimAndFencesExpiredOrTakenOverClaims() {
        UUID mentionId = seedMention();
        OffsetDateTime claimedAt = at("2026-01-01T00:00:00Z");
        OffsetDateTime lease = claimedAt.plusMinutes(5);
        OffsetDateTime sendLease = claimedAt.plusMinutes(34);
        notifications.claim(mentionId, claimedAt, lease);

        assertThat(notifications.renewLease(mentionId, lease, claimedAt.plusMinutes(4), sendLease))
                .isEqualTo(1);
        assertThat(notifications.reclaim(mentionId, lease, lease.plusMinutes(5)))
                .isZero();
        assertThat(notifications.renewLease(mentionId, lease, claimedAt.plusMinutes(4), sendLease.plusMinutes(1)))
                .isZero();
        assertThat(notifications.renewLease(mentionId, sendLease, sendLease, sendLease.plusMinutes(5)))
                .isZero();
    }

    @Test
    void documentDeliveryLookupExcludesRowsAlreadyMarkedNotified() {
        UUID pendingId = seedDocumentMention(null);
        UUID notifiedId = seedDocumentMention(at("2026-01-01T00:00:00Z"));

        assertThat(documentMentions.findForDelivery(pendingId)).isPresent();
        assertThat(documentMentions.findForDelivery(notifiedId)).isEmpty();
    }

    private UUID seedDocumentMention(OffsetDateTime notifiedAt) {
        User author = user("Alice");
        User recipient = user("Bob");
        em.persist(author);
        em.persist(recipient);
        Workspace workspace = Workspace.builder().name("NextDocs").build();
        em.persist(workspace);
        Document document = Document.builder()
                .id(UUID.randomUUID())
                .creator(author)
                .workspace(workspace)
                .title("Roadmap")
                .build();
        em.persist(document);
        DocumentMention mention = DocumentMention.builder()
                .id(UUID.randomUUID())
                .document(document)
                .mentionedUser(recipient)
                .notifiedAt(notifiedAt)
                .build();
        em.persist(mention);
        em.flush();
        em.clear();
        return mention.getId();
    }

    private UUID seedMention() {
        User author = user("Alice");
        User recipient = user("Bob");
        em.persist(author);
        em.persist(recipient);
        Workspace workspace = Workspace.builder().name("NextDocs").build();
        em.persist(workspace);
        Document document = Document.builder()
                .id(UUID.randomUUID())
                .creator(author)
                .workspace(workspace)
                .title("Roadmap")
                .build();
        em.persist(document);
        CommentThread thread = CommentThread.builder()
                .id(UUID.randomUUID())
                .document(document)
                .createdBy(author)
                .build();
        em.persist(thread);
        Comment comment = Comment.builder()
                .id(UUID.randomUUID())
                .thread(thread)
                .author(author)
                .authorUserKey(author.getId())
                .authorName(author.getDisplayName())
                .body("[]")
                .build();
        em.persist(comment);
        CommentMention mention = CommentMention.builder()
                .id(UUID.randomUUID())
                .comment(comment)
                .document(document)
                .mentionedUser(recipient)
                .mentionedByUser(author)
                .build();
        em.persist(mention);
        em.flush();
        return mention.getId();
    }

    private static User user(String name) {
        return User.builder()
                .email(name.toLowerCase() + "-" + UUID.randomUUID() + "@example.com")
                .passwordHash("hash")
                .displayName(name)
                .active(true)
                .build();
    }

    private static OffsetDateTime at(String value) {
        return OffsetDateTime.parse(value).withOffsetSameInstant(ZoneOffset.UTC);
    }
}
