package io.mira.platform.protocol;

/** Stable public codes. Neither upstream error bodies nor credentials reach HTTP clients. */
public final class Failure extends RuntimeException {
    @java.io.Serial private static final long serialVersionUID = 1L;

    public final int status;
    public final String code;

    public Failure(int status, String code) {
        super(code);
        this.status = status;
        this.code = code;
    }

    public boolean isServerError() {
        return status >= 500;
    }

    public static Failure invalid() {
        return new Failure(400, "INVALID_REQUEST");
    }

    public static Failure unavailable() {
        return new Failure(503, "CAPABILITY_UNAVAILABLE");
    }

    public static Failure mismatch() {
        return new Failure(409, "SOURCE_MISMATCH");
    }

    public static Failure invisible() {
        return new Failure(404, "NOT_VISIBLE");
    }

    public static Failure forbidden() {
        return new Failure(403, "FORBIDDEN");
    }

    public static Failure malformed() {
        return new Failure(502, "UPSTREAM_INVALID");
    }

    public static Failure fromUpstream(int status) {
        return switch (status) {
            case 429 -> new Failure(429, "RATE_LIMITED");
            case 408, 504 -> new Failure(504, "UPSTREAM_TIMEOUT");
            default -> unavailable();
        };
    }
}
