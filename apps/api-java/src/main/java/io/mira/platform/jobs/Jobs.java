package io.mira.platform.jobs;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.ids;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.agents.ToolBinding;
import io.mira.platform.assets.PlainText;
import io.mira.platform.budget.Budget;
import io.mira.platform.collaboration.Collaboration;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.enterprise.EnterpriseJobs;
import io.mira.platform.knowledge.Knowledge;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.release.AgentContent;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.DeploymentSelection;
import io.mira.platform.release.Deployments;
import io.mira.platform.runtime.RuntimeControl;
import io.mira.platform.runtime.RuntimeJobs;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.BiConsumer;

/** The original submission, local command and external delivery have different idempotency keys. */
public final class Jobs implements RuntimeJobs, EnterpriseJobs {
    private final JobsStore jobsStore;
    private static final String JOBS_SUBMIT = "jobs.submit";
    private static final String MODELS_USE = "models.use";
    private static final String JOBS_RETRY = "jobs.retry";
    private static final String JOBS_RESUME = "jobs.resume";
    private static final String JOBS_SUPPLY = "jobs.supply";
    public static final String JOBS_READ = "jobs.read";
    private static final String JOBS_ANSWER = "jobs.answer";
    private static final String JOBS_CANCEL = "jobs.cancel";
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "jobs",
                    Set.of(
                            "submit",
                            "list",
                            "read",
                            "events",
                            "answer",
                            "cancel",
                            "retry",
                            "supply",
                            "resume",
                            "upload",
                            "download",
                            "export",
                            "delivery",
                            "deliver",
                            "inbox",
                            "receive"));
    private final Database db;
    private final Access access;
    private final Deployments deployments;
    private final AgentContent assets;
    private final JobAccess jobAccess;
    private final Collaboration collaboration;
    private final RuntimeControl runtime;
    private final ModelService models;
    private final Knowledge knowledge;
    private final Enterprise enterprise;
    private final JobFiles files;
    private final JobEvents events;
    private final JobRecipients recipients;
    private final PurchaseSteps purchases;
    private BiConsumer<Actor, String> staffEvidence;

    public void staffEvidence(BiConsumer<Actor, String> check) {
        staffEvidence = check;
    }

    private Collaboration collaboration() {
        if (collaboration == null) throw Failure.forbidden();
        return collaboration;
    }

    public DeploymentSelection resolveIntake(Actor a, JsonNode input) {
        access.require(a, JOBS_SUBMIT);
        return deployments.resolve(a, input, "chat");
    }

    public Jobs(
            JobAccess jobAccess,
            AgentContent assets,
            RuntimeControl runtime,
            ModelService models,
            Enterprise enterprise,
            Collaboration collaboration) {
        this.db = jobAccess.db();
        this.jobsStore = new JobsStore(this.db);
        this.access = jobAccess.access();
        this.deployments = jobAccess.deployments();
        this.assets = assets;
        this.jobAccess = jobAccess;
        this.collaboration = collaboration;
        this.runtime = runtime;
        this.models = models;
        this.knowledge = jobAccess.knowledge();
        if (knowledge != null) knowledge.chatScope(this::requireKnowledgeRoute);
        this.enterprise = enterprise;
        files = new JobFiles(db, access);
        events = new JobEvents(db, access);
        recipients = new JobRecipients(jobAccess, events);
        purchases = new PurchaseSteps(db, events);
    }

    private void requireKnowledgeRoute(Actor a, String basisId, long revision) {
        access.require(a, JOBS_SUBMIT);
        access.require(a, MODELS_USE);
        var selected = deployments.current(a, basisId, "chat", false);
        if (!Bindings.fields(selected.basis()).contains("knowledge") || !selected.config().has("knowledgeRevision"))
            throw Failure.forbidden();
        if (Fields.positive(selected.config(), "knowledgeRevision") != revision)
            throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    private void requireSelectionTool(DeploymentSelection selected, JsonNode requested) {
        if (enterprise == null
                || !Bindings.fields(selected.basis()).contains("tools")
                || !requested.equals(
                        ToolBinding.find(selected.config(), ToolBinding.key(requested))))
            throw Failure.forbidden();
    }

    private record PendingUse(JsonNode offer, String original) {}

    // An exact replay checks its original receipt, even if the default route has changed.
    private PendingUse pendingUse(Actor a, JsonNode in) {
        access.require(a, JOBS_SUBMIT);
        var submission = Fields.id(in, "submissionId");
        var prior =
                jobsStore.read(
                        new JobsStore.JobOriginal(a.tenant(), a.actor(), "chat", submission));
        if (prior != null) {
            jobAccess.requireJob(a, prior.job_id(), true);
            if (!prior.digest().equals(Secrets.digest(in))) return null;
            var receipt = access.content(a, "submission", prior.receipt_id());
            return new PendingUse(receipt.path("selection"), prior.job_id());
        }
        access.require(a, MODELS_USE);
        var selected =
                in.has("sessionId")
                        ? jobAccess.binding(
                                a,
                                found(
                                        jobsStore.read(
                                                new JobsStore.ChatGet(
                                                        a.tenant(), Fields.id(in, "sessionId")))))
                        : deployments.resolve(a, in, "chat");
        if (in.has("tool")) {
            ToolBinding.validate(in.get("tool"));
            requireSelectionTool(selected, in.get("tool"));
        }
        return new PendingUse(selected.summary(), null);
    }

    public Object handle(Actor a, String op, JsonNode in) {
        if (enterprise != null && JOBS_SUBMIT.equals(op)) {
            var pending = db.transaction(() -> pendingUse(a, in));
            if (pending != null) {
                java.util.function.Predicate<JsonNode> allowed;
                try {
                    allowed = enterprise.checkOffers(a, List.of(pending.offer()));
                } catch (Failure failure) {
                    if (failure.status != 503 || pending.original() == null) throw failure;
                    return db.transaction(
                            () -> {
                                access.require(a, JOBS_SUBMIT);
                                return JobEvents.summary(
                                        jobAccess.requireJob(a, pending.original(), true));
                            });
                }
                if (!allowed.test(pending.offer())) throw Failure.invisible();
                return db.transaction(
                        () -> {
                            var receipt = submit(a, in, "chat");
                            if (!allowed.test(receipt.path("selection"))) throw Failure.invisible();
                            return receipt;
                        });
            }
        }
        if (enterprise != null
                && Set.of(
                                JOBS_RETRY,
                                JOBS_RESUME,
                                JOBS_SUPPLY,
                                JOBS_READ,
                                JOBS_ANSWER,
                                "jobs.export",
                                "jobs.events")
                        .contains(op)) {
            var selected =
                    db.transaction(
                            () -> {
                                access.require(a, JOBS_ANSWER.equals(op) ? JOBS_READ : op);
                                var row = requireJob(a, Fields.id(in, "jobId"));
                                return row.tool() == null
                                        ? null
                                        : binding(a, row.job_id(), row.tool());
                            });
            if (selected != null
                    && (!ToolBinding.builtin(selected)
                            || Set.of(JOBS_RETRY, JOBS_RESUME, JOBS_SUPPLY).contains(op)))
                enterprise.checkUse(a, selected);
        }
        return switch (op) {
            case JOBS_SUBMIT -> db.transaction(() -> submit(a, in, "chat"));
            case "jobs.delivery", "jobs.deliver", "jobs.inbox", "jobs.receive" -> recipients.handle(a, op, in);
            case "jobs.upload" -> access.command(a, op, in, () -> files.upload(a, in));
            case JOBS_CANCEL, JOBS_RETRY, JOBS_SUPPLY, JOBS_RESUME -> {
                var response = access.command(a, op, in, () -> command(a, op, in));
                yield db.transaction(() -> {
                    requireJob(a, Fields.id(in, "jobId"));
                    return response;
                });
            }
            default -> db.transaction(() -> {
                access.require(a, JOBS_ANSWER.equals(op) ? JOBS_READ : op);
                return read(a, op, in);
            });
        };
    }

    private Object read(Actor a, String op, JsonNode in) {
        switch (op) {
            case "jobs.list" -> {
                access.require(a, JOBS_READ);
                boolean home = in.has("view");
                only(in, home ? "view" : "sessionId");
                if (home) Fields.choice(in, "view", "home");
                String sessionId = in.has("sessionId") ? Fields.id(in, "sessionId") : null;
                var result = object();
                var items = result.putArray("items");
                var ready = new java.util.HashMap<String, ObjectNode>();
                for (var row : jobAccess.recent(a, home, sessionId)) {
                    var item = JobEvents.summary(row);
                    items.add(item);
                    if ("ready".equals(item.path("state").asText())) ready.put(row.job_id(), item);
                }
                if (enterprise != null)
                    for (var id :
                            enterprise.cancellableReads(a, List.copyOf(ready.keySet())).keySet())
                        ready.get(id).put("cancelReadyRead", true);
                return result;
            }
            case "jobs.export" -> {
                Fields.shape(in, "jobId");
                var last = requireJob(a, Fields.id(in, "jobId"));
                if (!"chat".equals(last.channel())) throw Failure.invisible();
                var result = object().put("sessionId", last.session_id());
                var items = result.putArray("items");
                long size = 0;
                for (var entry :
                        jobsStore.list(
                                new JobsStore.JobHistory(
                                        a.tenant(),
                                        last.session_id(),
                                        a.actor(),
                                        a.space(),
                                        last.round()))) {
                    var row = requireJob(a, entry.job_id());
                    if (!JobEvents.TERMINAL.contains(row.state())) throw conflict();
                    var turn =
                            items.addObject()
                                    .put("jobId", row.job_id())
                                    .put("round", row.round())
                                    .put("version", row.version())
                                    .put("state", row.state())
                                    .put("text", Fields.string(input(a, row.job_id()), "text"));
                    if ("succeeded".equals(row.state()))
                        turn.put("answer", Fields.string(events.answer(a, row), "text"));
                    size += Json.bytes(turn).length;
                    if (size > 8 * 1024 * 1024) throw new Failure(413, "EXPORT_LIMIT");
                }
                if (items.size() != last.round()) throw conflict();
                return result;
            }
            case "jobs.download" -> {
                only(in, "jobId", "fileId");
                String file = Fields.id(in, "fileId");
                var uses = jobsStore.list(new JobsStore.JobFileUses(a.tenant(), file));
                if (in.has("jobId")) {
                    String id = Fields.id(in, "jobId");
                    requireJob(a, id);
                    if (uses.stream().noneMatch(use -> id.equals(use.job_id())))
                        throw Failure.invisible();
                } else for (var use : uses) requireJob(a, use.job_id());
                return files.file(a, file, true);
            }
            case "jobs.events" -> {
                return events.page(a, requireJob(a, Fields.id(in, "jobId")), in);
            }
            case JOBS_ANSWER -> {
                Fields.shape(in, "jobId");
                return answer(a, Fields.id(in, "jobId"));
            }
            case JOBS_READ -> {
                Fields.shape(in, "jobId");
                String id = Fields.id(in, "jobId");
                var row = requireJob(a, id);
                var result = JobEvents.summary(row);
                if (row.tool() != null) {
                    var binding = binding(a, id, row.tool());
                    if (!ToolBinding.builtin(binding)) result.set("registration", binding);
                }
                if ("ready".equals(row.state())
                        && enterprise != null
                        && enterprise.cancellableReads(a, List.of(id)).containsKey(id))
                    result.put("cancelReadyRead", true);
                result.put("channel", row.channel());
                var original = input(a, id);
                result.put("text", original.path("text").asText());
                if (!original.path("citationIds").isEmpty()) {
                    var citations = result.putArray("citations");
                    for (var citation : original.path("citationIds")) {
                        var source = knowledge.citation(a, citation.asText());
                        citations.addObject().put("citationId", citation.asText()).put("title", Fields.string(source, "title"));
                    }
                }
                var uses = jobsStore.list(new JobsStore.JobFiles(a.tenant(), id));
                if (!uses.isEmpty()) {
                    var documents = result.putArray("files");
                    for (var file : uses) documents.add(files.file(a, file.file_id(), false));
                }
                if ("failed".equals(row.state()))
                    result.put(
                            "retryable",
                            found(
                                                    jobsStore.read(
                                                            new JobsStore.JobExecution(
                                                                    a.tenant(),
                                                                    id,
                                                                    row.attempt_id())))
                                            .retryable()
                                    == 1);
                if ("succeeded".equals(row.state())) result.set("answer", events.answer(a, row));
                if (reviewPending(row)) result.put("reviewPending", true);
                purchases.project(row, result);
                return result;
            }
            default -> throw Failure.invisible();
        }
    }

    public ObjectNode file(Actor a, String id) {
        return files.file(a, id, false);
    }

    public ObjectNode intakeRemaining(
            Actor a,
            JsonNode route,
            String text,
            List<Projections.IntakeLinesView> lines,
            int slots) {
        var selected = resolveIntake(a, route);
        String fixed = assets.instructions(a, selected.executor().space(), selected.config()) + "\n\n" + text;
        return files.remaining(a, lines, slots, models.remainingInput(a, selected.model(), fixed)
                - IntakeReport.OVERHEAD);
    }

    private IntakeReport report(Actor a, Projections.JobGetView row) {
        if (!"intake".equals(row.channel())) throw Failure.invisible();
        return new IntakeReport(db, access, files, events, a, row, models, jobAccess.manifest());
    }

    public ObjectNode intakeReport(Actor a, String job, JsonNode command) {
        var row = requireJob(a, job);
        var report = report(a, row);
        if (command == null) return report.view();
        latest(row);
        var updated = report.act(command, next -> {
            rebind(a, row);
            runtime.enqueue(a, jobAccess.selection(a, row), next, next);
        });
        return JobEvents.summary(updated);
    }

    public ObjectNode answer(Actor a, String job) {
        return events.answer(a, requireJob(a, job));
    }

    public ObjectNode material(Actor a, String jobId) {
        requireJob(a, jobId);
        var material = object().put("text", Fields.string(input(a, jobId), "text"));
        var attachments = material.putArray("files");
        for (var file : jobsStore.list(new JobsStore.JobFiles(a.tenant(), jobId)))
            attachments.add(files.material(a, file.file_id()));
        return material;
    }

    public ObjectNode staffResult(Actor requester, Actor assignee, String id) {
        if (!requester.tenant().equals(assignee.tenant()) || !DomainInput.space(requester).equals(assignee.space()))
            throw Failure.invisible();
        access.member(requester, requester.space());
        var row = requireJob(assignee, id);
        if (!"staff".equals(row.channel())) throw Failure.invisible();
        var summary =
                object().put("jobId", id)
                        .put("state", row.state())
                        .put("revision", row.revision())
                        .put("updatedMs", row.updated_ms());
        var answer =
                jobsStore.read(new JobsStore.JobAnswer(assignee.tenant(), id, row.attempt_id()));
        if (answer != null) summary.put("answerDigest", answer.digest());
        return summary;
    }

    public record QualityTarget(
            String agentId,
            long version,
            String prompt,
            ModelService.Binding model,
            String environmentId,
            long environmentRevision,
            String digest,
            String attemptId) {}

    // A completed job identifies a release. Its input, attachments and answer are never part of the
    // test.
    public QualityTarget quality(Actor a, String jobId) {
        var row = requireJob(a, jobId);
        var selected = deployments.current(a, row.basis_id(), "chat", false);
        var release = selected.release();
        var config = selected.config();
        if (!"succeeded".equals(row.state())
                || !"chat".equals(row.channel())
                || !a.actor().equals(selected.executor().actor())
                || !Objects.equals(a.space(), selected.executor().space())
                || !row.agent_id().equals(selected.agent())
                || row.version() != selected.version()
                || !"answer".equals(config.path("execution").asText())
                || !"whole".equals(config.path("delivery").asText())
                || config.has("soul")
                || config.has("knowledgeRevision")
                || !config.path("skills").isEmpty()
                || !config.path("tools").isEmpty()
                || !config.path("collaborators").isEmpty()) throw Failure.forbidden();
        return new QualityTarget(
                selected.agent(),
                selected.version(),
                Fields.string(config, "prompt"),
                selected.model(),
                release.environment_id(),
                release.environment_rev(),
                release.digest(),
                row.attempt_id());
    }

    public Projections.JobGetView requireJob(Actor a, String id) {
        return jobAccess.requireJob(a, id, false);
    }

    private ObjectNode input(Actor a, String job) {
        var items = jobsStore.list(new JobsStore.JobInputs(a.tenant(), job));
        if (items.isEmpty()) throw Failure.unavailable();
        var entry = items.getFirst();
        var original = access.content(a, "job-input", entry.content_id());
        if (!Secrets.digest(original).equals(entry.digest())) throw Failure.unavailable();
        for (int i = 1; i < items.size(); i++) {
            var extra = access.content(a, "job-input", items.get(i).content_id());
            if (!Secrets.digest(extra).equals(items.get(i).digest()))
                throw Failure.unavailable();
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

    public ObjectNode submit(Actor a, JsonNode in, String channel) {
        if (!Thread.holdsLock(db)) throw new IllegalStateException("Submission must be transactional");
        access.require(a, JOBS_SUBMIT);
        String submission = Fields.id(in, "submissionId");
        String digest = Secrets.digest(in);
        String t = a.tenant();
        var prior = jobsStore.read(new JobsStore.JobOriginal(t, a.actor(), channel, submission));
        if (prior != null) {
            jobAccess.requireJob(a, prior.job_id(), true);
            if (digest.equals(prior.digest()))
                return access.content(a, "submission", prior.receipt_id());
        }
        boolean follow = in.has("sessionId");
        if (follow) only(in, "submissionId", "sessionId", "expectedRound", "text", "fileIds", "citationIds", "tool", "needsInput", "due", "recipient");
        else only(in, "submissionId", "agentId", "version", "basisId", "selection", "text", "fileIds", "citationIds", "tool", "needsInput", "due", "recipient");
        var confirmed = in.get("selection");
        if (confirmed != null && (!"chat".equals(channel) || !confirmed.isObject() || !in.has("basisId")))
            throw Failure.invalid();
        PlainText.require(text(in, "text", 32000), 32000);
        String id = Database.id();
        String attempt = Database.id();
        String purpose = purpose(channel);
        String sessionId = follow ? Fields.id(in, "sessionId") : Database.id();
        long now = System.currentTimeMillis();
        long round = 1;
        long due = in.has("due") ? Fields.positive(in, "due") : 0;
        if (due != 0 && (!"chat".equals(channel) || due <= now || due > now + 365L * 86400000)) throw Failure.invalid();
        var fileIds = in.has("fileIds") ? ids(in, "fileIds", "intake".equals(channel) ? 13 : 4) : List.<String>of();
        if ("intake".equals(channel) && fileIds.size() != 13) throw Failure.invalid();
        var citations = in.has("citationIds") ? ids(in, "citationIds", 12) : List.<String>of();
        JsonNode requested = in.get("tool");
        if (requested != null) ToolBinding.validate(requested);
        String tool = requested == null ? null : ToolBinding.key(requested);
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
        access.require(a, MODELS_USE);
        DeploymentSelection selected;
        if (follow) {
            var session = found(jobsStore.read(new JobsStore.ChatGet(t, sessionId)));
            selected = jobAccess.binding(a, session);
            deployments.checkFollowUp(a, session);
            if (!channel.equals(session.channel())
                    || !"active".equals(selected.basis().state())
                    || session.round() != expectedRound) throw conflict();
            var previous = requireJob(a, session.latest_job());
            if (!JobEvents.TERMINAL.contains(previous.state()))
                throw new Failure(409, "SESSION_BUSY");
            round = session.round() + 1;
            changed(
                    jobsStore.write(
                            new JobsStore.ChatAdvance(id, t, sessionId, round - 1, a.actor())));
        } else {
            // A machine using an isolated rehearsal token may ask the server to choose a route.
            // Interactive first turns must echo the precise terms shown before submission.
            if ("chat".equals(channel) && confirmed == null && !(access.rehearsal() && a.sessionId().startsWith("w-")))
                throw new Failure(409, "ROUTE_REQUIRED");
            selected = deployments.resolve(a, in, purpose);
            if (confirmed != null && (!selected.id().equals(Fields.id(in, "basisId"))
                    || !Secrets.digest(confirmed).equals(Secrets.digest(selected.summary()))))
                throw new Failure(409, "ROUTE_CHANGED");
            var basis = selected.basis();
            changed(
                    jobsStore.write(
                            new JobsStore.ChatCreate(
                                    t, sessionId, a.actor(), a.space(), channel, id, now)));
            var choice = selected.choice();
            changed(
                    jobsStore.write(
                            new JobsStore.ChatBind(
                                    t,
                                    sessionId,
                                    selected.id(),
                                    basis.grant_rev(),
                                    selected.agent(),
                                    selected.version(),
                                    a.identityEpoch(),
                                    jobAccess.epoch(a),
                                    purpose,
                                    basis.payer(),
                                    basis.accepted_fields(),
                                    selected.release().environment_id(),
                                    selected.release().environment_rev(),
                                    choice == null ? null : choice.kind(),
                                    choice == null ? null : choice.revision(),
                                    choice == null ? null : choice.expiresMs())));
        }
        var allowed = Bindings.fields(selected.basis());
        boolean collaborating = jobAccess.checkCollaboration(a, selected, false);
        if (collaborating && "a2a".equals(purpose)) throw Failure.forbidden();
        if (!fileIds.isEmpty() && !allowed.contains("files")) throw Failure.forbidden();
        if (!citations.isEmpty() && (knowledge == null || !allowed.contains("knowledge")
                || !selected.config().has("knowledgeRevision"))) throw Failure.forbidden();
        if (!citations.isEmpty()) knowledge.ready(a, Fields.positive(selected.config(), "knowledgeRevision"), "search");
        if (tool != null) requireSelectionTool(selected, requested);
        boolean review = collaborating && (tool != null || needsInput);
        if (review && "stock_lookup".equals(tool) && !allowed.contains("inventory")) {
            for (var edge : selected.config().path("collaborators"))
                if (edge.path("inventory").asBoolean(false)) throw Failure.forbidden();
        }
        boolean purchase = PurchaseSteps.TOOL.equals(tool);
        if (purchase && "staff".equals(channel) && (!fileIds.isEmpty() || collaborating)) throw Failure.forbidden();
        if (purchase && !Set.of("chat", "staff").contains(channel)) throw Failure.forbidden();
        String state = review || purchase ? "queued" : tool != null ? "waiting" : needsInput ? "needs_input" : "queued";
        var authority = object().put("sessionId", a.sessionId()).put("epoch", a.identityEpoch());
        changed(
                jobsStore.write(
                        new JobsStore.JobNew(
                                t,
                                id,
                                sessionId,
                                a.actor(),
                                a.space(),
                                selected.agent(),
                                selected.version(),
                                selected.id(),
                                attempt,
                                state,
                                now,
                                now,
                                round,
                                channel,
                                access.putContent(a, "job-authority", authority),
                                tool,
                                due)));
        changed(jobsStore.write(new JobsStore.JobAttempt(t, id, attempt, 1, id, state)));
        changed(
                jobsStore.write(
                        new JobsStore.JobInput(
                                t, id, 1, access.putContent(a, "job-input", in), digest)));
        if (in.has("recipient")) recipients.designate(a, id, Fields.id(in, "recipient"));
        int position = 0;
        for (String file : fileIds) {
            position++;
            files.attach(a, id, file, position);
        }
        if (!fileIds.isEmpty()) files.context(a, id);
        for (String citation : citations) {
            knowledge.linkJob(a, citation, selected.id(), id, now);
        }
        events.start(t, id, due == 0 ? state : "scheduled", attempt, now);
        if (review) {
            // Store the control-only checkpoint outside chat history. The resumed answer is one
            // turn.
            changed(
                    jobsStore.write(
                            new JobsStore.JobStep(
                                    t, id, "review", tool == null ? "input" : tool, "open")));
        }
        if ("queued".equals(state))
            runtime.enqueue(a, selected, id, review || purchase || "intake".equals(channel) ? id : sessionId, due);
        else waitFor(t, id, tool, now);
        var receipt = JobEvents.summary(found(jobsStore.read(new JobsStore.JobGet(t, id))));
        receipt.set("selection", selected.summary());
        changed(
                jobsStore.write(
                        new JobsStore.JobSubmit(
                                t,
                                a.actor(),
                                channel,
                                submission,
                                digest,
                                id,
                                access.putContent(a, "submission", receipt))));
        return receipt;
    }

    private void waitFor(String tenant, String id, String tool, long now) {
        String step = tool == null ? "input" : "tool";
        String state = tool == null ? "needs_input" : "waiting";
        changed(jobsStore.write(new JobsStore.JobStep(tenant, id, step, step, state)));
        changed(jobsStore.write(new JobsStore.JobWait(tenant, id, step, now, state)));
    }

    private Projections.JobStepInfoView reviewStep(Projections.JobGetView row) {
        return jobsStore.read(new JobsStore.JobStepInfo(row.tenant_id(), row.job_id(), "review"));
    }

    private boolean reviewPending(Projections.JobGetView row) {
        return reviewStep(row) != null
                && ("receipt".equals(row.state())
                        || collaboration().pending(row.tenant_id(), row.job_id()));
    }

    private String preflight(Projections.JobGetView row) {
        var step = reviewStep(row);
        return step != null && "open".equals(step.state()) ? step.kind() : null;
    }

    private void enqueue(Actor a, DeploymentSelection selected, String execution, String session) {
        runtime.enqueue(a, selected, execution, session);
    }

    public void cancelInbound(Actor a, String job, String request) {
        access.require(a, JOBS_CANCEL);
        var row = requireJob(a, job);
        if (!"a2a".equals(row.channel())) throw Failure.invisible();
        if (!"cancelled".equals(row.state()))
            command(
                    a,
                    JOBS_CANCEL,
                    object().put("requestId", request)
                            .put("jobId", job)
                            .put("expectedRevision", row.revision()));
    }

    public void staffReceipt(Actor a, String jobId) {
        if (!a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var row = requireJob(a, jobId);
        if (!"staff".equals(row.channel())) throw Failure.invisible();
        command(
                a,
                JOBS_RESUME,
                object().put("requestId", Database.id())
                        .put("jobId", jobId)
                        .put("expectedRevision", row.revision())
                        .put("receiptOnly", true));
    }

    @Override
    public ObjectNode purchaseState(Actor a, String jobId) {
        var row = toolJob(a, jobId, PurchaseSteps.TOOL);
        latest(row);
        var result = JobEvents.summary(row);
        purchases.project(row, result);
        if ("failed".equals(row.state()))
            result.put(
                    "retryable",
                    found(
                                            jobsStore.read(
                                                    new JobsStore.JobExecution(
                                                            a.tenant(), jobId, row.attempt_id())))
                                    .retryable()
                            == 1);
        return result;
    }

    public ObjectNode retryStaff(Actor a, String jobId, long expectedRevision, String requestId) {
        if (!a.sessionId().startsWith("staff:")) throw Failure.forbidden();
        var row = toolJob(a, jobId, PurchaseSteps.TOOL);
        if (!"staff".equals(row.channel())) throw Failure.invisible();
        return command(a, JOBS_RETRY, object().put("requestId", requestId).put("jobId", jobId)
                .put("expectedRevision", expectedRevision));
    }

    private void latest(Projections.JobGetView row) {
        var session =
                found(jobsStore.read(new JobsStore.ChatGet(row.tenant_id(), row.session_id())));
        if (!row.job_id().equals(session.latest_job())) throw conflict();
    }

    private ObjectNode command(Actor a, String op, JsonNode in) {
        if (JOBS_SUPPLY.equals(op)) write(in, "jobId", "text");
        else if (JOBS_RESUME.equals(op)) write(in, "jobId", "receiptOnly");
        else write(in, "jobId");
        String id = Fields.id(in, "jobId");
        String t = a.tenant();
        var row = requireJob(a, id);
        latest(row);
        revision(in, row.revision());
        String state = row.state();
        String attempt = row.attempt_id();
        var current = found(jobsStore.read(new JobsStore.JobExecution(t, id, attempt)));
        String execution = current.execution_id();
        long now = System.currentTimeMillis();
        changed(
                jobsStore.write(
                        new JobsStore.JobCommand(
                                t,
                                id,
                                Fields.id(in, "requestId"),
                                op,
                                a.actor(),
                                row.revision(),
                                now)));
        if (JOBS_CANCEL.equals(op)) {
            var step = purchases.dispatch(row);
            if (step != null && (!"waiting".equals(state) || step.call_id() != null))
                throw conflict();
            if ("ready".equals(state)) {
                if (enterprise == null) throw conflict();
                enterprise.cancelRead(a, id);
                return JobEvents.summary(found(jobsStore.read(new JobsStore.JobGet(t, id))));
            }
            if ("queued".equals(state) || "running".equals(state)) runtime.cancel(t, execution);
            else if (!"needs_input".equals(state) && !"waiting".equals(state)) throw conflict();
            jobsStore.write(new JobsStore.JobEndWait(now, t, id));
            if (reviewStep(row) != null) collaboration().cancel(t, id);
            return JobEvents.summary(events.transition(row, attempt, "cancelled", false));
        }
        if (JobEvents.future(row)) throw conflict();
        if (JOBS_SUPPLY.equals(op)) {
            if (!"needs_input".equals(state)) throw conflict();
            var material = object().put("text", PlainText.require(text(in, "text", 32000), 32000));
            changed(
                    jobsStore.write(
                            new JobsStore.JobInput(
                                    t,
                                    id,
                                    2,
                                    access.putContent(a, "job-input", material),
                                    Secrets.digest(material))));
        } else {
            if (JOBS_RETRY.equals(op)) {
                if (!"failed".equals(state) || current.retryable() != 1) throw conflict();
                var pending = purchases.dispatch(row);
                if (pending != null) {
                    rebind(a, row);
                    String call = purchases.retry(row, pending);
                    enterprise.purchaseRetry(a, id, call);
                    return purchaseState(a, id);
                }
            } else {
                if (!"receipt".equals(state)) throw conflict();
                String receipt = receipt(a, row);
                if (in.has("receiptOnly") && Fields.bool(in, "receiptOnly")) {
                    if (reviewStep(row) != null) throw new Failure(409, "REVIEW_REQUIRED");
                    if (!jobsStore.list(new JobsStore.JobFiles(t, id)).isEmpty())
                        throw new Failure(409, "ATTACHMENTS_REQUIRED");
                    events.finish(a, row, receipt, "receipt");
                    return JobEvents.summary(found(jobsStore.read(new JobsStore.JobGet(t, id))));
                }
                if (PurchaseSteps.purchase(row))
                    changed(
                            jobsStore.write(
                                    new JobsStore.JobStep(t, id, "report", "report", "open")));
            }
        }
        if (!JOBS_SUPPLY.equals(op) || reviewStep(row) != null) {
            attempt = Database.id();
            execution = attempt;
            changed(
                    jobsStore.write(
                            new JobsStore.JobAttempt(
                                    t,
                                    id,
                                    attempt,
                                    current.attempt_no() + 1,
                                    execution,
                                    "queued")));
        }
        jobsStore.write(new JobsStore.JobEndWait(now, t, id));
        rebind(a, row);
        boolean planning = PurchaseSteps.purchase(row) && purchases.current(row) == null;
        String scope = preflight(row) != null || planning ? id : row.session_id();
        enqueue(
                a,
                jobAccess.selection(a, row),
                execution,
                "intake".equals(row.channel()) ? execution : scope);
        return JobEvents.summary(events.transition(row, attempt, "queued", false));
    }

    private void rebind(Actor a, Projections.JobGetView row) {
        var authority = object().put("sessionId", a.sessionId()).put("epoch", a.identityEpoch());
        changed(
                jobsStore.write(
                        new JobsStore.JobRebind(
                                access.putContent(a, "job-authority", authority),
                                a.tenant(),
                                row.job_id(),
                                a.actor(),
                                row.revision())));
    }

    private String receipt(Actor a, Projections.JobGetView row) {
        var step =
                found(
                        jobsStore.read(
                                new JobsStore.JobStepInfo(
                                        a.tenant(),
                                        row.job_id(),
                                        PurchaseSteps.purchase(row) ? "ship" : "tool")));
        if (enterprise == null || !"succeeded".equals(step.state())) throw conflict();
        return enterprise.receiptText(a, step.call_id());
    }

    private Projections.JobGetView execution(String tenant, String id) {
        return found(jobsStore.read(new JobsStore.JobByExecution(tenant, id)));
    }

    @Override
    public String prompt(String tenant, String executionId) {
        var row = execution(tenant, executionId);
        return prompt(jobAccess.sender(row), row);
    }

    @Override
    public String historyPrompt(String tenant, String executionId, String prior) {
        var current = execution(tenant, executionId);
        var row = execution(tenant, prior);
        if (!current.session_id().equals(row.session_id())
                || !current.channel().equals(row.channel())
                || current.round() <= row.round()
                || !"succeeded".equals(row.state())) throw Failure.forbidden();
        // Reopen past inputs under the live turn's rights, never a previous browser login.
        var actor = jobAccess.sender(current);
        requireJob(actor, current.job_id());
        return prompt(actor, row);
    }

    private String prompt(Actor a, Projections.JobGetView row) {
        String job = row.job_id();
        requireJob(a, job);
        if ("staff".equals(row.channel())) {
            if (staffEvidence == null) throw Failure.forbidden();
            staffEvidence.accept(a, job);
        }
        if (JobEvents.future(row)
                || !Set.of("queued", "running", "succeeded").contains(row.state()))
            throw conflict();
        var input = input(a, job);
        if ("intake".equals(row.channel()))
            return report(a, row).prompt(Fields.string(input, "text"));
        var text = new StringBuilder(Fields.string(input, "text")).append(files.context(a, job));
        for (var citation : input.path("citationIds")) {
            if (knowledge == null) throw Failure.forbidden();
            var hit = knowledge.citation(a, citation.asText());
            text.append("\n\n").append(Fields.string(hit, "title")).append('\n')
                    .append(PlainText.require(Fields.string(hit, "text"), 4096));
        }
        if (PurchaseSteps.purchase(row)) {
            var step = purchases.current(row);
            if (step == null) return text.append("\n\n请核对采购、预留、发货的办理顺序。此轮只做计划。").toString();
            if (purchases.dispatch(row) != null)
                return text.append("\n\n核对当前办理步骤 ").append(step.step_id()).toString();
        }
        if (row.tool() != null && preflight(row) == null)
            text.append("\n\n").append(receipt(a, row));
        return text.toString();
    }

    @Override
    public void refresh(String tenant, String executionId) {
        var actor = db.transaction(() -> jobAccess.sender(execution(tenant, executionId)));
        access.refreshIfExpiring(actor);
    }

    @Override
    public void recheck(String tenant, String executionId) {
        var row = execution(tenant, executionId);
        var a = jobAccess.sender(row);
        requireJob(a, row.job_id());
        access.require(a, MODELS_USE);
    }

    private record Dispatch(Actor actor, DeploymentSelection selection, String text, String attempt, String job, String question,
            String preflight, String inventory, boolean dispatchPurchase, boolean planPurchase, boolean intake) {}

    @Override
    public String generate(String tenant, String executionId, String context) {
        var dispatch =
                db.transaction(
                        () -> {
                            var row = execution(tenant, executionId);
                            var a = jobAccess.sender(row);
                            access.require(a, MODELS_USE);
                            if (!"queued".equals(row.state())) throw conflict();
                            String turn = prompt(tenant, executionId);
                            if (!context.equals(turn) && !context.endsWith("用户\n" + turn))
                                throw Failure.forbidden();
                            var selected = jobAccess.selection(a, row);
                            String instructions =
                                    assets.instructions(
                                            a, selected.executor().space(), selected.config());
                            String attempt = row.attempt_id();
                            changed(
                                    jobsStore.write(
                                            new JobsStore.JobNode(
                                                    tenant,
                                                    attempt,
                                                    executionId,
                                                    Secrets.hash(context),
                                                    System.currentTimeMillis())));
                            events.transition(row, attempt, "running", false);
                            String job = row.job_id();
                            String stage = preflight(row);
                            String inventory =
                                    stage == null
                                                    && "stock_lookup".equals(row.tool())
                                                    && !selected.config()
                                                            .path("collaborators")
                                                            .isEmpty()
                                            ? receipt(a, row)
                                            : null;
                            return new Dispatch(
                                    a,
                                    selected,
                                    instructions + "\n\n" + context,
                                    attempt,
                                    job,
                                    Fields.string(input(a, job), "text"),
                                    stage,
                                    inventory,
                                    purchases.dispatch(row) != null,
                                    PurchaseSteps.purchase(row) && purchases.current(row) == null,
                                    "intake".equals(row.channel()));
                        });
        if (dispatch.dispatchPurchase()) {
            enterprise.purchaseExecute(dispatch.actor(), dispatch.job(), dispatch.attempt());
            return PurchaseSteps.RECORDED;
        }
        var selected = dispatch.selection();
        String comments = "";
        if (!selected.config().path("collaborators").isEmpty()) {
            try {
                comments = collaboration().review(dispatch.actor(), selected, executionId,
                        dispatch.job(), dispatch.question(), dispatch.preflight(), dispatch.inventory());
            } catch (Failure failure) {
                if ("REVIEW_BLOCKED".equals(failure.code))
                    db.transaction(
                            () -> {
                                var row = execution(tenant, executionId);
                                if ("running".equals(row.state()))
                                    events.transition(row, dispatch.attempt(), "rejected", false);
                                return null;
                            });
                throw failure;
            }
        }
        if (dispatch.preflight() != null) return comments;
        return models.generate(
                dispatch.actor(),
                "job-" + dispatch.attempt(),
                "chat",
                selected.model().forJob(dispatch.job()),
                dispatch.text() + comments,
                () -> {
                    var row = execution(tenant, executionId);
                    if (!"running".equals(row.state())
                            || !dispatch.attempt().equals(row.attempt_id())) throw conflict();
                    access.require(dispatch.actor(), MODELS_USE);
                    requireJob(dispatch.actor(), row.job_id());
                    prompt(tenant, executionId);
                },
                !dispatch.planPurchase()
                                && !dispatch.intake()
                                && "stream".equals(selected.config().path("delivery").asText())
                        ? part ->
                                events.snapshot(
                                        dispatch.actor(),
                                        execution(tenant, executionId),
                                        part,
                                        "partial")
                        : null,
                dispatch.actor());
    }

    @Override
    public void complete(String tenant, String executionId, String answer) {
        var row = execution(tenant, executionId);
        var a = jobAccess.sender(row);
        requireJob(a, row.job_id());
        prompt(tenant, executionId);
        if (!"running".equals(row.state())) throw conflict();
        var step = purchases.dispatch(row);
        if (step != null) {
            if (!PurchaseSteps.RECORDED.equals(answer)) throw Failure.forbidden();
            purchases.settle(row, step);
            return;
        }
        if (preflight(row) != null) {
            if (!Collaboration.SAVED.equals(answer)) throw Failure.forbidden();
            String job = row.job_id();
            String tool = row.tool();
            changed(
                    jobsStore.write(
                            new JobsStore.JobChangeStep(
                                    null, null, "saved", tenant, job, "review", 1, null)));
            if (PurchaseSteps.purchase(row)) {
                purchases.planComplete(row);
                return;
            }
            waitFor(tenant, job, tool, System.currentTimeMillis());
            events.transition(
                    row, row.attempt_id(), tool == null ? "needs_input" : "waiting", false);
            return;
        }
        var receipt = found(models.delivery(tenant, "job-" + row.attempt_id()));
        if (!"done".equals(receipt.state())
                || !answer.equals(
                        access.content(a, "generation", receipt.response_id())
                                .path("answer")
                                .textValue())) throw Failure.forbidden();
        if ("intake".equals(row.channel())) {
            report(a, row).complete(answer, next -> runtime.enqueue(a, jobAccess.selection(a, row), next, next));
            return;
        }
        if (PurchaseSteps.purchase(row) && purchases.current(row) == null) {
            changed(
                    jobsStore.write(
                            new JobsStore.JobReceipt(
                                    tenant,
                                    row.attempt_id(),
                                    Secrets.hash(answer),
                                    System.currentTimeMillis())));
            purchases.planComplete(row);
        } else events.finish(a, row, answer, jobAccess.selection(a, row).config().path("delivery").asText());
    }

    @Override
    public void failed(String tenant, String executionId, boolean retryable) {
        var row = execution(tenant, executionId);
        if (!Set.of("queued", "running").contains(row.state())) return;
        var step = purchases.dispatch(row);
        if (step != null) {
            purchases.settle(row, step);
            return;
        }
        var attempt = row.attempt_id();
        var sent = models.delivery(tenant, "job-" + attempt);
        boolean unknown = sent != null && Set.of("sent", "unknown").contains(sent.state());
        events.transition(row, attempt, unknown ? "unknown" : "failed", retryable && sent == null);
    }

    @Override
    public JsonNode binding(Actor a, String jobId, String tool) {
        var row = toolJob(a, jobId, tool);
        return ToolBinding.find(jobAccess.selection(a, row).config(), tool);
    }

    @Override
    public void requireTool(Actor a, String jobId, String tool) {
        var row = toolJob(a, jobId, tool);
        if (JobEvents.future(row)) throw conflict();
        if (PurchaseSteps.purchase(row)) {
            latest(row);
            return;
        }
        if (!Set.of(
                        "waiting",
                        "confirm",
                        "ready",
                        "interaction_required",
                        "enterprise_pending",
                        "unknown",
                        "receipt",
                        "succeeded")
                .contains(row.state())) throw conflict();
    }

    @Override
    public void requireReceipt(Actor a, String jobId, String tool) {
        toolJob(a, jobId, tool);
    }

    private Projections.JobGetView toolJob(Actor a, String jobId, String tool) {
        var row = requireJob(a, jobId);
        if (!tool.equals(row.tool())) throw Failure.forbidden();
        return row;
    }

    @Override
    public void toolResult(Actor a, String jobId, String call, String status, String operationId) {
        var row = found(jobsStore.read(new JobsStore.JobGet(a.tenant(), jobId)));
        JobAccess.owner(a, row);
        if (PurchaseSteps.purchase(row)) {
            purchases.result(
                    row,
                    call,
                    status,
                    operationId,
                    () -> {
                        purchaseState(a, jobId);
                        rebind(a, row);
                        String attempt = row.attempt_id();
                        enqueue(a, jobAccess.selection(a, row), attempt, attempt);
                    });
            return;
        }
        var step = found(jobsStore.read(new JobsStore.JobStepInfo(a.tenant(), jobId, "tool")));
        if (step.call_id() != null && !step.call_id().equals(call)) throw conflict();
        if (step.state().equals(status) && Objects.equals(step.operation_id(), operationId)) return;
        if (JobEvents.TERMINAL.contains(step.state())) throw conflict();
        String state = switch (status) {
            case "confirmation" -> "confirm";
            case "ready", "interaction_required", "enterprise_pending", "unknown", "rejected", "failed", "cancelled" -> status;
            case "succeeded" -> "receipt";
            case "sending" -> "waiting";
            default -> throw Failure.invalid();
        };
        changed(
                jobsStore.write(
                        new JobsStore.JobChangeStep(
                                call,
                                operationId,
                                status,
                                a.tenant(),
                                jobId,
                                "tool",
                                step.revision(),
                                call)));
        if ("cancelled".equals(row.state())) return;
        if (JobEvents.TERMINAL.contains(state) && reviewStep(row) != null)
            collaboration().cancel(a.tenant(), jobId);
        if (!row.state().equals(state)) events.transition(row, row.attempt_id(), state, false);
        if (JobEvents.TERMINAL.contains(status))
            jobsStore.write(
                    new JobsStore.JobEndWait(System.currentTimeMillis(), a.tenant(), jobId));
    }

    @Override
    public Budget.Usage usage(String tenant, String execution) {
        return Budget.Usage.forJob(execution(tenant, execution));
    }

    public Projections.ChatGetView sessionForInbound(String tenantId, String sessionId) {
        return jobsStore.read(new JobsStore.ChatGet(tenantId, sessionId));
    }

    public void startIntake(Actor a, String job) {
        changed(
                jobsStore.write(
                        new JobsStore.JobStep(a.tenant(), job, "intake", "intake", "both")));
    }
}
