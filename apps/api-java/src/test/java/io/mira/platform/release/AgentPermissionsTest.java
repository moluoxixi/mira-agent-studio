package io.mira.platform.release;

import static io.mira.platform.protocol.DomainInput.object;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.access.Access;
import io.mira.platform.access.AccessJournal;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.InstallationTest;
import io.mira.platform.http.BusinessModules;
import io.mira.platform.protocol.ControlHttp;
import io.mira.platform.protocol.Failure;
import io.mira.platform.runtime.RuntimeControl;

import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

final class AgentPermissionsTest {
    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void collaborationAndDeliveryCheckTheInstalledCapabilitiesAndJobPermission(
            boolean collaboration, @TempDir Path folder) throws Exception {
        var profile = """
                {"schemaVersion":"DB03","dialect":"sqlite","installationId":"jobs","keyEnv":"DATA",
                 "capabilities":["access","budget","runtime","model","content","release","jobs"%s],
                 "rehearsal":true,"tenants":[{"tenant":"north","budgetE8":1000,
                 "members":[{"actor":"alice","tokenEnv":"USER","space":"shop",
                 "permissions":["agents.save","agents.collab.read","jobs.deliver"]}],
                 "spaces":[{"spaceId":"shop","name":"shop","owner":"alice","members":["alice"]}]}]}
                """.formatted(collaboration ? ",\"collaboration\"" : "");
        var token = "b".repeat(64);
        var config = ControlConfig.load(Files.writeString(folder.resolve("profile.json"), profile),
                Map.of("DATA", "a".repeat(64), "USER", token));
        try (var db =
                Database.open(
                        AccessJournal::new,
                        InstallationTest.CONTRACT,
                        folder.resolve("jobs.db"),
                        config)) {
            var access = new Access(db, config);
            var budget = new Budget(db, access, BusinessModules.billing(db));
            var handlers = new HashMap<String, ControlHttp.Handler>();
            BusinessModules.register(db, access, budget, null, new RuntimeControl(db, access, budget),
                    (routes, handler) -> routes.forEach((name, actions) -> actions.forEach(
                            action -> handlers.put(name.replace('/', '.') + "." + action, handler))),
                    tick -> {});
            var actor = access.authenticate("Bearer " + token, null, null);
            var job = object().put("jobId", "missing");
            assertEquals(collaboration, handlers.containsKey("agents.collab.read"));
            var reads = collaboration ? List.of("jobs.delivery", "agents.collab.read") : List.of("jobs.delivery");
            for (var op : reads)
                assertEquals("FORBIDDEN", assertThrows(Failure.class,
                        () -> handlers.get(op).handle(actor, op, job)).code);

            var draft = object().put("requestId", "save").put("expectedRevision", 0)
                    .put("agentId", "parent").put("draftId", "first").put("title", "draft");
            var agent = draft.putObject("config");
            agent.putArray("tools");
            agent.putArray("collaborators").addObject().put("agentId", "parent")
                    .put("basisId", "grant").put("version", 1).put("required", true);
            var save = handlers.get("agents.save");
            assertEquals(collaboration ? "COLLABORATION_CYCLE" : "FORBIDDEN",
                    assertThrows(Failure.class, () -> save.handle(actor, "agents.save", draft)).code);
            assertNull(
                    new ReleaseStore(db).read(new ReleaseStore.AgentGet(actor.tenant(), "parent")));
            agent.remove("collaborators");
            save.handle(actor, "agents.save", draft);
            assertEquals(
                    1,
                    new ReleaseStore(db)
                            .read(new ReleaseStore.AgentDraft(actor.tenant(), "first"))
                            .draft_rev());
        }
    }
}
