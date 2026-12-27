package io.mira.platform;

record Db03Actor(
        String tenant,
        String actor,
        String space,
        String sessionId,
        long identityEpoch,
        boolean node) {
    static boolean targetsMember(Projections.Grant grant) {
        return "member".equals(grant.target_kind());
    }

    boolean matchesGrantTarget(Projections.Grant grant) {
        return grant.target_id() != null
                && grant.target_id().equals(targetsMember(grant) ? actor : space);
    }
}
