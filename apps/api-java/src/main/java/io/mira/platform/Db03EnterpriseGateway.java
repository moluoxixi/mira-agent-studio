package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.Headers;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;

/** Installation credentials remain outside the tenant database and user-facing responses. */
final class Db03EnterpriseGateway {
    private final String tenant;
    private final String client;
    private final String origin;
    private final String outbound;
    private final byte[] inbound;
    private final HttpClient http = HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NEVER)
            .connectTimeout(Duration.ofSeconds(3)).build();

    static Map<String, Db03EnterpriseGateway> load(Db03Config config) {
        String file = config.environment().get("MIRA_DB03_GATEWAY_CONFIG");
        if (file == null) return Map.of();
        Path path = Path.of(file);
        try {
            if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
                    || Files.getPosixFilePermissions(path).stream().anyMatch(p -> !p.name().startsWith("OWNER_")))
                throw Failure.unavailable();
            var root = Json.object(Files.readAllBytes(path));
            JsonNode entries;
            if (root.has("installations")) {
                Fields.shape(root, "installations");
                entries = root.path("installations");
                if (!entries.isArray() || entries.isEmpty() || entries.size() > config.tenants().size())
                    throw Failure.invalid();
            } else entries = JsonNodeFactory.instance.arrayNode().add(root);
            var tenants = new HashSet<String>();
            for (var tenant : config.tenants()) tenants.add(Fields.id(tenant, "tenant"));
            var endpoints = new HashMap<String, Db03EnterpriseGateway>();
            var origins = new HashSet<String>();
            var keys = new HashSet<String>();
            for (var entry : entries) {
                String tenant = Fields.id(entry, "tenant");
                if (!tenants.remove(tenant) || !keys.add(Fields.id(entry, "gatewayKey"))
                        || !keys.add(Fields.id(entry, "callbackKey"))) throw Failure.invalid();
                var gateway = new Db03EnterpriseGateway(entry);
                URI url = URI.create(gateway.origin());
                int port = url.getPort() < 0 ? ("https".equals(url.getScheme()) ? 443 : 80) : url.getPort();
                if (port < 1 || port > 65535 || !origins.add(url.getScheme() + "://"
                        + url.getHost().toLowerCase(Locale.ROOT) + ":" + port)) throw Failure.invalid();
                endpoints.put(tenant, gateway);
            }
            return Map.copyOf(endpoints);
        } catch (IOException | IllegalArgumentException e) {
            throw Failure.unavailable();
        }
    }

    private Db03EnterpriseGateway(JsonNode config) {
        Fields.shape(config, "tenant", "clientId", "gateway", "gatewayKey", "callbackKey");
        tenant = Fields.id(config, "tenant");
        client = Fields.id(config, "clientId");
        origin = Fields.string(config, "gateway");
        URI target = URI.create(origin);
        if (target.getHost() == null || target.getUserInfo() != null
                || !origin.equals(target.getScheme() + "://" + target.getRawAuthority())
                || !("https".equals(target.getScheme()) || ("http".equals(target.getScheme())
                && "127.0.0.1".equals(target.getHost())))) throw Failure.invalid();
        String gatewayKey = Fields.id(config, "gatewayKey");
        String callbackKey = Fields.id(config, "callbackKey");
        if (gatewayKey.length() != 43 || callbackKey.length() != 43 || gatewayKey.equals(callbackKey))
            throw Failure.invalid();
        outbound = basic(gatewayKey);
        inbound = basic(callbackKey).getBytes(StandardCharsets.UTF_8);
    }

    private String basic(String key) {
        return "Basic " + Base64.getEncoder().encodeToString((client + ":" + key).getBytes(StandardCharsets.UTF_8));
    }

    String tenant() { return tenant; }
    String client() { return client; }
    String origin() { return origin; }

    boolean accepts(Headers headers) {
        var values = headers.get("Authorization");
        return !headers.containsKey("Origin") && values != null && values.size() == 1
                && MessageDigest.isEqual(inbound, values.getFirst().getBytes(StandardCharsets.UTF_8));
    }

    static String digest(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(HexFormat.of().parseHex(Secrets.hash(bytes)));
    }

    ObjectNode context(Db03Actor actor) {
        if (!tenant.equals(actor.tenant()) || actor.space() == null) throw Failure.forbidden();
        return JsonNodeFactory.instance.objectNode().put("tenant", tenant).put("space", actor.space())
                .put("actor", actor.actor()).put("session", digest(Json.bytes(actor.sessionId())));
    }

    ObjectNode post(String path, byte[] body) {
        var request = HttpRequest.newBuilder(URI.create(origin + "/gateway/v1/" + path))
                .header("Authorization", outbound).header("Content-Type", "application/json")
                .timeout(Duration.ofSeconds(20)).POST(HttpRequest.BodyPublishers.ofByteArray(body)).build();
        try {
            var response = http.send(request, HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() != 200) {
                throw switch (response.statusCode()) {
                    case 400 -> Failure.invalid();
                    case 403 -> Failure.forbidden();
                    case 404 -> Failure.invisible();
                    case 409 -> new Failure(409, "REVISION_CONFLICT");
                    default -> Failure.fromUpstream(response.statusCode());
                };
            }
            if (response.body().length > 1_048_576) throw Failure.malformed();
            return Json.object(response.body());
        } catch (IOException e) {
            throw Failure.unavailable();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw Failure.unavailable();
        }
    }
}
