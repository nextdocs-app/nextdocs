package com.nextdocs.api.attachment.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.nextdocs.api.PostgresTestSupport;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Runs the real Flyway migrations against PostgreSQL to verify V54 clears dangling upload
 * icon references on workspaces and spaces while preserving valid icons and avoiding casts
 * of malformed stored values.
 */
class UploadIconRepairMigrationPostgresTest {

    private Connection connection;
    private String schema;
    private UUID userId;

    @BeforeEach
    void setUp() throws Exception {
        String url = PostgresTestSupport.resolveUrl();
        String username = PostgresTestSupport.resolveUsername();
        String password = PostgresTestSupport.resolvePassword();

        connection = PostgresTestSupport.connect(url, username, password);
        schema = "uploadiconpg_" + UUID.randomUUID().toString().replace("-", "");
        migrate("53");
        try (Statement stmt = connection.createStatement()) {
            stmt.execute("SET search_path TO " + schema);
        }
        userId = insertUser();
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
    void clearsDanglingUploadIconsOnWorkspacesAndSpacesButKeepsValidOnes() throws SQLException {
        UUID workspaceWithUpload = insertWorkspace("With upload");
        UUID otherWorkspace = insertWorkspace("Other");
        UUID validUpload = insertAttachment(workspaceWithUpload);
        UUID otherWorkspaceUpload = insertAttachment(otherWorkspace);

        setWorkspaceIcon(workspaceWithUpload, "UPLOAD", validUpload.toString(), null);
        setWorkspaceIcon(otherWorkspace, "UPLOAD", validUpload.toString(), null);

        UUID validSpace = insertSpace(workspaceWithUpload, "Valid space");
        setSpaceIcon(validSpace, "UPLOAD", validUpload.toString(), null);

        UUID danglingWorkspace = insertWorkspace("Dangling upload");
        setWorkspaceIcon(danglingWorkspace, "UPLOAD", UUID.randomUUID().toString(), null);

        UUID danglingSpace = insertSpace(otherWorkspace, "Dangling space");
        setSpaceIcon(danglingSpace, "UPLOAD", UUID.randomUUID().toString(), null);

        UUID foreignUploadSpace = insertSpace(workspaceWithUpload, "Upload from another workspace");
        setSpaceIcon(foreignUploadSpace, "UPLOAD", otherWorkspaceUpload.toString(), null);

        UUID missingUploadSpace = insertSpace(workspaceWithUpload, "Missing upload");
        setSpaceIcon(missingUploadSpace, "UPLOAD", UUID.randomUUID().toString(), null);

        UUID malformedWorkspace = insertWorkspace("Malformed value");
        // Malformed values must not hit a UUID cast error.
        setWorkspaceIcon(malformedWorkspace, "UPLOAD", "not-a-uuid", null);

        UUID malformedSpace = insertSpace(workspaceWithUpload, "Malformed space value");
        setSpaceIcon(malformedSpace, "UPLOAD", "not-a-uuid", null);

        migrate(null);

        assertIcon(workspaceWithUpload, "work", "UPLOAD", validUpload.toString(), null);
        assertIcon(validSpace, "space", "UPLOAD", validUpload.toString(), null);

        assertIcon(otherWorkspace, "work", null, null, null);
        assertIcon(danglingWorkspace, "work", null, null, null);
        assertIcon(danglingSpace, "space", null, null, null);
        assertIcon(foreignUploadSpace, "space", null, null, null);
        assertIcon(missingUploadSpace, "space", null, null, null);
        assertIcon(malformedWorkspace, "work", null, null, null);
        assertIcon(malformedSpace, "space", null, null, null);
    }

    @Test
    void leavesNonUploadIconsUntouched() throws SQLException {
        UUID workspace = insertWorkspace("Builtin");
        setWorkspaceIcon(workspace, "BUILTIN", "accounting-calculator-1", "blue");
        UUID space = insertSpace(workspace, "Emoji");
        setSpaceIcon(space, "EMOJI", "📝", null);

        migrate(null);

        assertIcon(workspace, "work", "BUILTIN", "accounting-calculator-1", "blue");
        assertIcon(space, "space", "EMOJI", "📝", null);
    }

    private void assertIcon(UUID id, String tableKind, String expectedType, String expectedValue, String expectedColor)
            throws SQLException {
        String table = "work".equals(tableKind) ? "workspaces" : "spaces";
        try (PreparedStatement stmt = connection.prepareStatement(
                "SELECT icon_type, icon_value, icon_color FROM " + table + " WHERE id = ?")) {
            stmt.setObject(1, id);
            try (ResultSet rs = stmt.executeQuery()) {
                rs.next();
                assertThat(rs.getString(1)).as("%s icon_type", tableKind).isEqualTo(expectedType);
                assertThat(rs.getString(2)).as("%s icon_value", tableKind).isEqualTo(expectedValue);
                assertThat(rs.getString(3)).as("%s icon_color", tableKind).isEqualTo(expectedColor);
            }
        }
    }

    private UUID insertUser() throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at) "
                        + "VALUES (?, ?, 'hash', 'Test User', now(), now())")) {
            stmt.setObject(1, id);
            stmt.setString(2, "uploadiconpg-" + id + "@example.com");
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertWorkspace(String name) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, now(), now())")) {
            stmt.setObject(1, id);
            stmt.setString(2, name);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertSpace(UUID workspaceId, String name) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt =
                connection.prepareStatement("INSERT INTO spaces (id, workspace_id, name, created_at, updated_at) "
                        + "VALUES (?, ?, ?, now(), now())")) {
            stmt.setObject(1, id);
            stmt.setObject(2, workspaceId);
            stmt.setString(3, name);
            stmt.executeUpdate();
        }
        return id;
    }

    private UUID insertAttachment(UUID workspaceId) throws SQLException {
        UUID id = UUID.randomUUID();
        try (PreparedStatement stmt = connection.prepareStatement(
                "INSERT INTO attachments (id, workspace_id, uploaded_by, file_name, content_type, "
                        + "size_bytes, storage_key, sha256) VALUES (?, ?, ?, 'icon.png', 'image/png', 8, ?, ?)")) {
            stmt.setObject(1, id);
            stmt.setObject(2, workspaceId);
            stmt.setObject(3, userId);
            stmt.setString(4, workspaceId + "/" + id);
            stmt.setString(5, "0".repeat(64));
            stmt.executeUpdate();
        }
        return id;
    }

    private void setWorkspaceIcon(UUID workspaceId, String type, String value, String color) throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement(
                "UPDATE workspaces SET icon_type = ?, icon_value = ?, icon_color = ? WHERE id = ?")) {
            stmt.setString(1, type);
            stmt.setString(2, value);
            stmt.setString(3, color);
            stmt.setObject(4, workspaceId);
            stmt.executeUpdate();
        }
    }

    private void setSpaceIcon(UUID spaceId, String type, String value, String color) throws SQLException {
        try (PreparedStatement stmt = connection.prepareStatement(
                "UPDATE spaces SET icon_type = ?, icon_value = ?, icon_color = ? WHERE id = ?")) {
            stmt.setString(1, type);
            stmt.setString(2, value);
            stmt.setString(3, color);
            stmt.setObject(4, spaceId);
            stmt.executeUpdate();
        }
    }

    private void migrate(String targetVersion) {
        var configuration = Flyway.configure()
                .dataSource(
                        PostgresTestSupport.resolveUrl(),
                        PostgresTestSupport.resolveUsername(),
                        PostgresTestSupport.resolvePassword())
                .schemas(schema)
                .defaultSchema(schema)
                .createSchemas(true)
                .locations("classpath:db/migration");
        if (targetVersion != null) {
            configuration = configuration.target(targetVersion);
        }
        configuration.load().migrate();
    }
}
