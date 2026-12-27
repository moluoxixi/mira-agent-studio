package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.model.ModelTarget;
import io.mira.platform.model.OpenAiChat;

import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.expected;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.write;

final class Db03Model {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "models", Set.of("list", "draft", "check", "probe", "publish", "enable", "setDefault", "disable", "impact"));
    private static final String PROBE = "Reply with the single word OK.";
    private static final long EVIDENCE_MS = 86400000L;
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final Db03Connections connections;

    record Binding(String source, String agent, String id, long version, String basisId, String jobId) {
        Binding(String source, String agent, String id, long version) { this(source, agent, id, version, null, null); }
        Binding funded(String basis) { return new Binding(source, agent, id, version, basis, null); }
        Binding forJob(String job) { return new Binding(source, agent, id, version, basisId, job); }
    }
    private record Send(Db03Actor actor, String origin, String purpose, Binding binding, String prompt,
            int output, String model, Db03Connections.Grant grant) {}

    Db03Model(Database db, Db03Access access, Db03Budget budget, Db03Connections connections) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        this.connections = connections;
    }

    Object handle(Db03Actor actor, String op, JsonNode input) {
        return switch (op) {
            case "models.probe" -> probe(actor, input);
            case "models.list", "models.check", "models.impact" -> db.transaction(() -> {
                access.require(actor, op);
                if (op.equals("models.list")) {
                    Fields.shape(input);
                    var settings = found(db.one("model.settings", actor.tenant()));
                    var result = new LinkedHashMap<String, Object>();
                    result.put("settingsRevision", settings.number("model_settings_rev"));
                    String selected = settings.text("default_model_id");
                    result.put("defaultModel", selected == null ? null
                            : Map.of("id", selected, "version", settings.number("default_model_ver")));
                    result.put("items", db.all("model.list", actor.tenant()).stream().map(Database.Row::fields).toList());
                    result.put("runs", db.all("model.runs", actor.tenant()).stream().map(Database.Row::fields).toList());
                    return result;
                }
                Fields.shape(input, "id", "version");
                String id = Fields.id(input, "id");
                long version = Fields.positive(input, "version");
                var row = model(actor, id, version);
                if (op.equals("models.impact")) return impact(actor, id, version);
                target(actor, row);
                return Map.of("state", row.text("state"), "version", version, "id", id);
            });
            default -> access.command(actor, op, input, () -> op.equals("models.draft")
                    ? draft(actor, input) : change(actor, op, input));
        };
    }

    private Object impact(Db03Actor a, String id, long version) {
        String tenant = a.tenant();
        long now = System.currentTimeMillis();
        var installed = access.config().capabilities();
        var permissions = access.permissions(a);
        var dependencies = new LinkedHashMap<String,Object>();
        var pending = found(db.one("model.pendingImpact", tenant, id, version));
        dependencies.put("pending", pending.number("pending"));
        if (permissions.contains("budget.ledger")) dependencies.put("heldE8", pending.number("heldE8"));
        if (installed.contains("release")) {
            dependencies.putAll(found(db.one("model.releaseImpact", tenant, id, version, now, now)).fields());
            if (permissions.contains("agents.reviewList")) {
                long count = 0;
                for (var candidate : db.all("model.candidateImpact", tenant)) {
                    var model = access.content(a, "agent", candidate.text("content_id")).path("model");
                    if (id.equals(model.path("id").textValue()) && version == model.path("version").longValue()) count++;
                }
                dependencies.put("candidates", count);
            }
        }
        if (installed.contains("jobs"))
            dependencies.putAll(found(db.one("model.jobImpact", tenant, id, version)).fields());
        if (installed.contains("staff"))
            dependencies.putAll(found(db.one("model.planImpact", tenant, id, version, now)).fields());
        return Map.of("dependencies", dependencies, "items",
                db.all("model.impact", tenant, id, version).stream().map(Database.Row::fields).toList());
    }

    private Object draft(Db03Actor a, JsonNode in) {
        write(in, "id", "connectionId", "connectionRevision", "model", "contextLimit", "maxOutput");
        String id = Fields.id(in, "id"), connection = Fields.id(in, "connectionId");
        long version = revision(in, db.one("model.last", a.tenant(), id).number("revision"));
        long connRev = Fields.positive(in, "connectionRevision");
        long context = Fields.positive(in, "contextLimit"), output = Fields.positive(in, "maxOutput");
        String model = Fields.string(in, "model");
        if (!model.matches("[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}") || model.contains("..")
                || output >= context || output > 32768 || context < 128 || context > 1048576) throw Failure.invalid();
        checkKind(connections.version(a, connection, connRev));
        String digest = Secrets.hash(connection, Long.toString(connRev), model, Long.toString(context), Long.toString(output));
        changed(db.update("model.save", a.tenant(), id, version, connection, connRev, model, context, output,
                digest, a.actor(), System.currentTimeMillis()));
        return Map.of("id", id, "version", version, "state", "draft");
    }

    private static void checkKind(ModelTarget target) {
        if (!Set.of("openai", "local").contains(target.kind())) throw Failure.invalid();
    }

    private Database.Row model(Db03Actor a, String id, long version) {
        return found(db.one("model.version", a.tenant(), id, version));
    }

    private void target(Db03Actor a, Database.Row row) {
        checkKind(connections.version(a, row.text("connection_id"), row.number("conn_rev")));
    }

    private Object change(Db03Actor a, String op, JsonNode in) {
        String id = Fields.id(in, "id");
        long version = expected(in);
        var row = model(a, id, version);
        String from = row.text("state"), to, evidence = null;
        switch (op) {
            case "models.publish" -> {
                write(in, "id", "runId");
                evidence = Fields.id(in, "runId");
                var run = db.one("test.get", a.tenant(), evidence, "model");
                if (!"draft".equals(from) || run == null || !"verified".equals(run.text("state"))
                        || !row.text("digest").equals(run.text("digest"))
                        || !id.equals(run.text("target_id")) || version != run.number("target_rev")
                        || !space(a).equals(run.text("space_id"))
                        || System.currentTimeMillis() >= run.number("finished_ms") + EVIDENCE_MS)
                    throw new Failure(409, "PROBE_REQUIRED");
                var grant = connections.grant(a, row.text("connection_id"), row.number("conn_rev"), a.space(), "probe", "");
                if (grant.revision() != found(db.one("model.delivery", a.tenant(), evidence)).number("grant_rev"))
                    throw new Failure(409, "PROBE_REQUIRED");
                to = "published";
            }
            case "models.enable" -> {
                write(in, "id");
                target(a, row);
                if (!"published".equals(from)) throw conflict();
                to = "enabled";
            }
            case "models.setDefault" -> {
                write(in, "id", "settingsRevision");
                if (!"enabled".equals(from)) throw new Failure(409, "MODEL_INACTIVE");
                target(a, row);
                long settings = Fields.positive(in, "settingsRevision");
                changed(db.update("model.choose", id, version, a.tenant(), settings));
                return Map.of("id", id, "version", version, "settingsRevision", settings + 1);
            }
            case "models.disable" -> {
                write(in, "id");
                if ("disabled".equals(from)) throw conflict();
                db.update("model.clear", a.tenant(), id, version);
                to = "disabled";
            }
            default -> throw Failure.invisible();
        }
        changed(db.update("model.change", to, evidence, a.tenant(), id, version, from));
        return Map.of("id", id, "version", version, "state", to);
    }

    private Object probe(Db03Actor a, JsonNode in) {
        write(in, "id");
        var pending = new AtomicReference<Send>();
        String id = Fields.id(in, "id");
        long version = expected(in);
        Object receipt = access.command(a, "models.probe", in, () -> {
            String runId = Database.id();
            var row = model(a, id, version);
            var binding = new Binding(space(a), "", id, version);
            changed(db.update("test.start", a.tenant(), runId, "model", id, version, row.text("digest"),
                    a.actor(), a.space(), System.currentTimeMillis()));
            pending.set(prepare(a, runId, "probe", binding, PROBE));
            return object().put("runId", runId);
        });
        String runId = ((JsonNode) receipt).path("runId").asText();
        if (pending.get() != null) send(pending.get(), a, () -> access.require(a, "models.probe"), null);
        return db.transaction(() -> {
            access.require(a, "models.probe");
            var run = found(db.one("test.get", a.tenant(), runId, "model"));
            String state = run.text("state");
            return Map.of("runId", runId, "id", id, "version", version,
                    "state", "pending".equals(state) ? "unknown" : state);
        });
    }

    void checkReceiptGrant(Db03Actor a, Binding binding) {
        var row = model(a, binding.id(), binding.version());
        connections.grantRevision(a, row.text("connection_id"), row.number("conn_rev"),
                binding.source(), "chat", binding.agent());
    }

    Db03Connections.Grant authorize(Db03Actor a, Binding binding, String purpose) {
        var row = model(a, binding.id(), binding.version());
        if (!"enabled".equals(row.text("state")) && !(purpose.equals("probe") && "draft".equals(row.text("state"))))
            throw new Failure(409, "MODEL_INACTIVE");
        return connections.grant(a, row.text("connection_id"), row.number("conn_rev"),
                binding.source(), purpose, binding.agent());
    }

    private static long remainingBytes(Database.Row row, long output, String prompt) {
        return row.number("context_limit") - output - prompt.getBytes(StandardCharsets.UTF_8).length;
    }

    long remainingInput(Db03Actor a, Binding binding, String prompt) {
        var row = model(a, binding.id(), binding.version());
        return remainingBytes(row, row.number("max_output"), prompt);
    }

    private Send prepare(Db03Actor a, String origin, String purpose, Binding binding, String prompt) {
        var grant = authorize(a, binding, purpose);
        var row = model(a, binding.id(), binding.version());
        int output = (int) row.number("max_output");
        if (purpose.equals("probe")) output = Math.min(output, 16);
        long context = row.number("context_limit");
        if (prompt.isBlank() || remainingBytes(row, output, prompt) < 0)
            throw new Failure(422, "CONTEXT_LIMIT");
        budget.reserveModel(a, origin, purpose, context, grant.target().unitE8(),
                new Db03Budget.Usage("chat".equals(purpose) ? binding.basisId() : null, binding.jobId(),
                        binding.agent().isEmpty() ? null : binding.agent(), binding.id()));
        changed(db.update("model.deliver", a.tenant(), origin, a.actor(), binding.source(), purpose,
                binding.id(), binding.version(), grant.revision(), Secrets.hash(prompt), System.currentTimeMillis()));
        budget.sent(a, origin);
        return new Send(a, origin, purpose, binding, prompt, output, row.text("model"), grant);
    }

    private void send(Send out, Db03Actor requester, Runnable recheck, Consumer<String> stream) {
        var target = out.grant().target();
        OpenAiChat.Result received;
        try {
            received = OpenAiChat.generate(target, out.origin(), out.model(), out.prompt(), out.output(),
                    stream == null ? null : text -> {
                        access.refreshIfExpiring(requester);
                        db.transaction(() -> {
                            recheck.run();
                            if (!authorize(out.actor(), out.binding(), out.purpose()).equals(out.grant()))
                                throw Failure.forbidden();
                            if (!"trial".equals(out.purpose())) stream.accept(text);
                            return null;
                        });
                        // The editor writes the HTTP response. Never block the database writer on it.
                        if ("trial".equals(out.purpose())) stream.accept(text);
                    });
        } catch (Failure failure) {
            received = null;
        }
        var result = received;
        boolean refreshed;
        try {
            if (result != null) access.refreshIfExpiring(requester);
            refreshed = true;
        } catch (Failure denied) {
            refreshed = false;
        }
        final boolean readable = refreshed;
        db.transaction(() -> {
            var a = out.actor();
            String state = "unknown";
            String answer = null;
            if (result != null) {
                budget.settle(a, out.origin(), Math.multiplyExact(result.tokens(), target.unitE8()));
                state = "failed";
                if (result.complete() && readable) {
                    try {
                        recheck.run();
                        if (!authorize(a, out.binding(), out.purpose()).equals(out.grant())) throw Failure.forbidden();
                        state = "done";
                    } catch (Failure denied) {
                        state = "rejected";
                    }
                    if ("done".equals(state)) {
                        answer = access.putContent(a, "generation", object().put("answer", result.answer()));
                    }
                }
            }
            long now = System.currentTimeMillis();
            changed(db.update("model.finish", state, answer, result == null ? null : result.tokens(),
                    now, a.tenant(), out.origin()));
            if (out.purpose().equals("probe")) {
                changed(db.update("test.finish", state.equals("done") ? "verified" : state, now,
                        null, a.tenant(), out.origin()));
            }
            return null;
        });
    }

    // Never send from a database transaction. A lost reply leaves a durable origin for read-only recovery.
    String generate(Db03Actor a, String origin, String purpose, Binding binding, String prompt, Runnable recheck) {
        return generate(a, origin, purpose, binding, prompt, recheck, null);
    }

    String generate(Db03Actor a, String origin, String purpose, Binding binding, String prompt, Runnable recheck,
            Consumer<String> stream) {
        return generate(a, origin, purpose, binding, prompt, recheck, stream, a);
    }

    String generate(Db03Actor a, String origin, String purpose, Binding binding, String prompt, Runnable recheck,
            Consumer<String> stream, Db03Actor requester) {
        if (Thread.holdsLock(db)) throw new IllegalStateException("Generation inside transaction");
        access.refreshIfExpiring(requester);
        var outbound = db.transaction(() -> {
            recheck.run();
            var previous = db.one("model.delivery", a.tenant(), origin);
            if (previous == null) return prepare(a, origin, purpose, binding, prompt);
            if (!a.actor().equals(previous.text("actor")) || !binding.source().equals(previous.text("space_id"))
                    || !purpose.equals(previous.text("purpose")) || !binding.id().equals(previous.text("model_id"))
                    || binding.version() != previous.number("model_ver")
                    || !Secrets.hash(prompt).equals(previous.text("input_digest"))) throw conflict();
            return null;
        });
        if (outbound != null) send(outbound, requester, recheck, stream);
        return db.transaction(() -> {
            recheck.run();
            var row = found(db.one("model.delivery", a.tenant(), origin));
            if (authorize(a, binding, purpose).revision() != row.number("grant_rev")) throw Failure.forbidden();
            return switch (row.text("state")) {
                case "done" -> access.content(a, "generation", row.text("response_id")).path("answer").asText();
                case "rejected" -> throw Failure.forbidden();
                case "failed" -> throw Failure.malformed();
                default -> throw new Failure(409, "DELIVERY_UNKNOWN");
            };
        });
    }
}
