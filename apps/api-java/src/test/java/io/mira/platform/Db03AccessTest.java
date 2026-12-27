package io.mira.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

class Db03AccessTest {
    @TempDir Path folder;
    private static final String TOKEN = "b".repeat(64);

    private Db03Config config() throws Exception {
        return Db03Config.load(Files.writeString(folder.resolve("profile.json"), """
            {"schemaVersion":"DB03","dialect":"sqlite","installationId":"unit","keyEnv":"DATA",
             "capabilities":["access","budget"],"rehearsal":true,
             "tenants":[{"tenant":"north","budgetE8":100,"members":[
             {"actor":"a","tokenEnv":"USER","permissions":["test.write"]}]}]}
            """), Map.of("DATA","a".repeat(64), "USER", TOKEN));
    }

    @Test
    void rejectionRunsOnceAfterRollbackAndCannotBeInstalledByALockAlone() throws Exception {
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("audit.db"), config())) {
            var actions = new java.util.ArrayList<String>();
            synchronized (db) {
                assertThrows(Failure.class, () -> db.afterRejection(() -> actions.add("outside")));
            }
            db.transaction(() -> {
                db.afterRejection(() -> actions.add("committed"));
                return null;
            });
            assertThrows(Failure.class, () -> db.transaction(() -> {
                db.afterRollback(() -> actions.add("rollback"));
                db.afterRejection(() -> actions.add("rejection"));
                throw Failure.forbidden();
            }));
            assertThrows(Failure.class, () -> db.deny(() -> { throw Failure.forbidden(); }));
            assertEquals(java.util.List.of("rollback", "rejection"), actions);
        }
    }

    @Test
    void paidCallHoldsFundsAcrossRestartAndSettlesOnce() throws Exception {
        var config = config();
        for (int pass = 0; pass < 2; pass++) {
            try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("cost.db"), config)) {
                var access = new Db03Access(db, config);
                var budget = new Db03Budget(db, access);
                var actor = access.authenticate("Bearer " + TOKEN, null, null);
                if (pass == 0) {
                    db.transaction(() -> {
                        budget.reserve(actor, "call", "test", 90);
                        budget.sent(actor, "call");
                        return null;
                    });
                } else {
                    assertThrows(Failure.class, () -> db.transaction(() -> {
                        budget.releaseUnsent(actor, "call");
                        return null;
                    }));
                    assertThrows(Failure.class, () -> db.transaction(() -> {
                        budget.reserve(actor, "next", "test", 11);
                        return null;
                    }));
                    db.transaction(() -> {
                        budget.settle(actor, "call", 60);
                        budget.settle(actor, "call", 60);
                        budget.reserve(actor, "next", "test", 40);
                        budget.releaseUnsent(actor, "next");
                        return null;
                    });
                    assertEquals(60L, budget.balance(actor).get("spentE8"));
                }
            }
        }
    }

    @Test
    void workloadAuthorityIsBoundToGrantedRevisionAndHasNoBrowserLogin() throws Exception {
        var config = config();
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("work.db"), config)) {
            var access = new Db03Access(db, config);
            var revision = new AtomicInteger(1);
            db.transaction(
                    () -> {
                        db.access.write(
                                new AccessStore.AccessMemberInit(
                                        "north", "position", "staff", "staff1", 0));
                        db.access.write(new AccessStore.SpaceCreate("north", "store", "门店"));
                        db.access.write(new AccessStore.SpaceAdd("north", "store", "position"));
                        return null;
                    });
            assertThrows(Failure.class, () -> access.staff("north", "store", "position", "grant"));
            access.registerStaffValidator((tenant, space, principal, grantId) -> {
                if (!"grant".equals(grantId)) throw Failure.forbidden();
                return revision.get();
            });
            var actor = access.staff("north", "store", "position", "grant");
            access.require(actor, "jobs.submit");
            assertThrows(Failure.class, () -> access.require(actor, "enterprise.confirm"));
            assertThrows(Failure.class, () -> access.authenticate("Bearer " + actor.sessionId(), null, null));
            revision.incrementAndGet();
            assertThrows(Failure.class, () -> access.require(actor, "jobs.submit"));
            assertThrows(Failure.class, () -> access.staff("north", "store", "position", "other"));
        }
    }

    @Test
    void sameCommandReplaysOnlyItsOwnReceipt() throws Exception {
        var config = config();
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("control.db"), config)) {
            var access = new Db03Access(db, config);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var effects = new AtomicInteger();
            var cmd = Json.object(Json.bytes(Map.of("requestId", "op", "value", 1)));
            for (int i = 0; i < 2; i++) {
                var receipt = access.command(actor, "test.write", cmd,
                        () -> Map.of("count", effects.incrementAndGet()));
                assertEquals(1, Json.object(Json.bytes(receipt)).path("count").intValue());
            }
            cmd.put("value", 2);
            assertEquals(409, assertThrows(Failure.class,
                    () -> access.command(actor, "test.write", cmd, Map::of)).status);
            assertEquals(403, assertThrows(Failure.class, () -> access.require(actor, "test.admin")).status);
            assertEquals(1, effects.get());
        }
    }
}
