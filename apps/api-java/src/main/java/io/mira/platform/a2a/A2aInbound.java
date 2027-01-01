package io.mira.platform.a2a;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.access.Delivery;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.Deployments;

import java.util.HashMap;
import java.util.Map;

/** An application maps to an enterprise member and a specific release, never to a browser session. */
final class A2aInbound {
    private final A2aStore a2aStore;

    private record Client(String tenant, String application, String audience, String subject, String actor,
            String space, String agent, long version, long epoch, long expires) {
        String key() {
            return Secrets.hash(tenant, application, audience, subject, actor, space, agent,
                    String.valueOf(version), String.valueOf(epoch));
        }
    }

    private final Map<String, Client> clients = new HashMap<>();
    private final Database db;
    private final Access access;
    private final Deployments deployments;
    private final Jobs jobs;

    A2aInbound(Database db, Access access, Deployments deployments, Jobs jobs) {
        this.db = db;
        this.a2aStore = new A2aStore(this.db);
        this.access = access;
        this.deployments = deployments;
        this.jobs = jobs;
        for (var tenant : access.config().tenants()) {
            if (!tenant.has("a2aClients")) continue;
            var binding = tenant.path("a2aEvents");
            for (var c : Fields.list(tenant, "a2aClients", 1000)) {
                Fields.shape(c, "application", "audience", "subject", "actor", "space", "agentId", "version", "expiresMs");
                var client = new Client(Fields.id(tenant, "tenant"), Fields.id(c, "application"), Fields.id(c, "audience"),
                        text(c, "subject", 256), Fields.id(c, "actor"), Fields.id(c, "space"), Fields.id(c, "agentId"),
                        Fields.positive(c, "version"), Fields.positive(binding, "epoch"), Fields.positive(c, "expiresMs"));
                if (!client.application().equals(Fields.id(binding, "source"))
                        || !client.audience().equals(Fields.id(binding, "audience"))
                        || clients.putIfAbsent(client.key(), client) != null) throw Failure.invalid();
            }
        }
        access.validateA2aWith(this::validate);
    }

    private void validate(Actor actor) {
        var client = clients.get(actor.sessionId().substring(4));
        if (client == null || !actor.actor().equals(client.actor()) || !client.tenant().equals(actor.tenant())
                || !client.space().equals(actor.space()) || client.expires() <= System.currentTimeMillis()
                || !access.eligible(actor.tenant(), actor.actor(), "a2a.inbound")) throw Failure.forbidden();
    }

    private Actor actor(Delivery.Proof proof, JsonNode meta) {
        Fields.shape(meta, "application", "audience", "subject", "agentId", "version", "basisId");
        if (!proof.source().equals(Fields.id(meta, "application")) || !proof.audience().equals(Fields.id(meta, "audience")))
            throw Failure.forbidden();
        String subject = text(meta, "subject", 256);
        String agent = Fields.id(meta, "agentId");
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
        var member = found(access.currentMember(proof.tenant(), matched.actor()));
        var a =
                new Actor(
                        proof.tenant(),
                        matched.actor(),
                        matched.space(),
                        "a2a:" + matched.key(),
                        member.identity_epoch(),
                        false);
        access.require(a, "a2a.inbound");
        var selected = deployments.current(a, Fields.id(meta, "basisId"), "a2a", true);
        if (!agent.equals(selected.agent()) || version != selected.version()
                || !selected.config().path("collaborators").isEmpty()
                || !Bindings.fields(selected.basis()).contains("text")) throw Failure.forbidden();
        return a;
    }

    ObjectNode receive(Delivery.Proof proof, JsonNode input) {
        return db.transaction(
                () -> {
                    Delivery.consume(db, "a2a", proof);
                    Fields.shape(input, "jsonrpc", "id", "method", "params");
                    if (!"2.0".equals(input.path("jsonrpc").textValue())) throw Failure.invalid();
                    String method = Fields.string(input, "method");
                    var params = input.path("params");
                    var meta = params.path("metadata");
                    Actor a = actor(proof, meta);
                    String basis = Fields.id(meta, "basisId");
                    var response = object().put("jsonrpc", "2.0").put("id", Fields.id(input, "id"));
                    switch (method) {
                        case "SendMessage" -> {
                            Fields.shape(params, "metadata", "message");
                            var msg = params.path("message");
                            only(msg, "messageId", "role", "parts", "contextId");
                            if (!"ROLE_USER".equals(msg.path("role").textValue()))
                                throw Failure.invalid();
                            String message = Fields.id(msg, "messageId");
                            String digest = Secrets.digest(params);
                            var prior =
                                    a2aStore.read(
                                            new A2aStore.A2aInbound(
                                                    a.tenant(), a.sessionId(), message));
                            String job;
                            if (prior != null) {
                                if (!digest.equals(prior.digest()))
                                    throw new Failure(409, "SUBMISSION_CONFLICT");
                                job = prior.job_id();
                            } else {
                                var ask =
                                        object().put(
                                                        "submissionId",
                                                        Secrets.hash(a.sessionId(), message))
                                                .put("text", A2aProtocol.message(msg));
                                if (msg.has("contextId")) {
                                    var session =
                                            found(
                                                    jobs.sessionForInbound(
                                                            a.tenant(),
                                                            Fields.id(msg, "contextId")));
                                    if (!"a2a".equals(session.channel())
                                            || !basis.equals(session.basis_id()))
                                        throw Failure.invisible();
                                    jobs.requireJob(a, session.latest_job());
                                    ask.put("sessionId", Fields.id(msg, "contextId"))
                                            .put("expectedRound", session.round());
                                } else {
                                    ask.put("agentId", Fields.id(meta, "agentId"))
                                            .put("version", Fields.positive(meta, "version"))
                                            .put("basisId", basis);
                                }
                                job = jobs.submit(a, ask, "a2a").path("jobId").asText();
                                changed(
                                        a2aStore.write(
                                                new A2aStore.A2aAccept(
                                                        a.tenant(),
                                                        a.sessionId(),
                                                        message,
                                                        digest,
                                                        a.actor(),
                                                        Fields.id(meta, "agentId"),
                                                        Fields.positive(meta, "version"),
                                                        basis,
                                                        job,
                                                        System.currentTimeMillis())));
                            }
                            response.putObject("result").set("task", task(a, job));
                        }
                        case "GetTask", "CancelTask" -> {
                            Fields.shape(params, "id", "metadata");
                            String job = Fields.id(params, "id");
                            found(
                                    a2aStore.read(
                                            new A2aStore.A2aByJob(
                                                    a.tenant(), a.sessionId(), job, basis)));
                            if ("CancelTask".equals(method))
                                jobs.cancelInbound(a, job, Fields.id(input, "id"));
                            response.set("result", task(a, job));
                        }
                        case "ListTasks" -> {
                            only(params, "metadata", "pageToken", "pageSize");
                            String after =
                                    params.has("pageToken") ? Fields.id(params, "pageToken") : "";
                            long count =
                                    params.has("pageSize")
                                            ? Fields.positive(params, "pageSize")
                                            : 20;
                            if (count > 100) throw Failure.invalid();
                            var result = response.putObject("result").put("pageSize", count);
                            var items = result.putArray("tasks");
                            for (var row :
                                    a2aStore.list(
                                            new A2aStore.A2aTasks(
                                                    a.tenant(),
                                                    a.sessionId(),
                                                    basis,
                                                    after,
                                                    count + 1))) {
                                if (items.size() == count) {
                                    result.put("nextPageToken", after);
                                    break;
                                }
                                after = row.job_id();
                                items.add(task(a, after));
                            }
                        }
                        default -> throw Failure.invalid();
                    }
                    return response;
                });
    }

    private ObjectNode task(Actor a, String job) {
        var item = jobs.requireJob(a, job);
        var response = object().put("id", job).put("contextId", item.session_id());
        String state =
                switch (item.state()) {
                    case "queued" -> "SUBMITTED";
                    case "succeeded" -> "COMPLETED";
                    case "cancelled" -> "CANCELED";
                    case "needs_input", "confirm" -> "INPUT_REQUIRED";
                    case "rejected" -> "REJECTED";
                    case "failed" -> "FAILED";
                    default -> "WORKING";
                };
        response.putObject("status").put("state", "TASK_STATE_" + state);
        if ("COMPLETED".equals(state))
            response.putArray("artifacts").addObject().put("artifactId", job).putArray("parts")
                    .addObject().put("text", Fields.string(jobs.answer(a, job), "text"));
        return response;
    }
}
