package io.mira.platform.creation;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.ids;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.expected;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.agents.AgentBrief;
import io.mira.platform.budget.Budget;
import io.mira.platform.content.Content;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Agents;

import java.util.List;
import java.util.Map;
import java.util.Set;

public final class Creation {
    private final CreationStore creationStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of("creation", Set.of("start", "read", "revise", "cancel", "generate", "accept"));
    private final Database db;
    private final Access access;
    private final Budget budget;
    private final ModelService models;
    private final Agents agents;
    private final Content content;

    public Creation(
            Database db,
            Access access,
            Budget budget,
            ModelService models,
            Agents agents,
            Content content) {
        this.db = db;
        this.creationStore = new CreationStore(this.db);
        this.access = access;
        this.budget = budget;
        this.models = models;
        this.agents = agents;
        this.content = content;
    }

    public Object handle(Actor a, String op, JsonNode in) {
        String key = Fields.id(in, "creationId");
        if ("creation.read".equals(op))
            return db.transaction(
                    () -> {
                        Fields.shape(in, "creationId");
                        access.require(a, op);
                        return progress(a, load(a, key));
                    });
        var receipt =
                (ObjectNode)
                        access.command(
                                a,
                                op,
                                op,
                                in,
                                ignored -> load(a, key),
                                () -> change(a, op, in, key));
        if ("creation.generate".equals(op) && "send".equals(in.path("step").asText()))
            send(a, receipt);
        return receipt;
    }

    private record Session(
            String key,
            CreationStore.CreationGetView row,
            ObjectNode state,
            Agents.CreationDraft base,
            Content.SkillDraft skill) {
        boolean expired() {
            long deadline =
                    "held".equals(row.billing())
                            ? found(row.send_deadline())
                            : Fields.positive(state.path("model"), "expiresMs");
            return System.currentTimeMillis() >= deadline;
        }

        boolean outdated() {
            if (skill != null) return SkillProposal.outdated(state, skill);
            return base != null && expected(state.path("draft"), "revision") != base.revision();
        }
    }

    private Agents.CreationDraft target(Actor a, ObjectNode state) {
        return switch (Fields.string(state, "kind")) {
            case "agent" -> {
                access.require(a, "agents.save");
                var draft = state.path("draft");
                yield agents.creationDraft(
                        a, Fields.id(draft, "agentId"), Fields.id(draft, "draftId"));
            }
            case "skill" -> {
                access.require(a, "skills.save");
                yield null;
            }
            case "mcp" -> {
                if (!access.config().capabilities().contains("onboarding"))
                    throw Failure.unavailable();
                access.require(a, "onboarding.verifyTools");
                if (!Enterprise.management(access.permissions(a)).containsKey("tools.manage"))
                    throw Failure.forbidden();
                yield null;
            }
            default -> throw Failure.invalid();
        };
    }

    private Session load(Actor a, String key) {
        var row =
                found(
                        creationStore.read(
                                new CreationStore.CreationGet(
                                        a.tenant(),
                                        space(a),
                                        a.actor(),
                                        key,
                                        a.identityEpoch(),
                                        access.member(a, space(a)))));
        var state = access.content(a, "creation", row.content_id());
        if (!row.kind().equals(state.path("kind").asText())
                || (row.origin_key() != null && row.billing() == null)) throw Failure.unavailable();
        return new Session(key, row, state, target(a, state), skillDraft(a, state));
    }

    public void verifySample(Actor a, String agent, JsonNode sample) {
        access.require(a, "creation.read");
        var origin = sample.path("origin");
        Fields.shape(origin, "creationId", "batch", "index");
        long index = Fields.expected(origin, "index");
        if (index >= 100) throw Failure.invalid();
        var status = progress(a, load(a, Fields.id(origin, "creationId")));
        var row = status.path("support").path("samples").path((int) index);
        if (!"agent".equals(status.path("kind").textValue())
                || !agent.equals(status.path("draft").path("agentId").textValue())
                || Fields.positive(origin, "batch") != status.path("batch").longValue()
                || !Set.of("ready", "completed").contains(status.path("state").asText())
                || !sample.path("question").equals(row.path("question"))
                || !sample.path("contains").equals(row.path("contains"))) throw Failure.mismatch();
    }

    public record Planning(
            long revision, long draftRevision, Set<String> blocked, JsonNode config) {}

    public Planning planning(Actor a, String key) {
        access.require(a, "creation.read");
        var session = load(a, key);
        if (session.base() == null || !"agent".equals(session.row().kind()))
            throw Failure.invisible();
        // The editor also treats an authorized, unchanged model answer as complete.
        var status = Fields.string(progress(a, session), "state");
        if (!Set.of("editing", "completed").contains(status)) throw conflict();
        var blocked =
                new java.util.HashSet<>(
                        AgentBrief.required(Fields.string(session.state(), "forbidden")));
        blocked.addAll(AgentBrief.restricted(session.base().config()));
        return new Planning(
                session.row().revision(),
                session.base().revision(),
                Set.copyOf(blocked),
                session.base().config());
    }

    private Content.SkillDraft skillDraft(Actor a, ObjectNode state) {
        return state.has("skillDraft")
                ? content.skillDraft(a, Fields.id(state.path("skillDraft"), "id"))
                : null;
    }

    private static String draftId(JsonNode state) {
        // MCP has no saved draft. Scope pending deliveries to the same reviewed request.
        if ("mcp".equals(state.path("kind").asText()))
            return "mcp:" + Secrets.digest(CreationProposal.goal(state));
        return state.has("skillDraft")
                ? Fields.id(state.path("skillDraft"), "id")
                : state.path("draft").path("draftId").textValue();
    }

    private static ObjectNode receipt(
            String key, long revision, ObjectNode state, Long batch, String origin) {
        var result = object().put("creationId", key).put("revision", revision);
        if (state.has("draft")) result.set("draft", state.path("draft"));
        if (state.has("skillDraft")) result.set("skillDraft", state.path("skillDraft"));
        if (batch != null) result.put("batch", batch).put("origin", origin);
        return result;
    }

    private ObjectNode append(
            Actor a,
            String key,
            long previous,
            ObjectNode state,
            String phase,
            Long batch,
            String origin) {
        String content = access.putContent(a, "creation", state);
        changed(
                creationStore.write(
                        new CreationStore.CreationAppend(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                key,
                                previous,
                                a.identityEpoch(),
                                access.member(a, space(a)),
                                Fields.string(state, "kind"),
                                phase,
                                content,
                                batch == null && "mcp".equals(state.path("kind").asText())
                                        ? null
                                        : draftId(state),
                                batch,
                                origin,
                                System.currentTimeMillis())));
        return receipt(key, previous + 1, state, batch, origin);
    }

    private ObjectNode change(Actor a, String op, JsonNode in, String key) {
        if ("creation.start".equals(op)) {
            var state = CreationProposal.initial(in);
            var base = target(a, state);
            if (base != null) {
                if (expected(state.path("draft"), "revision") != base.revision()) throw conflict();
                state.put(
                        "forbidden",
                        AgentBrief.limits(
                                base.config().path("brief").path("forbidden").asText(),
                                state.path("forbidden").asText(),
                                state.path("goal").asText()));
                state.set("base", CreationProposal.stamp(base));
            }
            var skill = skillDraft(a, state);
            if (skill != null) {
                if (SkillProposal.outdated(state, skill)) throw conflict();
                SkillProposal.remember(state, skill, Set.of());
            }
            return append(a, key, 0, state, "editing", null, null);
        }
        var session = load(a, key);
        var row = session.row();
        var state = session.state();
        revision(in, row.revision());
        if ("cancelled".equals(row.phase())) throw conflict();
        if ("creation.cancel".equals(op)) {
            write(in, "creationId");
            if ("held".equals(row.billing())) budget.releaseUnsent(a, found(row.origin_key()));
            return append(
                    a, key, row.revision(), state, "cancelled", row.batch(), row.origin_key());
        }
        if ("creation.revise".equals(op)) return revise(a, session, in);
        if (session.base() == null && session.skill() == null && !"mcp".equals(row.kind()))
            throw Failure.unavailable();
        if (session.outdated()) throw conflict();
        if ("creation.generate".equals(op)) {
            if ("prepare".equals(choice(in, "step", "prepare", "send")))
                return prepare(a, session, in);
            write(in, "creationId", "step", "batch");
            if (!"held".equals(row.billing())
                    || !row.batch().equals(Fields.positive(in, "batch"))
                    || session.expired()) throw conflict();
            authorize(a, state);
            return append(
                    a, key, row.revision(), state, "generating", row.batch(), row.origin_key());
        }
        if (!"creation.accept".equals(op)) throw Failure.invisible();
        return accept(a, session, in);
    }

    private ObjectNode revise(Actor a, Session session, JsonNode in) {
        var row = session.row();
        var state = session.state();
        if (session.skill() != null)
            write(
                    in,
                    "creationId",
                    "goal",
                    "forbidden",
                    "draftRevision",
                    "draftDigest",
                    "keepSuggestions");
        else if (session.base() == null) write(in, "creationId", "goal", "forbidden");
        else write(in, "creationId", "goal", "forbidden", "draftRevision");
        if ("sent".equals(row.billing())) throw new Failure(409, "DELIVERY_UNKNOWN");
        if (session.skill() != null) {
            SkillProposal.check(in, session.skill());
            SkillProposal.remember(state, session.skill(), Set.of());
            if (in.has("keepSuggestions")) {
                if (!Fields.bool(in, "keepSuggestions")
                        || !CreationProposal.goal(in).equals(CreationProposal.goal(state)))
                    throw Failure.invalid();
                var changes = SkillProposal.changes(answer(a, session), state, session.skill());
                return append(
                        a,
                        session.key(),
                        row.revision(),
                        state,
                        changes.isEmpty() ? "completed" : "generating",
                        row.batch(),
                        row.origin_key());
            }
        }
        if ("held".equals(row.billing())) budget.releaseUnsent(a, found(row.origin_key()));
        if (session.base() != null) {
            if (expected(in, "draftRevision") != session.base().revision()) throw conflict();
            var current = CreationProposal.stamp(session.base());
            for (String field : CreationProposal.FIELDS) {
                if (!current.path(field).equals(state.path("base").path(field))
                        && !ids(state, "confirmed", 3).contains(field))
                    ((ArrayNode) state.path("confirmed")).add(field);
            }
            ((ObjectNode) state.path("draft")).put("revision", session.base().revision());
            state.set("base", current);
        }
        state.remove("model");
        state.remove("focus");
        state.remove("skipped");
        state.remove("mcpAccepted");
        state.putArray("rejected");
        var goal = CreationProposal.goal(in);
        if ("mcp".equals(row.kind())) McpProposal.checkGoal(goal);
        if (session.base() != null)
            goal.put(
                    "forbidden",
                    AgentBrief.limits(
                            state.path("forbidden").asText(),
                            goal.path("forbidden").asText(),
                            goal.path("goal").asText()));
        state.setAll(goal);
        return append(a, session.key(), row.revision(), state, "editing", null, null);
    }

    private ObjectNode accept(Actor a, Session session, JsonNode in) {
        var row = session.row();
        var state = session.state();
        if ("mcp".equals(row.kind())) {
            write(in, "creationId", "batch", "mcpDecision");
            if (!Long.valueOf(Fields.positive(in, "batch")).equals(row.batch())) throw conflict();
            var advice = McpProposal.suggestion(answer(a, session), state);
            boolean apply = "apply".equals(choice(in, "mcpDecision", "apply", "reject"));
            if (apply && advice.has("requirement")) throw Failure.invalid();
            state.put("mcpAccepted", apply);
            return append(a, session.key(), row.revision(), state, "completed", row.batch(), row.origin_key());
        }
        if (session.skill() != null) {
            write(
                    in,
                    "creationId",
                    "batch",
                    "draftRevision",
                    "draftDigest",
                    "accepted",
                    "rejected");
            if (!Long.valueOf(Fields.positive(in, "batch")).equals(row.batch())) throw conflict();
            SkillProposal.check(in, session.skill());
            var changes = SkillProposal.changes(answer(a, session), state, session.skill());
            boolean done = SkillProposal.apply(a, content, in, state, session.skill(), changes);
            return append(
                    a,
                    session.key(),
                    row.revision(),
                    state,
                    done ? "completed" : "generating",
                    row.batch(),
                    row.origin_key());
        }
        write(in, "creationId", "batch", "draftRevision", "accepted", "rejected");
        var base = session.base();
        if (!Long.valueOf(Fields.positive(in, "batch")).equals(row.batch())
                || base.revision() != expected(in, "draftRevision")) throw conflict();
        var advice = CreationProposal.suggestions(answer(a, session), state, found(base));
        var values = advice.values();
        var choice = CreationProposal.decision(in, values);
        if (!choice.accepted().isEmpty()) {
            String title =
                    choice.accepted().contains("title")
                            ? Fields.string(values, "title")
                            : base.title();
            if (choice.accepted().contains("prompt"))
                base.config().set("prompt", values.path("prompt"));
            AgentBrief.update(
                    base.config(),
                    state,
                    advice.support(),
                    session.key(),
                    row.batch(),
                    choice.accepted().contains("instructions")
                            ? Fields.string(values, "instructions")
                            : null);
            if (title.isEmpty()) throw new Failure(409, "INCOMPLETE_DRAFT");
            var draft = (ObjectNode) state.path("draft");
            var save =
                    object().put("requestId", Fields.id(in, "requestId"))
                            .put("title", title)
                            .put("agentId", Fields.id(draft, "agentId"))
                            .put("draftId", Fields.id(draft, "draftId"))
                            .put("expectedRevision", base.revision());
            save.set("config", base.config());
            long next = agents.saveCreation(a, save);
            draft.put("revision", next);
            state.set(
                    "base",
                    CreationProposal.stamp(
                            new Agents.CreationDraft(title, next, base.config())));
            var confirmed = ids(state, "confirmed", 3);
            choice.accepted().stream()
                    .filter(field -> !confirmed.contains(field))
                    .forEach(((ArrayNode) state.path("confirmed"))::add);
        }
        choice.rejected().forEach(((ArrayNode) state.path("rejected"))::add);
        return append(
                a,
                session.key(),
                row.revision(),
                state,
                choice.finished(values) ? "completed" : "generating",
                row.batch(),
                row.origin_key());
    }

    private static ModelService.Binding binding(Actor a, JsonNode state, JsonNode model) {
        return new ModelService.Binding(
                space(a),
                state.has("draft") ? Fields.id(state.path("draft"), "agentId") : "",
                Fields.id(model, "modelId"),
                Fields.positive(model, "modelVersion"));
    }

    private ModelService.Binding authorize(Actor a, JsonNode state) {
        access.require(a, "creation.generate");
        access.require(a, "models.use");
        var model = state.path("model");
        var binding = binding(a, state, model);
        if (models.authorize(a, binding, "creation").revision() != Fields.positive(model, "grant"))
            throw Failure.forbidden();
        return binding;
    }

    private ObjectNode prepare(Actor a, Session session, JsonNode in) {
        var row = session.row();
        var state = session.state();
        if (state.has("draft") && in.has("focus")) {
            write(in, "creationId", "step", "modelId", "modelVersion", "focus");
            state.put("focus", choice(in, "focus", "instructions"));
        } else {
            write(in, "creationId", "step", "modelId", "modelVersion");
            state.remove("focus");
        }
        access.require(a, "models.use");
        var binding = binding(a, state, in);
        var grant = models.authorize(a, binding, "creation");
        var model =
                found(
                        creationStore.read(
                                new CreationStore.CreationModel(
                                        a.tenant(), binding.id(), binding.version())));
        // A new creation number cannot bypass a pending delivery of the same draft.
        var pending =
                creationStore.read(
                        new CreationStore.CreationPending(
                                a.tenant(),
                                space(a),
                                a.actor(),
                                binding.agent().isEmpty() ? null : binding.agent(),
                                draftId(state)));
        if (pending != null) {
            if ("sent".equals(pending.state())) throw new Failure(409, "DELIVERY_UNKNOWN");
            if (System.currentTimeMillis() < found(pending.send_deadline())) throw conflict();
            budget.releaseUnsent(a, pending.origin_key());
        }
        if (models.remainingInput(a, binding, CreationProposal.prompt(state)) < 0)
            throw new Failure(422, "CONTEXT_LIMIT");
        long batch = row.revision() + 1;
        String origin =
                Secrets.hash(
                        "creation",
                        a.tenant(),
                        space(a),
                        a.actor(),
                        session.key(),
                        Long.toString(batch));
        budget.reserveModel(
                a,
                origin,
                "creation",
                model.context_limit(),
                grant.target().unitE8(),
                new Budget.Usage(
                        null,
                        null,
                        binding.agent().isEmpty() ? null : binding.agent(),
                        binding.id()));
        state.putObject("model")
                .put("modelId", binding.id())
                .put("modelVersion", binding.version())
                .put("grant", grant.revision())
                .put("processor", model.target_ref())
                .put("expiresMs", System.currentTimeMillis() + 900_000L);
        state.putArray("rejected");
        state.remove("skipped");
        state.remove("mcpAccepted");
        return append(a, session.key(), row.revision(), state, "reserved", batch, origin);
    }

    private ModelService.Binding recheck(Actor a, Session session, JsonNode receipt) {
        var row = session.row();
        if (row.revision() != Fields.positive(receipt, "revision")
                || !Fields.id(receipt, "origin").equals(row.origin_key())
                || !"generating".equals(row.phase())
                || session.outdated()
                || session.expired()) throw conflict();
        return authorize(a, session.state());
    }

    private void send(Actor a, JsonNode receipt) {
        String key = Fields.id(receipt, "creationId");
        // A confirmed command may resume only before its durable model delivery exists.
        var pending =
                db.transaction(
                        () -> {
                            var session = load(a, key);
                            if (session.row().revision() != Fields.positive(receipt, "revision")
                                    || !"held".equals(session.row().billing())) return null;
                            return Map.entry(
                                    recheck(a, session, receipt),
                                    CreationProposal.prompt(session.state()));
                        });
        if (pending == null) return;
        try {
            models.generate(
                    a,
                    Fields.id(receipt, "origin"),
                    "creation",
                    pending.getKey(),
                    pending.getValue(),
                    () -> recheck(a, load(a, key), receipt));
        } catch (Failure failure) {
            if (!Set.of("DELIVERY_UNKNOWN", "UPSTREAM_INVALID").contains(failure.code))
                throw failure;
        }
    }

    private ObjectNode answer(Actor a, Session session) {
        return answer(a, session, false);
    }

    private ObjectNode answer(Actor a, Session session, boolean preview) {
        var row = session.row();
        if ((!"generating".equals(row.phase()) && !(preview && "completed".equals(row.phase())))
                || !"done".equals(row.delivery())
                || !"settled".equals(row.billing())
                || session.expired()) throw conflict();
        authorize(a, session.state());
        var output = access.content(a, "generation", found(row.response_id()));
        return CreationProposal.parse(Fields.string(output, "answer"));
    }

    private ObjectNode progress(Actor a, Session session) {
        var row = session.row();
        var state = session.state();
        var result = receipt(session.key(), row.revision(), state, row.batch(), row.origin_key());
        result.put("kind", row.kind()).setAll(CreationProposal.goal(state));
        result.set("confirmed", state.path("confirmed"));
        if (state.has("focus")) result.set("focus", state.path("focus"));
        if (state.has("skillDraft")) result.set("preserved", state.path("preserved"));
        if (row.origin_key() != null) {
            var model = state.path("model");
            var call =
                    result.putObject("call")
                            .put("modelId", Fields.id(model, "modelId"))
                            .put("modelVersion", Fields.positive(model, "modelVersion"))
                            .put("processor", Fields.id(model, "processor"))
                            .put("payer", a.actor())
                            .put("space", space(a))
                            .put("billing", row.billing())
                            .put("maxE8", row.max_e8())
                            .put(
                                    "expiresMs",
                                    "held".equals(row.billing())
                                            ? found(row.send_deadline()).longValue()
                                            : Fields.positive(model, "expiresMs"));
            call.putArray("fields").add("goal").add("forbidden");
            if ("settled".equals(row.billing())) call.put("amountE8", found(row.amount_e8()));
        }
        if ("cancelled".equals(row.phase())) return result.put("state", "cancelled");
        if ("sent".equals(row.billing()))
            return result.put("state", "sent".equals(row.delivery()) ? "generating" : "unknown");
        if (session.outdated()) return result.put("state", "changed");
        boolean mcpAccepted = state.path("mcpAccepted").asBoolean();
        if ("editing".equals(row.phase())
                || "completed".equals(row.phase())
                        && ((session.base() == null && !mcpAccepted) || session.expired()))
            return result.put("state", row.phase());
        if (session.expired()) return result.put("state", "expired");
        if ("held".equals(row.billing())) return result.put("state", "reserved");
        try {
            var answer = answer(a, session, true);
            if ("mcp".equals(row.kind())) {
                result.set("mcpSuggestion", McpProposal.suggestion(answer, state));
                return result.put("state", mcpAccepted ? "completed" : "ready");
            }
            if (session.skill() != null) {
                var changes = SkillProposal.changes(answer, state, session.skill());
                if (changes.isEmpty()) return result.put("state", "completed");
                result.set("fileSuggestions", changes);
                return result.put("state", "ready");
            }
            var advice = CreationProposal.suggestions(answer, state, found(session.base()));
            if (!advice.support().isEmpty()) result.set("support", advice.support());
            var values = advice.values();
            if ("completed".equals(row.phase()) || values.isEmpty())
                return result.put("state", "completed");
            // A focused suggestion temporarily replaces the displayed confirmation only.
            if (state.has("focus"))
                ids(state, "confirmed", 3).stream()
                        .filter(field -> !values.has(field))
                        .forEach(result.putArray("confirmed")::add);
            result.set("suggestions", values);
            return result.put("state", "ready");
        } catch (Failure invalid) {
            return result.put("state", "failed");
        }
    }

    public record PlanScope(
            String tenant,
            String spaceId,
            String actor,
            String creationId,
            long identityEpoch,
            long membershipEpoch) {}

    public PlanScope planScope(Actor a, String id) {
        return new PlanScope(
                a.tenant(), space(a), a.actor(), id, a.identityEpoch(), access.member(a, space(a)));
    }

    public Projections.MatchingLatestView latestPlan(PlanScope scope) {
        return creationStore.read(
                new CreationStore.MatchingLatest(
                        scope.tenant(),
                        scope.spaceId(),
                        scope.actor(),
                        scope.creationId(),
                        scope.identityEpoch(),
                        scope.membershipEpoch()));
    }

    public List<Projections.CreationAdoptionsView> adoptions(PlanScope scope, String plan) {
        return creationStore.list(
                new CreationStore.CreationAdoptions(
                        scope.tenant(), scope.spaceId(), scope.actor(), scope.creationId(), plan));
    }

    public Projections.CreationConfirmedView confirmed(
            PlanScope scope, String requirement, String kind) {
        return creationStore.read(
                new CreationStore.CreationConfirmed(
                        scope.tenant(),
                        scope.spaceId(),
                        scope.actor(),
                        scope.creationId(),
                        scope.identityEpoch(),
                        scope.membershipEpoch(),
                        requirement,
                        kind));
    }

    public void recordPlan(
            PlanScope scope, long serial, String plan, Planning base, String content) {
        changed(
                creationStore.write(
                        new CreationStore.MatchingRecord(
                                scope.tenant(),
                                scope.spaceId(),
                                scope.actor(),
                                scope.creationId(),
                                scope.identityEpoch(),
                                scope.membershipEpoch(),
                                serial,
                                plan,
                                base.revision(),
                                base.draftRevision(),
                                content,
                                System.currentTimeMillis())));
    }
}
