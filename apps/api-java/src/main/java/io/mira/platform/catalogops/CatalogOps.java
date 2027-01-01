package io.mira.platform.catalogops;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.choice;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** A reviewed title never replaces the definition, its digest or its authorization path. */
public final class CatalogOps {
    public static final Map<String, Set<String>> ROUTES =
            Map.of("capabilities", Set.of("terms", "reviewDescription", "repair"));
    private static final int TERMS_PAGE_SIZE = 100;
    private static final String TENANT = "@tenant";
    private static final String TERMS_ACTION = "capabilities.terms";
    private static final String ALIASES_ACTION = "capabilities.aliases";
    private static final String REVIEW_ACTION = "capabilities.reviewDescription";
    private static final String REPAIR_ACTION = "capabilities.repair";
    private final Database db;
    private final Access access;
    private final Capabilities capabilities;
    private final CatalogopsStore store;

    @FunctionalInterface
    public interface Repair {
        ObjectNode apply(Actor a, boolean rebuild, long expectedRevision);
    }

    private Repair indexRepair;

    public void attachRepair(Repair value) {
        indexRepair = value;
    }

    public CatalogOps(Database db, Access access, Capabilities capabilities) {
        this.db = db;
        this.access = access;
        this.capabilities = capabilities;
        this.store = new CatalogopsStore(db);
    }

    public Object handle(Actor a, String operation, JsonNode input) {
        space(a);
        return switch (operation) {
            case TERMS_ACTION -> maintain(a, input);
            case REVIEW_ACTION -> review(a, input);
            case REPAIR_ACTION -> repair(a, input);
            default -> throw Failure.invisible();
        };
    }

    private Object repair(Actor a, JsonNode input) {
        String action = choice(input, "action", "status", "rebuild");
        if ("status".equals(action)) {
            Fields.shape(input, "action");
            return db.transaction(
                    () -> {
                        access.require(a, REPAIR_ACTION);
                        if (indexRepair == null) throw Failure.unavailable();
                        return indexRepair.apply(a, false, 0);
                    });
        }
        DomainInput.write(input, "lookupOnly", "action", "reason");
        clean(input, "reason", 240);
        return access.resourceCommand(
                a,
                REPAIR_ACTION,
                REPAIR_ACTION,
                input,
                receipt -> {
                    if (indexRepair == null) throw Failure.unavailable();
                    var current = indexRepair.apply(a, false, 0);
                    for (var field : current.properties())
                        if (receipt.path(field.getKey()).asLong(-1) != field.getValue().asLong())
                            throw conflict();
                },
                () -> {
                    if (indexRepair == null) throw Failure.unavailable();
                    return indexRepair.apply(a, true, Fields.expected(input));
                });
    }

    // Only used inside a checked source read or an authorized directory projection transaction.
    public Capabilities.Approved approved(Actor a, String capabilityId, String digest) {
        var row = description(a.tenant(), space(a), capabilityId, digest);
        return row == null ? null : new Capabilities.Approved(row.title(), row.revision());
    }

    public record Term(String term, String definition, boolean ambiguous) {}

    public List<Term> terms(String tenant, String spaceId) {
        var result = new ArrayList<Term>();
        String term = "";
        String scope = "";
        while (true) {
            var rows =
                    store.list(
                            new CatalogopsStore.CatalogOpsTerms(
                                    tenant, spaceId, 1, term, scope, TERMS_PAGE_SIZE));
            for (var row : rows)
                result.add(new Term(row.term(), row.definition(), row.ambiguous() != 0));
            if (rows.size() < TERMS_PAGE_SIZE) return List.copyOf(result);
            term = rows.getLast().term();
            scope = rows.getLast().space_id();
        }
    }

    private long watermark(Actor a, String scope) {
        return found(store.read(new CatalogopsStore.CatalogOpsWatermark(a.tenant(), scope)))
                .sequence();
    }

    public record Revisions(long enterprise, long local) {}

    public Revisions revisions(Actor a) {
        return new Revisions(watermark(a, TENANT), watermark(a, space(a)));
    }

    private void notifyChange(
            Actor a, String scope, String capabilityId, String term, long revision, long now) {
        changed(
                store.write(
                        new CatalogopsStore.CatalogOpsNotify(
                                a.tenant(),
                                scope,
                                watermark(a, scope) + 1,
                                term == null ? "description" : "term",
                                capabilityId,
                                term,
                                revision,
                                now)));
    }

    private static String clean(JsonNode input, String key, int max) {
        String value = DomainInput.text(input, key, max);
        if (!value.strip().equals(value)
                || value.codePoints().anyMatch(Character::isISOControl)
                || value.codePoints().anyMatch(c -> Character.getType(c) == Character.FORMAT))
            throw Failure.invalid();
        return value;
    }

    private Object maintain(Actor a, JsonNode input) {
        String action = choice(input, "action", "list", "save", "retire");
        if ("list".equals(action)) return db.transaction(() -> page(a, input));
        String area = choice(input, "scope", "enterprise", "space");
        boolean save = "save".equals(action);
        if (save) DomainInput.write(input, "lookupOnly", "action", "scope", "term", "definition", "reason");
        else DomainInput.write(input, "lookupOnly", "action", "scope", "term", "reason");
        String scope = "enterprise".equals(area) ? TENANT : space(a);
        String term = Normalizer.normalize(clean(input, "term", 64), Normalizer.Form.NFKC);
        clean(object().put("term", term), "term", 64);
        String definition = save ? clean(input, "definition", 256) : null;
        String reason = clean(input, "reason", 240);
        return access.resourceCommand(
                a,
                TERMS_ACTION,
                TENANT.equals(scope) ? TERMS_ACTION : ALIASES_ACTION,
                input,
                ignored -> {},
                () -> {
                    var prior =
                            store.read(new CatalogopsStore.CatalogOpsTerm(a.tenant(), scope, term));
                    long revision =
                            DomainInput.revision(input, prior == null ? 0 : prior.revision());
                    String state = save ? "active" : "retired";
                    if (!save && (prior == null || !"active".equals(prior.state())))
                        throw conflict();
                    long now = System.currentTimeMillis();
                    if (prior == null) {
                        changed(
                                store.write(
                                        new CatalogopsStore.CatalogOpsInsertTerm(
                                                a.tenant(),
                                                scope,
                                                term,
                                                definition,
                                                a.actor(),
                                                reason,
                                                now)));
                    } else {
                        changed(
                                store.write(
                                        new CatalogopsStore.CatalogOpsUpdateTerm(
                                                a.tenant(),
                                                scope,
                                                term,
                                                prior.revision(),
                                                state,
                                                save ? definition : prior.definition(),
                                                a.actor(),
                                                reason,
                                                now)));
                    }
                    notifyChange(a, scope, null, term, revision, now);
                    return object().put("scope", area)
                            .put("term", term)
                            .put("state", state)
                            .put("revision", revision);
                });
    }

    private Object page(Actor a, JsonNode input) {
        var rights = access.permissions(a);
        if (!rights.contains(TERMS_ACTION) && !rights.contains(ALIASES_ACTION)) throw Failure.forbidden();
        Fields.only(input, "action", "pageSize", "pageToken");
        long count = input.has("pageSize") ? Fields.expected(input, "pageSize") : 0;
        int size = count == 0 ? 20 : (int) Math.min(count, 100);
        var cursor = pageCursor(a, input, TERMS_ACTION);
        String term = cursor.value() == null ? "" : Fields.string(cursor.value(), "term");
        String area = cursor.value() == null ? "" : Fields.string(cursor.value(), "area");
        var rows =
                store.list(
                        new CatalogopsStore.CatalogOpsTerms(
                                a.tenant(), space(a), 0, term, area, size + 1));
        var result = object();
        var items = result.putArray("items");
        for (var row : rows.subList(0, Math.min(rows.size(), size))) {
            items.addObject()
                    .put("term", row.term())
                    .put("definition", row.definition())
                    .put("scope", TENANT.equals(row.space_id()) ? "enterprise" : "space")
                    .put("revision", row.revision())
                    .put("state", row.state())
                    .put("ambiguous", row.ambiguous() != 0);
        }
        if (rows.size() <= size) return result;
        var last = rows.get(size - 1);
        return result.put(
                "nextPageToken",
                next(cursor, object().put("term", last.term()).put("area", last.space_id())));
    }

    private record Cursor(String purpose, long enterprise, long local, ObjectNode value) {}

    private Cursor pageCursor(Actor a, JsonNode input, String purpose) {
        String scope =
                Secrets.hash(
                        purpose,
                        access.config().installationId(),
                        a.tenant(),
                        space(a),
                        a.actor(),
                        Long.toString(a.identityEpoch()),
                        Long.toString(access.member(a, space(a))));
        var revisions = revisions(a);
        ObjectNode cursor = null;
        if (input.has("pageToken")) {
            String token = DomainInput.text(input, "pageToken", 1024);
            if (token.length() <= 64) throw Failure.invalid();
            try {
                String encoded = token.substring(64);
                byte[] sealed = Base64.getUrlDecoder().decode(encoded);
                if (!Base64.getUrlEncoder().withoutPadding().encodeToString(sealed).equals(encoded))
                    throw Failure.invalid();
                cursor = access.config().secrets().open(scope, sealed, token.substring(0, 64));
            } catch (Failure | IllegalArgumentException e) {
                throw Failure.invalid();
            }
            if (Fields.expected(cursor, "enterprise") != revisions.enterprise()
                    || Fields.expected(cursor, "space") != revisions.local()
                    || Fields.positive(cursor, "expiresMs") <= System.currentTimeMillis())
                throw conflict();
        }
        return new Cursor(scope, revisions.enterprise(), revisions.local(), cursor);
    }

    private String next(Cursor cursor, ObjectNode last) {
        byte[] bytes =
                Json.bytes(
                        last.put("enterprise", cursor.enterprise())
                                .put("space", cursor.local())
                                .put("expiresMs", System.currentTimeMillis() + 900_000));
        var sealed = access.config().secrets().seal(cursor.purpose(), bytes);
        return Secrets.hash(bytes) + Base64.getUrlEncoder().withoutPadding().encodeToString(sealed);
    }

    private Object queue(Actor a, JsonNode input) {
        access.require(a, REVIEW_ACTION);
        access.require(a, "capabilities.describe");
        Fields.only(input, "action", "mine", "kind", "pageToken");
        String kind = choice(input, "kind", "all", "skill", "soul", "agent", "knowledge");
        boolean mine = Fields.bool(input, "mine");
        var cursor = pageCursor(a, input, Secrets.hash(REVIEW_ACTION, kind, Boolean.toString(mine)));
        String after = cursor.value() == null ? "" : Fields.string(cursor.value(), "after");
        String person = access.person(a.tenant(), a.actor());
        var result = object();
        var items = result.putArray("items");
        while (true) {
            var rows =
                    store.list(
                            new CatalogopsStore.CatalogOpsPending(
                                    a.tenant(), space(a), person, mine ? 1 : 0, kind, after));
            for (var row : rows) {
                after = row.capability_id();
                var ref =
                        Capabilities.reference(
                                row.kind(),
                                row.resource_id(),
                                row.version(),
                                row.delivery_mode(),
                                row.reference_id(),
                                row.reference_version());
                try {
                    var local = capabilities.local(a, ref);
                    if (!after.equals(local.path("capabilityId").asText())
                            || !row.source_digest()
                                    .equals(local.path("definition").path("digest").asText()))
                        continue;
                    if (items.size() == 20)
                        return result.put(
                                "nextPageToken",
                                next(
                                        cursor,
                                        object().put(
                                                        "after",
                                                        Fields.id(items.get(19), "capabilityId"))));
                    items.addObject()
                            .put("capabilityId", after)
                            .put("sourceTitle", Fields.string(local.path("definition"), "title"))
                            .put("sourceRevision", row.source_revision())
                            .put("revision", row.revision())
                            .put("title", row.title())
                            .put("reason", row.reason())
                            .set("ref", ref);
                } catch (Failure error) {
                    if (error.isServerError()) throw error;
                }
            }
            if (rows.size() < 50) return result;
        }
    }

    private Object review(Actor a, JsonNode input) {
        if ("pending".equals(input.path("action").asText()))
            return db.transaction(() -> queue(a, input));
        long membership =
                db.transaction(
                        () -> {
                            access.require(a, REVIEW_ACTION);
                            return access.member(a, space(a));
                        });
        String action = choice(input, "action", "read", "propose", "approve", "reject");
        boolean propose = "propose".equals(action);
        boolean read = "read".equals(action);
        if (read) Fields.shape(input, "action", "ref");
        else if (propose)
            DomainInput.write(input, "lookupOnly", "action", "ref", "title", "reason", "sourceRevision");
        else DomainInput.write(input, "lookupOnly", "action", "ref", "reason", "sourceRevision");
        if (!input.path("ref").isObject()) throw Failure.invalid();
        String title = propose ? clean(input, "title", 256) : null;
        String reason = read ? null : clean(input, "reason", 240);
        long sourceRevision = read ? 0 : Fields.positive(input, "sourceRevision");
        boolean lookupOnly = input.has("lookupOnly");
        if (lookupOnly && !Fields.bool(input, "lookupOnly")) throw Failure.invalid();
        var summary = capabilities.describe(a, input.path("ref"), lookupOnly);
        String id = Fields.string(summary, "capabilityId");
        String digest = Fields.string(summary.path("definition"), "digest");
        if (read)
            return db.transaction(
                    () -> {
                        var source = source(a, id, digest, membership, 0);
                        var current =
                                store.read(
                                        new CatalogopsStore.CatalogOpsDescription(
                                                a.tenant(), space(a), id));
                        var result =
                                object().put("sourceRevision", source.revision())
                                        .put("revision", current == null ? 0 : current.revision());
                        result.put(
                                "sourceTitle", Fields.string(summary.path("definition"), "title"));
                        var approval = approved(a, id, digest);
                        if (approval != null) result.putPOJO("approved", approval);
                        if (current != null
                                && current.source_revision() == source.revision()
                                && digest.equals(current.source_digest())) {
                            var review =
                                    result.putObject("review")
                                            .put("state", current.state())
                                            .put("title", current.title())
                                            .put("reason", current.reason())
                                            .put(
                                                    "own",
                                                    current.proposer()
                                                            .equals(
                                                                    access.person(
                                                                            a.tenant(),
                                                                            a.actor())));
                            if (current.decision_reason() != null)
                                review.put("decisionReason", current.decision_reason());
                        }
                        return result;
                    });
        return access.resourceCommand(
                a,
                REVIEW_ACTION,
                REVIEW_ACTION,
                input,
                ignored -> source(a, id, digest, membership, sourceRevision),
                () -> {
                    source(a, id, digest, membership, sourceRevision);
                    var current =
                            store.read(
                                    new CatalogopsStore.CatalogOpsDescription(
                                            a.tenant(), space(a), id));
                    long revision =
                            DomainInput.revision(input, current == null ? 0 : current.revision());
                    boolean pending =
                            current != null
                                    && current.source_revision() == sourceRevision
                                    && digest.equals(current.source_digest())
                                    && "pending".equals(current.state());
                    String person = access.person(a.tenant(), a.actor());
                    long now = System.currentTimeMillis();
                    if (propose) {
                        if (pending) throw conflict();
                        changed(
                                store.write(
                                        new CatalogopsStore.CatalogOpsPropose(
                                                a.tenant(),
                                                space(a),
                                                id,
                                                digest,
                                                sourceRevision,
                                                revision,
                                                title,
                                                person,
                                                reason,
                                                now)));
                        return object().put("revision", revision).put("state", "pending");
                    }
                    if (!pending) throw conflict();
                    if (person.equals(current.proposer())) throw Failure.forbidden();
                    boolean approve = "approve".equals(action);
                    String state = approve ? "approved" : "rejected";
                    changed(
                            store.write(
                                    new CatalogopsStore.CatalogOpsDecide(
                                            a.tenant(),
                                            space(a),
                                            id,
                                            digest,
                                            sourceRevision,
                                            current.revision(),
                                            state,
                                            person,
                                            reason,
                                            now)));
                    if (approve) notifyChange(a, space(a), id, null, revision, now);
                    return object().put("revision", revision).put("state", state);
                });
    }

    private Projections.CapabilityGetView source(
            Actor a, String id, String digest, long membership, long revision) {
        access.require(a, REVIEW_ACTION);
        access.require(a, "capabilities.describe");
        var row = found(capabilities.fact(a.tenant(), id));
        if (access.member(a, space(a)) != membership
                || !"active".equals(row.state())
                || !digest.equals(row.digest())
                || !(space(a).equals(row.source_space())
                        || TENANT.equals(row.source_space())
                                && "knowledge".equals(row.kind())
                                && space(a).equals(row.target_space()))) throw Failure.invisible();
        if (revision != 0 && row.revision() != revision) throw conflict();
        return row;
    }

    public Projections.CatalogOpsApprovedView description(
            String tenantId, String spaceId, String capabilityId, String digest) {
        return store.read(
                new CatalogopsStore.CatalogOpsApproved(tenantId, spaceId, capabilityId, digest));
    }

    public List<Projections.CatalogOpsChangesView> changes(
            String tenantId, String spaceId, long after, long take) {
        return store.list(new CatalogopsStore.CatalogOpsChanges(tenantId, spaceId, after, take));
    }

    public List<Projections.CatalogOpsFeedbackView> feedback(
            Actor a, String creation, String plan) {
        return store.list(
                new CatalogopsStore.CatalogOpsFeedback(
                        a.tenant(), space(a), a.actor(), creation, plan));
    }

    public void recordFeedback(
            Actor a,
            String creation,
            String plan,
            String requirement,
            String kind,
            long revision,
            String targetHash,
            String reason) {
        changed(
                store.write(
                        new CatalogopsStore.CatalogOpsRecord(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                creation,
                                plan,
                                requirement,
                                kind,
                                revision,
                                targetHash,
                                reason,
                                System.currentTimeMillis())));
    }
}
