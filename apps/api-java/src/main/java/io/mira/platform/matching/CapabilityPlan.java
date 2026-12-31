package io.mira.platform.matching;

import static io.mira.platform.assets.SkillRequirements.Requirement;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.list;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Each option proves all fields of one need. Search complete combinations before selecting any
 * source.
 */
final class CapabilityPlan {
    record Offer(
            ObjectNode item,
            SkillRequirements.Evidence proof,
            Map<String, Set<String>> choices,
            long pageSize,
            long price,
            String basis,
            boolean incomplete) {}

    private record Option(Offer offer, ObjectNode selection) {}

    private final ObjectNode output;
    private final ArrayNode excluded;
    private final Map<String, List<Option>> choices = new HashMap<>();
    private final Map<String, String> reasons = new HashMap<>();
    private final Map<String, Option> selected = new HashMap<>();
    private Map<String, Option> best = Map.of();
    private int remaining = 4096;
    private boolean compare;
    private boolean ambiguous;
    private boolean overBudget;

    CapabilityPlan(ObjectNode output) {
        this.output = output;
        this.excluded = output.putArray("excluded");
    }

    private void exclude(Requirement row, Offer offer, String reason) {
        if (excluded.size() < 100)
            excluded.addObject()
                    .put("requirementId", row.id())
                    .put("reason", reason)
                    .set("ref", offer.item().path("ref"));
    }

    private static String issue(
            SkillRequirements declaration, Requirement row, Offer offer, String space) {
        if (!Fields.bool(offer.item().path("access"), "bind")) return "access";
        if (offer.incomplete()) return "pagination";
        if (offer.proof() == null) return "evidence";
        return declaration.mismatch(row, space, offer.proof());
    }

    private void qualify(
            SkillRequirements declaration,
            Requirement row,
            JsonNode raw,
            List<Offer> offers,
            long budget,
            String space) {
        var valid = new ArrayList<Option>();
        for (var offer : offers) {
            String reason = issue(declaration, row, offer, space);
            if (reason != null) {
                // Keep missing evidence as a fallback when another source explains the gap.
                reasons.merge(
                        row.id(), reason, (first, next) -> "evidence".equals(first) ? next : first);
                exclude(row, offer, reason);
                continue;
            }
            long calls = Math.ceilDiv(row.count(), offer.pageSize());
            long cost = Math.multiplyExact(calls, offer.price());
            if (cost > budget) {
                reasons.put(row.id(), "budget");
                exclude(row, offer, "budget");
                continue;
            }
            var item = offer.item();
            var option =
                    object().put("requirementId", row.id())
                            .put("calls", calls)
                            .put("costE8", cost)
                            .put("digest", Fields.id(item.path("definition"), "digest"))
                            .put("title", Fields.string(item.path("description"), "title"));
            option.set("ref", item.path("ref"));
            option.set("inputs", raw.path("inputs"));
            var fields = option.putArray("outputs");
            for (var field : offer.proof().outputs()) {
                if (row.outputs().stream().anyMatch(o -> field.name().equals(o.name())))
                    fields.addObject()
                            .put("name", field.name())
                            .put("unit", field.unit())
                            .put("meaning", field.meaning());
            }
            valid.add(new Option(offer, option));
        }
        if (!valid.isEmpty()) choices.put(row.id(), valid);
    }

    private static boolean intersect(
            Map<String, Set<String>> bounds, Requirement row, Offer offer) {
        for (var input : row.inputs()) {
            if ("requirement".equals(input.source())) continue;
            String key = input.source() + ":" + input.name();
            var shared = new HashSet<>(offer.choices().getOrDefault(input.name(), Set.of()));
            if (bounds.containsKey(key)) shared.retainAll(bounds.get(key));
            if (shared.isEmpty()) return false;
            bounds.put(key, shared);
        }
        return true;
    }

    private boolean visit(
            List<Requirement> rows, int pos, Map<String, Set<String>> bounds, long left) {
        remaining--;
        if (remaining < 0) return true;
        if (pos == rows.size()) {
            if (best.isEmpty()) best = Map.copyOf(selected);
            else if (rows.stream()
                    .anyMatch(
                            row ->
                                    !best.get(row.id())
                                            .offer()
                                            .basis()
                                            .equals(selected.get(row.id()).offer().basis())))
                ambiguous = true;
            return !compare || ambiguous;
        }
        var row = rows.get(pos);
        for (var option : choices.get(row.id())) {
            long cost = expected(option.selection(), "costE8");
            if (cost > left) {
                overBudget = true;
                continue;
            }
            var next = new HashMap<>(bounds);
            if (!intersect(next, row, option.offer())) continue;
            selected.put(row.id(), option);
            if (visit(rows, pos + 1, next, left - cost)) return true;
            selected.remove(row.id());
        }
        return false;
    }

    void solve(
            JsonNode input,
            SkillRequirements declaration,
            String space,
            List<Offer> offers,
            long available,
            Set<String> blocked,
            boolean incomplete,
            List<String> prompts) {
        var questions = new LinkedHashSet<>(prompts);
        var errors = declaration.issues();
        if (!declaration.confirmed()) questions.add("请先确认所需的业务字段、范围与用途。");
        long budget = Math.min(expected(input, "maxCostE8"), available);
        for (int i = 0; i < declaration.items().size(); i++) {
            var row = declaration.items().get(i);
            var raw = input.path("requirements").path("items").path(i);
            var error =
                    errors.stream()
                            .filter(e -> e.id().isEmpty() || e.id().equals(row.id()))
                            .findFirst();
            if (error.isPresent()
                    || blocked.contains(row.action())
                    || "write".equals(row.effect())) {
                reasons.put(
                        row.id(),
                        error.map(SkillRequirements.Issue::code)
                                .orElse(blocked.contains(row.action()) ? "forbidden" : "review"));
            } else qualify(declaration, row, raw, offers, budget, space);
        }
        for (int pass = 0; pass < declaration.items().size(); pass++) {
            boolean changed = false;
            for (var row : declaration.items()) {
                if (choices.containsKey(row.id())
                        && row.inputs().stream()
                                .anyMatch(
                                        in ->
                                                "requirement".equals(in.source())
                                                        && !choices.containsKey(
                                                                in.requirementId()))) {
                    choices.remove(row.id());
                    reasons.put(row.id(), "input");
                    changed = true;
                }
            }
            if (!changed) break;
        }
        var rows =
                declaration.items().stream()
                        .filter(row -> row.required() && choices.containsKey(row.id()))
                        .toList();
        compare =
                rows.stream()
                        .anyMatch(
                                row ->
                                        choices.get(row.id()).stream()
                                                        .map(o -> o.offer().basis())
                                                        .distinct()
                                                        .count()
                                                > 1);
        visit(rows, 0, Map.of(), budget);
        if (ambiguous) questions.add("多个来源均可满足字段要求，但业务口径不同。请指定采用的来源。");
        boolean limit = remaining < 0;
        boolean partial = incomplete || limit;
        if (partial) questions.add("候选尚未查全，请缩小范围或等待目录更新。");
        var gaps = output.putArray("gaps");
        var selections = output.putArray("selections");
        long calls = 0;
        long cost = 0;
        for (var row : declaration.items()) {
            if (!row.required()) continue;
            var found = best.get(row.id());
            var valid = choices.get(row.id());
            String reason =
                    valid == null
                            ? reasons.getOrDefault(row.id(), "missing")
                            : limit ? "limit" : overBudget ? "budget" : "input";
            if (found != null) {
                selections.add(found.selection());
                calls += expected(found.selection(), "calls");
                cost += expected(found.selection(), "costE8");
            } else {
                boolean transferable =
                        !Set.of(
                                        "budget",
                                        "forbidden",
                                        "unconfirmed",
                                        "definition",
                                        "cycle",
                                        "input",
                                        "review",
                                        "scope",
                                        "manual")
                                .contains(reason);
                gaps.addObject()
                        .put("requirementId", row.id())
                        .put("expectedKind", "tool")
                        .put("reason", reason)
                        .put("requestable", !partial && transferable);
            }
            if (valid != null)
                for (var option : valid)
                    if (!option.equals(found))
                        exclude(row, option.offer(), found == null ? reason : "alternative");
        }
        if (input.has("needs"))
            for (var need : list(input, "needs", 16)) {
                String id = Fields.id(need, "requirementId");
                String kind = Fields.id(need, "expectedKind");
                var row =
                        declaration.items().stream()
                                .filter(item -> item.id().equals(id))
                                .findFirst()
                                .orElseThrow(Failure::invalid);
                boolean requestable =
                        declaration.confirmed()
                                && !partial
                                && Set.of("skill", "service").contains(kind)
                                && errors.stream().noneMatch(e -> id.equals(e.id()))
                                && !blocked.contains(row.action())
                                && "read".equals(row.effect());
                gaps.addObject()
                        .put("requirementId", id)
                        .put("expectedKind", kind)
                        .put("reason", "missing")
                        .put("requestable", requestable);
            }
        questions.stream().limit(32).forEach(output.putArray("questions")::add);
        output.put("calls", calls)
                .put("costE8", cost)
                .put("coverage", partial ? "partial" : "complete")
                .put(
                        "state",
                        !questions.isEmpty()
                                ? "clarify"
                                : gaps.isEmpty()
                                        ? "ready"
                                        : selections.isEmpty() ? "missing" : "partial");
    }
}
