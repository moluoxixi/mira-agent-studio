package io.mira.platform;

import static io.mira.platform.Db03Http.single;
import static io.mira.platform.Db03Issuer.allow;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.fasterxml.jackson.databind.JsonNode;
import com.nimbusds.jwt.SignedJWT;
import com.sun.net.httpserver.Headers;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.io.IOException;
import java.net.URLDecoder;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class Db03Identity {
    private static final SecureRandom RANDOM = new SecureRandom();
    private final Database db;
    private final Db03Access access;

    Db03Identity(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    private static String random() {
        byte[] value = new byte[32];
        RANDOM.nextBytes(value);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }

    private static void set(Db03Http exchange, String name, String value, int ttl, Db03Issuer issuer) {
        exchange.response.addHeader("Set-Cookie", name + "=" + value
                + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + ttl
                + (issuer.origin.startsWith("https:") ? "; Secure" : ""));
    }

    private static String sessionName(Db03Issuer issuer) {
        return issuer.origin.startsWith("https:") ? "__Host-mira" : "mira_db03";
    }

    private static String cookie(Headers headers, String name) {
        String header = single(headers, "Cookie");
        if (header == null) return null;
        String result = null;
        for (String value : header.split(";")) {
            if (!value.strip().startsWith(name + "=")) continue;
            if (result != null) throw Db03Access.unauthorized();
            result = value.strip().substring(name.length() + 1);
        }
        return result;
    }

    String cookieValue(Db03Http exchange) {
        String secure = cookie(exchange.headers, "__Host-mira");
        String local = cookie(exchange.headers, "mira_db03");
        if (secure != null && local != null || local != null && !access.rehearsal())
            throw Db03Access.unauthorized();
        return secure != null ? secure : local;
    }

    private static void sameOrigin(Db03Http exchange, Db03Issuer issuer) {
        String origin = single(exchange.headers, "Origin");
        if (!issuer.origin.equals(origin)) throw Failure.forbidden();
    }

    boolean tenantChoice(Db03Actor actor, String action) {
        if (!action.startsWith("tenant.switch.") || actor.node() || actor.sessionId().startsWith("w-")) return false;
        String target = action.substring("tenant.switch.".length());
        var from = access.providers.get(actor.tenant());
        var to = access.providers.get(target);
        if (from == null || to == null || actor.tenant().equals(target) || !from.origin.equals(to.origin)) return false;
        var binding = db.access.read(new AccessStore.IdentityBinding(target));
        return binding != null && binding.gap() == 0 && to.binding.equals(binding.binding_id());
    }

    private List<String> loginTenants(Db03Http exchange) {
        String origin = single(exchange.headers, "Origin");
        return access.providers.entrySet().stream().filter(e -> e.getValue().origin.equals(origin))
                .map(Map.Entry::getKey).toList();
    }

    void loginHint(Db03Http exchange) {
        var origins = exchange.headers.get("Origin");
        if (origins == null || origins.size() != 1) return;
        var available = loginTenants(exchange);
        if (!available.isEmpty())
            exchange.response.setHeader("X-Mira-Requires-Tenant", Boolean.toString(available.size() > 1));
    }

    Object begin(Db03Http exchange, JsonNode input, Db03Actor switching) {
        var available = loginTenants(exchange);
        if (input.has("discover")) {
            Fields.shape(input, "discover");
            if (!Fields.bool(input, "discover")) throw Failure.invalid();
            allow(!available.isEmpty());
            return Map.of("requiresTenant", available.size() > 1);
        }
        if (input.has("requiresTenant")) {
            Fields.only(input, "tenant", "returnTo", "requiresTenant");
            boolean expected = Fields.bool(input, "requiresTenant");
            if (expected != input.has("tenant")) throw Failure.invalid();
            allow(!available.isEmpty());
            if (expected != (available.size() > 1)) throw new Failure(409, "LOGIN_SCOPE_CHANGED");
        } else Fields.only(input, "tenant", "returnTo", "switch");
        String tenant = input.has("tenant") ? Fields.id(input, "tenant")
                : available.size() == 1 ? available.getFirst() : "";
        String token = switching == null ? null : cookieValue(exchange);
        String action = "tenant.switch." + tenant;
        if (switching != null) {
            if (!Fields.bool(input, "switch") || !input.has("tenant")) throw Failure.invalid();
            allow(token != null && tenantChoice(switching, action));
            access.require(switching, action);
        }
        var issuer = access.provider(tenant);
        sameOrigin(exchange, issuer);
        String destination = input.has("returnTo") ? Fields.id(input, "returnTo") : "home";
        if (!Set.of("home","chat","tasks","knowledge","gateway","business").contains(destination))
            throw Failure.invalid();
        String state = random();
        String browser = random();
        String nonce = random();
        String verifier = random();
        String challenge = Base64.getUrlEncoder().withoutPadding()
                .encodeToString(HexFormat.of().parseHex(Secrets.hash(verifier)));
        String url = issuer.authorize(state, nonce, challenge);
        db.transaction(
                () -> {
                    long now = System.currentTimeMillis();
                    var binding = db.access.read(new AccessStore.IdentityBinding(tenant));
                    allow(
                            binding != null
                                    && binding.gap() == 0
                                    && issuer.binding.equals(binding.binding_id()));
                    if (switching != null) {
                        access.require(switching, action);
                        allow(
                                db.access.write(
                                                new AccessStore.IdentityLogout(
                                                        now,
                                                        switching.tenant(),
                                                        Secrets.hash(token)))
                                        == 1);
                    }
                    db.access.write(new AccessStore.IdentitySweepContent(tenant, now));
                    db.access.write(new AccessStore.IdentitySweep(tenant, now));
                    db.access.write(new AccessStore.IdentityPurge(tenant));
                    String content =
                            access.store(
                                    tenant,
                                    "oidc.attempt",
                                    DomainInput.object()
                                            .put("verifier", verifier)
                                            .put("returnTo", destination));
                    db.access.write(
                            new AccessStore.IdentityOpen(
                                    tenant,
                                    issuer.binding,
                                    Secrets.hash(state),
                                    Secrets.hash(browser),
                                    Secrets.hash(nonce),
                                    content,
                                    now + 300_000));
                    return null;
                });
        if (switching != null) set(exchange, sessionName(issuer), "", 0, issuer);
        set(exchange, "mira_attempt_" + Secrets.hash(state), browser, 300, issuer);
        return Map.of("url", url);
    }

    static Map<String, String> decode(String query) {
        if (query == null || query.length() > 16384) throw Failure.invalid();
        var params = new HashMap<String, String>();
        try {
            for (String field : query.split("&", -1)) {
                String[] pair = field.split("=", 2);
                if (pair.length != 2 || params.putIfAbsent(URLDecoder.decode(pair[0], UTF_8),
                        URLDecoder.decode(pair[1], UTF_8)) != null) throw Failure.invalid();
            }
        } catch (IllegalArgumentException error) {
            throw Failure.invalid();
        }
        return params;
    }

    private record Attempt(String tenant, String nonce, String destination, String verifier) {}

    void callback(Db03Http exchange) throws IOException {
        String accept = single(exchange.headers, "Accept");
        boolean html = accept != null && java.util.Arrays.stream(accept.split(","))
                .anyMatch(type -> "text/html".equalsIgnoreCase(type.split(";", 2)[0].trim()));
        exchange.response.setHeader("Referrer-Policy", "no-referrer");
        try {
            complete(exchange, html);
        } catch (Failure failure) {
            if (!html) throw failure;
            exchange.response.setHeader("Location", "/#login-failed");
            exchange.response.setStatus(303);
        }
    }

    private void complete(Db03Http exchange, boolean html) throws IOException {
        var params = decode(exchange.request.getQueryString());
        String state = params.getOrDefault("state", "");
        allow(state.matches("[A-Za-z0-9_-]{43}"));
        String hash = Secrets.hash(state);
        String browser = cookie(exchange.headers, "mira_attempt_" + hash);
        allow(browser != null);
        var attempt =
                db.transaction(
                        () -> {
                            long now = System.currentTimeMillis();
                            var row =
                                    db.access.read(
                                            new AccessStore.IdentityAttempt(
                                                    hash, Secrets.hash(browser), now));
                            allow(row != null);
                            String tenant = row.tenant_id();
                            allow(
                                    row.binding_id().equals(access.provider(tenant).binding)
                                            && db.access.write(
                                                            new AccessStore.IdentityClaim(
                                                                    now, tenant, hash, now))
                                                    == 1);
                            String id = row.content_id();
                            var content = access.load(tenant, "oidc.attempt", id);
                            db.access.write(new AccessStore.IdentityClearClaim(tenant, hash));
                            db.access.write(new AccessStore.IdentityErase(tenant, id));
                            return new Attempt(
                                    tenant,
                                    row.nonce_hash(),
                                    Fields.id(content, "returnTo"),
                                    Fields.string(content, "verifier"));
                        });
        String tenant = attempt.tenant();
        var issuer = access.provider(tenant);
        set(exchange, "mira_attempt_" + hash, "", 0, issuer);
        String code = params.get("code");
        allow(issuer.issuer.equals(params.getOrDefault("iss", issuer.issuer)));
        if (html && code == null && "access_denied".equals(params.get("error"))) {
            exchange.response.setHeader("Location", "/#login-denied");
            exchange.response.setStatus(303);
            return;
        }
        allow(code != null && !code.isBlank() && !params.containsKey("error"));
        var jwt = issuer.redeem(code, attempt.verifier(), attempt.nonce());
        String subject = jwt.getSubject();
        String sid = jwt.getClaimAsString("sid");
        var before =
                db.transaction(
                        () ->
                                db.access.read(
                                        new AccessStore.IdentitySubject(
                                                tenant, issuer.issuer, subject)));
        allow(before != null && before.active() == 1);
        var rights = issuer.rights(subject, sid, 0);
        String value = random();
        String old = cookieValue(exchange);
        db.transaction(
                () -> {
                    db.requireRecovery();
                    long now = System.currentTimeMillis();
                    var member =
                            db.access.read(
                                    new AccessStore.IdentitySubject(
                                            tenant, issuer.issuer, subject));
                    if (member == null) throw Failure.forbidden();
                    var binding = db.access.read(new AccessStore.IdentityBinding(tenant));
                    allow(
                            member.active() == 1
                                    && member.equals(before)
                                    && db.access.read(
                                                    new AccessStore.AccessCurrent(
                                                            tenant, member.member_id()))
                                            != null
                                    && binding != null
                                    && binding.gap() == 0
                                    && issuer.binding.equals(binding.binding_id())
                                    && rights.until() > now);
                    if (old != null) {
                        var previous =
                                db.access.read(
                                        new AccessStore.IdentitySession(Secrets.hash(old), now));
                        if (previous != null) {
                            String prior = previous.tenant_id();
                            allow(access.provider(prior).origin.equals(issuer.origin));
                            db.access.write(
                                    new AccessStore.IdentityLogout(now, prior, Secrets.hash(old)));
                        }
                    }
                    String content =
                            access.store(tenant, "oidc.sid", DomainInput.object().put("sid", sid));
                    db.access.write(
                            new AccessStore.IdentityLogin(
                                    tenant,
                                    member.member_id(),
                                    Database.id(),
                                    issuer.binding,
                                    member.identity_epoch(),
                                    Secrets.hash(value),
                                    Secrets.hash(sid),
                                    now + 28_800_000,
                                    content,
                                    rights.grants(),
                                    rights.until(),
                                    rights.revision()));
                    return null;
                });
        set(exchange, sessionName(issuer), value, 28800, issuer);
        exchange.response.setHeader("Location", "/#" + attempt.destination());
        exchange.response.setStatus(303);
    }

    void refresh(Db03Http exchange, String token) {
        access.refreshSession(
                () -> {
                    var current = db.access.read(
                            new AccessStore.IdentitySession(Secrets.hash(token), System.currentTimeMillis()));
                    if (current == null) throw Db03Access.unauthorized();
                    String tenant = current.tenant_id();
                    if ("POST".equals(exchange.request.getMethod())) sameOrigin(exchange, access.provider(tenant));
                    return new Db03Actor(tenant, current.member_id(), null, current.session_id(),
                            current.identity_epoch(), false);
                });
    }

    Object logout(Db03Http exchange, JsonNode input) {
        Fields.only(input, "enterprise");
        boolean enterprise = input.has("enterprise") && Fields.bool(input, "enterprise");
        String token = cookieValue(exchange);
        if (token == null) return Map.of("local", true, "enterprise", false);
        String hash = Secrets.hash(token);
        var row =
                db.deny(
                        () -> {
                            long now = System.currentTimeMillis();
                            var session =
                                    db.access.read(new AccessStore.IdentitySession(hash, now));
                            if (session == null) return null;
                            String tenant = session.tenant_id();
                            sameOrigin(exchange, access.provider(tenant));
                            db.access.write(new AccessStore.IdentityLogout(now, tenant, hash));
                            return session;
                        });
        if (row == null) {
            String origin = single(exchange.headers, "Origin");
            var known = access.providers.values().stream().filter(provider -> provider.origin.equals(origin))
                    .findFirst().orElseThrow(Failure::forbidden);
            set(exchange, sessionName(known), "", 0, known);
            return Map.of("local", true, "enterprise", false);
        }
        String tenant = row.tenant_id();
        var issuer = access.provider(tenant);
        set(exchange, sessionName(issuer), "", 0, issuer);
        if (enterprise) {
            String sid = access.load(tenant, "oidc.sid", row.sid_ref()).path("sid").textValue();
            String endpoint = issuer.logout(row.subject_key(), sid);
            var result = DomainInput.object().put("local", true).put("enterprise", true)
                    .put("scope", "application_device");
            if (endpoint != null) result.put("endSessionUrl", endpoint);
            return result;
        }
        return Map.of("local", true, "enterprise", false);
    }

    Object backchannel(String body) {
        var data = decode(body);
        if (!data.keySet().equals(Set.of("logout_token"))) throw Failure.invalid();
        String raw = data.get("logout_token");
        try {
            var claims = SignedJWT.parse(raw).getJWTClaimsSet();
            var candidates = access.providers.entrySet().stream()
                    .filter(p -> p.getValue().issuer.equals(claims.getIssuer())
                            && claims.getAudience().equals(List.of(p.getValue().client))).toList();
            allow(candidates.size() == 1);
            String tenant = candidates.getFirst().getKey();
            var issuer = candidates.getFirst().getValue();
            var jwt = issuer.logoutToken(raw);
            return db.deny(
                    () -> {
                        var subject =
                                db.access.read(
                                        new AccessStore.IdentitySubject(
                                                tenant, issuer.issuer, jwt.getSubject()));
                        allow(subject != null);
                        var previous =
                                db.access.read(
                                        new AccessStore.IdentityPrevious(
                                                tenant, "logout", jwt.getId()));
                        if (previous != null) allow(Secrets.hash(raw).equals(previous.digest()));
                        else {
                            db.access.write(
                                    new AccessStore.IdentityDevice(
                                            System.currentTimeMillis(),
                                            tenant,
                                            issuer.binding,
                                            subject.member_id(),
                                            Secrets.hash(jwt.getClaimAsString("sid"))));
                            db.access.write(
                                    new AccessStore.IdentityReceive(
                                            tenant,
                                            subject.member_id(),
                                            "logout",
                                            db.access
                                                            .read(
                                                                    new AccessStore
                                                                            .IdentityRevision(
                                                                            tenant,
                                                                            "logout",
                                                                            subject.member_id()))
                                                            .rev()
                                                    + 1,
                                            jwt.getId(),
                                            Secrets.hash(raw),
                                            null));
                        }
                        return Map.of("ended", true);
                    });
        } catch (java.text.ParseException error) {
            throw Failure.forbidden();
        }
    }
}
