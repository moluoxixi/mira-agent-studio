package io.mira.platform;

import java.util.List;

final class RuntimeTypes {
    private RuntimeTypes() {}

    record NodeGrant(
            String tenant, String team, String nodeId, long leaseMs, List<String> suiteIds) {}

    record Ticket(
            String jobId,
            long attempt,
            String runId,
            String instanceId,
            String leaseId,
            String instanceLeaseId,
            long jobEpoch,
            long instanceEpoch) {}

    record Mount(
            String workspaceId,
            String mountId,
            String copyId,
            String candidateId,
            long writerEpoch,
            long baseVersion,
            String baseDigest,
            String historyHash,
            String requestHash) {}

    record Save(String digest, long sizeBytes, String historyHash, String saveProof) {}

    record Cleanup(
            String stopProof, String detachProof, String terminateProof, String cleanupProof) {}
}
