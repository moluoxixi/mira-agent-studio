package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

interface EnterpriseJobs {
    JsonNode binding(Db03Actor actor, String jobId, String tool);

    void requireTool(Db03Actor actor, String jobId, String tool);

    void requireReceipt(Db03Actor actor, String jobId, String tool);

    ObjectNode purchaseState(Db03Actor actor, String jobId);

    void toolResult(Db03Actor actor, String jobId, String id, String status, String operationId);
}
