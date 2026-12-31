package io.mira.platform.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.mira.platform.access.Access;
import io.mira.platform.access.AccessJournal;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.InstallationTest;
import io.mira.platform.core.Secrets;
import io.mira.platform.http.BusinessModules;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

class RuntimeTest {
    @TempDir Path folder;

    private ControlConfig profile(String token) throws Exception {
        return ControlConfig.load(Files.writeString(folder.resolve("profile.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"trial","keyEnv":"DATA",
                 "capabilities":["access","budget","runtime"],"rehearsal":true,
                 "tenants":[{"tenant":"north","budgetE8":1000,
                 "members":[{"actor":"alice","tokenEnv":"USER","space":"shop",
                 "permissions":["runtime.configure","runtime.publish","runtime.bind","runtime.enqueue"]},
                 {"actor":"one","node":true,"tokenEnv":"FIRST","permissions":["runtime.claim","runtime.observe",
                 "runtime.mount","runtime.context","runtime.generate","runtime.freeze","runtime.status"],"space":"shop"},
                 {"actor":"two","node":true,"tokenEnv":"SECOND","permissions":["runtime.claim","runtime.observe",
                 "runtime.mount","runtime.context","runtime.release","runtime.renew"],"space":"shop"}],
                 "spaces":[{"spaceId":"shop","name":"shop","owner":"alice","members":["alice","one","two"]}]}]}
                """), Map.of("DATA","a".repeat(64), "USER",token,
                         "FIRST","c".repeat(64),"SECOND","d".repeat(64)));
    }

    @Test
    void rehearsalWithoutBusinessJobsCannotQueueProductionWork() throws Exception {
        var file = folder.resolve("rehearsal.db");
        String token = "b".repeat(64);
        var config = profile(token);
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var runtime = new RuntimeControl(db, access, budget);
            var owner = access.authenticate("Bearer " + token, null, null);
            var failure = assertThrows(Failure.class, () -> db.transaction(() -> {
                // Reject before dereferencing a deployment in a rehearsal-only installation.
                runtime.enqueue(owner, null, "job", "session");
                return null;
            }));
            assertEquals("CAPABILITY_UNAVAILABLE", failure.code);
            assertEquals(0L, budget.balance(owner).get("heldE8"));
        }
    }

    @Test
    void failedLeaseTransfersBothPermitsButNeverCreatesAnotherAllocation() throws Exception {
        Path file = folder.resolve("lease.db");
        String token = "b".repeat(64);
        ControlConfig config = profile(token);
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var access = new Access(db,config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var runtime = new RuntimeControl(db,access,budget);
            var owner = access.authenticate("Bearer "+token,null,null);
            var first = access.authenticate("Bearer "+"c".repeat(64),null,null);
            var second = access.authenticate("Bearer "+"d".repeat(64),null,null);
            runtime.handle(owner,"runtime.configure",Json.object(Json.bytes(Map.of("requestId","config",
                    "suiteId","E3","expectedRevision",0,"timeoutSeconds",1200,"saveReserveSeconds",60,"idleDestroySeconds",0))));
            var request = DomainInput.object().put("requestId","submit").put("suiteId","E3")
                    .put("expectedRevision",1).put("sessionId","s1");
            runtime.handle(owner,"runtime.enqueue",request);
            AtomicLong clock = new AtomicLong(System.currentTimeMillis());
            var leases = new RuntimeLease(db,access,budget,clock::get);
            var claim = DomainInput.object().put("requestId","claim");
            var grant = Json.object(Json.bytes(db.transaction(()->leases.claim(first,claim))));
            var lease = DomainInput.object().put("requestId","renew");
            lease.set("ticket",grant.path("ticket"));
            for (int i = 0; i < 35; i++) {
                clock.addAndGet(30000);
                db.transaction(()->leases.renew(leases.ticket(first,lease,false,false),lease));
            }
            var reclaim = DomainInput.object().put("requestId","cleanup")
                    .put("resourceKey",grant.path("resourceKey").textValue()).put("expectedRevision",1).put("ownerEpoch",1);
            assertThrows(Failure.class,()->db.transaction(()->leases.reclaim(second,reclaim)));
            clock.addAndGet(90000);
            assertThrows(Failure.class,()->db.transaction(()->leases.ticket(first,lease,false,false)));
            var takeover = Json.object(Json.bytes(db.transaction(()->leases.reclaim(second,reclaim))));
            assertEquals(grant.path("resourceKey"),takeover.path("resourceKey"));
            assertEquals(2,takeover.path("ticket").path("instanceEpoch").intValue());
            assertEquals(2,takeover.path("ticket").path("jobEpoch").intValue());
            assertThrows(Failure.class,()->db.transaction(()->leases.ticket(first,lease,true,false)));
            assertEquals(100L,budget.balance(owner).get("heldE8"));
            var finish = DomainInput.object().put("requestId","final").put("outcome","unallocated").put("finalRefusal",true);
            finish.set("ticket",takeover.path("ticket"));
            db.transaction(()->leases.observe(second,leases.ticket(second,finish,false,true),finish));
            assertEquals(0L,budget.balance(owner).get("heldE8"));
        }
    }

    @Test
    void holdStopsAtTheEarliestIdleCloudProofOrPolicyDeadline() {
        long at = (10*60+4)*60000L, cloud = at+960000L, proof = at+1200000L, policy = at+1800000L;
        assertEquals((10*60+9)*60000L,RuntimeWorkspace.holdUntil(at,300,cloud,proof,policy));
        assertEquals((10*60+6)*60000L,RuntimeWorkspace.holdUntil(at,300,at+120000L,proof,policy));
        assertEquals(at+1000L,RuntimeWorkspace.holdUntil(at,300,cloud,at+1000L,policy));
        assertEquals(at+2000L,RuntimeWorkspace.holdUntil(at,300,cloud,proof,at+2000L));
        assertEquals(at,RuntimeWorkspace.holdUntil(at,0,cloud,proof,policy));
    }

    @Test
    void delayedReceiptAfterTakeoverAllowsOnlyCleanup() throws Exception {
        cleanupAfterTakeover(false);
    }

    @Test
    void interruptedBeforeCheckpointCannotPublishTheFrozenAnswer() throws Exception {
        cleanupAfterTakeover(true);
    }

    private void cleanupAfterTakeover(boolean frozen) throws Exception {
        Path file = folder.resolve("handoff.db");
        String token = "b".repeat(64);
        ControlConfig config = profile(token);
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var access = new Access(db,config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var runtime = new RuntimeControl(db,access,budget);
            var actor = access.authenticate("Bearer "+token,null,null);
            var first = access.authenticate("Bearer "+"c".repeat(64),null,null);
            var second = access.authenticate("Bearer "+"d".repeat(64),null,null);
            runtime.handle(actor,"runtime.configure",Json.object(Json.bytes(Map.of("requestId","config",
                    "suiteId","E3","expectedRevision",0,"timeoutSeconds",1200,"saveReserveSeconds",60,"idleDestroySeconds",0))));
            runtime.handle(actor,"runtime.enqueue",DomainInput.object().put("requestId","queue").put("suiteId","E3")
                    .put("expectedRevision",1).put("sessionId","demo"));
            var grant = Json.object(Json.bytes(runtime.handle(first,"runtime.claim",DomainInput.object().put("requestId","begin"))));
            var ticket = grant.path("ticket");
            var proof = Secrets.hash(ticket.path("runId").textValue(),grant.path("mountId").textValue(),
                    grant.path("scope").textValue(),"0","",ticket.path("writerEpoch").asText());
            var observe = DomainInput.object().put("requestId","allocated").put("outcome","unique").put("providerReceipt","original");
            var mount = DomainInput.object().put("requestId","mount").put("mountId",grant.path("mountId").textValue())
                    .put("proof",proof).put("expiresAt",grant.path("deadline").longValue()).put("baseVersion",0)
                    .put("providerReceipt","original");
            if (frozen) {
                runtime.handle(first,"runtime.observe",observe.set("ticket",ticket));
                runtime.handle(first,"runtime.mount",mount.set("ticket",ticket));
                var prompt = Json.object(Json.bytes(runtime.handle(first,"runtime.context",DomainInput.object().set("ticket",ticket))));
                var generate = DomainInput.object().put("requestId","turn").put("digest",prompt.path("digest").textValue());
                var answer = Json.object(Json.bytes(runtime.handle(first,"runtime.generate",generate.set("ticket",ticket))));
                var freeze = DomainInput.object().put("requestId","freeze").put("answerDigest",answer.path("digest").textValue());
                runtime.handle(first,"runtime.freeze",freeze.set("ticket",ticket));
            }
            var leases = new RuntimeLease(db,access,budget,()->grant.path("instanceExpiresAt").longValue());
            var reclaim = DomainInput.object().put("requestId","takeover").put("resourceKey",grant.path("resourceKey").textValue())
                    .put("expectedRevision",frozen ? 3 : 1).put("ownerEpoch",1);
            var recovered = Json.object(Json.bytes(db.transaction(()->leases.reclaim(second,reclaim))));
            var next = recovered.path("ticket");
            assertThrows(Failure.class,()->runtime.handle(first,"runtime.status",DomainInput.object().set("ticket",ticket)));
            if (!frozen) assertEquals(Map.of("state","releasing"),runtime.handle(second,"runtime.observe",observe.set("ticket",next)));
            assertEquals("STALE_RUNTIME_LEASE",assertThrows(Failure.class,()->runtime.handle(second,"runtime.mount",mount.set("ticket",next))).code);
            var heartbeat = DomainInput.object().put("requestId","renew");
            assertThrows(Failure.class,()->runtime.handle(second,"runtime.renew",heartbeat.set("ticket",next)));
            assertThrows(Failure.class,()->runtime.handle(second,"runtime.context",DomainInput.object().set("ticket",next)));
            var close = DomainInput.object().put("requestId","close").put("providerReceipt","original")
                    .put("stop",true).put("detached",true).put("terminated",true).put("cleaned",true);
            close.set("ticket",next);
            for (int i=0;i<2;i++) {
                var done = Json.object(Json.bytes(runtime.handle(second,"runtime.release",close)));
                assertEquals("aborted",done.path("state").textValue());
            }
            assertEquals(0L,budget.balance(actor).get("heldE8"));
            assertEquals(60L,budget.balance(actor).get("spentE8"));
        }
    }

    @Test
    void isolatedWorkersHoldSeparateResourcesAndSettleOnlyOnCleanup() throws Exception {
        String token = "b".repeat(64);
        Path file = folder.resolve("control.db");
        ControlConfig config = profile(token);
        try (var db = Database.open(AccessJournal::new, InstallationTest.CONTRACT, file, config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var actor = access.authenticate("Bearer " + token, null, null);
            var runtime = new RuntimeControl(db,access,budget);
            runtime.handle(actor,"runtime.configure",Json.object(Json.bytes(Map.of("requestId","config",
                    "suiteId","E3","expectedRevision",0,"timeoutSeconds",1200,"saveReserveSeconds",60,"idleDestroySeconds",0))));
            var suite = DomainInput.object().put("requestId","pub").put("suiteId","E3").put("expectedRevision",1);
            runtime.handle(actor,"runtime.publish",suite);
            runtime.handle(actor,"runtime.bind",suite.put("requestId","bind").put("environmentId","local"));
            String[] abandoned = new String[1];
            assertThrows(Failure.class, () -> db.transaction(() -> {
                abandoned[0] = runtime.isolated(actor,"rolled-back","local","trial");
                throw Failure.invalid();
            }));
            assertTrue(abandoned[0] != null);
            assertFalse(Files.exists(folder.resolve(".mira-isolated-" + abandoned[0])));
            assertEquals(0L,budget.balance(actor).get("heldE8"));
            String first = db.transaction(() -> runtime.isolated(actor,"one","local","trial"));
            String second = db.transaction(() -> runtime.isolated(actor,"two","local","edit"));
            assertEquals(first,db.transaction(() -> runtime.isolated(actor,"one","local","trial")));
            assertThrows(Failure.class, () -> db.transaction(() -> runtime.isolated(actor,"one","local","edit")));
            assertEquals(200L,budget.balance(actor).get("heldE8"));
            assertTrue(Files.isDirectory(folder.resolve(".mira-isolated-"+first)));
            db.transaction(() -> {
                runtime.releaseIsolated(actor,first,true);
                runtime.releaseIsolated(actor,first,true);
                return null;
            });
            assertFalse(Files.exists(folder.resolve(".mira-isolated-"+first)));
            assertTrue(Files.isDirectory(folder.resolve(".mira-isolated-"+second)));
            db.transaction(() -> { runtime.releaseIsolated(actor,second,false); return null; });
            assertFalse(Files.exists(folder.resolve(".mira-isolated-"+second)));
            assertEquals(0L,budget.balance(actor).get("heldE8"));
            assertEquals(120L,budget.balance(actor).get("spentE8"));
        }
    }
}
