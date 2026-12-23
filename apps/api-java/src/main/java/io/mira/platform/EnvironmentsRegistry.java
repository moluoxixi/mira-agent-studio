package io.mira.platform;

import static io.mira.platform.Database.BACKEND;
import static io.mira.platform.Fields.*;
import static io.mira.platform.Secrets.hash;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.Deployment.Actor;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/** A fresh admission snapshot. Client fields can never attest a suite or an actor. */
record EnvironmentsRegistry(Map<String, Admitted> allowed, Model model) {
    record Descriptor(
            String suiteId,
            String suiteVersion,
            String sandbox,
            String harness,
            String storageMode,
            long maxSteps) {}

    record Admitted(
            Descriptor descriptor,
            String suiteHash,
            String policy,
            String checkId,
            String proof,
            long expires) {}

    record Model(
            String modelId,
            long modelVersion,
            String providerModel,
            long contextTokens,
            String stamp) {}

    private record Grant(
            String tenant,
            String suiteId,
            String suiteVersion,
            long revision,
            boolean enabled,
            String policy,
            long maxSteps,
            String proof,
            long expires,
            Map<String, Set<String>> teams,
            String limits,
            String limitsId) {}

    private record Suite(
            String suiteId,
            String suiteVersion,
            String sandbox,
            String harness,
            String storageMode,
            String[] template,
            String startup,
            String[] spec,
            String suiteHash,
            String target,
            String build,
            String scope,
            String proof,
            long expires,
            int[] flags,
            String recovery,
            String checkId,
            long sequence,
            String action,
            String releaseProof) {}

    static String key(String suite, String version) {
        return suite + "@" + version;
    }

    private static void valid(boolean ok) {
        if (!ok) throw Failure.invalid();
    }

    static String label(JsonNode node, String field) {
        String value = string(node, field);
        valid(value.matches("[A-Za-z0-9_.:/-]{1,64}"));
        return value;
    }

    private static String choice(JsonNode node, String field, String... values) {
        String value = string(node, field);
        valid(Arrays.asList(values).contains(value));
        return value;
    }

    private static String digest(JsonNode node, String field) {
        String value = string(node, field);
        valid(value.matches("[a-f0-9]{64}"));
        return value;
    }

    private static Model model(JsonNode row) {
        shape(row, "modelId", "modelVersion", "providerModel", "contextTokens");
        String key = id(row, "modelId"), provider = label(row, "providerModel");
        long version = positive(row, "modelVersion"), context = positive(row, "contextTokens");
        return new Model(
                key,
                version,
                provider,
                context,
                hash("env.model.v1", key, "" + version, provider, "" + context));
    }

    private static Suite suite(JsonNode row) {
        shape(
                row,
                "suiteId",
                "suiteVersion",
                "sandbox",
                "harness",
                "storageMode",
                "templateId",
                "templateVersion",
                "region",
                "accountScope",
                "providerTemplate",
                "imageDigest",
                "startupRef",
                "adapterVersion",
                "channel",
                "channelVersion",
                "harnessVersion",
                "protocolVersion",
                "storageBackend",
                "mountProfile",
                "recoveryVersion",
                "specRef",
                "check",
                "release");
        String key = id(row, "suiteId"), version = label(row, "suiteVersion");
        String sandbox = choice(row, "sandbox", "aliyun", "opensandbox"),
                harness = choice(row, "harness", "codex", "dsh");
        String storage = choice(row, "storageMode", "volume", "copy");
        String[] template = {
            "env.template.v1",
            sandbox,
            label(row, "templateId"),
            label(row, "templateVersion"),
            label(row, "region"),
            label(row, "accountScope"),
            label(row, "providerTemplate"),
            digest(row, "imageDigest"),
            label(row, "startupRef")
        };
        String startup = hash(template);
        String[] spec = {
            "env.suite.v1",
            key,
            version,
            startup,
            harness,
            storage,
            label(row, "adapterVersion"),
            label(row, "channel"),
            label(row, "channelVersion"),
            label(row, "harnessVersion"),
            label(row, "protocolVersion"),
            label(row, "storageBackend"),
            label(row, "mountProfile"),
            label(row, "recoveryVersion"),
            label(row, "specRef")
        };
        JsonNode c = row.get("check"), r = row.get("release");
        shape(
                c,
                "backend",
                "build",
                "scopeHash",
                "policy",
                "allocation",
                "hello",
                "execution",
                "cleanup",
                "recovery",
                "proofRef",
                "expiresAt");
        shape(r, "sequence", "action", "proofRef");
        String target = choice(c, "backend", "nest", "java"), build = label(c, "build");
        String scope = digest(c, "scopeHash"), proof = label(c, "proofRef");
        long expires = positive(c, "expiresAt");
        int[] flags = {
            bool(c, "policy") ? 1 : 0,
            bool(c, "allocation") ? 1 : 0,
            bool(c, "hello") ? 1 : 0,
            bool(c, "execution") ? 1 : 0,
            bool(c, "cleanup") ? 1 : 0
        };
        String recovery = choice(c, "recovery", "pass", "fail", "unverified");
        String checkId =
                hash(
                        "env.check.v1",
                        scope,
                        proof,
                        "" + expires,
                        "" + flags[0],
                        "" + flags[1],
                        "" + flags[2],
                        "" + flags[3],
                        "" + flags[4],
                        recovery);
        return new Suite(
                key,
                version,
                sandbox,
                harness,
                storage,
                template,
                startup,
                spec,
                hash(spec),
                target,
                build,
                scope,
                proof,
                expires,
                flags,
                recovery,
                checkId,
                positive(r, "sequence"),
                choice(r, "action", "publish", "retire", "revoke"),
                label(r, "proofRef"));
    }

    private static Grant grant(JsonNode row) {
        shape(
                row,
                "tenant",
                "suiteId",
                "suiteVersion",
                "revision",
                "enabled",
                "teams",
                "policy",
                "maxSteps",
                "proofRef",
                "expiresAt");
        String tenant = id(row, "tenant"),
                key = id(row, "suiteId"),
                version = label(row, "suiteVersion");
        long rev = positive(row, "revision"),
                max = positive(row, "maxSteps"),
                until = positive(row, "expiresAt");
        String policy = label(row, "policy"), proof = label(row, "proofRef");
        boolean enabled = bool(row, "enabled");
        valid(row.get("teams").isArray());
        var teams = new HashMap<String, Set<String>>();
        var members = new TreeSet<String>();
        for (var team : row.get("teams")) {
            shape(team, "team", "actors");
            String teamId = id(team, "team");
            valid(team.get("actors").isArray() && !teams.containsKey(teamId));
            var actors = new TreeSet<String>();
            for (var actor : team.get("actors")) {
                valid(
                        actor.isTextual()
                                && actor.textValue().matches("[A-Za-z0-9_-]{1,96}")
                                && actors.add(actor.textValue()));
            }
            teams.put(teamId, actors);
            members.add(teamId + ":" + String.join(",", actors));
        }
        var values =
                new ArrayList<>(
                        List.of(
                                "env.limits.v1",
                                tenant,
                                key,
                                version,
                                "" + rev,
                                "" + enabled,
                                policy,
                                "" + max,
                                proof,
                                "" + until));
        values.addAll(members);
        String limits = String.join("\n", values);
        return new Grant(
                tenant,
                key,
                version,
                rev,
                enabled,
                policy,
                max,
                proof,
                until,
                teams,
                limits,
                hash(limits));
    }

    private static boolean register(Database db, String publisher, Suite s, long now) {
        if (!s.target.equals(BACKEND)
                || !s.build.equals(System.getenv("MIRA_BACKEND_BUILD"))
                || !s.scope.equals(hash("env.scope.v1", BACKEND, s.build, s.suiteHash)))
            return false;
        String[] t = s.template, v = s.spec;
        db.update(
                "envPlatformContent",
                s.startup,
                "env.startup",
                s.startup,
                String.join("\n", t).length(),
                t[8],
                now,
                now);
        db.update("envTemplate", t[2], t[3], s.sandbox, t[4], t[5], t[6], t[7], s.startup, now);
        if (db.one("envTemplateMatches", t[2], t[3], s.startup, t[8]) == null) return false;
        db.update(
                "envPlatformContent",
                s.suiteHash,
                "env.suite",
                s.suiteHash,
                String.join("\n", v).length(),
                v[14],
                now,
                now);
        db.update(
                "envSuite",
                s.suiteId,
                s.suiteVersion,
                t[2],
                t[3],
                s.sandbox,
                v[6],
                v[7],
                v[8],
                s.harness,
                v[9],
                v[10],
                s.storageMode,
                v[13],
                hash(v[14]),
                s.suiteHash,
                s.suiteHash,
                now);
        var current = db.one("envDefinition", s.suiteId, s.suiteVersion);
        if (current == null
                || !s.suiteHash.equals(current.text("suite_hash"))
                || !s.startup.equals(current.text("startup"))
                || !s.suiteHash.equals(current.text("signed_spec"))
                || !t[8].equals(current.text("startup_ref"))
                || !v[14].equals(current.text("spec_ref"))) return false;
        int[] f = s.flags;
        db.update(
                "envCheck",
                s.checkId,
                s.suiteId,
                s.suiteVersion,
                BACKEND,
                s.build,
                s.scope,
                f[0],
                f[1],
                f[2],
                f[3],
                f[4],
                s.recovery,
                s.proof,
                now);
        if (s.action.equals("publish")
                && (s.expires <= now
                        || !s.recovery.equals("pass")
                        || Arrays.stream(f).anyMatch(flag -> flag == 0))) return false;
        db.update(
                "envRelease",
                s.suiteId,
                s.suiteVersion,
                s.sequence,
                s.checkId,
                s.scope,
                s.action,
                publisher,
                s.releaseProof,
                now,
                s.suiteId,
                s.suiteVersion,
                s.sequence);
        return s.action.equals("publish");
    }

    private static void recordGrant(Database db, Actor u, Grant g, long now) {
        if (!g.tenant.equals(u.tenant())
                || db.one("envKnownSuite", g.suiteId, g.suiteVersion) == null) return;
        db.update(
                "envLimits",
                u.tenant(),
                g.limitsId,
                g.limitsId,
                g.limits.length(),
                g.proof,
                now,
                now);
        db.update(
                "envGrant",
                u.tenant(),
                g.suiteId,
                g.suiteVersion,
                g.limitsId,
                g.enabled ? "open" : "blocked",
                g.revision,
                now,
                now);
    }

    private static Admitted allow(
            Database db, Actor u, String publisher, Suite s, Grant g, long now) {
        Set<String> actors = g.teams.get(u.team());
        if (actors == null
                || (!u.admin() && !actors.contains(u.actor()))
                || !g.enabled
                || g.expires <= now) return null;
        if (db.one(
                        "envAllowed",
                        u.tenant(),
                        s.suiteId,
                        s.suiteVersion,
                        g.revision,
                        g.limitsId,
                        g.proof,
                        s.sequence,
                        s.checkId,
                        publisher,
                        s.releaseProof,
                        BACKEND,
                        s.build,
                        s.scope)
                == null) return null;
        return new Admitted(
                new Descriptor(
                        s.suiteId, s.suiteVersion, s.sandbox, s.harness, s.storageMode, g.maxSteps),
                s.suiteHash,
                g.policy,
                s.checkId,
                hash(s.checkId, "" + s.sequence, s.releaseProof, g.limitsId),
                Math.min(s.expires, g.expires));
    }

    static EnvironmentsRegistry load(Database db, Actor u) {
        var allowed = new LinkedHashMap<String, Admitted>();
        String path = System.getenv("MIRA_ENVIRONMENTS_CONFIG"),
                build = System.getenv("MIRA_BACKEND_BUILD");
        if (path == null || path.isEmpty() || build == null || build.isEmpty())
            return new EnvironmentsRegistry(allowed, null);
        try {
            var data = Json.object(Files.readAllBytes(Path.of(path)));
            shape(data, "version", "publisher", "model", "suites", "grants");
            valid(
                    positive(data, "version") == 1
                            && data.get("suites").isArray()
                            && data.get("grants").isArray());
            String name = id(data, "publisher"), publisher = hash("env.publisher.v1", name);
            long now = System.currentTimeMillis();
            var suites = new LinkedHashMap<String, Suite>();
            var grants = new HashMap<String, Grant>();
            for (var row : data.get("suites")) {
                Suite s = suite(row);
                valid(suites.put(key(s.suiteId, s.suiteVersion), s) == null);
            }
            for (var row : data.get("grants")) {
                Grant g = grant(row);
                valid(grants.put(g.tenant + ":" + key(g.suiteId, g.suiteVersion), g) == null);
            }
            db.update("account", publisher, name, now, now);
            var published =
                    suites.entrySet().stream()
                            .filter(e -> register(db, publisher, e.getValue(), now))
                            .toList();
            // A withdrawal must take effect even when the same file suspends a suite.
            for (Grant grant : grants.values()) recordGrant(db, u, grant, now);
            for (var entry : published) {
                var s = entry.getValue();
                var g = grants.get(u.tenant() + ":" + entry.getKey());
                if (g == null) continue;
                var access = allow(db, u, publisher, s, g, now);
                if (access != null) allowed.put(entry.getKey(), access);
            }
            return new EnvironmentsRegistry(allowed, model(data.get("model")));
        } catch (IOException | RuntimeException e) {
            throw Failure.unavailable();
        }
    }
}
