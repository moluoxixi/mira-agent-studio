package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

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
                || !Db03Access.digest(input.path("payload")).equals(Fields.string(input, "payloadHash"))
                || Db03Delivery.time(input, "occurredAt") > System.currentTimeMillis() + 30_000)
            throw Failure.forbidden();
        String subjectId = DomainInput.text(subject, "id", 255);
        String scope = DomainInput.text(input, "scope", 96);
        boolean deny = DomainInput.choice(input, "type", "disable", "recover").equals("disable");
        long revision = Fields.positive(input, "revision");
        long sequence = Fields.positive(input, "sequence");
        String source = Secrets.hash("I5", proof.source(), proof.audience(), Long.toString(proof.epoch()));
        String digest = Db03Access.digest(input);
        Supplier<Boolean> apply = () -> {
            Db03Delivery.consume(db, "identity", proof);
            var prior = db.one("identity.previous", tenant, source, eventId);
            if (prior != null && digest.equals(prior.text("digest"))) return true;
            if (!deny) db.requireRecovery();
            var row = db.one("identity.subject", tenant, proof.source(), subjectId);
            long next = 1 + db.one("identity.sequence", tenant, source).number("seq");
            if (prior != null || row == null || sequence != next
                    || !java.util.Set.of("identity", "application", "enterprise").contains(scope)) {
                db.update("identity.block", Math.max(next, sequence), tenant);
                if (deny && row != null && prior == null && sequence > next)
                    restrict(tenant, row.text("member_id"), scope, true);
                return false;
            }
            String member = row.text("member_id");
            if (revision <= db.one("identity.watermark", tenant, source, member, scope).number("rev")) {
                db.update("identity.block", sequence, tenant);
                return false;
            }
            restrict(tenant, member, scope, deny);
            db.update("identity.delivered", tenant, member, source, revision, eventId, digest, sequence, scope);
            db.update("identity.advance", tenant, sequence);
            access.audit(tenant, member, "identity." + scope, Secrets.hash(source, eventId), digest,
                    Map.of("revision", revision, "denied", deny));
            return true;
        };
        if (!(deny ? db.deny(apply) : db.transaction(apply))) throw DomainInput.conflict();
        return Map.of("eventId", eventId, "revision", revision, "status", "applied");
    }

    private void restrict(String tenant, String member, String scope, boolean deny) {
        long now = System.currentTimeMillis();
        if ("enterprise".equals(scope)) {
            db.update("identity.frozen", deny ? 1 : 0, tenant);
            db.update("identity.expire", now, tenant);
            return;
        }
        if (!"identity".equals(scope) && !"application".equals(scope)) return;
        db.update("identity.close", now, tenant, member);
        if (deny && "identity".equals(scope)) {
            db.update("identity.ownerLost", tenant, tenant, member);
            db.update("identity.dropMemberships", tenant, member);
        }
        DomainInput.changed(db.update("identity".equals(scope)
                ? "identity.denyAccount" : "identity.denyApplication", deny ? 1 : 0, deny ? 1 : 0,
                tenant, member));
    }
}
