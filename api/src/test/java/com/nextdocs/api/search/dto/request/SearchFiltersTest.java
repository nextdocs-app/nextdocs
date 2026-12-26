package com.nextdocs.api.search.dto.request;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.nextdocs.api.common.exception.ApiException;
import com.nextdocs.api.common.exception.ErrorCode;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class SearchFiltersTest {

    @Test
    void defaultsToWorkspaceScopeAndBodySearch() {
        for (SearchFilters filters : List.of(
                SearchFilters.from(null, null, null),
                SearchFilters.from(false, null, null),
                SearchFilters.from(false, List.of(), List.of()),
                SearchFilters.from(null, List.of(" ", ""), List.of("  ")))) {
            assertThat(filters.titleOnly()).isFalse();
            assertThat(filters.scope()).isEqualTo(SearchScope.Workspace.INSTANCE);
        }
        assertThat(SearchFilters.from(true, null, null).titleOnly()).isTrue();
        assertThat(new SearchFilters(false, null).scope()).isEqualTo(SearchScope.Workspace.INSTANCE);
    }

    @Test
    void deduplicatesAndSkipsBlankTokens() {
        UUID s1 = UUID.randomUUID();
        UUID s2 = UUID.randomUUID();
        UUID p1 = UUID.randomUUID();

        SearchFilters filters = SearchFilters.from(
                true,
                Arrays.asList(null, " " + s1 + " ", "  ", s2.toString(), s1.toString()),
                Arrays.asList(null, "", " " + p1 + " "));

        assertThat(filters.titleOnly()).isTrue();
        assertThat(filters.scope()).isInstanceOf(SearchScope.Locations.class);
        SearchScope.Locations scope = (SearchScope.Locations) filters.scope();
        assertThat(scope.spaceIds()).containsExactlyInAnyOrder(s1, s2);
        assertThat(scope.pageIds()).containsExactly(p1);
    }

    @Test
    void rejectsMalformedUuidsWithValidationFailed() {
        assertThatThrownBy(() -> SearchFilters.from(null, List.of("not-a-uuid"), null))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    assertThat(((ApiException) e).getErrorCode()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                    assertThat(e.getMessage()).contains("spaceId");
                });
        assertThatThrownBy(() -> SearchFilters.from(null, null, List.of("1234")))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    assertThat(((ApiException) e).getErrorCode()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                    assertThat(e.getMessage()).contains("pageId");
                });
    }

    @Test
    void capsCombinedSelectionAtTwentyAfterDeduplication() {
        List<String> spaces = new ArrayList<>();
        List<String> pages = new ArrayList<>();
        for (int i = 0; i < 10; i++) {
            UUID s = UUID.randomUUID();
            spaces.add(s.toString());
            spaces.add(s.toString()); // duplicates must not count toward the cap
            pages.add(UUID.randomUUID().toString());
        }

        SearchFilters exactlyTwenty = SearchFilters.from(null, spaces, pages);
        assertThat(((SearchScope.Locations) exactlyTwenty.scope()).spaceIds()).hasSize(10);
        assertThat(((SearchScope.Locations) exactlyTwenty.scope()).pageIds()).hasSize(10);

        List<String> twentyOne = new ArrayList<>(pages);
        twentyOne.add(UUID.randomUUID().toString());
        assertThatThrownBy(() -> SearchFilters.from(null, spaces, twentyOne))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).getErrorCode()).isEqualTo(ErrorCode.VALIDATION_FAILED));
    }

    @Test
    void locationsRequiresAtLeastOneId() {
        assertThatThrownBy(() -> new SearchScope.Locations(Set.of(), Set.of()))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new SearchScope.Locations(null, null)).isInstanceOf(IllegalArgumentException.class);
    }
}
