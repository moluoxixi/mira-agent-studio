package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import io.mira.platform.Database.Row;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

/** A delivery is a revocable reference to the original final answer, never a copy of the conversation. */
final class Db03JobRecipients {
    private final Database db;
    private final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03JobEvents events;
    private final Db03Jobs jobs;

    Db03JobRecipients(Database db, Db03Access access, Db03Deployments deployments, Db03JobEvents events, Db03Jobs jobs) {
        this.db = db;
        this.access = access;
        this.deployments = deployments;
        this.events = events;
        this.jobs = jobs;
    }

    Object handle(Db03Actor a, String op, JsonNode input) {
        if ("jobs.deliver".equals(op)) {
            // Null explicitly withdraws a delivery. Omitting the field must never withdraw it.
            if (input.size() != 4 || !input.has("recipient")) throw Failure.invalid();
            String job = Fields.id(input, "jobId");
            String recipient = input.get("recipient").isNull() ? null : Fields.id(input, "recipient");
            long expected = DomainInput.expected(input);
            return access.command(a, op, op, input, () -> jobs.requireJob(a, job), () -> {
                var row = jobs.requireJob(a, job);
                var prior = db.one("job.recipient", a.tenant(), job);
                if (expected != (prior == null ? 0 : prior.number("revision"))) throw conflict();
                if (recipient == null && (prior == null || prior.text("recipient") == null)) throw conflict();
                append(a, row, recipient, prior);
                return Map.of("revision", expected + 1);
            });
        }
        return db.transaction(() -> {
            if ("jobs.delivery".equals(op)) {
                access.require(a, "jobs.deliver");
                Fields.shape(input, "jobId");
                return status(a, jobs.requireJob(a, Fields.id(input, "jobId")));
            }
            access.require(a, "jobs.receive");
            if ("jobs.inbox".equals(op)) return inbox(a, input);
            Fields.shape(input, "deliveryId");
            String id = Fields.id(input, "deliveryId");
            Row item = found(db.one("job.received", a.tenant(), a.actor(), a.space(), id));
            var row = available(a, item);
            if (row == null) throw Failure.invisible();
            return Map.of("deliveryId", id, "text", Fields.string(events.answer(a, row), "text"));
        });
    }

    void designate(Db03Actor a, String job, String recipient) {
        access.require(a, "jobs.deliver");
        access.require(a, "jobs.read");
        append(a, found(db.one("job.get", a.tenant(), job)), recipient, null);
    }

    private void append(Db03Actor a, Row row, String recipient, Row prior) {
        Row member = null;
        if (recipient != null) {
            if (!shareable(a, row) || (member = recipient(a, row, recipient)) == null) throw Failure.forbidden();
            if (prior != null && recipient.equals(prior.text("recipient")) && matches(member, prior)) throw conflict();
        }
        long revision = prior == null ? 1 : prior.number("revision") + 1;
        changed(db.update("job.deliver", a.tenant(), row.text("job_id"), revision, Database.id(), recipient,
                member == null ? null : member.number("identity_epoch"),
                member == null ? null : member.number("membership_epoch"), System.currentTimeMillis()));
    }

    private Row recipient(Db03Actor a, Row row, String recipient) {
        String tenant = a.tenant();
        if (!access.eligible(tenant, recipient, "jobs.receive")
                || access.person(tenant, recipient).equals(access.person(tenant, row.text("actor")))) return null;
        return db.one("grant.member", tenant, row.text("space_id"), recipient);
    }

    private boolean live(Db03Actor a, Row row, Row item) {
        var member = recipient(a, row, item.text("recipient"));
        return member != null && matches(member, item);
    }

    private static boolean matches(Row member, Row item) {
        return member.number("identity_epoch") == item.number("identity_epoch")
                && member.number("membership_epoch") == item.number("membership_epoch");
    }

    private Object status(Db03Actor a, Row row) {
        var prior = db.one("job.recipient", a.tenant(), row.text("job_id"));
        boolean allowed = shareable(a, row);
        var result = object().put("revision", prior == null ? 0 : prior.number("revision")).put("allowed", allowed);
        if (prior == null) return result.put("state", "none");
        if (prior.text("recipient") == null) return result.put("state", "revoked");
        if (!allowed || !live(a, row, prior)) return result.put("state", "blocked");
        return result.put("recipient", prior.text("recipient"))
                .put("state", "succeeded".equals(row.text("state")) ? "available" : "waiting");
    }

    private Row available(Db03Actor actor, Row item) {
        var row = db.one("job.get", actor.tenant(), item.text("job_id"));
        if (row == null || !actor.actor().equals(item.text("recipient"))
                || actor.identityEpoch() != item.number("identity_epoch")
                || !shareable(actor, row) || !live(actor, row, item)) return null;
        var saved = db.one("job.answer", actor.tenant(), row.text("job_id"), row.text("attempt_id"));
        return saved != null && "whole".equals(saved.text("phase")) ? row : null;
    }

    private Object inbox(Db03Actor a, JsonNode input) {
        DomainInput.only(input, "after");
        String after = input.has("after") ? Fields.id(input, "after") : "";
        var result = object();
        var items = result.putArray("items");
        for (;;) {
            var records = db.all("job.inbox", a.tenant(), a.actor(), a.space(), after);
            for (Row item : records) {
                after = item.text("delivery_id");
                var row = available(a, item);
                if (row == null) continue;
                if (items.size() == 50) return result.put("more", true);
                items.addObject().put("deliveryId", after).put("completedMs", row.number("updated_ms"));
            }
            if (records.size() < 100) return result.put("more", false);
        }
    }

    private boolean shareable(Db03Actor a, Row job) {
        String tenant = a.tenant(), space = a.space(), owner = job.text("actor");
        if (space == null || !space.equals(job.text("space_id")) || !"chat".equals(job.text("channel"))
                || job.number("round") != 1 || job.text("tool") != null
                || !Set.of("queued", "running", "succeeded").contains(job.text("state"))
                || !access.eligible(tenant, owner, "jobs.deliver") || !access.eligible(tenant, owner, "jobs.read"))
            return false;
        var session = db.one("chat.get", tenant, job.text("session_id"));
        var sender = db.one("grant.member", tenant, space, owner);
        if (sender == null || session == null || !owner.equals(session.text("actor"))
                || session.number("identity_epoch") != sender.number("identity_epoch")
                || session.number("membership_epoch") != sender.number("membership_epoch")
                || !job.text("basis_id").equals(session.text("basis_id"))) return false;
        Db03Deployments.Selection selected;
        try {
            selected = deployments.current(a, session.text("basis_id"), "chat", true);
        } catch (Failure denied) {
            if (denied.status >= 500) throw denied;
            return false;
        }
        var basis = selected.basis();
        var original = Arrays.asList(session.text("fields").split(","));
        if (!selected.deliverable()
                || !job.text("agent_id").equals(selected.agent()) || job.number("version") != selected.version()
                || !session.text("payer").equals(basis.text("payer"))
                || basis.number("grant_rev") != session.number("grant_rev") || basis.text("accepted_fields") == null
                || !original.containsAll(List.of("text", "deliver"))
                || !Arrays.asList(basis.text("allowed_fields").split(",")).containsAll(original)
                || !Db03Bindings.fields(basis).containsAll(original)) return false;
        String id = job.text("job_id");
        if (!db.all("job.files", tenant, id).isEmpty()) return false;
        var sources = db.all("job.inputs", tenant, id);
        if (sources.size() != 1) return false;
        // The sender checked the immutable first input when designating the recipient.
        // The recipient never opens that private content, even when listing a receipt.
        if (!owner.equals(a.actor())) return true;
        var input = access.content(a, "job-input", sources.getFirst().text("content_id"));
        return !input.path("needsInput").asBoolean() && input.path("citationIds").isEmpty()
                && input.path("fileIds").isEmpty() && !input.has("tool") && !input.has("sessionId")
                && Objects.equals(Db03Access.digest(input), sources.getFirst().text("digest"));
    }
}
