package io.mira.platform;

interface InventoryAuthorization {
    record Duty(String id, String mode, String position, String sku, String digest, String basis) {}

    record Buyer(Db03Actor actor, String staffId, String approver) {}

    Buyer buyer(Db03Actor actor, String job, boolean write);

    Duty require(Db03Actor actor, String job);

    void refresh(Db03Actor actor, String job);
}
