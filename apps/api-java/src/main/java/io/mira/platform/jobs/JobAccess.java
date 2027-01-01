package io.mira.platform.jobs;

import static io.mira.platform.protocol.DomainInput.found;

import io.mira.platform.access.Access;
import io.mira.platform.agents.ToolBinding;
import io.mira.platform.collaboration.Collaboration;
import io.mira.platform.collaboration.Collaborators;
import io.mira.platform.core.Database;
import io.mira.platform.knowledge.Knowledge;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.release.Bindings;
import io.mira.platform.release.DeploymentSelection;
import io.mira.platform.release.Deployments;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Reopen the original submission against the current subject, grant and source permissions. */
public final class JobAccess implements Collaboration.ParentJobs {
    public record IntakeEvidence(String intakeId, String digest, List<Long> batches) {}

    @FunctionalInterface
    public interface Manifest {
        IntakeEvidence verify(Actor a, String job);
    }

    private final Database db;
    private final JobsStore jobsStore;
    private final Access access;
    private final Deployments deployments;
    private final Knowledge knowledge;
    private final Collaborators collaborators;
    private final Manifest manifest;

    public JobAccess(
            Database db,
            Access access,
            Deployments deployments,
            Knowledge knowledge,
            Collaborators collaborators,
            Manifest manifest) {
        this.db = db;
        jobsStore = new JobsStore(db);
        this.access = access;
        this.deployments = deployments;
        this.knowledge = knowledge;
        this.collaborators = collaborators;
        this.manifest = manifest;
    }

    Database db() {
        return db;
    }

    Access access() {
        return access;
    }

    Deployments deployments() {
        return deployments;
    }

    Knowledge knowledge() {
        return knowledge;
    }

    Manifest manifest() {
        return found(manifest);
    }

    long epoch(Actor a) {
        return a.space() == null ? 0 : access.member(a, a.space());
    }

    static void owner(Actor a, Projections.Submission row) {
        if (!a.actor().equals(row.actor()) || !Objects.equals(a.space(), row.space_id()))
            throw Failure.invisible();
    }

    DeploymentSelection binding(Actor a, Projections.ChatGetView session) {
        return binding(a, session, false);
    }

    private DeploymentSelection binding(
            Actor a, Projections.ChatGetView session, boolean receiptOnly) {
        owner(a, session);
        if (session.identity_epoch() != a.identityEpoch() || session.membership_epoch() != epoch(a))
            throw Failure.invisible();
        String basisId = session.basis_id();
        String purpose = session.purpose();
        var selected = receiptOnly ? deployments.receipt(a, basisId, purpose) : deployments.current(a, basisId, purpose, true);
        var basis = selected.basis();
        if (session.version() != selected.version()
                || !selected.agent().equals(session.agent_id())
                || session.grant_rev() != basis.grant_rev()
                || !session.payer().equals(basis.payer())
                || !Bindings.fields(basis)
                        .containsAll(
                                Arrays.stream(session.fields().split(","))
                                        .filter(field -> !"deliver".equals(field))
                                        .toList())) throw Failure.forbidden();
        checkCollaboration(a, selected, true);
        return selected;
    }

    boolean checkCollaboration(Actor a, DeploymentSelection selected, boolean continuing) {
        if (selected.config().path("collaborators").isEmpty()) return false;
        if (!Bindings.fields(selected.basis()).contains("delegate")) throw Failure.forbidden();
        collaborators.validate(a, selected.agent(), selected.config(), selected.version(), continuing);
        return true;
    }

    DeploymentSelection selection(Actor a, Projections.JobGetView job) {
        return binding(
                a, found(jobsStore.read(new JobsStore.ChatGet(a.tenant(), job.session_id()))));
    }

    Actor sender(Projections.JobGetView row) {
        var context = new Actor(row.tenant_id(), row.actor(), row.space_id(), "", 0, false);
        var authority = access.content(context, "job-authority", row.authority_id());
        return new Actor(context.tenant(), context.actor(), context.space(),
                Fields.string(authority, "sessionId"), Fields.positive(authority, "epoch"), false);
    }

    public Projections.JobGetView requireJob(Actor a, String id, boolean receiptOnly) {
        access.require(a, "jobs.read");
        var row = found(jobsStore.read(new JobsStore.JobGet(a.tenant(), id)));
        requireReader(a, row);
        return visible(a, row, receiptOnly, null);
    }

    private void requireReader(Actor a, Projections.JobGetView row) {
        owner(a, row);
        if (Set.of("staff", "a2a").contains(row.channel())
                && !a.sessionId().equals(sender(row).sessionId())) throw Failure.invisible();
        if (row.tool() != null && "succeeded".equals(row.state()))
            access.require(a, "enterprise.receipt");
    }

    List<Projections.JobGetView> recent(Actor a, boolean home, String sessionId) {
        var candidates = new ArrayList<Projections.JobGetView>();
        var completed = new ArrayList<Projections.JobGetView>();
        for (var row : jobsStore.list(new JobsStore.JobRecent(a.tenant(), a.actor(), a.space()))) {
            // A missing receipt permission rejects the whole window, even for a narrower view.
            try {
                requireReader(a, row);
            } catch (Failure failure) {
                if (failure.status != 404) throw failure;
                continue;
            }
            if (sessionId != null && !sessionId.equals(row.session_id())) continue;
            if (home && JobEvents.TERMINAL.contains(row.state())) completed.add(row);
            else candidates.add(row);
        }
        var items = visibleBatch(a, candidates, home ? 6 : 100);
        return home && items.isEmpty() ? visibleBatch(a, completed, 6) : items;
    }

    private List<Projections.JobGetView> visibleBatch(
            Actor a, List<Projections.JobGetView> rows, int limit) {
        var items = new ArrayList<Projections.JobGetView>();
        for (int start = 0; start < rows.size(); start += limit) {
            var batch = rows.subList(start, Math.min(start + limit, rows.size()));
            var ids = batch.stream().map(Projections.JobGetView::session_id).distinct().toList();
            var sessions = new HashMap<String, Projections.ChatGetView>();
            var query = new JobsStore.ChatForJobs(
                    a.tenant(), a.actor(), a.space(), new String(Json.bytes(ids), StandardCharsets.UTF_8));
            for (var session : jobsStore.list(query)) sessions.put(session.session_id(), session);
            for (var row : batch) {
                try {
                    items.add(visible(a, row, false, sessions));
                    if (items.size() == limit) return items;
                } catch (Failure failure) {
                    if (failure.status != 404) throw failure;
                }
            }
        }
        return items;
    }

    private Projections.JobGetView visible(
            Actor a,
            Projections.JobGetView row,
            boolean receiptOnly,
            Map<String, Projections.ChatGetView> sessions) {
        String id = row.job_id();
        try {
            var session =
                    found(
                            sessions == null
                                    ? jobsStore.read(
                                            new JobsStore.ChatGet(a.tenant(), row.session_id()))
                                    : sessions.get(row.session_id()));
            var selected = binding(a, session, receiptOnly);
            if (row.tool() != null
                    && (!Bindings.fields(selected.basis()).contains("tools")
                            || ToolBinding.find(selected.config(), row.tool()) == null))
                throw Failure.invisible();
            if ("intake".equals(row.channel())) {
                if (manifest == null) throw Failure.invisible();
                access.require(a, "intakes.check");
                access.require(a, "jobs.upload");
                manifest.verify(a, id);
            }
            if (selected.config().has("knowledgeRevision")) {
                if (knowledge == null) throw Failure.invisible();
                var subjects =
                        found(
                                jobsStore.read(
                                        new JobsStore.JobSubjects(
                                                a.tenant(), row.session_id(), row.round(), id)));
                for (var source : knowledge.chatSources(a.tenant(), subjects.ids()))
                    knowledge.citation(a, source.citation_id());
            }
        } catch (Failure failure) {
            if (failure.isServerError()) throw failure;
            throw Failure.invisible();
        }
        return row;
    }

    @Override
    public String requireState(Actor actor, String job) {
        return requireJob(actor, job, false).state();
    }

    @Override
    public String originalDigest(String tenant, String job) {
        return jobsStore.list(new JobsStore.JobInputs(tenant, job)).getFirst().digest();
    }
}
