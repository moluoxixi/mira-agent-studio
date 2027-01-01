package io.mira.platform.core;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

public record ControlConfig(
        String installationId,
        Set<String> capabilities,
        boolean rehearsal,
        String verifier,
        Secrets secrets,
        JsonNode tenants,
        Map<String, String> environment) {

    public static final String BACKEND = "java";

    public static ControlConfig load(Path path, Map<String, String> env) throws IOException {
        var input = Json.object(Files.readAllBytes(path));
        var allowed = Set.of("schemaVersion", "dialect", "installationId", "keyEnv",
                "capabilities", "tenants", "rehearsal");
        input.fieldNames().forEachRemaining(name -> {
            if (!allowed.contains(name)) throw Failure.invalid();
        });
        if (!"DB03".equals(Fields.string(input, "schemaVersion"))
                || !"sqlite".equals(Fields.string(input, "dialect"))
                || !input.path("capabilities").isArray() || !input.path("tenants").isArray())
            throw Failure.invalid();
        String id = Fields.id(input, "installationId");
        String key = env.get(Fields.envName(input, "keyEnv"));
        if (key == null || !key.matches("[0-9a-f]{64}")) throw Failure.invalid();
        boolean rehearsal = input.has("rehearsal") && Fields.bool(input, "rehearsal");
        var domains = new TreeSet<String>();
        domains.add("core");
        for (var item : input.path("capabilities")) {
            if (!item.isTextual() || !item.textValue().matches("[a-z][a-z0-9_-]{0,63}")
                    || !domains.add(item.textValue())) throw Failure.invalid();
        }
        var tenants = new HashSet<String>();
        for (var tenant : input.path("tenants")) {
            if (!tenants.add(Fields.id(tenant, "tenant"))) throw Failure.invalid();
        }
        String verifier = Secrets.hash("DB03", BACKEND, "sqlite", id, Boolean.toString(rehearsal), key);
        String journal = env.get("MIRA_DB03_JOURNAL_KEY");
        if (journal != null) {
            if (!journal.matches("[0-9a-f]{64}") || key.equals(journal)) throw Failure.invalid();
            verifier = Secrets.hash(verifier, "journal", Secrets.hash(journal));
        }
        return new ControlConfig(id, Set.copyOf(domains), rehearsal, verifier,
                new Secrets(key), input.path("tenants"), env);
    }

    String capabilityList() {
        return String.join(",", new TreeSet<>(capabilities));
    }
}
