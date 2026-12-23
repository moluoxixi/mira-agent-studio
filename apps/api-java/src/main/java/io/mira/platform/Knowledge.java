package io.mira.platform;

import static io.mira.platform.Database.BACKEND;
import static io.mira.platform.Database.id;
import static io.mira.platform.Fields.shape;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Deployment.Actor;
import io.mira.platform.Deployment.Session;
import io.mira.platform.Deployment.Source;
import io.mira.platform.KnowledgeStore.Binding;
import io.mira.platform.knowledge.Hit;
import io.mira.platform.knowledge.Products;
import io.mira.platform.knowledge.DocumentPage;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.locks.ReentrantLock;

final class Knowledge {
    private final Deployment deployment;
    private final Products products;
    private final Database db;
    private final KnowledgeStore store;
    private final Permissions permissions;
    private final ConcurrentHashMap<String, ReentrantLock> activations = new ConcurrentHashMap<>();

    Knowledge(Deployment deployment, Database db, Products products) {
        this.deployment = deployment;
        this.products = products;
        this.db = db;
        this.store = new KnowledgeStore(deployment, db);
        this.permissions = new Permissions(db);
    }

    private Session authenticate(String header) {
        Session session = deployment.authenticate(header);
        db.transaction(
                () -> {
                    permissions.authorize(session.actor());
                    return null;
                });
        return session;
    }

    Object session(String header, ObjectNode input) {
        Actor actor = authenticate(header).actor();
        shape(input);
        return Map.of(
                "backend",
                BACKEND,
                "tenant",
                actor.tenant(),
                "team",
                actor.team(),
                "actor",
                actor.actor(),
                "admin",
                actor.admin(),
                "read",
                actor.read());
    }

    Object handle(String header, String op, ObjectNode input) {
        Session session = authenticate(header);
        Actor actor = session.actor();
        try {
            return switch (op) {
                case "catalog" -> {
                    if (!actor.admin()) throw Failure.forbidden();
                    shape(input);
                    yield db.transaction(() -> catalog(recheck(header, actor, true)));
                }
                case "status" -> {
                    shape(input);
                    yield db.transaction(() -> status(refresh(header, actor)));
                }
                case "probe", "repair", "bind" -> {
                    if (!actor.admin()) throw Failure.forbidden();
                    yield manage(header, actor, op, input);
                }
                case "disable" -> {
                    if (!actor.admin()) throw Failure.forbidden();
                    shape(input, "revision");
                    long revision = Fields.positive(input, "revision");
                    yield db.transaction(() -> disable(recheck(header, actor, true), revision));
                }
                case "search" -> {
                    if (!actor.read()) throw Failure.forbidden();
                    Long expected = null;
                    if (input.has("expectedRevision")) {
                        shape(input, "query", "expectedRevision");
                        expected = Fields.positive(input, "expectedRevision");
                    } else shape(input, "query");
                    yield search(header, actor, Fields.query(input), null, null, expected);
                }
                case "documents", "chunks" -> {
                    if (!actor.read()) throw Failure.forbidden();
                    yield browse(header, actor, op, input);
                }
                case "citation" -> {
                    if (!actor.read()) throw Failure.forbidden();
                    shape(input, "citationId");
                    String citationId = Fields.id(input, "citationId");
                    yield db.transaction(() -> citation(recheck(header, actor, false), citationId));
                }
                default -> throw Failure.invalid();
            };
        } catch (Failure failure) {
            if (failure.status != 400) {
                String result =
                        failure.status == 403 || failure.status == 404 ? "denied" : "failed";
                db.transaction(
                        () -> {
                            permissions.audit(
                                    actor, op, result, "knowledge", id(), failure.code, null, null);
                            return null;
                        });
            }
            throw failure;
        }
    }

    private Session recheck(String header, Actor previous, boolean admin) {
        Session fresh = refresh(header, previous);
        if (!(admin ? fresh.actor().admin() : fresh.actor().read())) throw Failure.forbidden();
        return fresh;
    }

    private Session refresh(String header, Actor previous) {
        Session fresh = deployment.authenticate(header);
        Actor next = fresh.actor();
        if (!previous.actor().equals(next.actor())
                || !previous.team().equals(next.team())
                || !previous.tenant().equals(next.tenant())
                || !permissions.authorized(next)) throw Failure.forbidden();
        return fresh;
    }

    private boolean usable(Source source) {
        return deployment.usable(source)
                && products.available(source.provider())
                && store.enabled(source.provider());
    }

    private Source active(Session session, Binding binding) {
        if (binding == null
                || !BACKEND.equals(binding.backend())
                || !"ready".equals(binding.state())
                || !"active".equals(binding.connectionState())) return null;
        Source source = session.sources().get(binding.sourceId());
        if (!usable(source)
                || store.claimedByOther(source)
                || !binding.matches(source)
                || !Objects.equals(binding.receiver(), source.receiverKey())) return null;
        return source;
    }

    private Object catalog(Session session) {
        Binding binding = store.current(session.actor().tenant());
        if (binding != null && !binding.ownerTeam().equals(session.actor().team()))
            throw Failure.forbidden();
        List<String> providers = products.installed().stream().filter(store::enabled).toList();
        var candidates =
                session.sources().values().stream()
                        .filter(this::usable)
                        .filter(s -> binding == null || binding.matches(s))
                        .map(s -> Map.of("sourceId", s.id(), "provider", s.provider()))
                        .toList();
        return Map.of("providers", providers, "sources", candidates);
    }

    boolean readyBinding(Actor actor) {
        Session session = deployment.principal(actor.tenant(), actor.team(), actor.actor());
        permissions.authorize(session.actor());
        return "ready".equals(status(session).get("state"));
    }

    private Map<String, Object> status(Session session) {
        Binding binding = store.current(session.actor().tenant());
        if (binding == null) return Map.of("state", "unbound", "revision", 0);
        if (!binding.mode().equals("direct")) throw Failure.unavailable();
        boolean owner = binding.ownerTeam().equals(session.actor().team());
        Source source = active(session, binding);
        boolean usable = source != null;
        String state = binding.state().equals("offline") ? "offline" : usable ? "ready" : "blocked";
        var result =
                new java.util.LinkedHashMap<String, Object>(
                        Map.of(
                                "state",
                                state,
                                "revision",
                                binding.revision(),
                                "bindingId",
                                binding.id(),
                                "provider",
                                binding.provider(),
                                "sourceId",
                                binding.sourceId()));
        if (usable && session.actor().read()) {
            if (store.readDenied(session.actor(), binding)) result.put("canSearch", false);
            else if (source.browse()) result.put("canBrowse", true);
        }
        if (!owner) result.put("canManage", false);
        return result;
    }

    private Object disable(Session session, long revision) {
        Actor actor = session.actor();
        Binding binding = store.current(actor.tenant());
        if (binding == null) throw Failure.unavailable();
        if (!binding.ownerTeam().equals(actor.team())) throw Failure.forbidden();
        store.disable(actor.tenant(), revision);
        permissions.audit(
                actor,
                "disable",
                "allowed",
                binding.id(),
                id(),
                binding.proof(),
                revision,
                revision + 1);
        return status(session);
    }

    private Object manage(String header, Actor actor, String op, ObjectNode input) {
        String confirmation = input.has("confirmation") ? Fields.id(input, "confirmation") : null;
        if (confirmation == null) {
            switch (op) {
                case "bind" -> shape(input, "sourceId", "requestId");
                case "repair" -> shape(input, "sourceId", "revision");
                default -> shape(input, "sourceId");
            }
        } else {
            if (op.equals("probe") || !confirmation.matches("[a-f0-9]{64}"))
                throw Failure.invalid();
            shape(input, "sourceId", op.equals("bind") ? "requestId" : "revision", "confirmation");
        }
        String source = Fields.id(input, "sourceId");
        long revision = op.equals("repair") ? Fields.positive(input, "revision") : 0;
        if (!op.equals("bind"))
            return manage(header, actor, op, source, id(), revision, confirmation);
        String request = Fields.id(input, "requestId");
        // Contending activation requests queue by verified tenant, without preventing in-flight
        // revocation.
        ReentrantLock lock =
                activations.computeIfAbsent(actor.tenant(), ignored -> new ReentrantLock(true));
        lock.lock();
        try {
            return manage(header, actor, op, source, request, revision, confirmation);
        } finally {
            lock.unlock();
        }
    }

    private record Check(Binding binding, Source source, int timeout) {}

    private Object manage(
            String header,
            Actor actor,
            String op,
            String sourceId,
            String request,
            long revision,
            String confirmation) {
        String requestHash =
                confirmation == null
                        ? Secrets.hash(actor.team(), actor.actor(), sourceId)
                        : Secrets.hash(actor.team(), actor.actor(), sourceId, confirmation);
        Check check =
                db.transaction(
                        () -> {
                            Session session = recheck(header, actor, true);
                            Binding binding = store.current(actor.tenant());
                            if (binding != null && !binding.ownerTeam().equals(actor.team()))
                                throw Failure.forbidden();
                            if (binding != null && binding.mode().equals("managed"))
                                throw op.equals("bind")
                                        ? new Failure(409, "SOURCE_LOCKED")
                                        : Failure.mismatch();
                            if (op.equals("bind") && binding != null) {
                                if (!binding.requestId().equals(request))
                                    throw new Failure(409, "SOURCE_LOCKED");
                                if (!binding.requestHash().equals(requestHash))
                                    throw new Failure(409, "SUBMISSION_CONFLICT");
                                return new Check(binding, null, 0);
                            }
                            if (op.equals("repair")) {
                                if (binding == null) throw Failure.unavailable();
                                if (revision != binding.revision())
                                    throw new Failure(409, "RECONFIRM_REQUIRED");
                            }
                            Source source = session.sources().get(sourceId);
                            if (source == null) throw Failure.invisible();
                            if (!usable(source)) throw Failure.unavailable();
                            if (store.claimedByOther(source))
                                throw new Failure(409, "SCOPE_CONFLICT");
                            if (confirmation != null
                                    && !confirmation.equals(
                                            deployment.secrets.confirmation(
                                                    actor,
                                                    source,
                                                    binding == null ? 0 : binding.revision())))
                                throw new Failure(409, "RECONFIRM_REQUIRED");
                            if (binding == null) store.checkAvailable(source);
                            else if (!binding.matches(source)) throw Failure.mismatch();
                            return new Check(binding, source, session.timeoutMs());
                        });
        Source source = check.source();
        if (source == null) {
            Binding original = check.binding();
            return Map.of(
                    "state",
                    "ready",
                    "revision",
                    1,
                    "provider",
                    original.provider(),
                    "bindingId",
                    original.id(),
                    "sourceId",
                    original.initialSource());
        }
        retrieve(source, check.timeout(), Products.PROBE);
        return db.transaction(
                () -> {
                    Session session = recheck(header, actor, true);
                    Source verified = session.sources().get(sourceId);
                    if (!source.equals(verified) || !usable(verified)) throw Failure.unavailable();
                    Binding current = store.current(actor.tenant());
                    if (!Objects.equals(current, check.binding()))
                        throw new Failure(409, "RECONFIRM_REQUIRED");
                    if (store.claimedByOther(source)) throw new Failure(409, "SCOPE_CONFLICT");
                    if (current == null) store.checkAvailable(source);
                    else if (!current.matches(source)) throw Failure.mismatch();
                    if (op.equals("probe")) {
                        permissions.audit(
                                actor,
                                op,
                                "allowed",
                                source.id(),
                                request,
                                source.proof(),
                                null,
                                null);
                        return Map.of(
                                "ok",
                                true,
                                "sourceId",
                                source.id(),
                                "provider",
                                source.provider(),
                                "confirmation",
                                deployment.secrets.confirmation(
                                        actor, source, current == null ? 0 : current.revision()));
                    }
                    long before = current == null ? 0 : current.revision();
                    if (current == null) current = store.bind(actor, source, request, requestHash);
                    else store.repair(source, current);
                    permissions.audit(
                            actor,
                            op,
                            "allowed",
                            current.id(),
                            request,
                            source.proof(),
                            before,
                            before + 1);
                    return status(session);
                });
    }

    private Check pageAccess(String header, Actor actor, long expected, boolean initial) {
        Session session = recheck(header, actor, false);
        Binding binding = store.current(actor.tenant());
        if (binding == null) throw Failure.unavailable();
        if (binding.revision() != expected) throw new Failure(409, "RECONFIRM_REQUIRED");
        Source source = active(session, binding);
        if (source == null) throw Failure.unavailable();
        if (!source.browse()) throw Failure.forbidden();
        store.grant(actor, binding, initial);
        return new Check(binding, source, session.timeoutMs());
    }

    private DocumentPage browse(String header, Actor actor, String op, ObjectNode input) {
        boolean chunks = "chunks".equals(op);
        if (chunks) shape(input, "expectedRevision", "page", "documentPage", "documentId");
        else shape(input, "expectedRevision", "page");
        long page = Fields.positive(input, "page");
        long listPage = chunks ? Fields.positive(input, "documentPage") : page;
        long expected = Fields.positive(input, "expectedRevision");
        String doc = chunks ? Fields.id(input, "documentId") : null;
        if (page > 10000 || listPage > 10000) throw Failure.invalid();
        Check plan = db.transaction(() -> pageAccess(header, actor, expected, true));
        Source source = plan.source();
        Runnable verify = () -> {
            Check current = pageAccess(header, actor, expected, false);
            if (!current.source().equals(source) || !current.binding().id().equals(plan.binding().id()))
                throw Failure.unavailable();
        };
        String token = deployment.credential(source);
        DocumentPage result = products.browse(source.provider(), source.url(), source.dataset(),
                token, plan.timeout(), listPage, null);
        if (chunks) {
            db.transaction(() -> { verify.run(); return null; });
            if (!result.contains(doc)) throw Failure.invisible();
            result = products.browse(source.provider(), source.url(), source.dataset(),
                    token, plan.timeout(), page, doc);
        }
        db.transaction(() -> {
            verify.run();
            permissions.audit(actor, op, "allowed", plan.binding().id(), id(), source.proof(), null, null);
            return null;
        });
        return result;
    }

    private List<Hit> retrieve(Source source, int timeout, String question) {
        if (!deployment.usable(source)) throw Failure.unavailable();
        return products.retrieve(
                source.provider(),
                source.url(),
                source.dataset(),
                deployment.credential(source),
                timeout,
                question);
    }

    Object forRun(Actor actor, String runId, String text, Runnable verify) {
        int a = 0, b = text.length();
        while (a < b && Fields.white(text.charAt(a))) a++;
        while (a < b && Fields.white(text.charAt(b - 1))) b--;
        return search(null, actor, text.substring(a, b), runId, verify, null);
    }

    ObjectNode readForRun(Actor actor, String key) {
        Session session = deployment.principal(actor.tenant(), actor.team(), actor.actor());
        if (!session.actor().read() || !permissions.authorized(session.actor()))
            throw Failure.forbidden();
        Binding binding = store.current(actor.tenant());
        if (active(session, binding) == null) throw Failure.invisible();
        return store.read(actor, key, store.grant(actor, binding, false));
    }

    private Session reader(String header, Actor actor, Runnable verify) {
        if (verify == null) return recheck(header, actor, false);
        verify.run();
        Session session = deployment.principal(actor.tenant(), actor.team(), actor.actor());
        if (!session.actor().read() || !permissions.authorized(session.actor()))
            throw Failure.forbidden();
        return session;
    }

    private Object search(
            String header,
            Actor actor,
            String query,
            String runId,
            Runnable verify,
            Long expected) {
        String retrieval = id();
        Check check =
                db.transaction(
                        () -> {
                            Session before = reader(header, actor, verify);
                            Binding binding = store.current(actor.tenant());
                            if (binding != null
                                    && expected != null
                                    && expected != binding.revision())
                                throw new Failure(409, "RECONFIRM_REQUIRED");
                            Source source = active(before, binding);
                            if (source == null) throw Failure.unavailable();
                            store.grant(actor, binding, true);
                            return new Check(binding, source, before.timeoutMs());
                        });

        boolean returned = false;
        try {
            List<Hit> hits = retrieve(check.source(), check.timeout(), query);
            returned = true;
            return db.transaction(
                    () -> {
                        Session current = reader(header, actor, verify);
                        Binding binding = store.current(actor.tenant());
                        if (!check.binding().equals(binding)
                                || !check.source().equals(active(current, binding)))
                            throw Failure.unavailable();
                        String grant;
                        try {
                            grant = store.grant(actor, binding, false);
                        } catch (Failure e) {
                            if (e.status == 404) throw Failure.forbidden();
                            throw e;
                        }
                        store.usage(
                                actor, binding, retrieval, hits.isEmpty() ? "empty" : "hit", runId);
                        var items = store.capture(actor, retrieval, grant, hits);
                        permissions.audit(
                                actor,
                                "search",
                                "allowed",
                                binding.id(),
                                retrieval,
                                binding.proof(),
                                null,
                                null);
                        return Map.of("items", items);
                    });
        } catch (Failure failure) {
            String result = returned ? "withheld" : "unavailable";
            db.transaction(
                    () -> {
                        store.usage(actor, check.binding(), retrieval, result, runId);
                        return null;
                    });
            throw failure;
        }
    }

    private Object citation(Session session, String citationId) {
        Actor actor = session.actor();
        Binding binding = store.current(actor.tenant());
        if (active(session, binding) == null) throw Failure.invisible();
        String grant = store.grant(actor, binding, false);
        var record = store.read(actor, citationId, grant);
        permissions.audit(
                actor, "citation", "allowed", citationId, id(), binding.proof(), null, null);
        return record;
    }
}
