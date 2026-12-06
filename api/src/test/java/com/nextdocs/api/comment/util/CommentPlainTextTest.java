package com.nextdocs.api.comment.util;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

class CommentPlainTextTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void joinsTextRunsAndRendersMentionsByLabel() {
        String body = """
                [
                  {"type": "paragraph", "content": [
                    {"type": "text", "text": "Hello "},
                    {"type": "mention", "props": {"userId": "6c1f0c1a-0000-0000-0000-000000000001", "label": "Alice"}},
                    {"type": "text", "text": ", can you check this?"}
                  ]}
                ]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body)))
                .isEqualTo("Hello @Alice, can you check this?");
    }

    @Test
    void readsNestedChildrenAndCollapsesWhitespace() {
        String body = """
                [
                  {"type": "paragraph", "content": [{"type": "text", "text": "top    line"}]},
                  {"type": "paragraph", "content": [], "children": [
                    {"type": "paragraph", "content": [
                      {"type": "mention", "props": {"label": "Bob"}},
                      {"type": "text", "text": " and more"}
                    ]}
                  ]}
                ]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body))).isEqualTo("top line @Bob and more");
    }

    @Test
    void clipsLongBodiesWithoutSplittingASurrogatePair() {
        String longText = "a".repeat(CommentPlainText.MAX_LENGTH - 1) + "\uD83D\uDE00" + "b".repeat(20);
        String body = "[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"" + longText + "\"}]}]";

        String excerpt = CommentPlainText.excerpt(objectMapper.readTree(body));

        assertThat(excerpt).hasSize(CommentPlainText.MAX_LENGTH + 2).endsWith("...");
        assertThat(Character.isHighSurrogate(excerpt.charAt(CommentPlainText.MAX_LENGTH - 1)))
                .isFalse();
    }

    @Test
    void emptyOrMalformedBodiesProduceAnEmptyExcerpt() {
        assertThat(CommentPlainText.excerpt(null)).isEmpty();
        assertThat(CommentPlainText.excerpt(objectMapper.readTree("[]"))).isEmpty();
        assertThat(CommentPlainText.excerpt(objectMapper.readTree("[{\"type\":\"paragraph\"}]")))
                .isEmpty();
    }

    @Test
    void clipsAtAPlainCodePointBoundary() {
        String body = "[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\""
                + "a".repeat(CommentPlainText.MAX_LENGTH + 5)
                + "\"}]}]";

        String excerpt = CommentPlainText.excerpt(objectMapper.readTree(body));

        assertThat(excerpt).hasSize(CommentPlainText.MAX_LENGTH + 3).endsWith("...");
    }

    @Test
    void ignoresLeavesAndContentThatAreNotArrays() {
        String body = """
                [
                  "leaf",
                  {"type": "paragraph", "content": "scalar"},
                  {"type": "paragraph", "content": []}
                ]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body))).isEmpty();
    }

    @Test
    void rendersMentionsWithoutAUsableLabelAsSomeone() {
        String body = """
                [
                  {"type": "mention"},
                  {"type": "mention", "props": {"label": "   "}},
                  {"type": "mention", "props": {"label": 42}}
                ]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body))).isEqualTo("@someone@someone@someone");
    }

    @Test
    void readsTextFromPropsAndSeparatesFollowingContent() {
        String body = """
                [{"type": "paragraph", "props": {"text": "Hello"},
                  "content": [{"type": "text", "text": "world"}]}]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body))).isEqualTo("Hello world");
    }

    @Test
    void doesNotAddSpaceAfterWhitespaceBeforeContent() {
        String body = """
                [{"type": "paragraph", "text": "Hello ",
                  "content": [{"type": "text", "text": "world"}]}]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body))).isEqualTo("Hello world");
    }

    @Test
    void keepsInlineLinkTextAdjacentWhileSeparatingParagraphs() {
        String body = """
                [
                  {"type": "paragraph", "content": [
                    {"type": "text", "text": "See("},
                    {"type": "link", "href": "https://example.com", "content": [
                      {"type": "text", "text": "docs"}
                    ]},
                    {"type": "text", "text": ")"}
                  ]},
                  {"type": "paragraph", "content": [
                    {"type": "text", "text": "Next line"}
                  ]}
                ]
                """;

        assertThat(CommentPlainText.excerpt(objectMapper.readTree(body))).isEqualTo("See(docs) Next line");
    }
}
