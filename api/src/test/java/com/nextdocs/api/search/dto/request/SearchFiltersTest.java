package com.nextdocs.api.search.dto.request;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class SearchFiltersTest {

    @Test
    void defaultsToBodyAndTitleSearch() {
        assertThat(SearchFilters.DEFAULT.titleOnly()).isFalse();
        assertThat(SearchFilters.from(null)).isEqualTo(SearchFilters.DEFAULT);
        assertThat(SearchFilters.from(Boolean.FALSE)).isEqualTo(SearchFilters.DEFAULT);
        assertThat(SearchFilters.from(Boolean.TRUE).titleOnly()).isTrue();
    }
}
