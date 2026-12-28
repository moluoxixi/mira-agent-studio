package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Map;
import java.util.function.Supplier;

/** Identity and application barriers share delivery order, never their individual revision numbers. */
final class Db03Authority {
    private final Database db;
    private final Db03Access access;

    Db03Authority(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    Object receive(Db03Delivery.Proof proof, JsonNode input) {
        Fields.shape(input, "contractVersion", "requestId", "eventId", "idempotencyKey", "type",
                "scope", "tenantId", "authorityEpoch", "appId", "subject", "occurredAt", "revision",
                "sequence", "payload", "payloadHash");
        String tenant = proof.tenant();
        String eventId = Fields.id(input, "eventId");
        Fields.id(input, "requestId");
        var subject = input.path("subject");
        Fields.shape(subject, "issuer", "id");
        if (!"iam/2".equals(Fields.string(input, "contractVersion"))
                || !proof.source().equals(Fields.string(subject, "issuer"))
                || !proof.audience().equals(Fields.id(input, "appId"))
                || !eventId.equals(Fields.id(input, "idempotencyKey"))
                || proof.epoch() != Fields.positive(input, "authorityEpoch")
                || !tenant.equals(Fields.id(input, "tenantId"))
                || !input.path("payload").isObject()
                || !Secrets.digest(input.path("payload")).equals(Fields.string(input, "payloadHash"))
                || Db03Delivery.time(input, "occurredAt") > System.currentTimeMillis() + 30_000)
            throw Failure.forbidden();
        String subjectId = DomainInput.text(subject, "id", 255);
        String scope = DomainInput.text(input, "scope", 96);
        boolean deny = "disable".equals(Fields.choice(input, "type", "disable", "recover"));
        long revision = Fields.positive(input, "revision");
        long sequence = Fields.positive(input, "sequence");
        String source = Secrets.hash("I5", proof.source(), proof.audience(), Long.toString(proof.epoch()));
        String digest = Secrets.digest(input);
        Supplier<Boolean> apply =
                () -> {
                    Db03Delivery.consume(db, "identity", proof);
                    var prior =
                            db.access.read(
                                    new AccessStore.IdentityPrevious(tenant, source, eventId));
                    if (prior != null && digest.equals(prior.digest())) return true;
                    if (!deny) db.requireRecovery();
                    var row =
                            db.access.read(
                                    new AccessStore.IdentitySubject(
                                            tenant, proof.source(), subjectId));
                    long next =
                            1
                                    + db.access
                                            .read(new AccessStore.IdentitySequence(tenant, source))
                                            .seq();
                    if (prior != null
                            || row == null
                            || sequence != next
                            || !java.util.Set.of("identity", "application", "enterprise")
                                    .contains(scope)) {
                        db.access.write(
                                new AccessStore.IdentityBlock(Math.max(next, sequence), tenant));
                        if (deny && row != null && prior == null && sequence > next)
                            restrict(tenant, row.member_id(), scope, true);
                        return false;
                    }
                    String member = row.member_id();
                    if (revision
                            <= db.access
                                    .read(
                                            new AccessStore.IdentityWatermark(
                                                    tenant, source, member, scope))
                                    .rev()) {
                        db.access.write(new AccessStore.IdentityBlock(sequence, tenant));
                        return false;
                    }
                    restrict(tenant, member, scope, deny);
                    db.access.write(
                            new AccessStore.IdentityDelivered(
                                    tenant, member, source, revision, eventId, digest, sequence,
                                    scope));
                    db.access.write(new AccessStore.IdentityAdvance(tenant, sequence));
                    access.audit(
                            tenant,
                            member,
                            "identity." + scope,
                            Secrets.hash(source, eventId),
                            digest,
                            Map.of("revision", revision, "denied", deny));
                    return true;
                };
        if (!(deny ? db.deny(apply) : db.transaction(apply))) throw DomainInput.conflict();
        return Map.of("eventId", eventId, "revision", revision, "status", "applied");
    }

    private void restrict(String tenant, String member, String scope, boolean deny) {
        long now = System.currentTimeMillis();
        if ("enterprise".equals(scope)) {
            db.access.write(new AccessStore.IdentityFrozen(deny ? 1 : 0, tenant));
            db.access.write(new AccessStore.IdentityExpire(now, tenant));
            return;
        }
        if (!"identity".equals(scope) && !"application".equals(scope)) return;
        db.access.write(new AccessStore.IdentityClose(now, tenant, member));
        if (deny && "identity".equals(scope)) {
            db.access.write(new AccessStore.IdentityOwnerLost(tenant, member));
            db.access.write(new AccessStore.IdentityDropMemberships(tenant, member));
        }
        DomainInput.changed(
                ("identity".equals(scope)
                        ? db.access.write(
                                new AccessStore.IdentityDenyAccount(deny ? 1 : 0, tenant, member))
                        : db.access.write(
                                new AccessStore.IdentityDenyApplication(
                                        deny ? 1 : 0, tenant, member))));
    }
}
