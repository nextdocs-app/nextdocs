package com.nextdocs.api.notification.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nextdocs.api.PostgresTestSupport;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Runs V53 against the rows that already exist when an operator upgrades. Nothing in
 * the pending queue at that moment was just edited, so the migration must suppress the
 * backlog instead of mailing it on the first worker tick.
 */
class MentionNotificationMigrationPostgresTest {

    private String schema;
    private Connection connection;

    @BeforeEach
    void setUp() throws Exception {
        String url = PostgresTestSupport.resolveUrl();
        String username = PostgresTestSupport.resolveUsername();
        String password = PostgresTestSupport.resolvePassword();
        schema = "mention_notif_mig_" + UUID.randomUUID().toString().replace("-", "");

        connection = PostgresTestSupport.connect(url, username, password);
        migrate(url, username, password, "49");

        try (Statement stmt = connection.createStatement()) {
            stmt.execute("SET search_path TO " + schema);
        }
    }

    @AfterEach
    void tearDown() throws Exception {
        if (connection == null || connection.isClosed()) {
            return;
        }
        try (Statement stmt = connection.createStatement()) {
            stmt.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        } finally {
            connection.close();
        }
    }

    @Test
    void pendingMentionsAreSuppressedRatherThanMailedAfterTheUpgrade() throws Exception {
        UUID author = insertUser();
        UUID recipient = insertUser();
        UUID workspace = insertWorkspace();
        UUID document = insertDocument(author, workspace);
        UUID thread = insertThread(document, author);
        UUID comment = insertComment(thread, author);
        UUID commentMention = insertCommentMention(comment, document, recipient, author);
        UUID documentMention = insertDocumentMention(document, recipient);

        migrate(
                PostgresTestSupport.resolveUrl(),
                PostgresTestSupport.resolveUsername(),
                PostgresTestSupport.resolvePassword(),
                "53");

        assertThat(outcomeOf(commentMention)).isEqualTo("SUPPRESSED");
        assertThat(outcomeOf(documentMention)).isEqualTo("SUPPRESSED");
        assertThat(handledAtIsSet(commentMention)).isTrue();
        assertThat(handledAtIsSet(documentMention)).isTrue();
        assertThat(notifiedAtIsSet("comment_mentions", commentMention)).isTrue();
        assertThat(notifiedAtIsSet("document_mentions", documentMention)).isTrue();
    }

    @Test
    void aMentionIndexedAfterTheMigrationStaysPending() throws Exception {
        migrate(
                PostgresTestSupport.resolveUrl(),
                PostgresTestSupport.resolveUsername(),
                PostgresTestSupport.resolvePassword(),
                "53");

        UUID author = insertUser();
        UUID recipient = insertUser();
        UUID workspace = insertWorkspace();
        UUID document = insertDocument(author, workspace);
        UUID documentMention = insertDocumentMention(document, recipient);

        assertThat(rowCount("mention_notifications", documentMention)).isZero();
        assertThat(notifiedAtIsSet("document_mentions", documentMention)).isFalse();
    }

    @Test
    void theOutcomeCheckRejectsAnUnknownValue() throws Exception {
        migrate(
                PostgresTestSupport.resolveUrl(),
                PostgresTestSupport.resolveUsername(),
                PostgresTestSupport.resolvePassword(),
                "53");

        UUID mentionId = UUID.randomUUID();

        assertThatCode(() -> {
                    try (PreparedStatement stmt = connection.prepareStatement(
                            "INSERT INTO mention_notifications (mention_id, outcome) VALUES (?, ?)")) {
                        stmt.setObject(1, mentionId);
                        stmt.setString(2, "SENT");
                        stmt.executeUpdate();
                    }
                })
                .doesNotThrowAnyException();

        assertThatThrownBy(() -> {
                    try (PreparedStatement stmt = connection.prepareStatement(
                            "INSERT INTO mention_notifications (mention_id, outcome) VALUES (?, ?)")) {
                        stmt.setObject(1, UUID.randomUUID());
                        stmt.setString(2, "BOGUS");
                        stmt.executeUpdate();
                    }
                })
                .isInstanceOf(SQLException.class);
    }

    private void migrate(String url, String username, String password, String target) {
        Flyway.configure()
                .dataSource(url, username, password)
                .schemas(schema)
                .defaultSchema(schema)
                .createSchemas(true)
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion(target))
                .load()
                .migrate();
    }

    private String outcomeOf(UUID mentionId) throws SQLException {
        try (PreparedStatement stmt =
                connection.prepareStatement("SELECT outcome FROM mention_notifications WHERE mention_id = ?")) {
            stmt.setObject(1, mentionId);
            try (ResultSet rs = stmt.executeQuery()) {
                assertThat(rs.next()).isTrue();
                return rs.getString(1);
            }
        }
    }

    private boolean handledAtIsSet(UUID mentionId) throws SQLException {
        try (PreparedStatement stmt =
                connection.prepareStatement("SELECT handled_at FROM mention_notifications WHERE mention_id = ?")) {
            stmt.setObject(1, mentionId);
            try (ResultSet rs = stmt.executeQuery()) {
                assertThat(rs.next()).isTrue();
                return rs.getObject(1) != null;
            }
        }
    }

    private boolean notifiedAtIsSet(String table, UUID id) throws SQLException {
        try (PreparedStatement stmt =
                connection.prepareStatement("SELECT notified_at FROM " + table + " WHERE id = ?")) {
            stmt.setObject(1, id);
            try (ResultSet rs = stmt.executeQuery()) {
                assertThat(rs.next()).isTrue();
                return rs.getObject(1) != null;
            }
        }
    }

    private int rowCount(String table, UUID id) throws SQLException {
        try (PreparedStatement stmt =
                connection.prepareStatement("SELECT count(*) FROM " + table + " WHERE mention_id = ?")) {
            stmt.setObject(1, id);
            try (ResultSet rs = stmt.executeQuery()) {
                rs.next();
                return rs.getInt(1);
            }
        }
    }

    private UUID insertUser() throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at) "
                        + "VALUES (?, ?, 'hash', 'Test User', now(), now())")) {
            stmt.setObject(1, id);
            stmt.setString(2, "mention-notify-" + id + "@example.com");
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertWorkspace() throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, 'Workspace', now(), now())")) {
            stmt.setObject(1, id);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertDocument(UUID owner, UUID workspace) throws SQLException {
        UUID id = UUID.randomUUID();
        String ownerColumn = hasDocumentColumn("user_id") ? "user_id" : "created_by";
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO documents (id, " + ownerColumn + ", workspace_id, title, general_access_mode, "
                        + "link_access_level, link_inherit_blocked, created_at, updated_at) "
                        + "VALUES (?, ?, ?, 'Roadmap', 'RESTRICTED', 'VIEW', false, now(), now())")) {
            stmt.setObject(1, id);
            stmt.setObject(2, owner);
            stmt.setObject(3, workspace);
            stmt.executeUpdate();
        }
        return id;
    }

    private boolean hasDocumentColumn(String column) throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement("SELECT 1 FROM information_schema.columns "
                + "WHERE table_schema = current_schema() AND table_name = 'documents' AND column_name = ?")) {
            stmt.setString(1, column);
            try (ResultSet rows = stmt.executeQuery()) {
                return rows.next();
            }
        }
    }

    private UUID insertThread(UUID document, UUID author) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO comment_threads (id, document_id, created_by_user_id, resolved) VALUES (?, ?, ?, false)")) {
            stmt.setObject(1, id);
            stmt.setObject(2, document);
            stmt.setObject(3, author);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertComment(UUID thread, UUID author) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO comments (id, thread_id, author_user_id, author_user_key, author_name, body) "
                        + "VALUES (?, ?, ?, ?, 'Alice', '[]')")) {
            stmt.setObject(1, id);
            stmt.setObject(2, thread);
            stmt.setObject(3, author);
            stmt.setObject(4, author);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertCommentMention(UUID comment, UUID document, UUID recipient, UUID author) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO comment_mentions (id, comment_id, document_id, mentioned_user_id, mentioned_by_user_id) "
                        + "VALUES (?, ?, ?, ?, ?)")) {
            stmt.setObject(1, id);
            stmt.setObject(2, comment);
            stmt.setObject(3, document);
            stmt.setObject(4, recipient);
            stmt.setObject(5, author);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertDocumentMention(UUID document, UUID recipient) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO document_mentions (id, document_id, mentioned_user_id) VALUES (?, ?, ?)")) {
            stmt.setObject(1, id);
            stmt.setObject(2, document);
            stmt.setObject(3, recipient);
            stmt.executeUpdate();
        }
        return id;
    }
}
