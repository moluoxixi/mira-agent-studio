package io.mira.platform.governance;

import io.mira.platform.budget.BudgetHistory;
import io.mira.platform.collaboration.DelegationHistory;
import io.mira.platform.enterprise.OrderHistory;
import io.mira.platform.jobs.JobHistory;
import io.mira.platform.knowledge.KnowledgeHistory;

public record TraceSources(
        JobHistory jobs,
        BudgetHistory budget,
        OrderHistory enterprise,
        DelegationHistory collaboration,
        KnowledgeHistory knowledge) {}
