package io.mira.platform.staff;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.jobs.JobEvents;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Each round has its own job, fresh authority and explicit memory selection. */
final class StaffCases {
    private final StaffStore staffStore;
    private static final String STAFF_SELECTION = "staff.selection";
    private static final String STAFF_MEMORY = "staff.memory";
    private final Database db;
    private final Access access;
    private final StaffAssignments staff;
    private final StaffInventory inventory;
    private final Jobs jobs;
    private final Enterprise enterprise;

    StaffCases(Database db, Access access, StaffAssignments staff,
            StaffInventory inventory, Jobs jobs, Enterprise enterprise) {
        this.db = db;
        this.staffStore = new StaffStore(this.db);
        this.access = access;
        this.staff = staff;
        this.inventory = inventory;
        this.jobs = jobs;
        this.enterprise = enterprise;
    }

    private static boolean memory(JsonNode in) {
        return in.has("useMemory") && Fields.bool(in, "useMemory");
    }

    private void requireSelection(Actor actor, String job) {
        requireSelection(actor, job, false);
    }

    void requireSelection(Actor actor, String job, boolean dispatch) {
        var round =
                found(
                        staffStore.read(
                                new StaffStore.StaffSelected(actor.tenant(), job, actor.space())));
        if (dispatch
                && (!"working".equals(round.state())
                        || round.due_ms() <= System.currentTimeMillis())) throw Failure.forbidden();
        var role = staff.assignment(actor, round.assignment_id());
        if (!actor.equals(staff.executor(role, false))) throw Failure.forbidden();
        var selection = access.content(actor, STAFF_SELECTION, round.memory_selection());
        var notes = Fields.list(selection, "used", 5);
        String recipient = "position".equals(role.mode()) ? role.supervisor() : role.principal_id();
        if (!notes.isEmpty() && !access.eligible(actor.tenant(), recipient, STAFF_MEMORY)) throw Failure.forbidden();
        for (var note : notes) {
            var row =
                    staffStore.read(
                            new StaffStore.StaffMemory(
                                    actor.tenant(), round.staff_id(), id(note, "memoryId")));
            if (row == null
                    || !"current".equals(row.state())
                    || row.revision() != Fields.positive(note, "revision")
                    || !Objects.equals(row.private_owner(), round.private_owner()))
                throw Failure.forbidden();
        }
    }

    Object open(Actor a, JsonNode in) {
        write(in, "staffId", "assignmentId", "text", "useMemory", "tool");
        revision(in, 0);
        var row = staff.profile(a, id(in, "staffId"));
        var role = staff.assignment(a, id(in, "assignmentId"));
        staff.authorize(a, row, role);
        var executor = staff.executor(role, true);
        ObjectNode selection = null;
        if (in.has("tool")) {
            access.require(a, "enterprise.write");
            if (!"purchase_fulfillment".equals(id(in, "tool"))
                    || !"active".equals(row.state())
                    || !staff.canPurchase(role)) throw Failure.forbidden();
            selection = object().put("tool", "purchase_fulfillment");
        }
        return create(row, role, executor, a.actor(), text(in, "text", 16000), memory(in),
                System.currentTimeMillis() + 86_400_000, selection);
    }

    ObjectNode create(
            StaffStore.StaffGetView row,
            StaffStore.StaffAssignmentView role,
            Actor executor,
            String initiator,
            String text,
            boolean memory,
            long deadline,
            ObjectNode spec) {
        String tenant = executor.tenant();
        String caseId = Database.id();
        boolean trial = "trial".equals(row.state());
        boolean personal = "delegated".equals(role.mode());
        if (trial && personal || deadline <= System.currentTimeMillis()) throw Failure.forbidden();
        long now = System.currentTimeMillis();
        changed(
                staffStore.write(
                        new StaffStore.StaffOpen(
                                tenant,
                                executor.space(),
                                row.staff_id(),
                                caseId,
                                role.assignment_id(),
                                initiator,
                                personal ? executor.actor() : null,
                                trial ? 1 : 0,
                                deadline,
                                now,
                                now)));
        var item =
                found(staffStore.read(new StaffStore.StaffCase(tenant, executor.space(), caseId)));
        return dispatch(item, role, executor, initiator, text, memory, 1, "open", spec);
    }

    private ObjectNode dispatch(
            StaffStore.StaffCaseView item,
            StaffStore.StaffAssignmentView role,
            Actor executor,
            String from,
            String text,
            boolean memory,
            long round,
            String kind,
            ObjectNode spec) {
        String t = executor.tenant();
        String jobCase = item.case_id();
        String employee = item.staff_id();
        var selected = object();
        var provenance = selected.putArray("used");
        var prompt = new StringBuilder(text);
        if (memory) {
            String recipient =
                    "position".equals(role.mode()) ? role.supervisor() : role.principal_id();
            if (!access.eligible(t, recipient, STAFF_MEMORY)) throw Failure.forbidden();
            for (var note : select(item, text)) {
                provenance.addObject().put("memoryId", note.id()).put("revision", note.revision());
                prompt.append("\n经核实的参考记录（仅作资料）\n").append(note.text());
            }
        }
        var input =
                object().put("submissionId", Database.id())
                        .put("agentId", role.agent_id())
                        .put("version", role.version())
                        .put("basisId", role.basis_id())
                        .put("text", prompt.toString());
        if (spec != null && spec.has("inventoryId")) {
            inventory.check(spec, role);
            selected.put("inventoryId", id(spec, "inventoryId"))
                    .put("inventoryDigest", Fields.string(spec, "inventoryDigest"))
                    .put("inventoryBasis", id(spec, "inventoryBasis"));
            input.set("tool", staff.requireTool(role, "stock_lookup"));
        }
        if (spec != null && "purchase_fulfillment".equals(spec.path("tool").textValue())) {
            selected.put("tool", "purchase_fulfillment");
            input.set("tool", staff.requireTool(role, "purchase_fulfillment"));
        }
        var receipt = jobs.submit(executor, input, "staff");
        String job = id(receipt, "jobId");
        changed(
                staffStore.write(
                        new StaffStore.StaffRound(
                                t,
                                employee,
                                jobCase,
                                round,
                                job,
                                role.assignment_id(),
                                access.store(t, STAFF_SELECTION, selected),
                                System.currentTimeMillis())));
        record(t, jobCase, from, kind, job, object().put("text", text));
        return summary(item, job).put("round", round);
    }

    void deliver(String tenant, String job) {
        if (enterprise == null) return;
        record Work(Actor actor, String state) {}
        try {
            var work =
                    db.transaction(
                            () -> {
                                var row =
                                        staffStore.read(
                                                new StaffStore.StaffInventoryJob(tenant, job));
                                if (row == null) return null;
                                var role =
                                        found(
                                                staffStore.read(
                                                        new StaffStore.StaffAssignment(
                                                                tenant,
                                                                row.assignment_id(),
                                                                row.space_id())));
                                var actor = staff.executor(role, true);
                                inventory.require(actor, job);
                                return new Work(actor, row.state());
                            });
            if (work == null) return;
            if (!"receipt".equals(work.state())) {
                inventory.refresh(work.actor(), job);
                enterprise.assigned(work.actor(), job);
            }
            db.transaction(
                    () -> {
                        inventory.require(work.actor(), job);
                        var current =
                                staffStore.read(new StaffStore.StaffInventoryJob(tenant, job));
                        if (current != null && "receipt".equals(current.state()))
                            jobs.staffReceipt(work.actor(), job);
                        return null;
                    });
        } catch (Failure failure) {
            // The trigger receipt stays authoritative. A state change before dispatch
            // must never cause a new job, replacement identity or second read.
            if (!failure.isServerError() && failure.status != 409)
                db.transaction(
                        () -> {
                            staffStore.write(new StaffStore.StaffInventorySuspend(tenant, job));
                            return staffStore.write(
                                    new StaffStore.StaffInventoryReview(
                                            System.currentTimeMillis(), tenant, job));
                        });
        }
    }

    private void record(String tenant, String caseId, String actor, String kind, String job, ObjectNode content) {
        changed(
                staffStore.write(
                        new StaffStore.StaffAction(
                                tenant,
                                caseId,
                                Database.id(),
                                actor,
                                kind,
                                job,
                                access.store(tenant, "staff.evidence", content),
                                System.currentTimeMillis())));
    }

    private static ObjectNode summary(StaffStore.StaffCaseView item, String job) {
        return object().put("staffId", item.staff_id())
                .put("caseId", item.case_id())
                .put("jobId", job)
                .put("state", item.state())
                .put("revision", item.revision())
                .put("trial", item.trial() == 1)
                .put("dueMs", item.due_ms());
    }

    StaffStore.StaffCaseView authorize(Actor a, String caseId) {
        var item = found(staffStore.read(new StaffStore.StaffCase(a.tenant(), a.space(), caseId)));
        var employee = staff.profile(a, item.staff_id());
        if (item.private_owner() != null) {
            if (!a.actor().equals(item.private_owner())) throw Failure.invisible();
            staff.executor(staff.assignment(a, item.assignment_id()), false);
        } else staff.requireSupervisor(a, employee);
        return item;
    }

    // The roster and inbox see the latest round's state without loading its answer or evidence.
    String projected(Actor a, StaffStore.StaffCaseView item) {
        if (!"working".equals(item.state())) return item.state();
        var round =
                found(
                        staffStore.read(
                                new StaffStore.StaffCurrentRound(a.tenant(), item.case_id())));
        var state = object().put("state", "working");
        project(a, item, round, state, false);
        return state.path("state").asText();
    }

    Object read(Actor a, JsonNode in) {
        Fields.shape(in, "caseId");
        var item = authorize(a, id(in, "caseId"));
        var rounds = staffStore.list(new StaffStore.StaffRounds(a.tenant(), item.case_id()));
        String job = rounds.getLast().job_id();
        var result = summary(item, job).put("personal", item.private_owner() != null);
        var events = result.putArray("rounds");
        for (var row : rounds)
            events.addObject()
                    .put("jobId", row.job_id())
                    .put("round", row.round())
                    .put("createdMs", row.created_ms());
        var actions = result.putArray("actions");
        for (var row : staffStore.list(new StaffStore.StaffActions(a.tenant(), item.case_id()))) {
            var action =
                    actions.addObject()
                            .put("action", row.action())
                            .put("actor", row.actor())
                            .put("jobId", row.job_id())
                            .put("createdMs", row.created_ms());
            if (Set.of("close", "verify").contains(row.action())) {
                var facts = access.content(a, "staff.evidence", row.content_id());
                action.put("evidence", Fields.string(facts, "evidence"));
            }
        }
        if ("working".equals(item.state())) project(a, item, rounds.getLast(), result, true);
        return result;
    }

    private void project(
            Actor a,
            StaffStore.StaffCaseView item,
            Projections.StaffRound round,
            ObjectNode result,
            boolean detail) {
        String job = round.job_id();
        var executor = staff.executor(staff.assignment(a, item.assignment_id()), false);
            requireSelection(executor, job);
            var report = jobs.staffResult(a, executor, job);
        var materials = access.content(executor, STAFF_SELECTION, round.memory_selection());
            if (materials.has("inventoryId") || materials.has("tool")) {
                access.require(a, "enterprise.receipt");
                access.require(a, Jobs.JOBS_READ);
            }
            if (materials.has("tool") && detail) result.set("purchase", jobs.purchaseState(executor, job));
            String state = report.path("state").asText();
            result.put("jobState", state);
            if ("succeeded".equals(state) && report.has("answerDigest")) {
                result.put("state", "review").put("answerDigest", report.path("answerDigest").asText());
                if (detail && access.permissions(a).contains(Jobs.JOBS_READ))
                    result.put("answer", Fields.string(jobs.answer(executor, job), "text"));
            } else if (JobEvents.TERMINAL.contains(state)) result.put("state", "failed");
            else if (!detail && materials.has("tool") && Set.of("waiting", "confirm", "ready",
                    "interaction_required", "enterprise_pending", "unknown", "receipt").contains(state))
                result.put("state", state);
    }

    Object purchase(Actor a, String operation, JsonNode in, boolean replay) {
        write(in, "caseId", "jobId");
        String job = id(in, "jobId");
        String caseId = id(in, "caseId");
        authorize(a, caseId);
        boolean retry = "staff.cases.retry".equals(operation);
        access.require(a, retry ? "jobs.retry" : "jobs.resume");
        access.require(a, retry ? "enterprise.write" : "enterprise.receipt");
        if (!job.equals(
                staffStore.list(new StaffStore.StaffRounds(a.tenant(), caseId)).getLast().job_id()))
            throw Failure.forbidden();
        var buyer = inventory.buyer(a, job, !replay);
        if (buyer == null) throw Failure.forbidden();
        var executor = buyer.actor();
        var state = jobs.purchaseState(executor, job);
        if (replay) return state;
        revision(in, Fields.positive(state, "revision"));
        if (retry) return jobs.retryStaff(executor, job, Fields.expected(in), id(in, "requestId"));
        jobs.staffReceipt(executor, job);
        return jobs.purchaseState(executor, job);
    }

    void verifyDelivery(Actor a, Actor assignee, StaffStore.StaffCaseView trial) {
        requireSelection(assignee, trial.verified_job());
        var report = jobs.staffResult(a, assignee, trial.verified_job());
        if (!"succeeded".equals(report.path("state").asText())
                || !trial.verified_digest().equals(report.path("answerDigest").textValue()))
            throw conflict();
    }

    Object advance(Actor a, String op, JsonNode in) {
        String caseId = id(in, "caseId");
        String t = a.tenant();
        var item = authorize(a, caseId);
        revision(in, item.revision());
        if (Set.of("closed", "cancelled").contains(item.state())) throw conflict();
        var rounds = staffStore.list(new StaffStore.StaffRounds(t, caseId));
        String job = rounds.getLast().job_id();
        long now = System.currentTimeMillis();
        if ("staff.cases.close".equals(op)) {
            write(in, "caseId", "evidence");
            if (!"human".equals(item.state())) throw conflict();
            record(t, caseId, a.actor(), "close", job, object().put("evidence", text(in, "evidence", 2000)));
            changed(
                    staffStore.write(
                            new StaffStore.StaffAdvance(
                                    "closed", now, null, null, null, t, caseId, item.revision())));
            return summary(authorize(a, caseId), job);
        }
        var role = staff.assignment(a, item.assignment_id());
        var assignee = staff.executor(role, false);
        var report = jobs.staffResult(a, assignee, job);
        var materials =
                access.content(assignee, STAFF_SELECTION, rounds.getLast().memory_selection());
        if (materials.has("inventoryId") || materials.has("tool")) {
            access.require(a, "enterprise.receipt");
            access.require(a, Jobs.JOBS_READ);
        }
        // Continuing a failed business step as a new text job would abandon its original number.
        if (materials.has("tool") && jobs.purchaseState(assignee, job).path("retryable").asBoolean()) throw conflict();
        if ("staff.cases.verify".equals(op)) {
            write(in, "staffId", "caseId", "jobId", "evidence", "reviewMs");
            access.require(a, Jobs.JOBS_READ);
            requireSelection(assignee, job);
            if (!job.equals(id(in, "jobId"))
                    || !item.staff_id().equals(id(in, "staffId"))
                    || !"succeeded".equals(report.path("state").textValue())
                    || !report.has("answerDigest")) throw conflict();
            var evidence = object().put("evidence", text(in, "evidence", 2000))
                    .put("digest", Fields.string(report, "answerDigest"));
            if (in.has("reviewMs")) {
                if (item.trial() != 0 || item.private_owner() != null) throw Failure.invalid();
                changed(
                        staffStore.write(
                                new StaffStore.StaffCostReview(
                                        Fields.expected(in, "reviewMs"),
                                        t,
                                        a.space(),
                                        item.staff_id(),
                                        caseId)));
            }
            record(t, caseId, a.actor(), "verify", job, evidence);
            changed(
                    staffStore.write(
                            new StaffStore.StaffAdvance(
                                    "closed",
                                    now,
                                    job,
                                    a.actor(),
                                    Fields.string(report, "answerDigest"),
                                    t,
                                    caseId,
                                    item.revision())));
            return summary(authorize(a, caseId), job);
        }
        write(in, "caseId", "text", "useMemory");
        if (!JobEvents.TERMINAL.contains(report.path("state").asText())
                || item.due_ms() <= now
                || "human".equals(item.state())) throw conflict();
        var executor = staff.executor(role, true);
        changed(
                staffStore.write(
                        new StaffStore.StaffAdvance(
                                "working", now, null, null, null, t, caseId, item.revision())));
        var next = authorize(a, caseId);
        return dispatch(next, role, executor, a.actor(), text(in, "text", 16000),
                memory(in), rounds.size() + 1L, op.endsWith("supply") ? "supply" : "continue", null);
    }

    private String owner(Actor a, StaffStore.StaffGetView employee, JsonNode in) {
        access.require(a, STAFF_MEMORY);
        if ("staff".equals(choice(in, "scope", "staff", "personal"))) {
            staff.requireSupervisor(a, employee);
            return null;
        }
        staff.personalGrant(a, employee);
        return a.actor();
    }

    Object memories(Actor a, JsonNode in) {
        Fields.shape(in, "staffId", "scope");
        String id = id(in, "staffId");
        String owner = owner(a, staff.profile(a, id), in);
        var result = new ArrayList<ObjectNode>();
        for (var row : staffStore.list(new StaffStore.StaffMemories(a.tenant(), id, owner))) {
            var body = access.content(a, STAFF_MEMORY, row.content_id());
            result.add(
                    body.put("memoryId", row.memory_id())
                            .put("revision", row.revision())
                            .put("pinned", row.pinned() == 1));
        }
        return Map.of("items", result);
    }

    String requireOwner(
            Actor a, StaffStore.StaffGetView profile, StaffStore.StaffMemoryView note) {
        String owner = note.private_owner();
        if (owner == null) staff.requireSupervisor(a, profile);
        else if (!owner.equals(a.actor())) throw Failure.invisible();
        else staff.personalGrant(a, profile);
        return owner;
    }

    Object edit(Actor a, String op, JsonNode in) {
        String t = a.tenant();
        String employee = id(in, "staffId");
        String memory = id(in, "memoryId");
        boolean deleting = op.endsWith("delete");
        if (deleting) write(in, "staffId", "memoryId", "evidence");
        else write(in, "staffId", "memoryId", "scope", "text", "pinned", "evidence");
        var profile = staff.profile(a, employee);
        if (!"active".equals(profile.state())) throw Failure.forbidden();
        var old = staffStore.read(new StaffStore.StaffMemory(t, employee, memory));
        String owner = deleting ? requireOwner(a, profile, found(old)) : owner(a, profile, in);
        if (old != null
                && (!Objects.equals(old.private_owner(), owner) || !"current".equals(old.state())))
            throw Failure.invisible();
        long next = revision(in, old == null ? 0 : old.revision());
        if (old != null)
            changed(
                    staffStore.write(
                            new StaffStore.StaffArchiveMemory(t, employee, memory, next - 1)));
        boolean pinned = !deleting && Fields.bool(in, "pinned");
        var details = object().put("evidence", text(in, "evidence", 2000));
        if (!deleting) {
            var active = staffStore.list(new StaffStore.StaffMemories(t, employee, owner));
            if (active.size() >= 100
                    || pinned && active.stream().filter(note -> note.pinned() == 1).count() >= 3)
                throw new Failure(409, "MEMORY_LIMIT");
            String content = text(in, "text", 1000);
            if (content.codePointCount(0, content.length()) > 500) throw Failure.invalid();
            details.put("text", content);
        }
        changed(
                staffStore.write(
                        new StaffStore.StaffSaveMemory(
                                t,
                                employee,
                                memory,
                                next,
                                owner,
                                a.actor(),
                                pinned ? 1 : 0,
                                deleting ? "deleted" : "current",
                                access.putContent(a, STAFF_MEMORY, details),
                                System.currentTimeMillis())));
        if (old != null) retireSelection(t, employee, owner, memory, next - 1);
        return Map.of("memoryId", memory, "revision", next, "deleted", deleting);
    }

    private void retireSelection(String tenant, String employee, String owner, String memory, long revision) {
        for (var item :
                staffStore.list(new StaffStore.StaffActiveSelections(tenant, employee, owner))) {
            var selection = access.load(tenant, STAFF_SELECTION, item.memory_selection());
            for (var note : Fields.list(selection, "used", 5)) {
                if (memory.equals(id(note, "memoryId")) && revision == Fields.positive(note, "revision")) {
                    changed(
                            staffStore.write(
                                    new StaffStore.StaffAdvance(
                                            "human",
                                            System.currentTimeMillis(),
                                            null,
                                            null,
                                            null,
                                            tenant,
                                            item.case_id(),
                                            item.revision())));
                    break;
                }
            }
        }
    }

    private record Note(String id, long revision, boolean pinned, String text, long relevance, long changed) {}

    private List<Note> select(StaffStore.StaffCaseView item, String question) {
        var notes = new ArrayList<Note>();
        String tenant = item.tenant_id();
        var series =
                staffStore.list(
                        new StaffStore.StaffMemories(
                                tenant, item.staff_id(), item.private_owner()));
        var points = question.codePoints().filter(Character::isLetterOrDigit).distinct().boxed()
                .collect(java.util.stream.Collectors.toSet());
        for (var row : series) {
            String text = Fields.string(access.load(tenant, STAFF_MEMORY, row.content_id()), "text");
            long matches = text.codePoints().distinct().filter(points::contains).count();
            notes.add(
                    new Note(
                            row.memory_id(),
                            row.revision(),
                            row.pinned() == 1,
                            text,
                            matches,
                            row.changed_ms()));
        }
        return notes.stream().sorted(Comparator.comparing(Note::pinned).thenComparingLong(Note::relevance)
                .thenComparingLong(Note::changed).reversed()).limit(5).toList();
    }
}
