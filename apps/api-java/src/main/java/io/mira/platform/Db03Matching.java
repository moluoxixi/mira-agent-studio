package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.ids;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.Secrets.digest;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.positive;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

record Db03Matching(
        Database db,
        Db03Access access,
        Db03Budget budget,
        Db03Capabilities source,
        Db03Catalog catalog,
        Db03Creation creation,
        Db03Enterprise enterprise) {
    static final Map<String, Set<String>> ROUTES = Map.of("creation", Set.of("match", "plan"));
    private static final String PURPOSE = "creation.plan";
    private static final int CAP = 40;

    private record Context(
            CreationStore.MatchingLatest key,
            Db03Creation.Planning creation,
            CreationStore.MatchingLatestView row) {}

    private record Candidates(List<ObjectNode> items, boolean partial, List<String> questions) {}

    private Context context(Db03Actor a, String creationId) {
        for (String right : List.of(PURPOSE, "capabilities.search", "capabilities.describe"))
            access.require(a, right);
        var key =
                new CreationStore.MatchingLatest(
                        a.tenant(),
                        space(a),
                        a.actor(),
                        creationId,
                        a.identityEpoch(),
                        access.member(a, space(a)));
        return new Context(key, creation.planning(a, creationId), db.creation.read(key));
    }

    private ObjectNode snapshot(Db03Actor a, String creationId, String planId) {
        var current = context(a, creationId);
        var row = found(current.row());
        if (planId != null && !planId.equals(row.plan_id())) throw Failure.invisible();
        var snapshot = access.content(a, PURPOSE, row.content_id());
        var plan = snapshot.path("plan");
        if (!creationId.equals(id(plan, "creationId"))
                || !row.plan_id().equals(id(plan, "planId"))
                || row.requirement_revision() != positive(plan, "requirementRevision")
                || row.creation_revision() != positive(plan, "revision")
                || row.draft_revision() != expected(plan, "draftRevision")
                || !snapshot.path("evidence").isArray()) throw Failure.unavailable();
        long revision = row.creation_revision();
        long draft = row.draft_revision();
        if (current.creation().revision() != revision) {
            var chain =
                    new CreationStore.CreationAdoptions(
                            a.tenant(), space(a), a.actor(), creationId, row.plan_id());
            for (var step : db.creation.list(chain)) {
                revision++;
                draft++;
                if (found(step.accepted_revision()) != revision
                        || found(step.accepted_draft()) != draft) throw conflict();
            }
        }
        if (current.creation().revision() != revision
                || current.creation().draftRevision() != draft) throw conflict();
        for (var selected : plan.path("selections")) {
            var ref = selected.path("ref");
            if (!"skill".equals(ref.path("kind").asText())) continue;
            var asset = source.local(a, ref);
            if (!asset.path("access").path("bind").asBoolean()
                    || !asset.path("definition").path("digest").equals(selected.path("digest")))
                throw Failure.invisible();
        }
        return snapshot;
    }

    ObjectNode current(Db03Actor a, String creationId, String planId) {
        return (ObjectNode) snapshot(a, creationId, planId).path("plan");
    }

    ObjectNode read(Db03Actor a, String creationId, String planId) {
        var stored = db.transaction(() -> snapshot(a, creationId, planId));
        var evidence = list(stored, "evidence", CAP);
        var refs = evidence.stream().map(fact -> (ObjectNode) fact.path("ref")).toList();
        var live = source.lookup(a, refs);
        return db.transaction(
                () -> {
                    var plan = current(a, creationId, id(stored.path("plan"), "planId"));
                    for (var fact : evidence) {
                        var visible = found(live.get(id(fact, "capabilityId")));
                        if (!digest(visible).equals(id(fact, "stamp"))) throw conflict();
                    }
                    if (expected(plan, "costE8") > budget.available(a)) throw conflict();
                    return plan;
                });
    }

    private List<CapabilityPlan.Offer> offers(Db03Actor a, List<ObjectNode> items) {
        if (items.isEmpty()) return List.of();
        var endpoint = found(enterprise).requireEndpoint(a.tenant());
        var gateway = new Db03Onboarding(db, access, enterprise);
        var authorized = new HashMap<String, JsonNode>();
        var result = new ArrayList<CapabilityPlan.Offer>();
        for (var item : items) {
            var ref = item.path("ref");
            if (!"tool".equals(Fields.string(ref, "kind"))) throw Failure.invalid();
            String serviceId = id(ref, "serviceId");
            long version = positive(ref, "serviceVersion");
            var service =
                    authorized.computeIfAbsent(
                            serviceId + ":" + version,
                            key -> {
                                var request =
                                        object().put("serviceId", serviceId)
                                                .put("version", version);
                                var opened =
                                        (JsonNode)
                                                gateway.handle(a, "onboarding.readResult", request);
                                if (!"published".equals(Fields.string(opened, "state"))
                                        || !serviceId.equals(id(opened, "serviceId"))
                                        || version != positive(opened, "version")) throw conflict();
                                return opened;
                            });
            var tool =
                    list(service, "tools", 8).stream()
                            .filter(
                                    t ->
                                            id(t, "name").equals(id(ref, "id"))
                                                    && positive(t, "toolVersion")
                                                            == positive(ref, "version")
                                                    && id(t, "definitionDigest")
                                                            .equals(
                                                                    id(
                                                                            item.path("definition"),
                                                                            "digest")))
                            .findFirst()
                            .orElseThrow(Failure::invisible);
            if (Fields.bool(item.path("access"), "bind") && !Fields.bool(service, "canBind"))
                throw conflict();
            var proof = MatchingEvidence.read(space(a), endpoint.client(), serviceId, tool);
            var data = tool.path("business");
            var choices = new HashMap<String, Set<String>>();
            if (proof != null)
                for (var param : list(tool, "parameters", 12))
                    choices.put(id(param, "name"), Set.copyOf(ids(param, "choices", 24)));
            result.add(
                    new CapabilityPlan.Offer(
                            item,
                            proof,
                            choices,
                            proof == null ? 1 : positive(data, "pageSize"),
                            proof == null ? 0 : expected(data, "costE8"),
                            proof != null && data.has("basis") ? text(data, "basis", 96) : "",
                            data.has("complete") && !Fields.bool(data, "complete")));
        }
        return result;
    }

    private static String label(JsonNode node, String key, int limit) {
        String value = text(node, key, limit);
        if (Fields.white(value.charAt(0))
                || Fields.white(value.charAt(value.length() - 1))
                || value.chars().anyMatch(c -> c < 32 || c == 127)) throw Failure.invalid();
        return value;
    }

    private SkillRequirements validate(JsonNode input) {
        DomainInput.write(
                input, "creationId", "query", "maxCostE8", "requirements", "candidates", "needs");
        id(input, "requestId");
        positive(input, "expectedRevision");
        label(input, "query", 200);
        expected(input, "maxCostE8");
        var declaration = SkillRequirements.read(input.path("requirements"));
        if (input.has("candidates"))
            for (var ref : list(input, "candidates", CAP)) Db03Capabilities.validate(ref);
        var keys = new HashSet<String>();
        if (input.has("needs"))
            for (var need : list(input, "needs", 16)) {
                Fields.shape(need, "requirementId", "expectedKind", "title");
                String requirement = id(need, "requirementId");
                String kind =
                        choice(
                                need,
                                "expectedKind",
                                "skill",
                                "service",
                                "agent",
                                "knowledge",
                                "soul");
                label(need, "title", 128);
                if (declaration.items().stream().noneMatch(row -> row.id().equals(requirement))
                        || !keys.add(requirement + ":" + kind)) throw Failure.invalid();
            }
        return declaration;
    }

    private Candidates retrieve(Db03Actor a, JsonNode input, SkillRequirements requirements) {
        if (requirements.items().isEmpty()) {
            if (input.has("candidates") && input.path("candidates").size() > 0)
                throw Failure.invalid();
            return new Candidates(List.of(), false, List.of());
        }
        var page =
                catalog.search(
                        a,
                        object().put("query", Fields.string(input, "query"))
                                .put("purpose", "match")
                                .put("kind", "tool")
                                .put("pageSize", CAP)
                                .put("requestId", id(input, "requestId")),
                        input.path("candidates").size() > 0);
        var requested =
                input.has("candidates")
                        ? list(input, "candidates", CAP).stream().map(Secrets::digest).toList()
                        : null;
        var items = new ArrayList<ObjectNode>();
        for (var item : list(page, "items", CAP))
            if (requested == null || requested.contains(digest(item.path("ref"))))
                items.add((ObjectNode) item);
        if (requested != null && items.size() != requested.size()) throw Failure.invalid();
        var questions = list(page, "questions", 20).stream().map(JsonNode::asText).toList();
        return new Candidates(
                items,
                page.has("next") || "partial".equals(page.path("coverage").asText()),
                questions);
    }

    private Context guard(Db03Actor a, String creationId, JsonNode input) {
        access.require(a, "creation.match");
        var current = context(a, creationId);
        if (current.creation().revision() != expected(input)) throw conflict();
        return current;
    }

    // Only an explicit acceptance for the very same need and requirement can close a gap.
    private void confirmed(Db03Actor a, Context context, ObjectNode plan) {
        var key = context.key();
        var config = context.creation().config();
        var selections = plan.withArray("selections");
        var gaps = plan.withArray("gaps");
        var requirements = plan.path("requirements");
        for (var need : plan.path("needs")) {
            String requirement = id(need, "requirementId");
            String kind = id(need, "expectedKind");
            if (!Set.of("skill", "service").contains(kind)) continue;
            var ticket =
                    db.creation.read(
                            new CreationStore.CreationConfirmed(
                                    a.tenant(),
                                    key.spaceId(),
                                    a.actor(),
                                    key.creationId(),
                                    key.identityEpoch(),
                                    key.membershipEpoch(),
                                    requirement,
                                    kind));
            if (ticket == null || ticket.result_ref() == null) continue;
            var prior = access.content(a, PURPOSE, ticket.content_id()).path("plan");
            var item =
                    list(requirements, "items", 32).stream()
                            .filter(r -> requirement.equals(id(r, "id")))
                            .findFirst()
                            .orElseThrow(Failure::invalid);
            if (!prior.path("requirements")
                            .path("vocabularyRevision")
                            .equals(requirements.path("vocabularyRevision"))
                    || !list(prior, "needs", 16).contains(need)
                    || !list(prior.path("requirements"), "items", 32).contains(item)) continue;
            var result = access.content(a, "creation-delivery", ticket.result_ref());
            var ref = DependencyCheck.reference(result.path("ref"), kind);
            var selection =
                    object().put("requirementId", requirement).put("calls", 0).put("costE8", 0);
            selection.set("inputs", item.path("inputs"));
            selection.set("outputs", item.path("outputs"));
            if ("skill".equals(kind)) {
                if (!AgentPlan.hasSkill(config, ref)) continue;
                var asset = source.local(a, ref);
                if (!asset.path("access").path("bind").asBoolean()
                        || !asset.path("definition").path("digest").equals(result.path("digest")))
                    throw Failure.invisible();
                selection.set("ref", ref);
                selection.set("digest", result.path("digest"));
                selection.set("title", asset.path("description").path("title"));
            } else {
                if (list(plan, "selections", 48).stream()
                        .noneMatch(
                                s ->
                                        requirement.equals(id(s, "requirementId"))
                                                && digest(s.path("ref")).equals(digest(ref))
                                                && s.path("digest").equals(result.path("digest"))))
                    continue;
                if (!config.has("tools")
                        || list(config, "tools", 32).stream()
                                .noneMatch(
                                        t ->
                                                t.path("serviceId").equals(ref.path("serviceId"))
                                                        && t.path("version")
                                                                .equals(ref.path("serviceVersion"))
                                                        && t.path("name").equals(ref.path("id"))
                                                        && t.path("toolVersion")
                                                                .equals(ref.path("version"))
                                                        && t.path("definitionDigest")
                                                                .equals(result.path("digest"))
                                                        && t.path("serviceDigest")
                                                                .equals(
                                                                        result.path(
                                                                                "serviceDigest"))))
                    continue;
                selection
                        .putObject("ref")
                        .put("kind", "service")
                        .put("id", id(ref, "serviceId"))
                        .put("version", positive(ref, "serviceVersion"));
                selection.set("digest", result.path("serviceDigest"));
                selection.set("title", need.path("title"));
            }
            selections.add(selection);
            for (int n = gaps.size() - 1; n >= 0; n--) {
                if (requirement.equals(id(gaps.path(n), "requirementId"))
                        && kind.equals(id(gaps.path(n), "expectedKind"))) gaps.remove(n);
            }
        }
        if (plan.path("questions").isEmpty())
            plan.put(
                    "state",
                    gaps.isEmpty() ? "ready" : selections.isEmpty() ? "missing" : "partial");
    }

    Object handle(Db03Actor a, String operation, JsonNode input) {
        String creationId = id(input, "creationId");
        if (PURPOSE.equals(operation)) {
            Fields.only(input, "creationId", "planId");
            return read(a, creationId, input.has("planId") ? id(input, "planId") : null);
        }
        if (!"creation.match".equals(operation)) throw Failure.invalid();
        var declaration = validate(input);
        var before = db.transaction(() -> guard(a, creationId, input));
        var candidates = retrieve(a, input, declaration);
        var offers = offers(a, candidates.items());
        var receipt =
                (ObjectNode)
                        access.command(
                                a,
                                operation,
                                input,
                                () -> {
                                    var checked = guard(a, creationId, input);
                                    var key = checked.key();
                                    if (!key.equals(before.key())
                                            || !java.util.Objects.equals(
                                                    checked.row(), before.row())) throw conflict();
                                    var base = checked.creation();
                                    String planId =
                                            Secrets.hash(
                                                    "match",
                                                    a.tenant(),
                                                    key.spaceId(),
                                                    a.actor(),
                                                    creationId,
                                                    id(input, "requestId"),
                                                    digest(input));
                                    long serial =
                                            checked.row() == null
                                                    ? 1
                                                    : checked.row().requirement_revision() + 1;
                                    var plan =
                                            object().put("creationId", creationId)
                                                    .put("planId", planId)
                                                    .put("requirementRevision", serial)
                                                    .put("ruleRevision", 1)
                                                    .put("revision", base.revision())
                                                    .put("draftRevision", base.draftRevision());
                                    plan.set("requirements", input.path("requirements"));
                                    new CapabilityPlan(plan)
                                            .solve(
                                                    input,
                                                    declaration,
                                                    key.spaceId(),
                                                    offers,
                                                    budget.available(a),
                                                    base.blocked(),
                                                    candidates.partial(),
                                                    candidates.questions());
                                    plan.put("query", Fields.string(input, "query"))
                                            .put("maxCostE8", expected(input, "maxCostE8"));
                                    if (input.has("needs")) plan.set("needs", input.path("needs"));
                                    else plan.putArray("needs");
                                    if (input.has("candidates"))
                                        plan.set("candidates", input.path("candidates"));
                                    if (!plan.path("needs").isEmpty()) confirmed(a, checked, plan);
                                    var stored = object();
                                    stored.set("plan", plan);
                                    base.blocked().stream()
                                            .sorted()
                                            .forEach(stored.putArray("blocked")::add);
                                    var evidence = stored.putArray("evidence");
                                    for (var item : candidates.items())
                                        evidence.addObject()
                                                .put("capabilityId", id(item, "capabilityId"))
                                                .put("stamp", digest(item))
                                                .set("ref", item.path("ref"));
                                    String content = access.putContent(a, PURPOSE, stored);
                                    changed(
                                            db.creation.write(
                                                    new CreationStore.MatchingRecord(
                                                            key.tenantId(),
                                                            key.spaceId(),
                                                            key.actor(),
                                                            key.creationId(),
                                                            key.identityEpoch(),
                                                            key.membershipEpoch(),
                                                            serial,
                                                            planId,
                                                            base.revision(),
                                                            base.draftRevision(),
                                                            content,
                                                            System.currentTimeMillis())));
                                    return object().put("planId", planId);
                                });
        return read(a, creationId, id(receipt, "planId"));
    }
}
