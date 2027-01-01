package io.mira.platform.governance;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

final class GovernanceRecovery {
    private final RecoverySources inputs;
    private final GovernanceStore governanceStore;
    private static final long DAY = 86_400_000L;
    private static final Map<String, Integer> DAYS = Map.of("chats", 90, "attachments", 30,
            "memories", 180, "knowledge", 365, "documents", 365, "samples", 90, "receipts", 730);

    private record Plan(
            String category,
            String digest,
            long revision,
            List<Projections.RecoveryTarget> targets,
            Map<String, Integer> skipped) {}

    private final Database db;
    private final Access access;

    GovernanceRecovery(Database db, Access access, RecoverySources inputs) {
        this.inputs = inputs;
        this.db = db;
        this.governanceStore = new GovernanceStore(this.db);
        this.access = access;
    }

    Object handle(Actor actor, String op, JsonNode in) {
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

    private Object status(Actor actor, long afterCreatedMs, String afterHoldId) {
        String tenant = actor.tenant();
        var policies = new TreeMap<String, Object>();
        DAYS.forEach((key, value) -> policies.put(key, Map.of("category", key, "days", value,
                "automatic", false, "revision", 0)));
        for (var row : governanceStore.list(new GovernanceStore.RecoveryPlans(tenant))) {
            var category = row.category();
            policies.put(
                    category,
                    Map.of(
                            "category",
                            category,
                            "days",
                            row.days(),
                            "automatic",
                            row.automatic() == 1,
                            "revision",
                            row.revision()));
        }
        var install = db.checkpoint();
        boolean ready;
        try {
            db.requireRecovery();
            ready = true;
        } catch (Failure denied) {
            ready = false;
        }
        if (afterCreatedMs > 0
                && governanceStore.read(
                                new GovernanceStore.RecoveryHoldCursor(
                                        tenant, afterCreatedMs, afterHoldId))
                        == null) throw Failure.mismatch();
        var holds =
                governanceStore.list(
                        new GovernanceStore.RecoveryHolds(tenant, afterCreatedMs, afterHoldId));
        return Map.of(
                "policies",
                policies.values(),
                "recoveryPoint",
                install.recoveryPoint(),
                "writerEpoch",
                install.writerEpoch(),
                "ready",
                ready,
                "journal",
                access.config().environment().containsKey("MIRA_DB03_JOURNAL_KEY"),
                "holds",
                holds.stream().limit(100).toList(),
                "more",
                holds.size() > 100);
    }

    private static String category(JsonNode in) {
        String name = Fields.id(in, "category");
        if (!DAYS.containsKey(name)) throw Failure.invalid();
        return name;
    }

    private Object change(Actor actor, String op, JsonNode input) {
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
                long revision = Fields.expected(input);
                var current =
                        governanceStore.read(new GovernanceStore.RecoveryPolicy(tenant, category));
                if (revision != (current == null ? 0 : current.revision())) throw conflict();
                changed(
                        governanceStore.write(
                                new GovernanceStore.RecoverySet(
                                        tenant,
                                        category,
                                        days,
                                        automatic ? 1 : 0,
                                        now,
                                        now + DAY,
                                        actor.actor(),
                                        revision)));
                return Map.of("category", category, "revision", revision + 1, "nextCheck", now + DAY);
            }
            case "recovery.hold" -> {
                Fields.shape(input, "requestId", "category", "objectId", "reason");
                String id = Database.id();
                String category = category(input);
                String object = Fields.id(input, "objectId");
                if (objects(tenant, category, now).stream()
                        .noneMatch(row -> object.equals(row.object_id())))
                    throw Failure.invisible();
                String reason = Fields.choice(input, "reason", "dispute", "billing", "investigation", "legal");
                changed(
                        governanceStore.write(
                                new GovernanceStore.RecoveryHold(
                                        tenant, id, category, object, actor.actor(), reason, now)));
                return Map.of("holdId", id, "revision", 1);
            }
            case "recovery.release" -> {
                Fields.shape(input, "requestId", "holdId", "expectedRevision");
                long revision = Fields.positive(input, "expectedRevision");
                changed(
                        governanceStore.write(
                                new GovernanceStore.RecoveryRelease(
                                        now,
                                        actor.actor(),
                                        tenant,
                                        Fields.id(input, "holdId"),
                                        revision)));
                return Map.of("released", true, "revision", revision + 1);
            }
            case "recovery.preview" -> {
                Fields.shape(input, "requestId", "category");
                String category = category(input);
                var plan = plan(tenant, category, now);
                String id = save(tenant, actor.actor(), category, plan, now);
                var candidates =
                        access.permissions(actor).contains("recovery.hold")
                                ? plan.targets().stream()
                                        .limit(50)
                                        .map(row -> Map.of("objectId", row.object_id()))
                                        .toList()
                                : List.of();
                return Map.of("previewId", id, "digest", plan.digest(), "eligible", plan.targets().size(),
                        "skipped", plan.skipped().values().stream().mapToInt(Integer::intValue).sum(),
                        "candidates", candidates, "reasons", plan.skipped(), "expiresAt", now + 600_000);
            }
            case "recovery.cleanup" -> {
                Fields.shape(input, "requestId", "previewId", "digest");
                String id = Fields.id(input, "previewId");
                var preview =
                        found(
                                governanceStore.read(
                                        new GovernanceStore.RecoveryPlan(
                                                tenant, id, actor.actor())));
                if (preview.completed_ms() != null
                        || preview.expires_ms() <= now
                        || !Fields.string(input, "digest").equals(preview.digest()))
                    throw conflict();
                var plan = plan(tenant, preview.category(), now);
                if (!plan.digest().equals(preview.digest())) throw conflict();
                return cleanup(tenant, id, plan, now);
            }
            default -> throw Failure.invisible();
        }
    }

    private List<? extends Projections.RecoveryTarget> objects(
            String tenant, String category, long cutoff) {
        var installed = access.config().capabilities();
        return switch (category) {
            case "attachments" ->
                    (installed.contains("intake")
                            ? inputs.intake().files(tenant, cutoff)
                            : governanceStore.list(
                                    new GovernanceStore.RecoveryFiles(tenant, cutoff)));
            case "chats", "samples" ->
                    governanceStore.list(
                            new GovernanceStore.RecoveryEvidence(tenant, category, cutoff));
            case "memories" ->
                    installed.contains("staff")
                            ? inputs.staff().memory(tenant, category, cutoff)
                            : List.of();
            case "documents", "receipts" ->
                    installed.contains("enterprise")
                            ? inputs.enterprise().documents(tenant, category, cutoff)
                            : List.of();
            case "knowledge" ->
                    installed.contains("knowledge")
                            ? inputs.knowledge().documents(tenant, category, cutoff)
                            : List.of();
            default -> throw Failure.invalid();
        };
    }

    private Plan plan(String tenant, String category, long now) {
        var current = governanceStore.read(new GovernanceStore.RecoveryPolicy(tenant, category));
        long revision = current == null ? 0 : current.revision();
        long days = current == null ? DAYS.get(category) : current.days();
        boolean pending =
                governanceStore.read(new GovernanceStore.RecoveryUncertain(tenant, now)).pending()
                        == 1;
        var targets = new ArrayList<Projections.RecoveryTarget>();
        var skipped = new HashMap<String, Integer>();
        var decisions = new ArrayList<String>();
        for (var row : objects(tenant, category, now - days * DAY)) {
            String id = row.object_id();
            var holds =
                    governanceStore
                            .list(new GovernanceStore.RecoveryRetained(tenant, category, id))
                            .stream()
                            .map(hold -> hold.hold_id())
                            .toList();
            String reason =
                    !holds.isEmpty()
                            ? "hold"
                            : pending
                                    ? "pending"
                                    : row.shared() == 1
                                            ? "shared"
                                            : row.bound() == 1 ? "evidence" : "remove";
            if ("remove".equals(reason)) targets.add(row);
            else skipped.merge(reason, 1, Integer::sum);
            decisions.add(
                    Secrets.hash(
                            id,
                            row.content_id(),
                            row.digest(),
                            Long.toString(row.created_ms()),
                            reason,
                            String.join(",", holds)));
        }
        String digest = Secrets.hash(tenant, category, Long.toString(revision), Secrets.hash(Json.bytes(decisions)));
        return new Plan(category, digest, revision, targets, skipped);
    }

    private String save(String tenant, String operator, String category, Plan plan, long now) {
        String id = Database.id();
        changed(
                governanceStore.write(
                        new GovernanceStore.RecoveryWork(
                                tenant,
                                id,
                                category,
                                operator,
                                plan.revision(),
                                plan.digest(),
                                now,
                                now + 600_000)));
        return id;
    }

    private Map<String, Object> cleanup(String tenant, String id, Plan plan, long now) {
        db.requireRecovery();
        for (var target : plan.targets()) {
            String key = target.object_id();
            String content = target.content_id();
            if ("attachments".equals(plan.category())) {
                access.load(tenant, "file", content);
                changed(
                        governanceStore.write(
                                new GovernanceStore.RecoveryUnbind(
                                        tenant, key, content, target.digest())));
                changed(governanceStore.write(new GovernanceStore.RecoveryErase(tenant, content)));
            } else {
                String purpose = target.purpose();
                access.load(tenant, purpose, content);
                changed(
                        governanceStore.write(
                                new GovernanceStore.RecoveryEraseUnlinked(
                                        tenant, content, purpose, target.digest())));
            }
            changed(
                    governanceStore.write(
                            new GovernanceStore.RecoveryGc(
                                    tenant, key, plan.category(), id, target.digest(), now)));
        }
        changed(
                governanceStore.write(
                        new GovernanceStore.RecoveryComplete(
                                now, plan.targets().size(), tenant, id, now)));
        return Map.of("workId", id, "removed", plan.targets().size(), "externalCopiesVerified", false);
    }

    void tick() {
        for (var tenant : access.config().tenants()) {
            String id = Fields.id(tenant, "tenant");
            db.transaction(
                    () -> {
                        long now = System.currentTimeMillis();
                        for (var rule :
                                governanceStore.list(new GovernanceStore.RecoveryDue(id, now))) {
                            String operator = rule.operator();
                            if (!access.eligible(id, operator, "recovery.cleanup")
                                    || !access.eligible(id, operator, "recovery.policy")) continue;
                            String category = rule.category();
                            var plan = plan(id, category, now);
                            String work = save(id, operator, category, plan, now);
                            var result = cleanup(id, work, plan, now);
                            access.audit(
                                    id,
                                    operator,
                                    "recovery.scheduled",
                                    work,
                                    plan.digest(),
                                    result);
                            changed(
                                    governanceStore.write(
                                            new GovernanceStore.RecoveryDelay(
                                                    now + DAY,
                                                    id,
                                                    category,
                                                    plan.revision(),
                                                    now)));
                        }
                        return null;
                    });
        }
    }
}
