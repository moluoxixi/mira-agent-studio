package io.mira.platform.access;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.core.ControlConfig;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.ControlHttp;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Map;

/** The sending channel identifies the tenant and purpose before interpreting the event. */
public final class Delivery {
    public record Proof(
            String tenant, String source, String audience, long epoch, String nonce, String hash) {}

    private record Channel(String domain, String tenant) {}
    private record Binding(String source, String audience, long epoch, SecretKeySpec key) {}
    private final Map<Channel, Binding> bindings = new HashMap<>();

    public Delivery(ControlConfig config) {
        var keys = new HashSet<String>();
        for (var tenant : config.tenants()) {
            String name = Fields.id(tenant, "tenant");
            for (String domain : new String[]{"identity", "space", "a2a"}) {
                var events = tenant.get(domain + "Events");
                if (events == null) continue;
                if ("space".equals(domain) && !config.capabilities().contains("sp1")) throw Failure.invalid();
                if ("a2a".equals(domain) && !config.capabilities().contains("a2a")) throw Failure.invalid();
                String secret = config.environment().get(Fields.envName(events, "keyEnv"));
                if (!Fields.token(secret) || secret.length() < 32 || !keys.add(Secrets.hash(secret)))
                    throw Failure.invalid();
                var binding = new Binding(DomainInput.text(events, "source", 512),
                        Fields.id(events, "audience"), Fields.positive(events, "epoch"),
                        new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
                if ("identity".equals(domain) && tenant.has("oidc")
                        && (!binding.source().equals(Fields.string(tenant.get("oidc"), "issuer"))
                        || binding.epoch() != tenant.get("oidc").path("epoch").asLong(1)))
                    throw Failure.invalid();
                bindings.put(new Channel(domain, name), binding);
            }
        }
    }

    static long time(JsonNode event, String key) {
        String value = Fields.string(event, key);
        try {
            var instant = Instant.parse(value);
            if (!value.endsWith("Z") || instant.getNano() % 1_000_000 != 0) throw Failure.invalid();
            return instant.toEpochMilli();
        } catch (java.time.DateTimeException | ArithmeticException invalid) {
            throw Failure.invalid();
        }
    }

    public Proof authenticate(ControlHttp exchange, String domain, byte[] raw) {
        var headers = exchange.headers;
        String tenant = ControlHttp.single(headers, "X-Mira-Tenant");
        var binding = bindings.get(new Channel(domain, tenant));
        String nonce = ControlHttp.single(headers, "X-Mira-Nonce");
        String issued = ControlHttp.single(headers, "X-Mira-Time");
        String signature = ControlHttp.single(headers, "X-Mira-Signature");
        if (binding == null || headers.containsKey("Origin") || headers.containsKey("Cookie")
                || headers.containsKey("Authorization") || nonce == null || !nonce.matches("[a-zA-Z0-9_-]{16,96}")
                || issued == null || !issued.matches("[0-9]{13}")
                || Math.abs(System.currentTimeMillis() - Long.parseLong(issued)) > 30_000
                || signature == null || !signature.matches("[0-9a-f]{64}")) throw Failure.forbidden();
        String hash = Secrets.hash(raw);
        String target = "space".equals(domain)
                ? String.join("\n", tenant, binding.audience(), Long.toString(binding.epoch())) : tenant;
        String proof = String.join("\n", domain, target, issued, nonce, exchange.request.getMethod(),
                exchange.target(), hash);
        try {
            var mac = Mac.getInstance("HmacSHA256");
            mac.init(binding.key());
            if (!MessageDigest.isEqual(mac.doFinal(proof.getBytes(StandardCharsets.UTF_8)),
                    HexFormat.of().parseHex(signature))) throw Failure.forbidden();
        } catch (GeneralSecurityException error) {
            throw Failure.unavailable();
        }
        return new Proof(tenant, binding.source(), binding.audience(), binding.epoch(),
                Secrets.hash(domain, tenant, nonce), hash);
    }

    public static void consume(Database db, String domain, Proof proof) {
        if (new AccessStore(db)
                        .write(
                                new AccessStore.DeliveryConsume(
                                        proof.nonce(),
                                        domain + ".delivery",
                                        proof.hash(),
                                        System.currentTimeMillis()))
                != 1) throw Failure.forbidden();
    }
}
