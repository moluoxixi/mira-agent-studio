package io.mira.platform.creation;

import static io.mira.platform.core.Secrets.digest;
import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.only;
import static io.mira.platform.release.DependencyCheck.matched;
import static io.mira.platform.release.DependencyCheck.projection;
import static io.mira.platform.release.DependencyCheck.reference;
import static io.mira.platform.release.DependencyCheck.scopeDigest;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.agents.ToolBinding;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.core.Database;
import io.mira.platform.creation.CreationStore.CreationDependencyView;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.release.Agents;
import io.mira.platform.release.DependencyCheck;
import io.mira.platform.release.DependencyCheck.Review;
import io.mira.platform.release.Deployments;

import java.util.List;
import java.util.Map;
import java.util.Set;

public final class CreationDependencies {
    private final Deployments deployments;
    private final CreationStore creationStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of("creation", Set.of("requestDependency", "resume"));
    private static final String SCOPE = "creation-dependency";
    private static final String RESULT = "creation-delivery";
    private static final String RESUME = "creation.resume";
    private static final String REQUEST = "creation.requestDependency";
    private static final Set<String> OWNER =
            Set.of("agents.save", "agents.draft", "creation.read", RESUME, REQUEST);
    private final Database db;
    private final Access access;
    private final Agents agents;

    @FunctionalInterface
    public interface Plans {
        ObjectNode current(Actor a, String creationId, String planId);
    }

    private final Plans plans;
    private final Capabilities capabilities;
    private final Enterprise enterprise;

    public CreationDependencies(
            Database db,
            Access access,
            Agents agents,
            Plans plans,
            Capabilities capabilities,
            Enterprise enterprise,
            Deployments deployments) {
        this.deployments = deployments;
        this.db = db;
        this.creationStore = new CreationStore(this.db);
        this.access = access;
        this.agents = agents;
        this.plans = plans;
        this.capabilities = capabilities;
        this.enterprise = enterprise;
    }

    private record Root(
            long membership,
            CreationStore.CreationGetView row,
            ObjectNode state,
            ObjectNode draft,
            Agents.CreationDraft base) {}

    private record Current(Root root, ObjectNode plan) {}

    private record Ticket(CreationDependencyView row, boolean owner, boolean worker) {}

    private record Comparison(Root root, ObjectNode binding, String previewDigest) {}

    private record Adopted(long creationRevision, long draftRevision) {}

    private static boolean active(CreationDependencyView row) {
        return Set.of("assigned", "requirement", "submitted").contains(row.phase());
    }

    private Root root(Actor a, String creationId) {
        long membership = access.member(a, space(a));
        var row =
                found(
                        creationStore.read(
                                new CreationStore.CreationGet(
                                        a.tenant(),
                                        space(a),
                                        a.actor(),
                                        creationId,
                                        a.identityEpoch(),
                                        membership)));
        if (!"agent".equals(row.kind())) throw Failure.invisible();
        access.require(a, "creation.read");
        access.require(a, "agents.save");
        var state = access.content(a, "creation", row.content_id());
        if (!(state.path("draft") instanceof ObjectNode draft)) throw Failure.invisible();
        return new Root(
                membership,
                row,
                state,
                draft,
                agents.creationDraft(a, id(draft, "agentId"), id(draft, "draftId")));
    }

    // The matching service validates the full adoption chain for the requested plan.
    private Current current(Actor a, String creationId, String planId) {
        var root = root(a, creationId);
        var plan = plans.current(a, creationId, planId);
        if (!plan.path("requirements").path("confirmed").asBoolean()
                || root.draft.path("revision").asLong(-1) != root.base.revision()) throw conflict();
        return new Current(root, plan);
    }

    private boolean workerRights(String kind, java.util.function.Predicate<String> can) {
        if (!can.test(RESUME) || !can.test(REQUEST) || !can.test("capabilities.describe"))
            return false;
        if ("skill".equals(kind)) return can.test("skills.save") && can.test("skills.list");
        return enterprise != null
                && access.config().capabilities().contains("onboarding")
                && can.test("onboarding.verifyTools")
                && can.test("onboarding.readResult")
                && can.test("enterprise.read")
                && (can.test("enterprise.tools.manage")
                        || !can.test("enterprise.policy.manage") && can.test("enterprise.admin"));
    }

    private Projections.GrantMemberView worker(Actor a, String assignee, String kind) {
        var member = found(deployments.eligibleMember(a.tenant(), space(a), assignee));
        if (!workerRights(
                kind, right -> access.configuredForMember(a.tenant(), assignee, Set.of(right))))
            throw Failure.forbidden();
        if (a.actor().equals(assignee) && !workerRights(kind, access.permissions(a)::contains))
            throw Failure.forbidden();
        return member;
    }

    private void requireWorker(Actor a, CreationDependencyView row) {
        var person = worker(a, row.assignee(), row.kind());
        if (person.identity_epoch() != row.assignee_epoch()
                || person.membership_epoch() != row.assignee_membership())
            throw Failure.invisible();
    }

    private Ticket load(Actor a, String dependencyId) {
        var row =
                found(
                        creationStore.read(
                                new CreationStore.CreationDependency(
                                        a.tenant(), space(a), dependencyId)));
        long membership = access.member(a, space(a));
        boolean owner =
                a.actor().equals(row.author())
                        && a.identityEpoch() == row.author_epoch()
                        && membership == row.author_membership();
        boolean worker =
                a.actor().equals(row.assignee())
                        && a.identityEpoch() == row.assignee_epoch()
                        && membership == row.assignee_membership();
        if (!owner && !worker) throw Failure.invisible();
        if (owner) root(a, row.creation_id());
        else requireWorker(a, row);
        return new Ticket(row, owner, worker);
    }

    private void origin(Actor a, CreationDependencyView row) {
        var creator = found(deployments.eligibleMember(a.tenant(), space(a), row.author()));
        if (creator.identity_epoch() != row.author_epoch()
                || creator.membership_epoch() != row.author_membership()) throw Failure.invisible();
        if (!access.configuredForMember(a.tenant(), row.author(), OWNER)) throw Failure.invisible();
        var parent =
                found(
                        creationStore.read(
                                new CreationStore.CreationGet(
                                        a.tenant(),
                                        space(a),
                                        row.author(),
                                        row.creation_id(),
                                        row.author_epoch(),
                                        row.author_membership())));
        if ("cancelled".equals(parent.phase())) throw Failure.invisible();
        requireWorker(a, row);
    }

    private boolean taken(
            Actor a, String creation, String plan, String requirement, String kind) {
        return creationStore.read(
                        new CreationStore.CreationOpenDependency(
                                a.tenant(), space(a), a.actor(), creation, plan, requirement, kind))
                != null;
    }

    private ObjectNode assign(Actor a, JsonNode input) {
        write(
                input,
                "step",
                "creationId",
                "planId",
                "requirementId",
                "kind",
                "assignee",
                "requirementRevision");
        String creationId = id(input, "creationId");
        String planId = id(input, "planId");
        String assignee = id(input, "assignee");
        String key = id(input, "requirementId");
        String kind = choice(input, "kind", "skill", "tool", "service");
        var current = current(a, creationId, planId);
        revision(input, current.root.row.revision());
        var plan = current.plan;
        long requirementRevision = Fields.positive(input, "requirementRevision");
        if (requirementRevision != plan.path("requirementRevision").asLong()) throw conflict();
        var item = matched(plan, key, kind);
        var worker = worker(a, assignee, kind);
        if (taken(a, creationId, planId, key, kind)) throw conflict();
        String dependencyId = Database.id();
        changed(
                creationStore.write(
                        new CreationStore.CreationAssign(
                                a.tenant(),
                                space(a),
                                dependencyId,
                                a.actor(),
                                a.identityEpoch(),
                                current.root.membership,
                                creationId,
                                plan.path("revision").asLong(),
                                plan.path("draftRevision").asLong(),
                                planId,
                                key,
                                requirementRevision,
                                kind,
                                assignee,
                                worker.identity_epoch(),
                                worker.membership_epoch(),
                                access.putContent(a, SCOPE, projection(item)),
                                scopeDigest(plan, item),
                                System.currentTimeMillis())));
        return object().put("dependencyId", dependencyId)
                .put("revision", 1)
                .put("phase", "assigned");
    }

    private void gaps(Actor a, String creationId, String planId, ObjectNode result) {
        var current = current(a, creationId, planId);
        result.put("planId", planId)
                .put("revision", current.root.row.revision())
                .put("requirementRevision", current.plan.path("requirementRevision").asLong());
        var gaps = result.putArray("gaps");
        var occupied = new java.util.HashSet<String>();
        for (var open :
                creationStore.list(
                        new CreationStore.CreationOpenGaps(
                                a.tenant(), space(a), a.actor(), creationId, planId)))
            occupied.add(open.requirement_id() + "/" + open.kind());
        for (var gap : current.plan.path("gaps")) {
            if (!DependencyCheck.eligible(gap)) continue;
            String key = id(gap, "requirementId");
            String kind = Fields.string(gap, "expectedKind");
            if (occupied.contains(key + "/" + kind)) continue;
            var value =
                    gaps.addObject()
                            .put("requirementId", key)
                            .put("expectedKind", kind)
                            .put("reason", gap.path("reason").asText());
            value.set("scope", projection(matched(current.plan, key, kind)));
        }
    }

    private ObjectNode page(Actor a, JsonNode in) {
        String after = in.has("afterId") ? id(in, "afterId") : "";
        boolean own = in.has("creationId");
        long membership = access.member(a, space(a));
        var permissions = access.permissions(a);
        var result = object();
        List<CreationStore.CreationAssigneePageView> rows;
        if (own) {
            only(in, "creationId", "planId", "afterId");
            String creationId = id(in, "creationId");
            root(a, creationId);
            result.put("creationId", creationId);
            rows =
                    creationStore.list(
                            new CreationStore.CreationAuthorPage(
                                    a.tenant(),
                                    space(a),
                                    a.actor(),
                                    creationId,
                                    a.identityEpoch(),
                                    membership,
                                    after));
            if (in.has("planId")) gaps(a, creationId, id(in, "planId"), result);
        } else {
            only(in, "inbox", "afterId");
            if (!Fields.bool(in, "inbox")) throw Failure.invalid();
            rows =
                    creationStore.list(
                            new CreationStore.CreationAssigneePage(
                                    a.tenant(),
                                    space(a),
                                    a.actor(),
                                    a.identityEpoch(),
                                    membership,
                                    after));
        }
        var items = result.putArray("items");
        for (var value : rows.subList(0, Math.min(rows.size(), 20))) {
            if (!own
                    && (!workerRights(value.kind(), permissions::contains)
                            || !access.configuredForMember(a.tenant(), value.author(), OWNER)))
                continue;
            items.addObject()
                    .put("dependencyId", value.dependency_id())
                    .put("revision", value.revision())
                    .put("phase", value.phase())
                    .put("kind", value.kind());
        }
        if (rows.size() > 20) result.put("next", rows.get(19).dependency_id());
        return result;
    }

    private Review evidence(Actor a, JsonNode ref) {
        var description = capabilities.describe(a, ref);
        if ("skill".equals(ref.path("kind").asText()))
            return new Review(ref, description, null, null);
        var endpoint = found(enterprise).requireEndpoint(a.tenant());
        var request =
                db.transaction(
                        () -> {
                            access.require(a, "onboarding.readResult");
                            access.require(a, "enterprise.read");
                            var body =
                                    endpoint.context(a)
                                            .put("identityEpoch", a.identityEpoch())
                                            .put("membershipEpoch", access.member(a, space(a)))
                                            .put("op", "readResult");
                            body.putObject("input")
                                    .put("serviceId", id(ref, "serviceId"))
                                    .put("version", Fields.positive(ref, "serviceVersion"));
                            return body;
                        });
        return DependencyCheck.reviewed(
                ref, description, endpoint.post("onboarding", Json.bytes(request)));
    }

    // Gateway I/O is outside the writer transaction. Compare the returned evidence against the live
    // row on re-entry.
    private Review prepare(Actor a, JsonNode in, String step) {
        var ref =
                db.transaction(
                        () -> {
                            access.require(a, RESUME);
                            if (!"read".equals(step)) access.require(a, REQUEST);
                            var ticket = load(a, id(in, "dependencyId"));
                            var row = ticket.row;
                            if (!active(row)) return null;
                            if ("submit".equals(step)
                                    && ticket.worker
                                    && !"submitted".equals(row.phase())) {
                                origin(a, row);
                                return reference(in.path("ref"), row.kind());
                            }
                            if (!ticket.owner
                                    || !"submitted".equals(row.phase())
                                    || !Set.of("accept", "read").contains(step)) return null;
                            var receipt = access.content(a, RESULT, found(row.result_ref()));
                            return reference(receipt.path("ref"), row.kind());
                        });
        return ref == null ? null : evidence(a, ref);
    }

    private Comparison compare(Actor a, CreationDependencyView row, Review proof) {
        var current = current(a, row.creation_id(), row.plan_id());
        var plan = current.plan;
        var item = matched(plan, row.requirement_id(), row.kind());
        if (!scopeDigest(plan, item).equals(row.scope_digest())
                || row.creation_revision() != plan.path("revision").asLong()
                || row.draft_revision() != plan.path("draftRevision").asLong()) throw conflict();
        origin(a, row);
        access.require(a, "capabilities.describe");
        if (!proof.description().path("access").path("bind").asBoolean()
                || !digest(proof.key())
                        .equals(digest(access.content(a, RESULT, found(row.result_ref())))))
            throw Failure.invisible();
        var requirements = SkillRequirements.read(plan.path("requirements"));
        var root = current.root;
        ObjectNode binding = null;
        if ("skill".equals(row.kind())) {
            var local = capabilities.local(a, proof.ref());
            if (!local.path("access").path("bind").asBoolean()
                    || !local.path("definition")
                            .path("digest")
                            .equals(proof.description().path("definition").path("digest")))
                throw Failure.invisible();
            var pin =
                    object().put("id", id(proof.ref(), "id"))
                            .put("version", Fields.positive(proof.ref(), "version"));
            DependencyCheck.skill(
                    requirements,
                    row.requirement_id(),
                    agents.dependencySkill(a, pin),
                    root.base.config());
        } else {
            access.require(a, "onboarding.readResult");
            access.require(a, "enterprise.read");
            binding = DependencyCheck.binding(a, requirements, item, proof);
        }
        String previewDigest =
                digest(
                        JsonNodeFactory.instance
                                .arrayNode()
                                .add(row.dependency_id())
                                .add(row.revision())
                                .add(row.scope_digest())
                                .add(proof.key())
                                .add(root.base.revision())
                                .add(root.row.revision()));
        return new Comparison(root, binding, previewDigest);
    }

    private ObjectNode detail(Actor a, String dependencyId, Review proof) {
        var ticket = load(a, dependencyId);
        var row = ticket.row;
        if (!ticket.owner) origin(a, row);
        var data =
                object().put("dependencyId", dependencyId)
                        .put("phase", row.phase())
                        .put("revision", row.revision())
                        .put("kind", row.kind())
                        .put("worker", ticket.worker)
                        .put("owner", ticket.owner)
                        .put("check", active(row) ? "pending" : "closed");
        data.set("scope", access.content(a, SCOPE, row.scope_ref()));
        if (row.reason() != null) data.put("reason", row.reason());
        if (!ticket.owner) return data;
        data.put("creationId", row.creation_id())
                .put("planId", row.plan_id())
                .put("requirementId", row.requirement_id())
                .put("assignee", row.assignee());
        if (!active(row)) return data;
        try {
            if ("submitted".equals(row.phase())) {
                var comparison = compare(a, row, found(proof));
                var definition = proof.description().path("definition");
                var result =
                        data.putObject("result").put("previewDigest", comparison.previewDigest);
                result.set("ref", proof.ref());
                result.set("title", definition.path("title"));
                result.set("digest", definition.path("digest"));
                if (comparison.binding != null)
                    result.set("fields", comparison.binding.path("fields"));
                data.put("check", "confirmed");
            } else {
                var plan = current(a, row.creation_id(), row.plan_id()).plan;
                if (!scopeDigest(plan, matched(plan, row.requirement_id(), row.kind()))
                        .equals(row.scope_digest())) throw conflict();
            }
        } catch (Failure error) {
            data.put("check", error.status == 409 ? "changed" : "unavailable");
        }
        return data;
    }

    private Adopted adopt(Actor a, CreationDependencyView row, Review proof, JsonNode in) {
        var comparison = compare(a, row, proof);
        var root = comparison.root;
        if (!Fields.string(in, "previewDigest").equals(comparison.previewDigest)
                || root.base.title().isBlank()) throw conflict();
        var config = root.base.config();
        if (comparison.binding != null) {
            if (!(config.path("tools") instanceof ArrayNode tools)
                    || ToolBinding.find(config, ToolBinding.key(comparison.binding)) != null)
                throw conflict();
            tools.add(comparison.binding);
            try {
                ToolBinding.validateAll(tools);
            } catch (Failure badCombination) {
                throw conflict();
            }
        } else {
            var pin =
                    object().put("id", id(proof.ref(), "id"))
                            .put("version", Fields.positive(proof.ref(), "version"));
            var skills =
                    config.has("skills")
                            ? (ArrayNode) config.path("skills")
                            : config.putArray("skills");
            for (var skill : skills) if (skill.path("id").equals(pin.path("id"))) throw conflict();
            skills.add(pin);
        }
        String draftId = id(root.draft, "draftId");
        var save =
                object().put("requestId", id(in, "requestId"))
                        .put("agentId", id(root.draft, "agentId"))
                        .put("draftId", draftId)
                        .put("expectedRevision", root.base.revision())
                        .put("title", root.base.title());
        save.set("config", config);
        long next = agents.saveCreation(a, save);
        root.draft.put("revision", next);
        root.state.set("base", CreationProposal.stamp(root.base));
        var parent = root.row;
        changed(
                creationStore.write(
                        new CreationStore.CreationAppend(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                row.creation_id(),
                                parent.revision(),
                                a.identityEpoch(),
                                root.membership,
                                "agent",
                                parent.phase(),
                                access.putContent(a, "creation", root.state),
                                draftId,
                                parent.batch(),
                                parent.origin_key(),
                                System.currentTimeMillis())));
        return new Adopted(parent.revision() + 1, next);
    }

    private ObjectNode change(Actor a, JsonNode in, String step, Review proof) {
        access.require(a, RESUME);
        if ("assign".equals(step)) return assign(a, in);
        String dependencyId = id(in, "dependencyId");
        var ticket = load(a, dependencyId);
        var row = ticket.row;
        long next = revision(in, row.revision());
        if (!active(row)) throw conflict();
        String phase;
        String reason = null;
        String result = row.result_ref();
        Adopted adopted = null;
        if ("submit".equals(step) || "return".equals(step)) {
            if (!ticket.worker) throw Failure.invisible();
            origin(a, row);
            if ("submitted".equals(row.phase())) throw conflict();
            write(in, "step", "dependencyId", "submit".equals(step) ? "ref" : "reason");
            if ("return".equals(step)) {
                reason = choice(in, "reason", "no_interface", "needs_definition", "outside_scope");
                if ("no_interface".equals(reason)
                        && ("skill".equals(row.kind()) || "requirement".equals(row.phase())))
                    throw Failure.invalid();
                phase = "no_interface".equals(reason) ? "requirement" : "returned";
            } else {
                if (proof == null || !digest(in.path("ref")).equals(digest(proof.ref())))
                    throw conflict();
                access.require(a, "capabilities.describe");
                if ("skill".equals(row.kind())) capabilities.local(a, proof.ref());
                result = access.putContent(a, RESULT, proof.key());
                phase = "submitted";
            }
        } else {
            if (!ticket.owner) throw Failure.invisible();
            if ("accept".equals(step)) {
                write(in, "step", "dependencyId", "previewDigest");
                if (proof == null || !"submitted".equals(row.phase())) throw conflict();
                adopted = adopt(a, row, proof, in);
                phase = "accepted";
            } else {
                write(in, "step", "dependencyId");
                if ("decline".equals(step) && !"submitted".equals(row.phase())) throw conflict();
                phase = "decline".equals(step) ? "declined" : "cancelled";
            }
        }
        changed(
                creationStore.write(
                        new CreationStore.CreationAdvance(
                                phase,
                                result,
                                reason,
                                adopted == null ? null : adopted.creationRevision,
                                adopted == null ? null : adopted.draftRevision,
                                System.currentTimeMillis(),
                                a.tenant(),
                                space(a),
                                dependencyId,
                                row.revision())));
        var receipt =
                object().put("dependencyId", dependencyId)
                        .put("phase", phase)
                        .put("revision", next);
        if (adopted != null)
            receipt.put("draftRevision", adopted.draftRevision)
                    .put("creationRevision", adopted.creationRevision);
        return receipt;
    }

    private Review preview(Actor a, JsonNode in) {
        try {
            return prepare(a, in, "read");
        } catch (Failure unavailable) {
            return null;
        }
    }

    public Object handle(Actor a, String op, JsonNode input) {
        if (a.node() || a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        if (RESUME.equals(op)) {
            if (!input.has("dependencyId"))
                return db.transaction(
                        () -> {
                            access.require(a, op);
                            return page(a, input);
                        });
            Fields.shape(input, "dependencyId");
            var proof = preview(a, input);
            return db.transaction(
                    () -> {
                        access.require(a, op);
                        return detail(a, id(input, "dependencyId"), proof);
                    });
        }
        if (!REQUEST.equals(op)) throw Failure.invisible();
        String step =
                choice(input, "step", "assign", "submit", "return", "cancel", "decline", "accept");
        var proof = Set.of("submit", "accept").contains(step) ? prepare(a, input, step) : null;
        return access.command(
                a,
                op,
                op,
                input,
                receipt -> {
                    access.require(a, RESUME);
                    load(a, id(receipt, "dependencyId"));
                },
                () -> change(a, input, step, proof));
    }
}
