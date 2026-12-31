package io.mira.platform.runtime;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.runtime.RuntimeLease.state;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

/** Builds the complete authorized input on the control plane. The node only echoes its digest. */
final class RuntimeTurns {
    private final RuntimeStore runtimeStore;
    private static final String RUNTIME_ANSWER = "runtime.answer";
    private record Input(String job, String question, String prompt, boolean synthetic) {}
    private final Database db;
    private final Access access;
    private final RuntimeLease leases;

    RuntimeTurns(Database db, Access access, RuntimeLease leases) {
        this.db = db;
        this.runtimeStore = new RuntimeStore(this.db);
        this.access = access;
        this.leases = leases;
    }

    void sample(Actor a, String job, JsonNode in) {
        String question = in.has("question") ? DomainInput.text(in,"question",2048) : "inventory";
        String note = in.has("privateNote") ? DomainInput.text(in,"privateNote",2048) : "stock=0";
        if (!note.matches("stock=[0-9]{1,9}")) throw Failure.invalid();
        var payload = DomainInput.object().put("question",question).put("note",note);
        String ref = access.putContent(a,"runtime.sample",payload);
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeSample(a.tenant(), a.space(), job, ref)));
    }

    Object inspect(Actor a, JsonNode in) {
        shape(in,"jobId");
        RuntimeStore.RuntimeInspectView r =
                found(
                        runtimeStore.read(
                                new RuntimeStore.RuntimeInspect(
                                        a.tenant(), a.space(), a.actor(), id(in, "jobId"))));
        leases.owner(r);
        var answer = access.content(a, RUNTIME_ANSWER, r.result_id());
        return Map.of(
                "jobId",
                r.job_id(),
                "input",
                answer.path("input").textValue(),
                "answer",
                answer.path("answer").textValue(),
                "simulated",
                true);
    }

    private Input prepare(Actor node, RuntimeStore.RuntimeActiveView r) {
        String t = node.tenant();
        String s = node.space();
        String job = r.job_id();
        boolean synthetic = r.synthetic() == 1;
        StringBuilder input = new StringBuilder();
        if (!synthetic && !leases.hasJobs()) throw Failure.unavailable();
        var history =
                runtimeStore.list(
                        new RuntimeStore.RuntimeHistory(t, s, r.workspace_id(), r.base_version()));
        state(history.size() == r.base_version());
        for (var turn : history) {
            var contents = access.content(node, RUNTIME_ANSWER, turn.result_id());
            String question = Fields.string(contents,"question");
            if (!synthetic && !question.equals(leases.jobs().historyPrompt(t, job, turn.job_id())))
                throw Failure.forbidden();
            input.append("用户\n").append(question).append("\n助手\n").append(Fields.string(contents,"answer")).append('\n');
            if (input.length() > 262144) throw new Failure(409,"CONTEXT_TOO_LARGE");
        }
        String question;
        if (!history.isEmpty()) input.append("用户\n");
        if (synthetic) {
            RuntimeStore.RuntimeExampleView sample =
                    found(runtimeStore.read(new RuntimeStore.RuntimeExample(t, s, job)));
            var original = access.content(node, "runtime.sample", sample.content_id());
            question = Fields.string(original,"question");
            input.append(question).append("\n获准私稿\n").append(Fields.string(original,"note"));
        } else {
            question = leases.jobs().prompt(t,job);
            input.append(question);
        }
        return new Input(job,question,input.toString(),synthetic);
    }

    private static void available(RuntimeStore.RuntimeActiveView r) {
        state(
                "active".equals(r.state())
                        && System.currentTimeMillis() + 1000 * r.reserve_seconds()
                                < Math.min(r.expires_ms(), r.deadline_ms()));
    }

    Object context(Actor a, RuntimeStore.RuntimeActiveView r) {
        available(r);
        Input data = prepare(a,r);
        return Map.of("prompt",data.prompt(),"digest",Secrets.hash(data.prompt()));
    }

    private static String inventory(String prompt) {
        String label = "\n获准私稿\nstock=";
        int index = prompt.lastIndexOf(label);
        state(index >= 0);
        String quantity = prompt.substring(index + label.length());
        state(quantity.matches("[0-9]{1,9}"));
        return quantity;
    }

    Object generate(Actor node, JsonNode in) {
        shape(in,"requestId","ticket","digest");
        String digest = id(in,"digest");
        String tenant = node.tenant();
        String space = node.space();
        var send = new AtomicReference<Input>();
        access.command(
                node,
                "runtime.generate",
                in,
                () -> {
                    RuntimeStore.RuntimeActiveView r = leases.ticket(node, in, false, false);
                    available(r);
                    Input data = prepare(node, r);
                    state(digest.equals(Secrets.hash(data.prompt())));
                    changed(
                            runtimeStore.write(
                                    new RuntimeStore.RuntimeTurn(
                                            tenant, space, r.run_id(), Database.id(), digest)));
                    leases.transition(r, "generating");
                    send.set(data);
                    return Map.of("dispatched", true);
                });
        Input source = send.get();
        // A lost provider reply stays pending. An identical request can read a result but can never resend.
        String generated = source == null ? null : source.synthetic() ? inventory(source.prompt())
                : leases.jobs().generate(tenant,source.job(),source.prompt());
        return db.transaction(
                () -> {
                    access.require(node, "runtime.generate");
                    RuntimeStore.RuntimeActiveView r = leases.ticket(node, in, false, false);
                    String run = r.run_id();
                    Input current = prepare(node, r);
                    state(Secrets.hash(current.prompt()).equals(digest));
                    String answer;
                    if (source == null) {
                        RuntimeStore.RuntimeResultView result =
                                found(
                                        runtimeStore.read(
                                                new RuntimeStore.RuntimeResult(
                                                        tenant, space, run)));
                        state("answered".equals(r.state()) && result.result_id() != null);
                        answer =
                                Fields.string(
                                        access.content(node, RUNTIME_ANSWER, result.result_id()),
                                        "answer");
                    } else {
                        state("generating".equals(r.state()) && source.equals(current));
                        if (generated == null || generated.isBlank() || generated.length() > 262144)
                            throw Failure.malformed();
                        answer = generated;
                        var body =
                                DomainInput.object()
                                        .put("question", source.question())
                                        .put("answer", answer);
                        if (source.synthetic()) body.put("input", source.prompt());
                        String ref = access.putContent(node, RUNTIME_ANSWER, body);
                        changed(
                                runtimeStore.write(
                                        new RuntimeStore.RuntimeAnswer(
                                                ref,
                                                Secrets.hash(answer),
                                                tenant,
                                                space,
                                                run,
                                                digest)));
                        leases.transition(r, "answered");
                    }
                    return Map.of("answer", answer, "digest", Secrets.hash(answer));
                });
    }

    Object freeze(Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId","answerDigest");
        state("answered".equals(r.state()));
        String run = r.run_id();
        RuntimeStore.RuntimeResultView result =
                found(
                        runtimeStore.read(
                                new RuntimeStore.RuntimeResult(a.tenant(), a.space(), run)));
        state(id(in, "answerDigest").equals(result.result_hash()));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeFinish(
                                a.tenant(),
                                a.space(),
                                run,
                                "complete",
                                System.currentTimeMillis())));
        leases.transition(r,"finalizing");
        return Map.of("state","finalizing");
    }

    void complete(Actor a, RuntimeStore.RuntimeActiveView r) {
        leases.owner(r);
        state("complete".equals(r.finish_kind()) && r.version() == r.base_version());
        String t = a.tenant();
        String s = a.space();
        String run = r.run_id();
        RuntimeStore.RuntimeResultView result =
                found(runtimeStore.read(new RuntimeStore.RuntimeResult(t, s, run)));
        state(result.request_hash().equals(Secrets.hash(prepare(a, r).prompt())));
        var saved =
                found(
                        runtimeStore.read(
                                new RuntimeStore.RuntimeCandidate(t, s, r.candidate_id(), run)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeCheckpoint(
                                t,
                                s,
                                r.workspace_id(),
                                r.base_version() + 1,
                                run,
                                r.candidate_id(),
                                saved.thread_id(),
                                saved.native_offset())));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimePublish(
                                t, s, r.workspace_id(), r.base_version() + 1)));
        if (r.synthetic() == 0) {
            String answer =
                    Fields.string(
                            access.content(a, RUNTIME_ANSWER, result.result_id()), "answer");
            leases.jobs().complete(t, r.job_id(), answer);
        }
    }
}
