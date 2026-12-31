package io.mira.platform.release;

import io.mira.platform.access.Access;
import io.mira.platform.budget.BillingSources;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;

public final class Funding implements BillingSources.Grants {
    private final ReleaseStore releaseStore;

    public Funding(BoundStatements db) {
        this.releaseStore = new ReleaseStore(db);
    }

    static void approved(ReleaseStore grants, Access access, Projections.GrantGetView basis) {
        String space = basis.sponsor_space();
        if (space == null) return;
        String tenant = basis.tenant_id();
        String who = basis.sponsor_member();
        if (who == null
                || basis.sponsor_revoked() != null
                || !access.eligible(tenant, who, "grants.sponsor")) throw Failure.forbidden();
        var member = grants.read(new ReleaseStore.GrantMember(tenant, space, who));
        if (member == null
                || "member".equals(member.role())
                || member.identity_epoch() != basis.sponsor_identity()
                || member.membership_epoch() != basis.sponsor_epoch()) throw Failure.forbidden();
    }

    @Override
    public Actor payer(Access access, Actor consumer, Projections.GrantGetView basis, long now) {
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
        approved(releaseStore, access, basis);
        if (basis.sponsor_space() != null)
            return new Actor(
                    tenant,
                    basis.sponsor_member(),
                    basis.sponsor_space(),
                    "",
                    basis.sponsor_identity(),
                    false);
        if ("source".equals(basis.payer()))
            return new Actor(tenant, basis.publisher(), basis.source(), "", 0, false);
        return consumer;
    }

    @Override
    public Projections.GrantGetView basis(String tenant, String id) {
        return releaseStore.read(new ReleaseStore.GrantGet(tenant, id));
    }

    @Override
    public void pin(Actor producer, String origin, Projections.GrantGetView basis) {
        DomainInput.changed(
                releaseStore.write(
                        new ReleaseStore.GrantFund(
                                producer.tenant(),
                                origin,
                                basis.basis_id(),
                                basis.revision(),
                                producer.space())));
    }

    @Override
    public Projections.GrantFundingView funding(String tenant, String origin) {
        return releaseStore.read(new ReleaseStore.GrantFunding(tenant, origin));
    }
}
