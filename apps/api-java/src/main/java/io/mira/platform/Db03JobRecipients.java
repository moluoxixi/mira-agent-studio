package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** A delivery is a revocable reference to the original final answer, never a copy of the conversation. */
final class Db03JobRecipients {
    private static final String JOBS_DELIVER = "jobs.deliver";
    private final Database db;
    private final Db03Access access;
    private final Db03Deployments deployments;
    private final Db03JobEvents events;
    private final Db03JobAccess jobs;

    Db03JobRecipients(Db03JobAccess jobs, Db03JobEvents events) {
        this.db = jobs.db();
        this.access = jobs.access();
        this.deployments = jobs.deployments();
        this.events = events;
        this.jobs = jobs;
    }

    Object handle(Db03Actor a, String op, JsonNode input) {
        if (JOBS_DELIVER.equals(op)) {
            // Null explicitly withdraws a delivery. Omitting the field must never withdraw it.
            if (input.size() != 4 || !input.has("recipient")) throw Failure.invalid();
            String job = Fields.id(input, "jobId");
            String recipient = input.get("recipient").isNull() ? null : Fields.id(input, "recipient");
            long expected = Fields.expected(input);
            return access.command(
                    a,
                    op,
                    op,
                    input,
                    () -> jobs.requireJob(a, job, false),
                    () -> {
                        var row = jobs.requireJob(a, job, false);
                        var prior = db.jobs.read(new JobsStore.JobRecipient(a.tenant(), job));
                        if (expected != (prior == null ? 0 : prior.revision())) throw conflict();
                        if (recipient == null && (prior == null || prior.recipient() == null))
                            throw conflict();
                        append(a, row, recipient, prior);
                        return Map.of("revision", expected + 1);
                    });
        }
        return db.transaction(
                () -> {
                    if ("jobs.delivery".equals(op)) {
                        access.require(a, JOBS_DELIVER);
                        Fields.shape(input, "jobId");
                        return status(a, jobs.requireJob(a, Fields.id(input, "jobId"), false));
                    }
                    access.require(a, "jobs.receive");
                    if ("jobs.inbox".equals(op)) return inbox(a, input);
                    Fields.shape(input, "deliveryId");
                    String id = Fields.id(input, "deliveryId");
                    JobsStore.JobRecipientView item =
                            found(
                                    db.jobs.read(
                                            new JobsStore.JobReceived(
                                                    a.tenant(), a.actor(), a.space(), id)));
                    var row = available(a, item);
                    if (row == null) throw Failure.invisible();
                    return Map.of(
                            "deliveryId", id, "text", Fields.string(events.answer(a, row), "text"));
                });
    }

    void designate(Db03Actor a, String job, String recipient) {
        access.require(a, JOBS_DELIVER);
        access.require(a, "jobs.read");
        append(a, found(db.jobs.read(new JobsStore.JobGet(a.tenant(), job))), recipient, null);
    }

    private void append(
            Db03Actor a,
            JobsStore.JobGetView row,
            String recipient,
            JobsStore.JobRecipientView prior) {
        ReleaseStore.GrantMemberView member = null;
        if (recipient != null) {
            if (!shareable(a, row)) throw Failure.forbidden();
            member = recipient(a, row, recipient);
            if (member == null) throw Failure.forbidden();
            if (prior != null && recipient.equals(prior.recipient()) && matches(member, prior))
                throw conflict();
        }
        long revision = prior == null ? 1 : prior.revision() + 1;
        changed(
                db.jobs.write(
                        new JobsStore.JobDeliver(
                                a.tenant(),
                                row.job_id(),
                                revision,
                                Database.id(),
                                recipient,
                                member == null ? null : member.identity_epoch(),
                                member == null ? null : member.membership_epoch(),
                                System.currentTimeMillis())));
    }

    private ReleaseStore.GrantMemberView recipient(
            Db03Actor a, JobsStore.JobGetView row, String recipient) {
        String tenant = a.tenant();
        if (!access.eligible(tenant, recipient, "jobs.receive")
                || access.person(tenant, recipient).equals(access.person(tenant, row.actor())))
            return null;
        return db.release.read(new ReleaseStore.GrantMember(tenant, row.space_id(), recipient));
    }

    private boolean live(Db03Actor a, JobsStore.JobGetView row, JobsStore.JobRecipientView item) {
        var member = recipient(a, row, item.recipient());
        return member != null && matches(member, item);
    }

    private static boolean matches(
            ReleaseStore.GrantMemberView member, JobsStore.JobRecipientView item) {
        return member.identity_epoch() == item.identity_epoch()
                && member.membership_epoch() == item.membership_epoch();
    }

    private Object status(Db03Actor a, JobsStore.JobGetView row) {
        var prior = db.jobs.read(new JobsStore.JobRecipient(a.tenant(), row.job_id()));
        boolean allowed = shareable(a, row);
        var result =
                object().put("revision", prior == null ? 0 : prior.revision())
                        .put("allowed", allowed);
        if (prior == null) return result.put("state", "none");
        if (prior.recipient() == null) return result.put("state", "revoked");
        if (!allowed || !live(a, row, prior)) return result.put("state", "blocked");
        return result.put("recipient", prior.recipient())
                .put("state", "succeeded".equals(row.state()) ? "available" : "waiting");
    }

    private JobsStore.JobGetView available(Db03Actor actor, JobsStore.JobRecipientView item) {
        var row = db.jobs.read(new JobsStore.JobGet(actor.tenant(), item.job_id()));
        if (row == null
                || !actor.actor().equals(item.recipient())
                || actor.identityEpoch() != item.identity_epoch()
                || !shareable(actor, row)
                || !live(actor, row, item)) return null;
        var saved =
                db.jobs.read(
                        new JobsStore.JobAnswer(actor.tenant(), row.job_id(), row.attempt_id()));
        return saved != null && "whole".equals(saved.phase()) ? row : null;
    }

    private Object inbox(Db03Actor a, JsonNode input) {
        Fields.only(input, "after");
        String after = input.has("after") ? Fields.id(input, "after") : "";
        var result = object();
        var items = result.putArray("items");
        for (;;) {
            var records =
                    db.jobs.list(new JobsStore.JobInbox(a.tenant(), a.actor(), a.space(), after));
            for (JobsStore.JobRecipientView item : records) {
                after = item.delivery_id();
                var row = available(a, item);
                if (row == null) continue;
                if (items.size() == 50) return result.put("more", true);
                items.addObject().put("deliveryId", after).put("completedMs", row.updated_ms());
            }
            if (records.size() < 100) return result.put("more", false);
        }
    }

    private boolean shareable(Db03Actor a, JobsStore.JobGetView job) {
        String tenant = a.tenant();
        String space = a.space();
        String owner = job.actor();
        if (space == null
                || !space.equals(job.space_id())
                || !"chat".equals(job.channel())
                || job.round() != 1
                || job.tool() != null
                || !Set.of("queued", "running", "succeeded").contains(job.state())
                || !access.eligible(tenant, owner, JOBS_DELIVER)
                || !access.eligible(tenant, owner, "jobs.read")) return false;
        var session = db.jobs.read(new JobsStore.ChatGet(tenant, job.session_id()));
        var sender = db.release.read(new ReleaseStore.GrantMember(tenant, space, owner));
        if (sender == null
                || session == null
                || !owner.equals(session.actor())
                || session.identity_epoch() != sender.identity_epoch()
                || session.membership_epoch() != sender.membership_epoch()
                || !job.basis_id().equals(session.basis_id())) return false;
        DeploymentSelection selected;
        try {
            selected = deployments.current(a, session.basis_id(), "chat", true);
        } catch (Failure denied) {
            if (denied.isServerError()) throw denied;
            return false;
        }
        var basis = selected.basis();
        var original = Arrays.asList(session.fields().split(","));
        if (!selected.deliverable()
                || !job.agent_id().equals(selected.agent())
                || job.version() != selected.version()
                || !session.payer().equals(basis.payer())
                || basis.grant_rev() != session.grant_rev()
                || basis.accepted_fields() == null
                || !original.containsAll(List.of("text", "deliver"))
                || !Arrays.asList(basis.allowed_fields().split(",")).containsAll(original)
                || !Db03Bindings.fields(basis).containsAll(original)) return false;
        String id = job.job_id();
        if (!db.jobs.list(new JobsStore.JobFiles(tenant, id)).isEmpty()) return false;
        var sources = db.jobs.list(new JobsStore.JobInputs(tenant, id));
        if (sources.size() != 1) return false;
        // The sender checked the immutable first input when designating the recipient.
        // The recipient never opens that private content, even when listing a receipt.
        if (!owner.equals(a.actor())) return true;
        var input = access.content(a, "job-input", sources.getFirst().content_id());
        return !input.path("needsInput").asBoolean()
                && input.path("citationIds").isEmpty()
                && input.path("fileIds").isEmpty()
                && !input.has("tool")
                && !input.has("sessionId")
                && Objects.equals(Secrets.digest(input), sources.getFirst().digest());
    }
}
