package io.mira.platform.catalog;

import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.DomainInput.text;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.capabilities.Capabilities;
import io.mira.platform.capabilities.CapabilityEvents;
import io.mira.platform.catalogops.CatalogOps;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class Catalog {
    public static final Map<String, Set<String>> ROUTES = Map.of("capabilities", Set.of("search"));
    private static final String REQUEST_ID = "requestId";
    private static final String KIND = "kind";
    private static final String GATEWAY_MODE = "gateway";
    private final Database db;
    private final CatalogStore store;
    private final Access access;
    private final Capabilities source;
    private final CatalogIndex index;
    private final CatalogOps ops;

    public Catalog(
            Database db,
            Access access,
            Capabilities source,
            CatalogOps ops,
            CatalogSources sources) {
        this.db = db;
        this.store = new CatalogStore(db);
        this.access = access;
        this.source = source;
        this.ops = ops;
        this.index = new CatalogIndex(db, access.config(), ops, sources);
    }

    public void tick() {
        for (var tenant : access.config().tenants()) {
            String id = Fields.id(tenant, "tenant");
            for (var target : tenant.path("spaces"))
                db.transaction(() -> index.prepare(id, Fields.id(target, "spaceId"), false));
        }
    }

    private record Query(String value, String purpose, String kind, int size, String cursor) {
        static Query read(JsonNode input) {
            Fields.only(input, REQUEST_ID, "query", "purpose", KIND, "pageSize", "cursor");
            String value = text(input, "query", 200);
            if (Fields.white(value.charAt(0)) || Fields.white(value.charAt(value.length() - 1)))
                throw Failure.invalid();
            long size = input.has("pageSize") ? Fields.positive(input, "pageSize") : 20;
            if (size > 100) throw Failure.invalid();
            String purpose = Fields.choice(input, "purpose", "author", "browse", "match");
            String kind =
                    input.has(KIND)
                            ? Fields.choice(
                                    input,
                                    KIND,
                                    "agent",
                                    "skill",
                                    "soul",
                                    "service",
                                    "tool",
                                    "knowledge")
                            : "";
            return new Query(
                    value,
                    purpose,
                    kind,
                    (int) size,
                    input.has("cursor") ? text(input, "cursor", 4096) : null);
        }
    }

    public Object handle(Actor a, String operation, JsonNode input) {
        if (!"capabilities.search".equals(operation)) throw Failure.invisible();
        var request = Query.read(input);
        var config = access.config();
        var metrics = new Metrics();
        var counter = new Database.Counter();
        java.util.function.Supplier<ObjectNode> work =
                () -> {
                    access.command(
                            a,
                            operation,
                            input,
                            () -> {
                                access.require(a, "capabilities.describe");
                                return Map.of(REQUEST_ID, Fields.id(input, REQUEST_ID));
                            });
                    return search(a, request, metrics, Subject.PREFERRED);
                };
        if (!config.rehearsal() || !"1".equals(config.environment().get("MIRA_CATALOG_METRICS")))
            return work.get();
        long started = System.nanoTime();
        var page = db.measure(counter, work);
        var sample =
                object().put("requestHash", Secrets.hash(Fields.id(input, REQUEST_ID)))
                        .put("elapsedMs", (System.nanoTime() - started) / 1e6)
                        .put("lookupMs", metrics.lookup / 1e6)
                        .put("queries", counter.queries)
                        .put("visible", page.path("total").asLong());
        System.out.println("MIRA_CATALOG_METRICS " + sample);
        return page;
    }

    private static final class Metrics {
        long lookup;
    }

    private enum Gateway {
        SKIP,
        READY,
        PENDING
    }

    private long guard(Actor a) {
        access.require(a, "capabilities.search");
        access.require(a, "capabilities.describe");
        return access.member(a, space(a));
    }

    private Gateway gateway(Actor a) {
        if (!access.config().capabilities().contains("onboarding")) return Gateway.SKIP;
        var rights = db.transaction(() -> access.permissions(a));
        if (!rights.contains("enterprise.read") || !rights.contains("onboarding.readResult"))
            return Gateway.SKIP;
        try {
            return source.syncGateway(a) ? Gateway.PENDING : Gateway.READY;
        } catch (Failure unavailable) {
            return Gateway.PENDING;
        }
    }

    private static ObjectNode reference(Projections.CatalogCandidate row) {
        return Capabilities.reference(
                row.kind(),
                row.resource_id(),
                row.version(),
                row.delivery_mode(),
                row.reference_id(),
                row.reference_version());
    }

    private Map<String, CatalogStore.IndexHitsView> candidates(
            CatalogIndex.Context context, CatalogText text, String kind, String subject) {
        var plan = context.plan();
        var byId = new LinkedHashMap<String, CatalogStore.IndexHitsView>();
        var keys = new LinkedHashSet<String>();
        if (!subject.isEmpty()) keys.add(subject);
        else {
            keys.add(text.text());
            keys.addAll(text.concepts());
        }
        for (var word : keys) {
            String token = plan.token(word);
            String after = "";
            while (true) {
                var rows =
                        store.list(
                                new CatalogStore.IndexHits(
                                        plan.tenant(),
                                        plan.space(),
                                        context.active(),
                                        token,
                                        kind,
                                        after));
                for (var row : rows) byId.put(row.capability_id(), row);
                if (rows.size() < CapabilityEvents.PAGE_SIZE) break;
                after = rows.getLast().capability_id();
            }
        }
        return byId;
    }

    private record Ranked(ObjectNode item, long score) {
        // The installation-specific ID comes last so equal scores sort by visible references.
        private static final Comparator<Ranked> ORDER =
                Comparator.comparingLong(Ranked::score)
                        .reversed()
                        .thenComparing(r -> r.ref().path(KIND).asText())
                        .thenComparing(Ranked::resource)
                        .thenComparingLong(r -> r.ref().path("version").asLong())
                        .thenComparing(r -> r.ref().path("serviceId").asText())
                        .thenComparingLong(r -> r.ref().path("serviceVersion").asLong())
                        .thenComparing(r -> r.ref().path("basisId").asText())
                        .thenComparing(r -> r.item().path("access").path("path").asText())
                        .thenComparing(Ranked::id);

        private JsonNode ref() {
            return item.path("ref");
        }

        private String resource() {
            return ref().path(ref().has("itemId") ? "itemId" : "id").asText();
        }

        String id() {
            return item.path("capabilityId").asText();
        }
    }

    // Browsing may suggest related tools. An automatic plan cannot widen an unconfirmed scope.
    private enum Subject {
        REQUIRED,
        PREFERRED,
        IGNORE
    }

    public ObjectNode search(Actor a, JsonNode input, boolean selected) {
        return search(
                a,
                Query.read(input),
                new Metrics(),
                selected ? Subject.PREFERRED : Subject.REQUIRED);
    }

    private record Lookup(Map<String, ObjectNode> items, boolean partial) {}

    private Lookup lookup(
            Actor a,
            Collection<? extends Projections.CatalogCandidate> rows,
            Gateway status,
            Metrics metrics) {
        if (status != Gateway.READY) return new Lookup(Map.of(), false);
        var refs =
                rows.stream()
                        .filter(row -> GATEWAY_MODE.equals(row.delivery_mode()))
                        .map(Catalog::reference)
                        .toList();
        if (refs.isEmpty()) return new Lookup(Map.of(), false);
        long started = System.nanoTime();
        try {
            return new Lookup(source.lookupGateway(a, refs), false);
        } catch (Failure e) {
            return new Lookup(Map.of(), e.isServerError());
        } finally {
            metrics.lookup += System.nanoTime() - started;
        }
    }

    private ObjectNode visible(
            Actor a,
            Projections.CatalogCandidate row,
            Lookup remote,
            Projections.CapabilityGetView fresh) {
        ObjectNode item;
        try {
            item =
                    GATEWAY_MODE.equals(row.delivery_mode())
                            ? remote.items().get(row.capability_id())
                            : source.local(a, reference(row));
        } catch (Failure e) {
            if (e.isServerError()) throw e;
            return null;
        }
        if (item == null
                || !row.capability_id().equals(item.path("capabilityId").asText())
                || !row.digest().equals(item.path("definition").path("digest").asText()))
            return null;
        return fresh != null && fresh.revision() == row.revision() && "active".equals(fresh.state())
                        && space(a).equals(fresh.target_space())
                ? item
                : null;
    }

    // A stream may stall before the first posting. Only visible facts can affect coverage.
    private boolean blocked(Actor a, String kind, Gateway status, Metrics metrics) {
        String after = "";
        while (true) {
            var query = new CatalogStore.IndexBlocked(a.tenant(), space(a), kind, after);
            var rows = db.transaction(() -> store.list(query));
            if (rows.isEmpty()) return false;
            var remote = lookup(a, rows, status, metrics);
            if (remote.partial()
                    || db.transaction(
                            () -> {
                                var facts = CapabilityEvents.batch(
                                        db, a.tenant(), rows, CatalogStore.IndexBlockedView::capability_id);
                                return rows.stream().anyMatch(row ->
                                        visible(a, row, remote, facts.get(row.capability_id())) != null);
                            }))
                return true;
            if (rows.size() < 50) return false;
            after = rows.getLast().capability_id();
        }
    }

    private record Selection(
            CatalogIndex.Context context,
            CatalogText query,
            String subject,
            Map<String, CatalogStore.IndexHitsView> rows,
            CatalogOps.Revisions revisions) {
        boolean needsLookup(Selection before) {
            for (var row : rows.values()) {
                if (!GATEWAY_MODE.equals(row.delivery_mode())) continue;
                var prior = before.rows().get(row.capability_id());
                if (prior == null
                        || !GATEWAY_MODE.equals(prior.delivery_mode())
                        || prior.revision() != row.revision()
                        || !prior.digest().equals(row.digest())) return true;
            }
            return false;
        }
    }

    private Selection select(Actor a, Query request, Subject mode) {
        var context = index.prepare(a.tenant(), space(a), false);
        var plan = context.plan();
        var query = plan.text(request.value());
        int boundary = query.text().indexOf('。');
        String subject =
                mode != Subject.IGNORE
                                && "match".equals(request.purpose())
                                && boundary > 0
                                && boundary + 1 < query.text().length()
                        ? query.text().substring(0, boundary).strip()
                        : "";
        return new Selection(
                context, query, subject, candidates(context, query, request.kind(), subject),
                ops == null ? null : ops.revisions(a));
    }

    private ObjectNode search(Actor a, Query request, Metrics metrics, Subject mode) {
        long epoch = db.transaction(() -> guard(a));
        long syncStart = System.nanoTime();
        var status = gateway(a);
        metrics.lookup += System.nanoTime() - syncStart;
        var selection =
                db.transaction(
                        () -> {
                            if (epoch != guard(a)) throw conflict();
                            return select(a, request, mode);
                        });
        record Result(Selection recheck, ObjectNode page) {}
        for (int pass = 0; ; pass++) {
            var initial = selection;
            var remote = lookup(a, initial.rows().values(), status, metrics);
            boolean incomplete =
                    status == Gateway.PENDING
                            || remote.partial()
                            || initial.context().pending()
                            || !initial.context().plan().policy().approved()
                            || blocked(a, request.kind(), status, metrics);
            var result =
                    db.transaction(
                            () -> {
                                if (epoch != guard(a)) throw conflict();
                                // A review can replace postings and erase the old vector during lookup.
                                boolean refreshed =
                                        ops != null && !initial.revisions().equals(ops.revisions(a));
                                var selected = refreshed ? select(a, request, mode) : initial;
                                if (refreshed && status == Gateway.READY && !remote.partial()
                                        && selected.needsLookup(initial)) return new Result(selected, null);
                                return new Result(
                                        null,
                                        rank(a, request, mode, epoch, selected, remote, incomplete));
                            });
            if (result.recheck() == null)
                return result.page() == null
                        ? search(a, request, metrics, Subject.IGNORE)
                        : result.page();
            if (pass > 0) throw conflict();
            selection = result.recheck();
        }
    }

    private ObjectNode rank(
            Actor a,
            Query request,
            Subject mode,
            long epoch,
            Selection selected,
            Lookup remote,
            boolean incomplete) {
        var context = selected.context();
        var plan = context.plan();
        boolean partial = incomplete || context.pending() || !plan.policy().approved();
        var query = selected.query();
        var subject = selected.subject();
        var ranked = new ArrayList<Ranked>();
        var rows = List.copyOf(selected.rows().values());
        for (int start = 0; start < rows.size(); start += CapabilityEvents.PAGE_SIZE) {
            var batch = rows.subList(start, Math.min(start + CapabilityEvents.PAGE_SIZE, rows.size()));
            var facts = CapabilityEvents.batch(db, a.tenant(), batch, CatalogStore.IndexHitsView::capability_id);
            var allowed = new LinkedHashMap<CatalogStore.IndexHitsView, ObjectNode>();
            for (var row : batch) {
                var item = visible(a, row, remote, facts.get(row.capability_id()));
                if (item == null) continue;
                if (GATEWAY_MODE.equals(row.delivery_mode())) source.reviewed(a, item);
                allowed.put(row, item);
            }
            var vectors = index.vectors(context, allowed.keySet());
            for (var entry : allowed.entrySet()) {
                var row = entry.getKey();
                var item = entry.getValue();
                var vector = vectors.getOrDefault(row.work_key(), List.of());
                var title = plan.text(item.path("description").path("title").asText());
                long score = query.score(title, row.resource_id(), vector);
                if (vector.isEmpty()) partial = true;
                if (score == 0) continue;
                ranked.add(new Ranked(item, score));
            }
        }
        ranked.sort(Ranked.ORDER);
        var questions = new LinkedHashSet<String>();
        if (!subject.isEmpty() && ranked.isEmpty()) {
            if (mode == Subject.PREFERRED) return null;
            partial = true;
            questions.add("请核对首句中的业务范围，或手动选择可用的工具版本。");
        }
        for (var term : plan.terms()) {
            if (questions.size() == 20) break;
            if (term.ambiguous() && request.value().contains(term.term()))
                questions.add("请确认“" + term.term() + "”采用的业务口径。");
        }
        String scope =
                Secrets.hash(
                        "catalog.search",
                        access.config().installationId(),
                        a.tenant(),
                        space(a),
                        a.actor(),
                        Long.toString(a.identityEpoch()),
                        Long.toString(epoch),
                        request.purpose(),
                        request.kind(),
                        request.value(),
                        Integer.toString(request.size()),
                        plan.generation(),
                        context.active(),
                        Secrets.hash(Json.bytes(ranked)));
        return page(scope, ranked, request, partial, List.copyOf(questions));
    }

    private ObjectNode page(
            String scope, List<Ranked> rows, Query input, boolean partial, List<String> questions) {
        var secrets = access.config().secrets();
        var encoder = Base64.getUrlEncoder().withoutPadding();
        int start = 0;
        if (input.cursor() != null) {
            String token = input.cursor();
            if (token.length() <= 64) throw conflict();
            try {
                String encoded = token.substring(64);
                byte[] bytes = Base64.getUrlDecoder().decode(encoded);
                if (!encoder.encodeToString(bytes).equals(encoded)) throw conflict();
                var cursor = secrets.open(scope, bytes, token.substring(0, 64));
                long position = Fields.positive(cursor, "position");
                if (position >= rows.size()
                        || !rows.get((int) position - 1).id().equals(cursor.path("key").asText())
                        || Fields.positive(cursor, "expiresMs") <= System.currentTimeMillis())
                    throw conflict();
                start = (int) position;
            } catch (IllegalArgumentException | Failure invalid) {
                throw conflict();
            }
        }
        int end = Math.min(start + input.size(), rows.size());
        var result =
                object().put("total", rows.size())
                        .put("coverage", partial ? "partial" : "complete");
        var items = result.putArray("items");
        rows.subList(start, end).forEach(row -> items.add(row.item()));
        questions.forEach(result.putArray("questions")::add);
        if (end < rows.size()) {
            byte[] data =
                    Json.bytes(
                            object().put("position", end)
                                    .put("key", rows.get(end - 1).id())
                                    .put("expiresMs", System.currentTimeMillis() + 900_000));
            result.put(
                    "next", Secrets.hash(data) + encoder.encodeToString(secrets.seal(scope, data)));
        }
        return result;
    }

    public ObjectNode repair(Actor a, boolean rebuild, long expectedRevision) {
        String tenant = a.tenant();
        String scope = space(a);
        var key = new CatalogStore.IndexScope(tenant, scope);
        var current = store.read(key);
        if (rebuild) {
            if (expectedRevision != (current == null ? 0 : current.revision())) throw conflict();
            index.prepare(tenant, scope, true);
            current = found(store.read(key));
        }
        var plan = index.plan(tenant, scope);
        int backlog = 0;
        int missing = 0;
        int processed = 0;
        int duplicates = 0;
        int invalid = 0;
        long watermark = 0;
        long head = 0;
        long cleaned = 0;
        var titles = new HashSet<String>();
        String after = "";
        while (true) {
            var rows = store.list(new CatalogStore.IndexSnapshot(tenant, scope, after));
            for (var row : rows) {
                var fact = found(source.fact(tenant, row.capability_id()));
                if (GATEWAY_MODE.equals(fact.delivery_mode())) continue;
                try {
                    var item =
                            source.local(
                                    a,
                                    Capabilities.reference(
                                            fact.kind(),
                                            fact.resource_id(),
                                            fact.version(),
                                            fact.delivery_mode(),
                                            fact.reference_id(),
                                            fact.reference_version()));
                    if (!fact.capability_id().equals(item.path("capabilityId").asText())) continue;
                    String title = item.path("description").path("title").asText();
                    if (title.isBlank()) missing++;
                    if (!titles.add(title)) duplicates++;
                    var health =
                            found(
                                    store.read(
                                            new CatalogStore.IndexHealth(
                                                    tenant, fact.capability_id())));
                    watermark += health.watermark();
                    head += health.head();
                    cleaned +=
                            found(
                                            store.read(
                                                    new CatalogStore.IndexCleaned(
                                                            tenant, scope, fact.capability_id())))
                                    .n();
                    if (health.watermark() != health.head() || health.head() == 0) backlog++;
                    else
                        switch (index.check(plan, fact)) {
                            case BACKLOG -> backlog++;
                            case INVALID -> invalid++;
                            case PROCESSED -> processed++;
                        }
                } catch (Failure e) {
                    if (e.isServerError()) throw e;
                }
            }
            if (rows.size() < CapabilityEvents.PAGE_SIZE) break;
            after = rows.getLast().capability_id();
        }
        return object().put("revision", current == null ? 0 : current.revision())
                .put("backlog", backlog)
                .put("invalid", invalid)
                .put("missing", missing)
                .put("duplicates", duplicates)
                .put("processed", processed)
                .put("cleaned", cleaned)
                .put("watermark", watermark)
                .put("head", head)
                .put("checkedMs", current == null ? 0 : current.checked_ms())
                .put("costE8", 0);
    }
}
