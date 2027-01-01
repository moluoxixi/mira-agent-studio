package io.mira.platform.authoring;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.jobs.JobAccess;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.DeploymentSelection;

import java.util.HashSet;
import java.util.List;

/** No model, runtime or job is allocated while source documents are still arriving. */
public final class AuthoringIntake {
    private final IntakeStore intakeStore;
    private static final int REQUIRED = 13;
    private final Database db;
    private final Access access;
    private final Jobs jobs;

    AuthoringIntake(Database db, Access access, Jobs jobs) {
        this.db = db;
        this.intakeStore = new IntakeStore(this.db);
        this.access = access;
        this.jobs = jobs;
    }

    Object handle(Actor a, String op, JsonNode input) {
        if ("intakes.list".equals(op) || "intakes.check".equals(op)) {
            return db.transaction(
                    () -> {
                        access.require(a, op);
                        if ("intakes.check".equals(op)) {
                            if (input.has("creationRequestId")) {
                                shape(input, "creationRequestId");
                                var saved =
                                        receipt(
                                                a,
                                                "intakes.create",
                                                id(input, "creationRequestId"));
                                return view(a, get(a, id(saved, "intakeId")));
                            }
                            if (input.has("uploadRequestId")) {
                                shape(input, "intakeId", "uploadRequestId", "digest");
                                access.require(a, "intakes.upload");
                                get(a, id(input, "intakeId"));
                                var saved = receipt(a, "jobs.upload", id(input, "uploadRequestId"));
                                var file = jobs.file(a, id(saved, "fileId"));
                                source(
                                        id(input, "digest").equals(id(file, "digest"))
                                                && file.equals(saved));
                                return file;
                            }
                            if (input.has("jobId")) {
                                shape(input, "jobId");
                                return jobs.intakeReport(a, id(input, "jobId"), null);
                            }
                            shape(input, "intakeId");
                            return view(a, get(a, id(input, "intakeId")));
                        }
                        shape(input);
                        var result = object();
                        var items = result.putArray("items");
                        for (IntakeStore.IntakeListView row :
                                intakeStore.list(
                                        new IntakeStore.IntakeList(
                                                a.tenant(), a.space(), a.actor()))) {
                            try {
                                items.add(view(a, get(a, row.intake_id())));
                            } catch (Failure denied) {
                                if (denied.isServerError()) throw denied;
                            }
                        }
                        return result;
                    });
        }
        if ("intakes.confirm".equals(op) && input.has("jobId")) {
            String job = id(input, "jobId");
            var saved = access.command(a, op, input, () -> jobs.intakeReport(a, job, input));
            return db.transaction(() -> {
                jobs.requireJob(a, job);
                return saved;
            });
        }
        String key = access.commandId(a, op, input, "intakeId", () -> change(a, op, input));
        return db.transaction(() -> {
            access.require(a,op);
            return view(a,get(a,key));
        });
    }

    private ObjectNode receipt(Actor actor, String action, String request) {
        access.require(actor, action);
        var prior = access.priorReceipt(actor.tenant(), actor.actor(), action, request);
        if (prior == null) throw new Failure(409, "DELIVERY_UNKNOWN");
        String scope =
                Secrets.hash(
                        "command", actor.tenant(), actor.actor(), action, request, prior.digest());
        return access.config().secrets().open(scope, prior.receipt(), prior.receipt_hash());
    }

    private static void source(boolean allowed) {
        if (!allowed) throw new Failure(409,"INTAKE_SOURCE_CHANGED");
    }

    private static void files(DeploymentSelection selection) {
        if (!Bindings.fields(selection.basis()).contains("files")) throw Failure.forbidden();
    }

    private IntakeStore.IntakeGetView get(Actor a, String key) {
        IntakeStore.IntakeGetView record =
                found(
                        intakeStore.read(
                                new IntakeStore.IntakeGet(a.tenant(), a.space(), key, a.actor())));
        if (record.identity_epoch() != a.identityEpoch()
                || record.membership_epoch() != access.member(a, a.space()))
            throw Failure.invisible();
        if (record.job_id() != null) {
            jobs.requireJob(a, record.job_id());
        } else {
            if (record.expires_ms() <= System.currentTimeMillis())
                throw new Failure(409, "INTAKE_EXPIRED");
            var selection = jobs.resolveIntake(a,route(record));
            files(selection);
            source(selection.basis().grant_rev() == record.grant_rev());
        }
        return record;
    }

    private static ObjectNode route(IntakeStore.IntakeGetView row) {
        return object().put("agentId", row.agent_id())
                .put("version", row.version())
                .put("basisId", row.basis_id());
    }

    private static String manifest(
            IntakeStore.IntakeGetView r, List<Projections.IntakeLinesView> lines) {
        var scope =
                route(r).put("intakeId", r.intake_id())
                        .put("grantRevision", r.grant_rev())
                        .put("input", r.content_id())
                        .put("actor", r.author())
                        .put("space", r.space_id());
        var entries = scope.putArray("files");
        for (var line : lines) {
            entries.addObject()
                    .put("position", line.position())
                    .put("fileId", line.file_id())
                    .put("digest", line.digest())
                    .put("size", line.size_bytes());
        }
        return Secrets.digest(scope);
    }

    public static JobAccess.IntakeEvidence requireManifest(Database db, Actor a, String job) {
        var store = new IntakeStore(db);
        var record =
                found(
                        store.read(
                                new IntakeStore.IntakeConfirmed(
                                        a.tenant(), a.space(), a.actor(), job)));
        var lines =
                store.list(new IntakeStore.IntakeLines(a.tenant(), a.space(), record.intake_id()));
        source(
                lines.size() == REQUIRED
                        && record.identity_epoch() == a.identityEpoch()
                        && record.manifest_digest().equals(manifest(record, lines))
                        && store.read(
                                                new IntakeStore.IntakeCoverage(
                                                        a.tenant(), a.space(), job, a.actor()))
                                        .count()
                                == REQUIRED);
        return new JobAccess.IntakeEvidence(
                record.intake_id(),
                record.manifest_digest(),
                lines.stream().map(Projections.IntakeLinesView::batch_revision).toList());
    }

    private ObjectNode capacity(
            Actor a, IntakeStore.IntakeGetView r, List<Projections.IntakeLinesView> lines) {
        String text = Fields.string(access.content(a, "intake.input", r.content_id()), "text");
        return jobs.intakeRemaining(a,route(r),text,lines,REQUIRED);
    }

    private ObjectNode view(Actor a, IntakeStore.IntakeGetView r) {
        String key = r.intake_id();
        var lines = intakeStore.list(new IntakeStore.IntakeLines(a.tenant(), a.space(), key));
        var result =
                route(r).put("intakeId", key)
                        .put("revision", r.revision())
                        .put("state", r.state())
                        .put("expiresAt", r.expires_ms())
                        .put("count", lines.size())
                        .put("manifestDigest", manifest(r, lines));
        if (r.job_id() != null)
            result.put("jobId", r.job_id())
                    .put("contextRemaining", 0)
                    .put("modelRemainingBytes", 0);
        else result.setAll(capacity(a, r, lines));
        var items = result.putArray("items");
        var missing = result.putArray("missing");
        int number = 1;
        for (Projections.IntakeLinesView line : lines) {
            var meta = jobs.file(a, line.file_id());
            source(
                    line.digest().equals(meta.path("digest").textValue())
                            && line.size_bytes() == meta.path("size").longValue());
            for (; number < line.position(); number++) missing.add(number);
            items.add(meta.put("position", number));
            number++;
        }
        for (; number <= REQUIRED; number++) missing.add(number);
        return result;
    }

    private String change(Actor a,String op,JsonNode in) {
        String t = a.tenant();
        String s = a.space();
        long now = System.currentTimeMillis();
        if ("intakes.create".equals(op)) {
            DomainInput.write(in,"agentId","version","basisId","text");
            revision(in,0);
            positive(in,"version");
            var selection = jobs.resolveIntake(a,in);
            files(selection);
            String key = Database.id();
            String text = DomainInput.text(in,"text",32000);
            jobs.intakeRemaining(a,in,text,List.of(),REQUIRED);
            String ref = access.putContent(a,"intake.input",object().put("text",text));
            changed(
                    intakeStore.write(
                            new IntakeStore.IntakeCreate(
                                    t,
                                    s,
                                    key,
                                    a.actor(),
                                    a.identityEpoch(),
                                    access.member(a, s),
                                    selection.agent(),
                                    selection.version(),
                                    selection.id(),
                                    selection.basis().grant_rev(),
                                    ref,
                                    now,
                                    now + 86400000L)));
            return key;
        }
        String key = id(in,"intakeId");
        IntakeStore.IntakeGetView r = get(a, key);
        if ("intakes.upload".equals(op)) {
            shape(in,"requestId","expectedRevision","intakeId","items");
            long next = revision(in, r.revision());
            var items = Fields.list(in,"items",12);
            if (items.isEmpty() || !"preparing".equals(r.state())) throw Failure.invalid();
            var positions = new HashSet<Long>();
            var files = new HashSet<String>();
            var digests = new HashSet<String>();
            for (JsonNode item : items) {
                shape(item,"position","fileId","digest");
                long position = positive(item,"position");
                String file = id(item,"fileId");
                String digest = id(item,"digest");
                if (position > REQUIRED || !positions.add(position) || !files.add(file) || !digests.add(digest))
                    throw Failure.invalid();
                var data = jobs.file(a,file);
                source(digest.equals(data.path("digest").textValue()));
                changed(
                        intakeStore.write(
                                new IntakeStore.IntakeAdd(
                                        t,
                                        s,
                                        key,
                                        position,
                                        file,
                                        digest,
                                        data.path("size").longValue(),
                                        next,
                                        now)));
            }
            var lines = intakeStore.list(new IntakeStore.IntakeLines(t, s, key));
            // Reject the whole batch in this transaction. Earlier batches remain editable.
            capacity(a,r,lines);
            boolean complete = lines.size() == REQUIRED;
            changed(
                    intakeStore.write(
                            new IntakeStore.IntakeAdvance(
                                    complete ? "ready" : "preparing",
                                    t,
                                    s,
                                    key,
                                    next - 1,
                                    System.currentTimeMillis())));
            return key;
        }
        shape(in,"requestId","expectedRevision","intakeId","manifestDigest");
        String expected = id(in,"manifestDigest");
        if (r.job_id() != null) {
            source(
                    expected.equals(r.manifest_digest())
                            && Fields.expected(in) + 1 == r.revision());
            return key;
        }
        long next = revision(in, r.revision());
        if (!"ready".equals(r.state())) throw new Failure(409, "INTAKE_INCOMPLETE");
        var checked = view(a,r);
        source(expected.equals(checked.path("manifestDigest").textValue()) && checked.path("missing").isEmpty());
        access.require(a, "intakes.check");
        access.require(a, "jobs.read");
        var submission =
                route(r).put("submissionId", key)
                        .put(
                                "text",
                                Fields.string(
                                        access.content(a, "intake.input", r.content_id()), "text"));
        var fileIds = submission.putArray("fileIds");
        for (JsonNode item : checked.path("items")) fileIds.add(id(item,"fileId"));
        String job = id(jobs.submit(a,submission,"intake"),"jobId");
        changed(
                intakeStore.write(
                        new IntakeStore.IntakeAdvance(
                                "confirmed", t, s, key, next - 1, System.currentTimeMillis())));
        changed(
                intakeStore.write(
                        new IntakeStore.IntakeConfirm(
                                t, s, key, next, expected, job, a.actor(), now)));
        jobs.startIntake(a, job);
        requireManifest(db,a,job);
        return key;
    }
}
