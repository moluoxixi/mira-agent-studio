package io.mira.platform.release;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.ids;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.DomainInput.write;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.capabilities.CapabilityEvents;
import io.mira.platform.core.Database;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.runtime.RuntimeControl;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

public final class Deployments implements Capabilities.Deployments {
    private final ReleaseStore releaseStore;
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "deployments", Set.of("activate", "setDefault", "pilot", "stop", "list"),
                    "agents", Set.of("available", "resolveRoute"));
    private final Database db;
    private final Access access;
    private final AgentContent assets;
    private final Bindings bindings;
    private final ModelService models;
    private final RuntimeControl runtime;
    private final Enterprise enterprise;

    public Deployments(
            Database db,
            AgentContent assets,
            Bindings bindings,
            ModelService models,
            RuntimeControl runtime) {
        this.db = db;
        this.releaseStore = new ReleaseStore(this.db);
        this.access = assets.access();
        this.assets = assets;
        this.bindings = bindings;
        this.models = models;
        this.runtime = runtime;
        this.enterprise = assets.enterprise();
    }

    private List<ObjectNode> offers(Actor a, String op, JsonNode in) {
        return db.transaction(
                () -> {
                    access.require(a, op);
                    if ("agents.resolveRoute".equals(op)) {
                        Fields.only(in, "agentId", "version", "basisId");
                        return List.of(resolve(a, in, "chat").summary());
                    }
                    Fields.only(in, "basisIds");
                    if (in.has("basisIds")) ids(in, "basisIds", 100);
                    return visible(a, null, "chat", in.has("basisIds") ? in.get("basisIds").toString() : null)
                            .stream().map(DeploymentSelection::summary).toList();
                });
    }

    public Object handle(Actor a, String op, JsonNode in) {
        if (op.startsWith("agents.")) {
            var items = offers(a, op, in);
            if (enterprise != null
                    && items.stream().anyMatch(item -> !item.path("tools").isEmpty())) {
                var allowed = enterprise.checkOffers(a, items);
                items = offers(a, op, in).stream().filter(allowed).toList();
            }
            if (in.has("basisIds"))
                return Map.of("items", items.stream()
                        .map(item -> Map.of("basisId", item.get("basisId"), "title", item.get("title")))
                        .toList());
            if ("agents.available".equals(op)) return Map.of("items", items);
            if (items.isEmpty()) throw Failure.invisible();
            return items.getFirst();
        }
        if ("deployments.list".equals(op))
            return db.transaction(
                    () -> {
                        access.require(a, op);
                        Fields.shape(in);
                        return Map.of(
                                "items",
                                bindings.list(a).stream()
                                        .filter(a::matchesGrantTarget)
                                        .filter(r -> !"pending".equals(r.state()))
                                        .map(
                                                r -> {
                                                    var item = Bindings.view(r, false);
                                                    if (r.automatic() != null)
                                                        item.put("automatic", r.automatic() == 1);
                                                    if (r.activated_ms() != null)
                                                        item.put("activatedMs", r.activated_ms());
                                                    if (r.stopped_ms() != null)
                                                        item.put("stoppedMs", r.stopped_ms());
                                                    if (r.finish_until() != null)
                                                        item.put("finishUntil", r.finish_until());
                                                    for (String type :
                                                            List.of("default", "pilot")) {
                                                        var selection =
                                                                selected(a, r.agent_id(), type);
                                                        item.put(
                                                                type + "Revision",
                                                                selection == null
                                                                        ? 0
                                                                        : selection.revision());
                                                        if (selection == null
                                                                || !selection
                                                                        .basis_id()
                                                                        .equals(r.basis_id()))
                                                            continue;
                                                        if ("pilot".equals(type)) {
                                                            if (selection.baseline() == null
                                                                    || selection.expires_ms()
                                                                            <= System
                                                                                    .currentTimeMillis())
                                                                continue;
                                                            item.put(
                                                                    "pilotExpiresMs",
                                                                    selection.expires_ms());
                                                            if (!live(a, selection)) {
                                                                item.put("pilotPaused", true);
                                                                continue;
                                                            }
                                                        } else if (!live(a, selection)) continue;
                                                        item.put(type, true);
                                                    }
                                                    return item;
                                                })
                                        .toList());
                    });
        return access.command(a, op, in, () -> deploy(a, op, in));
    }

    private ReleaseStore.GrantSelectionView selected(Actor a, String agent, String type) {
        return releaseStore.read(
                new ReleaseStore.GrantSelection(a.tenant(), agent, a.space(), type));
    }

    // Legacy selections lack approved revisions. An operator must confirm them again.
    private boolean live(Actor actor, ReleaseStore.GrantSelectionView selection) {
        try {
            var target = bindings.get(actor.tenant(), selection.basis_id());
            bindings.current(actor, target, false);
            if (!pinned(selection.basis_rev(), target)) return false;
            if ("default".equals(selection.kind())) return true;
            if (selection.baseline() == null
                    || selection.expires_ms() <= System.currentTimeMillis()) return false;
            var baseline = bindings.get(actor.tenant(), selection.baseline());
            bindings.current(actor, baseline, false);
            return pinned(selection.baseline_rev(), baseline);
        } catch (Failure unavailable) {
            if (unavailable.isServerError()) throw unavailable;
            return false;
        }
    }

    private static boolean pinned(Long version, Projections.GrantGetView basis) {
        return version != null && version == basis.revision();
    }

    private boolean named(Actor a, ReleaseStore.GrantSelectionView pilot) {
        return releaseStore.read(
                        new ReleaseStore.GrantIsPilot(
                                a.tenant(),
                                pilot.basis_id(),
                                pilot.revision(),
                                a.actor(),
                                access.member(a, space(a)),
                                access.person(a.tenant(), a.actor())))
                != null;
    }

    public void checkFollowUp(Actor a, Projections.ChatGetView session) {
        Funding.approved(releaseStore, access, bindings.get(a.tenant(), session.basis_id()));
        if (!"pilot".equals(session.choice_kind())) return;
        var pilot = selected(a, session.agent_id(), "pilot");
        if (pilot == null
                || pilot.revision() != session.choice_revision()
                || !pilot.basis_id().equals(session.basis_id())
                || session.pilot_expires_ms() <= System.currentTimeMillis()
                || !live(a, pilot)
                || !named(a, pilot)) throw new Failure(409, "ROUTE_CHANGED");
    }

    private Object deploy(Actor a, String op, JsonNode in) {
        String id = Fields.id(in, "basisId");
        var row = bindings.get(a.tenant(), id);
        bindings.receiver(a, row);
        long now = System.currentTimeMillis();
        switch (op) {
            case "deployments.activate" -> {
                write(in, "basisId", "automatic");
                long next = revision(in, row.revision());
                changed(
                        releaseStore.write(
                                new ReleaseStore.GrantChange(
                                        "active", a.tenant(), id, next - 1, "accepted")));
                changed(
                        releaseStore.write(
                                new ReleaseStore.GrantScope(
                                        a.tenant(),
                                        id,
                                        Fields.bool(in, "automatic") ? 1 : 0,
                                        now)));
                var selected = current(a, id, row.purpose(), false);
                bindings.deploymentChanged(a, selected.basis());
                return selected.summary();
            }
            case "deployments.stop" -> {
                write(in, "basisId", "finishUntil");
                long next = revision(in, row.revision());
                long until = in.has("finishUntil") ? Fields.positive(in, "finishUntil") : now;
                if (until > row.expires_ms() || until < now) throw Failure.invalid();
                changed(releaseStore.write(new ReleaseStore.GrantStop(now, until, a.tenant(), id)));
                changed(
                        releaseStore.write(
                                new ReleaseStore.GrantChange(
                                        "stopped", a.tenant(), id, next - 1, "active")));
                if (CapabilityEvents.enabled(access))
                    bindings.deploymentChanged(a, bindings.get(a.tenant(), id));
                return Map.of("basisId", id, "revision", next, "state", "stopped");
            }
            case "deployments.setDefault", "deployments.pilot" -> {
                boolean pilot = "deployments.pilot".equals(op);
                if (pilot) write(in, "basisId", "members", "expiresMs");
                else write(in, "basisId");
                if (Actor.targetsMember(row) || !"chat".equals(row.purpose()))
                    throw Failure.forbidden();
                var target = current(a, id, "chat", false);
                if (row.automatic() != 1) throw conflict();
                String type = pilot ? "pilot" : "default";
                String agent = target.agent();
                if (pilot) {
                    var prior =
                            releaseStore.read(
                                    new ReleaseStore.GrantCurrentPilot(a.tenant(), agent));
                    if (prior != null && prior.expires_ms() > now)
                        throw new Failure(409, "PILOT_EXISTS");
                    releaseStore.write(new ReleaseStore.GrantClearPilot(a.tenant(), agent, now));
                }
                var prior = selected(a, agent, type);
                long next = revision(in, prior == null ? 0 : prior.revision());
                Long expires = null;
                Long baselineRevision = null;
                String baseline = null;
                if (pilot) {
                    var main = found(selected(a, agent, "default"));
                    baseline = main.basis_id();
                    var base = current(a, baseline, "chat", false);
                    if (!pinned(main.basis_rev(), base.basis())
                            || !equivalent(base, target)
                            || base.version() == target.version()) throw conflict();
                    baselineRevision = base.basis().revision();
                    expires = Fields.positive(in, "expiresMs");
                    if (expires <= now
                            || expires > Math.min(row.expires_ms(), base.basis().expires_ms()))
                        throw Failure.invalid();
                    var members = ids(in, "members", 100);
                    if (members.isEmpty()) throw Failure.invalid();
                    var seen = new HashSet<String>();
                    for (String member : members) {
                        var relation =
                                releaseStore.read(
                                        new ReleaseStore.GrantMember(a.tenant(), space(a), member));
                        if (relation == null || !access.eligible(a.tenant(), member, "jobs.submit")
                                || !access.eligible(a.tenant(), member, "models.use")) throw Failure.forbidden();
                        String person = access.person(a.tenant(), member);
                        if (!seen.add(person)) throw Failure.invalid();
                        changed(
                                releaseStore.write(
                                        new ReleaseStore.GrantPilot(
                                                a.tenant(),
                                                id,
                                                next,
                                                member,
                                                relation.membership_epoch(),
                                                person)));
                    }
                }
                changed(
                        releaseStore.write(
                                new ReleaseStore.GrantSelect(
                                        a.tenant(),
                                        agent,
                                        space(a),
                                        type,
                                        next,
                                        id,
                                        baseline,
                                        expires,
                                        now,
                                        row.revision(),
                                        baselineRevision)));
                return Map.of("basisId", id, "kind", type, "revision", next);
            }
            default -> throw Failure.invisible();
        }
    }

    public DeploymentSelection current(Actor a, String id, String purpose, boolean continuing) {
        return checked(a, bindings.get(a.tenant(), id), purpose, continuing);
    }

    private DeploymentSelection checked(
            Actor a, Projections.GrantGetView row, String purpose, boolean continuing) {
        bindings.current(a, row, continuing);
        var selected = inspect(a, row, purpose);
        var release = selected.release();
        if (runtime.requireEnvironment(selected.executor(), release.environment_id())
                != release.environment_rev()) throw Failure.forbidden();
        models.authorize(a, selected.model(), "chat");
        return selected;
    }

    // A submission receipt needs current authority, never a runnable environment or model.
    public DeploymentSelection receipt(Actor a, String id, String purpose) {
        var row = bindings.get(a.tenant(), id);
        bindings.receipt(a, row);
        var selected = inspect(a, row, purpose);
        models.checkReceiptGrant(a, selected.model());
        return selected;
    }

    private DeploymentSelection inspect(Actor a, Projections.GrantGetView row, String purpose) {
        if (!row.purpose().equals(purpose)) throw Failure.forbidden();
        var release =
                found(
                        releaseStore.read(
                                new ReleaseStore.AgentRelease(
                                        a.tenant(), row.agent_id(), row.version())));
        String source = release.space_id();
        String publisher = release.publisher();
        var member = releaseStore.read(new ReleaseStore.GrantMember(a.tenant(), source, publisher));
        if (member == null
                || member.membership_epoch() != release.member_epoch()
                || member.identity_epoch() != release.identity_epoch()
                || !access.eligible(a.tenant(), publisher, "agents.publish"))
            throw Failure.forbidden();
        var config = assets.config(a, release);
        // The authority is limited to this release. It has no browser session or login capability.
        var executor =
                new Actor(a.tenant(), publisher, source, "", member.identity_epoch(), false);
        assets.instructions(a, source, config);
        return new DeploymentSelection(row, release, config, executor, null);
    }

    public List<DeploymentSelection> visible(Actor a, String agent, String purpose) {
        return visible(a, agent, purpose, null);
    }

    private List<DeploymentSelection> visible(Actor a, String agent, String purpose, String basisIds) {
        var visible = new ArrayList<DeploymentSelection>();
        for (var row :
                releaseStore.list(
                        new ReleaseStore.GrantVisible(
                                a.tenant(), purpose, a.space(), a.actor(), basisIds))) {
            if (agent != null && !agent.equals(row.agent_id())) continue;
            try {
                visible.add(checked(a, row, purpose, false));
            } catch (Failure hidden) {
                if (hidden.isServerError()) throw hidden;
            }
        }
        return visible;
    }

    private static boolean equivalent(DeploymentSelection first, DeploymentSelection other) {
        var a = first.basis();
        var b = other.basis();
        return a.agent_id().equals(b.agent_id())
                && a.target_kind().equals(b.target_kind())
                && a.target_id().equals(b.target_id())
                && a.purpose().equals(b.purpose())
                && a.payer().equals(b.payer())
                && Objects.equals(a.sponsor_space(), b.sponsor_space())
                && Objects.equals(a.accepted_fields(), b.accepted_fields());
    }

    public DeploymentSelection resolve(Actor a, JsonNode in, String purpose) {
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
        if (!"chat".equals(purpose)
                || options.stream()
                        .anyMatch(s -> !equivalent(first, s) || s.basis().automatic() != 1)
                || version > 0) throw new Failure(409, "ROUTE_REQUIRED");
        var pilot = selected(a, agent, "pilot");
        if (pilot != null
                && pilot.baseline() != null
                && pilot.expires_ms() > System.currentTimeMillis()
                && named(a, pilot)) {
            var baseline =
                    options.stream().filter(s -> pilot.baseline().equals(s.id())).findFirst();
            var target = options.stream().filter(s -> pilot.basis_id().equals(s.id())).findFirst();
            if (baseline.isEmpty()
                    || target.isEmpty()
                    || !pinned(pilot.basis_rev(), target.get().basis())
                    || !pinned(pilot.baseline_rev(), baseline.get().basis()))
                throw new Failure(409, "NO_ROUTE");
            return target.get().with(new DeploymentSelection.Choice("pilot", pilot.revision(), pilot.expires_ms()));
        }
        var selected = selected(a, agent, "default");
        if (selected != null) {
            for (var option : options)
                if (selected.basis_id().equals(option.id())
                        && pinned(selected.basis_rev(), option.basis()))
                    return option.with(new DeploymentSelection.Choice("default", selected.revision(), null));
            throw new Failure(409, "NO_ROUTE");
        }
        if (options.size() == 1) return first.with(new DeploymentSelection.Choice("only", 0, null));
        throw new Failure(409, "ROUTE_REQUIRED");
    }

    public Projections.AgentReleaseView published(String tenantId, String agentId, long version) {
        return releaseStore.read(new ReleaseStore.AgentRelease(tenantId, agentId, version));
    }

    public Projections.GrantGetView grant(String tenant, String basis) {
        return bindings.get(tenant, basis);
    }

    public Projections.GrantMemberView eligibleMember(
            String tenantId, String spaceId, String memberId) {
        return releaseStore.read(new ReleaseStore.GrantMember(tenantId, spaceId, memberId));
    }
}
