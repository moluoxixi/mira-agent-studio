package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.ids;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;

final class Db03Deployments {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "deployments", Set.of("activate", "setDefault", "pilot", "stop", "list"),
            "agents", Set.of("available", "resolveRoute"));
    private final Database db;
    private final Db03Access access;
    private final Db03Agents agents;
    private final Db03Bindings bindings;
    private final Db03Model models;
    private final Db03Runtime runtime;

    record Choice(String kind, long revision, Long expiresMs) {}

    record Selection(Row basis, Row release, ObjectNode config, Db03Actor executor, Choice choice) {
        Selection with(Choice decision) { return new Selection(basis, release, config, executor, decision); }
        String id() { return basis.text("basis_id"); }
        String agent() { return basis.text("agent_id"); }
        long version() { return basis.number("version"); }
        Db03Model.Binding model() { return Db03Agents.binding(executor.space(), agent(), config).funded(id()); }
        boolean deliverable() {
            return "space".equals(basis.text("target_kind")) && "chat".equals(basis.text("purpose"))
                    && Db03Bindings.fields(basis).contains("deliver")
                    && "answer".equals(config.path("execution").asText()) && "whole".equals(config.path("delivery").asText())
                    && !config.has("soul") && !config.has("knowledgeRevision") && config.path("skills").isEmpty()
                    && config.path("tools").isEmpty() && config.path("collaborators").isEmpty();
        }
        ObjectNode summary() {
            var item = Db03Bindings.view(basis, false);
            if (choice != null) {
                var why = item.putObject("choice").put("kind", choice.kind()).put("revision", choice.revision());
                if (choice.expiresMs() != null) why.put("expiresMs", choice.expiresMs());
            }
            var projection = item.putArray("fields");
            Db03Bindings.fields(basis).stream()
                    .filter(name -> !"knowledge".equals(name) || config.has("knowledgeRevision"))
                    .filter(name -> !"deliver".equals(name) || deliverable()).sorted().forEach(projection::add);
            if (Db03Bindings.fields(basis).contains("tools"))
                config.path("tools").forEach(item.putArray("tools")::add);
            return item;
        }
    }

    Db03Deployments(Database db, Db03Access access, Db03Agents agents, Db03Bindings bindings,
            Db03Model models, Db03Runtime runtime) {
        this.db = db;
        this.access = access;
        this.agents = agents;
        this.bindings = bindings;
        this.models = models;
        this.runtime = runtime;
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if (op.equals("deployments.list") || op.startsWith("agents.")) return db.transaction(() -> {
            access.require(a, op);
            if (op.equals("agents.resolveRoute")) {
                DomainInput.only(in, "agentId", "version", "basisId");
                return resolve(a, in, "chat").summary();
            }
            Fields.shape(in);
            if (op.equals("agents.available"))
                return Map.of("items", visible(a, null, "chat").stream().map(Selection::summary).toList());
            return Map.of("items", bindings.list(a).stream().filter(r -> bindings.audience(a, r))
                    .filter(r -> !r.text("state").equals("pending")).map(r -> {
                        var item = Db03Bindings.view(r, false);
                        if (r.fields().get("automatic") != null) item.put("automatic", r.number("automatic") == 1);
                        if (r.fields().get("activated_ms") != null) item.put("activatedMs", r.number("activated_ms"));
                        if (r.fields().get("stopped_ms") != null) item.put("stoppedMs", r.number("stopped_ms"));
                        if (r.fields().get("finish_until") != null) item.put("finishUntil", r.number("finish_until"));
                        for (String type : List.of("default", "pilot")) {
                            var selection = selected(a, r.text("agent_id"), type);
                            item.put(type + "Revision", selection == null ? 0 : selection.number("revision"));
                            if (selection == null || !selection.text("basis_id").equals(r.text("basis_id"))) continue;
                            if (type.equals("pilot")) {
                                if (selection.text("baseline") == null || selection.number("expires_ms") <= System.currentTimeMillis()) continue;
                                item.put("pilotExpiresMs", selection.number("expires_ms"));
                                if (!live(a, selection)) {
                                    item.put("pilotPaused", true);
                                    continue;
                                }
                            } else if (!live(a, selection)) continue;
                            item.put(type, true);
                        }
                        return item;
                    }).toList());
        });
        return access.command(a, op, in, () -> deploy(a, op, in));
    }

    private Row selected(Db03Actor a, String agent, String type) {
        return db.one("grant.selection", a.tenant(), agent, a.space(), type);
    }

    // Legacy selections lack approved revisions. An operator must confirm them again.
    private boolean live(Db03Actor actor, Row selection) {
        try {
            var target = bindings.get(actor.tenant(), selection.text("basis_id"));
            bindings.current(actor, target, false);
            if (!pinned(selection, "basis_rev", target)) return false;
            if ("default".equals(selection.text("kind"))) return true;
            if (selection.text("baseline") == null || selection.number("expires_ms") <= System.currentTimeMillis())
                return false;
            var baseline = bindings.get(actor.tenant(), selection.text("baseline"));
            bindings.current(actor, baseline, false);
            return pinned(selection, "baseline_rev", baseline);
        } catch (Failure unavailable) {
            if (unavailable.status >= 500) throw unavailable;
            return false;
        }
    }

    private static boolean pinned(Row row, String field, Row basis) {
        return row.fields().get(field) != null && row.number(field) == basis.number("revision");
    }

    private boolean named(Db03Actor a, Row pilot) {
        return db.one("grant.isPilot", a.tenant(), pilot.text("basis_id"), pilot.number("revision"),
                a.actor(), access.member(a, space(a)), access.person(a.tenant(), a.actor())) != null;
    }

    void checkFollowUp(Db03Actor a, Row session) {
        Db03Funding.approved(db, access, bindings.get(a.tenant(), session.text("basis_id")));
        if (!"pilot".equals(session.text("choice_kind"))) return;
        var pilot = selected(a, session.text("agent_id"), "pilot");
        if (pilot == null || pilot.number("revision") != session.number("choice_revision")
                || !pilot.text("basis_id").equals(session.text("basis_id"))
                || session.number("pilot_expires_ms") <= System.currentTimeMillis()
                || !live(a, pilot) || !named(a, pilot)) throw new Failure(409, "ROUTE_CHANGED");
    }

    private Object deploy(Db03Actor a, String op, JsonNode in) {
        String id = Fields.id(in, "basisId");
        var row = bindings.get(a.tenant(), id);
        bindings.receiver(a, row);
        long now = System.currentTimeMillis();
        switch (op) {
            case "deployments.activate" -> {
                write(in, "basisId", "automatic");
                long next = revision(in, row.number("revision"));
                changed(db.update("grant.change", "active", a.tenant(), id, next - 1, "accepted"));
                changed(db.update("grant.scope", a.tenant(), id, Fields.bool(in, "automatic") ? 1 : 0, now));
                return current(a, id, row.text("purpose"), false).summary();
            }
            case "deployments.stop" -> {
                write(in, "basisId", "finishUntil");
                long next = revision(in, row.number("revision"));
                long until = in.has("finishUntil") ? Fields.positive(in, "finishUntil") : now;
                if (until > row.number("expires_ms") || until < now) throw Failure.invalid();
                changed(db.update("grant.stop", now, until, a.tenant(), id));
                changed(db.update("grant.change", "stopped", a.tenant(), id, next - 1, "active"));
                return Map.of("basisId", id, "revision", next, "state", "stopped");
            }
            case "deployments.setDefault", "deployments.pilot" -> {
                boolean pilot = op.equals("deployments.pilot");
                if (pilot) write(in, "basisId", "members", "expiresMs");
                else write(in, "basisId");
                if (Db03Bindings.direct(row) || !"chat".equals(row.text("purpose"))) throw Failure.forbidden();
                var target = current(a, id, "chat", false);
                if (row.number("automatic") != 1) throw conflict();
                String type = pilot ? "pilot" : "default", agent = target.agent();
                if (pilot) {
                    var prior = db.one("grant.currentPilot", a.tenant(), agent);
                    if (prior != null && prior.number("expires_ms") > now)
                        throw new Failure(409, "PILOT_EXISTS");
                    db.update("grant.clearPilot", a.tenant(), agent, now);
                }
                var prior = selected(a, agent, type);
                long next = revision(in, prior == null ? 0 : prior.number("revision"));
                Long expires = null, baselineRevision = null;
                String baseline = null;
                if (pilot) {
                    var main = found(selected(a, agent, "default"));
                    baseline = main.text("basis_id");
                    var base = current(a, baseline, "chat", false);
                    if (!pinned(main, "basis_rev", base.basis()) || !equivalent(base, target)
                            || base.version() == target.version()) throw conflict();
                    baselineRevision = base.basis().number("revision");
                    expires = Fields.positive(in, "expiresMs");
                    if (expires <= now || expires > Math.min(row.number("expires_ms"), base.basis().number("expires_ms")))
                        throw Failure.invalid();
                    var members = ids(in, "members", 100);
                    if (members.isEmpty()) throw Failure.invalid();
                    var seen = new HashSet<String>();
                    for (String member : members) {
                        var relation = db.one("grant.member", a.tenant(), space(a), member);
                        if (relation == null || !access.eligible(a.tenant(), member, "jobs.submit")
                                || !access.eligible(a.tenant(), member, "models.use")) throw Failure.forbidden();
                        String person = access.person(a.tenant(), member);
                        if (!seen.add(person)) throw Failure.invalid();
                        changed(db.update("grant.pilot", a.tenant(), id, next, member, relation.number("membership_epoch"), person));
                    }
                }
                changed(db.update("grant.select", a.tenant(), agent, space(a), type, next, id, baseline, expires, now,
                        row.number("revision"), baselineRevision));
                return Map.of("basisId", id, "kind", type, "revision", next);
            }
            default -> throw Failure.invisible();
        }
    }

    Selection current(Db03Actor a, String id, String purpose, boolean continuing) {
        return checked(a, bindings.get(a.tenant(), id), purpose, continuing);
    }

    private Selection checked(Db03Actor a, Row row, String purpose, boolean continuing) {
        bindings.current(a, row, continuing);
        var selected = inspect(a, row, purpose);
        var release = selected.release();
        if (runtime.requireEnvironment(selected.executor(), release.text("environment_id")) != release.number("environment_rev"))
            throw Failure.forbidden();
        models.authorize(a, selected.model(), "chat");
        return selected;
    }

    // A submission receipt needs current authority, never a runnable environment or model.
    Selection receipt(Db03Actor a, String id, String purpose) {
        var row = bindings.get(a.tenant(), id);
        bindings.receipt(a, row);
        var selected = inspect(a, row, purpose);
        models.checkReceiptGrant(a, selected.model());
        return selected;
    }

    private Selection inspect(Db03Actor a, Row row, String purpose) {
        if (!row.text("purpose").equals(purpose)) throw Failure.forbidden();
        var release = found(db.one("agent.release", a.tenant(), row.text("agent_id"), row.number("version")));
        String source = release.text("space_id"), publisher = release.text("publisher");
        var member = db.one("grant.member", a.tenant(), source, publisher);
        if (member == null || member.number("membership_epoch") != release.number("member_epoch")
                || member.number("identity_epoch") != release.number("identity_epoch")
                || !access.eligible(a.tenant(), publisher, "agents.publish")) throw Failure.forbidden();
        var config = agents.config(a, release);
        // The authority is limited to this release. It has no browser session or login capability.
        var executor = new Db03Actor(a.tenant(), publisher, source, "", member.number("identity_epoch"), false);
        agents.instructions(a, source, config);
        return new Selection(row, release, config, executor, null);
    }

    List<Selection> visible(Db03Actor a, String agent, String purpose) {
        var visible = new ArrayList<Selection>();
        for (var row : db.all("grant.visible", a.tenant(), purpose, a.space(), a.actor())) {
            if (agent != null && !agent.equals(row.text("agent_id"))) continue;
            try {
                visible.add(checked(a, row, purpose, false));
            } catch (Failure hidden) {
                if (hidden.status >= 500) throw hidden;
            }
        }
        return visible;
    }

    private static boolean equivalent(Selection first, Selection other) {
        for (String field : List.of("agent_id", "target_kind", "target_id", "purpose", "payer", "sponsor_space", "accepted_fields"))
            if (!Objects.equals(first.basis().text(field), other.basis().text(field))) return false;
        return true;
    }

    Selection resolve(Db03Actor a, JsonNode in, String purpose) {
        String agent = Fields.id(in, "agentId");
        boolean automatic = in.path("selection").has("choice");
        if (automatic && in.has("version")) throw Failure.invalid();
        String basis = !automatic && in.has("basisId") ? Fields.id(in, "basisId") : null;
        long version = in.has("version") ? Fields.positive(in, "version") : 0;
        var options = visible(a, agent, purpose).stream().filter(s -> (basis == null || basis.equals(s.id()))
                && (version == 0 || s.version() == version)).toList();
        if (options.isEmpty()) throw new Failure(409, "NO_ROUTE");
        var first = options.getFirst();
        if (options.size() == 1 && (basis != null || version > 0)) return first;
        if (!purpose.equals("chat") || options.stream().anyMatch(s -> !equivalent(first, s)
                || s.basis().number("automatic") != 1) || version > 0)
            throw new Failure(409, "ROUTE_REQUIRED");
        var pilot = selected(a, agent, "pilot");
        if (pilot != null && pilot.text("baseline") != null
                && pilot.number("expires_ms") > System.currentTimeMillis() && named(a, pilot)) {
            var baseline = options.stream().filter(s -> pilot.text("baseline").equals(s.id())).findFirst();
            var target = options.stream().filter(s -> pilot.text("basis_id").equals(s.id())).findFirst();
            if (baseline.isEmpty() || target.isEmpty() || !pinned(pilot, "basis_rev", target.get().basis())
                    || !pinned(pilot, "baseline_rev", baseline.get().basis())) throw new Failure(409, "NO_ROUTE");
            return target.get().with(new Choice("pilot", pilot.number("revision"), pilot.number("expires_ms")));
        }
        var selected = selected(a, agent, "default");
        if (selected != null) {
            for (var option : options)
                if (selected.text("basis_id").equals(option.id()) && pinned(selected, "basis_rev", option.basis()))
                    return option.with(new Choice("default", selected.number("revision"), null));
            throw new Failure(409, "NO_ROUTE");
        }
        if (options.size() == 1) return first.with(new Choice("only", 0, null));
        throw new Failure(409, "ROUTE_REQUIRED");
    }
}
