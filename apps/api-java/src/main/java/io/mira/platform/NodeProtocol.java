package io.mira.platform;

import static io.mira.platform.Fields.*;
import static io.mira.platform.RuntimeTypes.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.TreeSet;

final class NodeProtocol {
    private NodeProtocol() {}

    static NodeGrant grant(Deployment deployment, String header) {
        try {
            String raw = System.getenv("MIRA_RUNTIME_CONFIG");
            if (raw == null || !Path.of(raw).isAbsolute()) throw Failure.unavailable();
            var in = Json.object(Files.readAllBytes(Path.of(raw)));
            shape(
                    in,
                    "version",
                    "mode",
                    "tenant",
                    "team",
                    "nodeId",
                    "tokenEnv",
                    "leaseMs",
                    "suiteIds");
            long lease = positive(in, "leaseMs");
            JsonNode suites = in.path("suiteIds");
            if (positive(in, "version") != 1
                    || !string(in, "mode").equals("rehearsal")
                    || lease < 1000
                    || lease > 300000
                    || !suites.isArray()
                    || suites.size() > 64) throw Failure.unavailable();
            var allowed = new TreeSet<String>();
            for (JsonNode v : suites) {
                if (!v.isTextual()
                        || !v.textValue().matches("[A-Za-z0-9_-]{1,96}")
                        || !allowed.add(v.textValue())) throw Failure.unavailable();
            }
            deployment.authorizeNode(header, envName(in, "tokenEnv"));
            return new NodeGrant(
                    local(in, "tenant"),
                    local(in, "team"),
                    id(in, "nodeId"),
                    lease,
                    List.copyOf(allowed));
        } catch (IOException | RuntimeException error) {
            if (error instanceof Failure failure && failure.status == 401) throw failure;
            throw Failure.unavailable();
        }
    }

    static Ticket ticket(JsonNode in) {
        shape(
                in,
                "jobId",
                "attempt",
                "runId",
                "instanceId",
                "leaseId",
                "instanceLeaseId",
                "jobEpoch",
                "instanceEpoch");
        return new Ticket(
                id(in, "jobId"),
                positive(in, "attempt"),
                id(in, "runId"),
                id(in, "instanceId"),
                id(in, "leaseId"),
                id(in, "instanceLeaseId"),
                positive(in, "jobEpoch"),
                positive(in, "instanceEpoch"));
    }

    static String digest(JsonNode in, String field) {
        String value = string(in, field);
        if (!value.matches("[a-f0-9]{64}")) throw Failure.invalid();
        return value;
    }

    static Mount mount(JsonNode in) {
        shape(
                in,
                "workspaceId",
                "mountId",
                "copyId",
                "candidateId",
                "writerEpoch",
                "baseVersion",
                "baseDigest",
                "historyHash",
                "requestHash");
        var version = in.path("baseVersion");
        return new Mount(
                id(in, "workspaceId"),
                id(in, "mountId"),
                string(in, "copyId").isEmpty() ? "" : id(in, "copyId"),
                id(in, "candidateId"),
                positive(in, "writerEpoch"),
                version.isNumber() && version.doubleValue() == 0 ? 0 : positive(in, "baseVersion"),
                string(in, "baseDigest").isEmpty() ? "" : digest(in, "baseDigest"),
                string(in, "historyHash").isEmpty() ? "" : digest(in, "historyHash"),
                digest(in, "requestHash"));
    }

    static Save save(ObjectNode in) {
        shape(in, "ticket", "digest", "sizeBytes", "historyHash", "saveProof");
        return new Save(
                digest(in, "digest"),
                positive(in, "sizeBytes"),
                digest(in, "historyHash"),
                digest(in, "saveProof"));
    }

    static Cleanup cleanup(ObjectNode in) {
        shape(in, "ticket", "stopProof", "detachProof", "terminateProof", "cleanupProof");
        return new Cleanup(
                digest(in, "stopProof"),
                digest(in, "detachProof"),
                digest(in, "terminateProof"),
                digest(in, "cleanupProof"));
    }
}
