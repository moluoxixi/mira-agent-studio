package io.mira.platform;

/** Stable public codes. Neither upstream error bodies nor credentials reach HTTP clients. */
public final class Failure extends RuntimeException {
    public final int status;
    public final String code;
    private final boolean suspended;

    public Failure(int status, String code) {
        this(status, code, false);
    }

    private Failure(int status, String code, boolean suspended) {
        super(code);
        this.status = status;
        this.code = code;
        this.suspended = suspended;
    }

    // Keep the HTTP status stable while distinguishing a suspended binding
    // from an I/O failure that must abort the whole transaction.
    static Failure suspended() {
        return new Failure(503, "CAPABILITY_UNAVAILABLE", true);
    }

    boolean isSuspended() {
        return suspended;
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
