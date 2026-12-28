package io.mira.platform;

import io.mira.platform.protocol.Failure;

/** A payment mandate is not a login or a right to read the work. */
final class Db03Funding {
    private Db03Funding() {}

    static void approved(Database db, Db03Access access, ReleaseStore.GrantGetView basis) {
        String space = basis.sponsor_space();
        if (space == null) return;
        String tenant = basis.tenant_id();
        String who = basis.sponsor_member();
        if (who == null
                || basis.sponsor_revoked() != null
                || !access.eligible(tenant, who, "grants.sponsor")) throw Failure.forbidden();
        var member = db.release.read(new ReleaseStore.GrantMember(tenant, space, who));
        if (member == null
                || "member".equals(member.role())
                || member.identity_epoch() != basis.sponsor_identity()
                || member.membership_epoch() != basis.sponsor_epoch()) throw Failure.forbidden();
    }

    static Db03Actor payer(
            Database db,
            Db03Access access,
            Db03Actor consumer,
            ReleaseStore.GrantGetView basis,
            long now) {
        if (basis == null) return consumer;
        String tenant = consumer.tenant();
        var state = basis.state();
        boolean finishing =
                "stopped".equals(state)
                        && basis.finish_until() != null
                        && now < basis.finish_until();
        if (!consumer.matchesGrantTarget(basis)
                || !("active".equals(state) || finishing)
                || !"active".equals(basis.policy_state())
                || !"active".equals(basis.grant_state())
                || !"active".equals(basis.release_state())
                || !"approved".equals(basis.review_state())
                || now < basis.valid_from()
                || now >= basis.expires_ms()) throw Failure.forbidden();
        approved(db, access, basis);
        if (basis.sponsor_space() != null)
            return new Db03Actor(
                    tenant,
                    basis.sponsor_member(),
                    basis.sponsor_space(),
                    "",
                    basis.sponsor_identity(),
                    false);
        if ("source".equals(basis.payer()))
            return new Db03Actor(tenant, basis.publisher(), basis.source(), "", 0, false);
        return consumer;
    }
}
