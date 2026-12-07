package com.nextdocs.api.common.mail;

import org.springframework.web.util.HtmlUtils;

/**
 * Shared HTML shell for transactional emails so every notice shares one card layout,
 * inline-styled for mail clients that strip stylesheets.
 */
public final class EmailTemplates {

    private static final String FONT_STACK =
            "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

    private EmailTemplates() {}

    /**
     * Wraps already-escaped body HTML inside a centered light card with a primary button.
     *
     * @param bodyHtml trusted/escaped HTML paragraphs (and optional quote)
     * @param ctaLabel plain-text button label
     * @param ctaUrl raw target URL (escaped here for the href attribute)
     * @param footerText plain-text quiet note below the button
     */
    public static String card(String bodyHtml, String ctaLabel, String ctaUrl, String footerText) {
        StringBuilder html = new StringBuilder();
        html.append("<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"UTF-8\">")
                .append("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1.0\">")
                .append("</head><body style=\"margin:0;padding:0;background-color:#f4f4f5;font-family:")
                .append(FONT_STACK)
                .append(";color:#18181b;\">")
                .append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" ")
                .append("style=\"background-color:#f4f4f5;padding:32px 16px;\">")
                .append("<tr><td align=\"center\">")
                .append("<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" ")
                .append("style=\"max-width:560px;background-color:#ffffff;border:1px solid #e4e4e7;")
                .append("border-radius:12px;overflow:hidden;\">")
                .append("<tr><td style=\"padding:28px 32px 0 32px;\">")
                .append("<span style=\"font-size:14px;font-weight:600;letter-spacing:-0.01em;")
                .append("color:#18181b;\">NextDocs</span>")
                .append("</td></tr>")
                .append("<tr><td style=\"padding:20px 32px 28px 32px;font-size:15px;line-height:1.6;")
                .append("color:#27272a;\">")
                .append(bodyHtml)
                .append("<p style=\"margin:24px 0 0 0;\">")
                .append("<a href=\"")
                .append(HtmlUtils.htmlEscape(ctaUrl))
                .append("\" style=\"display:inline-block;background-color:#e78f80;color:#1c1917;")
                .append("text-decoration:none;font-size:14px;font-weight:600;line-height:1;")
                .append("padding:11px 18px;border-radius:6px;\">")
                .append(HtmlUtils.htmlEscape(ctaLabel))
                .append("</a></p>");
        if (footerText != null && !footerText.isBlank()) {
            html.append("<p style=\"margin:24px 0 0 0;padding-top:16px;border-top:1px solid #f4f4f5;")
                    .append("font-size:12px;line-height:1.5;color:#71717a;\">")
                    .append(HtmlUtils.htmlEscape(footerText))
                    .append("</p>");
        }
        html.append("</td></tr></table></td></tr></table></body></html>");
        return html.toString();
    }

    /** Escaped blockquote styled to match NextDocs' brand accent. */
    public static String quote(String text) {
        return "<blockquote style=\"margin:16px 0 0 0;padding:12px 16px;"
                + "border-left:3px solid #e78f80;background-color:#fafafa;"
                + "border-radius:0 6px 6px 0;color:#27272a;font-size:14px;line-height:1.55;\">"
                + HtmlUtils.htmlEscape(text)
                + "</blockquote>";
    }
}
