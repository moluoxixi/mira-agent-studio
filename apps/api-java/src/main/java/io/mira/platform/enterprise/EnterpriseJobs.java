package io.mira.platform.enterprise;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Actor;

public interface EnterpriseJobs {
    JsonNode binding(Actor actor, String jobId, String tool);

    void requireTool(Actor actor, String jobId, String tool);

    void requireReceipt(Actor actor, String jobId, String tool);

    ObjectNode purchaseState(Actor actor, String jobId);

    void toolResult(Actor actor, String jobId, String id, String status, String operationId);
}
