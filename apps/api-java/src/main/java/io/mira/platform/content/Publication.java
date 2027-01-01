package io.mira.platform.content;

import static io.mira.platform.protocol.DomainInput.changed;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;

public final class Publication {
    private final ContentStore contentStore;

    public Publication(BoundStatements db) {
        this.contentStore = new ContentStore(db);
    }

    public void requireActiveSpace(String tenantId, String spaceId) {
        DomainInput.found(contentStore.read(new ContentStore.CatalogActive(tenantId, spaceId)));
    }

    public void submit(
            Actor a, String review, String kind, String target, String digest, long now) {
        changed(
                contentStore.write(
                        new ContentStore.ReviewStart(
                                a.tenant(),
                                review,
                                a.space(),
                                kind,
                                target,
                                digest,
                                a.actor(),
                                now)));
    }

    public void decide(
            Actor a, String review, String kind, String digest, String decision, long now) {
        changed(
                contentStore.write(
                        new ContentStore.ReviewDecide(
                                decision,
                                a.actor(),
                                now,
                                a.tenant(),
                                a.space(),
                                review,
                                kind,
                                digest,
                                a.actor())));
    }

    public void propose(
            Actor a,
            String policy,
            String grant,
            String kind,
            String resource,
            String action,
            String targetKind,
            String target,
            long now,
            long expires) {
        changed(
                contentStore.write(
                        new ContentStore.PolicyStart(
                                a.tenant(), policy, kind, resource, action, "pending")));
        changed(
                contentStore.write(
                        new ContentStore.PolicyGrant(
                                a.tenant(),
                                grant,
                                policy,
                                targetKind,
                                target,
                                "pending",
                                now,
                                expires)));
    }

    public void transition(
            Actor a,
            String policy,
            long policyRevision,
            String grant,
            long grantRevision,
            String prior,
            String state) {
        changed(
                contentStore.write(
                        new ContentStore.PolicyChange(
                                state, a.tenant(), policy, policyRevision, prior)));
        changed(
                contentStore.write(
                        new ContentStore.PolicyChangeGrant(
                                state, a.tenant(), grant, grantRevision, prior)));
    }
}
