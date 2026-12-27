package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.ids;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;

/** A basis is one approved path. Consumers cannot union permissions across grants. */
final class Db03Bindings {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "grants", Set.of("issue", "approve", "restrict", "revoke", "impact", "list", "sponsors", "sponsor", "unsponsor"),
            "bindings", Set.of("accept", "narrow", "withdraw", "list"));
    private static final Set<String> FIELDS = Set.of("text", "files", "knowledge", "inventory", "tools", "delegate", "deliver");
    private final Database db;
    private final Db03Access access;

    Db03Bindings(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    Row get(String tenant, String basis) {
        return found(db.one("grant.get", tenant, basis));
    }

    static Set<String> fields(Row row) {
        String allowed = row.text("accepted_fields");
        if (allowed == null) allowed = row.text("allowed_fields");
        return Set.copyOf(Arrays.asList(allowed.split(",")));
    }

    private static String projection(JsonNode in) {
        var fields = new TreeSet<>(ids(in, "fields", FIELDS.size()));
        if (!FIELDS.containsAll(fields) || !fields.contains("text")) throw Failure.invalid();
        return String.join(",", fields);
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if (op.endsWith(".list") || op.endsWith(".impact") || op.equals("grants.sponsors")) return db.transaction(() -> {
            access.require(a, op);
            if (op.endsWith(".impact")) {
                Fields.shape(in, "basisId");
                var row = get(a.tenant(), Fields.id(in, "basisId"));
                source(a, row);
                if (!access.config().capabilities().contains("jobs"))
                    return view(row, true).put("sessions", 0).put("unfinishedJobs", 0);
                var counts = found(db.one("job.basisImpact", a.tenant(), row.text("basis_id")));
                return view(row, true).put("sessions", counts.number("sessions"))
                        .put("unfinishedJobs", counts.number("unfinished_jobs"));
            }
            Fields.shape(in);
            if (op.equals("grants.sponsors")) {
                sponsorAdmin(a);
                return Map.of("items", db.all("grant.sponsors", a.tenant(), a.space()).stream()
                        .map(r -> view(get(a.tenant(), r.text("basis_id")), true)).toList());
            }
            boolean source = op.equals("grants.list");
            return Map.of("items", list(a).stream().filter(r -> source
                    ? r.text("source").equals(a.space()) : audience(a, r) && !"pending".equals(r.text("state")))
                    .map(r -> view(r, source)).toList());
        });
        return access.command(a, op, in, () -> {
            if (op.equals("grants.issue")) return issue(a, in);
            String id = Fields.id(in, "basisId");
            var row = get(a.tenant(), id);
            long next = revision(in, row.number("revision"));
            switch (op) {
                case "grants.approve" -> {
                    write(in, "basisId", "digest");
                    source(a, row);
                    String person = access.person(a.tenant(), a.actor());
                    if (person.equals(access.person(a.tenant(), row.text("author")))
                            || direct(row) && person.equals(access.person(a.tenant(), row.text("target_id"))))
                        throw Failure.forbidden();
                    if (!row.text("digest").equals(Fields.string(in, "digest"))
                            || !"active".equals(row.text("release_state"))
                            || System.currentTimeMillis() >= row.number("expires_ms")) throw conflict();
                    changed(db.update("review.decide", "approved", a.actor(), System.currentTimeMillis(), a.tenant(), a.space(),
                            row.text("review_id"), "grant", row.text("digest"), a.actor()));
                    changed(db.update("policy.change", "active", a.tenant(), row.text("policy_id"), 1, "pending"));
                    changed(db.update("policy.changeGrant", "active", a.tenant(), row.text("grant_id"), 1, "pending"));
                    changed(db.update("grant.change", "approved", a.tenant(), id, next - 1, "pending"));
                }
                case "grants.sponsor", "grants.unsponsor" -> {
                    write(in, "basisId", "digest");
                    var member = sponsorAdmin(a);
                    if (!space(a).equals(row.text("sponsor_space"))) throw Failure.forbidden();
                    if (!row.text("digest").equals(Fields.string(in, "digest"))) throw conflict();
                    long now = System.currentTimeMillis();
                    if (op.equals("grants.sponsor")) {
                        checkSource(row);
                        if (!"approved".equals(row.text("state")) || row.text("sponsor_member") != null) throw conflict();
                        String person = access.person(a.tenant(), a.actor());
                        if (person.equals(access.person(a.tenant(), row.text("author")))
                                || person.equals(access.person(a.tenant(), row.text("reviewer")))
                                || direct(row) && person.equals(access.person(a.tenant(), row.text("target_id"))))
                            throw Failure.forbidden();
                        changed(db.update("grant.sponsor", a.tenant(), id, a.space(), a.actor(),
                                a.identityEpoch(), member.number("membership_epoch"), now));
                    } else changed(db.update("grant.unsponsor", now, a.actor(), a.tenant(), id));
                    changed(db.update("grant.change", row.text("state"), a.tenant(), id, next - 1, row.text("state")));
                }
                case "bindings.accept", "bindings.narrow" -> {
                    write(in, "basisId", "fields");
                    long epoch = receiver(a, row);
                    checkSource(row);
                    if (op.equals("bindings.accept") && row.text("sponsor_space") != null) {
                        Db03Funding.approved(db, access, row);
                        if (access.person(a.tenant(), a.actor()).equals(access.person(a.tenant(), row.text("sponsor_member"))))
                            throw Failure.forbidden();
                    }
                    String projection = projection(in);
                    if (!fields(row).containsAll(Arrays.asList(projection.split(",")))) throw Failure.forbidden();
                    if (op.equals("bindings.accept"))
                        changed(db.update("grant.accept", a.actor(), epoch, projection, a.tenant(), id, next - 1));
                    else changed(db.update("grant.narrow", projection, a.tenant(), id, next - 1));
                }
                case "grants.restrict" -> {
                    write(in, "basisId", "fields");
                    source(a, row);
                    checkSource(row);
                    String reduced = projection(in);
                    var allowed = Arrays.asList(reduced.split(","));
                    if (!Arrays.asList(row.text("allowed_fields").split(",")).containsAll(allowed))
                        throw Failure.forbidden();
                    if (reduced.equals(row.text("allowed_fields"))) throw Failure.invalid();
                    String accepted = null;
                    if (row.text("accepted_fields") != null) {
                        var retained = new TreeSet<>(fields(row));
                        retained.retainAll(allowed);
                        accepted = String.join(",", retained);
                    }
                    changed(db.update("grant.restrict", reduced, accepted, a.tenant(), id, next - 1));
                }
                case "grants.revoke" -> {
                    write(in, "basisId");
                    source(a, row);
                    boolean pending = "pending".equals(row.text("state"));
                    if (pending) {
                        if (!a.actor().equals(row.text("author"))) throw Failure.forbidden();
                        changed(db.update("agent.cancel", System.currentTimeMillis(), a.tenant(), row.text("review_id"), a.actor()));
                    }
                    String initial = pending ? "pending" : "active";
                    changed(db.update("policy.change", "revoked", a.tenant(), row.text("policy_id"), 1, initial));
                    changed(db.update("policy.changeGrant", "revoked", a.tenant(), row.text("grant_id"), 1, initial));
                    changed(db.update("grant.change", "revoked", a.tenant(), id, next - 1, row.text("state")));
                }
                case "bindings.withdraw" -> {
                    write(in, "basisId");
                    receiver(a, row);
                    if (!Set.of("accepted", "active", "stopped").contains(row.text("state"))) throw conflict();
                    changed(db.update("grant.change", "withdrawn", a.tenant(), id, next - 1, row.text("state")));
                }
                default -> throw Failure.invisible();
            }
            return view(get(a.tenant(), id), op.startsWith("grants."));
        });
    }

    private Object issue(Db03Actor a, JsonNode in) {
        write(in, "agentId", "version", "targetKind", "target", "purpose", "payer", "sponsorSpace", "fields", "expiresMs");
        revision(in, 0);
        String agent = Fields.id(in, "agentId");
        long version = Fields.positive(in, "version");
        Row release = found(db.one("agent.release", a.tenant(), agent, version));
        if (!space(a).equals(release.text("space_id")) || !"active".equals(release.text("state"))) throw Failure.forbidden();
        String kind = choice(in, "targetKind", "space", "member");
        String target = Fields.id(in, "target");
        if (db.one(kind.equals("space") ? "catalog.active" : "grant.direct", a.tenant(), target) == null)
            throw Failure.invisible();
        String purpose = choice(in, "purpose", "chat", "delegate", "a2a", "staff");
        String payer = choice(in, "payer", "source", "consumer", "sponsor");
        if ("sponsor".equals(payer) != in.has("sponsorSpace")) throw Failure.invalid();
        String sponsor = in.has("sponsorSpace") ? Fields.id(in, "sponsorSpace") : null;
        if (sponsor != null) {
            if (sponsor.equals(a.space()) || "space".equals(kind) && sponsor.equals(target)) throw Failure.invalid();
            found(db.one("catalog.active", a.tenant(), sponsor));
        }
        String fields = projection(in);
        if (fields.contains("deliver") && (!"space".equals(kind) || !"chat".equals(purpose))) throw Failure.invalid();
        long now = System.currentTimeMillis(), expires = Fields.positive(in, "expiresMs");
        if (expires <= now) throw Failure.invalid();
        String id = Database.id(), review = Database.id(), grant = Database.id();
        String digest = Secrets.hash(Db03Access.digest(in), release.text("digest"));
        changed(db.update("review.start", a.tenant(), review, a.space(), "grant", id, digest, a.actor(), now));
        changed(db.update("policy.start", a.tenant(), grant, "agent", id, purpose, "pending"));
        changed(db.update("policy.grant", a.tenant(), grant, grant, kind, target, "pending", now, expires));
        changed(db.update("grant.issue", a.tenant(), id, agent, version, review, grant, kind, target,
                purpose, sponsor == null ? payer : "consumer", fields, sponsor));
        return view(get(a.tenant(), id), true);
    }

    private Row sponsorAdmin(Db03Actor a) {
        var member = found(db.one("grant.member", a.tenant(), space(a), a.actor()));
        if ("member".equals(member.text("role"))) throw Failure.forbidden();
        return member;
    }

    private void source(Db03Actor a, Row row) {
        if (!space(a).equals(row.text("source"))) throw Failure.forbidden();
    }

    static boolean direct(Row row) {
        return "member".equals(row.text("target_kind"));
    }

    boolean audience(Db03Actor a, Row row) {
        return row.text("target_id").equals(direct(row) ? a.actor() : a.space());
    }

    long receiver(Db03Actor a, Row row) {
        if (!audience(a, row)) throw Failure.forbidden();
        if (direct(row)) return a.identityEpoch();
        var member = found(db.one("grant.member", a.tenant(), space(a), a.actor()));
        if ("member".equals(member.text("role"))) throw Failure.forbidden();
        return member.number("membership_epoch");
    }

    List<Row> list(Db03Actor a) {
        return db.all("grant.list", a.tenant(), a.space(), a.space(), a.actor());
    }

    static ObjectNode view(Row row, boolean admin) {
        var result = object().put("basisId", row.text("basis_id")).put("title", row.text("title"))
                .put("agentId", row.text("agent_id")).put("version", row.number("version"))
                .put("revision", row.number("revision")).put("payer", row.text("payer")).put("purpose", row.text("purpose"))
                .put("targetKind", row.text("target_kind")).put("target", row.text("target_id"))
                .put("expiresMs", row.number("expires_ms")).put("state", row.text("state"));
        if (row.text("sponsor_space") != null)
            result.put("payer", "sponsor").put("sponsorSpace", row.text("sponsor_space"))
                    .put("sponsorship", row.text("sponsor_member") == null ? "pending"
                            : row.fields().get("sponsor_revoked") == null ? "approved" : "revoked");
        var projection = result.putArray("fields");
        if (admin) Arrays.asList(row.text("allowed_fields").split(",")).forEach(projection::add);
        else new TreeSet<>(fields(row)).forEach(projection::add);
        if (admin) result.put("digest", row.text("digest")).put("author", row.text("author"));
        return result;
    }

    private void checkSource(Row row) {
        if (!"active".equals(row.text("release_state"))) throw Failure.forbidden();
        checkGrant(row);
    }

    private void checkGrant(Row row) {
        long now = System.currentTimeMillis();
        if (!"approved".equals(row.text("review_state"))
                || !"active".equals(row.text("grant_state")) || !"active".equals(row.text("policy_state"))
                || now < row.number("valid_from") || now >= row.number("expires_ms")) throw Failure.forbidden();
    }

    void current(Db03Actor a, Row row, boolean continuing) {
        checkSource(row);
        if (!continuing) Db03Funding.approved(db, access, row);
        if (!"active".equals(row.text("state")) && !(continuing && row.fields().get("finish_until") != null
                && System.currentTimeMillis() < row.number("finish_until"))) throw Failure.forbidden();
        checkReceiver(a, row);
    }

    void receipt(Db03Actor a, Row row) {
        checkGrant(row);
        checkReceiver(a, row);
    }

    private void checkReceiver(Db03Actor a, Row row) {
        if (!audience(a, row) || !Set.of("active", "stopped").contains(row.text("state")))
            throw Failure.forbidden();
        if (direct(row)) {
            if (a.identityEpoch() != row.number("receiver_epoch")) throw Failure.forbidden();
        } else {
            access.member(a, row.text("target_id"));
            var receiver = db.one("grant.member", a.tenant(), a.space(), row.text("receiver"));
            if (receiver == null || receiver.number("membership_epoch") != row.number("receiver_epoch")
                    || "member".equals(receiver.text("role"))) throw Failure.forbidden();
        }
    }
}
