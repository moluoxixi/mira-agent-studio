package io.mira.platform;

import io.mira.platform.protocol.Failure;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

final class Workbench {
    private Workbench() {}

    record Asset(String type, String policy, byte[] bytes) {}

    static Asset asset(Path web, String path, String query) throws IOException {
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
        return new Asset(type, policy, bytes);
    }
}
