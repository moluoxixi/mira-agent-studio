package io.mira.platform.release;

import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashSet;
import java.util.Set;

/** Trials and reviews consume the author's frozen decision and the exact bindings on this draft. */
public final class AgentPlan {
    public interface History {
        Projections.MatchingDraftView pinned(Actor a, String author, String draft);

        boolean current(Actor a, String author, Projections.MatchingDraftView pin);
    }

    private final ReleaseStore releaseStore;
    private final Access access;
    private final Budget budget;
    private final Enterprise enterprise;
    private final History history;

    AgentPlan(
            BoundStatements db,
            Access access,
            Budget budget,
            Enterprise enterprise,
            History history) {
        releaseStore = new ReleaseStore(db);
        this.access = access;
        this.budget = budget;
        this.enterprise = enterprise;
        this.history = history;
    }

    private static Failure changed() {
        return new Failure(409, "MATCH_PLAN_CHANGED");
    }

    private static Failure missing() {
        return new Failure(409, "MATCH_REQUIREMENTS_MISSING");
    }

    public static boolean hasSkill(JsonNode config, JsonNode ref) {
        for (var item : config.path("skills"))
            if (ref.path("id").equals(item.path("id"))
                    && ref.path("version").equals(item.path("version"))) return true;
        return false;
    }

    String evidence(Actor a, Projections.DraftRevision draft, JsonNode config) {
        if (!access.config().capabilities().contains("creation")) return "";
        String actor =
                draft instanceof ReleaseStore.AgentCandidateView review
                        ? review.author()
                        : ((ReleaseStore.AgentDraftView) draft).author();
        var pin = history.pinned(a, actor, draft.draft_id());
        if (pin == null) return "";
        var member = releaseStore.read(new ReleaseStore.GrantMember(a.tenant(), space(a), actor));
        if (member == null
                || member.identity_epoch() != pin.identity_epoch()
                || member.membership_epoch() != pin.membership_epoch()
                || pin.draft_revision() != draft.draft_rev()
                || !access.configuredForMember(
                        a.tenant(),
                        actor,
                        Set.of(
                                "agents.save",
                                "creation.plan",
                                "capabilities.search",
                                "capabilities.describe"))) throw changed();
        if (!history.current(a, actor, pin)) throw changed();
        var record = access.content(a, "creation.plan", pin.content_id());
        var plan = record.path("plan");
        if (!pin.plan_id().equals(id(plan, "planId")) || !record.path("blocked").isArray())
            throw changed();
        if (!"ready".equals(plan.path("state").asText())) throw missing();
        if (expected(plan, "costE8") > budget.available(a)) throw changed();
        var requirements = SkillRequirements.read(plan.path("requirements"));
        var denied = new HashSet<String>();
        record.path("blocked").forEach(rule -> denied.add(rule.asText()));
        for (var row : requirements.items()) denied.addAll(row.forbidden());
        for (var tool : config.path("tools"))
            if (denied.contains(tool.path("policy").path("action").asText())) throw changed();
        for (var selection : plan.path("selections")) {
            var ref = selection.path("ref");
            if ("skill".equals(ref.path("kind").asText()) && !hasSkill(config, ref))
                throw changed();
            if ("service".equals(ref.path("kind").asText())
                    && Fields.list(config, "tools", 32).stream()
                            .noneMatch(
                                    t ->
                                            ref.path("id").equals(t.path("serviceId"))
                                                    && ref.path("version").equals(t.path("version"))
                                                    && selection
                                                            .path("digest")
                                                            .equals(t.path("serviceDigest"))))
                throw changed();
        }
        for (var row : requirements.items()) {
            if (!row.required()) continue;
            var match =
                    Fields.list(plan, "selections", 48).stream()
                            .filter(
                                    entry ->
                                            row.id().equals(id(entry, "requirementId"))
                                                    && "tool"
                                                            .equals(
                                                                    entry.path("ref")
                                                                            .path("kind")
                                                                            .asText()))
                            .findFirst()
                            .orElseThrow(AgentPlan::missing);
            var ref = match.path("ref");
            var binding =
                    Fields.list(config, "tools", 32).stream()
                            .filter(
                                    t ->
                                            id(t, "serviceId").equals(id(ref, "serviceId"))
                                                    && positive(t, "version")
                                                            == positive(ref, "serviceVersion")
                                                    && id(t, "name").equals(id(ref, "id"))
                                                    && positive(t, "toolVersion")
                                                            == positive(ref, "version")
                                                    && id(t, "definitionDigest")
                                                            .equals(id(match, "digest")))
                            .findFirst()
                            .orElseThrow(AgentPlan::changed);
            if (enterprise == null) throw missing();
            var facts =
                    enterprise.supplies(a, space(a), DomainInput.object().arrayNode().add(binding));
            if (facts.isEmpty() || requirements.mismatch(row, space(a), facts.getFirst()) != null)
                throw missing();
        }
        return pin.plan_id();
    }
}
