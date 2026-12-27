package io.mira.platform;

import static io.mira.platform.DomainInput.object;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.protocol.Failure;

import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

final class Db03JobAccessTest {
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
        var config = Db03Config.load(Files.writeString(folder.resolve("profile.json"), profile),
                Map.of("DATA", "a".repeat(64), "USER", token));
        try (var db = Database.open(Db03InstallationTest.CONTRACT, folder.resolve("jobs.db"), config)) {
            var access = new Db03Access(db, config);
            var budget = new Db03Budget(db, access);
            var handlers = new HashMap<String, Db03Http.Handler>();
            Db03Business.register(db, access, budget, null, new Db03Runtime(db, access, budget),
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
            assertNull(db.release.read(new ReleaseStore.AgentGet(actor.tenant(), "parent")));
            agent.remove("collaborators");
            save.handle(actor, "agents.save", draft);
            assertEquals(1, db.release.read(new ReleaseStore.AgentDraft(actor.tenant(), "first")).draft_rev());
        }
    }
}
