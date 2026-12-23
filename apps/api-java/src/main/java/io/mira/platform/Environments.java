package io.mira.platform;

import static io.mira.platform.Fields.*;
import static io.mira.platform.Secrets.hash;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;
import io.mira.platform.EnvironmentsRegistry.Admitted;

import java.util.*;

/** Environment management and pre-dispatch checks. No operation creates an instance. */
final class Environments {
    private final Deployment deployment;
    private final Database db;
    private final Permissions permissions;
    private final Knowledge knowledge;

    Environments(Deployment deployment, Database db, Knowledge knowledge) {
        this.deployment = deployment;
        this.db = db;
        this.knowledge = knowledge;
        this.permissions = new Permissions(db);
    }

    record Binding(
            String agentId,
            long agentVersion,
            String environmentId,
            long environmentVersion,
            String suiteId,
            String suiteVersion,
            String sandbox,
            String harness,
            String storageMode) {}

    record PathBinding(String pathId, String parentPath, String linkId, Binding binding) {}

    private record Ref(String agentId, long agentVersion) {}

    private record Payload(ObjectNode value, String digest) {}

    private record Basis(Admitted suite, String stamp) {}

    private record Draft(
            String name,
            String environmentId,
            long environmentVersion,
            List<Ref> collaborators,
            boolean useKnowledge) {
        Map<String, Object> fields() {
            var result = new LinkedHashMap<String, Object>();
            result.put("name", name);
            if (environmentId != null) {
                result.put("environmentId", environmentId);
                result.put("environmentVersion", environmentVersion);
            }
            result.put("collaborators", collaborators);
            result.put("useKnowledge", useKnowledge);
            return result;
        }
    }

    private static final class Path {
        final List<PathBinding> bindings = new ArrayList<>();
        final List<String> proofs = new ArrayList<>();
        final Set<String> parents = new HashSet<>();
    }

    private static void valid(boolean ok) {
        if (!ok) throw Failure.invalid();
    }

    private static void visible(boolean ok) {
        if (!ok) throw Failure.invisible();
    }

    private static void same(boolean ok) {
        if (!ok) throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    private static void available(boolean ok) {
        if (!ok) throw Failure.unavailable();
    }

    private static String code(JsonNode row, String field) {
        String value = id(row, field);
        valid(value.length() <= 64);
        return value;
    }

    private static String title(JsonNode row) {
        String name = string(row, "name");
        valid(
                name.codePointCount(0, name.length()) <= 36
                        && name.chars().noneMatch(Character::isISOControl)
                        && name.chars().anyMatch(c -> !Character.isSpaceChar(c) && c != 0xfeff));
        return name;
    }

    private static long revision(JsonNode row, String field) {
        var value = row.path(field);
        if (value.isNumber() && value.canConvertToExactIntegral() && value.doubleValue() == 0)
            return 0;
        return positive(row, field);
    }

    private static Draft draft(JsonNode raw, String agentId, boolean request) {
        boolean bound = raw.has("environmentId");
        var keys = new ArrayList<>(List.of("name", "collaborators"));
        if (bound) keys.addAll(List.of("environmentId", "environmentVersion"));
        if (request) keys.addAll(List.of("agentId", "revision"));
        if (raw.has("useKnowledge")) keys.add("useKnowledge");
        shape(raw, keys.toArray(String[]::new));
        var refs = raw.get("collaborators");
        valid(refs.isArray() && refs.size() <= 16);
        Set<String> seen = new HashSet<>(Set.of(agentId));
        var collaborators = new ArrayList<Ref>();
        for (var link : refs) {
            shape(link, "agentId", "agentVersion");
            String target = code(link, "agentId");
            valid(seen.add(target));
            collaborators.add(new Ref(target, positive(link, "agentVersion")));
        }
        return new Draft(
                title(raw),
                bound ? code(raw, "environmentId") : null,
                bound ? positive(raw, "environmentVersion") : 0,
                collaborators,
                raw.has("useKnowledge") && bool(raw, "useKnowledge"));
    }

    private static String policyHash(Admitted s, long steps) {
        return hash("env.policy.v1", s.suiteHash(), s.policy(), "" + steps);
    }

    Object handle(String bearer, String op, ObjectNode body) {
        var actor = deployment.authenticate(bearer).actor();
        if (!actor.admin() && !op.equals("resolve")) throw Failure.forbidden();
        // A subsequent failed user action must not roll back a deployment withdrawal.
        synchronized (db) {
            var registry =
                    db.transaction(
                            () -> {
                                permissions.authorize(actor);
                                return EnvironmentsRegistry.load(db, actor);
                            });
            return db.transaction(
                    () -> {
                        permissions.authorize(actor);
                        return new Team(actor, registry).handle(op, body);
                    });
        }
    }

    /** For the task service inside its existing transaction, after authentication. */
    List<Binding> resolve(Actor actor, String agentId, long agentVersion) {
        return resolvePaths(actor, agentId, agentVersion).stream()
                .map(PathBinding::binding)
                .toList();
    }

    List<PathBinding> resolvePaths(Actor actor, String agentId, long agentVersion) {
        permissions.authorize(actor);
        valid(
                agentId != null
                        && agentId.matches("[A-Za-z0-9_-]{1,64}")
                        && agentVersion > 0
                        && agentVersion <= 9_007_199_254_740_991L);
        return new Team(actor, EnvironmentsRegistry.load(db, actor)).resolve(agentId, agentVersion);
    }

    private final class Team {
        private final Actor u;
        private final String tenant, team;
        private final EnvironmentsRegistry registry;
        private final List<Row> environments;

        Team(Actor u, EnvironmentsRegistry registry) {
            this.u = u;
            this.registry = registry;
            tenant = u.tenant();
            team = u.team();
            environments = db.all("envList", tenant, team);
        }

        Object handle(String op, ObjectNode body) {
            return switch (op) {
                case "catalog" -> {
                    shape(body);
                    yield catalog();
                }
                case "create" -> create(body);
                case "default", "retire", "revoke" -> change(op, body);
                case "draft" -> saveDraft(body);
                case "publish" -> publish(body);
                case "resolve" -> {
                    shape(body, "agentId", "agentVersion");
                    yield Map.of(
                            "bindings",
                            resolve(code(body, "agentId"), positive(body, "agentVersion")).stream()
                                    .map(PathBinding::binding)
                                    .toList());
                }
                default -> throw Failure.invisible();
            };
        }

        List<PathBinding> resolve(String id, long version) {
            if (!u.admin() && registry.allowed().isEmpty()) throw Failure.forbidden();
            var path = new Path();
            append(path, new Ref(id, version), null, null);
            return path.bindings;
        }

        private void audit(String op, String key, long before, long after, String proof) {
            String event = Database.id();
            db.update(
                    "envAudit",
                    tenant,
                    event,
                    team,
                    u.actor(),
                    event,
                    "env." + op,
                    op.equals("draft") || op.equals("publish") ? "agent" : "environment",
                    key,
                    before,
                    after,
                    proof,
                    System.currentTimeMillis());
        }

        // Scope encrypted team content to a stable purpose, not a particular administrator.
        private String aad(String key) {
            return String.join("\n", tenant, team, "@environments", key);
        }

        private String store(String schema, String key, Object data) {
            var bytes = Json.bytes(data);
            String digest = hash(bytes);
            long now = System.currentTimeMillis();
            db.update(
                    "envContent",
                    tenant,
                    team,
                    key,
                    schema,
                    digest,
                    bytes.length,
                    deployment.keyName,
                    deployment.secrets.seal(aad(key), bytes),
                    now,
                    now);
            var stored = db.one("envPayload", tenant, team, key, schema);
            available(stored != null && digest.equals(stored.text("digest")));
            return digest;
        }

        private Payload read(String schema, String key) {
            var row = db.one("envPayload", tenant, team, key, schema);
            available(row != null && row.bytes("cipher_body") != null);
            String digest = row.text("digest");
            return new Payload(
                    deployment.secrets.open(aad(key), row.bytes("cipher_body"), digest), digest);
        }

        private Row find(String id, long version) {
            return environments.stream()
                    .filter(
                            e ->
                                    id.equals(e.text("environment_id"))
                                            && e.number("env_ver") == version)
                    .findFirst()
                    .orElseThrow(Failure::invisible);
        }

        private Admitted access(Row e) {
            var allowed =
                    registry.allowed()
                            .get(EnvironmentsRegistry.key(e.text("suite_id"), e.text("suite_ver")));
            if (allowed == null
                    || allowed.expires() <= System.currentTimeMillis()
                    || !"available".equals(e.text("state"))
                    || !allowed.suiteHash().equals(e.text("suite_hash"))
                    || e.number("step_limit") > allowed.descriptor().maxSteps()
                    || !policyHash(allowed, e.number("step_limit")).equals(e.text("policy_hash"))
                    || !e.text("policy").equals(e.text("policy_hash"))) return null;
            var policy = read("env.policy", e.text("policy")).value;
            shape(policy, "suiteHash", "policy", "stepLimit");
            available(
                    allowed.suiteHash().equals(string(policy, "suiteHash"))
                            && allowed.policy().equals(string(policy, "policy"))
                            && e.number("step_limit") == positive(policy, "stepLimit"));
            return allowed;
        }

        private Object catalog() {
            var suites = registry.allowed().values().stream().map(Admitted::descriptor).toList();
            var items =
                    environments.stream()
                            .map(
                                    e ->
                                            Map.ofEntries(
                                                    Map.entry(
                                                            "environmentId",
                                                            e.text("environment_id")),
                                                    Map.entry(
                                                            "environmentVersion",
                                                            e.number("env_ver")),
                                                    Map.entry("name", e.text("name")),
                                                    Map.entry("stepLimit", e.number("step_limit")),
                                                    Map.entry("suiteId", e.text("suite_id")),
                                                    Map.entry("suiteVersion", e.text("suite_ver")),
                                                    Map.entry("sandbox", e.text("provider")),
                                                    Map.entry("harness", e.text("harness_code")),
                                                    Map.entry(
                                                            "storageMode", e.text("storage_mode")),
                                                    Map.entry("state", e.text("state")),
                                                    Map.entry(
                                                            "isDefault",
                                                            e.number("is_default") == 1),
                                                    Map.entry("revision", e.number("rev")),
                                                    Map.entry("usable", access(e) != null)))
                            .toList();
            var agents = new ArrayList<Map<String, Object>>();
            for (var a : db.all("envAgents", tenant, team)) {
                String id = a.text("agent_id");
                var releases = new ArrayList<Map<String, Object>>();
                for (var row : db.all("envReleases", tenant, team, id)) {
                    var release =
                            draft(read("env.agent", row.text("spec")).value, id, false).fields();
                    release.put("agentVersion", row.number("agent_ver"));
                    releases.add(release);
                }
                var result = new LinkedHashMap<String, Object>();
                result.put("agentId", id);
                result.put("revision", a.number("rev"));
                result.put(
                        "draft",
                        a.text("dr_config") == null
                                ? null
                                : draft(read("env.agent", a.text("dr_config")).value, id, false)
                                        .fields());
                result.put("releases", releases);
                agents.add(result);
            }
            return Map.of("suites", suites, "environments", items, "agents", agents);
        }

        private Object create(ObjectNode body) {
            shape(
                    body,
                    "environmentId",
                    "name",
                    "suiteId",
                    "suiteVersion",
                    "stepLimit",
                    "expectedVersion");
            String env = code(body, "environmentId"), name = title(body), key = id(body, "suiteId");
            String ver = EnvironmentsRegistry.label(body, "suiteVersion");
            long expected = revision(body, "expectedVersion"), steps = positive(body, "stepLimit");
            var s = registry.allowed().get(EnvironmentsRegistry.key(key, ver));
            available(s != null && s.expires() > System.currentTimeMillis());
            valid(steps <= s.descriptor().maxSteps());
            long latest =
                    environments.stream()
                            .filter(e -> env.equals(e.text("environment_id")))
                            .mapToLong(e -> e.number("env_ver"))
                            .findFirst()
                            .orElse(0);
            same(latest == expected);
            long version = expected + 1, now = System.currentTimeMillis();
            String policy = policyHash(s, steps);
            var payload = new LinkedHashMap<String, Object>();
            payload.put("suiteHash", s.suiteHash());
            payload.put("policy", s.policy());
            payload.put("stepLimit", steps);
            store("env.policy", policy, payload);
            db.update(
                    "envCreate",
                    tenant,
                    team,
                    env,
                    version,
                    key,
                    ver,
                    name,
                    steps,
                    policy,
                    policy,
                    now);
            db.update("envAccess", tenant, team, env, version, s.proof(), now, now);
            audit("create", env, expected, version, s.proof());
            return Map.of("environmentId", env, "environmentVersion", version, "revision", 1);
        }

        private Object change(String op, ObjectNode body) {
            shape(body, "environmentId", "environmentVersion", "revision");
            String env = code(body, "environmentId");
            long ver = positive(body, "environmentVersion"),
                    rev = positive(body, "revision"),
                    now = System.currentTimeMillis();
            var row = find(env, ver);
            same(
                    row.number("rev") == rev
                            && ("available".equals(row.text("state"))
                                    || (op.equals("revoke")
                                            && "retired".equals(row.text("state")))));
            boolean makeDefault = op.equals("default");
            String state = makeDefault ? "available" : op.equals("retire") ? "retired" : "revoked";
            if (makeDefault) {
                available(access(row) != null);
                if (row.number("is_default") == 1) return Map.of("revision", rev);
                db.update("envClearDefault", now, tenant, team);
            }
            same(
                    db.update(
                                    "envChange",
                                    state,
                                    makeDefault ? 1 : 0,
                                    now,
                                    tenant,
                                    team,
                                    env,
                                    ver,
                                    rev)
                            == 1);
            audit(op, env + "@" + ver, rev, rev + 1, row.text("policy_hash"));
            return Map.of("revision", rev + 1);
        }

        private String releaseHash(
                String id, long version, String digest, Row e, String model, String proof) {
            return hash(
                    "env.release.v1",
                    tenant,
                    team,
                    id,
                    "" + version,
                    digest,
                    e.text("policy_hash"),
                    model,
                    proof);
        }

        private Admitted append(Path path, Ref ref, Draft proposed, String parentPath) {
            String id = ref.agentId;
            valid(path.parents.size() < 16 && path.bindings.size() < 64 && path.parents.add(id));
            Row row =
                    proposed != null
                            ? null
                            : db.one("envPublished", tenant, team, id, ref.agentVersion);
            visible(proposed != null || row != null);
            var payload = row == null ? null : read("env.agent", row.text("spec"));
            var cfg = proposed != null ? proposed : draft(payload.value, id, false);
            same(cfg.environmentId != null);
            if (cfg.useKnowledge && !knowledge.readyBinding(u)) throw Failure.suspended();
            var e = find(cfg.environmentId, cfg.environmentVersion);
            var s = access(e);
            var m = registry.model();
            if (s == null || m == null) throw Failure.suspended();
            if (row != null) {
                available(
                        row.text("environment_id").equals(cfg.environmentId)
                                && row.number("env_ver") == cfg.environmentVersion
                                && row.number("use_kb") == (cfg.useKnowledge ? 1 : 0)
                                && row.text("suite_id").equals(e.text("suite_id"))
                                && row.text("suite_ver").equals(e.text("suite_ver"))
                                && m.stamp().equals(row.text("config"))
                                && row.text("release_hash")
                                        .equals(
                                                releaseHash(
                                                        id,
                                                        ref.agentVersion,
                                                        payload.digest,
                                                        e,
                                                        m.stamp(),
                                                        row.text("proof_ref"))));
                var model = read("env.model", m.stamp()).value;
                shape(model, "stamp");
                available(m.stamp().equals(string(model, "stamp")));
            }
            var d = s.descriptor();
            String pathId = parentPath == null ? "root" : hash(parentPath, id);
            path.bindings.add(
                    new PathBinding(
                            pathId,
                            parentPath,
                            parentPath == null ? null : id,
                            new Binding(
                                    id,
                                    ref.agentVersion,
                                    cfg.environmentId,
                                    cfg.environmentVersion,
                                    d.suiteId(),
                                    d.suiteVersion(),
                                    d.sandbox(),
                                    d.harness(),
                                    d.storageMode())));
            path.proofs.add(hash(e.text("policy_hash"), s.proof(), m.stamp()));
            for (Ref child : cfg.collaborators) append(path, child, null, pathId);
            path.parents.remove(id);
            return s;
        }

        private Basis basis(String id, Draft cfg, String digest) {
            var path = new Path();
            Admitted suite = null;
            if (cfg.environmentId != null) suite = append(path, new Ref(id, 0), cfg, null);
            else {
                path.parents.add(id);
                if (cfg.useKnowledge) available(knowledge.readyBinding(u));
                for (Ref ref : cfg.collaborators) append(path, ref, null, null);
            }
            var values = new ArrayList<>(List.of("env.draft.v1", tenant, team, id, digest));
            values.addAll(path.proofs);
            return new Basis(suite, hash(values.toArray(String[]::new)));
        }

        private Row agent(String id) {
            return db.all("envAgents", tenant, team).stream()
                    .filter(a -> id.equals(a.text("agent_id")))
                    .findFirst()
                    .orElse(null);
        }

        private Object saveDraft(ObjectNode body) {
            String id = code(body, "agentId");
            long rev = revision(body, "revision");
            var config = draft(body, id, true);
            var a = agent(id);
            same((a == null ? 0 : a.number("rev")) == rev);
            String key = Database.id(),
                    digest = store("env.agent", key, config.fields()),
                    stamp = basis(id, config, digest).stamp;
            long now = System.currentTimeMillis();
            if (a == null)
                db.update(
                        "envAgentNew",
                        tenant,
                        team,
                        id,
                        id,
                        u.actor(),
                        now,
                        now,
                        u.actor(),
                        config.name,
                        key,
                        stamp,
                        now,
                        now);
            else
                same(
                        db.update(
                                        "envDraft",
                                        u.actor(),
                                        a.fields().get("latest"),
                                        config.name,
                                        key,
                                        stamp,
                                        now,
                                        now,
                                        now,
                                        tenant,
                                        team,
                                        id,
                                        rev)
                                == 1);
            audit("draft", id, rev, rev + 1, stamp);
            return Map.of("agentId", id, "revision", rev + 1);
        }

        private Object publish(ObjectNode body) {
            shape(body, "agentId", "revision");
            String id = code(body, "agentId");
            long rev = positive(body, "revision");
            var a = agent(id);
            visible(a != null);
            same(
                    a.number("rev") == rev
                            && a.text("dr_config") != null
                            && a.number("dr_rev") == rev);
            String key = a.text("dr_config");
            var payload = read("env.agent", key);
            var cfg = draft(payload.value, id, false);
            same(cfg.environmentId != null && cfg.name.equals(a.text("dr_name")));
            var basis = basis(id, cfg, payload.digest);
            same(basis.stamp.equals(a.text("dr_draft_hash")));
            var s = basis.suite;
            var m = registry.model();
            var env = find(cfg.environmentId, cfg.environmentVersion);
            available(s != null && m != null);
            long now = System.currentTimeMillis(),
                    version = a.fields().get("latest") == null ? 1 : a.number("latest") + 1;
            store("env.model", m.stamp(), Map.of("stamp", m.stamp()));
            db.update(
                    "envModel",
                    tenant,
                    team,
                    m.modelId(),
                    m.modelVersion(),
                    m.providerModel(),
                    m.contextTokens(),
                    m.stamp(),
                    now);
            available(
                    m.stamp()
                            .equals(
                                    db.one(
                                                    "envModelConfig",
                                                    tenant,
                                                    team,
                                                    m.modelId(),
                                                    m.modelVersion())
                                            .text("config")));
            var release = releaseHash(id, version, payload.digest, env, m.stamp(), s.checkId());
            db.update(
                    "envPublish",
                    tenant,
                    team,
                    id,
                    version,
                    rev,
                    m.modelId(),
                    m.modelVersion(),
                    cfg.environmentId,
                    cfg.environmentVersion,
                    s.descriptor().suiteId(),
                    s.descriptor().suiteVersion(),
                    cfg.useKnowledge ? 1 : 0,
                    key,
                    release,
                    s.checkId(),
                    now);
            same(db.update("envFinish", now, tenant, team, id, rev, basis.stamp) == 1);
            audit("publish", id, rev, rev + 1, release);
            return Map.of("agentId", id, "agentVersion", version, "revision", rev + 1);
        }
    }
}
