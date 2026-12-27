package io.mira.platform.knowledge;

import io.mira.platform.protocol.Failure;

public record Hit(String documentId, String chunkId, String title, String text, double score) {
    public Hit {
        if (documentId.codePointCount(0, documentId.length()) > 160
                || chunkId.codePointCount(0, chunkId.length()) > 160) throw Failure.malformed();
        title = clip(title, 120);
        text = clip(text, 800);
    }

    private static String clip(String value, int limit) {
        if (value.codePointCount(0, value.length()) <= limit) return value;
        return value.substring(0, value.offsetByCodePoints(0, limit));
    }
}
