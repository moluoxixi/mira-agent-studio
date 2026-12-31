package io.mira.platform.http;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

final class Workbench {
    private static final Pattern FINGERPRINT = Pattern.compile("assets/[a-zA-Z0-9_.-]+-[a-zA-Z0-9_-]{8}[.](m?js|css)");
    private final Path web;
    private final Set<String> immutable;

    Workbench(Path web) {
        this.web = web;
        immutable = buildAssets(web);
    }

    // Read once per installation. A filename alone cannot distinguish a build output from a loose file.
    private static Set<String> buildAssets(Path web) {
        try {
            Path manifest = web.toRealPath().resolve(".vite/manifest.json");
            if (!Files.isRegularFile(manifest) || !manifest.toRealPath().equals(manifest)) return Set.of();
            var files = new HashSet<String>();
            for (var chunk : Json.object(Files.readAllBytes(manifest))) {
                if (!chunk.path("file").isTextual() || (chunk.has("css") && !chunk.path("css").isArray()))
                    return Set.of();
                files.add(chunk.path("file").asText());
                for (var css : chunk.path("css")) files.add(css.asText());
            }
            files.removeIf(file -> !FINGERPRINT.matcher(file).matches());
            return Set.copyOf(files);
        } catch (IOException unavailable) {
            return Set.of();
        }
    }

    record Asset(String type, String policy, byte[] bytes, boolean immutable) {}

    Asset asset(String path, String query) throws IOException {
        String file = "/".equals(path) ? "index.html" : path.substring(1);
        if (!file.matches("index[.]html|site-frame[.]html|mira[.]svg|assets/[a-zA-Z0-9_.-]+[.](m?js|css)")
                || query != null)
            throw Failure.invisible();
        Path asset = web.resolve(file);
        if (!Files.isRegularFile(asset) || !asset.toRealPath().equals(web.toRealPath().resolve(file)))
            throw Failure.invisible();
        String type = file.endsWith("js") ? "text/javascript"
                : file.endsWith(".css") ? "text/css"
                : file.endsWith(".svg") ? "image/svg+xml" : "text/html";
        byte[] bytes = Files.readAllBytes(asset);
        String policy = "site-frame.html".equals(file)
                ? "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; frame-src 'self'; "
                        + "base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; "
                        + "script-src 'unsafe-inline'"
                : "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                        + "object-src 'none'; frame-ancestors 'none'; base-uri 'none'";
        return new Asset(type, policy, bytes, immutable.contains(file));
    }
}
