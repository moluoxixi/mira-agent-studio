package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.model.ModelTarget;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class Db03Connections {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "connections", Set.of("register", "rotate", "grant", "revoke", "list", "disable", "impact"));

    record Grant(ModelTarget target, long revision) {}

    private record Installed(String tenant, String ref) {}
    private final Map<Installed, ModelTarget> targets = new HashMap<>();
    private final Database db;
    private final Db03Access access;

    Db03Connections(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
        for (var tenant : access.config().tenants()) {
            var configured = tenant.path("targets");
            if (!configured.isMissingNode() && !configured.isArray()) throw Failure.invalid();
            for (var item : configured) {
                Fields.shape(item, "ref", "kind", "url", "keyEnv", "timeoutMs", "unitE8");
                String kind = choice(item, "kind", "local", "openai", "ragflow", "dify", "fastgpt", "a2a");
                String token = access.config().environment().get(Fields.envName(item, "keyEnv"));
                if (!Fields.token(token) || token.length() > 8192) throw Failure.invalid();
                var target = new ModelTarget(kind, ModelTarget.endpoint(Fields.string(item, "url"), access.rehearsal()),
                        token, Math.toIntExact(Fields.positive(item, "timeoutMs")),
                        item.path("unitE8").isIntegralNumber() && item.path("unitE8").bigIntegerValue().signum() == 0
                                ? 0 : Fields.positive(item, "unitE8"));
                var key = new Installed(Fields.id(tenant, "tenant"), Fields.id(item, "ref"));
                if (targets.putIfAbsent(key, target) != null) throw Failure.invalid();
            }
        }
    }

    private ModelTarget installed(String tenant, String ref) {
        var value = targets.get(new Installed(tenant, ref));
        if (value == null) throw new Failure(409, "CONNECTION_UNAVAILABLE");
        return value;
    }

    private static String fingerprint(ModelTarget value) {
        return Secrets.hash(value.kind(), value.baseUrl(), value.token(), Integer.toString(value.timeoutMs()),
                Long.toString(value.unitE8()));
    }

    ModelTarget version(Db03Actor a, String id, long version) {
        var row = found(db.model.read(new ModelStore.ConnVersion(a.tenant(), id, version)));
        var target = installed(a.tenant(), row.target_ref());
        if (!"active".equals(row.state()) || !row.fingerprint().equals(fingerprint(target)))
            throw new Failure(409, "CONNECTION_UNAVAILABLE");
        return target;
    }

    Grant grant(Db03Actor actor, String id, long version, String source, String purpose, String agent) {
        var target = version(actor, id, version);
        return new Grant(target, grantRevision(actor, id, version, source, purpose, agent));
    }

    long grantRevision(Db03Actor actor, String id, long version, String source, String purpose, String agent) {
        var grant =
                db.model.read(
                        new ModelStore.ConnGrant(
                                actor.tenant(), id, version, source, purpose, agent));
        if (grant == null && !agent.isEmpty())
            grant =
                    db.model.read(
                            new ModelStore.ConnGrant(
                                    actor.tenant(), id, version, source, purpose, ""));
        if (grant == null
                || !"active".equals(grant.state())
                || System.currentTimeMillis() >= grant.expires_ms()) throw Failure.forbidden();
        return grant.revision();
    }

    Object handle(Db03Actor a, String action, JsonNode in) {
        if (action.equals("connections.list") || action.equals("connections.impact"))
            return db.transaction(
                    () -> {
                        access.require(a, action);
                        if (action.equals("connections.impact")) {
                            Fields.shape(in, "id");
                            return Map.of("items", impact(a, Fields.id(in, "id")));
                        }
                        Fields.shape(in);
                        var available = new ArrayList<Map<String, String>>();
                        if (access.permissions(a).contains("connections.register")
                                || access.permissions(a).contains("connections.rotate"))
                            targets.forEach(
                                    (key, value) -> {
                                        if (key.tenant().equals(a.tenant()))
                                            available.add(
                                                    Map.of("ref", key.ref(), "kind", value.kind()));
                                    });
                        return Map.of(
                                "items",
                                db.model.list(new ModelStore.ConnList(a.tenant())),
                                "grants",
                                db.model.list(new ModelStore.ConnGrants(a.tenant())),
                                "targets",
                                available);
                    });
        return access.command(
                a,
                action,
                in,
                () -> {
                    String id = Fields.id(in, "id");
                    if (action.equals("connections.grant") || action.equals("connections.revoke"))
                        return changeGrant(a, in, id, action.endsWith("revoke"));
                    var current = db.model.read(new ModelStore.ConnHead(a.tenant(), id));
                    long next = revision(in, current == null ? 0 : current.revision());
                    boolean disabled = action.equals("connections.disable");
                    if (disabled) write(in, "id");
                    else write(in, "id", "ref");
                    if (action.equals("connections.register")) {
                        if (current != null) throw conflict();
                        changed(db.model.write(new ModelStore.ConnStart(a.tenant(), id)));
                    } else {
                        changed(
                                db.model.write(
                                        new ModelStore.ConnChange(
                                                disabled ? "disabled" : "active",
                                                a.tenant(),
                                                id,
                                                next - 1)));
                    }
                    if (disabled) db.model.write(new ModelStore.ConnClear(a.tenant(), id));
                    else {
                        String ref = Fields.id(in, "ref");
                        var target = installed(a.tenant(), ref);
                        changed(
                                db.model.write(
                                        new ModelStore.ConnSave(
                                                a.tenant(),
                                                id,
                                                next,
                                                target.kind(),
                                                ref,
                                                fingerprint(target),
                                                System.currentTimeMillis())));
                    }
                    return Map.of("id", id, "revision", next, "affected", impact(a, id));
                });
    }

    private List<ModelStore.ConnImpactView> impact(Db03Actor a, String id) {
        return db.model.list(new ModelStore.ConnImpact(a.tenant(), id));
    }

    private Object changeGrant(Db03Actor a, JsonNode in, String id, boolean revoke) {
        write(in, "id", "version", "purpose", "agentId", "target", "expiresMs");
        String purpose =
                choice(
                        in,
                        "purpose",
                        "probe",
                        "knowledge",
                        "trial",
                        "chat",
                        "quality",
                        "edit",
                        "creation",
                        "a2a");
        String agent = in.has("agentId") ? Fields.id(in, "agentId") : "";
        String target = Fields.id(in, "target");
        long version = Fields.positive(in, "version");
        access.member(a, target);
        var old =
                db.model.read(
                        new ModelStore.ConnGrant(a.tenant(), id, version, target, purpose, agent));
        long next = revision(in, old == null ? 0 : old.revision());
        if (revoke && (old == null || !"active".equals(old.state()))) throw conflict();
        if (!revoke && version(a, id, version).kind().equals("a2a") != purpose.equals("a2a"))
            throw Failure.invalid();
        long expires = revoke ? old.expires_ms() : Fields.positive(in, "expiresMs");
        if (!revoke && expires <= System.currentTimeMillis()) throw Failure.invalid();
        changed(
                db.model.write(
                        new ModelStore.ConnIssue(
                                a.tenant(),
                                id,
                                version,
                                target,
                                purpose,
                                agent,
                                next,
                                revoke ? "revoked" : "active",
                                expires)));
        return Map.of("id", id, "revision", next, "state", revoke ? "revoked" : "active");
    }
}
