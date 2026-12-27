package io.mira.platform;

import io.mira.platform.Database.Row;
import io.mira.platform.Db03Deployments.Selection;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;

/** The child owns a distinct instance. Only the root can hold or renew the task lease. */
final class Db03ChildRuns {
    private final Database db;
    private final Db03Access access;
    private final Db03Runtime runtime;

    Db03ChildRuns(Database db, Db03Access access, Db03Runtime runtime) {
        this.db = db;
        this.access = access;
        this.runtime = runtime;
    }

    Row root(String tenant, String execution) {
        var root = db.one("collab.root", tenant, execution, System.currentTimeMillis());
        if (root == null) throw new Failure(409, "EXECUTION_EXPIRED");
        return root;
    }

    String start(Db03Actor a, Selection child, Row root, String job, String parent, String step, String digest, String paused) {
        String t = a.tenant(), s = child.executor().space(), device = root.text("node_id");
        String id = paused == null ? Database.id() : paused, key = Database.id(), instance = Database.id();
        long now = System.currentTimeMillis();
        long deadline = Math.min(root.number("job_until"), Math.min(root.number("instance_until"),
                root.number("deadline_ms") - 1000 * root.number("reserve_seconds")));
        if (deadline <= now) throw conflict();
        if (paused != null) changed(db.update("collab.consume", now, t, id, now));
        String run = runtime.isolateDelegate(a, child, paused == null ? id : Database.id(), job);
        var proof = found(db.one("runtime.isolation", t, s, run));
        deadline = Math.min(deadline, proof.number("expires_ms"));
        runtime.enqueue(a, child, run, id);
        var workspace = found(db.one("runtime.job", t, s, run)).text("workspace_id");
        access.member(new Db03Actor(t, device, s, "", 0, true), s);
        changed(db.update("runtime.node", t, s, device, now));
        changed(db.update("runtime.claim", t, s, run, System.currentTimeMillis()));
        changed(db.update("runtime.allocate", t, s, key, workspace, Database.id(), instance, deadline));
        changed(db.update("runtime.capacity", t, s, key, now));
        changed(db.update("runtime.run", t, s, run, run, device, "active", now, deadline));
        changed(db.update("runtime.instance", t, s, instance, run, key, 1));
        changed(db.update("runtime.instanceLease", t, s, instance, Database.id(), device, deadline));
        String evidence = Secrets.hash("local", proof.text("file_key"), run);
        changed(db.update("runtime.record", "active", evidence, t, s, key, 1, instance, 1));
        changed(db.update("runtime.observe", t, s, key, 1, Database.id(), "created", evidence, now));
        if (paused != null) changed(db.update("collab.resume", root.text("run_id"), parent, run, deadline, t, id, s));
        else changed(db.update("collab.start", t, id, job, step, 1, parent, root.text("run_id"), "internal",
                a.actor(), child.agent(), child.version(), child.id(), digest, Database.id(), run, s, "running", now, deadline));
        return id;
    }

    Row live(String tenant, String id) {
        var row = found(db.one("collab.child", tenant, id));
        if (row.number("deadline_ms") <= System.currentTimeMillis() || row.text("outcome") != null)
            throw new Failure(409, "EXECUTION_EXPIRED");
        return row;
    }

    void pause(String t, String id, String reason, long expires) {
        long now = System.currentTimeMillis();
        if (now >= expires) throw Failure.forbidden();
        changed(db.update("collab.pause", reason, now, expires, t, id));
        release(t, id, null, true);
    }

    void finish(String t, String id, String verdict) {
        release(t, id, verdict, false);
    }

    private void release(String t, String id, String verdict, boolean waiting) {
        boolean success = waiting || verdict != null;
        var row = success ? live(t, id) : db.one("collab.child", t, id);
        if (row == null) return;
        String run = row.text("child_run"), s = row.text("child_space"), key = row.text("resource_key");
        String request = Database.id(), actor = row.text("actor"), state = success ? "done" : "aborted";
        var owner = new Db03Actor(t, actor, row.text("consumer_space"), "", 0, false);
        long now = System.currentTimeMillis(), epoch = row.number("owner_epoch"), rev = row.number("rev");
        changed(db.update("runtime.finish", t, s, run, state, now));
        changed(db.update("runtime.retire", t, s, key, epoch, rev));
        changed(db.update("runtime.releaseIntent", t, s, key, epoch, request, actor, now));
        runtime.releaseIsolated(owner, run, success);
        changed(db.update("runtime.observe", t, s, key, epoch, request, "released", Secrets.hash(run, request), now));
        changed(db.update("runtime.releaseReceipt", now, t, s, key, epoch, actor));
        changed(db.update("runtime.release", t, s, key, epoch, rev + 1));
        changed(db.update("runtime.free", now, t, s, key));
        changed(db.update("runtime.stopInstanceLease", now, t, s, row.text("instance_id"), row.text("lease_id")));
        changed(db.update("runtime.stopInstance", now, state, t, s, row.text("instance_id"), epoch));
        changed(db.update("runtime.state", "released", t, s, run, "active"));
        changed(db.update("runtime.end", state, t, s, run));
        changed(db.update("collab.change", waiting ? "waiting" : state, t, id, "running"));
        if (waiting) return;
        String proof = success ? access.putContent(owner, "verdict", DomainInput.object().put("result", verdict)) : null;
        changed(db.update("collab.receipt", t, id, 1, state, proof, null, null, now));
    }

    void tick() {
        for (var tenant : access.config().tenants()) {
            String t = Fields.id(tenant, "tenant");
            db.transaction(() -> {
                for (var row : db.all("collab.stale", t, System.currentTimeMillis()))
                    finish(t, row.text("delegation_id"), null);
                return null;
            });
        }
    }
}
