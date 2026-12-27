package io.mira.platform.model;

import io.mira.platform.protocol.Failure;

import java.net.URI;

/** A deployment-owned origin, never a URL or credential supplied by the workbench. */
public record ModelTarget(String kind, String baseUrl, String token, int timeoutMs, long unitE8) {
    public ModelTarget {
        if (timeoutMs < 100 || timeoutMs > 30000 || unitE8 < 0 || unitE8 > 1_000_000_000L)
            throw Failure.invalid();
    }

    @Override
    public String toString() {
        return "ModelTarget[" + kind + "]";
    }

    public static String endpoint(String value, boolean rehearsal) {
        try {
            URI uri = URI.create(value);
            if (uri.getHost() == null || uri.getRawUserInfo() != null
                    || uri.getRawQuery() != null || uri.getRawFragment() != null
                    || uri.getPort() == 0 || uri.getPort() > 65535
                    || !uri.getRawPath().isEmpty()) throw Failure.invalid();
            if (rehearsal) {
                if (!"http".equals(uri.getScheme()) || !"127.0.0.1".equals(uri.getHost())) throw Failure.invalid();
            } else if (!"https".equals(uri.getScheme())) throw Failure.invalid();
            return value;
        } catch (IllegalArgumentException ex) {
            throw Failure.invalid();
        }
    }
}
