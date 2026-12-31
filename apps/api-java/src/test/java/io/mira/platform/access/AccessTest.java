package io.mira.platform.access;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.mira.platform.budget.Budget;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.InstallationTest;
import io.mira.platform.http.BusinessModules;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.DriverManager;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

class AccessTest {
    @TempDir Path folder;
    private static final String TOKEN = "b".repeat(64);

    private ControlConfig config() throws Exception {
        return ControlConfig.load(Files.writeString(folder.resolve("profile.json"), """
            {"schemaVersion":"DB03","dialect":"sqlite","installationId":"unit","keyEnv":"DATA",
             "capabilities":["access","budget"],"rehearsal":true,
             "tenants":[{"tenant":"north","budgetE8":100,"members":[
             {"actor":"a","tokenEnv":"USER","permissions":["test.write"]}]}]}
            """), Map.of("DATA","a".repeat(64), "USER", TOKEN));
    }

    @Test
    void rejectionRunsOnceAfterRollbackAndCannotBeInstalledByALockAlone() throws Exception {
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("audit.db"),
                        config())) {
            var actions = new java.util.ArrayList<String>();
            synchronized (db) {
                assertThrows(Failure.class, () -> db.afterRejection(() -> actions.add("outside")));
            }
            db.transaction(() -> {
                CompletableFuture.runAsync(() -> {
                    assertThrows(Failure.class, () -> db.afterRollback(() -> actions.add("foreign rollback")));
                    assertThrows(Failure.class, () -> db.afterRejection(() -> actions.add("foreign rejection")));
                }).orTimeout(5, TimeUnit.SECONDS).join();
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
            try (var db =
                    Database.open(
                            AccessJournal::new,
                            InstallationTest.CONTRACT,
                            folder.resolve("cost.db"),
                            config)) {
                var access = new Access(db, config);
                var budget = new Budget(db, access, BusinessModules.billing(db));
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
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("work.db"),
                        config)) {
            var access = new Access(db, config);
            var revision = new AtomicInteger(1);
            db.transaction(
                    () -> {
                        new AccessStore(db)
                                .write(
                                        new AccessStore.AccessMemberInit(
                                                "north", "position", "staff", "staff1", 0));
                        new AccessStore(db)
                                .write(new AccessStore.SpaceCreate("north", "store", "门店"));
                        new AccessStore(db)
                                .write(new AccessStore.SpaceAdd("north", "store", "position"));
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
    void busyCommitRollsBackWithoutBlockingTheNextAuthentication() throws Exception {
        var config = config();
        var file = folder.resolve("busy.db");
        var receipt = new AccessStore.AccessReceipt("north", "a", "test.write", "blocked");
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var access = new Access(db, config);
            var actor = access.authenticate("Bearer " + TOKEN, null, null);
            var work = new AtomicInteger();
            var command = Json.object(Json.bytes(Map.of("requestId", "blocked")));
            Runnable submit = () -> access.command(actor, "test.write", command,
                    () -> Map.of("attempt", work.incrementAndGet()));
            var url = "jdbc:sqlite:" + file.toUri().toASCIIString();
            try (var reader = DriverManager.getConnection(url + "?mode=ro");
                    var snapshot = reader.createStatement()) {
                reader.setAutoCommit(false);
                try (var schema = snapshot.executeQuery("PRAGMA schema_version")) {
                    assertTrue(schema.next());
                    assertEquals(503, assertThrows(Failure.class, submit::run).status);
                }
            }
            assertEquals(1, work.get());
            assertEquals(actor, access.authenticate("Bearer " + TOKEN, null, null));
            assertNull(db.transaction(() -> new AccessStore(db).read(receipt)));
            submit.run();
            submit.run();
            assertEquals(2, work.get());
        }
    }

    @Test
    void rejectedBeginKeepsLaterWritesInsideTheirTransaction() throws Exception {
        var config = config();
        var file = folder.resolve("writer.db");
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var access = new Access(db, config);
            var work = new AtomicInteger();
            try (var other = DriverManager.getConnection("jdbc:sqlite:" + file.toUri().toASCIIString());
                    var lock = other.createStatement()) {
                lock.execute("BEGIN IMMEDIATE");
                var failure = assertThrows(Failure.class, () -> db.transaction(work::incrementAndGet));
                assertEquals(503, failure.status);
                assertEquals(0, work.get());
            }
            var rejected =
                    assertThrows(
                            Failure.class,
                            () ->
                                    db.transaction(
                                            () -> {
                                                assertEquals(
                                                        1,
                                                        new AccessStore(db)
                                                                .write(
                                                                        new AccessStore.SpaceCreate(
                                                                                "north", "blocked",
                                                                                "未提交")));
                                                throw Failure.forbidden();
                                            }));
            assertEquals(403, rejected.status);
            assertNull(
                    db.transaction(
                            () ->
                                    new AccessStore(db)
                                            .read(new AccessStore.SpaceGet("north", "blocked"))));
            assertEquals("a", access.authenticate("Bearer " + TOKEN, null, null).actor());
        }
    }

    @Test
    void uncertainBeginBlocksWritesUntilTheInstallationReopens() throws Exception {
        var config = config();
        var file = folder.resolve("readonly.db");
        var calls = new AtomicInteger();
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            new Access(db, config);
            var connection = db.transaction(() -> {
                var resources = TransactionSynchronizationManager.getResourceMap();
                assertEquals(1, resources.size());
                return ((ConnectionHolder) resources.values().iterator().next()).getConnection();
            });
            try (var settings = connection.createStatement()) {
                settings.execute("PRAGMA query_only=ON");
                assertEquals(503, assertThrows(Failure.class, () -> db.transaction(calls::incrementAndGet)).status);
                settings.execute("PRAGMA query_only=OFF");
            }
            var rejected =
                    assertThrows(
                            Failure.class,
                            () ->
                                    db.transaction(
                                            () -> {
                                                calls.incrementAndGet();
                                                new AccessStore(db)
                                                        .write(
                                                                new AccessStore.SpaceCreate(
                                                                        "north", "blocked", "未提交"));
                                                throw Failure.forbidden();
                                            }));
            assertEquals(503, rejected.status);
        }
        try (var reopened =
                Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var space = new AccessStore.SpaceGet("north", "blocked");
            assertNull(reopened.transaction(() -> new AccessStore(reopened).read(space)));
        }
        assertEquals(0, calls.get());
    }

    @Test
    void sameCommandReplaysOnlyItsOwnReceipt() throws Exception {
        var config = config();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("control.db"),
                        config)) {
            var access = new Access(db, config);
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
