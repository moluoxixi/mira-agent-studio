package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;

final class Db03GovernanceRecovery {
    private static final long DAY = 86_400_000L;
    private static final Map<String, Integer> DAYS = Map.of("chats", 90, "attachments", 30,
            "memories", 180, "knowledge", 365, "documents", 365, "samples", 90, "receipts", 730);
    private record Plan(String category, String digest, long revision, List<Database.Row> targets,
                        Map<String, Integer> skipped) {}
    private final Database db;
    private final Db03Access access;

    Db03GovernanceRecovery(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    Object handle(Db03Actor actor, String op, JsonNode in) {
        if ("recovery.status".equals(op)) return db.transaction(() -> {
            access.require(actor, op);
            if (in.isObject() && in.isEmpty()) return status(actor, 0, "");
            Fields.shape(in, "afterCreatedMs", "afterHoldId");
            return status(actor, Fields.positive(in, "afterCreatedMs"), Fields.id(in, "afterHoldId"));
        });
        return access.command(actor, op, op, in, receipt -> {
            if ("recovery.preview".equals(op) && !receipt.path("candidates").isEmpty())
                access.require(actor, "recovery.hold");
        }, () -> change(actor, op, in));
    }

    private Object status(Db03Actor actor, long afterCreatedMs, String afterHoldId) {
        String tenant = actor.tenant();
        var policies = new TreeMap<String, Object>();
        DAYS.forEach((key, value) -> policies.put(key, Map.of("category", key, "days", value,
                "automatic", false, "revision", 0)));
        for (var row : db.all("recovery.plans", tenant)) {
            var category = row.text("category");
            policies.put(category, Map.of("category", category, "days", row.number("days"),
                    "automatic", row.number("automatic") == 1, "revision", row.number("revision")));
        }
        var install = db.one("installation");
        boolean ready;
        try {
            db.requireRecovery();
            ready = true;
        } catch (Failure denied) {
            ready = false;
        }
        if (afterCreatedMs > 0 && db.one("recovery.holdCursor", tenant, afterCreatedMs, afterHoldId) == null)
            throw Failure.mismatch();
        var holds = db.all("recovery.holds", tenant, afterCreatedMs, afterHoldId);
        return Map.of("policies", policies.values(), "recoveryPoint", install.number("recovery_point"),
                "writerEpoch", install.number("writer_epoch"), "ready", ready,
                "journal", access.config().environment().containsKey("MIRA_DB03_JOURNAL_KEY"),
                "holds", holds.stream().limit(100).map(Database.Row::fields).toList(), "more", holds.size() > 100);
    }

    private static String category(JsonNode in) {
        String name = Fields.id(in, "category");
        if (!DAYS.containsKey(name)) throw Failure.invalid();
        return name;
    }

    private Object change(Db03Actor actor, String op, JsonNode input) {
        String tenant = actor.tenant();
        long now = System.currentTimeMillis();
        switch (op) {
            case "recovery.policy" -> {
                Fields.shape(input, "requestId", "category", "expectedRevision", "days", "automatic");
                String category = category(input);
                long days = Fields.positive(input, "days");
                if (days > 3650) throw Failure.invalid();
                boolean automatic = Fields.bool(input, "automatic");
                if (automatic) access.require(actor, "recovery.cleanup");
                long revision = DomainInput.expected(input);
                var current = db.one("recovery.policy", tenant, category);
                if (revision != (current == null ? 0 : current.number("revision"))) throw conflict();
                changed(db.update("recovery.set", tenant, category, days, automatic ? 1 : 0, now, now + DAY,
                        actor.actor(), revision));
                return Map.of("category", category, "revision", revision + 1, "nextCheck", now + DAY);
            }
            case "recovery.hold" -> {
                Fields.shape(input, "requestId", "category", "objectId", "reason");
                String id = Database.id();
                String category = category(input);
                String object = Fields.id(input, "objectId");
                if (objects(tenant, category, now).stream().noneMatch(row -> object.equals(row.text("object_id"))))
                    throw Failure.invisible();
                String reason = DomainInput.choice(input, "reason", "dispute", "billing", "investigation", "legal");
                changed(db.update("recovery.hold", tenant, id, category, object, actor.actor(), reason, now));
                return Map.of("holdId", id, "revision", 1);
            }
            case "recovery.release" -> {
                Fields.shape(input, "requestId", "holdId", "expectedRevision");
                long revision = Fields.positive(input, "expectedRevision");
                changed(db.update("recovery.release", now, actor.actor(), tenant, Fields.id(input, "holdId"), revision));
                return Map.of("released", true, "revision", revision + 1);
            }
            case "recovery.preview" -> {
                Fields.shape(input, "requestId", "category");
                String category = category(input);
                var plan = plan(tenant, category, now);
                String id = save(tenant, actor.actor(), category, plan, now);
                var candidates = access.permissions(actor).contains("recovery.hold")
                        ? plan.targets().stream().limit(50).map(row -> Map.of("objectId", row.text("object_id"))).toList()
                        : List.of();
                return Map.of("previewId", id, "digest", plan.digest(), "eligible", plan.targets().size(),
                        "skipped", plan.skipped().values().stream().mapToInt(Integer::intValue).sum(),
                        "candidates", candidates, "reasons", plan.skipped(), "expiresAt", now + 600_000);
            }
            case "recovery.cleanup" -> {
                Fields.shape(input, "requestId", "previewId", "digest");
                String id = Fields.id(input, "previewId");
                var preview = found(db.one("recovery.plan", tenant, id, actor.actor()));
                if (preview.fields().get("completed_ms") != null || preview.number("expires_ms") <= now
                        || !Fields.string(input, "digest").equals(preview.text("digest"))) throw conflict();
                var plan = plan(tenant, preview.text("category"), now);
                if (!plan.digest().equals(preview.text("digest"))) throw conflict();
                return cleanup(tenant, id, plan, now);
            }
            default -> throw Failure.invisible();
        }
    }

    private List<Database.Row> objects(String tenant, String category, long cutoff) {
        var installed = access.config().capabilities();
        return switch (category) {
            case "attachments" -> db.all(installed.contains("intake") ? "recovery.intakeFiles" : "recovery.files",
                    tenant, cutoff);
            case "chats", "samples" -> db.all("recovery.evidence", tenant, category, cutoff);
            case "memories" -> installed.contains("staff")
                    ? db.all("recovery.memory", tenant, category, cutoff) : List.of();
            case "documents", "receipts" -> installed.contains("enterprise")
                    ? db.all("recovery.documents", tenant, category, cutoff) : List.of();
            case "knowledge" -> installed.contains("knowledge")
                    ? db.all("recovery.knowledge", tenant, category, cutoff) : List.of();
            default -> throw Failure.invalid();
        };
    }

    private Plan plan(String tenant, String category, long now) {
        var current = db.one("recovery.policy", tenant, category);
        long revision = current == null ? 0 : current.number("revision");
        long days = current == null ? DAYS.get(category) : current.number("days");
        boolean pending = db.one("recovery.uncertain", tenant, now).number("pending") == 1;
        var targets = new ArrayList<Database.Row>();
        var skipped = new HashMap<String, Integer>();
        var decisions = new ArrayList<String>();
        for (var row : objects(tenant, category, now - days * DAY)) {
            String id = row.text("object_id");
            var holds = db.all("recovery.retained", tenant, category, id).stream()
                    .map(hold -> hold.text("hold_id")).toList();
            String reason = !holds.isEmpty() ? "hold" : pending ? "pending" : row.number("shared") == 1 ? "shared"
                    : row.number("bound") == 1 ? "evidence" : "remove";
            if (reason.equals("remove")) targets.add(row);
            else skipped.merge(reason, 1, Integer::sum);
            decisions.add(Secrets.hash(id, row.text("content_id"), row.text("digest"),
                    Long.toString(row.number("created_ms")), reason,
                    String.join(",", holds)));
        }
        String digest = Secrets.hash(tenant, category, Long.toString(revision), Secrets.hash(Json.bytes(decisions)));
        return new Plan(category, digest, revision, targets, skipped);
    }

    private String save(String tenant, String operator, String category, Plan plan, long now) {
        String id = Database.id();
        changed(db.update("recovery.work", tenant, id, category, operator, plan.revision(), plan.digest(), now, now + 600_000));
        return id;
    }

    private Map<String, Object> cleanup(String tenant, String id, Plan plan, long now) {
        db.requireRecovery();
        for (var target : plan.targets()) {
            String key = target.text("object_id");
            String content = target.text("content_id");
            if (plan.category().equals("attachments")) {
                access.load(tenant, "file", content);
                changed(db.update("recovery.unbind", tenant, key, content, target.text("digest"), tenant, key));
                changed(db.update("recovery.erase", tenant, content));
            } else {
                String purpose = target.text("purpose");
                access.load(tenant, purpose, content);
                changed(db.update("recovery.eraseUnlinked", tenant, content, purpose, target.text("digest")));
            }
            changed(db.update("recovery.gc", tenant, key, plan.category(), id, target.text("digest"), now));
        }
        changed(db.update("recovery.complete", now, plan.targets().size(), tenant, id, now));
        return Map.of("workId", id, "removed", plan.targets().size(), "externalCopiesVerified", false);
    }

    void tick() {
        for (var tenant : access.config().tenants()) {
            String id = Fields.id(tenant, "tenant");
            db.transaction(() -> {
                long now = System.currentTimeMillis();
                for (var rule : db.all("recovery.due", id, now)) {
                    String operator = rule.text("operator");
                    if (!access.eligible(id, operator, "recovery.cleanup")
                            || !access.eligible(id, operator, "recovery.policy")) continue;
                    String category = rule.text("category");
                    var plan = plan(id, category, now);
                    String work = save(id, operator, category, plan, now);
                    var result = cleanup(id, work, plan, now);
                    access.audit(id, operator, "recovery.scheduled", work, plan.digest(), result);
                    changed(db.update("recovery.delay", now + DAY, id, category, plan.revision(), now));
                }
                return null;
            });
        }
    }
}
