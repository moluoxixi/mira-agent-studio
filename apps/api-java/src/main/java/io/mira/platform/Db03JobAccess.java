package io.mira.platform;

import static io.mira.platform.DomainInput.found;

import io.mira.platform.agents.ToolBinding;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.BiConsumer;

/** Reopen the original submission against the current subject, grant and source permissions. */
record Db03JobAccess(
        Database db,
        Db03Access access,
        Db03Deployments deployments,
        Db03Knowledge knowledge,
        Db03Collaborators collaborators,
        BiConsumer<Db03Actor, String> manifest) {
    long epoch(Db03Actor a) {
        return a.space() == null ? 0 : access.member(a, a.space());
    }

    static void owner(Db03Actor a, Projections.Submission row) {
        if (!a.actor().equals(row.actor()) || !Objects.equals(a.space(), row.space_id()))
            throw Failure.invisible();
    }

    DeploymentSelection binding(Db03Actor a, JobsStore.ChatGetView session) {
        return binding(a, session, false);
    }

    private DeploymentSelection binding(Db03Actor a, JobsStore.ChatGetView session, boolean receiptOnly) {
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
                || !Db03Bindings.fields(basis)
                        .containsAll(
                                Arrays.stream(session.fields().split(","))
                                        .filter(field -> !"deliver".equals(field))
                                        .toList())) throw Failure.forbidden();
        checkCollaboration(a, selected, true);
        return selected;
    }

    boolean checkCollaboration(Db03Actor a, DeploymentSelection selected, boolean continuing) {
        if (selected.config().path("collaborators").isEmpty()) return false;
        if (!Db03Bindings.fields(selected.basis()).contains("delegate")) throw Failure.forbidden();
        collaborators.validate(a, selected.agent(), selected.config(), selected.version(), continuing);
        return true;
    }

    DeploymentSelection selection(Db03Actor a, JobsStore.JobGetView job) {
        return binding(a, found(db.jobs.read(new JobsStore.ChatGet(a.tenant(), job.session_id()))));
    }

    Db03Actor sender(JobsStore.JobGetView row) {
        var context = new Db03Actor(row.tenant_id(), row.actor(), row.space_id(), "", 0, false);
        var authority = access.content(context, "job-authority", row.authority_id());
        return new Db03Actor(context.tenant(), context.actor(), context.space(),
                Fields.string(authority, "sessionId"), Fields.positive(authority, "epoch"), false);
    }

    JobsStore.JobGetView requireJob(Db03Actor a, String id, boolean receiptOnly) {
        access.require(a, "jobs.read");
        var row = found(db.jobs.read(new JobsStore.JobGet(a.tenant(), id)));
        requireReader(a, row);
        return visible(a, row, receiptOnly, null);
    }

    private void requireReader(Db03Actor a, JobsStore.JobGetView row) {
        owner(a, row);
        if (Set.of("staff", "a2a").contains(row.channel())
                && !a.sessionId().equals(sender(row).sessionId())) throw Failure.invisible();
        if (row.tool() != null && "succeeded".equals(row.state()))
            access.require(a, "enterprise.receipt");
    }

    List<JobsStore.JobGetView> recent(Db03Actor a, boolean home, String sessionId) {
        var candidates = new ArrayList<JobsStore.JobGetView>();
        var completed = new ArrayList<JobsStore.JobGetView>();
        for (var row : db.jobs.list(new JobsStore.JobRecent(a.tenant(), a.actor(), a.space()))) {
            // A missing receipt permission rejects the whole window, even for a narrower view.
            try {
                requireReader(a, row);
            } catch (Failure failure) {
                if (failure.status != 404) throw failure;
                continue;
            }
            if (sessionId != null && !sessionId.equals(row.session_id())) continue;
            if (home && Db03JobEvents.TERMINAL.contains(row.state())) completed.add(row);
            else candidates.add(row);
        }
        var items = visibleBatch(a, candidates, home ? 6 : 100);
        return home && items.isEmpty() ? visibleBatch(a, completed, 6) : items;
    }

    private List<JobsStore.JobGetView> visibleBatch(
            Db03Actor a, List<JobsStore.JobGetView> rows, int limit) {
        var items = new ArrayList<JobsStore.JobGetView>();
        for (int start = 0; start < rows.size(); start += limit) {
            var batch = rows.subList(start, Math.min(start + limit, rows.size()));
            var ids = batch.stream().map(JobsStore.JobGetView::session_id).distinct().toList();
            var sessions = new HashMap<String, JobsStore.ChatGetView>();
            var query = new JobsStore.ChatForJobs(
                    a.tenant(), a.actor(), a.space(), new String(Json.bytes(ids), StandardCharsets.UTF_8));
            for (var session : db.jobs.list(query)) sessions.put(session.session_id(), session);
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

    private JobsStore.JobGetView visible(
            Db03Actor a, JobsStore.JobGetView row, boolean receiptOnly, Map<String, JobsStore.ChatGetView> sessions) {
        String id = row.job_id();
        try {
            var session = found(sessions == null
                    ? db.jobs.read(new JobsStore.ChatGet(a.tenant(), row.session_id()))
                    : sessions.get(row.session_id()));
            var selected = binding(a, session, receiptOnly);
            if (row.tool() != null
                    && (!Db03Bindings.fields(selected.basis()).contains("tools")
                            || ToolBinding.find(selected.config(), row.tool()) == null))
                throw Failure.invisible();
            if ("intake".equals(row.channel())) {
                if (manifest == null) throw Failure.invisible();
                access.require(a, "intakes.check");
                access.require(a, "jobs.upload");
                manifest.accept(a, id);
            }
            if (selected.config().has("knowledgeRevision")) {
                if (knowledge == null) throw Failure.invisible();
                var subjects =
                        found(
                                db.jobs.read(
                                        new JobsStore.JobSubjects(
                                                a.tenant(), row.session_id(), row.round(), id)));
                for (var source :
                        db.knowledge.list(
                                new KnowledgeStore.KbChatSources(a.tenant(), subjects.ids())))
                    knowledge.citation(a, source.citation_id());
            }
        } catch (Failure failure) {
            if (failure.isServerError()) throw failure;
            throw Failure.invisible();
        }
        return row;
    }
}
