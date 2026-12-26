package com.nextdocs.api.search.repository;

import com.nextdocs.api.PostgresTestSupport;
import com.nextdocs.api.search.config.SearchProperties;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.TestInstance;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

/**
 * Shared PostgreSQL schema fixture for search repository integration tests.
 * Uses {@link TestInstance.Lifecycle#PER_CLASS} so each subclass owns its own scratch schema.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
abstract class AbstractDocumentSearchPostgresTest {

    protected Connection sharedConnection;
    protected String schema;
    protected String url;
    protected String username;
    protected String password;

    protected Connection connection;
    protected NamedParameterJdbcTemplate jdbc;
    protected DocumentSearchRepository repository;
    protected UUID workspaceId;
    protected UUID ownerId;
    protected UUID readerId;

    @BeforeAll
    void migrate() {
        url = PostgresTestSupport.resolveUrl();
        username = PostgresTestSupport.resolveUsername();
        password = PostgresTestSupport.resolvePassword();
        schema = "pgtest_search_" + UUID.randomUUID().toString().replace("-", "");

        Flyway.configure()
                .dataSource(url, username, password)
                .schemas(schema)
                .defaultSchema(schema)
                .createSchemas(true)
                .locations("classpath:db/migration")
                .load()
                .migrate();

        sharedConnection = PostgresTestSupport.connect(url, username, password);
    }

    @AfterAll
    void dropSchema() throws Exception {
        if (sharedConnection == null || sharedConnection.isClosed()) {
            return;
        }
        try (Statement stmt = sharedConnection.createStatement()) {
            stmt.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        } finally {
            sharedConnection.close();
        }
    }

    @BeforeEach
    void setUp() throws Exception {
        connection = PostgresTestSupport.connect(url, username, password);
        try (Statement stmt = connection.createStatement()) {
            // public keeps the unaccent extension visible when a previous migration
            // installed it database-wide instead of in this throwaway schema.
            stmt.execute("SET search_path TO " + schema + ", public");
            stmt.execute("TRUNCATE TABLE workspaces, users CASCADE");
        }
        jdbc = new NamedParameterJdbcTemplate(new SingleConnectionDataSource(connection, true));
        workspaceId = insertWorkspace(connection);
        ownerId = insertMember(connection, workspaceId, "OWNER");
        readerId = insertMember(connection, workspaceId, "MEMBER");
        repository = new DocumentSearchRepository(jdbc, new SearchProperties());
    }

    @AfterEach
    void tearDown() throws Exception {
        if (connection != null && !connection.isClosed()) {
            connection.close();
        }
    }

    protected static OffsetDateTime now() {
        return OffsetDateTime.now(ZoneOffset.UTC);
    }

    protected static OffsetDateTime instant(String value) {
        return OffsetDateTime.parse(value);
    }

    protected static UUID insertWorkspace(Connection conn) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = conn.prepareStatement(
                "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, 'NextDocs', now(), now())")) {
            stmt.setObject(1, id);
            stmt.executeUpdate();
        }
        return id;
    }

    protected static UUID insertMember(Connection conn, UUID workspaceId, String role) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = conn.prepareStatement(
                "INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at) "
                        + "VALUES (?, ?, 'hash', 'Test User', now(), now())")) {
            stmt.setObject(1, id);
            stmt.setString(2, "pgtest-" + id + "@example.com");
            stmt.executeUpdate();
        }
        try (PreparedStatement stmt = conn.prepareStatement(
                "INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, now())")) {
            stmt.setObject(1, workspaceId);
            stmt.setObject(2, id);
            stmt.setString(3, role);
            stmt.executeUpdate();
        }
        return id;
    }

    protected UUID insertDocument(UUID creatorId, String title) throws SQLException {
        return insertDocument(connection, jdbc, workspaceId, creatorId, title);
    }

    protected static UUID insertDocument(
            Connection conn, NamedParameterJdbcTemplate jdbc, UUID workspaceId, UUID creatorId, String title)
            throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = conn.prepareStatement(
                "INSERT INTO documents (id, created_by, workspace_id, title, general_access_mode, link_access_level, "
                        + "link_inherit_blocked, deleted_at, created_at, updated_at) "
                        + "VALUES (?, ?, ?, ?, 'RESTRICTED', 'VIEW', FALSE, NULL, now(), now())")) {
            stmt.setObject(1, id);
            stmt.setObject(2, creatorId);
            stmt.setObject(3, workspaceId);
            stmt.setString(4, title);
            stmt.executeUpdate();
        }
        // The creator owns a standalone root through a grant row, not the old column.
        jdbc.update(
                "INSERT INTO access_grants (workspace_id, document_id, user_id, effect, access_level) "
                        + "VALUES (:workspaceId, :documentId, :userId, 'ALLOW', 'OWNER')",
                new MapSqlParameterSource(Map.of("workspaceId", workspaceId, "documentId", id, "userId", creatorId)));
        return id;
    }

    protected void setParent(UUID documentId, UUID parentId) {
        // chk_documents_sibling_order requires a sort key for any nested document.
        jdbc.update(
                "UPDATE documents SET parent_id = :parent,"
                        + " sibling_order_key = to_char(now() AT TIME ZONE 'UTC', "
                        + "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') WHERE id = :id",
                new MapSqlParameterSource(Map.of("parent", parentId, "id", documentId)));
    }

    protected void grant(UUID documentId, UUID userId, String level) {
        jdbc.update(
                "INSERT INTO access_grants (workspace_id, document_id, user_id, effect, access_level) "
                        + "VALUES (:workspaceId, :documentId, :userId, 'ALLOW', :level)",
                new MapSqlParameterSource(Map.of(
                        "workspaceId", workspaceId,
                        "documentId", documentId,
                        "userId", userId,
                        "level", level)));
    }
}
