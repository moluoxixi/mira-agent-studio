package io.mira.platform.staff;

import static io.mira.platform.protocol.DomainInput.object;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.access.AccessJournal;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.InstallationTest;
import io.mira.platform.http.BusinessModules;
import io.mira.platform.protocol.ControlHttp;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;
import io.mira.platform.runtime.RuntimeControl;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

class StaffTest {
    @TempDir Path folder;

    private ControlConfig config() throws Exception {
        return ControlConfig.load(Files.writeString(folder.resolve("profile.json"), """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"unit","keyEnv":"DATA",
                 "capabilities":["access","budget","runtime","model","content","release","jobs","staff"],
                 "rehearsal":true,"tenants":[{"tenant":"north","budgetE8":100,
                 "staffPrincipals":[{"spaceId":"sales","staffId":"counter","principal":"pos"}],
                 "members":[{"actor":"first","space":"sales","tokenEnv":"FIRST",
                             "permissions":["staff.read","staff.admin","staff.supervise","budget.baseline"]},
                            {"actor":"next","space":"sales","tokenEnv":"NEXT",
                             "permissions":["staff.read","staff.supervise","budget.baseline"]}],
                 "spaces":[{"spaceId":"sales","name":"Sales","owner":"first","members":["first","next"]}]}]}
                """), Map.of("DATA", "a".repeat(64), "FIRST", "b".repeat(64),
                        "NEXT", "c".repeat(64), "OIDC", "d".repeat(64)));
    }

    private static ControlHttp.Handler install(Database db, Access access) {
        var budget = new Budget(db, access, BusinessModules.billing(db));
        var handlers = new HashMap<String, ControlHttp.Handler>();
        BusinessModules.register(db, access, budget, null, new RuntimeControl(db, access, budget),
                (paths, handler) -> paths.keySet().forEach(key -> handlers.put(key, handler)), Runnable::run);
        return handlers.get("staff");
    }

    @Test
    void handoverRevokesTheOldSupervisorsReceiptAndPreservesTheOriginalCost() throws Exception {
        var config = config();
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("staff.db"),
                        config)) {
            var access = new Access(db, config);
            var staff = install(db, access);
            var first = access.authenticate("Bearer " + "b".repeat(64), null, null);
            var next = access.authenticate("Bearer " + "c".repeat(64), null, null);
            var role = object().put("staffId", "counter");
            staff.handle(first, "staff.create", role.deepCopy().put("supervisor", "first")
                    .put("title", "Counter").put("requestId", "create").put("expectedRevision", 0));
            var record = role.deepCopy().put("requestId", "cost").put("expectedRevision", 0)
                    .put("sampleFrom", 1).put("sampleTo", 2).put("samples", 1)
                    .put("durationMs", 1).put("proof", "verified");
            var receipt = Json.object(Json.bytes(staff.handle(first, "staff.costs.record", record)));
            assertEquals(receipt, staff.handle(first, "staff.costs.record", record));
            assertEquals(403, assertThrows(Failure.class,
                    () -> staff.handle(next, "staff.costs.history", role)).status);

            var transfer = role.deepCopy().put("supervisor", "next");
            var scope = (JsonNode) staff.handle(first, "staff.handoverPreview", transfer);
            staff.handle(first, "staff.handover", transfer.put("requestId", "transfer")
                    .put("expectedRevision", 1).put("digest", scope.path("digest").asText()));
            assertEquals(403, assertThrows(Failure.class,
                    () -> staff.handle(first, "staff.costs.record", record)).status);
            var history = (JsonNode) staff.handle(next, "staff.costs.history", role);
            assertEquals(1, history.path("items").size());
            assertEquals("first", history.at("/items/0/reviewer").asText());
        }
    }

    @Test
    void inventoryRequiresAnIssuerForItsTenantAndAnEnterpriseInstallation() throws Exception {
        var config = config();
        var tenant = (ObjectNode) config.tenants().get(0);
        tenant.putArray("staffInventory").addObject().put("id", "count").put("mode", "position")
                .put("spaceId", "sales").put("staffId", "counter").put("actor", "pos").put("sku", "AB");
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("inventory.db"),
                        config)) {
            var access = new Access(db, config);
            var roles = new StaffAssignments(db, access, null);
            assertEquals(400, assertThrows(Failure.class,
                    () -> new StaffInventory(db, access, roles)).status);
        }
        tenant.putObject("oidc").put("issuer", "https://issuer.invalid").put("origin", "https://app.invalid")
                .put("client", "app").put("profile", "B").put("secretEnv", "OIDC");
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("issuer.db"),
                        config)) {
            var access = new Access(db, config);
            var roles = new StaffAssignments(db, access, null);
            assertEquals(Set.of("north"), new StaffInventory(db, access, roles).tenants());
            assertEquals(400, assertThrows(Failure.class, () -> install(db, access)).status);
        }
    }
}
