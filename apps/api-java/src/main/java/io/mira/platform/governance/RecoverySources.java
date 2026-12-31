package io.mira.platform.governance;

import io.mira.platform.authoring.IntakeHistory;
import io.mira.platform.enterprise.OrderHistory;
import io.mira.platform.knowledge.KnowledgeHistory;
import io.mira.platform.staff.StaffHistory;

public record RecoverySources(
        IntakeHistory intake,
        StaffHistory staff,
        OrderHistory enterprise,
        KnowledgeHistory knowledge) {}
