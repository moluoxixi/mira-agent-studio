package io.mira.platform.upgrade;

import io.mira.platform.core.BoundStatements;
import io.mira.platform.protocol.Actor;

public final class UpgradeTrials {
    private final UpgradeStore upgradeStore;

    public UpgradeTrials(BoundStatements db) {
        this.upgradeStore = new UpgradeStore(db);
    }

    public boolean required(Actor a, String draft) {
        return upgradeStore.read(new UpgradeStore.UpgradeTrial(a.tenant(), a.space(), draft))
                != null;
    }
}
