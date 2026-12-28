package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.Map;
import java.util.Set;

final class Db03Administration {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "audit", Set.of("list"), "integration", Set.of("status"), "spaces", Set.of("candidates"));
    private final Database db;
    private final Db03Access access;

    Db03Administration(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        return db.transaction(
                () -> {
                    access.require(actor, operation);
                    String tenant = actor.tenant();
                    if ("spaces.candidates".equals(operation)) {
                        Fields.only(input, "after");
                        String after = input.has("after") ? Fields.id(input, "after") : "";
                        var options =
                                db.access.list(new AccessStore.AccessCandidates(tenant, after));
                        var result = DomainInput.object();
                        var items = result.putArray("items");
                        for (var candidate : options.stream().limit(100).toList()) {
                            String member = candidate.actor();
                            if (access.knownHuman(tenant, member))
                                items.addObject().put("actor", member);
                        }
                        if (options.size() > 100) result.put("next", options.get(99).actor());
                        return result;
                    }
                    if ("audit.list".equals(operation)) {
                        var records = new ArrayList<Map<String, Object>>();
                        java.util.function.Function<AccessStore.AccessAuditListView, String> trace =
                                row ->
                                        Secrets.hash(
                                                tenant,
                                                row.actor(),
                                                row.action(),
                                                row.request_id(),
                                                row.digest());
                        for (var row :
                                access.history(
                                        input,
                                        before ->
                                                db.access.list(
                                                        new AccessStore.AccessAuditList(
                                                                tenant, before)),
                                        before ->
                                                db.access.list(
                                                        new AccessStore.AccessAuditListAt(
                                                                tenant, before)),
                                        trace)) {
                            records.add(
                                    Map.of(
                                            "occurredMs",
                                            row.occurred_ms(),
                                            "action",
                                            row.action(),
                                            "actor",
                                            row.actor(),
                                            "traceId",
                                            trace.apply(row)));
                        }
                        return Map.of("items", records);
                    }
                    Fields.shape(input);
                    var binding = db.access.read(new AccessStore.IdentityBinding(tenant));
                    var settings = db.access.read(new AccessStore.SpaceSettings(tenant));
                    boolean events = false;
                    boolean push = false;
                    for (var config : access.config().tenants()) {
                        if (tenant.equals(config.path("tenant").asText())) {
                            events = config.has("identityEvents");
                            push = config.has("spaceEvents");
                        }
                    }
                    return Map.of(
                            "tenant",
                            tenant,
                            "source",
                            binding != null
                                    ? "enterprise"
                                    : access.rehearsal() ? "rehearsal" : "unconfigured",
                            "authorityEpoch",
                            binding == null ? 0 : binding.epoch(),
                            "events",
                            events,
                            "directory",
                            push,
                            "gap",
                            settings.identity_gap(),
                            "frozen",
                            settings.identity_frozen() == 1);
                });
    }
}
