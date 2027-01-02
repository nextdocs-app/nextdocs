package com.nextdocs.api.search.e2e;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.nextdocs.api.PostgresTestSupport;
import com.nextdocs.api.document.entity.AccessGrant;
import com.nextdocs.api.document.entity.AccessGrantEffect;
import com.nextdocs.api.document.entity.DocumentAccessLevel;
import com.nextdocs.api.document.repository.AccessGrantRepository;
import com.nextdocs.api.document.repository.DocumentRepository;
import com.nextdocs.api.search.repository.DocumentSearchRepository;
import com.nextdocs.api.security.JwtTokenProvider;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.user.repository.UserRepository;
import com.nextdocs.api.workspace.entity.Workspace;
import com.nextdocs.api.workspace.entity.WorkspaceMember;
import com.nextdocs.api.workspace.entity.WorkspaceRole;
import com.nextdocs.api.workspace.repository.WorkspaceMemberRepository;
import com.nextdocs.api.workspace.repository.WorkspaceRepository;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

/**
 * End-to-end coverage of search against a real PostgreSQL database and the real migration
 * set. The unit and {@code @WebMvcTest} suites mock the repository, so they cannot see the
 * cross-layer contract this class pins: the write paths (create, rename, content-updated)
 * producing a projection the read path can actually rank, and the reconcile crawl agreeing
 * with that projection.
 *
 * <p>Each test gets its own workspace inside a throwaway schema, and the Flyway migration
 * that creates the projection runs for real. H2 never sees this code.
 */
@SpringBootTest
@AutoConfigureMockMvc
class SearchBackendE2ETest {

    private static final String SCHEMA =
            "e2e_search_" + UUID.randomUUID().toString().replace("-", "");

    @DynamicPropertySource
    static void postgres(DynamicPropertyRegistry registry) {
        String url = PostgresTestSupport.resolveUrl();
        String separator = url.contains("?") ? "&" : "?";
        // public stays on the path so the unaccent dictionary resolves from this schema.
        registry.add("spring.datasource.url", () -> url + separator + "currentSchema=" + SCHEMA + ",public");
        registry.add("spring.datasource.username", PostgresTestSupport::resolveUsername);
        registry.add("spring.datasource.password", PostgresTestSupport::resolvePassword);
        // The migrations own the schema here, exactly as in production.
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.flyway.schemas", () -> SCHEMA);
        registry.add("spring.flyway.default-schema", () -> SCHEMA);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "none");
        registry.add("app.search.enabled", () -> "true");
        // The background crawl must not race the assertions; the reconcile suite drives it.
        registry.add("app.search.reconcile-initial-delay-ms", () -> "3600000");
        registry.add("app.yhub.purge-interval-ms", () -> "3600000");
    }

    @AfterAll
    static void dropSchema() throws SQLException {
        try (Connection connection = PostgresTestSupport.connect(
                        PostgresTestSupport.resolveUrl(),
                        PostgresTestSupport.resolveUsername(),
                        PostgresTestSupport.resolvePassword());
                Statement statement = connection.createStatement()) {
            statement.execute("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
        }
    }

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private WorkspaceRepository workspaceRepository;

    @Autowired
    private WorkspaceMemberRepository memberRepository;

    @Autowired
    private AccessGrantRepository accessGrantRepository;

    @Autowired
    private DocumentRepository documentRepository;

    @Autowired
    private DocumentSearchRepository searchRepository;

    @Autowired
    private JwtTokenProvider jwtTokenProvider;

    @Autowired
    private NamedParameterJdbcTemplate jdbc;

    @Autowired
    private ObjectMapper objectMapper;

    @Value("${app.yhub.service-token}")
    private String serviceToken;

    @Test
    void aNewPageIsSearchableByTitleBeforeItsBodyIsIndexed() throws Exception {
        Actor owner = owner();
        UUID documentId = createDocument(owner, "Quarterly planning");

        // The title listener wrote a title-only row: no body has been read from Yhub yet.
        assertThat(indexedAt(documentId)).isNull();

        mockMvc.perform(get("/api/v1/search").param("q", "quarterly").header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()))
                // Matched the live title, so there is no indexed snippet to return.
                .andExpect(jsonPath("$.data.items[0].snippet").isEmpty());
    }

    @Test
    void aContentUpdateIndexesTheBodyAndLeavesTheCrawlNothingToDo() throws Exception {
        Actor owner = owner();
        UUID documentId = createDocument(owner, "Launch notes");

        contentUpdated(documentId, "forecast budget approved", false);

        mockMvc.perform(get("/api/v1/search").param("q", "forecast").header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()));

        // The projection carries the same document version as the sort key. If it were
        // stamped later (or the sort key earlier), every edit would look stale and the
        // crawl would re-extract pages that were just indexed.
        assertThat(indexedAt(documentId)).isAfterOrEqualTo(updatedAt(documentId));
        assertThat(searchRepository.selectStaleAfter(null, staleBefore(), 10_000))
                .doesNotContain(documentId);
    }

    @Test
    void aReindexRepairsAMissedExtractionWithoutMovingTheSortKey() throws Exception {
        Actor owner = owner();
        UUID documentId = createDocument(owner, "Extraction gap");

        // A compaction that produced no text: the sort key moves, the body does not.
        contentUpdated(documentId, null, false);
        assertThat(searchRepository.selectStaleAfter(null, staleBefore(), 10_000))
                .contains(documentId);

        OffsetDateTime sortKeyBeforeReindex = updatedAt(documentId);

        // The crawl's re-read: it indexes but must not count as an edit, or the document
        // would be newer than its own projection on every pass and the crawl never ends.
        contentUpdated(documentId, "recovered body", true);

        assertThat(updatedAt(documentId)).isEqualTo(sortKeyBeforeReindex);
        assertThat(indexedAt(documentId)).isAfterOrEqualTo(sortKeyBeforeReindex);
        assertThat(searchRepository.selectStaleAfter(null, staleBefore(), 10_000))
                .doesNotContain(documentId);
    }

    @Test
    void aRenameUpdatesTheTitleAndKeepsTheIndexedBody() throws Exception {
        Actor owner = owner();
        UUID documentId = createDocument(owner, "Original title");
        contentUpdated(documentId, "body about budgets", false);

        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .header("Authorization", bearer(owner))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"Renamed title\"}"))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/v1/search").param("q", "renamed").header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()));

        // The title vector is rebuilt from documents.title, so the old title no longer
        // matches...
        mockMvc.perform(get("/api/v1/search").param("q", "original").header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items").isEmpty());
        // ...while the body projection survives the rename.
        mockMvc.perform(get("/api/v1/search").param("q", "budgets").header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()));

        // A rename rebuilds the title vector from the stored body. It is not a content
        // change, so the row's fresh verification must survive the metadata write.
        assertThat(searchRepository.selectStaleAfter(null, staleBefore(), 10_000))
                .doesNotContain(documentId);
    }

    @Test
    void aGrantAndRevokeChangeVisibilityWithoutReindexing() throws Exception {
        Actor owner = owner();
        Actor member = member(owner.workspace());
        UUID documentId = createDocument(owner, "Restricted plan");
        contentUpdated(documentId, "hidden roadmap", false);

        // The page is RESTRICTED, so a workspace member resolves no access to it.
        assertSearchEmpty(member, "roadmap");

        AccessGrant grant = accessGrantRepository.saveAndFlush(AccessGrant.builder()
                .workspace(owner.workspace())
                .document(documentRepository.getReferenceById(documentId))
                .user(member.user())
                .effect(AccessGrantEffect.ALLOW)
                .accessLevel(DocumentAccessLevel.VIEW)
                .createdBy(owner.user())
                .build());

        assertSearchHits(member, "roadmap", documentId);

        accessGrantRepository.delete(grant);
        accessGrantRepository.flush();

        // Same projection row, different ACL: the resolver runs inside the query, so no
        // reindex is needed for a revoke to take effect.
        assertSearchEmpty(member, "roadmap");
        assertSearchHits(owner, "roadmap", documentId);
    }

    @Test
    void aTrashedPageDropsOutOfSearch() throws Exception {
        Actor owner = owner();
        UUID documentId = createDocument(owner, "Obsolete plan");
        contentUpdated(documentId, "obsolete body", false);

        assertSearchHits(owner, "obsolete", documentId);

        mockMvc.perform(delete("/api/v1/documents/{id}", documentId).header("Authorization", bearer(owner)))
                .andExpect(status().isNoContent());

        assertSearchEmpty(owner, "obsolete");
    }

    private Actor owner() {
        String suffix = UUID.randomUUID().toString();
        User user = userRepository.saveAndFlush(User.builder()
                .email("owner-" + suffix + "@example.com")
                .displayName("Owner")
                .passwordHash("$2a$12$hash")
                .build());
        Workspace workspace = workspaceRepository.saveAndFlush(
                Workspace.builder().name("Search e2e").build());
        memberRepository.saveAndFlush(WorkspaceMember.builder()
                .workspace(workspace)
                .user(user)
                .role(WorkspaceRole.OWNER)
                .build());
        return new Actor(user, workspace, jwtTokenProvider.generateAccessToken(user.getId(), user.getEmail()));
    }

    @Test
    void titleOnlyFiltersBodyMatchesAcrossCreateRenameAndContentUpdate() throws Exception {
        Actor owner = owner();
        UUID documentId = createDocument(owner, "Aurora guide");

        // Before any body is indexed: title-only finds the live title with snippet: [].
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "aurora")
                        .param("titleOnly", "true")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()))
                .andExpect(jsonPath("$.data.items[0].snippet").isArray())
                .andExpect(jsonPath("$.data.items[0].snippet").isEmpty())
                .andExpect(jsonPath("$.data.items[0].title[0].match").value(true));

        contentUpdated(documentId, "nebula appears only in body", false);

        // A body-only term is excluded by titleOnly=true and returned without it.
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "nebula")
                        .param("titleOnly", "true")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items").isEmpty());
        assertSearchHits(owner, "nebula", documentId);

        // Rename updates the title vector immediately and keeps the body out of titleOnly.
        mockMvc.perform(patch("/api/v1/documents/{id}", documentId)
                        .header("Authorization", bearer(owner))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"Polaris handbook\"}"))
                .andExpect(status().isOk());

        mockMvc.perform(get("/api/v1/search")
                        .param("q", "aurora")
                        .param("titleOnly", "true")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items").isEmpty());
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "polaris")
                        .param("titleOnly", "true")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()))
                .andExpect(jsonPath("$.data.items[0].snippet").isEmpty());
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "nebula")
                        .param("titleOnly", "true")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items").isEmpty());
    }

    @Test
    void multiSpaceFiltersReturnUnionAndEnforceContentMembershipGates() throws Exception {
        Actor owner = owner();
        Actor member = member(owner.workspace());
        Actor customMember = member(owner.workspace());
        Actor adminNotInCustom = memberWithRole(owner.workspace(), WorkspaceRole.ADMIN);
        Actor nonMember = member(owner.workspace());

        UUID publicSpace = createSpace(owner, "Public eng", "PUBLIC");
        UUID customSpace = createSpace(owner, "Secret eng", "CUSTOM");
        UUID otherPublic = createSpace(owner, "Other public", "PUBLIC");
        UUID archivedSpace = createSpace(owner, "Archived eng", "CUSTOM");
        addSpaceMember(customSpace, customMember.user().getId(), "VIEW");
        addSpaceMember(archivedSpace, customMember.user().getId(), "VIEW");

        UUID inPublic = createDocument(owner, "Saffron public root", publicSpace, null);
        UUID inCustom = createDocument(owner, "Saffron custom root", customSpace, null);
        UUID sharedOutOfCustom = createDocument(owner, "Saffron directly shared page", customSpace, null);
        UUID inOther = createDocument(owner, "Saffron other root", otherPublic, null);
        UUID inArchived = createDocument(owner, "Saffron archived root", archivedSpace, null);

        // customMember is a member of customSpace, so their union includes both roots
        // inside customSpace plus the selected publicSpace root.
        assertSearchSpaceIds(member, List.of(publicSpace), List.of(inPublic));
        assertSearchSpaceIds(
                customMember, List.of(publicSpace, customSpace), List.of(inPublic, inCustom, sharedOutOfCustom));

        // Non-member of a Custom space -> 404 even with a valid Public space also selected.
        assertSpaceFilterStatus(nonMember, List.of(publicSpace, customSpace), 404);
        assertSpaceFilterStatus(nonMember, List.of(customSpace), 404);

        // Workspace ADMIN who never joined the Custom space also gets 404 (content != admin).
        assertSpaceFilterStatus(adminNotInCustom, List.of(customSpace), 404);

        // User with only a single shared page inside the Custom space is still not a space
        // member: filtering by that space is 404, even though unscoped search finds the page.
        grantPage(sharedOutOfCustom, owner.workspace(), nonMember.user(), owner.user(), DocumentAccessLevel.VIEW);
        var unscoped = mockMvc.perform(
                        get("/api/v1/search").param("q", "saffron").header("Authorization", bearer(nonMember)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(resultIds(unscoped.getResponse().getContentAsString())).contains(sharedOutOfCustom);
        assertSpaceFilterStatus(nonMember, List.of(customSpace), 404);

        // Missing / foreign space ids mask as 404.
        assertSpaceFilterStatus(owner, List.of(UUID.randomUUID()), 404);
        Actor foreignOwner = owner();
        UUID foreignSpace = createSpace(foreignOwner, "Foreign space", "PUBLIC");
        assertSpaceFilterStatus(owner, List.of(foreignSpace), 404);

        // Archived space: a member can still filter it (content stays readable at VIEW).
        mockMvc.perform(post("/api/v1/spaces/{id}/archive", archivedSpace).header("Authorization", bearer(owner)))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "saffron")
                        .param("spaceId", archivedSpace.toString())
                        .header("Authorization", bearer(customMember)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(inArchived.toString()));
    }

    @Test
    void multiPageFiltersIncludeSubtreesAndRejectTrashedCrossWorkspaceAndLinkOnlyIds() throws Exception {
        Actor owner = owner();
        Actor member = member(owner.workspace());
        UUID p1 = createDocument(owner, "Bonsai trunk", null, null);
        UUID c1 = createDocument(owner, "Bonsai branch", null, p1);
        UUID sib = createDocument(owner, "Bonsai sibling outside", null, null);
        UUID p2 = createDocument(owner, "Bonsai second trunk", null, null);
        contentUpdated(p1, "bonsai body", false);
        contentUpdated(c1, "bonsai body", false);
        contentUpdated(sib, "bonsai body", false);
        contentUpdated(p2, "bonsai body", false);

        Set<UUID> expected = Set.of(p1, c1, p2);
        var result = mockMvc.perform(get("/api/v1/search")
                        .param("q", "bonsai")
                        .param("pageId", p1.toString(), p2.toString())
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(resultIds(result.getResponse().getContentAsString())).containsExactlyInAnyOrderElementsOf(expected);

        // Sibling outside p1 is never included even though it matches.
        assertThat(resultIds(result.getResponse().getContentAsString())).doesNotContain(sib);

        // Trashed id anywhere in the list -> 404 for the whole request.
        UUID doomed = createDocument(owner, "Bonsai doomed", null, null);
        mockMvc.perform(delete("/api/v1/documents/{id}", doomed).header("Authorization", bearer(owner)))
                .andExpect(status().isNoContent());
        assertPageFilterStatus(owner, List.of(p1, doomed), 404);

        // Cross-workspace page id -> 404.
        Actor otherOwner = owner();
        UUID foreignPage = createDocument(otherOwner, "Foreign bonsai", null, null);
        assertPageFilterStatus(owner, List.of(p1, foreignPage), 404);

        // Link-only reader (public link enabled, no identity grant) -> 404 on pageId, and
        // a workspace member who can read via link still cannot use it as a filter root.
        UUID linkOnly = createDocument(owner, "Linkonly bonsai", null, null);
        jdbc.update(
                "UPDATE documents SET general_access_mode = 'ANYONE_WITH_LINK', link_access_level = 'VIEW' WHERE id = :id",
                Map.of("id", linkOnly));
        assertPageFilterStatus(member, List.of(linkOnly), 404);
        assertPageFilterStatus(owner, List.of(linkOnly), 200);
    }

    @Test
    void mixedSpaceAndPageFiltersReturnDeduplicatedOrUnion() throws Exception {
        Actor owner = owner();
        UUID s1 = createSpace(owner, "Mango space", "PUBLIC");
        UUID r1 = createDocument(owner, "Mango root in space", s1, null);
        UUID c1 = createDocument(owner, "Mango child inside space", null, r1);
        UUID outside = createDocument(owner, "Mango page outside space", null, null);
        UUID unselected = createDocument(owner, "Mango unrelated", null, null);

        var result = mockMvc.perform(get("/api/v1/search")
                        .param("q", "mango")
                        // c1 overlaps s1, and both an inner and outer page are selected.
                        .param("spaceId", s1.toString())
                        .param("pageId", c1.toString(), outside.toString())
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isOk())
                .andReturn();

        List<UUID> ids = resultIds(result.getResponse().getContentAsString());
        assertThat(ids).containsExactlyInAnyOrder(r1, c1, outside);
        assertThat(ids).doesNotHaveDuplicates();
        assertThat(ids).doesNotContain(unselected);

        // Location filters never make q optional.
        mockMvc.perform(get("/api/v1/search").param("spaceId", s1.toString()).header("Authorization", bearer(owner)))
                .andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "   ")
                        .param("spaceId", s1.toString())
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isBadRequest());
    }

    @Test
    void invalidFilterParametersFailWithUniform400BeforeExistenceChecks() throws Exception {
        Actor owner = owner();
        createSpace(owner, "Cap space", "PUBLIC");

        List<String> tooMany = new ArrayList<>();
        for (int i = 0; i < 21; i++) {
            tooMany.add(UUID.randomUUID().toString());
        }
        var overCap = mockMvc.perform(get("/api/v1/search")
                        .param("q", "anything")
                        .param("spaceId", tooMany.subList(0, 10).toArray(new String[0]))
                        .param("pageId", tooMany.subList(10, 21).toArray(new String[0]))
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.error").value("Request validation failed."))
                .andReturn();
        assertThat(overCap.getResponse().getContentAsString()).contains("At most 20");

        // Exactly 20 passes filter validation and reaches the existence gate -> 404 for random ids.
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "anything")
                        .param("pageId", tooMany.subList(0, 20).toArray(new String[0]))
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isNotFound());

        mockMvc.perform(get("/api/v1/search")
                        .param("q", "x")
                        .param("spaceId", "not-a-uuid")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.error").value("Request validation failed."));

        mockMvc.perform(get("/api/v1/search")
                        .param("q", "x")
                        .param("pageId", "12345")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Request validation failed."));

        mockMvc.perform(get("/api/v1/search")
                        .param("q", "x")
                        .param("titleOnly", "maybe")
                        .header("Authorization", bearer(owner)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Request validation failed."));
    }

    private Actor memberWithRole(Workspace workspace, WorkspaceRole role) {
        String suffix = UUID.randomUUID().toString();
        User user = userRepository.saveAndFlush(User.builder()
                .email(role.name().toLowerCase() + "-" + suffix + "@example.com")
                .displayName(role.name())
                .passwordHash("$2a$12$hash")
                .build());
        memberRepository.saveAndFlush(WorkspaceMember.builder()
                .workspace(workspace)
                .user(user)
                .role(role)
                .build());
        return new Actor(user, workspace, jwtTokenProvider.generateAccessToken(user.getId(), user.getEmail()));
    }

    private Actor member(Workspace workspace) {
        return memberWithRole(workspace, WorkspaceRole.MEMBER);
    }

    private UUID createSpace(Actor actor, String name, String accessMode) throws Exception {
        String body = mockMvc.perform(post("/api/v1/spaces")
                        .header("Authorization", bearer(actor))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"accessMode\":\"" + accessMode + "\"}"))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return UUID.fromString(dataId(body));
    }

    private UUID createDocument(Actor actor, String title, UUID spaceId, UUID parentId) throws Exception {
        UUID id = UUID.randomUUID();
        StringBuilder json = new StringBuilder("{\"id\":\"")
                .append(id)
                .append("\",\"title\":\"")
                .append(title)
                .append("\"");
        if (spaceId != null) {
            json.append(",\"spaceId\":\"").append(spaceId).append("\"");
        }
        if (parentId != null) {
            json.append(",\"parentId\":\"").append(parentId).append("\"");
        }
        json.append("}");
        mockMvc.perform(post("/api/v1/documents")
                        .header("Authorization", bearer(actor))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.toString()))
                .andExpect(status().isCreated());
        return id;
    }

    private void addSpaceMember(UUID spaceId, UUID userId, String level) {
        jdbc.update(
                "INSERT INTO space_members (space_id, user_id, access_level) VALUES (:spaceId, :userId, :level)",
                Map.of("spaceId", spaceId, "userId", userId, "level", level));
    }

    private void grantPage(
            UUID documentId, Workspace workspace, User grantee, User grantedBy, DocumentAccessLevel level) {
        accessGrantRepository.saveAndFlush(AccessGrant.builder()
                .workspace(workspace)
                .document(documentRepository.getReferenceById(documentId))
                .user(grantee)
                .effect(AccessGrantEffect.ALLOW)
                .accessLevel(level)
                .createdBy(grantedBy)
                .build());
    }

    private void assertSpaceFilterStatus(Actor actor, List<UUID> spaceIds, int expectedStatus) throws Exception {
        assertFilterStatus(actor, "spaceId", spaceIds, expectedStatus);
    }

    private void assertPageFilterStatus(Actor actor, List<UUID> pageIds, int expectedStatus) throws Exception {
        assertFilterStatus(actor, "pageId", pageIds, expectedStatus);
    }

    private void assertFilterStatus(Actor actor, String param, List<UUID> ids, int expectedStatus) throws Exception {
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "saffron")
                        .param(param, ids.stream().map(UUID::toString).toArray(String[]::new))
                        .header("Authorization", bearer(actor)))
                .andExpect(status().is(expectedStatus));
    }

    private void assertSearchSpaceIds(Actor actor, List<UUID> spaceIds, List<UUID> expectedDocIds) throws Exception {
        var result = mockMvc.perform(get("/api/v1/search")
                        .param("q", "saffron")
                        .param("spaceId", spaceIds.stream().map(UUID::toString).toArray(String[]::new))
                        .header("Authorization", bearer(actor)))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(resultIds(result.getResponse().getContentAsString()))
                .containsExactlyInAnyOrderElementsOf(expectedDocIds);
    }

    private List<UUID> resultIds(String body) throws Exception {
        Map<?, ?> parsed = objectMapper.readValue(body, Map.class);
        List<?> items = (List<?>) ((Map<?, ?>) parsed.get("data")).get("items");
        List<UUID> ids = new ArrayList<>();
        for (Object item : items) {
            ids.add(UUID.fromString((String) ((Map<?, ?>) item).get("documentId")));
        }
        return ids;
    }

    private String dataId(String body) throws Exception {
        Map<?, ?> parsed = objectMapper.readValue(body, Map.class);
        return (String) ((Map<?, ?>) parsed.get("data")).get("id");
    }

    private UUID createDocument(Actor actor, String title) throws Exception {
        UUID documentId = UUID.randomUUID();
        mockMvc.perform(post("/api/v1/documents")
                        .header("Authorization", bearer(actor))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"id\":\"" + documentId + "\",\"title\":\"" + title + "\"}"))
                .andExpect(status().isCreated());
        return documentId;
    }

    /**
     * Mirrors what the realtime service sends: a text-less compaction omits the body
     * entirely and carries only the query parameter.
     */
    private void contentUpdated(UUID documentId, String text, boolean reindex) throws Exception {
        String body = text == null
                ? (reindex ? "{\"documentId\":\"" + documentId + "\",\"reindex\":true}" : null)
                : "{\"documentId\":\"" + documentId + "\",\"text\":\"" + text + "\",\"reindex\":" + reindex + "}";
        var request = post("/api/v1/internal/realtime/content-updated")
                .param("documentId", documentId.toString())
                .header("X-Yhub-Service", serviceToken);
        if (body != null) {
            request.contentType(MediaType.APPLICATION_JSON).content(body);
        }
        mockMvc.perform(request).andExpect(status().isOk());
    }

    private void assertSearchHits(Actor actor, String query, UUID documentId) throws Exception {
        mockMvc.perform(get("/api/v1/search").param("q", query).header("Authorization", bearer(actor)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()));
    }

    private void assertSearchEmpty(Actor actor, String query) throws Exception {
        mockMvc.perform(get("/api/v1/search").param("q", query).header("Authorization", bearer(actor)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items").isEmpty());
    }

    private static OffsetDateTime staleBefore() {
        return OffsetDateTime.now(ZoneOffset.UTC).minus(Duration.ofHours(24));
    }

    private OffsetDateTime indexedAt(UUID documentId) {
        return jdbc.queryForObject(
                "SELECT indexed_at FROM document_search WHERE document_id = :id",
                Map.of("id", documentId),
                OffsetDateTime.class);
    }

    private OffsetDateTime updatedAt(UUID documentId) {
        return jdbc.queryForObject(
                "SELECT updated_at FROM documents WHERE id = :id", Map.of("id", documentId), OffsetDateTime.class);
    }

    private static String bearer(Actor actor) {
        return "Bearer " + actor.token();
    }

    private record Actor(User user, Workspace workspace, String token) {}
}
