package io.mira.platform;

import static io.mira.platform.Database.id;

import io.mira.platform.Deployment.Actor;

final class Permissions {
    private final Database db;

    Permissions(Database db) {
        this.db = db;
    }

    /**
     * Enrollment uses only trusted configured identities and never restores a disabled membership.
     */
    void authorize(Actor actor) {
        if (authorized(actor)) return;
        String tenant = actor.tenant(), team = actor.team(), person = actor.actor();
        long now = System.currentTimeMillis();
        db.update("tenant", tenant, tenant, tenant, now, now);
        db.update("team", tenant, team, team, team, now, now);
        db.update("account", actor.accountId(), person, now, now);
        db.update("member", tenant, person, actor.accountId(), person, now, now);
        db.update("teamMember", tenant, team, person, now, now);
        db.update("principal", tenant, team, person, person, person, now, now);
        if (!authorized(actor)) throw Failure.forbidden();
    }

    boolean authorized(Actor u) {
        return db.one("authorized", u.tenant(), u.team(), u.actor(), u.accountId()) != null
                && db.one("dirStale", u.tenant(), u.actor(), System.currentTimeMillis()) == null;
    }

    void audit(
            Actor u,
            String action,
            String result,
            String target,
            String request,
            String proof,
            Long before,
            Long after) {
        String kind = action.startsWith("job.") ? "job" : "knowledge";
        db.update(
                "audit",
                u.tenant(),
                id(),
                u.team(),
                u.actor(),
                request,
                action,
                kind,
                target,
                before,
                after,
                result,
                proof,
                System.currentTimeMillis());
    }
}
