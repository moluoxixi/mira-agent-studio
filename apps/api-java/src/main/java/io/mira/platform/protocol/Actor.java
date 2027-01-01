package io.mira.platform.protocol;

import io.mira.platform.projection.Projections;

public record Actor(
        String tenant,
        String actor,
        String space,
        String sessionId,
        long identityEpoch,
        boolean node) {
    public static boolean targetsMember(Projections.Grant grant) {
        return "member".equals(grant.target_kind());
    }

    public boolean matchesGrantTarget(Projections.Grant grant) {
        return grant.target_id() != null
                && grant.target_id().equals(targetsMember(grant) ? actor : space);
    }
}
