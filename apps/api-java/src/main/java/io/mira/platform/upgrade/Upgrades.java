package io.mira.platform.upgrade;

import static io.mira.platform.core.Secrets.digest;
import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.release.Agents;
import io.mira.platform.upgrade.UpgradeStore.UpgradeOptionsView;

import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** A batch contains explicit, immutable selections. Each slot has its own command and transaction. */
public final class Upgrades {
    private final UpgradeStore upgradeStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of("creation", Set.of("upgradeDrafts"));
    private static final String OP = "creation.upgradeDrafts";
    private static final String PURPOSE = "upgrade-batch";
    private static final Set<String> RIGHTS =
            Set.of(
                    OP,
                    "agents.list",
                    "agents.start",
                    "agents.draft",
                    "agents.save",
                    "capabilities.describe");
    private final Database db;
    private final Access access;
    private final Agents agents;
    private final Capabilities capabilities;
    private final Enterprise enterprise;

    public Upgrades(
            Database db,
            Access access,
            Agents agents,
            Capabilities capabilities,
            Enterprise enterprise) {
        this.db = db;
        this.upgradeStore = new UpgradeStore(this.db);
        this.access = access;
        this.agents = agents;
        this.capabilities = capabilities;
        this.enterprise = enterprise;
    }

    private record Page(List<UpgradeOptionsView> rows, String next) {}

    private record Slot(
            long membership,
            JsonNode pick,
            UpgradeOptionsView row,
            UpgradeStore.UpgradeResultView result) {}

    private record Check(String phase, ObjectNode config) {
        Check(String phase) {
            this(phase, null);
        }
    }

    private long scope(Actor a) {
        if (a.node()
                || a.sessionId().startsWith("staff:")
                || !access.permissions(a).containsAll(RIGHTS)) throw Failure.forbidden();
        return access.member(a, space(a));
    }

    private boolean gateway(Actor a) {
        return enterprise != null
                && access.config().capabilities().contains("onboarding")
                && access.permissions(a)
                        .containsAll(Set.of("enterprise.read", "onboarding.readResult"));
    }

    private static JsonNode key(JsonNode value) {
        shape(value, "eventId", "agentId", "version", "sourceId", "targetId", "stamp");
        id(value, "agentId");
        positive(value, "version");
        for (var field : Set.of("eventId", "sourceId", "targetId", "stamp"))
            if (!id(value, field).matches("[0-9a-f]{64}")) throw Failure.invalid();
        return value;
    }

    private UpgradeOptionsView option(Actor a, JsonNode pick) {
        var row =
                upgradeStore.read(
                        new UpgradeStore.UpgradeOption(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                a.identityEpoch(),
                                scope(a),
                                id(pick, "eventId"),
                                id(pick, "agentId"),
                                positive(pick, "version"),
                                id(pick, "sourceId")));
        if (row == null
                || !row.target_id().equals(id(pick, "targetId"))
                || "tool".equals(row.kind()) && !gateway(a)) return null;
        return row;
    }

    private UpgradeProof proof(Actor a, List<UpgradeOptionsView> rows) {
        var refs = new LinkedHashMap<String, ObjectNode>();
        for (var row : rows) {
            if (!"tool".equals(row.kind())) continue;
            refs.put(row.source_id(), UpgradeProof.ref(row, false));
            refs.put(row.target_id(), UpgradeProof.ref(row, true));
        }
        if (refs.isEmpty() || !db.transaction(() -> gateway(a)))
            return new UpgradeProof(Map.of(), Map.of());
        var descriptions = capabilities.lookup(a, List.copyOf(refs.values()));
        var endpoint = found(enterprise).requireEndpoint(a.tenant());
        var request =
                db.transaction(
                        () -> {
                            var input =
                                    endpoint.context(a)
                                            .put("identityEpoch", a.identityEpoch())
                                            .put("membershipEpoch", scope(a))
                                            .put("op", "readResult");
                            input.putObject("input");
                            return input;
                        });
        var response = endpoint.post("onboarding", Json.bytes(request));
        db.transaction(
                () -> {
                    if (!gateway(a) || scope(a) != request.path("membershipEpoch").asLong())
                        throw Failure.forbidden();
                    return null;
                });
        var services = new HashMap<String, JsonNode>();
        for (var item : list(response, "items", 50)) {
            String identity = id(item, "serviceId") + "/" + positive(item, "version");
            if (services.putIfAbsent(identity, item) != null) throw Failure.mismatch();
        }
        return new UpgradeProof(descriptions, services);
    }

    private Page rows(Actor a, JsonNode input) {
        long membership = scope(a);
        String aad =
                Secrets.hash(
                        OP,
                        access.config().installationId(),
                        a.tenant(),
                        space(a),
                        a.actor(),
                        Long.toString(a.identityEpoch()),
                        Long.toString(membership));
        var secrets = access.config().secrets();
        var encoder = Base64.getUrlEncoder().withoutPadding();
        long revision = found(agents.draftRevisions(a.tenant(), space(a))).revision();
        ObjectNode cursor = null;
        if (input.has("pageToken")) {
            String token = DomainInput.text(input, "pageToken", 1024);
            if (token.length() <= 64) throw Failure.invalid();
            String encoded = token.substring(64);
            try {
                byte[] bytes = Base64.getUrlDecoder().decode(encoded);
                if (!encoder.encodeToString(bytes).equals(encoded)) throw Failure.invalid();
                cursor = secrets.open(aad, bytes, token.substring(0, 64));
            } catch (Failure | IllegalArgumentException invalid) {
                throw Failure.invalid();
            }
            if (positive(cursor, "expiresMs") <= System.currentTimeMillis()
                    || revision != cursor.path("revision").asLong()) throw conflict();
        }
        var rows =
                upgradeStore.list(
                        new UpgradeStore.UpgradeOptions(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                a.identityEpoch(),
                                membership,
                                cursor == null ? "" : id(cursor, "eventId"),
                                cursor == null ? "" : id(cursor, "agentId"),
                                cursor == null ? 0 : positive(cursor, "version"),
                                cursor == null ? "" : id(cursor, "sourceId")));
        if (rows.size() <= 20) return new Page(rows, null);
        var last = rows.get(19);
        var next =
                object().put("eventId", last.event_id())
                        .put("agentId", last.agent_id())
                        .put("version", last.version())
                        .put("sourceId", last.source_id())
                        .put("revision", revision)
                        .put("expiresMs", System.currentTimeMillis() + 900_000);
        byte[] raw = Json.bytes(next);
        return new Page(
                rows.subList(0, 20),
                Secrets.hash(raw) + encoder.encodeToString(secrets.seal(aad, raw)));
    }

    private ObjectNode page(Actor a, JsonNode input) {
        Fields.only(input, "step", "pageToken");
        var response = object();
        var items = response.putArray("items");
        if (db.transaction(() -> gateway(a)) && capabilities.syncGateway(a))
            return response.put("partial", true);
        var initial = db.transaction(() -> rows(a, input));
        var proof = proof(a, initial.rows());
        return db.transaction(
                () -> {
                    var page = rows(a, input);
                    if (!page.rows.equals(initial.rows)) throw conflict();
                    var cache = new HashMap<String, ObjectNode>();
                    for (var row : page.rows) {
                        try {
                            items.add(proof.inspect(a, row, capabilities, agents, cache));
                        } catch (Failure error) {
                            if (error.isServerError()) throw error;
                        }
                    }
                    if (page.next != null) response.put("next", page.next);
                    return response.put("partial", false);
                });
    }

    private void record(
            Actor a, UpgradeOptionsView row, String phase, String reason, String draftId) {
        changed(
                upgradeStore.write(
                        new UpgradeStore.UpgradeDecide(
                                a.tenant(),
                                space(a),
                                row.event_id(),
                                row.agent_id(),
                                row.version(),
                                a.actor(),
                                a.identityEpoch(),
                                scope(a),
                                row.source_id(),
                                row.target_id(),
                                id(UpgradeProof.key(row), "stamp"),
                                phase,
                                reason,
                                draftId,
                                draftId == null ? null : 1L,
                                System.currentTimeMillis())));
    }

    private Object ignore(Actor a, JsonNode input) {
        shape(input, "step", "key", "reason", "requestId");
        var pick = key(input.path("key"));
        String reason = choice(input, "reason", "not_needed", "defer", "incompatible");
        var before = db.transaction(() -> found(option(a, pick)));
        var proof = proof(a, List.of(before));
        return access.command(
                a,
                OP,
                OP,
                input,
                () ->
                        proof.inspect(
                                a, found(option(a, pick)), capabilities, agents, new HashMap<>()),
                () -> {
                    var row = found(option(a, pick));
                    proof.inspect(a, row, capabilities, agents, new HashMap<>());
                    if (row.phase() != null
                            || !UpgradeProof.key(row).path("stamp").equals(pick.path("stamp")))
                        throw conflict();
                    record(a, row, "ignored", reason, null);
                    return object().put("phase", "ignored");
                });
    }

    private UpgradeStore.UpgradeBatchView batch(Actor a, String batchId, long membership) {
        return found(
                upgradeStore.read(
                        new UpgradeStore.UpgradeBatch(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                a.identityEpoch(),
                                membership,
                                batchId)));
    }

    private Object start(Actor a, JsonNode input) {
        shape(input, "step", "items", "requestId");
        var unique = new HashSet<String>();
        var choices = object();
        var items = choices.putArray("items");
        for (var pick : list(input, "items", 20)) {
            items.add(key(pick));
            if (!unique.add(id(pick, "agentId") + "/" + positive(pick, "version")))
                throw Failure.invalid();
        }
        if (items.isEmpty()) throw Failure.invalid();
        return access.command(
                a,
                OP,
                OP,
                input,
                receipt -> batch(a, id(receipt, "batchId"), scope(a)),
                () -> {
                    String batchId = Database.id();
                    changed(
                            upgradeStore.write(
                                    new UpgradeStore.UpgradeBegin(
                                            a.tenant(),
                                            space(a),
                                            a.actor(),
                                            a.identityEpoch(),
                                            scope(a),
                                            batchId,
                                            id(input, "requestId"),
                                            access.putContent(a, PURPOSE, choices),
                                            items.size(),
                                            System.currentTimeMillis())));
                    return object().put("batchId", batchId).put("count", items.size());
                });
    }

    private ObjectNode history(Actor a, JsonNode input) {
        Fields.only(input, "step", "requestId", "batchId");
        return db.transaction(
                () -> {
                    var response = object();
                    var items = response.putArray("items");
                    var query =
                            new UpgradeStore.UpgradeHistory(
                                    a.tenant(),
                                    space(a),
                                    a.actor(),
                                    a.identityEpoch(),
                                    scope(a),
                                    input.has("batchId") ? id(input, "batchId") : "",
                                    input.has("requestId") ? id(input, "requestId") : "");
                    for (var row : upgradeStore.list(query))
                        items.addObject()
                                .put("batchId", row.batch_id())
                                .put("count", row.item_count())
                                .put("createdMs", row.created_ms())
                                .put("processed", row.processed());
                    return response;
                });
    }

    private Slot slot(Actor a, String batchId, int position) {
        long membership = scope(a);
        var batch = batch(a, batchId, membership);
        if (position >= batch.item_count()) throw Failure.invalid();
        var pick =
                key(
                        list(access.content(a, PURPOSE, batch.content_id()), "items", 20)
                                .get(position));
        var result =
                upgradeStore.read(
                        new UpgradeStore.UpgradeResult(a.tenant(), space(a), batchId, position));
        return new Slot(membership, pick, option(a, pick), result);
    }

    private Check check(Actor a, Slot slot, UpgradeProof proof) {
        var row = slot.row;
        if (row == null) return new Check("denied");
        try {
            var visible = proof.inspect(a, row, capabilities, agents, new HashMap<>());
            if (slot.result != null && !"created".equals(slot.result.phase()))
                return new Check(slot.result.phase());
            if (row.phase() != null) {
                if (!"created".equals(row.phase())) return new Check("conflict");
                if (!a.actor().equals(row.actor())
                        || row.identity_epoch() != a.identityEpoch()
                        || row.membership_epoch() != slot.membership) return new Check("denied");
                agents.checkDraft(a, row.agent_id(), found(row.draft_id()));
                return new Check("created");
            }
            if (!visible.path("key").path("stamp").equals(slot.pick.path("stamp")))
                return new Check("conflict");
            if (!"compatible".equals(visible.path("difference").asText()))
                return new Check("review");
            var original = access.content(a, "agent", row.content_id());
            return new Check("created", proof.replace(a, row, original));
        } catch (Failure error) {
            if (error.isServerError()) throw error;
            return new Check(error.status == 409 ? "review" : "denied");
        }
    }

    private Check refreshBindings(Actor a, Check before) {
        if (before.config == null || before.config.path("tools").isEmpty()) return null;
        try {
            found(enterprise).refreshTools(a, a.actor(), before.config.path("tools"));
            return null;
        } catch (Failure error) {
            return switch (error.status) {
                case 403, 404 -> new Check("denied");
                case 409 -> new Check("review");
                default -> throw error;
            };
        }
    }

    private ObjectNode item(Actor a, JsonNode input) {
        boolean readOnly = "result".equals(input.path("step").asText());
        if (readOnly) shape(input, "step", "batchId", "slot");
        else shape(input, "step", "requestId", "batchId", "slot");
        String batchId = id(input, "batchId");
        long requested = Fields.expected(input, "slot");
        if (requested >= 20) throw Failure.invalid();
        int index = (int) requested;
        var initial = db.transaction(() -> slot(a, batchId, index));
        if (readOnly) {
            if (initial.result == null) throw new Failure(409, "DELIVERY_UNKNOWN");
        } else if (initial.row != null
                && "tool".equals(initial.row.kind())
                && capabilities.syncGateway(a)) throw Failure.unavailable();
        var proof = proof(a, initial.row == null ? List.of() : List.of(initial.row));
        if (readOnly) return result(a, batchId, index, proof);
        var before = db.transaction(() -> check(a, slot(a, batchId, index), proof));
        var blocked = refreshBindings(a, before);
        access.command(
                a,
                OP,
                OP,
                input,
                () -> slot(a, batchId, index),
                () -> {
                    var state = slot(a, batchId, index);
                    if (state.result == null) {
                        var checked = check(a, state, proof);
                        var current = checked.config != null && blocked != null ? blocked : checked;
                        if (current.config != null) {
                            var row = found(state.row);
                            if (before.config == null
                                    || !digest(current.config).equals(digest(before.config)))
                                throw conflict();
                            if (!current.config.path("tools").isEmpty())
                                found(enterprise).requireTools(a, current.config.path("tools"));
                            String draft =
                                    agents.saveUpgrade(
                                            a,
                                            id(input, "requestId"),
                                            row.agent_id(),
                                            row.version(),
                                            row.title(),
                                            current.config);
                            record(a, row, "created", null, draft);
                        }
                        changed(
                                upgradeStore.write(
                                        new UpgradeStore.UpgradeFinish(
                                                a.tenant(),
                                                space(a),
                                                batchId,
                                                index,
                                                current.phase,
                                                System.currentTimeMillis())));
                    }
                    return object().put("batchId", batchId).put("slot", index);
                });
        return result(a, batchId, index, proof);
    }

    // The receipt identifies the slot. Its contents still require current visibility.
    private ObjectNode result(Actor a, String batchId, int index, UpgradeProof proof) {
        return db.transaction(
                () -> {
                    var state = slot(a, batchId, index);
                    var phase = check(a, state, proof).phase;
                    var result =
                            object().put("batchId", batchId).put("slot", index).put("phase", phase);
                    if (!"created".equals(phase)) return result;
                    var row = found(state.row);
                    return result.put("agentId", row.agent_id())
                            .put("version", row.version())
                            .put("draftId", found(row.draft_id()))
                            .put("revision", found(row.draft_rev()));
                });
    }

    public Object handle(Actor a, String op, JsonNode input) {
        if (!OP.equals(op)) throw Failure.invisible();
        db.transaction(() -> scope(a));
        return switch (Fields.string(input, "step")) {
            case "list" -> page(a, input);
            case "ignore" -> ignore(a, input);
            case "start" -> start(a, input);
            case "history" -> history(a, input);
            case "result", "advance" -> item(a, input);
            default -> throw Failure.invalid();
        };
    }
}
