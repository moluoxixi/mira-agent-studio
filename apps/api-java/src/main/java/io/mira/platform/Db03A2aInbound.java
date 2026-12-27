package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.HashMap;
import java.util.Map;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.only;
import static io.mira.platform.DomainInput.text;

/** An application maps to an enterprise member and a specific release, never to a browser session. */
final class Db03A2aInbound {
    private record Client(String tenant, String application, String audience, String subject, String actor,
            String space, String agent, long version, long epoch, long expires) {
        String key() {
            return Secrets.hash(tenant, application, audience, subject, actor, space, agent,
                    String.valueOf(version), String.valueOf(epoch));
        }
    }

    private final Map<String, Client> clients = new HashMap<>();
    private final Database db;
    private final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03Jobs jobs;

    Db03A2aInbound(Database db, Db03Access access, Db03Deployments deployments, Db03Jobs jobs) {
        this.db = db;
        this.access = access;
        this.deployments = deployments;
        this.jobs = jobs;
        for (var tenant : access.config().tenants()) {
            if (!tenant.has("a2aClients")) continue;
            var binding = tenant.path("a2aEvents");
            for (var c : DomainInput.list(tenant, "a2aClients", 1000)) {
                Fields.shape(c, "application", "audience", "subject", "actor", "space", "agentId", "version", "expiresMs");
                var client = new Client(Fields.id(tenant, "tenant"), Fields.id(c, "application"), Fields.id(c, "audience"),
                        text(c, "subject", 256), Fields.id(c, "actor"), Fields.id(c, "space"), Fields.id(c, "agentId"),
                        Fields.positive(c, "version"), Fields.positive(binding, "epoch"), Fields.positive(c, "expiresMs"));
                if (!client.application().equals(Fields.id(binding, "source"))
                        || !client.audience().equals(Fields.id(binding, "audience"))
                        || clients.putIfAbsent(client.key(), client) != null) throw Failure.invalid();
            }
        }
        access.a2aValidator = this::validate;
    }

    private void validate(Db03Actor actor) {
        var client = clients.get(actor.sessionId().substring(4));
        if (client == null || !actor.actor().equals(client.actor()) || !client.tenant().equals(actor.tenant())
                || !client.space().equals(actor.space()) || client.expires() <= System.currentTimeMillis()
                || !access.eligible(actor.tenant(), actor.actor(), "a2a.inbound")) throw Failure.forbidden();
    }

    private Db03Actor actor(Db03Delivery.Proof proof, JsonNode meta) {
        Fields.shape(meta, "application", "audience", "subject", "agentId", "version", "basisId");
        if (!proof.source().equals(Fields.id(meta, "application")) || !proof.audience().equals(Fields.id(meta, "audience")))
            throw Failure.forbidden();
        String subject = text(meta, "subject", 256), agent = Fields.id(meta, "agentId");
        long version = Fields.positive(meta, "version");
        Client matched = null;
        for (var client : clients.values()) {
            if (client.tenant().equals(proof.tenant()) && client.application().equals(proof.source())
                    && client.audience().equals(proof.audience()) && client.subject().equals(subject)
                    && client.agent().equals(agent) && client.version() == version && client.epoch() == proof.epoch()) {
                if (matched != null) throw Failure.forbidden();
                matched = client;
            }
        }
        if (matched == null) throw Failure.forbidden();
        var member = found(db.one("access.current", proof.tenant(), matched.actor()));
        var a = new Db03Actor(proof.tenant(), matched.actor(), matched.space(), "a2a:" + matched.key(),
                member.number("identity_epoch"), false);
        access.require(a, "a2a.inbound");
        var selected = deployments.current(a, Fields.id(meta, "basisId"), "a2a", true);
        if (!agent.equals(selected.agent()) || version != selected.version()
                || !selected.config().path("collaborators").isEmpty()
                || !Db03Bindings.fields(selected.basis()).contains("text")) throw Failure.forbidden();
        return a;
    }

    ObjectNode receive(Db03Delivery.Proof proof, JsonNode input) {
        return db.transaction(() -> {
            Db03Delivery.consume(db, "a2a", proof);
            Fields.shape(input, "jsonrpc", "id", "method", "params");
            if (!"2.0".equals(input.path("jsonrpc").textValue())) throw Failure.invalid();
            String method = Fields.string(input, "method");
            var params = input.path("params");
            var meta = params.path("metadata");
            Db03Actor a = actor(proof, meta);
            String basis = Fields.id(meta, "basisId");
            var response = object().put("jsonrpc", "2.0").put("id", Fields.id(input, "id"));
            switch (method) {
                case "SendMessage" -> {
                    Fields.shape(params, "metadata", "message");
                    var msg = params.path("message");
                    only(msg, "messageId", "role", "parts", "contextId");
                    if (!"ROLE_USER".equals(msg.path("role").textValue())) throw Failure.invalid();
                    String message = Fields.id(msg, "messageId"), digest = Db03Access.digest(params);
                    var prior = db.one("a2a.inbound", a.tenant(), a.sessionId(), message);
                    String job;
                    if (prior != null) {
                        if (!digest.equals(prior.text("digest"))) throw new Failure(409, "SUBMISSION_CONFLICT");
                        job = prior.text("job_id");
                    } else {
                        var ask = object().put("submissionId", Secrets.hash(a.sessionId(), message))
                                .put("text", A2aProtocol.message(msg));
                        if (msg.has("contextId")) {
                            var session = found(db.one("chat.get", a.tenant(), Fields.id(msg, "contextId")));
                            if (!"a2a".equals(session.text("channel")) || !basis.equals(session.text("basis_id")))
                                throw Failure.invisible();
                            jobs.requireJob(a, session.text("latest_job"));
                            ask.put("sessionId", Fields.id(msg, "contextId")).put("expectedRound", session.number("round"));
                        } else {
                            ask.put("agentId", Fields.id(meta, "agentId")).put("version", Fields.positive(meta, "version"))
                                    .put("basisId", basis);
                        }
                        job = jobs.submit(a, ask, "a2a").path("jobId").asText();
                        changed(db.update("a2a.accept", a.tenant(), a.sessionId(), message, digest, a.actor(),
                                Fields.id(meta, "agentId"), Fields.positive(meta, "version"), basis, job, System.currentTimeMillis()));
                    }
                    response.putObject("result").set("task", task(a, job));
                }
                case "GetTask", "CancelTask" -> {
                    Fields.shape(params, "id", "metadata");
                    String job = Fields.id(params, "id");
                    found(db.one("a2a.byJob", a.tenant(), a.sessionId(), job, basis));
                    if (method.equals("CancelTask")) jobs.cancelInbound(a, job, Fields.id(input, "id"));
                    response.set("result", task(a, job));
                }
                case "ListTasks" -> {
                    only(params, "metadata", "pageToken", "pageSize");
                    String after = params.has("pageToken") ? Fields.id(params, "pageToken") : "";
                    long count = params.has("pageSize") ? Fields.positive(params, "pageSize") : 20;
                    if (count > 100) throw Failure.invalid();
                    var result = response.putObject("result").put("pageSize", count);
                    var items = result.putArray("tasks");
                    for (var row : db.all("a2a.tasks", a.tenant(), a.sessionId(), basis, after, count + 1)) {
                        if (items.size() == count) { result.put("nextPageToken", after); break; }
                        after = row.text("job_id");
                        items.add(task(a, after));
                    }
                }
                default -> throw Failure.invalid();
            }
            return response;
        });
    }

    private ObjectNode task(Db03Actor a, String job) {
        var item = jobs.requireJob(a, job);
        var response = object().put("id", job).put("contextId", item.text("session_id"));
        String state = switch (item.text("state")) {
            case "queued" -> "SUBMITTED";
            case "succeeded" -> "COMPLETED";
            case "cancelled" -> "CANCELED";
            case "needs_input", "confirm" -> "INPUT_REQUIRED";
            case "rejected" -> "REJECTED";
            case "failed" -> "FAILED";
            default -> "WORKING";
        };
        response.putObject("status").put("state", "TASK_STATE_" + state);
        if (state.equals("COMPLETED"))
            response.putArray("artifacts").addObject().put("artifactId", job).putArray("parts")
                    .addObject().put("text", Fields.string(jobs.answer(a, job), "text"));
        return response;
    }
}
