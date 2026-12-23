package io.mira.platform;

import static io.mira.platform.Database.id;
import static io.mira.platform.RuntimeTypes.*;
import static io.mira.platform.Secrets.hash;

import static java.lang.System.currentTimeMillis;
import static java.util.Map.entry;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** One isolated rehearsal slot. All operations run in the caller's transaction. */
final class RuntimeJobs {
    private final Database db;
    private final JobFacts facts;
    private final Approvals approvals;
    private final Workspace workspace;

    RuntimeJobs(
            Deployment deployment,
            Database db,
            JobFacts facts,
            Approvals approvals,
            Workspace workspace) {
        this.db = db;
        this.facts = facts;
        this.approvals = approvals;
        this.workspace = workspace;
    }

    private static Actor actor(NodeGrant g) {
        return new Actor(g.tenant(), g.team(), g.nodeId(), false, false);
    }

    private static String identity(NodeGrant g) {
        return hash("runtime.node.v1", g.tenant(), g.team(), g.nodeId());
    }

    private static void current(boolean value) {
        if (!value) throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    private static void matches(boolean value) {
        if (!value) throw new Failure(409, "SUBMISSION_CONFLICT");
    }

    private static void known(boolean value) {
        if (!value) throw Failure.invisible();
    }

    private static boolean absent(Row r, String column) {
        return r.fields().get(column) == null;
    }

    private static String stamp(Ticket t, Mount mount, String stage, String... extra) {
        var values =
                new ArrayList<>(
                        List.of(
                                "reference-node-v1",
                                t.runId(),
                                t.instanceId(),
                                stage,
                                mount.requestHash()));
        values.addAll(List.of(extra));
        return hash(values.toArray(String[]::new));
    }

    private static Ticket ticket(Row r) {
        return new Ticket(
                r.text("job_id"),
                r.number("attempt"),
                r.text("run_id"),
                r.text("instance_id"),
                r.text("lease_id"),
                r.text("instance_lease"),
                r.number("job_epoch"),
                r.number("instance_epoch"));
    }

    private static String requestHash(
            NodeGrant g, Ticket t, String allocation, String auth, Row r) {
        return hash(
                "runtime.allocation.v1",
                identity(g),
                allocation,
                t.jobId(),
                Long.toString(t.attempt()),
                t.runId(),
                t.instanceId(),
                t.leaseId(),
                t.instanceLeaseId(),
                Long.toString(t.jobEpoch()),
                Long.toString(t.instanceEpoch()),
                r.text("binding_hash"),
                r.text("provider"),
                r.text("account_scope"),
                r.text("region"),
                r.text("image_digest"),
                auth);
    }

    private Row record(NodeGrant g, String instanceId) {
        Row r = db.one("rjTicket", g.tenant(), g.team(), g.nodeId(), instanceId);
        known(
                r != null
                        && g.nodeId().equals(r.text("job_holder"))
                        && g.nodeId().equals(r.text("instance_holder"))
                        && identity(g).equals(r.text("identity_ref")));
        known(
                requestHash(g, ticket(r), r.text("allocation_id"), r.text("auth_ref"), r)
                        .equals(r.text("request_hash")));
        return r;
    }

    private Row lookup(NodeGrant g, Ticket t) {
        Row r = record(g, t.instanceId());
        known(ticket(r).equals(t));
        return r;
    }

    private String authority(NodeGrant g, Row r) {
        if (!g.suiteIds().contains(r.text("suite_id"))) throw Failure.forbidden();
        Actor u = actor(g);
        // Inspect approval receipts before resolving any environment or enrolling an identity.
        String proof = approvals.executionProof(u, r.text("job_id"), r.number("attempt"));
        facts.verify(u, r.text("job_id"));
        return proof;
    }

    private void live(NodeGrant g, Row r) {
        current(
                "ready".equals(r.text("node_state"))
                        && r.number("boot_epoch") == r.number("current_boot")
                        && r.number("stop_requested") == 0
                        && r.number("current_attempt") == r.number("attempt")
                        && absent(r, "closed_ms")
                        && absent(r, "stopped_ref")
                        && absent(r, "job_ended")
                        && absent(r, "instance_ended"));
        current(authority(g, r).equals(r.text("auth_ref")));
        long now = currentTimeMillis();
        current(r.number("job_expires") > now && r.number("instance_expires") > now);
    }

    void verify(NodeGrant g, Ticket t) {
        Row r = lookup(g, t);
        current(
                ("running".equals(r.text("state"))
                                && "active".equals(r.text("run_state"))
                                && "active".equals(r.text("instance_state")))
                        || ("finalizing".equals(r.text("state"))
                                && "finalizing".equals(r.text("run_state"))
                                && Set.of("finalizing", "releasing")
                                        .contains(r.text("instance_state"))));
        live(g, r);
        workspace.verify(g, t);
    }

    private void phase(NodeGrant g, Ticket t, String prior, String next) {
        long now = currentTimeMillis();
        current(
                db.update(
                                "rjPhase",
                                next,
                                now,
                                now,
                                g.tenant(),
                                g.team(),
                                t.jobId(),
                                t.attempt(),
                                prior)
                        == 1);
        current(db.update("rjAdvance", now, g.tenant(), g.team(), t.jobId(), t.attempt()) == 1);
        facts.event(actor(g), t.jobId(), t.attempt(), next, Map.of("runId", t.runId()));
    }

    private void run(NodeGrant g, Ticket t, String prior, String next, String proof) {
        current(
                db.update(
                                "rjRunState",
                                next,
                                proof,
                                currentTimeMillis(),
                                g.tenant(),
                                g.team(),
                                t.runId(),
                                prior)
                        == 1);
    }

    private void instance(NodeGrant g, Ticket t, String prior, String next, String negative) {
        current(
                db.update(
                                "rjInstanceState",
                                next,
                                negative,
                                currentTimeMillis(),
                                g.tenant(),
                                g.team(),
                                t.instanceId(),
                                prior)
                        == 1);
    }

    private Map<String, Object> reply(Row r, Mount mount) {
        return Map.of(
                "state",
                r.text("state"),
                "ticket",
                ticket(r),
                "mount",
                mount,
                "binding",
                Map.ofEntries(
                        entry("agentId", r.text("agent_id")),
                        entry("agentVersion", r.number("agent_ver")),
                        entry("environmentId", r.text("environment_id")),
                        entry("environmentVersion", r.number("env_ver")),
                        entry("suiteId", r.text("suite_id")),
                        entry("suiteVersion", r.text("suite_ver")),
                        entry("sandbox", r.text("provider")),
                        entry("harness", r.text("harness_code")),
                        entry("storageMode", r.text("storage_mode")),
                        entry("suiteHash", r.text("suite_hash")),
                        entry("imageDigest", r.text("image_digest"))));
    }

    Map<String, Object> claim(NodeGrant g, String requestId) {
        String tenant = g.tenant(), team = g.team();
        String allocation = hash("runtime.claim.v1", tenant, team, g.nodeId(), requestId);
        Row prior = db.one("rjAllocation", tenant, team, g.nodeId(), allocation);
        if (prior != null) {
            Row r = record(g, prior.text("instance_id"));
            return reply(r, workspace.plan(g, ticket(r)));
        }
        long at = currentTimeMillis();
        current(db.update("rjNode", g.nodeId(), identity(g), at, at, at) == 1);
        if (db.one("rjOccupied", g.nodeId(), tenant, team) != null) return Map.of("state", "idle");
        Failure blocked = null;
        for (Row r : db.all("rjCandidate", tenant, team, at)) {
            String authorization;
            try {
                authorization = authority(g, r);
            } catch (Failure error) {
                if (error.isSuspended()
                        || Set.of("NOT_VISIBLE", "FORBIDDEN", "RECONFIRM_REQUIRED")
                                .contains(error.code)) continue;
                throw error;
            }
            Ticket t =
                    new Ticket(r.text("job_id"), r.number("attempt"), id(), id(), id(), id(), 1, 1);
            long now = currentTimeMillis(), end = now + g.leaseMs();
            db.update("rjCandidateOpen");
            phase(g, t, "queued", "leasing");
            db.update(
                    "rjJobLease",
                    tenant,
                    team,
                    t.jobId(),
                    t.attempt(),
                    t.jobEpoch(),
                    t.leaseId(),
                    g.nodeId(),
                    now,
                    end,
                    now,
                    now);
            db.update(
                    "rjRoot",
                    tenant,
                    team,
                    t.runId(),
                    r.text("session_id"),
                    t.jobId(),
                    t.attempt(),
                    t.jobEpoch(),
                    id(),
                    now,
                    now);
            db.update(
                    "rjInstance",
                    tenant,
                    team,
                    t.instanceId(),
                    t.runId(),
                    g.nodeId(),
                    allocation,
                    requestHash(g, t, allocation, authorization, r),
                    r.text("provider"),
                    r.text("account_scope"),
                    r.text("region"),
                    r.text("binding_hash"),
                    r.text("image_digest"),
                    authorization,
                    end,
                    now,
                    now);
            db.update(
                    "rjInstanceLease",
                    tenant,
                    team,
                    t.instanceId(),
                    t.instanceEpoch(),
                    t.instanceLeaseId(),
                    g.nodeId(),
                    now,
                    end,
                    now,
                    now);
            Mount mount;
            try {
                mount = workspace.reserve(g, t);
            } catch (Failure error) {
                // Only a business refusal from reserve may skip this candidate.
                // Storage, configuration and transaction failures abort the entire claim.
                if (!"RECONFIRM_REQUIRED".equals(error.code)) throw error;
                db.update("rjCandidateRollback");
                db.update("rjCandidateClose");
                blocked = error;
                continue;
            }
            db.update("rjCandidateClose");
            return reply(lookup(g, t), mount);
        }
        if (blocked != null) throw blocked;
        return Map.of("state", "idle");
    }

    Map<String, Object> mount(
            NodeGrant g, Ticket t, Mount echo, String resourceId, String mountProof) {
        Row r = lookup(g, t);
        Mount mount = workspace.plan(g, t);
        live(g, r);
        matches(
                mount.equals(echo)
                        && stamp(t, mount, "mount", mount.baseDigest(), mount.historyHash())
                                .equals(mountProof));
        String receipt =
                hash(
                        "runtime.receipt.v1",
                        r.text("provider"),
                        r.text("account_scope"),
                        r.text("region"),
                        resourceId);
        if ("running".equals(r.text("state"))) {
            matches(
                    receipt.equals(r.text("provider_receipt"))
                            && resourceId.equals(r.text("provider_ref")));
            return Map.of("state", "running");
        }
        current(
                "leasing".equals(r.text("state"))
                        && "creating".equals(r.text("run_state"))
                        && "creating".equals(r.text("instance_state")));
        String key = hash("runtime.resource.v1", receipt);
        long now = currentTimeMillis();
        matches(
                db.update(
                                "rjResource",
                                key,
                                r.text("provider"),
                                r.text("account_scope"),
                                r.text("region"),
                                receipt,
                                resourceId,
                                now,
                                now)
                        == 1);
        current(db.update("rjActivate", key, now, g.tenant(), g.team(), t.instanceId()) == 1);
        run(g, t, "creating", "active", null);
        phase(g, t, "leasing", "running");
        workspace.activate(g, t, echo, mountProof);
        return Map.of("state", "running");
    }

    private void prepare(NodeGrant g, Ticket t, Row r, boolean abort) {
        boolean leasing = "leasing".equals(r.text("state"));
        current("running".equals(r.text("state")) || (abort && leasing));
        String reason = abort ? "failure" : "complete";
        long now = currentTimeMillis();
        String progress =
                facts.put(
                        actor(g),
                        "job.progress",
                        Map.of("runId", t.runId(), "attempt", t.attempt(), "reason", reason));
        db.update(
                "rjFinishIntent",
                g.tenant(),
                g.team(),
                t.runId(),
                t.jobId(),
                t.attempt(),
                t.jobEpoch(),
                reason,
                progress,
                now,
                now);
        run(g, t, leasing ? "creating" : "active", "finalizing", null);
        if (!absent(r, "resource_key")) instance(g, t, "active", "finalizing", null);
        phase(g, t, r.text("state"), "finalizing");
    }

    Map<String, Object> freeze(NodeGrant g, Ticket t) {
        verify(g, t);
        Row r = lookup(g, t);
        if (!"finalizing".equals(r.text("state"))) prepare(g, t, r, false);
        return Map.of("state", "finalizing");
    }

    private void saved(NodeGrant g, Ticket t, Row r, String state, String proof) {
        long now = currentTimeMillis();
        current(
                db.update(
                                "rjSaved",
                                state,
                                proof,
                                now,
                                g.tenant(),
                                g.team(),
                                t.runId(),
                                t.jobEpoch())
                        == 1);
        if (!absent(r, "resource_key")) {
            current(!absent(r, "provider_receipt"));
            db.update(
                    "rjReleaseIntent",
                    g.tenant(),
                    g.team(),
                    t.instanceId(),
                    r.text("provider_receipt"),
                    r.text("resource_key"),
                    t.runId(),
                    t.instanceEpoch(),
                    id(),
                    now,
                    now);
            instance(g, t, "finalizing", "releasing", null);
        }
    }

    Map<String, Object> save(NodeGrant g, Ticket t, Save data) {
        verify(g, t);
        Row r = lookup(g, t);
        current("finalizing".equals(r.text("state")) && "complete".equals(r.text("reason")));
        matches(
                stamp(
                                t,
                                workspace.plan(g, t),
                                "save",
                                data.digest(),
                                Long.toString(data.sizeBytes()),
                                data.historyHash())
                        .equals(data.saveProof()));
        long version;
        if ("committed".equals(r.text("save_state"))) {
            matches(data.saveProof().equals(r.text("save_ref")));
            version = workspace.version(g, t);
            current(version > 0);
        } else {
            current("pending".equals(r.text("save_state")));
            version = workspace.save(g, t, data);
            current(version > 0);
            saved(g, t, r, "committed", data.saveProof());
        }
        return Map.of("state", "finalizing", "checkpointVersion", version);
    }

    Map<String, Object> status(NodeGrant g, Ticket t) {
        Row r = lookup(g, t);
        return Map.of("state", r.text("state"), "checkpointVersion", workspace.version(g, t));
    }

    Map<String, Object> release(
            NodeGrant g, Ticket t, Cleanup proofs, boolean abort, String answer) {
        Row r = lookup(g, t);
        Mount mount = workspace.plan(g, t);
        matches(
                stamp(t, mount, "stop").equals(proofs.stopProof())
                        && stamp(t, mount, "detach").equals(proofs.detachProof())
                        && stamp(t, mount, "terminate").equals(proofs.terminateProof())
                        && stamp(t, mount, "cleanup").equals(proofs.cleanupProof()));
        String proof =
                hash(
                        "runtime.release.v1",
                        proofs.stopProof(),
                        proofs.detachProof(),
                        proofs.terminateProof(),
                        proofs.cleanupProof());
        if (Set.of("done", "error").contains(r.text("state"))) {
            current(
                    !absent(r, "instance_ended")
                            && !absent(r, "job_ended")
                            && (!absent(r, "resource_key")
                                    ? "proved".equals(r.text("release_state"))
                                            && proofs.stopProof().equals(r.text("writer_stop_ref"))
                                            && proofs.detachProof().equals(r.text("detach_ref"))
                                            && proofs.terminateProof()
                                                    .equals(r.text("terminate_ref"))
                                            && proofs.cleanupProof().equals(r.text("local_ref"))
                                            && proofs.terminateProof().equals(r.text("stopped_ref"))
                                    : proof.equals(r.text("negative_ref"))));
            return Map.of("state", r.text("state"));
        }
        current(
                absent(r, "job_ended")
                        && absent(r, "instance_ended")
                        && r.number("current_attempt") == t.attempt()
                        && absent(r, "closed_ms"));
        // A revoked or expired holder may present cleanup evidence, never publish a result.
        if (!abort) {
            try {
                live(g, r);
            } catch (Failure denied) {
                abort = true;
            }
        }
        boolean allocated = !absent(r, "resource_key");
        if (!abort)
            current(
                    "finalizing".equals(r.text("state"))
                            && "committed".equals(r.text("save_state"))
                            && "complete".equals(r.text("reason"))
                            && allocated
                            && workspace.version(g, t) > 0
                            && answer != null
                            && !answer.isEmpty());
        if (!"finalizing".equals(r.text("state"))) {
            prepare(g, t, r, true);
            r = lookup(g, t);
        }
        if ("pending".equals(r.text("save_state"))) {
            current(abort);
            saved(g, t, r, allocated ? "gap" : "unneeded", proof);
            r = lookup(g, t);
        }
        String tenant = g.tenant(), team = g.team();
        long now = currentTimeMillis();
        if (allocated) {
            current(!absent(r, "provider_receipt") && !absent(r, "release_id"));
            current(
                    db.update(
                                    "rjReleased",
                                    proofs.stopProof(),
                                    proofs.detachProof(),
                                    proofs.terminateProof(),
                                    proofs.cleanupProof(),
                                    now,
                                    tenant,
                                    team,
                                    t.instanceId(),
                                    r.text("release_id"),
                                    r.text("provider_receipt"))
                            == 1);
            current(
                    db.update(
                                    "rjStopped",
                                    proofs.terminateProof(),
                                    now,
                                    r.text("resource_key"),
                                    r.text("provider_receipt"))
                            == 1);
        } else current(abort && "creating".equals(r.text("instance_state")));
        workspace.release(g, t, proofs, abort);
        if (allocated) instance(g, t, "releasing", "released", null);
        else instance(g, t, "creating", "failed", proof);
        run(g, t, "finalizing", allocated ? "released" : "failed", proof);
        current(
                db.update(
                                "rjEndInstance",
                                now,
                                now,
                                tenant,
                                team,
                                t.instanceId(),
                                t.instanceEpoch(),
                                t.instanceLeaseId(),
                                g.nodeId())
                        == 1);
        current(
                db.update(
                                "rjEndJob",
                                now,
                                now,
                                tenant,
                                team,
                                t.jobId(),
                                t.attempt(),
                                t.jobEpoch(),
                                t.leaseId(),
                                g.nodeId())
                        == 1);
        String state = abort ? "error" : "done";
        Actor u = actor(g);
        long seq = facts.event(u, t.jobId(), t.attempt(), "closed", Map.of("state", state));
        current(
                db.update(
                                "rjTerminal",
                                state,
                                now,
                                proof,
                                seq,
                                now,
                                now,
                                tenant,
                                team,
                                t.jobId(),
                                t.attempt(),
                                state)
                        == 1);
        facts.close(u, t.jobId(), t.attempt(), state, abort ? "" : answer, now);
        return Map.of("state", state);
    }
}
