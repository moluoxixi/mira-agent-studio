package io.mira.platform;

import static io.mira.platform.Database.id;
import static io.mira.platform.DirectorySnapshot.*;
import static io.mira.platform.Secrets.hash;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;
import io.mira.platform.DirectorySnapshot.Preview;

import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

final class Directory {
    private final Deployment deployment;
    private final Database db;
    private final Path folder;
    private ScheduledExecutorService timer;

    Directory(Deployment deployment, Database db) {
        this.deployment = deployment;
        this.db = db;
        String value = System.getenv("MIRA_DIRECTORY_ROOT");
        folder = value == null || value.isEmpty() ? null : Path.of(value).normalize();
        if (folder != null && !folder.isAbsolute()) throw Failure.invalid();
    }

    void start() {
        if (folder == null || timer != null) return;
        timer =
                Executors.newSingleThreadScheduledExecutor(
                        Thread.ofPlatform().daemon().name("directory").factory());
        timer.scheduleWithFixedDelay(this::tick, 500, 500, TimeUnit.MILLISECONDS);
    }

    void close() {
        if (timer != null) timer.shutdownNow();
    }

    Object handle(String header, String op, ObjectNode input) {
        var actor = deployment.authenticate(header).actor();
        if (!actor.admin()) throw Failure.forbidden();
        if (!List.of("status", "preview", "apply", "departure", "stop").contains(op))
            throw Failure.invisible();
        if (op.equals("apply")) Fields.shape(input, "batchId");
        else if (op.equals("stop")) Fields.shape(input, "confirmation");
        else Fields.shape(input);
        String tenant = actor.tenant();
        return db.transaction(
                () -> {
                    new Permissions(db).authorize(actor);
                    Row link = db.one("dirLink", tenant);
                    long now = System.currentTimeMillis();
                    if (op.equals("status")) return status(tenant, link, now);
                    if (folder == null) throw Failure.unavailable();
                    if (op.equals("departure") || op.equals("stop")) {
                        if (link == null) throw Failure.unavailable();
                        String confirm =
                                op.equals("stop") ? Fields.id(input, "confirmation") : null;
                        try {
                            return stop(actor, link, confirm, now);
                        } catch (Failure e) {
                            if (confirm != null
                                    && (e.code.equals("DIRECTORY_CONFLICT") || e.status == 503))
                                throw reconfirm();
                            throw e;
                        }
                    }
                    var pending = db.one("dirPending", tenant);
                    if (op.equals("preview")) {
                        var p = plan(tenant, link, now);
                        String batch =
                                pending != null
                                                && pending.text("preview_hash")
                                                        .equals(p.signature())
                                        ? pending.text("batch_id")
                                        : stage(actor, p, now);
                        return Map.of(
                                "batchId",
                                batch,
                                "sequence",
                                p.src().sequence(),
                                "departments",
                                p.src().departments().size(),
                                "people",
                                p.src().people().size(),
                                "added",
                                p.add().size(),
                                "changed",
                                p.changed().size(),
                                "disabled",
                                p.remove().size(),
                                "pending",
                                p.pending(),
                                "requiresReview",
                                p.review());
                    }
                    String batch = Fields.id(input, "batchId");
                    var prior = db.one("dirBatch", tenant, batch);
                    if (prior == null) throw Failure.invisible();
                    if (!prior.text("state").equals("applied")) {
                        if (pending == null || !batch.equals(pending.text("batch_id")))
                            throw reconfirm();
                        Preview p;
                        try {
                            p = plan(tenant, link, now);
                        } catch (Failure changed) {
                            throw reconfirm();
                        }
                        if (!p.signature().equals(pending.text("preview_hash"))) throw reconfirm();
                        commit(actor, p, batch, now);
                    }
                    return status(tenant, db.one("dirLink", tenant), System.currentTimeMillis());
                });
    }

    private Object stop(Actor actor, Row link, String confirm, long now) {
        String tenant = actor.tenant(), source = link.text("link_id");
        var src = departure(folder, tenant, link);
        var prior = db.one("dirStopPrior", tenant, source, src.trigger());
        String external = src.external(),
                member = src.actor(),
                seq = String.valueOf(src.sequence());
        if (prior != null) {
            check(src.digest().equals(prior.text("digest")));
            if (confirm == null)
                return Map.of(
                        "externalId",
                        external,
                        "actor",
                        member,
                        "sequence",
                        src.sequence(),
                        "applied",
                        true,
                        "confirmation",
                        prior.text("preview_hash"));
            if (!confirm.equals(prior.text("preview_hash"))
                    || !actor.actor().equals(prior.text("approved_by"))) throw reconfirm();
            return status(tenant, link, now);
        }
        var row = db.one("dirStopTarget", tenant, source, external, member);
        check(
                row != null
                        && row.text("state").equals("matched")
                        && row.text("member_state").equals("active")
                        && now >= link.number("changed_ms")
                        && src.captured() >= link.number("success_ms")
                        && src.captured() <= now
                        && now - src.captured() < link.number("max_age_ms")
                        && src.sequence() > Long.parseLong(link.text("snapshot_key"))
                        && src.sequence() > Long.parseLong(row.text("source_ver")));
        String confirmation =
                hash(
                        "departure-v1",
                        tenant,
                        actor.team(),
                        actor.actor(),
                        link.text("endpoint_ref"),
                        link.text("snapshot_key"),
                        src.digest(),
                        String.valueOf(row.number("stop_rev")));
        if (confirm == null)
            return Map.of(
                    "externalId",
                    external,
                    "actor",
                    member,
                    "sequence",
                    src.sequence(),
                    "applied",
                    false,
                    "confirmation",
                    confirmation);
        if (!confirmation.equals(confirm)) throw reconfirm();
        String batch = id(), object = row.text("object_id");
        String proposal =
                store(
                        tenant,
                        id(),
                        "sync_batch.proposal",
                        Map.of(
                                "add",
                                List.of(),
                                "remove",
                                List.of(object),
                                "handover",
                                List.of(object),
                                "conflict",
                                List.of(),
                                "rules",
                                link.text("plan")),
                        now);
        var employee =
                new Spec(
                        "verified-departure",
                        "1",
                        List.of(
                                new Pair("actor", member),
                                new Pair("capturedAt", String.valueOf(src.captured())),
                                new Pair("externalId", external),
                                new Pair("proof", src.proof())));
        String page =
                store(
                        tenant,
                        id(),
                        "sync_page.payload",
                        Map.of(
                                "org",
                                List.of(),
                                "people",
                                List.of(employee),
                                "groups",
                                List.of(),
                                "edges",
                                List.of(),
                                "version",
                                seq),
                        now);
        db.update("dirRetirePreview", now, tenant);
        db.update(
                "dirStopBatch",
                tenant,
                batch,
                source,
                src.trigger(),
                row.number("stop_rev"),
                seq,
                link.text("scope_hash"),
                confirmation,
                proposal,
                actor.actor(),
                src.proof(),
                now,
                now);
        db.update("dirPage", tenant, batch, seq, page, src.digest(), now);
        check(db.update("dirDisable", now, tenant, member) == 1);
        db.update("dirBarrier", source, seq, batch, now, tenant, member);
        check(db.update("dirStopOne", seq, batch, now, tenant, object, member) == 1);
        db.update("dirStopEdges", now, tenant, source, object);
        db.update(
                "dirAudit",
                tenant,
                id(),
                actor.team(),
                actor.actor(),
                batch,
                "departure",
                source,
                "allowed",
                src.digest(),
                now);
        return status(tenant, db.one("dirLink", tenant), now);
    }

    private static Failure reconfirm() {
        return new Failure(409, "RECONFIRM_REQUIRED");
    }

    private Preview plan(String tenant, Row link, long now) {
        return compare(
                db, read(folder, tenant, now), link, deployment.directoryActors(tenant), now);
    }

    record Status(
            String state,
            boolean reviewing,
            long sequence,
            long departments,
            long people,
            long inactive,
            Long lastSuccessMs,
            Long dueMs) {}

    private Status status(String tenant, Row link, long now) {
        boolean reviewing = db.one("dirPending", tenant) != null;
        Row counts = link == null ? null : db.one("dirStats", tenant, link.text("link_id"));
        String state = "disabled";
        if (folder != null) {
            if (link != null && stale(link, now)) state = "stale";
            else
                try {
                    var src = read(folder, tenant, now);
                    if (link != null
                            && src.digest().equals(link.text("digest"))
                            && src.endpoint().equals(link.text("endpoint_ref")))
                        state =
                                reviewing
                                                || link.number("stop_sequence")
                                                        > Long.parseLong(link.text("snapshot_key"))
                                        ? "blocked"
                                        : "active";
                    else {
                        var p = compare(db, src, link, deployment.directoryActors(tenant), now);
                        state = link != null && (p.review() || reviewing) ? "blocked" : "waiting";
                    }
                } catch (Failure e) {
                    state =
                            link == null && !reviewing && e.status == 503
                                    ? "unconfigured"
                                    : "blocked";
                }
        }
        if (link == null) return new Status(state, reviewing, 0, 0, 0, 0, null, null);
        return new Status(
                state,
                reviewing,
                Long.parseLong(link.text("snapshot_key")),
                counts.number("departments"),
                counts.number("people"),
                counts.number("inactive"),
                link.number("success_ms"),
                link.number("due_ms"));
    }

    private record Pair(String key, String value) {}

    private record Spec(String schema, String revision, List<Pair> items) {}

    private static List<Spec> specs(String schema, JsonNode rows) {
        var result = new java.util.ArrayList<Spec>();
        for (var row : rows) {
            var items =
                    row.properties().stream()
                            .sorted(Map.Entry.comparingByKey())
                            .map(e -> new Pair(e.getKey(), e.getValue().asText()))
                            .toList();
            result.add(new Spec(schema, "1", items));
        }
        return result;
    }

    private String store(String tenant, String key, String schema, Object data, long now) {
        byte[] bytes = Json.bytes(data);
        String aad = new Actor(tenant, "directory", "source", false, false).aad(key);
        check(bytes.length + 28 <= 262144);
        db.update(
                "dirContent",
                tenant,
                key,
                schema,
                hash(bytes),
                bytes.length,
                deployment.keyName,
                deployment.secrets.seal(aad, bytes),
                now,
                now);
        return key;
    }

    private String stage(Actor actor, Preview p, long now) {
        var s = p.src();
        String tenant = s.tenant(),
                link = s.link(),
                plan = s.plan(),
                batch = id(),
                seq = Long.toString(s.sequence());
        store(
                tenant,
                plan,
                "directory_link.plan",
                Map.of(
                        "scope",
                        List.of(s.scope()),
                        "zone",
                        "UTC",
                        "cycle",
                        String.valueOf(s.interval()),
                        "full",
                        "all",
                        "identity",
                        new Spec(
                                "preprovisioned-actor",
                                "1",
                                List.of(new Pair("maxAgeSeconds", String.valueOf(s.age()))))),
                now);
        db.update("dirRetirePreview", now, tenant);
        db.update("dirCreate", tenant, link, s.endpoint(), plan, s.age() * 1000, now, now);
        String proposal =
                store(
                        tenant,
                        id(),
                        "sync_batch.proposal",
                        Map.of(
                                "add",
                                p.add(),
                                "remove",
                                p.remove(),
                                "handover",
                                p.changed(),
                                "conflict",
                                List.of(),
                                "rules",
                                plan),
                        now);
        var edges =
                s.edges().stream().map(e -> new Pair(e.get(0), e.get(1) + "/" + e.get(2))).toList();
        String page =
                store(
                        tenant,
                        id(),
                        "sync_page.payload",
                        Map.of(
                                "org",
                                specs("department", s.departments()),
                                "people",
                                specs("person", s.people()),
                                "groups",
                                List.of(),
                                "edges",
                                edges,
                                "version",
                                seq,
                                "next",
                                s.cursor()),
                        now);
        db.update(
                "dirStage",
                tenant,
                batch,
                link,
                batch,
                p.floor(),
                seq,
                hash(s.scope()),
                p.signature(),
                proposal,
                s.cursor(),
                now,
                now);
        db.update("dirPage", tenant, batch, seq, page, s.digest(), now);
        if (actor != null)
            db.update(
                    "dirAudit",
                    tenant,
                    id(),
                    actor.team(),
                    actor.actor(),
                    batch,
                    "preview",
                    link,
                    "allowed",
                    p.signature(),
                    now);
        return batch;
    }

    /** The authority cursor, stop barriers, objects, edges and audit always commit together. */
    private void commit(Actor actor, Preview p, String batch, long now) {
        var s = p.src();
        String tenant = s.tenant(), link = s.link(), seq = Long.toString(s.sequence());
        for (var entry : p.entries()) {
            String member = entry.member();
            if (member != null) {
                String account = hash(tenant, member);
                db.update("account", account, member, now, now);
                db.update("member", tenant, member, account, member, now, now);
                if (entry.inactive() && db.update("dirDisable", now, tenant, member) > 0)
                    db.update("dirBarrier", link, seq, batch, now, tenant, member);
            }
            db.update(
                    "dirObject",
                    tenant,
                    entry.key(),
                    link,
                    entry.kind(),
                    entry.external(),
                    member,
                    entry.candidate(),
                    seq,
                    batch,
                    entry.state(),
                    now,
                    now);
        }
        db.update("dirDisableEdges", now, tenant, link);
        for (var edge : s.edges())
            db.update(
                    "dirEdge",
                    tenant,
                    link,
                    edge.get(0),
                    edge.get(1),
                    edge.get(2),
                    batch,
                    now,
                    now);
        check(
                db.update(
                                "dirApprove",
                                actor == null ? null : actor.actor(),
                                actor == null ? s.plan() : p.signature(),
                                now,
                                tenant,
                                batch)
                        == 1);
        check(
                db.update(
                                "dirAdvance",
                                s.plan(),
                                s.age() * 1000,
                                now + s.interval() * 1000,
                                s.cursor(),
                                seq,
                                s.captured(),
                                now,
                                tenant,
                                link)
                        == 1);
        db.update(
                "dirAudit",
                tenant,
                id(),
                actor == null ? null : actor.team(),
                actor == null ? "system:directory" : actor.actor(),
                batch,
                actor == null ? "schedule" : "apply",
                link,
                "allowed",
                p.signature(),
                now);
    }

    private void tick() {
        List<Row> due;
        try {
            due = db.transaction(() -> db.all("dirDue", System.currentTimeMillis()));
        } catch (RuntimeException unavailable) {
            return;
        }
        for (var row : due) {
            String tenant = row.text("tenant_id");
            try {
                db.transaction(
                        () -> {
                            runDue(tenant);
                            return null;
                        });
            } catch (RuntimeException failure) {
                try {
                    db.transaction(
                            () -> {
                                Row link = db.one("dirLink", tenant);
                                long now = System.currentTimeMillis();
                                if (link == null
                                        || link.number("due_ms") > now
                                        || db.one("dirPending", tenant) != null) return null;
                                db.update("dirRetry", now + 5000, tenant, link.text("link_id"));
                                db.update(
                                        "dirAudit",
                                        tenant,
                                        id(),
                                        null,
                                        "system:directory",
                                        id(),
                                        "schedule",
                                        link.text("link_id"),
                                        "failed",
                                        "check-input",
                                        now);
                                return null;
                            });
                } catch (RuntimeException unavailable) {
                    /* Retry on the next tick. */
                }
            }
        }
    }

    private void runDue(String tenant) {
        Row link = db.one("dirLink", tenant);
        long now = System.currentTimeMillis();
        if (link == null || link.number("due_ms") > now || db.one("dirPending", tenant) != null)
            return;
        var src = read(folder, tenant, now);
        if (src.digest().equals(link.text("digest"))
                && src.endpoint().equals(link.text("endpoint_ref"))) {
            db.update("dirRetry", now + src.interval() * 1000, tenant, src.link());
            return;
        }
        var p = compare(db, src, link, deployment.directoryActors(tenant), now);
        check(!p.review());
        commit(null, p, stage(null, p, now), now);
    }
}
