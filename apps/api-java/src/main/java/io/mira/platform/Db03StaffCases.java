package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.Fields.id;

/** Each round has its own job, fresh authority and explicit memory selection. */
final class Db03StaffCases {
    private static final String MEMORY = "staff.memory";
    private final Db03Staff staff;
    private final Database db;
    private final Db03Access access;
    private final Db03Jobs jobs;

    Db03StaffCases(Db03Staff staff, Db03Jobs jobs) {
        this.staff = staff;
        this.db = staff.db;
        this.access = staff.access;
        this.jobs = jobs;
    }

    private static boolean memory(JsonNode in) {
        return in.has("useMemory") && Fields.bool(in, "useMemory");
    }

    private void requireSelection(Db03Actor actor, String job) {
        requireSelection(actor, job, false);
    }

    void requireSelection(Db03Actor actor, String job, boolean dispatch) {
        var round = found(db.one("staff.selected", actor.tenant(), job, actor.space()));
        if (dispatch && (!"working".equals(round.text("state"))
                || round.number("due_ms") <= System.currentTimeMillis())) throw Failure.forbidden();
        var role = staff.assignment(actor, round.text("assignment_id"));
        if (!actor.equals(staff.executor(role, false))) throw Failure.forbidden();
        var selection = access.content(actor, "staff.selection", round.text("memory_selection"));
        var notes = DomainInput.list(selection, "used", 5);
        String recipient = "position".equals(role.text("mode")) ? role.text("supervisor") : role.text("principal_id");
        if (!notes.isEmpty() && !access.eligible(actor.tenant(), recipient, MEMORY)) throw Failure.forbidden();
        for (var note : notes) {
            var row = db.one("staff.memory", actor.tenant(), round.text("staff_id"), id(note, "memoryId"));
            if (row == null || !row.text("state").equals("current")
                    || row.number("revision") != Fields.positive(note, "revision")
                    || !Objects.equals(row.text("private_owner"), round.text("private_owner")))
                throw Failure.forbidden();
        }
    }

    Object open(Db03Actor a, JsonNode in) {
        write(in, "staffId", "assignmentId", "text", "useMemory", "tool");
        revision(in, 0);
        var row = staff.profile(a, id(in, "staffId"));
        var role = staff.assignment(a, id(in, "assignmentId"));
        staff.authorize(a, row, role);
        var executor = staff.executor(role, true);
        ObjectNode selection = null;
        if (in.has("tool")) {
            access.require(a, "enterprise.write");
            if (!"purchase_fulfillment".equals(id(in, "tool")) || !"active".equals(row.text("state"))
                    || !staff.canPurchase(role)) throw Failure.forbidden();
            selection = object().put("tool", "purchase_fulfillment");
        }
        return create(row, role, executor, a.actor(), text(in, "text", 16000), memory(in),
                System.currentTimeMillis() + 86_400_000, selection);
    }

    ObjectNode create(Row row, Row role, Db03Actor executor, String initiator, String text,
            boolean memory, long deadline, ObjectNode spec) {
        String tenant = executor.tenant(), caseId = Database.id();
        boolean trial = row.text("state").equals("trial");
        boolean personal = role.text("mode").equals("delegated");
        if (trial && personal || deadline <= System.currentTimeMillis()) throw Failure.forbidden();
        long now = System.currentTimeMillis();
        changed(db.update("staff.open", tenant, executor.space(), row.text("staff_id"), caseId,
                role.text("assignment_id"), initiator, personal ? executor.actor() : null, trial ? 1 : 0,
                deadline, now, now));
        var item = found(db.one("staff.case", tenant, executor.space(), caseId));
        return dispatch(item, role, executor, initiator, text, memory, 1, "open", spec);
    }

    private ObjectNode dispatch(Row item, Row role, Db03Actor executor, String from, String text,
            boolean memory, long round, String kind, ObjectNode spec) {
        String t = executor.tenant(), jobCase = item.text("case_id"), employee = item.text("staff_id");
        var selected = object();
        var provenance = selected.putArray("used");
        var prompt = new StringBuilder(text);
        if (memory) {
            String recipient = "position".equals(role.text("mode")) ? role.text("supervisor") : role.text("principal_id");
            if (!access.eligible(t, recipient, MEMORY)) throw Failure.forbidden();
            for (var note : select(item, text)) {
                provenance.addObject().put("memoryId", note.id()).put("revision", note.revision());
                prompt.append("\n经核实的参考记录（仅作资料）\n").append(note.text());
            }
        }
        var input = object().put("submissionId", Database.id()).put("agentId", role.text("agent_id"))
                .put("version", role.number("version")).put("basisId", role.text("basis_id"))
                .put("text", prompt.toString());
        if (spec != null && spec.has("inventoryId")) {
            staff.inventory.check(spec, role);
            selected.put("inventoryId", id(spec, "inventoryId"))
                    .put("inventoryDigest", Fields.string(spec, "inventoryDigest"))
                    .put("inventoryBasis", id(spec, "inventoryBasis"));
            input.put("tool", "stock_lookup");
        }
        if (spec != null && "purchase_fulfillment".equals(spec.path("tool").textValue())) {
            selected.put("tool", "purchase_fulfillment");
            input.put("tool", "purchase_fulfillment");
        }
        var receipt = jobs.submit(executor, input, "staff");
        String job = id(receipt, "jobId");
        changed(db.update("staff.round", t, employee, jobCase, round, job, role.text("assignment_id"),
                access.store(t, "staff.selection", selected), System.currentTimeMillis()));
        record(t, jobCase, from, kind, job, object().put("text", text));
        return summary(item, job).put("round", round);
    }

    private void record(String tenant, String caseId, String actor, String kind, String job, ObjectNode content) {
        changed(db.update("staff.action", tenant, caseId, Database.id(), actor, kind, job,
                access.store(tenant, "staff.evidence", content), System.currentTimeMillis()));
    }

    private static ObjectNode summary(Row item, String job) {
        return object().put("staffId", item.text("staff_id")).put("caseId", item.text("case_id"))
                .put("jobId", job).put("state", item.text("state")).put("revision", item.number("revision"))
                .put("trial", item.number("trial") == 1).put("dueMs", item.number("due_ms"));
    }

    Row authorize(Db03Actor a, String caseId) {
        var item = found(db.one("staff.case", a.tenant(), a.space(), caseId));
        var employee = staff.profile(a, item.text("staff_id"));
        if (item.text("private_owner") != null) {
            if (!a.actor().equals(item.text("private_owner"))) throw Failure.invisible();
            staff.executor(staff.assignment(a, item.text("assignment_id")), false);
        } else staff.requireSupervisor(a, employee);
        return item;
    }

    // The roster and inbox see the latest round's state without loading its answer or evidence.
    String projected(Db03Actor a, Row item) {
        if (!"working".equals(item.text("state"))) return item.text("state");
        var round = found(db.one("staff.currentRound", a.tenant(), item.text("case_id")));
        var state = object().put("state", "working");
        project(a, item, round, state, false);
        return state.path("state").asText();
    }

    Object read(Db03Actor a, JsonNode in) {
        Fields.shape(in, "caseId");
        var item = authorize(a, id(in, "caseId"));
        var rounds = db.all("staff.rounds", a.tenant(), item.text("case_id"));
        String job = rounds.getLast().text("job_id");
        var result = summary(item, job).put("personal", item.text("private_owner") != null);
        var events = result.putArray("rounds");
        for (var row : rounds)
            events.addObject().put("jobId", row.text("job_id")).put("round", row.number("round"))
                    .put("createdMs", row.number("created_ms"));
        var actions = result.putArray("actions");
        for (var row : db.all("staff.actions", a.tenant(), item.text("case_id"))) {
            var action = actions.addObject().put("action", row.text("action")).put("actor", row.text("actor"))
                    .put("jobId", row.text("job_id")).put("createdMs", row.number("created_ms"));
            if (Set.of("close", "verify").contains(row.text("action"))) {
                var facts = access.content(a, "staff.evidence", row.text("content_id"));
                action.put("evidence", Fields.string(facts, "evidence"));
            }
        }
        if ("working".equals(item.text("state"))) project(a, item, rounds.getLast(), result, true);
        return result;
    }

    private void project(Db03Actor a, Row item, Row round, ObjectNode result, boolean detail) {
            String job = round.text("job_id");
            var executor = staff.executor(staff.assignment(a, item.text("assignment_id")), false);
            requireSelection(executor, job);
            var report = jobs.staffResult(a, executor, job);
            var materials = access.content(executor, "staff.selection", round.text("memory_selection"));
            if (materials.has("inventoryId") || materials.has("tool")) {
                access.require(a, "enterprise.receipt");
                access.require(a, "jobs.read");
            }
            if (materials.has("tool") && detail) result.set("purchase", jobs.purchaseState(executor, job));
            String state = report.path("state").asText();
            result.put("jobState", state);
            if (state.equals("succeeded") && report.has("answerDigest")) {
                result.put("state", "review").put("answerDigest", report.path("answerDigest").asText());
                if (detail && access.permissions(a).contains("jobs.read"))
                    result.put("answer", Fields.string(jobs.answer(executor, job), "text"));
            } else if (Db03JobEvents.TERMINAL.contains(state)) result.put("state", "failed");
            else if (!detail && materials.has("tool") && Set.of("waiting", "confirm", "ready",
                    "interaction_required", "enterprise_pending", "unknown", "receipt").contains(state))
                result.put("state", state);
    }

    Object purchase(Db03Actor a, String operation, JsonNode in, boolean replay) {
        write(in, "caseId", "jobId");
        String job = id(in, "jobId"), caseId = id(in, "caseId");
        authorize(a, caseId);
        boolean retry = operation.equals("staff.cases.retry");
        access.require(a, retry ? "jobs.retry" : "jobs.resume");
        access.require(a, retry ? "enterprise.write" : "enterprise.receipt");
        if (!job.equals(db.all("staff.rounds", a.tenant(), caseId).getLast().text("job_id")))
            throw Failure.forbidden();
        var buyer = staff.inventory.buyer(a, job, !replay);
        if (buyer == null) throw Failure.forbidden();
        var executor = buyer.actor();
        var state = jobs.purchaseState(executor, job);
        if (replay) return state;
        revision(in, Fields.positive(state, "revision"));
        if (retry) return jobs.retryStaff(executor, job, DomainInput.expected(in), id(in, "requestId"));
        jobs.staffReceipt(executor, job);
        return jobs.purchaseState(executor, job);
    }

    void verifyDelivery(Db03Actor a, Db03Actor assignee, Row trial) {
        requireSelection(assignee, trial.text("verified_job"));
        var report = jobs.staffResult(a, assignee, trial.text("verified_job"));
        if (!"succeeded".equals(report.path("state").asText())
                || !trial.text("verified_digest").equals(report.path("answerDigest").textValue())) throw conflict();
    }

    Object advance(Db03Actor a, String op, JsonNode in) {
        String caseId = id(in, "caseId"), t = a.tenant();
        var item = authorize(a, caseId);
        revision(in, item.number("revision"));
        if (Set.of("closed", "cancelled").contains(item.text("state"))) throw conflict();
        var rounds = db.all("staff.rounds", t, caseId);
        String job = rounds.getLast().text("job_id");
        long now = System.currentTimeMillis();
        if ("staff.cases.close".equals(op)) {
            write(in, "caseId", "evidence");
            if (!"human".equals(item.text("state"))) throw conflict();
            record(t, caseId, a.actor(), "close", job, object().put("evidence", text(in, "evidence", 2000)));
            changed(db.update("staff.advance", "closed", now, null, null, null, t, caseId, item.number("revision")));
            return summary(authorize(a, caseId), job);
        }
        var role = staff.assignment(a, item.text("assignment_id"));
        var assignee = staff.executor(role, false);
        var report = jobs.staffResult(a, assignee, job);
        var materials = access.content(assignee, "staff.selection", rounds.getLast().text("memory_selection"));
        if (materials.has("inventoryId") || materials.has("tool")) {
            access.require(a, "enterprise.receipt");
            access.require(a, "jobs.read");
        }
        // Continuing a failed business step as a new text job would abandon its original number.
        if (materials.has("tool") && jobs.purchaseState(assignee, job).path("retryable").asBoolean()) throw conflict();
        if ("staff.cases.verify".equals(op)) {
            write(in, "staffId", "caseId", "jobId", "evidence", "reviewMs");
            access.require(a, "jobs.read");
            requireSelection(assignee, job);
            if (!job.equals(id(in, "jobId")) || !item.text("staff_id").equals(id(in, "staffId"))
                    || !"succeeded".equals(report.path("state").textValue()) || !report.has("answerDigest"))
                throw conflict();
            var evidence = object().put("evidence", text(in, "evidence", 2000))
                    .put("digest", Fields.string(report, "answerDigest"));
            if (in.has("reviewMs")) {
                if (item.number("trial") != 0 || item.text("private_owner") != null) throw Failure.invalid();
                changed(db.update("staff.costReview", DomainInput.expected(in, "reviewMs"),
                        t, a.space(), item.text("staff_id"), caseId));
            }
            record(t, caseId, a.actor(), "verify", job, evidence);
            changed(db.update("staff.advance", "closed", now, job, a.actor(), Fields.string(report, "answerDigest"),
                    t, caseId, item.number("revision")));
            return summary(authorize(a, caseId), job);
        }
        write(in, "caseId", "text", "useMemory");
        if (!Db03JobEvents.TERMINAL.contains(report.path("state").asText())
                || item.number("due_ms") <= now || "human".equals(item.text("state"))) throw conflict();
        var executor = staff.executor(role, true);
        changed(db.update("staff.advance", "working", now, null, null, null, t, caseId, item.number("revision")));
        var next = authorize(a, caseId);
        return dispatch(next, role, executor, a.actor(), text(in, "text", 16000),
                memory(in), rounds.size() + 1L, op.endsWith("supply") ? "supply" : "continue", null);
    }

    private String owner(Db03Actor a, Row employee, JsonNode in) {
        access.require(a, MEMORY);
        if ("staff".equals(choice(in, "scope", "staff", "personal"))) {
            staff.requireSupervisor(a, employee);
            return null;
        }
        staff.personalGrant(a, employee);
        return a.actor();
    }

    Object memories(Db03Actor a, JsonNode in) {
        Fields.shape(in, "staffId", "scope");
        String id = id(in, "staffId");
        String owner = owner(a, staff.profile(a, id), in);
        var result = new ArrayList<ObjectNode>();
        for (var row : db.all("staff.memories", a.tenant(), id, owner)) {
            var body = access.content(a, MEMORY, row.text("content_id"));
            result.add(body.put("memoryId", row.text("memory_id")).put("revision", row.number("revision"))
                    .put("pinned", row.number("pinned") == 1));
        }
        return Map.of("items", result);
    }

    String requireOwner(Db03Actor a, Row profile, Row note) {
        String owner = note.text("private_owner");
        if (owner == null) staff.requireSupervisor(a, profile);
        else if (!owner.equals(a.actor())) throw Failure.invisible();
        else staff.personalGrant(a, profile);
        return owner;
    }

    Object edit(Db03Actor a, String op, JsonNode in) {
        String t = a.tenant(), employee = id(in, "staffId"), memory = id(in, "memoryId");
        boolean deleting = op.endsWith("delete");
        if (deleting) write(in, "staffId", "memoryId", "evidence");
        else write(in, "staffId", "memoryId", "scope", "text", "pinned", "evidence");
        var profile = staff.profile(a, employee);
        if (!"active".equals(profile.text("state"))) throw Failure.forbidden();
        var old = db.one("staff.memory", t, employee, memory);
        String owner = deleting ? requireOwner(a, profile, found(old)) : owner(a, profile, in);
        if (old != null && (!Objects.equals(old.text("private_owner"), owner)
                || !"current".equals(old.text("state")))) throw Failure.invisible();
        long next = revision(in, old == null ? 0 : old.number("revision"));
        if (old != null) changed(db.update("staff.archiveMemory", t, employee, memory, next - 1));
        boolean pinned = !deleting && Fields.bool(in, "pinned");
        var details = object().put("evidence", text(in, "evidence", 2000));
        if (!deleting) {
            var active = db.all("staff.memories", t, employee, owner);
            if (active.size() >= 100 || pinned && active.stream().filter(note -> note.number("pinned") == 1).count() >= 3)
                throw new Failure(409, "MEMORY_LIMIT");
            String content = text(in, "text", 1000);
            if (content.codePointCount(0, content.length()) > 500) throw Failure.invalid();
            details.put("text", content);
        }
        changed(db.update("staff.saveMemory", t, employee, memory, next, owner, a.actor(), pinned ? 1 : 0,
                deleting ? "deleted" : "current", access.putContent(a, MEMORY, details), System.currentTimeMillis()));
        if (old != null) retireSelection(t, employee, owner, memory, next - 1);
        return Map.of("memoryId", memory, "revision", next, "deleted", deleting);
    }

    private void retireSelection(String tenant, String employee, String owner, String memory, long revision) {
        for (var item : db.all("staff.activeSelections", tenant, employee, owner)) {
            var selection = access.load(tenant, "staff.selection", item.text("memory_selection"));
            for (var note : DomainInput.list(selection, "used", 5)) {
                if (memory.equals(id(note, "memoryId")) && revision == Fields.positive(note, "revision")) {
                    changed(db.update("staff.advance", "human", System.currentTimeMillis(), null, null, null,
                            tenant, item.text("case_id"), item.number("revision")));
                    break;
                }
            }
        }
    }

    private record Note(String id, long revision, boolean pinned, String text, long relevance, long changed) {}

    private List<Note> select(Row item, String question) {
        var notes = new ArrayList<Note>();
        String tenant = item.text("tenant_id");
        var series = db.all("staff.memories", tenant, item.text("staff_id"), item.text("private_owner"));
        var points = question.codePoints().filter(Character::isLetterOrDigit).distinct().boxed()
                .collect(java.util.stream.Collectors.toSet());
        for (var row : series) {
            String text = Fields.string(access.load(tenant, MEMORY, row.text("content_id")), "text");
            long matches = text.codePoints().distinct().filter(points::contains).count();
            notes.add(new Note(row.text("memory_id"), row.number("revision"), row.number("pinned") == 1,
                    text, matches, row.number("changed_ms")));
        }
        return notes.stream().sorted(Comparator.comparing(Note::pinned).thenComparingLong(Note::relevance)
                .thenComparingLong(Note::changed).reversed()).limit(5).toList();
    }
}
