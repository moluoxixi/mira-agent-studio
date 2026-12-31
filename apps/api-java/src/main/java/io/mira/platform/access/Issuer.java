package io.mira.platform.access;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.fasterxml.jackson.databind.JsonNode;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JOSEObjectType;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.proc.DefaultJOSEObjectTypeVerifier;
import com.nimbusds.jwt.SignedJWT;

import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.BoundedJson;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.text.ParseException;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;

public final class Issuer {
    record Rights(long revision, long until, String grants) {}

    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER).build();
    private final JsonNode config;
    private final String tenant;
    private final String auth;
    private final String profile;
    public final String issuer;
    final String origin;
    public final String client;
    public final String binding;
    private JWKSet keys;
    private long refreshAt;

    Issuer(ControlConfig deployment, JsonNode item) {
        tenant = Fields.id(item, "tenant");
        config = item.path("oidc");
        issuer = trustedOrigin(Fields.string(config, "issuer"), deployment.rehearsal());
        origin = trustedOrigin(Fields.string(config, "origin"), deployment.rehearsal());
        client = Fields.id(config, "client");
        profile = Fields.choice(config, "profile", "B", "C");
        binding = Secrets.hash(tenant, Secrets.digest(config));
        String secret = deployment.environment().get(Fields.envName(config, "secretEnv"));
        if (!Fields.token(secret) || secret.length() < 32) throw Failure.invalid();
        auth = "Basic " + Base64.getEncoder().encodeToString((client + ":" + secret).getBytes(UTF_8));
    }

    private static String trustedOrigin(String value, boolean local) {
        URI uri = URI.create(value);
        if (uri.getHost() == null || uri.getRawUserInfo() != null
                || !value.equals(uri.getScheme() + "://" + uri.getRawAuthority())
                || !("https".equals(uri.getScheme())
                    || local && "http".equals(uri.getScheme()) && "127.0.0.1".equals(uri.getHost())))
            throw Failure.invalid();
        return value;
    }

    static String form(Map<String, String> fields) {
        return fields.entrySet().stream()
                .map(e -> e.getKey() + "=" + URLEncoder.encode(e.getValue(), UTF_8))
                .collect(Collectors.joining("&"));
    }

    static void allow(boolean condition) {
        if (!condition) throw Failure.forbidden();
    }

    private JsonNode remote(String endpoint, String authorization, String body, boolean form) {
        URI uri = URI.create(endpoint);
        allow((uri.getScheme() + "://" + uri.getRawAuthority()).equals(issuer)
                && uri.getRawUserInfo() == null && uri.getRawQuery() == null && uri.getFragment() == null);
        var request = HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(4));
        if (authorization != null) request.header("Authorization", authorization);
        if (body != null) request.header("Content-Type", form
                ? "application/x-www-form-urlencoded" : "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body));
        return BoundedJson.sendIdentity(HTTP, request.build(), 4000);
    }

    private JsonNode metadata() {
        var md = remote(issuer + "/.well-known/openid-configuration", null, null, false);
        allow(issuer.equals(md.path("issuer").textValue())
                && md.path("code_challenge_methods_supported").isArray()
                && md.path("code_challenge_methods_supported").valueStream().anyMatch(v -> "S256".equals(v.textValue())));
        for (String key : List.of("authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri")) {
            URI uri = URI.create(Fields.string(md, key));
            allow((uri.getScheme() + "://" + uri.getRawAuthority()).equals(issuer)
                    && uri.getRawQuery() == null && uri.getFragment() == null && uri.getRawUserInfo() == null);
        }
        return md;
    }

    String authorize(String state, String nonce, String challenge) {
        return Fields.string(metadata(), "authorization_endpoint") + "?" + form(Map.of(
                "client_id", client, "response_type", "code", "redirect_uri", origin + "/api/oidc/callback",
                "scope", "openid", "state", state, "nonce", nonce, "code_challenge", challenge,
                "code_challenge_method", "S256"));
    }

    private synchronized NimbusJwtDecoder decoder(String kid, String uri, boolean logout)
            throws ParseException, JOSEException {
        long now = System.currentTimeMillis();
        if (keys == null || refreshAt <= now || keys.getKeyByKeyId(kid) == null) {
            keys = JWKSet.parse(remote(uri, null, null, false).toString());
            refreshAt = now + 60_000;
        }
        var candidates = keys.getKeys().stream().filter(key -> kid.equals(key.getKeyID())).toList();
        allow(candidates.size() == 1);
        var key = candidates.getFirst();
        allow(!key.isPrivate() && (key.getKeyUse() == null || KeyUse.SIGNATURE.equals(key.getKeyUse()))
                && (key.getAlgorithm() == null || JWSAlgorithm.RS256.equals(key.getAlgorithm())));
        var decoder = NimbusJwtDecoder.withPublicKey(key.toRSAKey().toRSAPublicKey());
        if (logout)
            decoder.jwtProcessorCustomizer(
                    processor ->
                            processor.setJWSTypeVerifier(
                                    new DefaultJOSEObjectTypeVerifier<>(
                                            new JOSEObjectType("logout+jwt"))));
        return decoder.build();
    }

    private Jwt verify(String token, String uri, boolean logout) {
        try {
            var header = SignedJWT.parse(token).getHeader();
            allow(JWSAlgorithm.RS256.equals(header.getAlgorithm())
                    && header.getKeyID() != null && !header.getKeyID().isBlank());
            Jwt jwt = decoder(header.getKeyID(), uri, logout).decode(token);
            Instant now = Instant.now();
            var issuedAt = jwt.getIssuedAt();
            var expiresAt = jwt.getExpiresAt();
            allow(issuer.equals(jwt.getClaimAsString("iss"))
                    && jwt.getAudience().equals(List.of(client))
                    && (!jwt.hasClaim("azp") || client.equals(jwt.getClaimAsString("azp")))
                    && expiresAt != null && expiresAt.isAfter(now)
                    && issuedAt != null && !issuedAt.isAfter(now)
                    && !issuedAt.isBefore(now.minusSeconds(300))
                    && (!jwt.hasClaim("nbf") || !jwt.getClaimAsInstant("nbf").isAfter(now))
                    && jwt.getSubject() != null && !jwt.getSubject().isBlank()
                    && jwt.getClaim("sid") instanceof String sid && !sid.isBlank() && sid.length() <= 160);
            return jwt;
        } catch (Failure error) {
            throw error;
        } catch (ParseException | JOSEException | RuntimeException error) {
            throw Failure.forbidden();
        }
    }

    Jwt logoutToken(String token) {
        var jwt = verify(token, Fields.string(metadata(), "jwks_uri"), true);
        allow(!jwt.hasClaim("nonce") && jwt.getId() != null && !jwt.getId().isBlank()
                && jwt.getClaim("events") instanceof Map<?, ?> events && events.size() == 1
                && events.get("http://schemas.openid.net/event/backchannel-logout") instanceof Map<?, ?> event
                && event.isEmpty());
        return jwt;
    }

    Jwt redeem(String code, String verifier, String nonceHash) {
        var md = metadata();
        var pair = remote(Fields.string(md, "token_endpoint"), auth, form(Map.of(
                "code", code, "grant_type", "authorization_code", "code_verifier", verifier,
                "redirect_uri", origin + "/api/oidc/callback")), true);
        allow("Bearer".equals(pair.path("token_type").textValue()));
        var jwt = verify(Fields.string(pair, "id_token"), Fields.string(md, "jwks_uri"), false);
        allow(jwt.getClaim("nonce") instanceof String nonce && Secrets.hash(nonce).equals(nonceHash));
        var info = remote(Fields.string(md, "userinfo_endpoint"),
                "Bearer " + Fields.string(pair, "access_token"), null, false);
        allow(jwt.getSubject().equals(info.path("sub").textValue()));
        return jwt;
    }

    private JsonNode iam(String operation, String subject, String sid, long revision) {
        byte[] bytes = Json.bytes(Map.of("subject", subject, "appId", client,
                "tenant", tenant, "sid", sid, "profile", profile, "knownRevision", revision));
        return remote(issuer + "/iam/v1/" + operation, auth, new String(bytes, UTF_8), false);
    }

    String logout(String subject, String sid) {
        var result = iam("logout", subject, sid, 0);
        if (!"application_device".equals(result.path("ended").textValue())) throw Failure.malformed();
        // Revocation has succeeded. Single sign-out, if available, is a separate
        // browser choice at the same issuer, never a server-side request.
        try {
            String endpoint = metadata().path("end_session_endpoint").textValue();
            if (endpoint == null || !endpoint.startsWith(issuer + "/")) return null;
            var uri = URI.create(endpoint);
            if (uri.getRawQuery() != null || uri.getRawFragment() != null || uri.getRawUserInfo() != null
                    || !(uri.getScheme() + "://" + uri.getRawAuthority()).equals(issuer)) return null;
            return endpoint;
        } catch (Failure | IllegalArgumentException unavailable) {
            return null;
        }
    }

    public JsonNode assignment(String space, String assignment) {
        byte[] body = Json.bytes(Map.of("tenant", tenant, "team", space, "assignment", assignment));
        return remote(issuer + "/iam/v1/assignments/resolve", auth, new String(body, UTF_8), false);
    }

    private static void add(Set<String> actions, JsonNode values) {
        allow(values.isArray() && values.size() <= 2048);
        values.forEach(value -> {
            allow(value.isTextual() && value.textValue().matches("[a-zA-Z0-9._:-]{1,128}"));
            actions.add(value.textValue());
        });
    }

    Rights rights(String subject, String sid, long revision) {
        var grant = iam("access/resolve", subject, sid, revision);
        long rev = Fields.positive(grant, "revision");
        long start = Fields.positive(grant, "issuedAt");
        long end = Fields.positive(grant, "expiresAt");
        long now = Instant.now().getEpochSecond();
        allow(Fields.bool(grant, "admitted") && Fields.bool(grant, "active")
                && subject.equals(Fields.string(grant, "subject"))
                && issuer.equals(Fields.string(grant, "issuer"))
                && tenant.equals(Fields.string(grant, "tenant"))
                && client.equals(Fields.string(grant, "appId"))
                && profile.equals(Fields.string(grant, "profile")) && rev >= revision
                && start <= now + 1 && end > now && end > start && end - start <= 300
                && (!grant.has("complete") || Fields.bool(grant, "complete"))
                && (!grant.has("parts") || Fields.positive(grant, "parts") == 1)
                && !grant.hasNonNull("next"));
        var allowed = new TreeSet<String>();
        var denied = new TreeSet<String>();
        if ("B".equals(profile)) {
            var roles = new TreeSet<String>();
            add(roles, grant.path("roles"));
            var mapping = config.path("roleMap");
            for (String role : roles)
                if (mapping.has(role)) add(allowed, mapping.path(role));
        } else add(allowed, grant.path("allow"));
        add(denied, grant.path("deny"));
        allowed.removeAll(denied);
        allow(allowed.remove("app.enter"));
        return new Rights(rev, end * 1000, String.join(",", allowed));
    }
}
