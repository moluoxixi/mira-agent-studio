package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Db03Knowledge.Check;
import io.mira.platform.knowledge.DocumentPage;
import io.mira.platform.knowledge.Hit;
import io.mira.platform.knowledge.Products;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.expected;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.write;

final class Db03KnowledgeCalls {
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final Db03Knowledge knowledge;

    Db03KnowledgeCalls(Database db, Db03Access access, Db03Budget budget, Db03Knowledge knowledge) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        this.knowledge = knowledge;
    }

    Object request(Db03Actor a, String op, JsonNode in) {
        switch (op) {
            case "knowledge.probe" -> write(in, "sourceId");
            case "knowledge.search" -> {
                if (in.has("lookupOnly")) {
                    DomainInput.only(in, "requestId", "lookupOnly", "basisId");
                    if (!Fields.bool(in, "lookupOnly")) throw Failure.invalid();
                    return result(a, op, in, searchOrigin(a, in));
                }
                write(in, "query", "basisId");
                Fields.query(in);
            }
            case "knowledge.documents" -> {
                write(in, "page");
                if (Fields.positive(in, "page") > 10000) throw Failure.invalid();
            }
            case "knowledge.chunks" -> {
                write(in, "page", "documentPage", "documentId");
                long page = Fields.positive(in, "documentPage");
                if (page > 10000 || Fields.positive(in, "page") > 10000) throw Failure.invalid();
                String id = Fields.id(in, "documentId");
                var lookup = object().put("requestId", Secrets.hash("page", Fields.id(in, "requestId")))
                        .put("expectedRevision", expected(in)).put("page", page);
                db.transaction(() -> {
                    access.require(a, op);
                    return null;
                });
                var documents = once(a, "knowledge.documents", lookup);
                boolean ready = false;
                for (var row : documents.path("items"))
                    if (id.equals(row.path("id").asText()) && row.path("ready").asBoolean()) ready = true;
                if (!ready) throw Failure.invisible();
            }
            default -> throw Failure.invisible();
        }
        return once(a, op, in);
    }

    private static String searchOrigin(Db03Actor a, JsonNode in) {
        return Secrets.hash("knowledge.search", a.tenant(), a.actor(), Long.toString(a.identityEpoch()),
                DomainInput.space(a), in.has("basisId") ? Fields.id(in, "basisId") : "", Fields.id(in, "requestId"));
    }

    private Check plan(Db03Actor a, String op, JsonNode in, long revision) {
        access.require(a, op);
        if (op.equals("knowledge.probe")) return knowledge.candidate(a, in);
        if (in.has("basisId")) knowledge.requireChat(a, Fields.id(in, "basisId"), revision);
        return knowledge.ready(a, revision, op.equals("knowledge.search") ? "search" : "browse");
    }

    private ObjectNode once(Db03Actor a, String op, JsonNode in) {
        var outbound = new AtomicReference<Check>();
        var receipt = (JsonNode) access.command(a, op, in, () -> {
            var check = plan(a, op, in, expected(in));
            String origin = op.equals("knowledge.search") ? searchOrigin(a, in) : Database.id();
            long now = System.currentTimeMillis();
            if (op.equals("knowledge.probe")) changed(db.update("test.start", a.tenant(), origin, "knowledge",
                    check.source().id(), expected(in), check.digest(), a.actor(), a.space(), now));
            budget.reserve(a, origin, op, check.target().unitE8(),
                    new Db03Budget.Usage(in.has("basisId") ? Fields.id(in, "basisId") : null, null, null, null));
            changed(db.update("kb.use", a.tenant(), origin, a.actor(), a.space(), check.membership(),
                    op, check.source().id(), check.digest(), expected(in), check.grant(), now));
            budget.sent(a, origin);
            outbound.set(check);
            return object().put("origin", origin);
        });
        String origin = receipt.path("origin").asText();
        if (outbound.get() != null) send(a, op, in, origin, outbound.get());
        return result(a, op, in, origin);
    }

    private ObjectNode result(Db03Actor a, String op, JsonNode in, String origin) {
        return db.transaction(() -> {
            access.require(a, op);
            var row = found(db.one("kb.read", a.tenant(), origin, a.actor(), a.space()));
            if (!op.equals(row.text("action"))) throw Failure.invisible();
            Db03Knowledge.current(row, plan(a, op, in, row.number("revision")));
            return switch (row.text("state")) {
                case "done" -> access.content(a, "kb-result", row.text("result_id"));
                case "mismatch" -> throw Failure.mismatch();
                case "rejected" -> throw Failure.forbidden();
                default -> throw new Failure(409, "DELIVERY_UNKNOWN");
            };
        });
    }

    private void send(Db03Actor a, String op, JsonNode in, String origin, Check check) {
        var target = check.target();
        var source = check.source();
        boolean probe = op.equals("knowledge.probe");
        List<Hit> hits = null;
        DocumentPage page = null;
        try (var products = new Products()) {
            if (probe || op.equals("knowledge.search")) {
                hits = products.retrieve(target.kind(), target.baseUrl(), source.dataset(), target.token(),
                        target.timeoutMs(), probe ? Products.PROBE : Fields.query(in));
            } else {
                page = products.browse(target.kind(), target.baseUrl(), source.dataset(), target.token(),
                        target.timeoutMs(), Fields.positive(in, "page"),
                        op.equals("knowledge.chunks") ? Fields.id(in, "documentId") : null);
            }
        } catch (Failure failure) {
            db.transaction(() -> {
                finish(a, origin, probe, failure.code.equals("SOURCE_MISMATCH") ? "mismatch" : "unknown", null);
                return null;
            });
            return;
        }
        var found = hits;
        var documentPage = page;
        db.transaction(() -> {
            budget.settle(a, origin, target.unitE8());
            try {
                if (!plan(a, op, in, expected(in)).equals(check)) throw Failure.forbidden();
            } catch (Failure denied) {
                finish(a, origin, probe, "rejected", null);
                return null;
            }
            ObjectNode result;
            if (probe) {
                long expires = Math.min(System.currentTimeMillis() + 300000L, source.expires());
                changed(db.update("kb.test", a.tenant(), origin, target.kind(), check.packageDigest(), source.id(),
                        check.digest(), expected(in), a.actor(), a.space(), check.membership(), check.grant(), expires));
                result = object().put("sourceId", source.id()).put("title", source.title())
                        .put("provider", target.kind()).put("confirmation", origin).put("expiresMs", expires);
            } else if (found != null) result = citations(a, origin, found, in);
            else result = documents(a, op, check, documentPage);
            finish(a, origin, probe, "done", access.putContent(a, "kb-result", result));
            return null;
        });
    }

    private void finish(Db03Actor a, String origin, boolean probe, String state, String content) {
        changed(db.update("kb.finish", state, content, a.tenant(), origin));
        if (probe) changed(db.update("test.finish", switch (state) {
            case "done" -> "verified";
            case "mismatch" -> "failed";
            default -> state;
        }, System.currentTimeMillis(), null, a.tenant(), origin));
    }

    private ObjectNode citations(Db03Actor a, String origin, List<Hit> hits, JsonNode in) {
        var result = object();
        var items = result.putArray("items");
        for (var hit : hits) {
            String id = Database.id();
            var snapshot = object().put("citationId", id).put("documentId", hit.documentId()).put("chunkId", hit.chunkId())
                    .put("title", hit.title()).put("score", hit.score()).put("text", hit.text());
            String content = access.putContent(a, "citation", snapshot);
            changed(db.update("kb.snapshot", a.tenant(), id, origin, content, Db03Access.digest(snapshot)));
            changed(db.update("kb.lineage", a.tenant(), id, "search", origin, System.currentTimeMillis()));
            if (in.has("basisId")) changed(db.update("kb.lineage", a.tenant(), id, "chatBasis",
                    Fields.id(in, "basisId"), System.currentTimeMillis()));
            items.add(snapshot);
        }
        return result;
    }

    private ObjectNode documents(Db03Actor a, String op, Check check, DocumentPage page) {
        var result = object().put("page", page.page()).put("more", page.more());
        var items = result.putArray("items");
        for (var row : page.items()) {
            try {
                var record = Json.object(Json.bytes(row));
                if (op.equals("knowledge.documents") && record.path("ready").asBoolean()) {
                    String doc = Secrets.hash(check.binding(), Fields.id(record, "id"));
                    String version = Db03Access.digest(record);
                    db.update("kb.doc", a.tenant(), doc, check.binding(), Secrets.hash(Fields.string(record, "id")));
                    if (db.one("kb.version", a.tenant(), doc, version) == null) {
                        changed(db.update("kb.page", a.tenant(), doc, version, access.putContent(a, "kb-doc", record),
                                System.currentTimeMillis()));
                    }
                    record.put("documentVersion", version);
                }
                items.add(record);
            } catch (java.io.IOException ex) {
                throw Failure.malformed();
            }
        }
        return result;
    }
}
