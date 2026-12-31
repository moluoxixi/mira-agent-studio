package io.mira.platform.jobs;

import io.mira.platform.budget.BillingSources;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.enterprise.OrderSources;
import io.mira.platform.model.ModelImpact;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.DomainInput;

import java.util.List;

public final class JobHistory
        implements BillingSources.JobOrigin, ModelImpact.Jobs, OrderSources.Work {
    private final JobsStore jobsStore;

    public JobHistory(BoundStatements db) {
        this.jobsStore = new JobsStore(db);
    }

    @Override
    public BillingSources.Attribution attribution(String tenant, String job) {
        var row = DomainInput.found(jobsStore.read(new JobsStore.JobGet(tenant, job)));
        return new BillingSources.Attribution(
                row.agent_id(), row.space_id(), "staff".equals(row.channel()));
    }

    public Projections.ModelJobImpactView modelImpact(
            String tenantId, String modelId, long modelVer) {
        return jobsStore.read(new JobsStore.ModelJobImpact(tenantId, modelId, modelVer));
    }

    public Projections.JobBasisImpactView basisImpact(String tenantId, String basisId) {
        return jobsStore.read(new JobsStore.JobBasisImpact(tenantId, basisId));
    }

    public List<Projections.EnterpriseTodoView> inbox(
            String tenantId, String spaceId, String actor, long dueMs) {
        return jobsStore.list(new JobsStore.EnterpriseTodo(tenantId, spaceId, actor, dueMs));
    }

    public List<Projections.JobReadyCallsView> readyCalls(
            String tenantId, String spaceId, String actor, String jobIds) {
        return jobsStore.list(new JobsStore.JobReadyCalls(tenantId, spaceId, actor, jobIds));
    }

    public Budget.Usage usage(String tenant, String job) {
        return Budget.Usage.forJob(
                DomainInput.found(jobsStore.read(new JobsStore.JobGet(tenant, job))));
    }

    public Projections.JobGetView job(String tenantId, String jobId) {
        return jobsStore.read(new JobsStore.JobGet(tenantId, jobId));
    }

    public boolean hasExecution(String tenantId, String jobId, String attemptId) {
        return jobsStore.read(new JobsStore.JobExecution(tenantId, jobId, attemptId)) != null;
    }

    public Projections.JobStepInfoView toolStep(String tenant, String job) {
        var purchase = jobsStore.read(new JobsStore.JobPurchase(tenant, job));
        return purchase != null
                ? purchase
                : jobsStore.read(new JobsStore.JobStepInfo(tenant, job, "tool"));
    }
}
