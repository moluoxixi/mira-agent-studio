package io.mira.platform.release;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Actor;

public interface DelegationRules {
    String validate(Actor actor, String agent, JsonNode config, long version, boolean continuing);

    void freeze(Actor actor, String agent, long version, JsonNode config);
}
