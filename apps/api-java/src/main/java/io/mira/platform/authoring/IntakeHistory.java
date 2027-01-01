package io.mira.platform.authoring;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.projection.Projections;

import java.util.List;

public final class IntakeHistory {
    private final IntakeStore intakeStore;

    public IntakeHistory(BoundStatements db) {
        this.intakeStore = new IntakeStore(db);
    }

    public List<? extends Projections.RecoveryTarget> files(String tenantId, long createdMs) {
        return intakeStore.list(new IntakeStore.RecoveryIntakeFiles(tenantId, createdMs));
    }
}
