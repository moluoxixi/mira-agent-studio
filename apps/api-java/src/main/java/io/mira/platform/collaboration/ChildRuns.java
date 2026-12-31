package io.mira.platform.collaboration;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.DeploymentSelection;
import io.mira.platform.runtime.RuntimeControl;

/** The child owns a distinct instance. Only the root can hold or renew the task lease. */
public final class ChildRuns {
    private final CollaborationStore collaborationStore;
    private final Database db;
    private final Access access;
    private final RuntimeControl runtime;

    public ChildRuns(Database db, Access access, RuntimeControl runtime) {
        this.db = db;
        this.collaborationStore = new CollaborationStore(this.db);
        this.access = access;
        this.runtime = runtime;
    }

    CollaborationStore.CollabRootView root(String tenant, String execution) {
        var root =
                collaborationStore.read(
                        new CollaborationStore.CollabRoot(
                                tenant, execution, System.currentTimeMillis()));
        if (root == null) throw new Failure(409, "EXECUTION_EXPIRED");
        return root;
    }

    String start(
            Actor a,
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
        long now = System.currentTimeMillis();
        long deadline =
                Math.min(
                        root.job_until(),
                        Math.min(
                                root.instance_until(),
                                root.deadline_ms() - 1000 * root.reserve_seconds()));
        if (deadline <= now) throw conflict();
        if (paused != null)
            changed(
                    collaborationStore.write(
                            new CollaborationStore.CollabConsume(now, t, id, now)));
        var lease =
                runtime.startDelegate(
                        a,
                        child,
                        paused == null ? id : Database.id(),
                        job,
                        id,
                        device,
                        deadline,
                        now);
        String run = lease.run();
        deadline = lease.deadline();
        if (paused != null)
            changed(
                    collaborationStore.write(
                            new CollaborationStore.CollabResume(
                                    root.run_id(), parent, run, deadline, t, id, s)));
        else
            changed(
                    collaborationStore.write(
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
        var row = found(collaborationStore.read(new CollaborationStore.CollabChild(tenant, id)));
        if (row.deadline_ms() <= System.currentTimeMillis() || row.outcome() != null)
            throw new Failure(409, "EXECUTION_EXPIRED");
        return row;
    }

    void pause(String t, String id, String reason, long expires) {
        long now = System.currentTimeMillis();
        if (now >= expires) throw Failure.forbidden();
        changed(
                collaborationStore.write(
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
                        : collaborationStore.read(new CollaborationStore.CollabChild(t, id));
        if (row == null) return;
        String state = success ? "done" : "aborted";
        var owner = new Actor(t, row.actor(), row.consumer_space(), "", 0, false);
        long now = System.currentTimeMillis();
        runtime.finishDelegate(owner, row, success, now);
        changed(
                collaborationStore.write(
                        new CollaborationStore.CollabChange(
                                waiting ? "waiting" : state, t, id, "running")));
        if (waiting) return;
        String proof = success ? access.putContent(owner, "verdict", DomainInput.object().put("result", verdict)) : null;
        changed(
                collaborationStore.write(
                        new CollaborationStore.CollabReceipt(
                                t, id, 1, state, proof, null, null, now)));
    }

    public void tick() {
        for (var tenant : access.config().tenants()) {
            String t = Fields.id(tenant, "tenant");
            db.transaction(
                    () -> {
                        for (var row :
                                collaborationStore.list(
                                        new CollaborationStore.CollabStale(
                                                t, System.currentTimeMillis())))
                            finish(t, row.delegation_id(), null);
                        return null;
                    });
        }
    }
}
