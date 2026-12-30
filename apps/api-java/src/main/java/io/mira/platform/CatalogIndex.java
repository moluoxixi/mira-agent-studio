package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** All writes here are local, deterministic and in the caller's transaction. */
final class CatalogIndex {
    private static final String MODEL = "local-subword-v1";
    private final Database db;
    private final Db03Config config;
    private final CatalogStore store;
    private final Db03CatalogOps ops;
    private final Map<String, Policy> policies = new HashMap<>();

    record Policy(
            JsonNode tenant,
            String model,
            String processor,
            String region,
            int dimensions,
            long maxVectors,
            boolean approved) {}

    record Plan(
            String tenant,
            String space,
            Policy policy,
            String generation,
            String processorGeneration,
            List<Db03CatalogOps.Term> terms) {
        String token(String word) {
            return Secrets.hash("catalog/1", tenant, space, word);
        }

        CatalogText text(String value) {
            return CatalogText.of(value, terms, policy.dimensions());
        }
    }

    record Context(Plan plan, String active, boolean pending) {}

    CatalogIndex(Database db, Db03Config config, Db03CatalogOps ops) {
        this.db = db;
        this.config = config;
        this.ops = ops;
        this.store = db.catalog;
        for (var tenant : config.tenants()) {
            var settings =
                    tenant.has("catalogIndex") ? tenant.get("catalogIndex") : DomainInput.object();
            Fields.only(
                    settings,
                    "approved",
                    "model",
                    "processor",
                    "region",
                    "dimensions",
                    "maxVectors");
            long dimensions =
                    settings.has("dimensions") ? Fields.positive(settings, "dimensions") : 512;
            if (!Set.of(256L, 512L, 1024L, 2048L).contains(dimensions)) throw Failure.invalid();
            long limit =
                    settings.has("maxVectors")
                            ? Fields.expected(settings, "maxVectors")
                            : Fields.MAX_SAFE_INTEGER;
            String model = settings.has("model") ? Fields.id(settings, "model") : MODEL;
            String processor =
                    settings.has("processor") ? Fields.id(settings, "processor") : "local";
            String region = settings.has("region") ? Fields.id(settings, "region") : "local";
            boolean approved =
                    (!settings.has("approved") || Fields.bool(settings, "approved"))
                            && MODEL.equals(model)
                            && "local".equals(processor)
                            && "local".equals(region);
            policies.put(
                    Fields.id(tenant, "tenant"),
                    new Policy(
                            tenant, model, processor, region, (int) dimensions, limit, approved));
        }
    }

    Plan plan(String tenant, String space) {
        var p = found(policies.get(tenant));
        List<Db03CatalogOps.Term> terms = ops == null ? List.of() : ops.terms(tenant, space);
        var values =
                terms.stream().map(t -> List.of(t.term(), t.definition(), t.ambiguous())).toList();
        var processor =
                Secrets.hash(
                        "processor-v1",
                        p.processor(),
                        p.region(),
                        p.model(),
                        Integer.toString(p.dimensions()),
                        new String(Json.bytes(values), StandardCharsets.UTF_8));
        var key =
                Secrets.hash(
                        "catalog-v1",
                        processor,
                        Boolean.toString(p.approved()),
                        Long.toString(p.maxVectors()));
        return new Plan(tenant, space, p, key, processor, terms);
    }

    private void remove(
            String tenant, String id, String generation, String space, long revision, String work) {
        changed(store.write(new CatalogStore.IndexRemove(tenant, id, generation, revision)));
        store.write(
                new CatalogStore.IndexCleanup(
                        tenant, id, revision, generation, space, System.currentTimeMillis()));
        if (work != null) store.write(new CatalogStore.IndexErase(tenant, work));
    }

    private void clear(String tenant, String id) {
        for (var item : store.list(new CatalogStore.IndexInstalled(tenant, id)))
            remove(
                    tenant,
                    id,
                    item.generation(),
                    item.target_space(),
                    item.revision(),
                    item.work_key());
    }

    private String work(Plan plan, CapabilitiesStore.CapabilityGetView fact, CatalogText title) {
        var scope = "local".equals(fact.delivery_mode()) ? fact.kind() : fact.scope_id();
        return Secrets.hash(
                "embed/1",
                plan.tenant(),
                fact.source_installation(),
                fact.source_epoch(),
                fact.source_space(),
                plan.space(),
                scope,
                "und",
                plan.processorGeneration(),
                title.text());
    }

    private String embed(
            Plan plan,
            CapabilitiesStore.CapabilityGetView fact,
            CatalogText title,
            boolean repair) {
        var policy = plan.policy();
        if (!policy.approved() || title.vector().isEmpty() || policy.maxVectors() == 0) return null;
        String tenant = plan.tenant();
        String work = work(plan, fact, title);
        var existing = store.read(new CatalogStore.IndexVector(tenant, work));
        if (existing != null && (!repair || vector(plan, existing).equals(title.vector()))) return work;
        if (store.read(new CatalogStore.IndexWork(tenant, work)) == null) {
            if (policy.maxVectors() < Fields.MAX_SAFE_INTEGER
                    && found(
                                            store.read(
                                                    new CatalogStore.IndexUsage(
                                                            tenant,
                                                            plan.space(),
                                                            plan.processorGeneration())))
                                    .n()
                            >= policy.maxVectors()) return null;
            changed(
                    store.write(
                            new CatalogStore.IndexProcess(
                                    tenant,
                                    work,
                                    plan.space(),
                                    plan.processorGeneration(),
                                    System.currentTimeMillis(),
                                    0)));
        }
        byte[] data = Json.bytes(Map.of("vector", title.vector()));
        changed(
                store.write(
                        new CatalogStore.IndexEncode(
                                tenant,
                                work,
                                policy.dimensions(),
                                config.secrets().seal(work, data),
                                Secrets.hash(data))));
        return work;
    }

    Map<String, List<Integer>> vectors(Context context, Set<CatalogStore.IndexHitsView> visible) {
        var plan = context.plan();
        var result = new HashMap<String, List<Integer>>();
        if (!plan.policy().approved() || !context.active().equals(plan.generation())) return result;
        if (visible.size() > CapabilityEvents.PAGE_SIZE) throw Failure.unavailable();
        var keys = new HashSet<String>();
        for (var hit : visible) if (hit.work_key() != null) keys.add(hit.work_key());
        if (keys.isEmpty()) return result;
        var query = new CatalogStore.IndexVectors(
                plan.tenant(), plan.space(), new String(Json.bytes(keys), StandardCharsets.UTF_8));
        for (var row : store.list(query)) result.put(row.work_key(), vector(plan, row));
        return result;
    }

    private List<Integer> vector(Plan plan, CatalogStore.IndexVectorView row) {
        if (!plan.policy().approved() || row == null || row.dimensions() != plan.policy().dimensions())
            return List.of();
        try {
            var data = config.secrets().open(row.work_key(), row.payload(), row.digest()).path("vector");
            if (!data.isArray() || data.size() > row.dimensions()) return List.of();
            var values = new ArrayList<Integer>();
            for (var raw : data) {
                if (!raw.isInt()
                        || raw.intValue() < 0
                        || raw.intValue() >= row.dimensions()
                        || !values.isEmpty() && raw.intValue() <= values.getLast())
                    return List.of();
                values.add(raw.intValue());
            }
            return values;
        } catch (Failure unavailable) {
            return List.of();
        }
    }

    private Set<String> postings(
            CapabilitiesStore.CapabilityGetView fact, CatalogText title, boolean semantic) {
        var postings = new HashSet<>(semantic ? title.concepts() : title.words());
        postings.add(fact.resource_id().toLowerCase(Locale.ROOT));
        postings.add(fact.reference_id().toLowerCase(Locale.ROOT));
        postings.add(title.text());
        postings.addAll(title.phrases());
        return postings;
    }

    private boolean intact(
            Plan plan,
            CapabilitiesStore.CapabilityGetView fact,
            CatalogStore.IndexDocumentView doc,
            String value,
            String digest) {
        if (doc.revision() != fact.revision() || !doc.description_digest().equals(digest))
            return false;
        var title = plan.text(value);
        if (doc.work_key() != null
                && (!doc.work_key().equals(work(plan, fact, title))
                        || !vector(plan, store.read(new CatalogStore.IndexVector(plan.tenant(), doc.work_key())))
                                .equals(title.vector()))) return false;
        var expected = postings(fact, title, doc.work_key() != null);
        var existing = new HashSet<String>();
        for (var row :
                store.list(
                        new CatalogStore.IndexTokens(
                                plan.tenant(), fact.capability_id(), plan.generation())))
            existing.add(row.token_hash());
        return existing.size() == expected.size()
                && expected.stream().allMatch(word -> existing.contains(plan.token(word)));
    }

    enum State {
        BACKLOG,
        INVALID,
        PROCESSED
    }

    State check(Plan plan, CapabilitiesStore.CapabilityGetView fact) {
        String tenant = plan.tenant();
        String id = fact.capability_id();
        var doc = store.read(new CatalogStore.IndexDocument(tenant, id, plan.generation()));
        if (doc == null) return State.BACKLOG;
        var approval =
                ops == null
                        ? null
                        : db.catalogops.read(
                                new CatalogopsStore.CatalogOpsApproved(
                                        tenant, plan.space(), id, fact.digest()));
        String title = approval == null ? fact.title() : approval.title();
        String digest =
                Secrets.hash(
                        fact.digest(),
                        title,
                        approval == null ? "0" : Long.toString(approval.revision()));
        if (!intact(plan, fact, doc, title, digest)) return State.INVALID;
        return doc.work_key() == null ? State.BACKLOG : State.PROCESSED;
    }

    private void project(Plan plan, CapabilitiesStore.CapabilityGetView fact, boolean repair) {
        String tenant = fact.tenant_id();
        String id = fact.capability_id();
        if (!"active".equals(fact.state())) {
            clear(tenant, id);
            return;
        }
        String generation = plan.generation();
        String space = plan.space();
        var approval =
                ops == null
                        ? null
                        : db.catalogops.read(
                                new CatalogopsStore.CatalogOpsApproved(
                                        tenant, space, id, fact.digest()));
        String value = approval == null ? fact.title() : approval.title();
        String digest =
                Secrets.hash(
                        fact.digest(),
                        value,
                        approval == null ? "0" : Long.toString(approval.revision()));
        var prior = store.read(new CatalogStore.IndexDocument(tenant, id, generation));
        if (prior != null) {
            if (prior.revision() == fact.revision()
                    && prior.description_digest().equals(digest)
                    && !repair) return;
            if (repair && prior.work_key() != null && intact(plan, fact, prior, value, digest))
                return;
            remove(tenant, id, generation, space, prior.revision(), prior.work_key());
        }
        var title = plan.text(value);
        String work = embed(plan, fact, title, repair);
        changed(
                store.write(
                        new CatalogStore.IndexIndex(
                                tenant,
                                id,
                                generation,
                                space,
                                fact.revision(),
                                digest,
                                work,
                                System.currentTimeMillis())));
        for (String word : postings(fact, title, work != null))
            changed(
                    store.write(
                            new CatalogStore.IndexPost(
                                    tenant, space, generation, plan.token(word), id)));
    }

    private static boolean valid(
            CatalogStore.IndexStreamsView stream,
            CatalogStore.IndexEventsView e,
            CapabilitiesStore.CapabilityGetView fact) {
        return fact.source_installation().equals(stream.source_installation())
                && fact.source_epoch().equals(stream.source_epoch())
                && fact.source_space().equals(stream.source_space())
                && fact.kind().equals(e.kind())
                && e.revision() <= fact.revision()
                && (e.revision() != fact.revision() || e.state().equals(fact.state()))
                && e.event_id()
                        .equals(
                                Secrets.hash(
                                        "capability-event",
                                        fact.capability_id(),
                                        Long.toString(e.revision())))
                && e.digest().equals(Secrets.hash(e.event_id(), e.state(), fact.digest()));
    }

    private void drain(String tenant, String repairSpace) {
        var plans = new HashMap<String, Plan>();
        for (var row : store.list(new CatalogStore.IndexStreams(tenant))) {
            if (repairSpace != null && !repairSpace.equals(row.source_space())) continue;
            long sequence = row.sequence();
            var batch =
                    store.list(
                            new CatalogStore.IndexEvents(
                                    tenant,
                                    row.source_installation(),
                                    row.source_epoch(),
                                    row.source_space(),
                                    sequence));
            var facts =
                    CapabilityEvents.batch(db, tenant, batch, CatalogStore.IndexEventsView::capability_id);
            if (repairSpace != null
                    && batch.stream()
                            .anyMatch(
                                    event ->
                                            !repairSpace.equals(
                                                    found(facts.get(event.capability_id()))
                                                            .target_space()))) continue;
            String state = "gap";
            for (var event : batch) {
                if (event.sequence() != sequence + 1) break;
                var fact = found(facts.get(event.capability_id()));
                if (!valid(row, event, fact)) {
                    state = "quarantined";
                    break;
                }
                if ("revoked".equals(fact.state())) clear(tenant, fact.capability_id());
                else if (event.revision() == fact.revision()
                        && !"@personal".equals(fact.target_space()))
                    project(
                            plans.computeIfAbsent(
                                    fact.target_space(), space -> plan(tenant, space)),
                            fact,
                            false);
                sequence = event.sequence();
                state = sequence == row.head() ? "ready" : "pending";
            }
            if (sequence < row.head() && !"quarantined".equals(state)) {
                state =
                        batch.size() == CapabilityEvents.PAGE_SIZE
                                        && sequence == row.sequence() + batch.size()
                                ? "pending"
                                : "gap";
            }
            if (sequence != row.sequence() || !state.equals(row.state()))
                changed(
                        store.write(
                                new CatalogStore.IndexCheckpoint(
                                        tenant,
                                        row.source_installation(),
                                        row.source_epoch(),
                                        row.source_space(),
                                        row.sequence(),
                                        sequence,
                                        row.head(),
                                        state,
                                        System.currentTimeMillis())));
        }
    }

    private boolean reviews(Plan plan) {
        if (ops == null) return false;
        String family = "change-" + plan.space();
        var cursor = store.read(new CatalogStore.IndexLoad(plan.tenant(), family));
        long after = cursor == null ? 0 : cursor.position();
        var changes =
                db.catalogops.list(
                        new CatalogopsStore.CatalogOpsChanges(
                                plan.tenant(), plan.space(), after, CapabilityEvents.PAGE_SIZE));
        var facts = CapabilityEvents.batch(db, plan.tenant(), changes, row -> row.capability_id());
        long position = after;
        for (var change : changes) {
            if (change.sequence() != position + 1) return true;
            if (change.capability_id() != null) {
                var fact = found(facts.get(change.capability_id()));
                if (fact.target_space().equals(plan.space())) project(plan, fact, false);
            }
            position++;
        }
        if (position > after)
            changed(store.write(new CatalogStore.IndexAdvance(plan.tenant(), family, position, 0)));
        return changes.size() == CapabilityEvents.PAGE_SIZE;
    }

    Context prepare(String tenant, String space, boolean repair) {
        boolean pending =
                !repair
                        && new CatalogSnapshot(db, config, tenant)
                                .load(found(policies.get(tenant)).tenant());
        drain(tenant, repair ? space : null);
        var plan = plan(tenant, space);
        pending |= reviews(plan);
        var prior = store.read(new CatalogStore.IndexScope(tenant, space));
        String active = prior == null ? "" : prior.active();
        String generation = plan.generation();
        if (!active.equals(generation) || !prior.building().isEmpty() || repair) {
            boolean continuing =
                    prior != null && generation.equals(prior.building()) && prior.repairing() == 1;
            boolean fixing = repair || continuing;
            String after =
                    prior != null && generation.equals(prior.building()) && (!repair || continuing)
                            ? prior.last_id()
                            : "";
            // Revoked copies have a separate page limit. There may be no live
            // rows left to drive continuation while the stream is stalled.
            boolean cleaning = false;
            if (fixing) {
                var revoked = store.list(new CatalogStore.IndexRevoked(tenant, space));
                for (var item : revoked)
                    remove(
                            tenant,
                            item.capability_id(),
                            item.generation(),
                            space,
                            item.revision(),
                            item.work_key());
                cleaning = revoked.size() == CapabilityEvents.PAGE_SIZE;
            }
            var batch = store.list(new CatalogStore.IndexSnapshot(tenant, space, after));
            var facts =
                    CapabilityEvents.batch(db, tenant, batch, CatalogStore.IndexSnapshotView::capability_id);
            for (var item : batch) project(plan, found(facts.get(item.capability_id())), fixing);
            boolean building = cleaning || batch.size() == CapabilityEvents.PAGE_SIZE;
            String next = batch.isEmpty() ? after : batch.getLast().capability_id();
            if (!building) active = generation;
            changed(
                    store.write(
                            new CatalogStore.IndexTrack(
                                    tenant,
                                    space,
                                    prior == null ? 1 : prior.revision() + 1,
                                    active,
                                    building ? generation : "",
                                    building ? next : "",
                                    System.currentTimeMillis(),
                                    building && fixing ? 1 : 0)));
            pending |= building;
        }
        if (active.equals(generation))
            for (var item : store.list(new CatalogStore.IndexOld(tenant, space, generation)))
                remove(
                        tenant,
                        item.capability_id(),
                        item.generation(),
                        space,
                        item.revision(),
                        item.work_key());
        return new Context(plan, active.isEmpty() ? generation : active, pending);
    }
}
