package io.mira.platform.budget;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.access.Access;
import io.mira.platform.access.AccessJournal;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.InstallationTest;
import io.mira.platform.http.BusinessModules;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

class BudgetTest {
    @TempDir Path folder;

    @Test
    void chargesWarnOnTheMemberLimitEvenWithSpareTenantBudget() throws Exception {
        var profile = Files.writeString(folder.resolve("scope.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"scoped","keyEnv":"KEY",
                "capabilities":["access","budget"],"rehearsal":true,"tenants":[{
                "tenant":"north","budgetE8":10000,"alertPercent":80,
                "limits":[{"rule":2,"dimension":"member","subject":"a","period":"day","limitE8":100}],
                "members":[{"actor":"a","tokenEnv":"A","permissions":[]}]}]}
                """);
        var config = ControlConfig.load(profile, Map.of("KEY", "a".repeat(64), "A", "b".repeat(48)));
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("scope.db"),
                        config)) {
            var access = new Access(db, config);
            var payer = access.authenticate("Bearer " + config.environment().get("A"), null, null);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            assertThrows(
                    Failure.class,
                    () ->
                            new BudgetStore(db)
                                    .list(new BudgetStore.BudgetAlerts("north", Long.MAX_VALUE)));
            assertThrows(
                    Failure.class,
                    () -> new BudgetStore(db).list(new BudgetStore.BudgetAlerts("", 1)));
            assertThrows(
                    Failure.class,
                    () -> new BudgetStore(db).list(new BudgetStore.BudgetAlerts("south", 1)));
            db.transaction(
                    () -> {
                        budget.reserve(payer, "below", "model.trial", 79);
                        assertEquals(
                                0,
                                new BudgetStore(db)
                                        .list(
                                                new BudgetStore.BudgetAlerts(
                                                        "north", 9_007_199_254_740_991L))
                                        .size());
                        budget.reserve(payer, "cross", "model.trial", 1);
                        budget.sent(payer, "cross");
                        return null;
                    });
            var alerts =
                    new BudgetStore(db)
                            .list(new BudgetStore.BudgetAlerts("north", 9_007_199_254_740_991L));
            assertEquals(1, alerts.size());
            assertEquals(2, alerts.getFirst().rule());
            assertEquals("threshold", alerts.getFirst().kind());
        }
    }

    @Test
    void producerMustMatchTheSameUnitPriceOnInitialAndReplayedHolds() throws Exception {
        var profile = Files.writeString(folder.resolve("prices.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"price","keyEnv":"KEY",
                "capabilities":["access","budget"],"rehearsal":true,"tenants":[{
                "tenant":"north","budgetE8":100,"members":[{"actor":"a","tokenEnv":"A","permissions":[]}]}]}
                """);
        var config = ControlConfig.load(profile, Map.of("KEY", "a".repeat(64), "A", "b".repeat(48)));
        var prices = ((com.fasterxml.jackson.databind.node.ObjectNode) config.tenants().get(0)).putArray("prices");
        Map.of("model.chat",2, "model.edit",0, "enterprise.stock_lookup",3, "a2a.send",5, "runtime.trial",1)
                .forEach((purpose,rate) -> prices.addObject().put("purpose",purpose).put("rateE8",rate)
                        .put("unit",purpose.startsWith("model.") ? "token" : purpose.startsWith("runtime.") ? "E8" : "request")
                        .put("currency","CNY").put("revision",1).put("source","local")
                        .put("validFrom",0).put("validUntil",System.currentTimeMillis()+60000));
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("prices.db"),
                        config)) {
            var access = new Access(db, config);
            var payer = access.authenticate("Bearer " + config.environment().get("A"), null, null);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            db.transaction(() -> { budget.reserveModel(payer, "hold", "chat", 10, 2, Budget.Usage.EMPTY); return null; });
            assertEquals("PRICE_UNAVAILABLE", assertThrows(Failure.class, () -> db.transaction(() -> {
                budget.reserveModel(payer, "hold", "chat", 20, 1, Budget.Usage.EMPTY);
                return null;
            })).code);
            db.transaction(() -> { budget.releaseUnsent(payer, "hold"); return null; });
            Map.of("enterprise.stock_lookup",6,"a2a.send",10).forEach((purpose,amount) ->
                    assertEquals("PRICE_UNAVAILABLE", assertThrows(Failure.class, () -> db.transaction(() -> {
                        budget.reserve(payer, "bad", purpose, amount);
                        return null;
                    })).code));
            db.transaction(() -> {
                budget.reserveModel(payer,"free","edit",20,0, Budget.Usage.EMPTY);
                budget.sent(payer,"free");
                budget.settle(payer,"free",0);
                budget.reserve(payer,"trial","runtime.trial",100);
                budget.sent(payer,"trial");
                budget.settle(payer,"trial",60);
                return null;
            });
            assertEquals(60L,budget.balance(payer).get("spentE8"));
            assertEquals(0L,budget.balance(payer).get("heldE8"));
        }
    }

    @Test
    void malformedRulesCannotDisableLimitsOrChangeAnInstalledThreshold() throws Exception {
        var profile = Files.writeString(folder.resolve("limits.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"limits","keyEnv":"KEY",
                "capabilities":["access","budget"],"rehearsal":true,"tenants":[{
                "tenant":"north","budgetE8":100,"alertPercent":70,
                "members":[{"actor":"a","tokenEnv":"A","permissions":[]}]}]}
                """);
        var config = ControlConfig.load(profile, Map.of("KEY", "a".repeat(64), "A", "b".repeat(48)));
        var tenant = (com.fasterxml.jackson.databind.node.ObjectNode) config.tenants().get(0);
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("limits.db"),
                        config)) {
            var access = new Access(db, config);
            new Budget(db, access, BusinessModules.billing(db));
            for (String field : new String[]{"limits", "prices"}) {
                tenant.put(field, "unexpected");
                assertThrows(
                        Failure.class, () -> new Budget(db, access, BusinessModules.billing(db)));
                tenant.remove(field);
            }
            tenant.put("alertPercent", 100);
            assertThrows(Failure.class, () -> new Budget(db, access, BusinessModules.billing(db)));
            tenant.put("alertPercent", 70);
            new Budget(db, access, BusinessModules.billing(db));
            assertEquals(
                    70,
                    new BudgetStore(db)
                            .read(new BudgetStore.BudgetThresholdGet("north", 1))
                            .threshold());
        }
    }

    @Test
    void yesterdayHoldCompetesAgainAtSendAndRemainsAttributedAfterRestart() throws Exception {
        var profile = Files.writeString(folder.resolve("period.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"daily","keyEnv":"KEY",
                "capabilities":["access","budget"],"rehearsal":true,"tenants":[{
                "tenant":"north","budgetE8":100,"budgetZone":"UTC",
                "limits":[{"rule":2,"dimension":"tenant","subject":"north","period":"day","limitE8":50}],
                "members":[{"actor":"a","tokenEnv":"A","permissions":[]}]}]}
                """);
        var config = ControlConfig.load(profile, Map.of("KEY", "a".repeat(64), "A", "b".repeat(48)));
        var path = folder.resolve("period.db");
        var before = Clock.fixed(Instant.parse("2025-11-25T23:59:59Z"), ZoneOffset.UTC);
        var after = Clock.fixed(Instant.parse("2025-11-26T00:00:01Z"), ZoneOffset.UTC);
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, path, config)) {
            var access = new Access(db, config);
            var payer = access.authenticate("Bearer " + config.environment().get("A"), null, null);
            var prior = new Budget(db, access, BusinessModules.billing(db), before);
            db.transaction(() -> {
                prior.reserve(payer, "prior", "model.trial", 40);
                return null;
            });
            var budget = new Budget(db, access, BusinessModules.billing(db), after);
            db.transaction(() -> {
                budget.reserve(payer, "today", "model.trial", 40);
                return null;
            });
            var denied = assertThrows(Failure.class, () -> db.transaction(() -> {
                budget.sent(payer, "prior");
                return null;
            }));
            assertEquals("BUDGET_EXCEEDED", denied.code);
            db.transaction(() -> {
                budget.releaseUnsent(payer, "today");
                budget.sent(payer, "prior");
                return null;
            });
        }
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, path, config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db), after);
            var payer = access.authenticate("Bearer " + config.environment().get("A"), null, null);
            assertEquals(40L, budget.balance(payer).get("heldE8"));
            assertThrows(Failure.class, () -> db.transaction(() -> {
                budget.reserve(payer, "too-much", "model.trial", 11);
                return null;
            }));
            db.transaction(() -> {
                budget.settle(payer, "prior", 30);
                budget.settle(payer, "prior", 30);
                return null;
            });
            assertEquals(0L, budget.balance(payer).get("heldE8"));
            assertEquals(30L, budget.balance(payer).get("spentE8"));
        }
    }

    @Test
    void competingLastHoldStaysAttributedAndCorrectionsAppend() throws Exception {
        var profile = Files.writeString(folder.resolve("budget.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"b1","keyEnv":"KEY",
                "capabilities":["access","budget"],"rehearsal":true,"tenants":[{
                "tenant":"north","budgetE8":100,"members":[
                {"actor":"a","tokenEnv":"A","permissions":["budget.correct"]},
                {"actor":"b","tokenEnv":"B","permissions":[]}]}]}
                """);
        var config = ControlConfig.load(profile, Map.of("KEY", "a".repeat(64), "A", "b".repeat(48),
                "B", "c".repeat(48)));
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("budget.db"),
                        config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var payer = access.authenticate("Bearer " + config.environment().get("A"), null, null);
            var other = access.authenticate("Bearer " + config.environment().get("B"), null, null);
            var latch = new CountDownLatch(1);
            var futures = new ArrayList<Future<String>>();
            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                for (String origin : new String[]{"call1", "call2"}) futures.add(executor.submit(() -> {
                    latch.await();
                    try {
                        return db.transaction(() -> {
                            budget.reserve(payer, origin, "test", 100);
                            return origin;
                        });
                    } catch (Failure failure) {
                        assertEquals("BUDGET_EXCEEDED", failure.code);
                        return null;
                    }
                }));
                latch.countDown();
            }
            var accepted = new ArrayList<String>();
            for (var future : futures) {
                if (future.get() != null) accepted.add(future.get());
            }
            assertEquals(1, accepted.size());
            String call = accepted.getFirst();
            assertThrows(Failure.class, () -> db.transaction(() -> {
                budget.sent(other, call);
                return null;
            }));
            db.transaction(() -> {
                budget.sent(payer, call);
                return null;
            });
            assertThrows(Failure.class, () -> db.transaction(() -> {
                budget.releaseUnsent(payer, call);
                return null;
            }));
            assertEquals(100L, budget.balance(payer).get("heldE8"));
            db.transaction(() -> {
                budget.settle(payer, call, 80);
                budget.settle(payer, call, 80);
                return null;
            });
            var correction = DomainInput.object().put("requestId", "amend")
                    .put("origin", call).put("expectedRevision", 1).put("receipt", "r1").put("actualE8", 70);
            assertThrows(Failure.class, () -> budget.correct(other, correction));
            budget.correct(payer, correction);
            budget.correct(payer, correction);
            assertThrows(Failure.class, () -> budget.correct(payer, correction.deepCopy()
                    .put("actualE8", 71).put("requestId", "different")));
            assertEquals(70L, budget.balance(payer).get("spentE8"));
            assertEquals(0L, budget.balance(payer).get("heldE8"));
            assertEquals(
                    80,
                    new BudgetStore(db)
                            .read(new BudgetStore.BudgetPrevious("north", call, "original"))
                            .amount_e8());
            assertEquals(
                    70,
                    new BudgetStore(db)
                            .read(new BudgetStore.BudgetPrevious("north", call, "r1"))
                            .amount_e8());
        }
    }
}
