package io.mira.platform.staff;

import io.mira.platform.budget.BudgetHistory;
import io.mira.platform.collaboration.DelegationHistory;
import io.mira.platform.enterprise.OrderHistory;

public record CostSources(
        BudgetHistory budget, DelegationHistory collaboration, OrderHistory enterprise) {}
