package io.mira.platform;

import static io.mira.platform.Db03RuntimeLease.state;
import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import io.mira.platform.Database.Row;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

/** Builds the complete authorized input on the control plane. The node only echoes its digest. */
final class Db03RuntimeTurns {
    private record Input(String job, String question, String prompt, boolean synthetic) {}
    private final Database db;
    private final Db03Access access;
    private final Db03RuntimeLease leases;
    private final Supplier<Db03Runtime.Jobs> jobs;

    Db03RuntimeTurns(Database db, Db03Access access, Db03RuntimeLease leases, Supplier<Db03Runtime.Jobs> jobs) {
        this.db = db;
        this.access = access;
        this.leases = leases;
        this.jobs = jobs;
    }

    void sample(Db03Actor a, String job, JsonNode in) {
        String question = in.has("question") ? DomainInput.text(in,"question",2048) : "inventory";
        String note = in.has("privateNote") ? DomainInput.text(in,"privateNote",2048) : "stock=0";
        if (!note.matches("stock=[0-9]{1,9}")) throw Failure.invalid();
        var payload = DomainInput.object().put("question",question).put("note",note);
        String ref = access.putContent(a,"runtime.sample",payload);
        changed(db.update("runtime.sample",a.tenant(),a.space(),job,ref));
    }

    Object inspect(Db03Actor a, JsonNode in) {
        shape(in,"jobId");
        Row r = found(db.one("runtime.inspect",a.tenant(),a.space(),a.actor(),id(in,"jobId")));
        leases.owner(r);
        var answer = access.content(a,"runtime.answer",r.text("result_id"));
        return Map.of("jobId",r.text("job_id"),"input",answer.path("input").textValue(),
                "answer",answer.path("answer").textValue(),"simulated",true);
    }

    private Input prepare(Db03Actor node, Row r) {
        String t = node.tenant(), s = node.space(), job = r.text("job_id");
        boolean synthetic = r.number("synthetic") == 1;
        StringBuilder input = new StringBuilder();
        if (!synthetic && jobs.get() == null) throw Failure.unavailable();
        var history = db.all("runtime.history",t,s,r.text("workspace_id"),r.number("base_version"));
        state(history.size() == r.number("base_version"));
        for (var turn : history) {
            var contents = access.content(node,"runtime.answer",turn.text("result_id"));
            String question = Fields.string(contents,"question");
            if (!synthetic && !question.equals(jobs.get().historyPrompt(t,job,turn.text("job_id"))))
                throw Failure.forbidden();
            input.append("用户\n").append(question).append("\n助手\n").append(Fields.string(contents,"answer")).append('\n');
            if (input.length() > 262144) throw new Failure(409,"CONTEXT_TOO_LARGE");
        }
        String question;
        if (!history.isEmpty()) input.append("用户\n");
        if (synthetic) {
            Row sample = found(db.one("runtime.example",t,s,job));
            var original = access.content(node,"runtime.sample",sample.text("content_id"));
            question = Fields.string(original,"question");
            input.append(question).append("\n获准私稿\n").append(Fields.string(original,"note"));
        } else {
            question = jobs.get().prompt(t,job);
            input.append(question);
        }
        return new Input(job,question,input.toString(),synthetic);
    }

    private static void available(Row r) {
        state("active".equals(r.text("state"))
                && System.currentTimeMillis()+1000*r.number("reserve_seconds") < Math.min(r.number("expires_ms"),r.number("deadline_ms")));
    }

    Object context(Db03Actor a, Row r) {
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

    Object generate(Db03Actor node, JsonNode in) {
        shape(in,"requestId","ticket","digest");
        String digest = id(in,"digest");
        String tenant = node.tenant(), space = node.space();
        var send = new AtomicReference<Input>();
        access.command(node,"runtime.generate",in,() -> {
            Row r = leases.ticket(node,in,false,false);
            available(r);
            Input data = prepare(node,r);
            state(digest.equals(Secrets.hash(data.prompt())));
            changed(db.update("runtime.turn",tenant,space,r.text("run_id"),Database.id(),digest));
            leases.transition(r,"generating");
            send.set(data);
            return Map.of("dispatched",true);
        });
        Input source = send.get();
        // A lost provider reply stays pending. An identical request can read a result but can never resend.
        String generated = source == null ? null : source.synthetic() ? inventory(source.prompt())
                : jobs.get().generate(tenant,source.job(),source.prompt());
        return db.transaction(() -> {
            access.require(node,"runtime.generate");
            Row r = leases.ticket(node,in,false,false);
            String run = r.text("run_id");
            Input current = prepare(node,r);
            state(Secrets.hash(current.prompt()).equals(digest));
            String answer;
            if (source == null) {
                Row result = found(db.one("runtime.result",tenant,space,run));
                state("answered".equals(r.text("state")) && result.text("result_id") != null);
                answer = Fields.string(access.content(node,"runtime.answer",result.text("result_id")),"answer");
            } else {
                state("generating".equals(r.text("state")) && source.equals(current));
                if (generated == null || generated.isBlank() || generated.length() > 262144) throw Failure.malformed();
                answer = generated;
                var body = DomainInput.object().put("question",source.question()).put("answer",answer);
                if (source.synthetic()) body.put("input",source.prompt());
                String ref = access.putContent(node,"runtime.answer",body);
                changed(db.update("runtime.answer",ref,Secrets.hash(answer),tenant,space,run,digest));
                leases.transition(r,"answered");
            }
            return Map.of("answer",answer,"digest",Secrets.hash(answer));
        });
    }

    Object freeze(Db03Actor a, Row r, JsonNode in) {
        shape(in,"ticket","requestId","answerDigest");
        state("answered".equals(r.text("state")));
        String run = r.text("run_id");
        Row result = found(db.one("runtime.result",a.tenant(),a.space(),run));
        state(id(in,"answerDigest").equals(result.text("result_hash")));
        changed(db.update("runtime.finish",a.tenant(),a.space(),run,"complete",System.currentTimeMillis()));
        leases.transition(r,"finalizing");
        return Map.of("state","finalizing");
    }

    void complete(Db03Actor a, Row r) {
        leases.owner(r);
        state("complete".equals(r.text("finish_kind")) && r.number("version") == r.number("base_version"));
        String t = a.tenant(), s = a.space(), run = r.text("run_id");
        Row result = found(db.one("runtime.result",t,s,run));
        state(result.text("request_hash").equals(Secrets.hash(prepare(a,r).prompt())));
        var saved = found(db.one("runtime.candidate",t,s,r.text("candidate_id"),run));
        changed(db.update("runtime.checkpoint",t,s,r.text("workspace_id"),r.number("base_version")+1,
                run,r.text("candidate_id"),saved.text("thread_id"),saved.number("native_offset")));
        changed(db.update("runtime.publish",t,s,r.text("workspace_id"),r.number("base_version")+1));
        if (r.number("synthetic") == 0) {
            String answer = Fields.string(access.content(a,"runtime.answer",result.text("result_id")),"answer");
            jobs.get().complete(t,r.text("job_id"),answer);
        }
    }
}
