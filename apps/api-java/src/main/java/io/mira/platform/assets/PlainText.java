package io.mira.platform.assets;

import io.mira.platform.protocol.Failure;

import java.util.regex.Pattern;

public final class PlainText {
    private static final Pattern CREDENTIAL = Pattern.compile(
            "-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\\beyJ[\\w-]{6,}\\.[\\w-]+\\.[\\w-]+"
                    + "|\\bbearer\\s+[\\w.~/+-]{12,}|\\bsk-[\\w-]{16,}"
                    + "|\\b(?:api[_-]?key|access[_-]?token|client[_-]?secret)[\"']?\\s*[:=]\\s*[\"']?[\\w.~/+-]{10,}",
            Pattern.CASE_INSENSITIVE);

    private PlainText() {}

    static boolean hasCredential(String value) {
        return CREDENTIAL.matcher(value).find();
    }

    public static String require(String value, int limit) {
        if (value == null || value.length() > limit || value.indexOf(0) >= 0
                || value.codePoints().anyMatch(c -> c >= 0xd800 && c <= 0xdfff)
                || hasCredential(value)) throw Failure.invalid();
        return value;
    }
}
