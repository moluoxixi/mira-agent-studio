package io.mira.platform;

import static io.mira.platform.Fields.*;

import com.fasterxml.jackson.databind.JsonNode;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Trusted, atomically replaced installation data. A failed reload never falls back to old rights.
 */
final class Deployment {
    record Actor(String tenant, String team, String actor, boolean admin, boolean read) {
        String accountId() {
            return Secrets.hash(tenant, actor);
        }

        String aad(String citationId) {
            return String.join("\n", tenant, team, actor, citationId);
        }
    }

    record Source(
            String tenant,
            String id,
            String provider,
            String dataset,
            String url,
            String tokenEnv,
            String namespace,
            String owner,
            List<String> scopes,
            String proof,
            long expiresAt,
            String credentialHash,
            boolean browse) {
        String originHash() {
            return Secrets.hash(provider, namespace, owner, dataset);
        }

        String receiver() {
            return String.join(
                            "\n",
                            originHash(),
                            url,
                            tokenEnv,
                            proof,
                            Long.toString(expiresAt),
                            String.join("\n", scopes),
                            credentialHash)
                    + (browse ? "\nbrowse" : "");
        }

        String receiverKey() {
            return Secrets.hash(receiver());
        }

        List<String> scopeHashes() {
            return scopes.stream().map(Secrets::hash).sorted().toList();
        }

        String mode() {
            return "direct";
        }
    }

    record Session(Actor actor, Map<String, Source> sources, int timeoutMs) {}

    private record Snapshot(
            String keyEnv,
            int timeout,
            Map<String, Actor> actors,
            Map<String, Map<String, Source>> sources) {}

    private final Path config;
    private final Map<String, String> env;
    final String keyName;
    final String keyHash;
    final Secrets secrets;

    Deployment(Path config, Map<String, String> env) {
        this.config = config;
        this.env = Map.copyOf(env);
        this.keyName = read().keyEnv();
        String key = this.env.get(keyName);
        if (key == null || !key.matches("[a-f0-9]{64}")) throw Failure.unavailable();
        keyHash = Secrets.hash(key);
        secrets = new Secrets(key);
    }

    List<Actor> directoryActors(String tenant) {
        Snapshot snapshot = read();
        if (!keyName.equals(snapshot.keyEnv)) throw Failure.unavailable();
        return snapshot.actors.values().stream().filter(a -> a.tenant().equals(tenant)).toList();
    }

    // Resolve only identities already established by server-owned facts, never request fields.
    Session principal(String tenant, String team, String id) {
        Snapshot snapshot = read();
        if (!keyName.equals(snapshot.keyEnv)) throw Failure.unavailable();
        Actor actor =
                snapshot.actors.values().stream()
                        .filter(
                                a ->
                                        a.tenant.equals(tenant)
                                                && a.team.equals(team)
                                                && a.actor.equals(id))
                        .findFirst()
                        .orElseThrow(Failure::forbidden);
        return new Session(
                actor, snapshot.sources.getOrDefault(tenant, Map.of()), snapshot.timeout);
    }

    void authorizeNode(String bearer, String name) {
        Snapshot snapshot = read();
        String value = env.get(name);
        if (!keyName.equals(snapshot.keyEnv)
                || value == null
                || !value.matches("[!-~]{32,}")
                || value.equals(env.get(keyName))
                || snapshot.actors.containsKey(Secrets.hash(value))
                || snapshot.sources.values().stream()
                        .flatMap(mapping -> mapping.values().stream())
                        .anyMatch(s -> value.equals(env.get(s.tokenEnv()))))
            throw Failure.unavailable();
        if (bearer == null
                || !bearer.startsWith("Bearer ")
                || !Secrets.hash(bearer.substring(7)).equals(Secrets.hash(value)))
            throw new Failure(401, "UNAUTHENTICATED");
    }

    private final ThreadLocal<Actor> request = new ThreadLocal<>();

    <T> T withIdentity(
            String tenant, String team, String actor, java.util.function.Supplier<T> handler) {
        request.set(principal(tenant, team, actor).actor());
        try {
            return handler.get();
        } finally {
            request.remove();
        }
    }

    Session authenticate(String bearer) {
        Actor local = request.get();
        if (local != null && "Session".equals(bearer))
            return principal(local.tenant(), local.team(), local.actor());
        if (bearer == null || !bearer.startsWith("Bearer ") || bearer.length() < 39)
            throw new Failure(401, "UNAUTHENTICATED");
        Snapshot snapshot = read();
        if (!keyName.equals(snapshot.keyEnv)) throw Failure.unavailable();
        Actor actor = snapshot.actors.get(Secrets.hash(bearer.substring(7)));
        if (actor == null) throw new Failure(401, "UNAUTHENTICATED");
        return new Session(
                actor, snapshot.sources.getOrDefault(actor.tenant, Map.of()), snapshot.timeout);
    }

    String credential(Source source) {
        String key = env.get(source.tokenEnv);
        if (!token(key)) throw Failure.unavailable();
        return key;
    }

    boolean usable(Source source) {
        return source != null
                && System.currentTimeMillis() < source.expiresAt
                && token(env.get(source.tokenEnv));
    }

    private Snapshot read() {
        try {
            JsonNode cfg = Json.object(Files.readAllBytes(config));
            shape(cfg, "version", "keyEnv", "timeoutMs", "allowLoopback", "actors", "sources");
            String key = envName(cfg, "keyEnv");
            boolean loopback = bool(cfg, "allowLoopback");
            long timeout = positive(cfg, "timeoutMs");
            if (positive(cfg, "version") != 1
                    || timeout < 100
                    || timeout > 30000
                    || !cfg.get("actors").isArray()
                    || !cfg.get("sources").isArray()) throw Failure.invalid();

            Map<String, Actor> actors = new HashMap<>();
            var identities = new HashSet<String>();
            for (JsonNode item : cfg.get("actors")) {
                shape(item, "tenant", "team", "actor", "tokenEnv", "admin", "read");
                Actor actor =
                        new Actor(
                                local(item, "tenant"),
                                local(item, "team"),
                                id(item, "actor"),
                                bool(item, "admin"),
                                bool(item, "read"));
                String value = env.get(envName(item, "tokenEnv"));
                if (!identities.add(String.join("\n", actor.tenant, actor.team, actor.actor)))
                    throw Failure.invalid();
                if (!token(value)
                        || value.length() < 32
                        || value.equals(env.get(key))
                        || actors.putIfAbsent(Secrets.hash(value), actor) != null)
                    throw Failure.invalid();
            }

            Map<String, Map<String, Source>> sources = new HashMap<>();
            Map<String, String> credentialTenants = new HashMap<>();
            for (JsonNode item : cfg.get("sources")) {
                boolean browse = item.has("browse") && bool(item, "browse");
                if (browse && !List.of("ragflow", "dify").contains(id(item, "provider")))
                    throw Failure.invalid();
                var fields =
                        new java.util.ArrayList<>(
                                List.of(
                                        "tenant",
                                        "id",
                                        "provider",
                                        "dataset",
                                        "url",
                                        "tokenEnv",
                                        "namespace",
                                        "owner",
                                        "scopes",
                                        "proof",
                                        "expiresAt"));
                if (item.has("browse")) fields.add("browse");
                shape(item, fields.toArray(String[]::new));
                JsonNode range = item.get("scopes");
                if (!range.isArray() || range.isEmpty()) throw Failure.invalid();
                TreeSet<String> scopes = new TreeSet<>();
                for (JsonNode scope : range) {
                    if (!scope.isTextual()
                            || !scope.textValue().matches("[a-zA-Z0-9_-]{1,96}")
                            || !scopes.add(scope.textValue())) throw Failure.invalid();
                }
                String tokenName = envName(item, "tokenEnv");
                String value = env.get(tokenName);
                Source source =
                        new Source(
                                local(item, "tenant"),
                                id(item, "id"),
                                id(item, "provider"),
                                id(item, "dataset"),
                                endpoint(string(item, "url"), loopback),
                                tokenName,
                                id(item, "namespace"),
                                id(item, "owner"),
                                List.copyOf(scopes),
                                id(item, "proof"),
                                positive(item, "expiresAt"),
                                token(value) ? Secrets.hash(value) : "",
                                browse);
                if (value != null
                        && (value.equals(env.get(key)) || actors.containsKey(Secrets.hash(value))))
                    throw Failure.invalid();
                if (token(value)) {
                    String owner = source.tenant;
                    String prior = credentialTenants.putIfAbsent(source.credentialHash, owner);
                    if (prior != null && !prior.equals(owner)) throw Failure.invalid();
                }
                if (sources.computeIfAbsent(source.tenant, ignored -> new TreeMap<>())
                                .putIfAbsent(source.id, source)
                        != null) throw Failure.invalid();
            }
            return new Snapshot(key, (int) timeout, actors, sources);
        } catch (IOException | IllegalArgumentException | Failure e) {
            throw Failure.unavailable();
        }
    }

    private static String endpoint(String value, boolean loopback) {
        URI url = URI.create(value);
        boolean test =
                loopback
                        && value.matches("http://127\\.0\\.0\\.1:[1-9][0-9]*(?:/.*)?")
                        && url.getPort() > 0
                        && "127.0.0.1".equals(url.getHost());
        if ((!test && !"https".equalsIgnoreCase(url.getScheme()))
                || url.getHost() == null
                || url.getUserInfo() != null
                || url.getRawQuery() != null
                || url.getRawFragment() != null
                || url.getPort() > 65535
                || url.getPort() == 0
                || url.getAuthority().endsWith(":")
                || value.chars().anyMatch(c -> Character.isSpaceChar(c) || c == '\ufeff'))
            throw Failure.invalid();
        for (String part : url.getPath().split("/")) {
            if (part.equals(".") || part.equals("..") || part.indexOf('\\') >= 0)
                throw Failure.invalid();
        }
        return value;
    }
}
