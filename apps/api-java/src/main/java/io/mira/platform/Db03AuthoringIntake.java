package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;
import java.util.HashSet;
import java.util.List;
import java.util.Map;

/** No model, runtime or job is allocated while source documents are still arriving. */
final class Db03AuthoringIntake {
    private static final int REQUIRED = 13;
    private final Database db;
    private final Db03Access access;
    private final Db03Jobs jobs;

    Db03AuthoringIntake(Database db, Db03Access access, Db03Jobs jobs) {
        this.db = db;
        this.access = access;
        this.jobs = jobs;
    }

    Object handle(Db03Actor a, String op, JsonNode input) {
        if (op.equals("intakes.list") || op.equals("intakes.check")) {
            return db.transaction(() -> {
                access.require(a,op);
                if (op.equals("intakes.check")) {
                    if (input.has("creationRequestId")) {
                        shape(input, "creationRequestId");
                        var saved = receipt(a, "intakes.create", id(input, "creationRequestId"));
                        return view(a, get(a, id(saved, "intakeId")));
                    }
                    if (input.has("uploadRequestId")) {
                        shape(input, "intakeId", "uploadRequestId", "digest");
                        access.require(a, "intakes.upload");
                        get(a, id(input, "intakeId"));
                        var saved = receipt(a, "jobs.upload", id(input, "uploadRequestId"));
                        var file = jobs.file(a, id(saved, "fileId"));
                        source(id(input, "digest").equals(id(file, "digest")) && file.equals(saved));
                        return file;
                    }
                    if (input.has("jobId")) {
                        shape(input,"jobId");
                        return jobs.intakeReport(a, id(input, "jobId"), null);
                    }
                    shape(input,"intakeId");
                    return view(a,get(a,id(input,"intakeId")));
                }
                shape(input);
                var result = object();
                var items = result.putArray("items");
                for (Row row : db.all("intake.list",a.tenant(),a.space(),a.actor())) {
                    try {
                        items.add(view(a,get(a,row.text("intake_id"))));
                    } catch (Failure denied) {
                        if (denied.status >= 500) throw denied;
                    }
                }
                return result;
            });
        }
        if (op.equals("intakes.confirm") && input.has("jobId")) {
            String job = id(input, "jobId");
            var saved = access.command(a, op, input, () -> jobs.intakeReport(a, job, input));
            return db.transaction(() -> {
                jobs.requireJob(a, job);
                return saved;
            });
        }
        var receipt = access.command(a,op,input,() -> Map.of("intakeId",change(a,op,input)));
        String key = Db03Authoring.key(receipt,"intakeId");
        return db.transaction(() -> {
            access.require(a,op);
            return view(a,get(a,key));
        });
    }

    private ObjectNode receipt(Db03Actor actor, String action, String request) {
        access.require(actor, action);
        var prior = db.one("access.receipt", actor.tenant(), actor.actor(), action, request);
        if (prior == null) throw new Failure(409, "DELIVERY_UNKNOWN");
        String scope = Secrets.hash("command", actor.tenant(), actor.actor(), action, request, prior.text("digest"));
        return access.config().secrets().open(scope, prior.bytes("receipt"), prior.text("receipt_hash"));
    }

    private static void source(boolean allowed) {
        if (!allowed) throw new Failure(409,"INTAKE_SOURCE_CHANGED");
    }

    private static void files(Db03Deployments.Selection selection) {
        if (!Db03Bindings.fields(selection.basis()).contains("files")) throw Failure.forbidden();
    }

    private Row get(Db03Actor a,String key) {
        Row record = found(db.one("intake.get",a.tenant(),a.space(),key,a.actor()));
        if (record.number("identity_epoch") != a.identityEpoch()
                || record.number("membership_epoch") != access.member(a,a.space())) throw Failure.invisible();
        if (record.text("job_id") != null) {
            jobs.requireJob(a,record.text("job_id"));
        } else {
            if (record.number("expires_ms") <= System.currentTimeMillis()) throw new Failure(409,"INTAKE_EXPIRED");
            var selection = jobs.resolveIntake(a,route(record));
            files(selection);
            source(selection.basis().number("grant_rev") == record.number("grant_rev"));
        }
        return record;
    }

    private static ObjectNode route(Row row) {
        return object().put("agentId",row.text("agent_id")).put("version",row.number("version"))
                .put("basisId",row.text("basis_id"));
    }

    private static String manifest(Row r,List<Row> lines) {
        var scope = route(r).put("intakeId",r.text("intake_id")).put("grantRevision",r.number("grant_rev"))
                .put("input",r.text("content_id")).put("actor",r.text("author")).put("space",r.text("space_id"));
        var entries = scope.putArray("files");
        for (var line : lines) {
            entries.addObject().put("position",line.number("position")).put("fileId",line.text("file_id"))
                    .put("digest",line.text("digest")).put("size",line.number("size_bytes"));
        }
        return Db03Access.digest(scope);
    }

    static void requireManifest(Database db, Db03Actor a, String job) {
        var record = found(db.one("intake.confirmed",a.tenant(),a.space(),a.actor(),job));
        var lines = db.all("intake.lines",a.tenant(),a.space(),record.text("intake_id"));
        source(lines.size() == REQUIRED && record.number("identity_epoch") == a.identityEpoch()
                && record.text("manifest_digest").equals(manifest(record,lines))
                && db.one("intake.coverage",a.tenant(),a.space(),job,a.actor()).number("count") == REQUIRED);
    }

    private ObjectNode capacity(Db03Actor a,Row r,List<Row> lines) {
        String text = Fields.string(access.content(a,"intake.input",r.text("content_id")),"text");
        return jobs.intakeRemaining(a,route(r),text,lines,REQUIRED);
    }

    private ObjectNode view(Db03Actor a,Row r) {
        String key = r.text("intake_id");
        var lines = db.all("intake.lines",a.tenant(),a.space(),key);
        var result = route(r).put("intakeId",key).put("revision",r.number("revision"))
                .put("state",r.text("state")).put("expiresAt",r.number("expires_ms")).put("count",lines.size())
                .put("manifestDigest",manifest(r,lines));
        if (r.text("job_id") != null) result.put("jobId",r.text("job_id"))
                .put("contextRemaining",0).put("modelRemainingBytes",0);
        else result.setAll(capacity(a,r,lines));
        var items = result.putArray("items");
        var missing = result.putArray("missing");
        int number = 1;
        for (Row line : lines) {
            var meta = jobs.file(a,line.text("file_id"));
            source(line.text("digest").equals(meta.path("digest").textValue())
                    && line.number("size_bytes") == meta.path("size").longValue());
            while (number < line.number("position")) missing.add(number++);
            items.add(meta.put("position",number++));
        }
        while (number <= REQUIRED) missing.add(number++);
        return result;
    }

    private String change(Db03Actor a,String op,JsonNode in) {
        String t = a.tenant(), s = a.space();
        long now = System.currentTimeMillis();
        if (op.equals("intakes.create")) {
            DomainInput.write(in,"agentId","version","basisId","text");
            revision(in,0);
            positive(in,"version");
            var selection = jobs.resolveIntake(a,in);
            files(selection);
            String key = Database.id();
            String text = DomainInput.text(in,"text",32000);
            jobs.intakeRemaining(a,in,text,List.of(),REQUIRED);
            String ref = access.putContent(a,"intake.input",object().put("text",text));
            changed(db.update("intake.create",t,s,key,a.actor(),a.identityEpoch(),access.member(a,s),
                    selection.agent(),selection.version(),selection.id(),selection.basis().number("grant_rev"),
                    ref,now,now+86400000L));
            return key;
        }
        String key = id(in,"intakeId");
        Row r = get(a,key);
        if (op.equals("intakes.upload")) {
            shape(in,"requestId","expectedRevision","intakeId","items");
            long next = revision(in,r.number("revision"));
            var items = DomainInput.list(in,"items",12);
            if (items.isEmpty() || !"preparing".equals(r.text("state"))) throw Failure.invalid();
            var positions = new HashSet<Long>();
            var files = new HashSet<String>();
            var digests = new HashSet<String>();
            for (JsonNode item : items) {
                shape(item,"position","fileId","digest");
                long position = positive(item,"position");
                String file = id(item,"fileId"), digest = id(item,"digest");
                if (position > REQUIRED || !positions.add(position) || !files.add(file) || !digests.add(digest))
                    throw Failure.invalid();
                var data = jobs.file(a,file);
                source(digest.equals(data.path("digest").textValue()));
                changed(db.update("intake.add",t,s,key,position,file,digest,data.path("size").longValue(),next,now));
            }
            var lines = db.all("intake.lines",t,s,key);
            // Reject the whole batch in this transaction. Earlier batches remain editable.
            capacity(a,r,lines);
            boolean complete = lines.size() == REQUIRED;
            changed(db.update("intake.advance",complete ? "ready" : "preparing",t,s,key,next-1,System.currentTimeMillis()));
            return key;
        }
        shape(in,"requestId","expectedRevision","intakeId","manifestDigest");
        String expected = id(in,"manifestDigest");
        if (r.text("job_id") != null) {
            source(expected.equals(r.text("manifest_digest")) && DomainInput.expected(in)+1 == r.number("revision"));
            return key;
        }
        long next = revision(in,r.number("revision"));
        if (!"ready".equals(r.text("state"))) throw new Failure(409,"INTAKE_INCOMPLETE");
        var checked = view(a,r);
        source(expected.equals(checked.path("manifestDigest").textValue()) && checked.path("missing").isEmpty());
        access.require(a, "intakes.check");
        access.require(a, "jobs.read");
        var submission = route(r).put("submissionId",key)
                .put("text",Fields.string(access.content(a,"intake.input",r.text("content_id")),"text"));
        var fileIds = submission.putArray("fileIds");
        for (JsonNode item : checked.path("items")) fileIds.add(id(item,"fileId"));
        String job = id(jobs.submit(a,submission,"intake"),"jobId");
        changed(db.update("intake.advance","confirmed",t,s,key,next-1,System.currentTimeMillis()));
        changed(db.update("intake.confirm",t,s,key,next,expected,job,a.actor(),now));
        changed(db.update("job.step",t,job,"intake","intake","both"));
        requireManifest(db,a,job);
        return key;
    }
}
