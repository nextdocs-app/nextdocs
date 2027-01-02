package com.nextdocs.api.search.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import com.nextdocs.api.search.dto.response.SearchHitResponse;
import com.nextdocs.api.search.dto.response.SearchResponse;
import com.nextdocs.api.search.dto.response.SearchTextSegmentResponse;
import com.nextdocs.api.search.service.SearchService;
import com.nextdocs.api.search.service.SearchService.SearchQueryParams;
import com.nextdocs.api.security.JwtTokenProvider;
import com.nextdocs.api.security.UserPrincipal;
import com.nextdocs.api.user.entity.User;
import com.nextdocs.api.workspace.repository.WorkspaceMemberRepository;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

@WebMvcTest(SearchController.class)
@Import({
    com.nextdocs.api.security.SecurityConfig.class,
    com.nextdocs.api.common.cache.CaffeineCacheStore.class,
    com.nextdocs.api.security.ratelimit.InMemoryRateLimiter.class
})
class SearchControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private SearchService searchService;

    @MockitoBean
    private JwtTokenProvider jwtTokenProvider;

    @MockitoBean
    private WorkspaceMemberRepository memberRepository;

    private UserPrincipal principal;
    private UUID userId;

    @BeforeEach
    void setUp() {
        User user = User.builder()
                .email("alice@example.com")
                .displayName("Alice")
                .passwordHash("$2a$12$hash")
                .build();

        userId = UUID.randomUUID();
        user.setId(userId);
        principal = UserPrincipal.from(user);
    }

    @Test
    void searchWrapsHitsInTheApiEnvelopeAndBindsDefaults() throws Exception {
        UUID documentId = UUID.randomUUID();
        SearchHitResponse hit = new SearchHitResponse(
                documentId,
                List.of(new SearchTextSegmentResponse("Auth", false)),
                List.of(new SearchTextSegmentResponse("body", false)),
                List.of(),
                null,
                null,
                OffsetDateTime.now());
        when(searchService.search(eq(userId), any(SearchQueryParams.class)))
                .thenReturn(new SearchResponse("auth", List.of(hit), false, 0, true));

        mockMvc.perform(get("/api/v1/search").param("q", "auth").with(user(principal)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.success").value(true))
                .andExpect(jsonPath("$.data.query").value("auth"))
                .andExpect(jsonPath("$.data.filtersApplied").value(true))
                .andExpect(jsonPath("$.data.items[0].documentId").value(documentId.toString()));

        ArgumentCaptor<SearchQueryParams> captor = ArgumentCaptor.forClass(SearchQueryParams.class);
        verify(searchService).search(eq(userId), captor.capture());
        SearchQueryParams params = captor.getValue();
        assertThat(params.query()).isEqualTo("auth");
        assertThat(params.titleOnly()).isFalse();
        assertThat(params.spaceIds()).isNull();
        assertThat(params.pageIds()).isNull();
        assertThat(params.limit()).isNull();
        assertThat(params.offset()).isNull();
    }

    @Test
    void bindsRepeatedLocationFiltersAndTitleOnly() throws Exception {
        UUID s1 = UUID.randomUUID();
        UUID s2 = UUID.randomUUID();
        UUID p1 = UUID.randomUUID();
        when(searchService.search(eq(userId), any(SearchQueryParams.class)))
                .thenReturn(new SearchResponse("auth", List.of(), false, 0, true));

        mockMvc.perform(get("/api/v1/search")
                        .param("q", "auth")
                        .param("titleOnly", "true")
                        .param("spaceId", s1.toString(), s2.toString())
                        .param("pageId", p1.toString())
                        .param("limit", "10")
                        .param("offset", "5")
                        .with(user(principal)))
                .andExpect(status().isOk());

        ArgumentCaptor<SearchQueryParams> captor = ArgumentCaptor.forClass(SearchQueryParams.class);
        verify(searchService).search(eq(userId), captor.capture());
        SearchQueryParams params = captor.getValue();
        assertThat(params.titleOnly()).isTrue();
        assertThat(params.spaceIds()).containsExactly(s1.toString(), s2.toString());
        assertThat(params.pageIds()).containsExactly(p1.toString());
        assertThat(params.limit()).isEqualTo(10);
        assertThat(params.offset()).isEqualTo(5);
    }

    @Test
    void invalidTitleOnlyReturnsUniformValidationError() throws Exception {
        mockMvc.perform(get("/api/v1/search")
                        .param("q", "auth")
                        .param("titleOnly", "maybe")
                        .with(user(principal)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.success").value(false))
                .andExpect(jsonPath("$.error").value(ErrorCode.VALIDATION_FAILED.defaultMessage()));

        verify(searchService, never()).search(any(), any());
    }

    @Test
    void searchRequiresAQueryParameter() throws Exception {
        mockMvc.perform(get("/api/v1/search").with(user(principal))).andExpect(status().isBadRequest());
    }

    @Test
    void searchRequiresAuthentication() throws Exception {
        mockMvc.perform(get("/api/v1/search").param("q", "auth")).andExpect(status().isUnauthorized());
    }

    @Test
    void validationFailuresUseTheUniformErrorShape() throws Exception {
        when(searchService.search(eq(userId), any(SearchQueryParams.class)))
                .thenThrow(
                        new ApiException(ErrorCode.VALIDATION_FAILED, "Query must be between 1 and 200 characters."));

        mockMvc.perform(get("/api/v1/search").param("q", "a").with(user(principal)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(ErrorCode.VALIDATION_FAILED.defaultMessage()))
                .andExpect(jsonPath("$.message").value("Query must be between 1 and 200 characters."));
    }
}
