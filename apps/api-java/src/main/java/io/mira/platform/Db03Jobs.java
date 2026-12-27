package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Db03Deployments.Selection;
import io.mira.platform.assets.SkillPackage;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.ids;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.only;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;

/** The original submission, local command and external delivery have different idempotency keys. */
final class Db03Jobs implements Db03Runtime.Jobs, Db03Enterprise.Jobs {
    static final Map<String, Set<String>> ROUTES = Map.of("jobs", Set.of(
            "submit", "list", "read", "events", "answer", "cancel", "retry", "supply", "resume", "upload", "download", "export",
            "delivery", "deliver", "inbox", "receive"));
    private final Database db;
    private final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03Agents agents;
    private final Db03Runtime runtime;
    private final Db03Model models;
    private final Db03Knowledge knowledge;
    private final Db03Enterprise enterprise;
    private final Db03JobFiles files;
    private final Db03JobEvents events;
    private final Db03JobRecipients recipients;
    private final Db03PurchaseSteps purchases;
    private ManifestCheck manifest;
    private ManifestCheck staffEvidence;

    @FunctionalInterface
    interface ManifestCheck {
        void require(Db03Actor actor, String jobId);
    }

    void manifest(ManifestCheck check) {
        manifest = check;
    }

    void staffEvidence(ManifestCheck check) {
        staffEvidence = check;
    }

    Selection resolveIntake(Db03Actor a, JsonNode input) {
        access.require(a, "jobs.submit");
        return deployments.resolve(a, input, "chat");
    }

    Db03Jobs(Database db, Db03Access access, Db03Deployments deployments, Db03Agents agents,
            Db03Runtime runtime, Db03Model models, Db03Knowledge knowledge, Db03Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.deployments = deployments;
        this.agents = agents;
        this.runtime = runtime;
        this.models = models;
        this.knowledge = knowledge;
        if (knowledge != null) knowledge.chatScope(this::requireKnowledgeRoute);
        this.enterprise = enterprise;
        files = new Db03JobFiles(db, access);
        events = new Db03JobEvents(db, access);
        recipients = new Db03JobRecipients(db, access, deployments, events, this);
        purchases = new Db03PurchaseSteps(db, events);
    }

    private void requireKnowledgeRoute(Db03Actor a, String basisId, long revision) {
        access.require(a, "jobs.submit");
        access.require(a, "models.use");
        var selected = deployments.current(a, basisId, "chat", false);
        if (!Db03Bindings.fields(selected.basis()).contains("knowledge") || !selected.config().has("knowledgeRevision"))
            throw Failure.forbidden();
        if (Fields.positive(selected.config(), "knowledgeRevision") != revision)
            throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        return switch (op) {
            case "jobs.submit" -> db.transaction(() -> submit(a, in, "chat"));
            case "jobs.delivery", "jobs.deliver", "jobs.inbox", "jobs.receive" -> recipients.handle(a, op, in);
            case "jobs.upload" -> access.command(a, op, in, () -> files.upload(a, in));
            case "jobs.cancel", "jobs.retry", "jobs.supply", "jobs.resume" -> {
                var response = access.command(a, op, in, () -> command(a, op, in));
                yield db.transaction(() -> {
                    requireJob(a, Fields.id(in, "jobId"));
                    return response;
                });
            }
            default -> db.transaction(() -> {
                access.require(a, op.equals("jobs.answer") ? "jobs.read" : op);
                return read(a, op, in);
            });
        };
    }

    private Object read(Db03Actor a, String op, JsonNode in) {
        switch (op) {
            case "jobs.list" -> {
                Fields.shape(in);
                var result = object();
                var items = result.putArray("items");
                for (var row : db.all("job.recent", a.tenant(), a.actor(), a.space())) {
                    try {
                        requireJob(a, row.text("job_id"));
                        items.add(Db03JobEvents.summary(row));
                    } catch (Failure failure) {
                        if (failure.status != 404) throw failure;
                    }
                }
                return result;
            }
            case "jobs.export" -> {
                Fields.shape(in, "jobId");
                var last = requireJob(a, Fields.id(in, "jobId"));
                if (!"chat".equals(last.text("channel"))) throw Failure.invisible();
                var result = object().put("sessionId", last.text("session_id"));
                var items = result.putArray("items");
                long size = 0;
                for (var entry : db.all("job.history", a.tenant(), last.text("session_id"), a.actor(), a.space(), last.number("round"))) {
                    var row = requireJob(a, entry.text("job_id"));
                    if (!Db03JobEvents.TERMINAL.contains(row.text("state"))) throw conflict();
                    var turn = items.addObject().put("jobId", row.text("job_id")).put("round", row.number("round"))
                            .put("version", row.number("version")).put("state", row.text("state"))
                            .put("text", Fields.string(input(a, row.text("job_id")), "text"));
                    if ("succeeded".equals(row.text("state")))
                        turn.put("answer", Fields.string(events.answer(a, row), "text"));
                    size += Json.bytes(turn).length;
                    if (size > 8 * 1024 * 1024) throw new Failure(413, "EXPORT_LIMIT");
                }
                if (items.size() != last.number("round")) throw conflict();
                return result;
            }
            case "jobs.download" -> {
                only(in, "jobId", "fileId");
                String file = Fields.id(in, "fileId");
                var uses = db.all("job.fileUses", a.tenant(), file);
                if (in.has("jobId")) {
                    String id = Fields.id(in, "jobId");
                    requireJob(a, id);
                    if (uses.stream().noneMatch(use -> id.equals(use.text("job_id")))) throw Failure.invisible();
                } else for (var use : uses) requireJob(a, use.text("job_id"));
                return files.file(a, file, true);
            }
            case "jobs.events" -> {
                return events.page(a, requireJob(a, Fields.id(in, "jobId")), in);
            }
            case "jobs.answer" -> {
                Fields.shape(in, "jobId");
                return answer(a, Fields.id(in, "jobId"));
            }
            case "jobs.read" -> {
                Fields.shape(in, "jobId");
                String id = Fields.id(in, "jobId");
                var row = requireJob(a, id);
                var result = Db03JobEvents.summary(row);
                result.put("channel", row.text("channel"));
                var original = input(a, id);
                result.put("text", original.path("text").asText());
                if (!original.path("citationIds").isEmpty()) {
                    var citations = result.putArray("citations");
                    for (var citation : original.path("citationIds")) {
                        var source = knowledge.citation(a, citation.asText());
                        citations.addObject().put("citationId", citation.asText()).put("title", Fields.string(source, "title"));
                    }
                }
                var uses = db.all("job.files", a.tenant(), id);
                if (!uses.isEmpty()) {
                    var documents = result.putArray("files");
                    for (var file : uses) documents.add(files.file(a, file.text("file_id"), false));
                }
                if (row.text("state").equals("failed"))
                    result.put("retryable", found(db.one("job.execution", a.tenant(), id, row.text("attempt_id")))
                            .number("retryable") == 1);
                if (row.text("state").equals("succeeded")) result.set("answer", events.answer(a, row));
                if (reviewPending(row)) result.put("reviewPending", true);
                purchases.project(row, result);
                return result;
            }
            default -> throw Failure.invisible();
        }
    }

    ObjectNode upload(Db03Actor a, String name, String type, byte[] bytes) {
        return files.upload(a, name, type, bytes, null);
    }

    ObjectNode file(Db03Actor a, String id) {
        return files.file(a, id, false);
    }

    ObjectNode intakeRemaining(Db03Actor a, JsonNode route, String text, List<Row> lines, int slots) {
        var selected = resolveIntake(a, route);
        String fixed = agents.instructions(a, selected.executor().space(), selected.config()) + "\n\n" + text;
        return files.remaining(a, lines, slots, models.remainingInput(a, selected.model(), fixed)
                - Db03IntakeReport.OVERHEAD);
    }

    private Db03IntakeReport report(Db03Actor a, Row row) {
        if (!"intake".equals(row.text("channel"))) throw Failure.invisible();
        return new Db03IntakeReport(db, access, files, events, a, row);
    }

    ObjectNode intakeReport(Db03Actor a, String job, JsonNode command) {
        var row = requireJob(a, job);
        var report = report(a, row);
        if (command == null) return report.view();
        latest(row);
        var updated = report.act(command, next -> {
            rebind(a, row);
            runtime.enqueue(a, selection(a, row), next, next);
        });
        return Db03JobEvents.summary(updated);
    }

    ObjectNode answer(Db03Actor a, String job) {
        return events.answer(a, requireJob(a, job));
    }

    ObjectNode material(Db03Actor a, String jobId) {
        requireJob(a, jobId);
        var material = object().put("text", Fields.string(input(a, jobId), "text"));
        var attachments = material.putArray("files");
        for (var file : db.all("job.files", a.tenant(), jobId))
            attachments.add(files.material(a, file.text("file_id")));
        return material;
    }

    ObjectNode staffResult(Db03Actor requester, Db03Actor assignee, String id) {
        if (!requester.tenant().equals(assignee.tenant()) || !DomainInput.space(requester).equals(assignee.space()))
            throw Failure.invisible();
        access.member(requester, requester.space());
        var row = requireJob(assignee, id);
        if (!"staff".equals(row.text("channel"))) throw Failure.invisible();
        var summary = object().put("jobId", id).put("state", row.text("state")).put("revision", row.number("revision"))
                .put("updatedMs", row.number("updated_ms"));
        var answer = db.one("job.answer", assignee.tenant(), id, row.text("attempt_id"));
        if (answer != null) summary.put("answerDigest", answer.text("digest"));
        return summary;
    }

    private long epoch(Db03Actor a) {
        return a.space() == null ? 0 : access.member(a, a.space());
    }

    private void owner(Db03Actor a, Row row) {
        if (!a.actor().equals(row.text("actor")) || !Objects.equals(a.space(), row.text("space_id")))
            throw Failure.invisible();
    }

    private Selection binding(Db03Actor a, Row session) {
        return binding(a, session, false);
    }

    private Selection binding(Db03Actor a, Row session, boolean receiptOnly) {
        owner(a, session);
        if (session.number("identity_epoch") != a.identityEpoch() || session.number("membership_epoch") != epoch(a))
            throw Failure.invisible();
        String basisId = session.text("basis_id"), purpose = session.text("purpose");
        var selected = receiptOnly ? deployments.receipt(a, basisId, purpose) : deployments.current(a, basisId, purpose, true);
        var basis = selected.basis();
        if (session.number("version") != selected.version() || !selected.agent().equals(session.text("agent_id"))
                || session.number("grant_rev") != basis.number("grant_rev")
                || !session.text("payer").equals(basis.text("payer"))
                || !Db03Bindings.fields(basis).containsAll(List.of(session.text("fields").split(",")).stream()
                        .filter(field -> !field.equals("deliver")).toList()))
            throw Failure.forbidden();
        checkCollaboration(a, selected, true);
        return selected;
    }

    private void checkCollaboration(Db03Actor a, Selection selected, boolean continuing) {
        if (selected.config().path("collaborators").isEmpty()) return;
        if (!Db03Bindings.fields(selected.basis()).contains("delegate")) throw Failure.forbidden();
        agents.collaboration().validate(a, selected.agent(), selected.config(), selected.version(), continuing);
    }

    private Selection selection(Db03Actor a, Row job) {
        return binding(a, found(db.one("chat.get", a.tenant(), job.text("session_id"))));
    }

    record QualityTarget(String agentId, long version, String prompt, Db03Model.Binding model,
            String environmentId, long environmentRevision, String digest, String attemptId) {}

    // A completed job identifies a release. Its input, attachments and answer are never part of the test.
    QualityTarget quality(Db03Actor a, String jobId) {
        var row = requireJob(a, jobId);
        var selected = deployments.current(a, row.text("basis_id"), "chat", false);
        var release = selected.release();
        var config = selected.config();
        if (!"succeeded".equals(row.text("state")) || !"chat".equals(row.text("channel"))
                || !a.actor().equals(selected.executor().actor()) || !Objects.equals(a.space(), selected.executor().space())
                || !row.text("agent_id").equals(selected.agent()) || row.number("version") != selected.version()
                || !"answer".equals(config.path("execution").asText()) || !"whole".equals(config.path("delivery").asText())
                || config.has("soul") || config.has("knowledgeRevision") || !config.path("skills").isEmpty()
                || !config.path("tools").isEmpty() || !config.path("collaborators").isEmpty()) throw Failure.forbidden();
        return new QualityTarget(selected.agent(), selected.version(), Fields.string(config, "prompt"),
                selected.model(), release.text("environment_id"), release.number("environment_rev"),
                release.text("digest"), row.text("attempt_id"));
    }

    Row requireJob(Db03Actor a, String id) {
        return requireJob(a, id, false);
    }

    private Row requireJob(Db03Actor a, String id, boolean receiptOnly) {
        access.require(a, "jobs.read");
        var row = found(db.one("job.get", a.tenant(), id));
        owner(a, row);
        if (Set.of("staff", "a2a").contains(row.text("channel")) && !a.sessionId().equals(sender(row).sessionId()))
            throw Failure.invisible();
        if (row.text("tool") != null && "succeeded".equals(row.text("state"))) access.require(a, "enterprise.receipt");
        try {
            var session = found(db.one("chat.get", a.tenant(), row.text("session_id")));
            var selected = binding(a, session, receiptOnly);
            if ("intake".equals(row.text("channel"))) {
                if (manifest == null) throw Failure.invisible();
                access.require(a, "intakes.check");
                access.require(a, "jobs.upload");
                manifest.require(a, id);
            }
            if (selected.config().has("knowledgeRevision")) {
                if (knowledge == null) throw Failure.invisible();
                var subjects = found(db.one("job.subjects", a.tenant(), row.text("session_id"), row.number("round"), id));
                for (var source : db.all("kb.chatSources", a.tenant(), subjects.text("ids")))
                    knowledge.citation(a, source.text("citation_id"));
            }
        } catch (Failure failure) {
            if (failure.status >= 500) throw failure;
            throw Failure.invisible();
        }
        return row;
    }

    private ObjectNode input(Db03Actor a, String job) {
        var items = db.all("job.inputs", a.tenant(), job);
        if (items.isEmpty()) throw Failure.unavailable();
        var entry = items.getFirst();
        var original = access.content(a, "job-input", entry.text("content_id"));
        if (!Db03Access.digest(original).equals(entry.text("digest"))) throw Failure.unavailable();
        for (int i = 1; i < items.size(); i++) {
            var extra = access.content(a, "job-input", items.get(i).text("content_id"));
            if (!Db03Access.digest(extra).equals(items.get(i).text("digest"))) throw Failure.unavailable();
            original.put("text", Fields.string(original, "text") + "\n" + Fields.string(extra, "text"));
        }
        return original;
    }

    private static String purpose(String channel) {
        return switch (channel) {
            case "chat", "intake" -> "chat";
            case "staff", "delegate", "a2a" -> channel;
            default -> throw Failure.invalid();
        };
    }

    private static boolean contains(JsonNode values, String id) {
        for (var element : values) if (id.equals(element.textValue())) return true;
        return false;
    }

    ObjectNode submit(Db03Actor a, JsonNode in, String channel) {
        if (!Thread.holdsLock(db)) throw new IllegalStateException("Submission must be transactional");
        access.require(a, "jobs.submit");
        String submission = Fields.id(in, "submissionId");
        String digest = Db03Access.digest(in), t = a.tenant();
        var prior = db.one("job.original", t, a.actor(), channel, submission);
        if (prior != null) {
            requireJob(a, prior.text("job_id"), true);
            if (digest.equals(prior.text("digest"))) return access.content(a, "submission", prior.text("receipt_id"));
        }
        boolean follow = in.has("sessionId");
        if (follow) only(in, "submissionId", "sessionId", "expectedRound", "text", "fileIds", "citationIds", "tool", "needsInput", "due", "recipient");
        else only(in, "submissionId", "agentId", "version", "basisId", "selection", "text", "fileIds", "citationIds", "tool", "needsInput", "due", "recipient");
        var confirmed = in.get("selection");
        if (confirmed != null && (!"chat".equals(channel) || !confirmed.isObject() || !in.has("basisId")))
            throw Failure.invalid();
        SkillPackage.plain(text(in, "text", 32000), 32000);
        String id = Database.id(), attempt = Database.id(), purpose = purpose(channel);
        String sessionId = follow ? Fields.id(in, "sessionId") : Database.id();
        long now = System.currentTimeMillis(), round = 1;
        long due = in.has("due") ? Fields.positive(in, "due") : 0;
        if (due != 0 && (!channel.equals("chat") || due <= now || due > now + 365L * 86400000)) throw Failure.invalid();
        var fileIds = in.has("fileIds") ? ids(in, "fileIds", channel.equals("intake") ? 13 : 4) : List.<String>of();
        if (channel.equals("intake") && fileIds.size() != 13) throw Failure.invalid();
        var citations = in.has("citationIds") ? ids(in, "citationIds", 12) : List.<String>of();
        String tool = in.has("tool") ? Fields.id(in, "tool") : null;
        boolean needsInput = in.has("needsInput") && Fields.bool(in, "needsInput");
        if (needsInput && tool != null) throw Failure.invalid();
        long expectedRound = follow ? Fields.positive(in, "expectedRound") : 0;
        if (prior != null) {
            // A malformed request is not a conflicting submission. Never resolve today's route for a replay.
            if (!follow) {
                Fields.id(in, "agentId");
                if (in.has("basisId")) Fields.id(in, "basisId");
                if (in.has("version")) Fields.positive(in, "version");
            }
            throw new Failure(409, "SUBMISSION_CONFLICT");
        }
        if (in.has("recipient") && (follow || !"chat".equals(channel))) throw Failure.forbidden();
        access.require(a, "models.use");
        Selection selected;
        if (follow) {
            var session = found(db.one("chat.get", t, sessionId));
            selected = binding(a, session);
            deployments.checkFollowUp(a, session);
            if (!channel.equals(session.text("channel")) || !selected.basis().text("state").equals("active")
                    || session.number("round") != expectedRound) throw conflict();
            var previous = requireJob(a, session.text("latest_job"));
            if (!Db03JobEvents.TERMINAL.contains(previous.text("state"))) throw new Failure(409, "SESSION_BUSY");
            round = session.number("round") + 1;
            changed(db.update("chat.advance", id, t, sessionId, round - 1, a.actor()));
        } else {
            // A machine using an isolated rehearsal token may ask the server to choose a route.
            // Interactive first turns must echo the precise terms shown before submission.
            if ("chat".equals(channel) && confirmed == null && !(access.rehearsal() && a.sessionId().startsWith("w-")))
                throw new Failure(409, "ROUTE_REQUIRED");
            selected = deployments.resolve(a, in, purpose);
            if (confirmed != null && (!selected.id().equals(Fields.id(in, "basisId"))
                    || !Db03Access.digest(confirmed).equals(Db03Access.digest(selected.summary()))))
                throw new Failure(409, "ROUTE_CHANGED");
            var basis = selected.basis();
            changed(db.update("chat.create", t, sessionId, a.actor(), a.space(), channel, id, now));
            var choice = selected.choice();
            changed(db.update("chat.bind", t, sessionId, selected.id(), basis.number("grant_rev"), selected.agent(), selected.version(),
                    a.identityEpoch(), epoch(a), purpose, basis.text("payer"), basis.text("accepted_fields"),
                    selected.release().text("environment_id"), selected.release().number("environment_rev"),
                    choice == null ? null : choice.kind(), choice == null ? null : choice.revision(),
                    choice == null ? null : choice.expiresMs()));
        }
        var allowed = Db03Bindings.fields(selected.basis());
        checkCollaboration(a, selected, false);
        boolean collaborating = !selected.config().path("collaborators").isEmpty();
        if (collaborating && purpose.equals("a2a")) throw Failure.forbidden();
        if (!fileIds.isEmpty() && !allowed.contains("files")) throw Failure.forbidden();
        if (!citations.isEmpty() && (knowledge == null || !allowed.contains("knowledge")
                || !selected.config().has("knowledgeRevision"))) throw Failure.forbidden();
        if (!citations.isEmpty()) knowledge.ready(a, Fields.positive(selected.config(), "knowledgeRevision"), "search");
        if (tool != null && (!access.config().capabilities().contains("enterprise") || !allowed.contains("tools")
                || !contains(selected.config().path("tools"), tool))) throw Failure.forbidden();
        boolean review = collaborating && (tool != null || needsInput);
        if (review && "stock_lookup".equals(tool) && !allowed.contains("inventory")) {
            for (var edge : selected.config().path("collaborators"))
                if (edge.path("inventory").asBoolean(false)) throw Failure.forbidden();
        }
        boolean purchase = Db03PurchaseSteps.TOOL.equals(tool);
        if (purchase && channel.equals("staff") && (!fileIds.isEmpty() || collaborating)) throw Failure.forbidden();
        if (purchase && !Set.of("chat", "staff").contains(channel)) throw Failure.forbidden();
        String state = review || purchase ? "queued" : tool != null ? "waiting" : needsInput ? "needs_input" : "queued";
        var authority = object().put("sessionId", a.sessionId()).put("epoch", a.identityEpoch());
        changed(db.update("job.new", t, id, sessionId, a.actor(), a.space(), selected.agent(), selected.version(),
                selected.id(), attempt, state, now, now, round, channel, access.putContent(a, "job-authority", authority), tool, due));
        changed(db.update("job.attempt", t, id, attempt, 1, id, state));
        changed(db.update("job.input", t, id, 1, access.putContent(a, "job-input", in), digest));
        if (in.has("recipient")) recipients.designate(a, id, Fields.id(in, "recipient"));
        int position = 0;
        for (String file : fileIds) files.attach(a, id, file, ++position);
        if (!fileIds.isEmpty()) files.context(a, id);
        for (String citation : citations) {
            knowledge.citation(a, citation, selected.id());
            changed(db.update("kb.lineage", t, citation, "job", id, now));
        }
        events.start(t, id, due == 0 ? state : "scheduled", attempt, now);
        if (review) {
            // Store the control-only checkpoint outside chat history. The resumed answer is one turn.
            changed(db.update("job.step", t, id, "review", tool == null ? "input" : tool, "open"));
        }
        if (state.equals("queued"))
            runtime.enqueue(a, selected, id, review || purchase || channel.equals("intake") ? id : sessionId, due);
        else waitFor(t, id, tool, now);
        var receipt = Db03JobEvents.summary(found(db.one("job.get", t, id)));
        receipt.set("selection", selected.summary());
        changed(db.update("job.submit", t, a.actor(), channel, submission, digest, id, access.putContent(a, "submission", receipt)));
        return receipt;
    }

    private void waitFor(String tenant, String id, String tool, long now) {
        String step = tool == null ? "input" : "tool";
        String state = tool == null ? "needs_input" : "waiting";
        changed(db.update("job.step", tenant, id, step, step, state));
        changed(db.update("job.wait", tenant, id, step, now, state));
    }

    private Row reviewStep(Row row) {
        return db.one("job.stepInfo", row.text("tenant_id"), row.text("job_id"), "review");
    }

    private boolean reviewPending(Row row) {
        return reviewStep(row) != null && ("receipt".equals(row.text("state"))
                || agents.collaboration().pending(row.text("tenant_id"), row.text("job_id")));
    }

    private String preflight(Row row) {
        var step = reviewStep(row);
        return step != null && "open".equals(step.text("state")) ? step.text("kind") : null;
    }

    private void enqueue(Db03Actor a, Selection selected, String execution, String session) {
        runtime.enqueue(a, selected, execution, session);
    }

    void cancelInbound(Db03Actor a, String job, String request) {
        access.require(a, "jobs.cancel");
        var row = requireJob(a, job);
        if (!"a2a".equals(row.text("channel"))) throw Failure.invisible();
        if (!"cancelled".equals(row.text("state")))
            command(a, "jobs.cancel", object().put("requestId", request).put("jobId", job)
                    .put("expectedRevision", row.number("revision")));
    }

    void staffReceipt(Db03Actor a, String jobId) {
        if (!a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var row = requireJob(a, jobId);
        if (!"staff".equals(row.text("channel"))) throw Failure.invisible();
        command(a, "jobs.resume", object().put("requestId", Database.id()).put("jobId", jobId)
                .put("expectedRevision", row.number("revision")).put("receiptOnly", true));
    }

    @Override
    public ObjectNode purchaseState(Db03Actor a, String jobId) {
        var row = toolJob(a, jobId, Db03PurchaseSteps.TOOL);
        latest(row);
        var result = Db03JobEvents.summary(row);
        purchases.project(row, result);
        if ("failed".equals(row.text("state"))) result.put("retryable",
                found(db.one("job.execution", a.tenant(), jobId, row.text("attempt_id"))).number("retryable") == 1);
        return result;
    }

    ObjectNode retryStaff(Db03Actor a, String jobId, long expectedRevision, String requestId) {
        if (!a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var row = toolJob(a, jobId, Db03PurchaseSteps.TOOL);
        if (!"staff".equals(row.text("channel"))) throw Failure.invisible();
        return command(a, "jobs.retry", object().put("requestId", requestId).put("jobId", jobId)
                .put("expectedRevision", expectedRevision));
    }

    private void latest(Row row) {
        var session = found(db.one("chat.get", row.text("tenant_id"), row.text("session_id")));
        if (!row.text("job_id").equals(session.text("latest_job"))) throw conflict();
    }

    private ObjectNode command(Db03Actor a, String op, JsonNode in) {
        if (op.equals("jobs.supply")) write(in, "jobId", "text");
        else if (op.equals("jobs.resume")) write(in, "jobId", "receiptOnly");
        else write(in, "jobId");
        String id = Fields.id(in, "jobId"), t = a.tenant();
        var row = requireJob(a, id);
        latest(row);
        revision(in, row.number("revision"));
        String state = row.text("state"), attempt = row.text("attempt_id");
        var current = found(db.one("job.execution", t, id, attempt));
        String execution = current.text("execution_id");
        long now = System.currentTimeMillis();
        changed(db.update("job.command", t, id, Fields.id(in, "requestId"), op, a.actor(), row.number("revision"), now));
        if (op.equals("jobs.cancel")) {
            var step = purchases.dispatch(row);
            if (step != null && (!"waiting".equals(state) || step.text("call_id") != null)) throw conflict();
            if (state.equals("queued") || state.equals("running")) runtime.cancel(t, execution);
            else if (!state.equals("needs_input") && !state.equals("waiting")) throw conflict();
            db.update("job.endWait", now, t, id);
            if (reviewStep(row) != null) agents.collaboration().cancel(t, id);
            return Db03JobEvents.summary(events.transition(row, attempt, "cancelled", false));
        }
        if (Db03JobEvents.future(row)) throw conflict();
        if (op.equals("jobs.supply")) {
            if (!state.equals("needs_input")) throw conflict();
            var material = object().put("text", SkillPackage.plain(text(in, "text", 32000), 32000));
            changed(db.update("job.input", t, id, 2, access.putContent(a, "job-input", material), Db03Access.digest(material)));
        } else {
            if (op.equals("jobs.retry")) {
                if (!state.equals("failed") || current.number("retryable") != 1) throw conflict();
                var pending = purchases.dispatch(row);
                if (pending != null) {
                    rebind(a, row);
                    String call = purchases.retry(row, pending);
                    enterprise.purchaseRetry(a, id, call);
                    return purchaseState(a, id);
                }
            } else {
                if (!state.equals("receipt")) throw conflict();
                String receipt = receipt(a, row);
                if (in.has("receiptOnly") && Fields.bool(in, "receiptOnly")) {
                    if (reviewStep(row) != null) throw new Failure(409, "REVIEW_REQUIRED");
                    if (!db.all("job.files", t, id).isEmpty()) throw new Failure(409, "ATTACHMENTS_REQUIRED");
                    events.finish(a, row, receipt, "receipt");
                    return Db03JobEvents.summary(found(db.one("job.get", t, id)));
                }
                if (Db03PurchaseSteps.purchase(row))
                    changed(db.update("job.step", t, id, "report", "report", "open"));
            }
        }
        if (!op.equals("jobs.supply") || reviewStep(row) != null) {
            attempt = Database.id();
            execution = attempt;
            changed(db.update("job.attempt", t, id, attempt, current.number("attempt_no") + 1, execution, "queued"));
        }
        db.update("job.endWait", now, t, id);
        rebind(a, row);
        boolean planning = Db03PurchaseSteps.purchase(row) && purchases.current(row) == null;
        String scope = preflight(row) != null || planning ? id : row.text("session_id");
        enqueue(a, selection(a, row), execution, "intake".equals(row.text("channel")) ? execution : scope);
        return Db03JobEvents.summary(events.transition(row, attempt, "queued", false));
    }

    private void rebind(Db03Actor a, Row row) {
        var authority = object().put("sessionId", a.sessionId()).put("epoch", a.identityEpoch());
        changed(db.update("job.rebind", access.putContent(a, "job-authority", authority), a.tenant(),
                row.text("job_id"), a.actor(), row.number("revision")));
    }

    private String receipt(Db03Actor a, Row row) {
        var step = found(db.one("job.stepInfo", a.tenant(), row.text("job_id"), Db03PurchaseSteps.purchase(row) ? "ship" : "tool"));
        if (enterprise == null || !"succeeded".equals(step.text("state"))) throw conflict();
        return enterprise.receiptText(a, step.text("call_id"));
    }

    private Db03Actor sender(Row row) {
        var context = new Db03Actor(row.text("tenant_id"), row.text("actor"), row.text("space_id"), "", 0, false);
        var authority = access.content(context, "job-authority", row.text("authority_id"));
        return new Db03Actor(context.tenant(), context.actor(), context.space(),
                Fields.string(authority, "sessionId"), Fields.positive(authority, "epoch"), false);
    }

    private Row execution(String tenant, String id) {
        return found(db.one("job.byExecution", tenant, id));
    }

    @Override
    public String prompt(String tenant, String executionId) {
        var row = execution(tenant, executionId);
        return prompt(sender(row), row);
    }

    @Override
    public String historyPrompt(String tenant, String executionId, String prior) {
        var current = execution(tenant, executionId);
        var row = execution(tenant, prior);
        if (!current.text("session_id").equals(row.text("session_id"))
                || !current.text("channel").equals(row.text("channel"))
                || current.number("round") <= row.number("round") || !"succeeded".equals(row.text("state")))
            throw Failure.forbidden();
        // Reopen past inputs under the live turn's rights, never a previous browser login.
        var actor = sender(current);
        requireJob(actor, current.text("job_id"));
        return prompt(actor, row);
    }

    private String prompt(Db03Actor a, Row row) {
        String job = row.text("job_id");
        requireJob(a, job);
        if (row.text("channel").equals("staff")) {
            if (staffEvidence == null) throw Failure.forbidden();
            staffEvidence.require(a, job);
        }
        if (Db03JobEvents.future(row) || !Set.of("queued", "running", "succeeded").contains(row.text("state"))) throw conflict();
        var input = input(a, job);
        if ("intake".equals(row.text("channel"))) return report(a, row).prompt(Fields.string(input, "text"));
        var text = new StringBuilder(Fields.string(input, "text")).append(files.context(a, job));
        for (var citation : input.path("citationIds")) {
            if (knowledge == null) throw Failure.forbidden();
            var hit = knowledge.citation(a, citation.asText());
            text.append("\n\n").append(Fields.string(hit, "title")).append('\n')
                    .append(SkillPackage.plain(Fields.string(hit, "text"), 4096));
        }
        if (Db03PurchaseSteps.purchase(row)) {
            var step = purchases.current(row);
            if (step == null) return text.append("\n\n请核对采购、预留、发货的办理顺序。此轮只做计划。").toString();
            if (purchases.dispatch(row) != null) return text.append("\n\n核对当前办理步骤 ").append(step.text("step_id")).toString();
        }
        if (row.text("tool") != null && preflight(row) == null) text.append("\n\n").append(receipt(a, row));
        return text.toString();
    }

    @Override
    public void refresh(String tenant, String executionId) {
        var actor = db.transaction(() -> sender(execution(tenant, executionId)));
        access.refreshIfExpiring(actor);
    }

    @Override
    public void recheck(String tenant, String executionId) {
        var row = execution(tenant, executionId);
        var a = sender(row);
        requireJob(a, row.text("job_id"));
        access.require(a, "models.use");
    }

    private record Dispatch(Db03Actor actor, Selection selection, String text, String attempt, String job, String question,
            String preflight, String inventory, boolean dispatchPurchase, boolean planPurchase, boolean intake) {}

    @Override
    public String generate(String tenant, String executionId, String context) {
        var dispatch = db.transaction(() -> {
            var row = execution(tenant, executionId);
            var a = sender(row);
            access.require(a, "models.use");
            if (!row.text("state").equals("queued")) throw conflict();
            String turn = prompt(tenant, executionId);
            if (!context.equals(turn) && !context.endsWith("用户\n" + turn)) throw Failure.forbidden();
            var selected = selection(a, row);
            String instructions = agents.instructions(a, selected.executor().space(), selected.config());
            String attempt = row.text("attempt_id");
            changed(db.update("job.node", tenant, attempt, executionId, Secrets.hash(context), System.currentTimeMillis()));
            events.transition(row, attempt, "running", false);
            String job = row.text("job_id");
            String stage = preflight(row);
            String inventory = stage == null && "stock_lookup".equals(row.text("tool"))
                    && !selected.config().path("collaborators").isEmpty() ? receipt(a, row) : null;
            return new Dispatch(a, selected, instructions + "\n\n" + context, attempt, job,
                    Fields.string(input(a, job), "text"), stage, inventory, purchases.dispatch(row) != null,
                    Db03PurchaseSteps.purchase(row) && purchases.current(row) == null, "intake".equals(row.text("channel")));
        });
        if (dispatch.dispatchPurchase()) {
            enterprise.purchaseExecute(dispatch.actor(), dispatch.job(), dispatch.attempt());
            return Db03PurchaseSteps.RECORDED;
        }
        var selected = dispatch.selection();
        String comments = "";
        if (!selected.config().path("collaborators").isEmpty()) {
            try {
                comments = agents.collaboration().review(dispatch.actor(), selected, executionId,
                        dispatch.job(), dispatch.question(), dispatch.preflight(), dispatch.inventory());
            } catch (Failure failure) {
                if ("REVIEW_BLOCKED".equals(failure.code)) db.transaction(() -> {
                    var row = execution(tenant, executionId);
                    if ("running".equals(row.text("state"))) events.transition(row, dispatch.attempt(), "rejected", false);
                    return null;
                });
                throw failure;
            }
        }
        if (dispatch.preflight() != null) return comments;
        return models.generate(dispatch.actor(), "job-" + dispatch.attempt(), "chat", selected.model().forJob(dispatch.job()), dispatch.text() + comments, () -> {
            var row = execution(tenant, executionId);
            if (!"running".equals(row.text("state")) || !dispatch.attempt().equals(row.text("attempt_id"))) throw conflict();
            access.require(dispatch.actor(), "models.use");
            requireJob(dispatch.actor(), row.text("job_id"));
            prompt(tenant, executionId);
        }, !dispatch.planPurchase() && !dispatch.intake() && "stream".equals(selected.config().path("delivery").asText())
                ? part -> events.snapshot(dispatch.actor(), execution(tenant, executionId), part, "partial") : null,
                dispatch.actor());
    }

    @Override
    public void complete(String tenant, String executionId, String answer) {
        var row = execution(tenant, executionId);
        var a = sender(row);
        requireJob(a, row.text("job_id"));
        prompt(tenant, executionId);
        if (!"running".equals(row.text("state"))) throw conflict();
        var step = purchases.dispatch(row);
        if (step != null) {
            if (!Db03PurchaseSteps.RECORDED.equals(answer)) throw Failure.forbidden();
            purchases.settle(row, step);
            return;
        }
        if (preflight(row) != null) {
            if (!Db03Collaboration.SAVED.equals(answer)) throw Failure.forbidden();
            String job = row.text("job_id"), tool = row.text("tool");
            changed(db.update("job.changeStep", null, null, "saved", tenant, job, "review", 1, null));
            if (Db03PurchaseSteps.purchase(row)) {
                purchases.planComplete(row);
                return;
            }
            waitFor(tenant, job, tool, System.currentTimeMillis());
            events.transition(row, row.text("attempt_id"), tool == null ? "needs_input" : "waiting", false);
            return;
        }
        var receipt = found(db.one("model.delivery", tenant, "job-" + row.text("attempt_id")));
        if (!"done".equals(receipt.text("state"))
                || !answer.equals(access.content(a, "generation", receipt.text("response_id")).path("answer").textValue()))
            throw Failure.forbidden();
        if ("intake".equals(row.text("channel"))) {
            report(a, row).complete(answer, next -> runtime.enqueue(a, selection(a, row), next, next));
            return;
        }
        if (Db03PurchaseSteps.purchase(row) && purchases.current(row) == null) {
            changed(db.update("job.receipt", tenant, row.text("attempt_id"), Secrets.hash(answer), System.currentTimeMillis()));
            purchases.planComplete(row);
        } else events.finish(a, row, answer, selection(a, row).config().path("delivery").asText());
    }

    @Override
    public void failed(String tenant, String executionId, boolean retryable) {
        var row = execution(tenant, executionId);
        if (!Set.of("queued", "running").contains(row.text("state"))) return;
        var step = purchases.dispatch(row);
        if (step != null) {
            purchases.settle(row, step);
            return;
        }
        var attempt = row.text("attempt_id");
        var sent = db.one("model.delivery", tenant, "job-" + attempt);
        boolean unknown = sent != null && Set.of("sent", "unknown").contains(sent.text("state"));
        events.transition(row, attempt, unknown ? "unknown" : "failed", retryable && sent == null);
    }

    @Override
    public void requireTool(Db03Actor a, String jobId, String tool) {
        var row = toolJob(a, jobId, tool);
        if (Db03JobEvents.future(row)) throw conflict();
        if (Db03PurchaseSteps.purchase(row)) {
            latest(row);
            return;
        }
        if (!Set.of("waiting", "confirm", "ready", "interaction_required", "enterprise_pending",
                "unknown", "receipt", "succeeded").contains(row.text("state"))) throw conflict();
    }

    @Override
    public void requireReceipt(Db03Actor a, String jobId, String tool) {
        toolJob(a, jobId, tool);
    }

    private Row toolJob(Db03Actor a, String jobId, String tool) {
        var row = requireJob(a, jobId);
        var selected = selection(a, row);
        if (!tool.equals(row.text("tool")) || !Db03Bindings.fields(selected.basis()).contains("tools")
                || !contains(selected.config().path("tools"), tool))
            throw Failure.forbidden();
        return row;
    }

    @Override
    public void toolResult(Db03Actor a, String jobId, String call, String status, String operationId) {
        var row = found(db.one("job.get", a.tenant(), jobId));
        owner(a, row);
        if (Db03PurchaseSteps.purchase(row)) {
            purchases.result(row, call, status, operationId, () -> {
                purchaseState(a, jobId);
                rebind(a, row);
                String attempt = row.text("attempt_id");
                enqueue(a, selection(a, row), attempt, attempt);
            });
            return;
        }
        var step = found(db.one("job.stepInfo", a.tenant(), jobId, "tool"));
        if (step.text("call_id") != null && !step.text("call_id").equals(call)) throw conflict();
        if (step.text("state").equals(status) && Objects.equals(step.text("operation_id"), operationId)) return;
        if (Db03JobEvents.TERMINAL.contains(step.text("state"))) throw conflict();
        String state = switch (status) {
            case "confirmation" -> "confirm";
            case "ready", "interaction_required", "enterprise_pending", "unknown", "rejected", "failed", "cancelled" -> status;
            case "succeeded" -> "receipt";
            case "sending" -> "waiting";
            default -> throw Failure.invalid();
        };
        changed(db.update("job.changeStep", call, operationId, status, a.tenant(), jobId, "tool",
                step.number("revision"), call));
        if (row.text("state").equals("cancelled")) return;
        if (Db03JobEvents.TERMINAL.contains(state) && reviewStep(row) != null)
            agents.collaboration().cancel(a.tenant(), jobId);
        if (!row.text("state").equals(state)) events.transition(row, row.text("attempt_id"), state, false);
        if (Db03JobEvents.TERMINAL.contains(status))
            db.update("job.endWait", System.currentTimeMillis(), a.tenant(), jobId);
    }
}
