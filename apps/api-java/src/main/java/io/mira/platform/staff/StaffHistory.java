package io.mira.platform.staff;

import io.mira.platform.budget.BillingSources;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.model.ModelImpact;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.DomainInput;

import java.util.List;

public final class StaffHistory implements BillingSources.StaffOrigin, ModelImpact.Staff {
    private final StaffStore staffStore;

    public StaffHistory(BoundStatements db) {
        this.staffStore = new StaffStore(db);
    }

    @Override
    public String selectedStaff(String tenant, String job, String space) {
        return DomainInput.found(staffStore.read(new StaffStore.StaffSelected(tenant, job, space)))
                .staff_id();
    }

    public Projections.ModelPlanImpactView modelImpact(
            String tenantId, String modelId, long modelVer, long expiresMs) {
        return staffStore.read(
                new StaffStore.ModelPlanImpact(tenantId, modelId, modelVer, expiresMs));
    }

    public List<? extends Projections.RecoveryTarget> memory(
            String tenantId, String category, long cutoff) {
        return staffStore.list(new StaffStore.RecoveryMemory(tenantId, category, cutoff));
    }
}
