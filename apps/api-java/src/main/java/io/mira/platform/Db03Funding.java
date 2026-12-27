package io.mira.platform;

import io.mira.platform.Database.Row;
import java.util.Objects;

/** A payment mandate is not a login or a right to read the work. */
final class Db03Funding {
    private Db03Funding() {}

    static void approved(Database db, Db03Access access, Row basis) {
        String space = basis.text("sponsor_space");
        if (space == null) return;
        String tenant = basis.text("tenant_id"), who = basis.text("sponsor_member");
        if (who == null || basis.fields().get("sponsor_revoked") != null
                || !access.eligible(tenant, who, "grants.sponsor")) throw Failure.forbidden();
        var member = db.one("grant.member", tenant, space, who);
        if (member == null || "member".equals(member.text("role"))
                || member.number("identity_epoch") != basis.number("sponsor_identity")
                || member.number("membership_epoch") != basis.number("sponsor_epoch")) throw Failure.forbidden();
    }

    static Db03Actor payer(Database db, Db03Access access, Db03Actor consumer, Row basis, long now) {
        if (basis == null) return consumer;
        String tenant = consumer.tenant();
        var state = basis.text("state");
        boolean finishing = "stopped".equals(state) && basis.fields().get("finish_until") != null
                && now < basis.number("finish_until");
        if (!Objects.equals(basis.text("target_id"), Db03Bindings.direct(basis) ? consumer.actor() : consumer.space())
                || !("active".equals(state) || finishing) || !"active".equals(basis.text("policy_state"))
                || !"active".equals(basis.text("grant_state")) || !"active".equals(basis.text("release_state"))
                || !"approved".equals(basis.text("review_state")) || now < basis.number("valid_from")
                || now >= basis.number("expires_ms")) throw Failure.forbidden();
        approved(db, access, basis);
        if (basis.text("sponsor_space") != null)
            return new Db03Actor(tenant, basis.text("sponsor_member"), basis.text("sponsor_space"), "",
                    basis.number("sponsor_identity"), false);
        if ("source".equals(basis.text("payer")))
            return new Db03Actor(tenant, basis.text("publisher"), basis.text("source"), "", 0, false);
        return consumer;
    }
}
