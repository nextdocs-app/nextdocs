package com.nextdocs.api.search.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.search.config.SearchProperties;
import com.nextdocs.api.search.dto.request.SearchFilters;
import com.nextdocs.api.search.dto.request.SearchScope;
import com.nextdocs.api.search.dto.response.SearchHitResponse;
import com.nextdocs.api.search.dto.response.SearchResponse;
import com.nextdocs.api.search.dto.response.SearchTextSegmentResponse;
import com.nextdocs.api.search.repository.DocumentSearchRepository;
import com.nextdocs.api.search.repository.DocumentSearchRepository.BreadcrumbRow;
import com.nextdocs.api.search.repository.DocumentSearchRepository.SearchRow;
import com.nextdocs.api.search.service.SearchService.SearchQueryParams;
import com.nextdocs.api.space.entity.Space;
import com.nextdocs.api.space.repository.SpaceRepository;
import com.nextdocs.api.space.service.SpaceAccessService;
import com.nextdocs.api.workspace.entity.Workspace;
import com.nextdocs.api.workspace.entity.WorkspaceMember;
import com.nextdocs.api.workspace.service.WorkspaceAccessService;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.dao.QueryTimeoutException;

@ExtendWith(MockitoExtension.class)
class SearchServiceTest {

    @Mock
    private SearchProperties properties;

    @Mock
    private WorkspaceAccessService workspaceAccessService;

    @Mock
    private DocumentSearchRepository repository;

    @Mock
    private SpaceAccessService spaceAccessService;

    @Mock
    private SpaceRepository spaceRepository;

    @Mock
    private SearchScopeAuthorizer scopeAuthorizer;

    @InjectMocks
    private SearchService searchService;

    private UUID userId;
    private UUID workspaceId;

    @BeforeEach
    void setUp() {
        userId = UUID.randomUUID();
        workspaceId = UUID.randomUUID();
        lenient().when(properties.isEnabled()).thenReturn(true);
        lenient().when(properties.getMaxQueryLength()).thenReturn(200);
        lenient().when(properties.getMaxPageSize()).thenReturn(50);
        lenient().when(properties.getStatementTimeoutMs()).thenReturn(3000);
    }

    private static SearchQueryParams params(String query, Integer limit, Integer offset) {
        return new SearchQueryParams(query, null, null, null, limit, offset);
    }

    private void memberOfWorkspace() {
        Workspace workspace = mock(Workspace.class);
        lenient().when(workspace.getId()).thenReturn(workspaceId);
        WorkspaceMember member = mock(WorkspaceMember.class);
        lenient()
                .when(workspaceAccessService.requireMember(userId))
                .thenReturn(new WorkspaceAccessService.Membership(workspace, member));
    }

    @Test
    void masksTheEndpointWhenSearchIsDisabled() {
        when(properties.isEnabled()).thenReturn(false);

        assertThatThrownBy(() -> searchService.search(userId, params("auth", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.NOT_FOUND);
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void masksDisabledEndpointBeforeFilterValidationOrAuthorization() {
        when(properties.isEnabled()).thenReturn(false);
        SearchQueryParams badFilters =
                new SearchQueryParams("auth", true, List.of("not-a-uuid"), List.of("bad"), null, null);

        assertThatThrownBy(() -> searchService.search(userId, badFilters))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.NOT_FOUND);
        verify(scopeAuthorizer, never()).authorize(any(), any(), any(), any());
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void rejectsMalformedFilterUuidsBeforeWorkspaceLookup() {
        SearchQueryParams badSpace = new SearchQueryParams("auth", true, List.of("bad-uuid"), null, null, null);
        assertThatThrownBy(() -> searchService.search(userId, badSpace))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.VALIDATION_FAILED);

        verify(workspaceAccessService, never()).requireMember(any());
        verify(scopeAuthorizer, never()).authorize(any(), any(), any(), any());
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void rejectsQueriesOutsideTheConfiguredBounds() {
        assertThatThrownBy(() -> searchService.search(userId, params("   ", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.VALIDATION_FAILED);
    }

    @Test
    void searchesFromOneCharacter() {
        memberOfWorkspace();
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("a"),
                        eq("a:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of());

        SearchResponse response = searchService.search(userId, params(" a ", null, null));

        assertThat(response.query()).isEqualTo("a");
        verify(repository)
                .search(
                        eq(workspaceId),
                        eq(userId),
                        eq("a"),
                        eq("a:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong());
    }

    @Test
    void fetchesOneExtraRowToAnswerHasMoreWithoutACount() {
        memberOfWorkspace();
        SearchRow first = row("Doc one");
        SearchRow second = row("Doc two");
        SearchRow third = row("Doc three");
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(3),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(first, second, third));

        SearchResponse response = searchService.search(userId, params("  auth  ", 2, 0));

        assertThat(response.query()).isEqualTo("auth");
        assertThat(response.items()).hasSize(2);
        assertThat(response.hasMore()).isTrue();
        assertThat(response.nextOffset()).isEqualTo(2);
    }

    @Test
    void clampsPaginationToTheConfiguredPageSize() {
        memberOfWorkspace();
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        anyString(),
                        anyString(),
                        any(SearchFilters.class),
                        anyInt(),
                        anyInt(),
                        anyLong()))
                .thenReturn(List.of());

        searchService.search(userId, params("auth", 500, 0));

        verify(repository)
                .search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(51),
                        eq(0),
                        anyLong());
    }

    @Test
    void authorizesScopeBeforeSearchingAndMapsFilters() {
        memberOfWorkspace();
        UUID spaceId = UUID.randomUUID();
        UUID pageId = UUID.randomUUID();
        SearchQueryParams params = new SearchQueryParams(
                "auth", true, List.of(spaceId.toString(), spaceId.toString()), List.of(pageId.toString()), null, null);
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        any(SearchFilters.class),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of());

        SearchResponse response = searchService.search(userId, params);

        assertThat(response.query()).isEqualTo("auth");
        assertThat(response.items()).isEmpty();
        assertThat(response.hasMore()).isFalse();
        assertThat(response.nextOffset()).isZero();

        SearchFilters expected = new SearchFilters(true, new SearchScope.Locations(Set.of(spaceId), Set.of(pageId)));
        ArgumentCaptor<Runnable> beforeStatement = ArgumentCaptor.forClass(Runnable.class);
        ArgumentCaptor<Long> searchDeadline = ArgumentCaptor.forClass(Long.class);
        InOrder order = inOrder(scopeAuthorizer, repository);
        order.verify(scopeAuthorizer)
                .authorize(eq(userId), eq(workspaceId), eq(expected.scope()), beforeStatement.capture());
        order.verify(repository)
                .search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(expected),
                        eq(21),
                        eq(0),
                        searchDeadline.capture());
        assertThat(response.filtersApplied()).isTrue();

        beforeStatement.getValue().run();
        verify(repository, times(2)).applyRemainingBudget(searchDeadline.getValue());
    }

    @Test
    void startsTheDeadlineBudgetBeforeTheMembershipLookup() {
        memberOfWorkspace();
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of());

        searchService.search(userId, params("auth", null, null));

        InOrder order = inOrder(repository, workspaceAccessService);
        order.verify(repository).applyRemainingBudget(anyLong());
        order.verify(workspaceAccessService).requireMember(userId);
    }

    @Test
    void mapsMembershipLookupTimeoutToDegradedSearch() {
        when(workspaceAccessService.requireMember(userId))
                .thenThrow(new QueryTimeoutException("statement timeout"));

        assertThatThrownBy(() -> searchService.search(userId, params("auth", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.SEARCH_TIMEOUT);
        verify(scopeAuthorizer, never()).authorize(any(), any(), any(), any());
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void sharesOneDeadlineAcrossAuthSearchAndEnrich() {
        memberOfWorkspace();
        SearchRow hit = row("Doc");
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(hit));
        when(repository.findBreadcrumbs(List.of(hit.documentId()), userId)).thenReturn(List.of());

        searchService.search(userId, params("auth", null, null));

        ArgumentCaptor<Long> budgetDeadlines = ArgumentCaptor.forClass(Long.class);
        ArgumentCaptor<Long> searchDeadline = ArgumentCaptor.forClass(Long.class);
        verify(repository, times(2)).applyRemainingBudget(budgetDeadlines.capture());
        verify(repository)
                .search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        searchDeadline.capture());
        assertThat(budgetDeadlines.getAllValues()).hasSize(2).containsOnly(searchDeadline.getValue());
        verify(repository).requireRemainingBudget(searchDeadline.getValue());
    }

    @Test
    void mapsExpiredBudgetBeforeEnrichToDegradedSearch() {
        memberOfWorkspace();
        SearchRow hit = row("Doc");
        // The membership hook succeeds; the next hook, before breadcrumbs, blows the budget.
        doNothing()
                .doThrow(new QueryTimeoutException("budget exhausted"))
                .when(repository)
                .applyRemainingBudget(anyLong());
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(hit));

        assertThatThrownBy(() -> searchService.search(userId, params("auth", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.SEARCH_TIMEOUT);
        verify(repository, never()).findBreadcrumbs(any(), any());
    }

    @Test
    void rejectsWorkWhoseDeadlineExpiredAfterEnrichment() {
        memberOfWorkspace();
        SearchRow hit = row("Doc");
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(hit));
        when(repository.findBreadcrumbs(List.of(hit.documentId()), userId)).thenReturn(List.of());
        doThrow(new QueryTimeoutException("budget exhausted")).when(repository).requireRemainingBudget(anyLong());

        assertThatThrownBy(() -> searchService.search(userId, params("auth", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.SEARCH_TIMEOUT);
    }

    @Test
    void mapsScopeAuthorizationTimeoutToDegradedSearch() {
        memberOfWorkspace();
        SearchQueryParams queryParams =
                new SearchQueryParams("auth", null, List.of(UUID.randomUUID().toString()), null, null, null);
        doThrow(new QueryTimeoutException("statement timeout"))
                .when(scopeAuthorizer)
                .authorize(eq(userId), eq(workspaceId), any(SearchScope.class), any(Runnable.class));

        assertThatThrownBy(() -> searchService.search(userId, queryParams))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.SEARCH_TIMEOUT);
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void propagatesScopeAuthorizationNotFoundWithoutSearching() {
        memberOfWorkspace();
        UUID spaceId = UUID.randomUUID();
        SearchQueryParams params = new SearchQueryParams("auth", null, List.of(spaceId.toString()), null, null, null);
        doThrow(new ApiException(ErrorCode.NOT_FOUND))
                .when(scopeAuthorizer)
                .authorize(eq(userId), eq(workspaceId), any(SearchScope.class), any(Runnable.class));

        assertThatThrownBy(() -> searchService.search(userId, params))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.NOT_FOUND);
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void refreshesTheSharedBudgetBeforeSpaceEnrichmentAndChecksItAtTheEnd() {
        UUID documentId = UUID.randomUUID();
        UUID spaceId = UUID.randomUUID();
        SearchRow hit = new SearchRow(documentId, "Auth guide", null, null, null, null, null, OffsetDateTime.now());
        List<String> events = new ArrayList<>();
        ArgumentCaptor<Long> deadline = ArgumentCaptor.forClass(Long.class);
        doAnswer(invocation -> {
            events.add("budget");
            return null;
        })
                .when(repository)
                .applyRemainingBudget(anyLong());
        Workspace workspace = mock(Workspace.class);
        lenient().when(workspace.getId()).thenReturn(workspaceId);
        when(workspaceAccessService.requireMember(userId)).thenAnswer(invocation -> {
            events.add("member");
            return new WorkspaceAccessService.Membership(workspace, mock(WorkspaceMember.class));
        });
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        deadline.capture()))
                .thenAnswer(invocation -> {
                    events.add("search");
                    return List.of(hit);
                });
        when(repository.findBreadcrumbs(List.of(documentId), userId)).thenAnswer(invocation -> {
            events.add("breadcrumbs");
            return List.of(new BreadcrumbRow(documentId, documentId, "Auth guide", spaceId, 0));
        });
        Space space = Space.builder().id(spaceId).name("Engineering").build();
        when(spaceRepository.findAllById(Set.of(spaceId))).thenAnswer(invocation -> {
            events.add("spaces");
            return List.of(space);
        });
        when(spaceAccessService.visibleSpaceIds(eq(userId), eq(List.of(space)), any(Runnable.class)))
                .thenAnswer(invocation -> {
                    // Simulate the access service refreshing the shared budget before its reads.
                    ((Runnable) invocation.getArgument(2)).run();
                    events.add("visibleSpaces");
                    return Set.of(spaceId);
                });
        doAnswer(invocation -> {
            events.add("deadlineCheck");
            return null;
        })
                .when(repository)
                .requireRemainingBudget(anyLong());

        searchService.search(userId, params("auth", null, null));

        assertThat(events)
                .containsExactly(
                        "budget",
                        "member",
                        "search",
                        "budget",
                        "breadcrumbs",
                        "budget",
                        "spaces",
                        "budget",
                        "visibleSpaces",
                        "deadlineCheck");
        verify(spaceAccessService).visibleSpaceIds(eq(userId), eq(List.of(space)), any(Runnable.class));
        verify(repository).requireRemainingBudget(deadline.getValue());
        verify(repository, times(4)).applyRemainingBudget(deadline.getValue());
    }

    @Test
    void enrichesHitsWithBreadcrumbsAndSpace() {
        memberOfWorkspace();
        UUID documentId = UUID.randomUUID();
        UUID rootId = UUID.randomUUID();
        UUID spaceId = UUID.randomUUID();
        SearchRow hit = new SearchRow(
                documentId,
                "Auth guide",
                "\u0001Auth\u0002 guide",
                "See \u0001auth\u0002",
                "emoji",
                "🔐",
                null,
                OffsetDateTime.now());
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(hit));
        when(repository.findBreadcrumbs(List.of(documentId), userId))
                .thenReturn(List.of(
                        new BreadcrumbRow(documentId, rootId, "Engineering", spaceId, 1),
                        new BreadcrumbRow(documentId, documentId, "Auth guide", null, 0)));
        Space space = Space.builder().id(spaceId).name("Engineering").build();
        when(spaceRepository.findAllById(Set.of(spaceId))).thenReturn(List.of(space));
        when(spaceAccessService.visibleSpaceIds(eq(userId), eq(List.of(space)), any(Runnable.class)))
                .thenReturn(Set.of(spaceId));

        SearchHitResponse result =
                searchService.search(userId, params("auth", null, null)).items().get(0);

        assertThat(result.breadcrumb()).hasSize(1);
        assertThat(result.breadcrumb().get(0).title()).isEqualTo("Engineering");
        assertThat(result.space()).isNotNull();
        assertThat(result.space().name()).isEqualTo("Engineering");
        assertThat(result.icon().type()).isEqualTo("emoji");
        assertThat(result.title()).extracting(SearchTextSegmentResponse::match).containsExactly(true, false);
        assertThat(result.snippet())
                .extracting(SearchTextSegmentResponse::match)
                .containsExactly(false, true);
    }

    @Test
    void omitsTheSpaceTheCallerCannotSee() {
        memberOfWorkspace();
        UUID documentId = UUID.randomUUID();
        UUID spaceId = UUID.randomUUID();
        SearchRow hit = new SearchRow(documentId, "Shared page", null, null, null, null, null, OffsetDateTime.now());
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("shared"),
                        eq("shared:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(hit));
        when(repository.findBreadcrumbs(List.of(documentId), userId))
                .thenReturn(List.of(new BreadcrumbRow(documentId, documentId, "Shared page", spaceId, 0)));
        Space space = Space.builder().id(spaceId).name("Internal Secret Space").build();
        when(spaceRepository.findAllById(Set.of(spaceId))).thenReturn(List.of(space));
        when(spaceAccessService.visibleSpaceIds(eq(userId), eq(List.of(space)), any(Runnable.class)))
                .thenReturn(Set.of());

        SearchHitResponse result = searchService
                .search(userId, params("shared", null, null))
                .items()
                .get(0);

        assertThat(result.breadcrumb()).isEmpty();
        assertThat(result.space()).isNull();
    }

    @Test
    void toleratesLegacyOrUnknownStoredIconTypes() {
        memberOfWorkspace();
        SearchRow hit =
                new SearchRow(UUID.randomUUID(), "Doc", null, null, "not-a-type", "x", null, OffsetDateTime.now());
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        anyString(),
                        anyString(),
                        any(SearchFilters.class),
                        anyInt(),
                        anyInt(),
                        anyLong()))
                .thenReturn(List.of(hit));
        when(repository.findBreadcrumbs(any(), eq(userId))).thenReturn(List.of());

        SearchHitResponse result =
                searchService.search(userId, params("doc", null, null)).items().get(0);

        assertThat(result.icon()).isNull();
    }

    @Test
    void doesNotAdvertiseANextPagePastTheOffsetCeiling() {
        memberOfWorkspace();
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(1000),
                        anyLong()))
                .thenReturn(rows(21));

        // The next offset (1020) could never be requested, so a paging control that offers
        // it would only be able to answer with a validation error.
        SearchResponse response = searchService.search(userId, params("auth", 20, 1000));

        assertThat(response.items()).hasSize(20);
        assertThat(response.hasMore()).isFalse();
    }

    @Test
    void rejectsAnOffsetPastTheCeiling() {
        // Clamping would serve the same last page forever, so a paging client would never
        // see the result set end.
        assertThatThrownBy(() -> searchService.search(userId, params("auth", 20, 1001)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.VALIDATION_FAILED);
        verify(repository, never()).search(any(), any(), any(), any(), any(), anyInt(), anyInt(), anyLong());
    }

    @Test
    void reportsAStatementTimeoutAsADegradedSearch() {
        memberOfWorkspace();
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("auth"),
                        eq("auth:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenThrow(new QueryTimeoutException("canceling statement due to statement timeout"));

        assertThatThrownBy(() -> searchService.search(userId, params("auth", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.SEARCH_TIMEOUT);
    }

    @Test
    void reportsATimeoutWhileResolvingBreadcrumbsAsADegradedSearch() {
        memberOfWorkspace();
        when(repository.search(
                        eq(workspaceId),
                        eq(userId),
                        eq("doc"),
                        eq("doc:*"),
                        eq(SearchFilters.DEFAULT),
                        eq(21),
                        eq(0),
                        anyLong()))
                .thenReturn(List.of(row("Doc")));
        // The statement timeout covers every statement in the transaction, so the recursive
        // breadcrumb walk has to answer exactly like the ranking query.
        when(repository.findBreadcrumbs(any(), eq(userId)))
                .thenThrow(new QueryTimeoutException("canceling statement due to statement timeout"));

        assertThatThrownBy(() -> searchService.search(userId, params("doc", null, null)))
                .isInstanceOf(ApiException.class)
                .matches(e -> ((ApiException) e).getErrorCode() == ErrorCode.SEARCH_TIMEOUT);
    }

    private static SearchRow row(String title) {
        return new SearchRow(UUID.randomUUID(), title, title, "snippet", null, null, null, OffsetDateTime.now());
    }

    private static List<SearchRow> rows(int count) {
        return IntStream.range(0, count).mapToObj(index -> row("Doc " + index)).toList();
    }
}
