package io.mira.platform.budget;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

public final class BudgetHistory {
    private final BudgetStore budgetStore;

    public BudgetHistory(BoundStatements db) {
        this.budgetStore = new BudgetStore(db);
    }

    public Projections.BudgetCallView charge(String tenantId, String originKey) {
        return budgetStore.read(new BudgetStore.BudgetCall(tenantId, originKey));
    }
}
