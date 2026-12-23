package io.mira.platform;

import static io.mira.platform.Database.id;
import static io.mira.platform.JobFacts.valid;
import static io.mira.platform.RuntimeTypes.*;
import static io.mira.platform.Secrets.hash;

import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;

import java.util.ArrayList;
import java.util.List;

/** Called inside RuntimeJobs' authority transaction. No provider or file access here. */
final class Workspace {
    private final Database db;
    private final JobFacts facts;

    Workspace(Deployment config, Database db, JobFacts facts) {
        this.db = db;
        this.facts = facts;
    }

    private static Actor owner(NodeGrant g, Row row) {
        return new Actor(g.tenant(), g.team(), row.text("owner_id"), false, false);
    }

    private static boolean hex(String text) {
        return text != null && text.matches("[a-f0-9]{64}");
    }

    private static long number(Row row, String field) {
        return row.fields().get(field) == null ? 0 : row.number(field);
    }

    private static String proof(
            String run, String instance, String stage, String request, String... more) {
        var parts = new ArrayList<>(List.of("reference-node-v1", run, instance, stage, request));
        parts.addAll(List.of(more));
        return hash(parts.toArray(String[]::new));
    }

    private static String identity(NodeGrant g, String kind, String workspace, String copy) {
        return hash("reference-disk-v1", g.nodeId(), kind, workspace, copy);
    }

    private static ObjectNode manifest(String digest, String history, String workspace, long base) {
        var data = JsonNodeFactory.instance.objectNode();
        data.putArray("files")
                .addObject()
                .put("path", "history.enc")
                .put("action", "write")
                .put("hash", digest)
                .put("format", "rehearsal-v1");
        data.put("last", history);
        data.putArray("steps");
        data.putArray("results");
        var from = data.putArray("from");
        if (base > 0) from.addObject().put("id", workspace).put("version", String.valueOf(base));
        return data;
    }

    private Row ticket(NodeGrant g, Ticket t, boolean live) {
        var row =
                db.one(
                        "wsTicket",
                        g.tenant(),
                        g.team(),
                        t.runId(),
                        t.instanceId(),
                        t.jobId(),
                        t.attempt(),
                        t.jobEpoch(),
                        t.leaseId(),
                        t.instanceEpoch(),
                        t.instanceLeaseId(),
                        g.nodeId(),
                        g.nodeId(),
                        g.nodeId());
        valid(row != null);
        if (live) {
            long now = System.currentTimeMillis();
            Actor u = owner(g, row);
            valid(
                    row.fields().get("job_end") == null
                            && row.fields().get("instance_end") == null
                            && row.number("job_beat") <= now
                            && row.number("job_expiry") > now
                            && row.number("instance_beat") <= now
                            && row.number("instance_expiry") > now
                            && row.number("boot_epoch") == row.number("current_boot")
                            && row.text("node_state").equals("ready")
                            && row.number("current_attempt") == t.attempt()
                            && row.fields().get("closed_ms") == null
                            && row.number("stop_requested") == 0
                            && row.text("conversation_state").equals("open")
                            && row.number("current_round") == row.number("round_no")
                            && row.number("auth_rev") == row.number("bound_auth")
                            && g.suiteIds().contains(row.text("suite_id")));
            var allowed = db.one("authorized", g.tenant(), g.team(), u.actor(), u.accountId());
            if (allowed == null
                    || allowed.number("access_rev") != row.number("auth_rev")
                    || db.one("dirStale", g.tenant(), u.actor(), now) != null)
                throw Failure.forbidden();
        }
        return row;
    }

    private record Base(String copy, String digest, String history) {}

    private Base checkpoint(
            NodeGrant g, Row row, String workspace, long version, boolean published) {
        if (version == 0) return new Base("", "", "");
        var cp = db.one("wsCheckpoint", g.tenant(), g.team(), workspace, version);
        valid(
                cp != null
                        && cp.text("node_id").equals(g.nodeId())
                        && cp.number("auth_rev") == row.number("auth_rev")
                        && number(cp, "parent_ver") == version - 1
                        && cp.text("identity_hash")
                                .equals(identity(g, "snapshot", workspace, cp.text("copy_id")))
                        && cp.text("location_ref").equals("snapshot:" + cp.text("copy_id"))
                        && hex(cp.text("digest"))
                        && cp.number("size_bytes") > 0);
        if (published)
            valid(
                    cp.text("writer_state").equals("revoked")
                            && cp.text("attempt_state").equals("done"));
        var data = facts.read(owner(g, row), cp.text("manifest"), "checkpoint.manifest");
        String last = data.path("last").textValue(), digest = cp.text("digest");
        valid(hex(last) && manifest(digest, last, workspace, version - 1).equals(data));
        valid(
                cp.text("commit_key")
                        .equals(
                                proof(
                                        cp.text("run_id"),
                                        cp.text("instance_id"),
                                        "save",
                                        cp.text("request_hash"),
                                        digest,
                                        String.valueOf(cp.number("size_bytes")),
                                        last)));
        return new Base(cp.text("copy_id"), digest, last);
    }

    private Mount request(
            NodeGrant g,
            Ticket t,
            Row row,
            String workspace,
            long epoch,
            String working,
            String mount,
            long version,
            ObjectNode data) {
        String copy = Fields.string(data, "copyId"),
                digest = Fields.string(data, "baseDigest"),
                history = Fields.string(data, "historyHash");
        String candidate = Fields.string(data, "candidateId"),
                revision = Fields.string(data, "revision");
        String request =
                hash(
                        "workspace-v1",
                        g.tenant(),
                        g.team(),
                        g.nodeId(),
                        String.valueOf(row.number("boot_epoch")),
                        row.text("owner_id"),
                        row.text("session_id"),
                        row.text("binding_hash"),
                        String.valueOf(row.number("auth_rev")),
                        t.jobId(),
                        String.valueOf(t.attempt()),
                        t.runId(),
                        t.instanceId(),
                        t.leaseId(),
                        t.instanceLeaseId(),
                        String.valueOf(t.jobEpoch()),
                        String.valueOf(t.instanceEpoch()),
                        workspace,
                        String.valueOf(epoch),
                        revision,
                        working,
                        mount,
                        String.valueOf(version),
                        copy,
                        digest,
                        history,
                        candidate);
        return new Mount(
                workspace, mount, copy, candidate, epoch, version, digest, history, request);
    }

    Mount reserve(NodeGrant g, Ticket t) {
        Row row = ticket(g, t, true);
        String tenant = g.tenant(), team = g.team(), session = row.text("session_id");
        long now = System.currentTimeMillis();
        Actor u = owner(g, row);
        valid(
                row.text("run_state").equals("creating")
                        && row.text("instance_state").equals("creating"));
        var root = db.one("wsRoot", tenant, team, session);
        if (root == null) {
            db.update("wsNew", tenant, team, id(), session, u.actor(), now, now);
            root = db.one("wsRoot", tenant, team, session);
        }
        valid(
                root != null
                        && root.text("owner_id").equals(u.actor())
                        && List.of("new", "open").contains(root.text("state"))
                        && root.number("writers") == 0);
        String workspace = root.text("workspace_id");
        long epoch = root.number("writer_epoch") + 1,
                version = number(root, "checkpoint_ver"),
                revision = root.number("rev");
        valid(
                (version == 0 || root.number("usable") == 1)
                        && version == number(root, "latest")
                        && root.number("versions") == version
                        && db.one("wsPrior", tenant, team, session, row.number("round_no"))
                                        .number("successes")
                                == version);
        Base base = checkpoint(g, row, workspace, version, true);
        var data =
                JsonNodeFactory.instance
                        .objectNode()
                        .put("copyId", base.copy())
                        .put("baseDigest", base.digest())
                        .put("historyHash", base.history())
                        .put("candidateId", id())
                        .put("revision", String.valueOf(revision + 1));
        String mount = facts.put(u, "workspace.mount", data), working = id();
        var plan = request(g, t, row, workspace, epoch, working, mount, version, data);
        valid(
                db.update("wsReserve", now, tenant, team, workspace, u.actor(), epoch - 1, revision)
                        == 1);
        db.update(
                "wsWorking",
                tenant,
                team,
                working,
                workspace,
                identity(g, "working", workspace, working),
                "private:" + working,
                now,
                now);
        db.update(
                "wsMount",
                tenant,
                team,
                mount,
                t.instanceId(),
                workspace,
                working,
                version == 0 ? null : version,
                "private",
                plan.requestHash(),
                now,
                now);
        db.update(
                "wsGrant",
                tenant,
                team,
                workspace,
                epoch,
                mount,
                t.jobId(),
                t.attempt(),
                t.jobEpoch(),
                t.instanceId(),
                t.instanceEpoch(),
                now,
                now);
        return plan;
    }

    private record Original(Mount mount, Row row, Row request) {}

    /** Read the original encrypted request even after cleanup or a later writer epoch. */
    private Original original(NodeGrant g, Ticket t, boolean live) {
        Row row = ticket(g, t, live);
        var q =
                db.one(
                        "wsPlan",
                        g.tenant(),
                        g.team(),
                        t.instanceId(),
                        t.jobId(),
                        t.attempt(),
                        t.jobEpoch(),
                        t.instanceEpoch());
        valid(
                q != null
                        && q.text("session_id").equals(row.text("session_id"))
                        && q.text("owner_id").equals(row.text("owner_id")));
        var data = facts.read(owner(g, row), q.text("mount_id"), "workspace.mount");
        var m =
                request(
                        g,
                        t,
                        row,
                        q.text("workspace_id"),
                        q.number("writer_epoch"),
                        q.text("copy_id"),
                        q.text("mount_id"),
                        number(q, "source_ver"),
                        data);
        valid(q.text("request_hash").equals(m.requestHash()));
        if (live)
            valid(
                    q.text("workspace_state").equals("open")
                            && String.valueOf(q.number("workspace_rev"))
                                    .equals(Fields.string(data, "revision"))
                            && q.number("current_writer") == m.writerEpoch()
                            && q.fields().get("ended_ms") == null
                            && q.text("location_ref").equals("private:" + q.text("copy_id"))
                            && q.text("identity_hash")
                                    .equals(
                                            identity(
                                                    g,
                                                    "working",
                                                    m.workspaceId(),
                                                    q.text("copy_id"))));
        return new Original(m, row, q);
    }

    Mount plan(NodeGrant g, Ticket t) {
        return original(g, t, false).mount;
    }

    private void recheck(NodeGrant g, Row row, Mount m, boolean pending) {
        var root = db.one("wsRoot", g.tenant(), g.team(), row.text("session_id"));
        long expected = m.baseVersion() + (pending ? 1 : 0);
        valid(
                root != null
                        && root.text("workspace_id").equals(m.workspaceId())
                        && root.number("writer_epoch") == m.writerEpoch()
                        && root.number("writers") == 1
                        && number(root, "checkpoint_ver") == expected
                        && number(root, "latest") == expected
                        && root.number("versions") == expected
                        && (expected == 0 || root.number("usable") == (pending ? 0 : 1)));
        Base base = checkpoint(g, row, m.workspaceId(), m.baseVersion(), true);
        valid(
                base.copy.equals(m.copyId())
                        && base.history.equals(m.historyHash())
                        && base.digest.equals(m.baseDigest()));
    }

    void activate(NodeGrant g, Ticket t, Mount echo, String mountProof) {
        Original o = original(g, t, true);
        Mount m = o.mount;
        Row q = o.request;
        long now = System.currentTimeMillis();
        recheck(g, o.row, m, false);
        valid(
                o.row.text("instance_state").equals("active")
                        && q.text("writer_state").equals("reserved")
                        && q.text("mount_state").equals("prepared")
                        && q.text("working_state").equals("reserved")
                        && m.equals(echo)
                        && proof(
                                        t.runId(),
                                        t.instanceId(),
                                        "mount",
                                        m.requestHash(),
                                        m.baseDigest(),
                                        m.historyHash())
                                .equals(mountProof));
        valid(
                db.update(
                                "wsAttach",
                                mountProof,
                                now,
                                g.tenant(),
                                g.team(),
                                m.mountId(),
                                m.requestHash())
                        == 1);
        valid(
                db.update(
                                "wsFence",
                                mountProof,
                                now,
                                g.tenant(),
                                g.team(),
                                m.workspaceId(),
                                m.writerEpoch())
                        == 1);
        valid(db.update("wsBegin", now, g.tenant(), g.team(), q.text("copy_id")) == 1);
        db.update(
                "wsRestored",
                g.tenant(),
                g.team(),
                id(),
                m.mountId(),
                m.workspaceId(),
                m.baseVersion() == 0 ? null : m.baseVersion(),
                o.row.number("auth_rev"),
                m.historyHash().isEmpty() ? null : m.historyHash(),
                mountProof,
                now);
    }

    long version(NodeGrant g, Ticket t) {
        ticket(g, t, false);
        var saved = db.one("wsVersion", g.tenant(), g.team(), t.runId());
        return saved == null ? 0 : saved.number("checkpoint_ver");
    }

    private void fence(NodeGrant g, Ticket t, Original o) {
        Mount m = o.mount;
        Row q = o.request;
        String expected =
                proof(
                        t.runId(),
                        t.instanceId(),
                        "mount",
                        m.requestHash(),
                        m.baseDigest(),
                        m.historyHash());
        valid(
                q.text("writer_state").equals("active")
                        && q.text("mount_state").equals("attached")
                        && q.text("working_state").equals("writing")
                        && expected.equals(q.text("fence_ref"))
                        && expected.equals(q.text("proof_ref"))
                        && db.one(
                                        "wsProof",
                                        g.tenant(),
                                        g.team(),
                                        m.mountId(),
                                        m.workspaceId(),
                                        m.baseVersion() == 0 ? null : m.baseVersion(),
                                        o.row.number("auth_rev"),
                                        m.historyHash().isEmpty() ? null : m.historyHash(),
                                        expected)
                                != null);
    }

    void verify(NodeGrant g, Ticket t) {
        Original o = original(g, t, true);
        Mount m = o.mount;
        boolean saved = "committed".equals(o.row.text("save_state"));
        recheck(g, o.row, m, saved);
        fence(g, t, o);
        if (saved) {
            Base cp = checkpoint(g, o.row, m.workspaceId(), m.baseVersion() + 1, false);
            var committed = db.one("wsVersion", g.tenant(), g.team(), t.runId());
            valid(
                    cp.copy.equals(m.candidateId())
                            && committed != null
                            && committed.text("commit_key").equals(o.row.text("save_ref"))
                            && committed.number("checkpoint_ver") == m.baseVersion() + 1);
        }
    }

    long save(NodeGrant g, Ticket t, Save data) {
        Original o = original(g, t, true);
        Mount m = o.mount;
        Row row = o.row;
        long now = System.currentTimeMillis();
        valid(
                "finalizing".equals(row.text("attempt_state"))
                        && "finalizing".equals(row.text("run_state"))
                        && "finalizing".equals(row.text("instance_state"))
                        && "pending".equals(row.text("save_state"))
                        && hex(data.digest())
                        && hex(data.historyHash())
                        && data.sizeBytes() > 0
                        && proof(
                                        t.runId(),
                                        t.instanceId(),
                                        "save",
                                        m.requestHash(),
                                        data.digest(),
                                        String.valueOf(data.sizeBytes()),
                                        data.historyHash())
                                .equals(data.saveProof()));
        recheck(g, row, m, false);
        fence(g, t, o);
        long version = m.baseVersion() + 1;
        String workspace = m.workspaceId(), copy = m.candidateId();
        String key =
                facts.put(
                        owner(g, row),
                        "checkpoint.manifest",
                        manifest(data.digest(), data.historyHash(), workspace, m.baseVersion()));
        var content = db.one("cvRead", g.tenant(), g.team(), key, "checkpoint.manifest");
        valid(
                content != null
                        && hex(content.text("digest"))
                        && db.one("wsVersion", g.tenant(), g.team(), t.runId()) == null);
        db.update(
                "wsSnapshot",
                g.tenant(),
                g.team(),
                copy,
                workspace,
                identity(g, "snapshot", workspace, copy),
                "snapshot:" + copy,
                data.sizeBytes(),
                data.digest(),
                now,
                now);
        db.update(
                "wsCommit",
                g.tenant(),
                g.team(),
                workspace,
                version,
                m.baseVersion() == 0 ? null : m.baseVersion(),
                copy,
                m.writerEpoch(),
                t.runId(),
                row.number("auth_rev"),
                content.text("digest"),
                key,
                data.saveProof(),
                now);
        valid(
                db.update(
                                "wsPendingHead",
                                g.tenant(),
                                g.team(),
                                workspace,
                                version,
                                now,
                                now,
                                m.baseVersion())
                        == 1);
        return version;
    }

    void release(NodeGrant g, Ticket t, Cleanup proofs, boolean abort) {
        Original o = original(g, t, !abort);
        Mount m = o.mount;
        Row q = o.request;
        long now = System.currentTimeMillis();
        valid(
                q.number("current_writer") == m.writerEpoch()
                        && q.fields().get("ended_ms") == null
                        && proof(t.runId(), t.instanceId(), "stop", m.requestHash())
                                .equals(proofs.stopProof())
                        && proof(t.runId(), t.instanceId(), "detach", m.requestHash())
                                .equals(proofs.detachProof())
                        && proof(t.runId(), t.instanceId(), "cleanup", m.requestHash())
                                .equals(proofs.cleanupProof()));
        if (!abort) {
            recheck(g, o.row, m, true);
            fence(g, t, o);
            long version = m.baseVersion() + 1;
            Base cp = checkpoint(g, o.row, m.workspaceId(), version, false);
            valid(
                    cp.copy.equals(m.candidateId())
                            && "committed".equals(o.row.text("save_state"))
                            && version(g, t) == version);
            valid(db.update("wsPublish", now, g.tenant(), g.team(), m.workspaceId(), version) == 1);
        }
        // A failed, already saved version stays unusable. Never point back at an earlier version.
        valid(
                db.update(
                                "wsRevoke",
                                now,
                                now,
                                g.tenant(),
                                g.team(),
                                m.workspaceId(),
                                m.writerEpoch())
                        == 1);
        valid(
                db.update("wsDetach", proofs.detachProof(), now, g.tenant(), g.team(), m.mountId())
                        == 1);
        valid(
                db.update(
                                "wsEraseWorking",
                                proofs.cleanupProof(),
                                now,
                                g.tenant(),
                                g.team(),
                                q.text("copy_id"))
                        == 1);
    }
}
