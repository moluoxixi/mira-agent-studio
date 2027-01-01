package io.mira.platform.jobs;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.DeploymentSelection;
import io.mira.platform.release.Deployments;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** A delivery is a revocable reference to the original final answer, never a copy of the conversation. */
final class JobRecipients {
    private final JobsStore jobsStore;
    private static final String JOBS_DELIVER = "jobs.deliver";
    private final Database db;
    private final Access access;
    private final Deployments deployments;
    private final JobEvents events;
    private final JobAccess jobs;

    JobRecipients(JobAccess jobs, JobEvents events) {
        this.db = jobs.db();
        this.jobsStore = new JobsStore(this.db);
        this.access = jobs.access();
        this.deployments = jobs.deployments();
        this.events = events;
        this.jobs = jobs;
    }

    Object handle(Actor a, String op, JsonNode input) {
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
                        var prior = jobsStore.read(new JobsStore.JobRecipient(a.tenant(), job));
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
                                    jobsStore.read(
                                            new JobsStore.JobReceived(
                                                    a.tenant(), a.actor(), a.space(), id)));
                    var row = available(a, item);
                    if (row == null) throw Failure.invisible();
                    return Map.of(
                            "deliveryId", id, "text", Fields.string(events.answer(a, row), "text"));
                });
    }

    void designate(Actor a, String job, String recipient) {
        access.require(a, JOBS_DELIVER);
        access.require(a, "jobs.read");
        append(a, found(jobsStore.read(new JobsStore.JobGet(a.tenant(), job))), recipient, null);
    }

    private void append(
            Actor a,
            Projections.JobGetView row,
            String recipient,
            JobsStore.JobRecipientView prior) {
        Projections.GrantMemberView member = null;
        if (recipient != null) {
            if (!shareable(a, row)) throw Failure.forbidden();
            member = recipient(a, row, recipient);
            if (member == null) throw Failure.forbidden();
            if (prior != null && recipient.equals(prior.recipient()) && matches(member, prior))
                throw conflict();
        }
        long revision = prior == null ? 1 : prior.revision() + 1;
        changed(
                jobsStore.write(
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

    private Projections.GrantMemberView recipient(
            Actor a, Projections.JobGetView row, String recipient) {
        String tenant = a.tenant();
        if (!access.eligible(tenant, recipient, "jobs.receive")
                || access.person(tenant, recipient).equals(access.person(tenant, row.actor())))
            return null;
        return deployments.eligibleMember(tenant, row.space_id(), recipient);
    }

    private boolean live(Actor a, Projections.JobGetView row, JobsStore.JobRecipientView item) {
        var member = recipient(a, row, item.recipient());
        return member != null && matches(member, item);
    }

    private static boolean matches(
            Projections.GrantMemberView member, JobsStore.JobRecipientView item) {
        return member.identity_epoch() == item.identity_epoch()
                && member.membership_epoch() == item.membership_epoch();
    }

    private Object status(Actor a, Projections.JobGetView row) {
        var prior = jobsStore.read(new JobsStore.JobRecipient(a.tenant(), row.job_id()));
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

    private Projections.JobGetView available(Actor actor, JobsStore.JobRecipientView item) {
        var row = jobsStore.read(new JobsStore.JobGet(actor.tenant(), item.job_id()));
        if (row == null
                || !actor.actor().equals(item.recipient())
                || actor.identityEpoch() != item.identity_epoch()
                || !shareable(actor, row)
                || !live(actor, row, item)) return null;
        var saved =
                jobsStore.read(
                        new JobsStore.JobAnswer(actor.tenant(), row.job_id(), row.attempt_id()));
        return saved != null && "whole".equals(saved.phase()) ? row : null;
    }

    private Object inbox(Actor a, JsonNode input) {
        Fields.only(input, "after");
        String after = input.has("after") ? Fields.id(input, "after") : "";
        var result = object();
        var items = result.putArray("items");
        for (;;) {
            var records =
                    jobsStore.list(new JobsStore.JobInbox(a.tenant(), a.actor(), a.space(), after));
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

    private boolean shareable(Actor a, Projections.JobGetView job) {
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
        var session = jobsStore.read(new JobsStore.ChatGet(tenant, job.session_id()));
        var sender = deployments.eligibleMember(tenant, space, owner);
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
                || !Bindings.fields(basis).containsAll(original)) return false;
        String id = job.job_id();
        if (!jobsStore.list(new JobsStore.JobFiles(tenant, id)).isEmpty()) return false;
        var sources = jobsStore.list(new JobsStore.JobInputs(tenant, id));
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
