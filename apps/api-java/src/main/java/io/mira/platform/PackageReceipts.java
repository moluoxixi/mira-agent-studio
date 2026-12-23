package io.mira.platform;

import io.mira.platform.knowledge.Products;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Stable within a build even if the jar is repacked. Never use the contract label as a build hash.
 */
final class PackageReceipts {
    record Receipt(String build, boolean configured) {}

    private PackageReceipts() {}

    static Map<String, Receipt> load(Path folder, Products products) throws IOException {
        var names = new ArrayList<>(products.installed());
        String allow = System.getenv("MIRA_KB_PACKAGES");
        List<String> selected = allow == null ? names : List.of(allow.split(",", -1));
        if (new HashSet<>(selected).size() != selected.size() || !names.containsAll(selected))
            throw new IOException("Invalid knowledge package selection");

        var result = new TreeMap<String, Receipt>();
        String common = Secrets.hash(Files.readAllBytes(folder.resolve("statements.sql")));
        for (String name : names) {
            var hashes = new ArrayList<>(List.of("java-package-v1", name, common));
            var components = new TreeMap<String, String>();
            include(components, Json.class);
            include(components, Deployment.class);
            include(components, Secrets.class);
            include(components, Fields.class);
            include(components, Knowledge.class);
            include(components, KnowledgeStore.class);
            for (var type : products.components(name)) include(components, type);
            hashes.addAll(components.values());
            result.put(
                    name,
                    new Receipt(
                            Secrets.hash(hashes.toArray(String[]::new)), selected.contains(name)));
        }
        return Map.copyOf(result);
    }

    private static void include(Map<String, String> hashes, Class<?> type) throws IOException {
        try (var stream =
                type.getResourceAsStream("/" + type.getName().replace('.', '/') + ".class")) {
            if (stream == null) throw new IOException("Missing adapter class");
            hashes.put(type.getName(), Secrets.hash(stream.readAllBytes()));
        }
        for (var child : type.getDeclaredClasses()) include(hashes, child);
    }
}
