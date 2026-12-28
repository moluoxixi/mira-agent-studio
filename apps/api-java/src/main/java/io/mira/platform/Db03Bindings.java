package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.ids;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/** A basis is one approved path. Consumers cannot union permissions across grants. */
final class Db03Bindings {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "grants", Set.of("issue", "approve", "restrict", "revoke", "impact", "list", "sponsors", "sponsor", "unsponsor"),
            "bindings", Set.of("accept", "narrow", "withdraw", "list"));
    private static final Set<String> ALLOWED_FIELDS = Set.of("text", "files", "knowledge", "inventory", "tools", "delegate", "deliver");
    private final Database db;
    private final Db03Access access;

    Db03Bindings(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    ReleaseStore.GrantGetView get(String tenant, String basis) {
        return found(db.release.read(new ReleaseStore.GrantGet(tenant, basis)));
    }

    static Set<String> fields(Projections.Grant row) {
        String allowed = row.accepted_fields();
        if (allowed == null) allowed = row.allowed_fields();
        return Set.copyOf(Arrays.asList(allowed.split(",")));
    }

    private static String projection(JsonNode in) {
        var fields = new TreeSet<>(ids(in, "fields", ALLOWED_FIELDS.size()));
        if (!ALLOWED_FIELDS.containsAll(fields) || !fields.contains("text")) throw Failure.invalid();
        return String.join(",", fields);
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if (op.endsWith(".list") || op.endsWith(".impact") || "grants.sponsors".equals(op))
            return db.transaction(
                    () -> {
                        access.require(a, op);
                        if (op.endsWith(".impact")) {
                            Fields.shape(in, "basisId");
                            var row = get(a.tenant(), Fields.id(in, "basisId"));
                            source(a, row);
                            if (!access.config().capabilities().contains("jobs"))
                                return view(row, true).put("sessions", 0).put("unfinishedJobs", 0);
                            var counts =
                                    found(
                                            db.jobs.read(
                                                    new JobsStore.JobBasisImpact(
                                                            a.tenant(), row.basis_id())));
                            return view(row, true)
                                    .put("sessions", counts.sessions())
                                    .put("unfinishedJobs", counts.unfinished_jobs());
                        }
                        Fields.shape(in);
                        if ("grants.sponsors".equals(op)) {
                            sponsorAdmin(a);
                            return Map.of(
                                    "items",
                                    db
                                            .release
                                            .list(
                                                    new ReleaseStore.GrantSponsors(
                                                            a.tenant(), a.space()))
                                            .stream()
                                            .map(r -> view(get(a.tenant(), r.basis_id()), true))
                                            .toList());
                        }
                        boolean source = "grants.list".equals(op);
                        return Map.of(
                                "items",
                                list(a).stream()
                                        .filter(
                                                r ->
                                                        source
                                                                ? r.source().equals(a.space())
                                                                : a.matchesGrantTarget(r)
                                                                        && !"pending"
                                                                                .equals(r.state()))
                                        .map(r -> view(r, source))
                                        .toList());
                    });
        return access.command(
                a,
                op,
                in,
                () -> {
                    if ("grants.issue".equals(op)) return issue(a, in);
                    String id = Fields.id(in, "basisId");
                    var row = get(a.tenant(), id);
                    long next = revision(in, row.revision());
                    switch (op) {
                        case "grants.approve" -> {
                            write(in, "basisId", "digest");
                            source(a, row);
                            String person = access.person(a.tenant(), a.actor());
                            if (person.equals(access.person(a.tenant(), row.author()))
                                    || Db03Actor.targetsMember(row)
                                            && person.equals(
                                                    access.person(a.tenant(), row.target_id())))
                                throw Failure.forbidden();
                            if (!row.digest().equals(Fields.string(in, "digest"))
                                    || !"active".equals(row.release_state())
                                    || System.currentTimeMillis() >= row.expires_ms())
                                throw conflict();
                            changed(
                                    db.content.write(
                                            new ContentStore.ReviewDecide(
                                                    "approved",
                                                    a.actor(),
                                                    System.currentTimeMillis(),
                                                    a.tenant(),
                                                    a.space(),
                                                    row.review_id(),
                                                    "grant",
                                                    row.digest(),
                                                    a.actor())));
                            changed(
                                    db.content.write(
                                            new ContentStore.PolicyChange(
                                                    "active",
                                                    a.tenant(),
                                                    row.policy_id(),
                                                    1,
                                                    "pending")));
                            changed(
                                    db.content.write(
                                            new ContentStore.PolicyChangeGrant(
                                                    "active",
                                                    a.tenant(),
                                                    row.grant_id(),
                                                    1,
                                                    "pending")));
                            changed(
                                    db.release.write(
                                            new ReleaseStore.GrantChange(
                                                    "approved",
                                                    a.tenant(),
                                                    id,
                                                    next - 1,
                                                    "pending")));
                        }
                        case "grants.sponsor", "grants.unsponsor" -> {
                            write(in, "basisId", "digest");
                            var member = sponsorAdmin(a);
                            if (!space(a).equals(row.sponsor_space())) throw Failure.forbidden();
                            if (!row.digest().equals(Fields.string(in, "digest"))) throw conflict();
                            long now = System.currentTimeMillis();
                            if ("grants.sponsor".equals(op)) {
                                checkSource(row);
                                if (!"approved".equals(row.state()) || row.sponsor_member() != null)
                                    throw conflict();
                                String person = access.person(a.tenant(), a.actor());
                                if (person.equals(access.person(a.tenant(), row.author()))
                                        || person.equals(access.person(a.tenant(), row.reviewer()))
                                        || Db03Actor.targetsMember(row)
                                                && person.equals(
                                                        access.person(a.tenant(), row.target_id())))
                                    throw Failure.forbidden();
                                changed(
                                        db.release.write(
                                                new ReleaseStore.GrantSponsor(
                                                        a.tenant(),
                                                        id,
                                                        a.space(),
                                                        a.actor(),
                                                        a.identityEpoch(),
                                                        member.membership_epoch(),
                                                        now)));
                            } else
                                changed(
                                        db.release.write(
                                                new ReleaseStore.GrantUnsponsor(
                                                        now, a.actor(), a.tenant(), id)));
                            changed(
                                    db.release.write(
                                            new ReleaseStore.GrantChange(
                                                    row.state(),
                                                    a.tenant(),
                                                    id,
                                                    next - 1,
                                                    row.state())));
                        }
                        case "bindings.accept", "bindings.narrow" -> {
                            write(in, "basisId", "fields");
                            long epoch = receiver(a, row);
                            checkSource(row);
                            if ("bindings.accept".equals(op) && row.sponsor_space() != null) {
                                Db03Funding.approved(db, access, row);
                                if (access.person(a.tenant(), a.actor())
                                        .equals(access.person(a.tenant(), row.sponsor_member())))
                                    throw Failure.forbidden();
                            }
                            String projection = projection(in);
                            if (!fields(row).containsAll(Arrays.asList(projection.split(","))))
                                throw Failure.forbidden();
                            if ("bindings.accept".equals(op))
                                changed(
                                        db.release.write(
                                                new ReleaseStore.GrantAccept(
                                                        a.actor(),
                                                        epoch,
                                                        projection,
                                                        a.tenant(),
                                                        id,
                                                        next - 1)));
                            else
                                changed(
                                        db.release.write(
                                                new ReleaseStore.GrantNarrow(
                                                        projection, a.tenant(), id, next - 1)));
                        }
                        case "grants.restrict" -> {
                            write(in, "basisId", "fields");
                            source(a, row);
                            checkSource(row);
                            String reduced = projection(in);
                            var allowed = Arrays.asList(reduced.split(","));
                            if (!Arrays.asList(row.allowed_fields().split(","))
                                    .containsAll(allowed)) throw Failure.forbidden();
                            if (reduced.equals(row.allowed_fields())) throw Failure.invalid();
                            String accepted = null;
                            if (row.accepted_fields() != null) {
                                var retained = new TreeSet<>(fields(row));
                                retained.retainAll(allowed);
                                accepted = String.join(",", retained);
                            }
                            changed(
                                    db.release.write(
                                            new ReleaseStore.GrantRestrict(
                                                    reduced, accepted, a.tenant(), id, next - 1)));
                        }
                        case "grants.revoke" -> {
                            write(in, "basisId");
                            source(a, row);
                            boolean pending = "pending".equals(row.state());
                            if (pending) {
                                if (!a.actor().equals(row.author())) throw Failure.forbidden();
                                changed(
                                        db.release.write(
                                                new ReleaseStore.AgentCancel(
                                                        System.currentTimeMillis(),
                                                        a.tenant(),
                                                        row.review_id(),
                                                        a.actor())));
                            }
                            String initial = pending ? "pending" : "active";
                            changed(
                                    db.content.write(
                                            new ContentStore.PolicyChange(
                                                    "revoked",
                                                    a.tenant(),
                                                    row.policy_id(),
                                                    1,
                                                    initial)));
                            changed(
                                    db.content.write(
                                            new ContentStore.PolicyChangeGrant(
                                                    "revoked",
                                                    a.tenant(),
                                                    row.grant_id(),
                                                    1,
                                                    initial)));
                            changed(
                                    db.release.write(
                                            new ReleaseStore.GrantChange(
                                                    "revoked",
                                                    a.tenant(),
                                                    id,
                                                    next - 1,
                                                    row.state())));
                        }
                        case "bindings.withdraw" -> {
                            write(in, "basisId");
                            receiver(a, row);
                            if (!Set.of("accepted", "active", "stopped").contains(row.state()))
                                throw conflict();
                            changed(
                                    db.release.write(
                                            new ReleaseStore.GrantChange(
                                                    "withdrawn",
                                                    a.tenant(),
                                                    id,
                                                    next - 1,
                                                    row.state())));
                        }
                        default -> throw Failure.invisible();
                    }
                    var updated = get(a.tenant(), id);
                    CapabilityEvents.deploymentChanged(db, access, a, updated);
                    return view(updated, op.startsWith("grants."));
                });
    }

    private Object issue(Db03Actor a, JsonNode in) {
        write(in, "agentId", "version", "targetKind", "target", "purpose", "payer", "sponsorSpace", "fields", "expiresMs");
        revision(in, 0);
        String agent = Fields.id(in, "agentId");
        long version = Fields.positive(in, "version");
        ReleaseStore.AgentReleaseView release =
                found(db.release.read(new ReleaseStore.AgentRelease(a.tenant(), agent, version)));
        if (!space(a).equals(release.space_id()) || !"active".equals(release.state()))
            throw Failure.forbidden();
        String kind = choice(in, "targetKind", "space", "member");
        String target = Fields.id(in, "target");
        if (("space".equals(kind)
                        ? db.content.read(new ContentStore.CatalogActive(a.tenant(), target))
                        : db.release.read(new ReleaseStore.GrantDirect(a.tenant(), target)))
                == null) throw Failure.invisible();
        String purpose = choice(in, "purpose", "chat", "delegate", "a2a", "staff");
        String payer = choice(in, "payer", "source", "consumer", "sponsor");
        if ("sponsor".equals(payer) != in.has("sponsorSpace")) throw Failure.invalid();
        String sponsor = in.has("sponsorSpace") ? Fields.id(in, "sponsorSpace") : null;
        if (sponsor != null) {
            if (sponsor.equals(a.space()) || "space".equals(kind) && sponsor.equals(target)) throw Failure.invalid();
            found(db.content.read(new ContentStore.CatalogActive(a.tenant(), sponsor)));
        }
        String fields = projection(in);
        if (fields.contains("deliver") && (!"space".equals(kind) || !"chat".equals(purpose))) throw Failure.invalid();
        long now = System.currentTimeMillis();
        long expires = Fields.positive(in, "expiresMs");
        if (expires <= now) throw Failure.invalid();
        String id = Database.id();
        String review = Database.id();
        String grant = Database.id();
        String digest = Secrets.hash(Secrets.digest(in), release.digest());
        changed(
                db.content.write(
                        new ContentStore.ReviewStart(
                                a.tenant(),
                                review,
                                a.space(),
                                "grant",
                                id,
                                digest,
                                a.actor(),
                                now)));
        changed(
                db.content.write(
                        new ContentStore.PolicyStart(
                                a.tenant(), grant, "agent", id, purpose, "pending")));
        changed(
                db.content.write(
                        new ContentStore.PolicyGrant(
                                a.tenant(), grant, grant, kind, target, "pending", now, expires)));
        changed(
                db.release.write(
                        new ReleaseStore.GrantIssue(
                                a.tenant(),
                                id,
                                agent,
                                version,
                                review,
                                grant,
                                kind,
                                target,
                                purpose,
                                sponsor == null ? payer : "consumer",
                                fields,
                                sponsor)));
        return view(get(a.tenant(), id), true);
    }

    private ReleaseStore.GrantMemberView sponsorAdmin(Db03Actor a) {
        var member =
                found(
                        db.release.read(
                                new ReleaseStore.GrantMember(a.tenant(), space(a), a.actor())));
        if ("member".equals(member.role())) throw Failure.forbidden();
        return member;
    }

    private void source(Db03Actor a, ReleaseStore.GrantGetView row) {
        if (!space(a).equals(row.source())) throw Failure.forbidden();
    }

    long receiver(Db03Actor a, ReleaseStore.GrantGetView row) {
        if (!a.matchesGrantTarget(row)) throw Failure.forbidden();
        if (Db03Actor.targetsMember(row)) return a.identityEpoch();
        var member =
                found(
                        db.release.read(
                                new ReleaseStore.GrantMember(a.tenant(), space(a), a.actor())));
        if ("member".equals(member.role())) throw Failure.forbidden();
        return member.membership_epoch();
    }

    List<ReleaseStore.GrantListView> list(Db03Actor a) {
        return db.release.list(new ReleaseStore.GrantList(a.tenant(), a.space(), a.actor()));
    }

    static ObjectNode view(Projections.Grant row, boolean admin) {
        var result =
                object().put("basisId", row.basis_id())
                        .put("title", row.title())
                        .put("agentId", row.agent_id())
                        .put("version", row.version())
                        .put("revision", row.revision())
                        .put("payer", row.payer())
                        .put("purpose", row.purpose())
                        .put("targetKind", row.target_kind())
                        .put("target", row.target_id())
                        .put("expiresMs", row.expires_ms())
                        .put("state", row.state());
        if (row.sponsor_space() != null)
            result.put("payer", "sponsor")
                    .put("sponsorSpace", row.sponsor_space())
                    .put(
                            "sponsorship",
                            row.sponsor_member() == null
                                    ? "pending"
                                    : row.sponsor_revoked() == null ? "approved" : "revoked");
        var projection = result.putArray("fields");
        if (admin) Arrays.asList(row.allowed_fields().split(",")).forEach(projection::add);
        else new TreeSet<>(fields(row)).forEach(projection::add);
        if (admin) result.put("digest", row.digest()).put("author", row.author());
        return result;
    }

    private void checkSource(ReleaseStore.GrantGetView row) {
        if (!"active".equals(row.release_state())) throw Failure.forbidden();
        checkGrant(row);
    }

    private void checkGrant(Projections.Grant row) {
        long now = System.currentTimeMillis();
        if (!"approved".equals(row.review_state())
                || !"active".equals(row.grant_state())
                || !"active".equals(row.policy_state())
                || now < row.valid_from()
                || now >= row.expires_ms()) throw Failure.forbidden();
    }

    void current(Db03Actor a, ReleaseStore.GrantGetView row, boolean continuing) {
        checkSource(row);
        if (!continuing) Db03Funding.approved(db, access, row);
        if (!"active".equals(row.state())
                && !(continuing
                        && row.finish_until() != null
                        && System.currentTimeMillis() < row.finish_until()))
            throw Failure.forbidden();
        checkReceiver(a, row);
    }

    void receipt(Db03Actor a, Projections.Grant row) {
        checkGrant(row);
        checkReceiver(a, row);
    }

    private void checkReceiver(Db03Actor a, Projections.Grant row) {
        if (!a.matchesGrantTarget(row) || !Set.of("active", "stopped").contains(row.state()))
            throw Failure.forbidden();
        if (Db03Actor.targetsMember(row)) {
            if (a.identityEpoch() != row.receiver_epoch()) throw Failure.forbidden();
        } else {
            access.member(a, row.target_id());
            var receiver =
                    db.release.read(
                            new ReleaseStore.GrantMember(a.tenant(), a.space(), row.receiver()));
            if (receiver == null
                    || receiver.membership_epoch() != row.receiver_epoch()
                    || "member".equals(receiver.role())) throw Failure.forbidden();
        }
    }
}
