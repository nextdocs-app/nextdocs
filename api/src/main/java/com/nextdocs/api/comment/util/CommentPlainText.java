package com.nextdocs.api.comment.util;

import tools.jackson.databind.JsonNode;

/**
 * Plain-text excerpt of a BlockNote comment body, for the mention email.
 *
 * <p>Deliberately schema-light and lossy: it joins inline text runs and renders a
 * mention as {@code @label}, so a recipient can recognise the comment without the email
 * carrying HTML from the editor. The stored body remains the source of truth.
 */
public final class CommentPlainText {

    /** Long enough to identify the comment in a mailbox, short enough to skim. */
    public static final int MAX_LENGTH = 300;

    private CommentPlainText() {}

    /** @return single-line text, never null; empty when the body has no text or mentions */
    public static String excerpt(JsonNode body) {
        StringBuilder out = new StringBuilder();
        collect(body, out, false);
        String text = out.toString().replaceAll("\\s+", " ").strip();
        if (text.length() <= MAX_LENGTH) {
            return text;
        }
        // Clip on a code point boundary so a surrogate pair cannot be split.
        int end = MAX_LENGTH;
        if (Character.isHighSurrogate(text.charAt(end - 1))) {
            end--;
        }
        return text.substring(0, end).stripTrailing() + "...";
    }

    private static void collect(JsonNode node, StringBuilder out, boolean inline) {
        if (node == null) {
            return;
        }
        if (node.isArray()) {
            for (JsonNode child : node) {
                collect(child, out, inline);
            }
            return;
        }
        if (!node.isObject()) {
            return;
        }

        String type = text(node.get("type"));
        if ("mention".equals(type)) {
            JsonNode props = node.get("props");
            String label = props == null ? null : text(props.get("label"));
            out.append('@').append(label == null || label.isBlank() ? "someone" : label.strip());
            return;
        }

        String run = text(node.get("text"));
        if (run == null) {
            JsonNode props = node.get("props");
            run = props == null ? null : text(props.get("text"));
        }
        if (run != null) {
            out.append(run);
        }
        // Only BlockNote's content-bearing fields are walked: descending into props
        // would append a snapshot label or style twice. Separate block boundaries,
        // never inline nodes such as links whose text belongs inline with neighbors.
        JsonNode content = node.get("content");
        if (!inline
                && !"link".equals(type)
                && content != null
                && content.isArray()
                && !content.isEmpty()
                && out.length() > 0) {
            char last = out.charAt(out.length() - 1);
            if (!Character.isWhitespace(last)) {
                out.append(' ');
            }
        }
        collect(content, out, true);
        collect(node.get("children"), out, false);
    }

    private static String text(JsonNode node) {
        return node != null && node.isTextual() ? node.asText() : null;
    }
}
