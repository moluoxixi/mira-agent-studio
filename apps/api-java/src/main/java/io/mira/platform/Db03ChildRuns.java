package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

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

    CollaborationStore.CollabRootView root(String tenant, String execution) {
        var root =
                db.collaboration.read(
                        new CollaborationStore.CollabRoot(
                                tenant, execution, System.currentTimeMillis()));
        if (root == null) throw new Failure(409, "EXECUTION_EXPIRED");
        return root;
    }

    String start(
            Db03Actor a,
            DeploymentSelection child,
            CollaborationStore.CollabRootView root,
            String job,
            String parent,
            String step,
            String digest,
            String paused) {
        String t = a.tenant();
        String s = child.executor().space();
        String device = root.node_id();
        String id = paused == null ? Database.id() : paused;
        String key = Database.id();
        String instance = Database.id();
        long now = System.currentTimeMillis();
        long deadline =
                Math.min(
                        root.job_until(),
                        Math.min(
                                root.instance_until(),
                                root.deadline_ms() - 1000 * root.reserve_seconds()));
        if (deadline <= now) throw conflict();
        if (paused != null)
            changed(db.collaboration.write(new CollaborationStore.CollabConsume(now, t, id, now)));
        String run = runtime.isolateDelegate(a, child, paused == null ? id : Database.id(), job);
        var proof = found(db.runtime.read(new RuntimeStore.RuntimeIsolation(t, s, run)));
        deadline = Math.min(deadline, proof.expires_ms());
        runtime.enqueue(a, child, run, id);
        var workspace =
                found(db.runtime.read(new RuntimeStore.RuntimeJob(t, s, run))).workspace_id();
        access.member(new Db03Actor(t, device, s, "", 0, true), s);
        changed(db.runtime.write(new RuntimeStore.RuntimeNode(t, s, device, now)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeClaim(t, s, run, System.currentTimeMillis())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeAllocate(
                                t, s, key, workspace, Database.id(), instance, deadline)));
        changed(db.runtime.write(new RuntimeStore.RuntimeCapacity(t, s, key, now)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRun(
                                t, s, run, run, device, "active", now, deadline)));
        changed(db.runtime.write(new RuntimeStore.RuntimeInstance(t, s, instance, run, key, 1)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeInstanceLease(
                                t, s, instance, Database.id(), device, deadline)));
        String evidence = Secrets.hash("local", proof.file_key(), run);
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRecord(
                                "active", evidence, t, s, key, 1, instance, 1)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeObserve(
                                t, s, key, 1, Database.id(), "created", evidence, now)));
        if (paused != null)
            changed(
                    db.collaboration.write(
                            new CollaborationStore.CollabResume(
                                    root.run_id(), parent, run, deadline, t, id, s)));
        else
            changed(
                    db.collaboration.write(
                            new CollaborationStore.CollabStart(
                                    t,
                                    id,
                                    job,
                                    step,
                                    1,
                                    parent,
                                    root.run_id(),
                                    "internal",
                                    a.actor(),
                                    child.agent(),
                                    child.version(),
                                    child.id(),
                                    digest,
                                    Database.id(),
                                    run,
                                    s,
                                    "running",
                                    now,
                                    deadline)));
        return id;
    }

    CollaborationStore.CollabChildView live(String tenant, String id) {
        var row = found(db.collaboration.read(new CollaborationStore.CollabChild(tenant, id)));
        if (row.deadline_ms() <= System.currentTimeMillis() || row.outcome() != null)
            throw new Failure(409, "EXECUTION_EXPIRED");
        return row;
    }

    void pause(String t, String id, String reason, long expires) {
        long now = System.currentTimeMillis();
        if (now >= expires) throw Failure.forbidden();
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabPause(reason, now, expires, t, id)));
        release(t, id, null, true);
    }

    void finish(String t, String id, String verdict) {
        release(t, id, verdict, false);
    }

    private void release(String t, String id, String verdict, boolean waiting) {
        boolean success = waiting || verdict != null;
        var row =
                success
                        ? live(t, id)
                        : db.collaboration.read(new CollaborationStore.CollabChild(t, id));
        if (row == null) return;
        String run = row.child_run();
        String s = row.child_space();
        String key = row.resource_key();
        String request = Database.id();
        String actor = row.actor();
        String state = success ? "done" : "aborted";
        var owner = new Db03Actor(t, actor, row.consumer_space(), "", 0, false);
        long now = System.currentTimeMillis();
        long epoch = row.owner_epoch();
        long rev = row.rev();
        changed(db.runtime.write(new RuntimeStore.RuntimeFinish(t, s, run, state, now)));
        changed(db.runtime.write(new RuntimeStore.RuntimeRetire(t, s, key, epoch, rev)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeReleaseIntent(
                                t, s, key, epoch, request, actor, now)));
        runtime.releaseIsolated(owner, run, success);
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeObserve(
                                t,
                                s,
                                key,
                                epoch,
                                request,
                                "released",
                                Secrets.hash(run, request),
                                now)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeReleaseReceipt(now, t, s, key, epoch, actor)));
        changed(db.runtime.write(new RuntimeStore.RuntimeRelease(t, s, key, epoch, rev + 1)));
        changed(db.runtime.write(new RuntimeStore.RuntimeFree(now, t, s, key)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeStopInstanceLease(
                                now, t, s, row.instance_id(), row.lease_id())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeStopInstance(
                                now, state, t, s, row.instance_id(), epoch)));
        changed(db.runtime.write(new RuntimeStore.RuntimeState("released", t, s, run, "active")));
        changed(db.runtime.write(new RuntimeStore.RuntimeEnd(state, t, s, run)));
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabChange(
                                waiting ? "waiting" : state, t, id, "running")));
        if (waiting) return;
        String proof = success ? access.putContent(owner, "verdict", DomainInput.object().put("result", verdict)) : null;
        changed(
                db.collaboration.write(
                        new CollaborationStore.CollabReceipt(
                                t, id, 1, state, proof, null, null, now)));
    }

    void tick() {
        for (var tenant : access.config().tenants()) {
            String t = Fields.id(tenant, "tenant");
            db.transaction(
                    () -> {
                        for (var row :
                                db.collaboration.list(
                                        new CollaborationStore.CollabStale(
                                                t, System.currentTimeMillis())))
                            finish(t, row.delegation_id(), null);
                        return null;
                    });
        }
    }
}
