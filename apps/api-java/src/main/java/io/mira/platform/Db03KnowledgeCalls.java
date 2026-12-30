package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.expected;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Db03Knowledge.Check;
import io.mira.platform.knowledge.DocumentPage;
import io.mira.platform.knowledge.Hit;
import io.mira.platform.knowledge.Products;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

final class Db03KnowledgeCalls {
    private static final String KNOWLEDGE_PROBE = "knowledge.probe";
    private static final String KNOWLEDGE_SEARCH = "knowledge.search";
    static final Map<String, Set<String>> ROUTES =
            Map.of("knowledge", Set.of("probe", "search", "documents", "chunks"));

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
            case KNOWLEDGE_PROBE -> write(in, "sourceId", "lookupOnly");
            case KNOWLEDGE_SEARCH -> {
                if (in.has("lookupOnly")) {
                    Fields.only(in, "requestId", "lookupOnly", "basisId");
                    if (!Fields.bool(in, "lookupOnly")) throw Failure.invalid();
                    return result(a, op, in, searchOrigin(a, in));
                }
                write(in, "query", "basisId");
                Fields.query(in);
            }
            case "knowledge.documents" -> {
                write(in, "page", "lookupOnly");
                if (Fields.positive(in, "page") > 10000) throw Failure.invalid();
            }
            case "knowledge.chunks" -> {
                write(in, "page", "documentPage", "documentId", "lookupOnly");
                long page = Fields.positive(in, "documentPage");
                if (page > 10000 || Fields.positive(in, "page") > 10000) throw Failure.invalid();
                String id = Fields.id(in, "documentId");
                var lookup = object().put("requestId", Secrets.hash("page", Fields.id(in, "requestId")))
                        .put("expectedRevision", expected(in)).put("page", page);
                if (in.has("lookupOnly")) lookup.set("lookupOnly", in.get("lookupOnly"));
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
        return Secrets.hash(KNOWLEDGE_SEARCH, a.tenant(), a.actor(), Long.toString(a.identityEpoch()),
                DomainInput.space(a), in.has("basisId") ? Fields.id(in, "basisId") : "", Fields.id(in, "requestId"));
    }

    private Check plan(Db03Actor a, String op, JsonNode in, long revision) {
        access.require(a, op);
        if (KNOWLEDGE_PROBE.equals(op)) return knowledge.candidate(a, in);
        if (in.has("basisId")) knowledge.requireChat(a, Fields.id(in, "basisId"), revision);
        return knowledge.ready(a, revision, KNOWLEDGE_SEARCH.equals(op) ? "search" : "browse");
    }

    private ObjectNode once(Db03Actor a, String op, JsonNode in) {
        var outbound = new AtomicReference<Check>();
        var receipt =
                (JsonNode)
                        access.resourceCommand(
                                a,
                                op,
                                in,
                                () -> {
                                    var check = plan(a, op, in, expected(in));
                                    String origin =
                                            KNOWLEDGE_SEARCH.equals(op)
                                                    ? searchOrigin(a, in)
                                                    : Database.id();
                                    long now = System.currentTimeMillis();
                                    if (KNOWLEDGE_PROBE.equals(op))
                                        changed(
                                                db.model.write(
                                                        new ModelStore.TestStart(
                                                                a.tenant(),
                                                                origin,
                                                                "knowledge",
                                                                check.source().id(),
                                                                expected(in),
                                                                check.digest(),
                                                                a.actor(),
                                                                a.space(),
                                                                now)));
                                    budget.reserve(
                                            a,
                                            origin,
                                            op,
                                            check.target().unitE8(),
                                            new Db03Budget.Usage(
                                                    in.has("basisId")
                                                            ? Fields.id(in, "basisId")
                                                            : null,
                                                    null,
                                                    null,
                                                    null));
                                    changed(
                                            db.knowledge.write(
                                                    new KnowledgeStore.KbUse(
                                                            a.tenant(),
                                                            origin,
                                                            a.actor(),
                                                            a.space(),
                                                            check.membership(),
                                                            op,
                                                            check.source().id(),
                                                            check.digest(),
                                                            expected(in),
                                                            check.grant(),
                                                            now)));
                                    budget.sent(a, origin);
                                    outbound.set(check);
                                    return object().put("origin", origin);
                                });
        String origin = receipt.path("origin").asText();
        if (outbound.get() != null) send(a, op, in, origin, outbound.get());
        return result(a, op, in, origin);
    }

    private ObjectNode result(Db03Actor a, String op, JsonNode in, String origin) {
        return db.transaction(
                () -> {
                    access.require(a, op);
                    var row =
                            found(
                                    db.knowledge.read(
                                            new KnowledgeStore.KbRead(
                                                    a.tenant(), origin, a.actor(), a.space())));
                    if (!op.equals(row.action())) throw Failure.invisible();
                    Db03Knowledge.current(row, plan(a, op, in, row.revision()));
                    return switch (row.state()) {
                        case "done" -> {
                            var receipt = access.content(a, "kb-result", row.result_id());
                            if (!KNOWLEDGE_SEARCH.equals(op)) yield receipt;
                            var result = object();
                            var refs = result.putArray("items");
                            for (var item : Fields.list(receipt, "items", 4))
                                refs.addObject().put("citationId", Fields.id(item, "citationId"));
                            yield result;
                        }
                        case "mismatch" -> throw Failure.mismatch();
                        case "rejected" -> throw Failure.forbidden();
                        default -> throw new Failure(409, "DELIVERY_UNKNOWN");
                    };
                });
    }

    private void send(Db03Actor a, String op, JsonNode in, String origin, Check check) {
        var target = check.target();
        var source = check.source();
        boolean probe = KNOWLEDGE_PROBE.equals(op);
        List<Hit> hits = null;
        DocumentPage page = null;
        try (var products = new Products()) {
            if (probe || KNOWLEDGE_SEARCH.equals(op)) {
                hits = products.retrieve(target.kind(), target.baseUrl(), source.dataset(), target.token(),
                        target.timeoutMs(), probe ? Products.PROBE : Fields.query(in));
            } else {
                page = products.browse(target.kind(), target.baseUrl(), source.dataset(), target.token(),
                        target.timeoutMs(), Fields.positive(in, "page"),
                        "knowledge.chunks".equals(op) ? Fields.id(in, "documentId") : null);
            }
        } catch (Failure failure) {
            db.transaction(() -> {
                finish(a, origin, probe, "SOURCE_MISMATCH".equals(failure.code) ? "mismatch" : "unknown", null);
                return null;
            });
            return;
        }
        var found = hits;
        var documentPage = page;
        db.transaction(
                () -> {
                    budget.settle(a, origin, target.unitE8());
                    try {
                        if (!plan(a, op, in, expected(in)).equals(check)) throw Failure.forbidden();
                    } catch (Failure denied) {
                        finish(a, origin, probe, "rejected", null);
                        return null;
                    }
                    ObjectNode result;
                    if (probe) {
                        long expires =
                                Math.min(System.currentTimeMillis() + 300000L, source.expires());
                        changed(
                                db.knowledge.write(
                                        new KnowledgeStore.KbTest(
                                                a.tenant(),
                                                origin,
                                                target.kind(),
                                                check.packageDigest(),
                                                source.id(),
                                                check.digest(),
                                                expected(in),
                                                a.actor(),
                                                a.space(),
                                                check.membership(),
                                                check.grant(),
                                                expires)));
                        result =
                                object().put("sourceId", source.id())
                                        .put("title", source.title())
                                        .put("provider", target.kind())
                                        .put("confirmation", origin)
                                        .put("expiresMs", expires);
                    } else if (found != null) result = citations(a, origin, found, in);
                    else result = documents(a, op, check, documentPage);
                    finish(a, origin, probe, "done", access.putContent(a, "kb-result", result));
                    return null;
                });
    }

    private void finish(Db03Actor a, String origin, boolean probe, String state, String content) {
        changed(
                db.knowledge.write(
                        new KnowledgeStore.KbFinish(state, content, a.tenant(), origin)));
        if (probe)
            changed(
                    db.model.write(
                            new ModelStore.TestFinish(
                                    switch (state) {
                                        case "done" -> "verified";
                                        case "mismatch" -> "failed";
                                        default -> state;
                                    },
                                    System.currentTimeMillis(),
                                    null,
                                    a.tenant(),
                                    origin)));
    }

    private ObjectNode citations(Db03Actor a, String origin, List<Hit> hits, JsonNode in) {
        var result = object();
        var items = result.putArray("items");
        for (var hit : hits) {
            String id = Database.id();
            var snapshot = object().put("citationId", id).put("documentId", hit.documentId()).put("chunkId", hit.chunkId())
                    .put("title", hit.title()).put("score", hit.score()).put("text", hit.text());
            String content = access.putContent(a, "citation", snapshot);
            changed(
                    db.knowledge.write(
                            new KnowledgeStore.KbSnapshot(
                                    a.tenant(), id, origin, content, Secrets.digest(snapshot))));
            changed(
                    db.knowledge.write(
                            new KnowledgeStore.KbLineage(
                                    a.tenant(), id, "search", origin, System.currentTimeMillis())));
            if (in.has("basisId"))
                changed(
                        db.knowledge.write(
                                new KnowledgeStore.KbLineage(
                                        a.tenant(),
                                        id,
                                        "chatBasis",
                                        Fields.id(in, "basisId"),
                                        System.currentTimeMillis())));
            items.addObject().put("citationId", id);
        }
        return result;
    }

    private ObjectNode documents(Db03Actor a, String op, Check check, DocumentPage page) {
        var result = object().put("page", page.page()).put("more", page.more());
        var items = result.putArray("items");
        for (var row : page.items()) {
            try {
                var record = Json.object(Json.bytes(row));
                if ("knowledge.documents".equals(op) && record.path("ready").asBoolean()) {
                    String doc = Secrets.hash(check.binding(), Fields.id(record, "id"));
                    String version = Secrets.digest(record);
                    db.knowledge.write(
                            new KnowledgeStore.KbDoc(
                                    a.tenant(),
                                    doc,
                                    check.binding(),
                                    Secrets.hash(Fields.string(record, "id"))));
                    if (db.knowledge.read(new KnowledgeStore.KbVersion(a.tenant(), doc, version))
                            == null) {
                        changed(
                                db.knowledge.write(
                                        new KnowledgeStore.KbPage(
                                                a.tenant(),
                                                doc,
                                                version,
                                                access.putContent(a, "kb-doc", record),
                                                System.currentTimeMillis())));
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
