package io.mira.platform;

import static io.mira.platform.AuthorizationStore.*;
import static io.mira.platform.Fields.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.*;

final class AuthorityEvents {
    static Object receive(AuthorizationStore db, ObjectNode e, boolean iam) {
        String source = iam ? "authority:" + db.issuer : "gateway:" + db.gateway;
        String eventId = id(e, "eventId"), digest = hash(e.toString()), kind = id(e, "kind");
        long at = positive(e, "occurredAt");
        require(at <= now() + 5);
        return db.transaction(
                () -> {
                    var old =
                            db.row(
                                    "SELECT digest FROM authority_event WHERE source=? AND id=?",
                                    source,
                                    eventId);
                    if (old != null) {
                        claim(digest.equals(string(old, "digest")));
                        return Map.of("eventId", eventId);
                    }
                    if (iam) {
                        require(e.has("target"));
                        var message = e.deepCopy();
                        if (message.get("target").isNull()) message.put("target", db.client);
                        shape(
                                message,
                                "eventId",
                                "issuer",
                                "tenant",
                                "audience",
                                "sequence",
                                "revision",
                                "subject",
                                "target",
                                "kind",
                                "occurredAt");
                        require(
                                Set.of("disable", "enable", "recover", "logout", "revoke", "update")
                                        .contains(kind));
                        allow(
                                db.client.equals(id(message, "target"))
                                        && db.tenant.equals(id(e, "tenant"))
                                        && db.issuer.equals(string(e, "issuer"))
                                        && db.client.equals(id(e, "audience")));
                        long n =
                                db.row(
                                                "SELECT count(*) n FROM authority_event WHERE"
                                                    + " source=?",
                                                source)
                                        .path("n")
                                        .asLong();
                        claim(positive(e, "sequence") == n + 1);
                        db.run(
                                "UPDATE web_session SET revoked=? WHERE tenant=? AND revision=? AND"
                                    + " subject=? AND access_revision<? AND revoked IS NULL",
                                now(),
                                db.tenant,
                                db.revision,
                                id(e, "subject"),
                                positive(e, "revision"));
                    } else {
                        shape(
                                e,
                                "eventId",
                                "tenantRef",
                                "installationRef",
                                "sourceEpoch",
                                "originKey",
                                "operationId",
                                "operationRevision",
                                "kind",
                                "occurredAt",
                                "payloadHash");
                        require(
                                positive(e, "sourceEpoch") == 1
                                        && Set.of(
                                                        "pending",
                                                        "approved",
                                                        "rejected",
                                                        "cancelled",
                                                        "done",
                                                        "denied")
                                                .contains(kind));
                        String origin = id(e, "originKey"), operation = id(e, "operationId");
                        long rev = positive(e, "operationRevision");
                        allow(
                                db.tenant.equals(id(e, "tenantRef"))
                                        && db.client.equals(id(e, "installationRef"))
                                        && hash(text(
                                                        List.of(
                                                                eventId, db.tenant, db.client, 1,
                                                                origin, operation, rev, kind, at)))
                                                .equals(id(e, "payloadHash")));
                        if (db.row(
                                        """
                                        SELECT 1 FROM dispatch_permit p JOIN business_task t ON p.task=t.id
                                         WHERE t.tenant=? AND t.team=? AND t.id=? AND p.operation=? AND p.consumed IS NOT NULL
                                        """,
                                        db.tenant,
                                        db.team,
                                        origin,
                                        operation)
                                == null) throw Failure.invisible();
                        var last =
                                db.row(
                                        "SELECT revision FROM gateway_progress WHERE operation=?"
                                            + " ORDER BY revision DESC LIMIT 1",
                                        operation);
                        claim((last == null ? 1 : positive(last, "revision")) + 1 == rev);
                        db.run(
                                "INSERT INTO gateway_progress VALUES(?,?,?,?,?,?)",
                                operation,
                                origin,
                                rev,
                                kind,
                                eventId,
                                at);
                    }
                    db.run(
                            "INSERT INTO authority_event VALUES(?,?,?,?)",
                            source,
                            eventId,
                            digest,
                            now());
                    return Map.of("eventId", eventId);
                });
    }
}
