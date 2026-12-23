package io.mira.platform;

import static io.mira.platform.AuthorizationStore.*;
import static io.mira.platform.Fields.*;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.crypto.RSASSAVerifier;
import com.nimbusds.jose.jwk.JWKSet;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.HttpExchange;

import java.io.IOException;
import java.net.*;
import java.net.http.*;
import java.security.*;
import java.time.Duration;
import java.util.*;
import java.util.stream.Collectors;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

final class EnterpriseIdentity {
    final AuthorizationStore store;
    private final Deployment deployment;
    private final Database platform;
    private final HttpClient http =
            HttpClient.newBuilder()
                    .connectTimeout(Duration.ofSeconds(3))
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();
    private JWKSet cached;
    private long until;

    record Person(
            String actor,
            String subject,
            String sid,
            String session,
            long expires,
            long revision,
            boolean admin,
            String name,
            Set<String> actions) {}

    EnterpriseIdentity(AuthorizationStore store, Deployment deployment, Database platform) {
        this.store = store;
        this.deployment = deployment;
        this.platform = platform;
    }

    private String derive(String purpose, String state) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(
                    new SecretKeySpec(
                            string(store.config, "secret").getBytes(UTF_8), "HmacSHA256"));
            return encode(mac.doFinal((purpose + ":" + state).getBytes(UTF_8)));
        } catch (GeneralSecurityException e) {
            throw Failure.unavailable();
        }
    }

    private String cookie(HttpExchange req, String name) {
        String cookies = req.getRequestHeaders().getFirst("Cookie");
        if (cookies != null)
            for (String c : cookies.split(";"))
                if (c.strip().startsWith(name + "=")) return c.strip().substring(name.length() + 1);
        return "";
    }

    private void set(HttpExchange req, String name, String value, int ttl) {
        req.getResponseHeaders()
                .add(
                        "Set-Cookie",
                        name
                                + "="
                                + value
                                + "; Path=/; HttpOnly; Max-Age="
                                + ttl
                                + "; SameSite=Lax"
                                + (store.origin.startsWith("https:") ? "; Secure" : ""));
    }

    String session(HttpExchange req) {
        return hash(cookie(req, "mira_session"));
    }

    private static Map<String, String> decode(String query) {
        require(query != null && query.length() < 16384);
        var params = new HashMap<String, String>();
        for (String field : query.split("&")) {
            String[] pair = field.split("=", 2);
            require(
                    pair.length == 2
                            && params.put(
                                            URLDecoder.decode(pair[0], UTF_8),
                                            URLDecoder.decode(pair[1], UTF_8))
                                    == null);
        }
        return params;
    }

    private String form(Map<String, String> params) {
        return params.entrySet().stream()
                .map(e -> e.getKey() + "=" + URLEncoder.encode(e.getValue(), UTF_8))
                .collect(Collectors.joining("&"));
    }

    ObjectNode remote(String endpoint, String auth, String body, boolean urlencoded) {
        try {
            var b =
                    HttpRequest.newBuilder(URI.create(endpoint))
                            .timeout(
                                    Duration.ofSeconds(
                                            endpoint.startsWith(store.gateway + "/") ? 15 : 4));
            if (auth != null) b.header("Authorization", auth);
            if (body != null)
                b.header(
                                "Content-Type",
                                urlencoded
                                        ? "application/x-www-form-urlencoded"
                                        : "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(body));
            var result = http.send(b.build(), HttpResponse.BodyHandlers.ofByteArray());
            if (result.body().length > 1048576) throw Failure.unavailable();
            if (endpoint.equals(store.gateway + "/gateway/v1/invocations")
                    && Set.of(403, 429, 502, 503).contains(result.statusCode())
                    && "target_authorization_unavailable"
                            .equals(Json.object(result.body()).path("error").asText()))
                throw new Failure(503, "TARGET_AUTHORIZATION_UNAVAILABLE");
            if (result.statusCode() != 200)
                throw switch (result.statusCode()) {
                    case 403 -> Failure.forbidden();
                    case 404 -> Failure.invisible();
                    case 409 -> new Failure(409, "SUBMISSION_CONFLICT");
                    case 400 -> Failure.invalid();
                    default -> Failure.unavailable();
                };
            return Json.object(result.body());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw Failure.unavailable();
        } catch (IOException e) {
            throw Failure.unavailable();
        }
    }

    private String auth() {
        return basic(store.client, string(store.config, "secret"));
    }

    private ObjectNode discover() {
        var md = remote(store.issuer + "/.well-known/openid-configuration", null, null, false);
        allow(
                store.issuer.equals(string(md, "issuer"))
                        && md.path("code_challenge_methods_supported").isArray()
                        && md.path("code_challenge_methods_supported")
                                .valueStream()
                                .anyMatch(v -> "S256".equals(v.asText())));
        for (String k :
                List.of(
                        "authorization_endpoint",
                        "token_endpoint",
                        "userinfo_endpoint",
                        "jwks_uri")) {
            var u = URI.create(string(md, k));
            allow(
                    u.getRawQuery() == null
                            && u.getFragment() == null
                            && u.getUserInfo() == null
                            && (u.getScheme() + "://" + u.getRawAuthority()).equals(store.issuer));
        }
        return md;
    }

    Object begin(HttpExchange req, ObjectNode input) {
        input.fieldNames().forEachRemaining(k -> require(k.equals("code") || k.equals("returnTo")));
        require(!input.has("code") || string(input, "code").isEmpty());
        String dest = input.has("returnTo") ? string(input, "returnTo") : "home";
        require(Set.of("business", "chat", "tasks", "knowledge", "gateway", "home").contains(dest));
        var md = discover();
        String state = random(), browser = random();
        store.run("DELETE FROM login_transaction WHERE expires<=?", now());
        store.run(
                "INSERT INTO login_transaction VALUES(?,?,?,?,?,?,NULL)",
                hash(state),
                hash(browser),
                store.tenant,
                store.revision,
                dest,
                now() + 300);
        set(req, "mira_login_" + hash(state), browser, 300);
        return Map.of(
                "url",
                string(md, "authorization_endpoint")
                        + "?"
                        + form(
                                Map.of(
                                        "client_id",
                                        store.client,
                                        "response_type",
                                        "code",
                                        "redirect_uri",
                                        store.origin + "/api/oidc/callback",
                                        "scope",
                                        "openid",
                                        "state",
                                        state,
                                        "nonce",
                                        derive("nonce", state),
                                        "code_challenge",
                                        hash(derive("pkce", state)),
                                        "code_challenge_method",
                                        "S256")));
    }

    private synchronized JWKSet keys(boolean confirmedLogin) throws java.text.ParseException {
        if (confirmedLogin || cached == null || until <= now()) {
            cached =
                    JWKSet.parse(
                            remote(string(discover(), "jwks_uri"), null, null, false).toString());
            until = now() + 5;
        }
        return cached;
    }

    private JWTClaimsSet verify(String jwt, boolean confirmedLogin) {
        try {
            SignedJWT token = SignedJWT.parse(jwt);
            var header = token.getHeader();
            allow(
                    JWSAlgorithm.RS256.equals(header.getAlgorithm())
                            && header.getKeyID() != null
                            && !header.getKeyID().isBlank());
            var key = keys(confirmedLogin).getKeyByKeyId(header.getKeyID());
            allow(
                    key != null
                            && !key.isPrivate()
                            && token.verify(new RSASSAVerifier(key.toRSAKey())));
            JWTClaimsSet claims = token.getJWTClaimsSet();
            var audience = claims.getAudience();
            var azp = claims.getStringClaim("azp");
            allow(
                    store.issuer.equals(claims.getIssuer())
                            && audience.equals(List.of(store.client))
                            && (!claims.getClaims().containsKey("azp") || store.client.equals(azp))
                            && claims.getExpirationTime().toInstant().getEpochSecond() > now()
                            && claims.getIssueTime().toInstant().getEpochSecond() <= now()
                            && claims.getIssueTime().toInstant().getEpochSecond() >= now() - 300
                            && (claims.getNotBeforeTime() == null
                                    || claims.getNotBeforeTime().toInstant().getEpochSecond()
                                            <= now())
                            && claims.getSubject() != null
                            && claims.getStringClaim("sid") != null
                            && !claims.getStringClaim("sid").isBlank());
            return claims;
        } catch (Exception e) {
            throw Failure.forbidden();
        }
    }

    void callback(HttpExchange req) throws IOException {
        var params = decode(req.getRequestURI().getRawQuery());
        String state = params.getOrDefault("state", "");
        require(state.matches("[A-Za-z0-9_-]{43}"));
        var tx =
                store.row(
                        "UPDATE login_transaction SET claimed=? WHERE state=? AND browser=? AND"
                            + " tenant=? AND revision=? AND expires>? AND claimed IS NULL RETURNING"
                            + " destination",
                        now(),
                        hash(state),
                        hash(cookie(req, "mira_login_" + hash(state))),
                        store.tenant,
                        store.revision,
                        now());
        allow(
                tx != null
                        && params.containsKey("code")
                        && !params.containsKey("error")
                        && store.issuer.equals(params.getOrDefault("iss", store.issuer)));
        var md = discover();
        var pair =
                remote(
                        string(md, "token_endpoint"),
                        auth(),
                        form(
                                Map.of(
                                        "code",
                                        params.get("code"),
                                        "grant_type",
                                        "authorization_code",
                                        "code_verifier",
                                        derive("pkce", state),
                                        "redirect_uri",
                                        store.origin + "/api/oidc/callback")),
                        true);
        allow("Bearer".equals(string(pair, "token_type")));
        var claims = verify(string(pair, "id_token"), true);
        allow(derive("nonce", state).equals(claims.getClaim("nonce")));
        String sub = claims.getSubject(), sid = (String) claims.getClaim("sid");
        var info =
                remote(
                        string(md, "userinfo_endpoint"),
                        "Bearer " + string(pair, "access_token"),
                        null,
                        false);
        allow(sub.equals(string(info, "sub")));
        String actor =
                store.config
                        .path("subjects")
                        .valueStream()
                        .filter(p -> sub.equals(string(p, "sub")))
                        .findFirst()
                        .map(p -> id(p, "actor"))
                        .orElseThrow(Failure::forbidden);
        String value = random(), session = hash(value);
        var person =
                access(
                        object(
                                Map.of(
                                        "actor",
                                        actor,
                                        "subject",
                                        sub,
                                        "sid",
                                        sid,
                                        "session",
                                        session,
                                        "expires",
                                        now() + 28800,
                                        "access_revision",
                                        0)));
        store.transaction(
                () -> {
                    revoke(session(req));
                    store.run(
                            "INSERT INTO web_session VALUES(?,?,?,?,?,?,?,?,NULL,NULL)",
                            session,
                            store.tenant,
                            store.revision,
                            sub,
                            actor,
                            sid,
                            person.revision(),
                            person.expires());
                    return null;
                });
        set(req, "mira_session", value, 28800);
        req.getResponseHeaders().add("Location", "/#" + string(tx, "destination"));
        req.sendResponseHeaders(303, -1);
    }

    Deployment.Actor membership(String actor) {
        var member = deployment.principal(store.tenant, store.team, actor).actor();
        platform.transaction(
                () -> {
                    new Permissions(platform).authorize(member);
                    return null;
                });
        return member;
    }

    private ObjectNode iam(String op, ObjectNode row) {
        return remote(
                store.issuer + "/iam/v1/" + op,
                auth(),
                text(
                        Map.of(
                                "subject",
                                string(row, "subject"),
                                "appId",
                                store.client,
                                "tenant",
                                store.tenant,
                                "sid",
                                string(row, "sid"),
                                "profile",
                                "C",
                                "knownRevision",
                                row.path("access_revision").asLong())),
                false);
    }

    private Person access(ObjectNode row) {
        var g = iam("access/resolve", row);
        String sub = string(row, "subject"), actor = string(row, "actor");
        long rev = positive(g, "revision");
        allow(
                bool(g, "admitted")
                        && bool(g, "active")
                        && sub.equals(string(g, "subject"))
                        && store.issuer.equals(string(g, "issuer"))
                        && store.tenant.equals(string(g, "tenant"))
                        && store.client.equals(string(g, "appId"))
                        && "C".equals(string(g, "profile"))
                        && rev >= row.path("access_revision").asLong()
                        && positive(g, "issuedAt") <= now() + 1
                        && positive(g, "expiresAt") > now()
                        && positive(g, "expiresAt") - positive(g, "issuedAt") <= 5
                        && g.path("allow").isArray()
                        && g.path("deny").isArray());
        var member = membership(actor);
        Set<String> actions = new TreeSet<>();
        for (var item : g.get("allow")) {
            allow(item.isTextual());
            actions.add(item.asText());
        }
        for (var item : g.get("deny")) {
            allow(item.isTextual());
            actions.remove(item.asText());
        }
        return new Person(
                actor,
                sub,
                string(row, "sid"),
                string(row, "session"),
                positive(row, "expires"),
                rev,
                member.admin(),
                g.path("name").asText(actor),
                actions);
    }

    ObjectNode local(String session) {
        return store.row(
                "SELECT * FROM web_session WHERE session=? AND tenant=? AND revision=? AND revoked"
                        + " IS NULL AND expires>?",
                session,
                store.tenant,
                store.revision,
                now());
    }

    Person current(String session) {
        var row = local(session);
        if (row == null) throw new Failure(401, "UNAUTHENTICATED");
        try {
            Person p = access(row);
            if (local(session) == null) throw new Failure(401, "UNAUTHENTICATED");
            if (p.revision() > row.path("access_revision").asLong())
                store.run(
                        "UPDATE web_session SET access_revision=? WHERE session=? AND"
                                + " access_revision<?",
                        p.revision(),
                        session,
                        p.revision());
            return p;
        } catch (Failure e) {
            if (e.status == 403) revoke(session);
            throw e;
        }
    }

    private void revoke(String session) {
        store.run(
                "UPDATE web_session SET revoked=? WHERE session=? AND revoked IS NULL",
                now(),
                session);
    }

    Object logout(HttpExchange req) {
        String session = session(req);
        var row = local(session);
        revoke(session);
        set(req, "mira_session", "", 0);
        boolean ended = false;
        if (row != null)
            try {
                iam("logout", row);
                ended = true;
            } catch (RuntimeException ignored) {
            }
        return Map.of("ok", true, "upstream", ended, "global", false);
    }

    Object backchannel(String raw) {
        var signed = decode(raw).get("logout_token");
        var token = verify(signed, false);
        allow(
                token.getJWTID() != null
                        && token.getJWTID().matches("[A-Za-z0-9_-]{1,96}")
                        && token.getSubject().matches("[A-Za-z0-9_-]{1,96}")
                        && !token.getClaim("sid").toString().isEmpty()
                        && token.getClaim("events") instanceof Map<?, ?> events
                        && events.get("http://schemas.openid.net/event/backchannel-logout")
                                instanceof Map<?, ?>
                        && !token.getClaims().containsKey("nonce"));
        store.transaction(
                () -> {
                    String source = "logout:" + store.issuer + ":" + store.client;
                    var prior =
                            store.row(
                                    "SELECT digest FROM authority_event WHERE source=? AND id=?",
                                    source,
                                    token.getJWTID());
                    if (prior != null) {
                        if (!hash(signed).equals(prior.path("digest").asText()))
                            throw new Failure(409, "SUBMISSION_CONFLICT");
                        return null;
                    }
                    store.run(
                            "INSERT INTO authority_event VALUES(?,?,?,?)",
                            source,
                            token.getJWTID(),
                            hash(signed),
                            now());
                    store.run(
                            "UPDATE web_session SET revoked=? WHERE tenant=? AND revision=? AND"
                                    + " subject=? AND sid=?",
                            now(),
                            store.tenant,
                            store.revision,
                            token.getSubject(),
                            token.getClaim("sid"));
                    return null;
                });
        return Map.of("ok", true);
    }
}
