package io.mira.platform.enterprise;

import io.mira.platform.protocol.Actor;

public interface InventoryAuthorization {
    record Duty(String id, String mode, String position, String sku, String digest, String basis) {}

    record Buyer(Actor actor, String staffId, String approver) {}

    Buyer buyer(Actor actor, String job, boolean write);

    Duty require(Actor actor, String job);

    void refresh(Actor actor, String job);
}
