package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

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
        return db.transaction(() -> {
            access.require(actor, operation);
            String tenant = actor.tenant();
            if (operation.equals("spaces.candidates")) {
                DomainInput.only(input, "after");
                String after = input.has("after") ? Fields.id(input, "after") : "";
                var options = db.all("access.candidates", tenant, after);
                var result = DomainInput.object();
                var items = result.putArray("items");
                for (var candidate : options.stream().limit(100).toList()) {
                    String member = candidate.text("actor");
                    if (access.knownHuman(tenant, member)) items.addObject().put("actor", member);
                }
                if (options.size() > 100) result.put("next", options.get(99).text("actor"));
                return result;
            }
            if (operation.equals("audit.list")) {
                var records = new ArrayList<Map<String, Object>>();
                java.util.function.Function<Database.Row, String> trace = row -> Secrets.hash(tenant, row.text("actor"),
                        row.text("action"), row.text("request_id"), row.text("digest"));
                for (var row : access.history("access.auditList", tenant, input, trace)) {
                    records.add(Map.of("occurredMs", row.number("occurred_ms"), "action", row.text("action"),
                            "actor", row.text("actor"), "traceId", trace.apply(row)));
                }
                return Map.of("items", records);
            }
            Fields.shape(input);
            var binding = db.one("identity.binding", tenant);
            var settings = db.one("space.settings", tenant);
            boolean events = false;
            boolean push = false;
            for (var config : access.config().tenants()) {
                if (tenant.equals(config.path("tenant").asText())) {
                    events = config.has("identityEvents");
                    push = config.has("spaceEvents");
                }
            }
            return Map.of("tenant", tenant, "source", binding != null ? "enterprise"
                            : access.rehearsal() ? "rehearsal" : "unconfigured",
                    "authorityEpoch", binding == null ? 0 : binding.number("epoch"), "events", events,
                    "directory", push, "gap", settings.number("identity_gap"),
                    "frozen", settings.number("identity_frozen") == 1);
        });
    }
}
