package io.mira.platform;

record Db03Actor(String tenant, String actor, String space, String sessionId,
        long identityEpoch, boolean node) {}
