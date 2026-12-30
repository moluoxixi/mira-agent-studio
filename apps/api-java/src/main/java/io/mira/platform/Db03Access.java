package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

final class Db03Access {
    java.util.function.Consumer<Db03Actor> a2aValidator;
    @FunctionalInterface
    interface StaffValidator {
        long currentRevision(String tenant, String space, String principal, String grantId);
    }
    private static final Set<String> STAFF_ACTIONS = Set.of("jobs.submit", "jobs.read", "jobs.upload",
            "jobs.download", "models.use", "enterprise.write", "enterprise.receipt", "knowledge.citation");
    private volatile StaffValidator staffValidator;
    private record Principal(String tenant, String actor) {}
    private record Account(String space, boolean node, Set<String> permissions) {}

    private final Database db;
    private final Db03Config config;
    final Map<String, Db03Issuer> providers;
    private final Map<Principal, Account> members = new HashMap<>();
    private final Map<Principal, String> people = new HashMap<>();
    private final Map<String, Principal> workloads = new HashMap<>();

    Db03Access(Database db, Db03Config config) {
        this.db = db;
        this.config = config;
        var configured = new HashMap<String, Db03Issuer>();
        for (var tenant : config.tenants())
            if (tenant.has("oidc"))
                configured.put(Fields.id(tenant, "tenant"), new Db03Issuer(config, tenant));
        providers = java.util.Collections.unmodifiableMap(configured);
        db.transaction(() -> {
            for (var tenant : config.tenants()) install(tenant);
            return null;
        });
    }

    Db03Config config() {
        return config;
    }

    boolean rehearsal() {
        return config.rehearsal();
    }

    private void install(JsonNode tenant) {
        String id = Fields.id(tenant, "tenant");
        String issuer = tenant.path("oidc").has("issuer")
                ? Fields.string(tenant.path("oidc"), "issuer") : "unbound";
        db.access.write(new AccessStore.AccessSettingsInit(id));
        if (!"unbound".equals(issuer)) {
            var oidc = tenant.path("oidc");
            long epoch = oidc.has("epoch") ? Fields.positive(oidc, "epoch") : 1;
            String binding = provider(id).binding;
            var previous = db.access.read(new AccessStore.IdentityBinding(id));
            if (previous != null && !previous.binding_id().equals(binding)) {
                if (epoch <= previous.epoch()) throw Failure.invalid();
                db.access.write(new AccessStore.IdentityRetire(id));
                db.access.write(new AccessStore.IdentityExpire(System.currentTimeMillis(), id));
            }
            db.access.write(new AccessStore.AccessBindingInit(id, binding, issuer, epoch));
        } else if (db.access.read(new AccessStore.IdentityBinding(id)) != null) {
            throw Failure.invalid();
        }
        if (!tenant.path("members").isArray()) throw Failure.invalid();
        for (var user : tenant.path("members")) {
            String actor = Fields.id(user, "actor");
            boolean node = user.has("node") && Fields.bool(user, "node");
            var permissions = new HashSet<String>();
            if (!user.path("permissions").isArray()) throw Failure.invalid();
            for (var permission : user.path("permissions")) {
                if (!permission.isTextual() || !permission.textValue().matches("[a-zA-Z][a-zA-Z0-9_.-]{1,95}")
                        || !permissions.add(permission.textValue())) throw Failure.invalid();
            }
            String space = user.has("space") ? Fields.id(user, "space") : null;
            var key = new Principal(id, actor);
            if (members.putIfAbsent(key, new Account(space, node, Set.copyOf(permissions))) != null)
                throw Failure.invalid();
            String subject = user.has("subject") ? Fields.string(user, "subject") : actor;
            if (subject.isBlank() || subject.length() > 255) throw Failure.invalid();
            if (!node) {
                String person = user.has("personId") ? Secrets.hash(id, "person", Fields.id(user, "personId"))
                        : Secrets.hash(id, "subject", issuer, subject);
                people.put(key, person);
            }
            if (user.has("tokenEnv")) {
                if (!node && !rehearsal()) throw Failure.invalid();
                String token = config.environment().get(Fields.envName(user, "tokenEnv"));
                if (!Fields.token(token) || token.length() < 32
                        || workloads.putIfAbsent(Secrets.hash(token), key) != null)
                    throw Failure.invalid();
            }
            db.access.write(
                    new AccessStore.AccessMemberInit(
                            id, actor, node ? "node" : issuer, subject, node ? 1 : 0));
            db.access.write(new AccessStore.AccessPrincipalInit(id, actor, actor));
            var current = db.access.read(new AccessStore.AccessCurrent(id, actor));
            if (current != null
                    && (!subject.equals(current.subject_key())
                            || !(node ? "node" : issuer).equals(current.issuer_key())
                            || (current.node() == 1) != node)) throw Failure.invalid();
        }
        for (var seed : tenant.path("spaces")) {
            if (!rehearsal()) throw Failure.invalid();
            String space = Fields.id(seed, "spaceId");
            if (db.access.write(
                            new AccessStore.AccessSeedSpace(id, space, Fields.string(seed, "name")))
                    == 0) continue;
            String owner = Fields.id(seed, "owner");
            if (!knownHuman(id, owner)) throw Failure.invalid();
            for (JsonNode member : seed.path("members")) {
                if (!member.isTextual() || !members.containsKey(new Principal(id, member.textValue())))
                    throw Failure.invalid();
                db.access.write(
                        new AccessStore.AccessSeedMembership(
                                id,
                                space,
                                member.textValue(),
                                owner.equals(member.textValue()) ? "owner" : "member"));
            }
            if (db.access.read(
                            new AccessStore.AccessSpace(
                                    id, space, owner, System.currentTimeMillis()))
                    == null) throw Failure.invalid();
        }
    }

    static Failure unauthorized() {
        return new Failure(401, "UNAUTHENTICATED");
    }

    Db03Actor authenticate(String authorization, String cookie, String selectedSpace) {
        if ((authorization == null) == (cookie == null)) throw unauthorized();
        return db.transaction(
                () -> {
                    Principal key;
                    String sessionId;
                    long epoch;
                    if (authorization != null) {
                        if (!authorization.startsWith("Bearer ")) throw unauthorized();
                        String digest = Secrets.hash(authorization.substring(7));
                        key = workloads.get(digest);
                        if (key == null) throw unauthorized();
                        sessionId = "w-" + digest;
                        var row =
                                db.access.read(
                                        new AccessStore.AccessCurrent(key.tenant(), key.actor()));
                        if (row == null) throw Failure.forbidden();
                        epoch = row.identity_epoch();
                    } else {
                        var row =
                                db.access.read(
                                        new AccessStore.AccessSession(
                                                Secrets.hash(cookie), System.currentTimeMillis()));
                        if (row == null) throw unauthorized();
                        key = new Principal(row.tenant_id(), row.member_id());
                        sessionId = row.session_id();
                        epoch = row.identity_epoch();
                    }
                    var account = members.get(key);
                    if (account == null || account.node() && cookie != null) throw unauthorized();
                    String space = selectedSpace == null ? account.space() : selectedSpace;
                    if ("@personal".equals(selectedSpace)) {
                        if (account.node()) throw Failure.forbidden();
                        space = null;
                    }
                    if (space != null
                            && db.access.read(
                                            new AccessStore.AccessSpace(
                                                    key.tenant(),
                                                    space,
                                                    key.actor(),
                                                    System.currentTimeMillis()))
                                    == null) {
                        if (selectedSpace != null) throw Failure.forbidden();
                        space = null;
                    }
                    var actor =
                            new Db03Actor(
                                    key.tenant(),
                                    key.actor(),
                                    space,
                                    sessionId,
                                    epoch,
                                    account.node());
                    current(actor);
                    return actor;
                });
    }

    private Account current(Db03Actor actor) {
        if (actor.sessionId().startsWith("staff:")) {
            String[] parts = actor.sessionId().split(":", -1);
            if (parts.length != 4 || !actor.equals(staff(actor.tenant(), actor.space(),
                    actor.actor(), parts[1]))) throw Failure.forbidden();
            var active = members.get(new Principal(actor.tenant(), actor.actor()));
            var actions = new HashSet<>(STAFF_ACTIONS);
            if (active != null) actions.retainAll(active.permissions());
            return new Account(actor.space(), false, Set.copyOf(actions));
        }
        var key = new Principal(actor.tenant(), actor.actor());
        var account = members.get(key);
        var row = db.access.read(new AccessStore.AccessCurrent(actor.tenant(), actor.actor()));
        if (account == null
                || account.node() != actor.node()
                || row == null
                || row.identity_epoch() != actor.identityEpoch()) throw Failure.forbidden();
        if (actor.sessionId().startsWith("a2a:")) {
            if (a2aValidator == null || actor.node()) throw Failure.forbidden();
            a2aValidator.accept(actor);
            var actions = new HashSet<>(Set.of("jobs.submit", "jobs.read", "jobs.cancel", "models.use", "a2a.inbound"));
            actions.retainAll(account.permissions());
            account = new Account(actor.space(), false, Set.copyOf(actions));
        } else if (actor.sessionId().startsWith("w-")) {
            if (!key.equals(workloads.get(actor.sessionId().substring(2)))) throw unauthorized();
        } else {
            long now = System.currentTimeMillis();
            var live =
                    db.access.read(
                            new AccessStore.AccessLive(
                                    actor.tenant(),
                                    actor.actor(),
                                    actor.sessionId(),
                                    actor.identityEpoch(),
                                    now));
            if (live == null || live.rights_until() <= now) throw unauthorized();
            var permissions = new HashSet<>(account.permissions());
            permissions.retainAll(java.util.List.of(live.granted().split(",")));
            account = new Account(account.space(), false, Set.copyOf(permissions));
        }
        if (actor.space() != null) member(actor, actor.space());
        return account;
    }

    Set<String> permissions(Db03Actor actor) {
        return current(actor).permissions();
    }

    void refreshIfExpiring(Db03Actor actor) {
        if (Thread.holdsLock(db)) throw Failure.forbidden();
        String session = actor.sessionId();
        if (session.startsWith("staff:") || session.startsWith("a2a:") || session.startsWith("w-")) return;
        long now = System.currentTimeMillis();
        var live =
                db.transaction(
                        () ->
                                db.access.read(
                                        new AccessStore.AccessLive(
                                                actor.tenant(),
                                                actor.actor(),
                                                session,
                                                actor.identityEpoch(),
                                                now)));
        if (live == null) throw unauthorized();
        if (live.rights_until() <= now + 2000) refreshPrincipal(actor);
    }

    Db03Issuer provider(String tenant) {
        var value = providers.get(tenant);
        if (value == null) throw Failure.unavailable();
        return value;
    }

    private record Subject(Db03Actor actor, String sid, AccessStore.IdentityPrincipalView session) {}

    private Subject live(Db03Actor actor) {
        if (actor.node()) throw Failure.forbidden();
        var issuer = provider(actor.tenant());
        var current =
                db.access.read(
                        new AccessStore.IdentityPrincipal(
                                actor.tenant(),
                                actor.actor(),
                                actor.sessionId(),
                                actor.identityEpoch(),
                                System.currentTimeMillis()));
        if (current == null || !issuer.binding.equals(current.binding_id()))
            throw unauthorized();
        String sid =
                Fields.string(load(actor.tenant(), "oidc.sid", current.sid_ref()), "sid");
        if (!Secrets.hash(sid).equals(current.sid_hash())) throw unauthorized();
        return new Subject(actor, sid, current);
    }

    void refreshSession(Supplier<Db03Actor> resolve) {
        if (Thread.holdsLock(db)) throw Failure.forbidden();
        var before = db.transaction(() -> live(resolve.get()));
        var actor = before.actor();
        var grant = provider(actor.tenant()).rights(
                before.session().subject_key(), before.sid(), before.session().rights_rev());
        db.transaction(
                () -> {
                    var after = live(actor);
                    var session = after.session();
                    long now = System.currentTimeMillis();
                    if (!before.session().subject_key().equals(session.subject_key())
                            || !before.sid().equals(after.sid())
                            || grant.until() <= now
                            || session.expires_ms() <= now
                            || session.rights_rev() > grant.revision()) throw unauthorized();
                    if (session.rights_rev() == grant.revision()
                            && session.rights_until() == grant.until()
                            && grant.grants().equals(session.granted())) return null;
                    if (db.access.write(
                                    new AccessStore.IdentityRefresh(
                                            grant.grants(),
                                            grant.until(),
                                            grant.revision(),
                                            actor.tenant(),
                                            actor.sessionId(),
                                            grant.revision(),
                                            now))
                            != 1) throw unauthorized();
                    return null;
                });
    }

    /** Outside a transaction. External work must still recheck exact permissions before dispatch. */
    void refreshPrincipal(Db03Actor actor) {
        String session = actor.sessionId();
        if (!session.startsWith("staff:") && !session.startsWith("a2a:") && !session.startsWith("w-"))
            refreshSession(() -> actor);
        db.transaction(() -> current(actor));
    }

    synchronized void registerStaffValidator(StaffValidator validator) {
        if (validator == null || staffValidator != null) throw Failure.invalid();
        staffValidator = validator;
    }

    Db03Actor staff(String tenant, String space, String principal, String grantId) {
        var validator = staffValidator;
        if (validator == null || space == null || grantId == null || !grantId.matches("[a-zA-Z0-9_-]{1,96}"))
            throw Failure.forbidden();
        var row = db.access.read(new AccessStore.AccessCurrent(tenant, principal));
        var relation =
                db.access.read(
                        new AccessStore.AccessSpace(
                                tenant, space, principal, System.currentTimeMillis()));
        if (row == null
                || relation == null
                || row.node() != 0
                || !"staff".equals(row.issuer_key())
                        && !members.containsKey(new Principal(tenant, principal)))
            throw Failure.forbidden();
        long grant = validator.currentRevision(tenant, space, principal, grantId);
        if (grant < 1) throw Failure.forbidden();
        String session = "staff:" + grantId + ":" + grant + ":" + relation.membership_epoch();
        return new Db03Actor(tenant, principal, space, session, row.identity_epoch(), false);
    }

    // Configuration only. The caller must also establish live identity and membership in the same
    // transaction.
    boolean configuredForMember(String tenant, String member, Set<String> rights) {
        var account = members.get(new Principal(tenant, member));
        return account != null && !account.node() && account.permissions().containsAll(rights);
    }

    boolean eligible(String tenant, String member, String permission) {
        return configuredForMember(tenant, member, Set.of(permission))
                && db.access.read(new AccessStore.AccessCurrent(tenant, member)) != null;
    }

    String person(String tenant, String actor) {
        String person = people.get(new Principal(tenant, actor));
        if (person == null) throw Failure.forbidden();
        return person;
    }

    boolean knownHuman(String tenant, String actor) {
        return people.containsKey(new Principal(tenant, actor));
    }

    void require(Db03Actor actor, String permission) {
        if (!permissions(actor).contains(permission)) throw Failure.forbidden();
    }

    long member(Db03Actor actor, String spaceId) {
        var relation =
                db.access.read(
                        new AccessStore.AccessSpace(
                                actor.tenant(),
                                spaceId,
                                actor.actor(),
                                System.currentTimeMillis()));
        if (relation == null) throw Failure.forbidden();
        return relation.membership_epoch();
    }

    String commandId(Db03Actor actor, String action, JsonNode input, String field, Supplier<String> work) {
        var receipt = command(actor, action, input, () -> DomainInput.object().put(field, work.get()));
        return Fields.id((ObjectNode) receipt, field);
    }

    Object resourceCommand(Db03Actor actor, String action, JsonNode input, Supplier<?> work) {
        return resourceCommand(actor, action, action, input, ignored -> {}, work);
    }

    Object resourceCommand(Db03Actor actor, String action, String permission, JsonNode input,
            Consumer<ObjectNode> recheck, Supplier<?> work) {
        var original = submitted(input);
        return command(actor, action, permission, original, recheck, input.has("lookupOnly") ? null : work);
    }

    static JsonNode submitted(JsonNode input) {
        if (!input.has("lookupOnly")) return input;
        if (!Fields.bool(input, "lookupOnly")) throw Failure.invalid();
        ObjectNode original = input.deepCopy();
        original.remove("lookupOnly");
        return original;
    }

    Object command(Db03Actor actor, String action, JsonNode input, Supplier<?> work) {
        return command(actor, action, action, input, work);
    }

    Object command(Db03Actor actor, String action, String permission, JsonNode input, Supplier<?> work) {
        return command(actor, action, permission, input, () -> {}, work);
    }

    Object command(Db03Actor actor, String action, String permission, JsonNode input, Runnable recheck,
            Supplier<?> work) {
        return command(actor, action, permission, input, ignored -> recheck.run(), work);
    }

    Object command(Db03Actor actor, String action, String permission, JsonNode input, Consumer<ObjectNode> recheck,
            Supplier<?> work) {
        String request = Fields.id(input, "requestId");
        return db.transaction(
                () -> {
                    require(actor, permission);
                    String digest =
                            Secrets.hash(
                                    String.valueOf(actor.space()),
                                    Long.toString(actor.identityEpoch()),
                                    actor.space() == null
                                            ? "-"
                                            : Long.toString(member(actor, actor.space())),
                                    Secrets.digest(input));
                    var prior =
                            db.access.read(
                                    new AccessStore.AccessReceipt(
                                            actor.tenant(), actor.actor(), action, request));
                    String aad =
                            Secrets.hash(
                                    "command",
                                    actor.tenant(),
                                    actor.actor(),
                                    action,
                                    request,
                                    digest);
                    if (prior != null) {
                        if (!digest.equals(prior.digest()))
                            throw new Failure(409, "SUBMISSION_CONFLICT");
                        ObjectNode receipt =
                                config.secrets().open(aad, prior.receipt(), prior.receipt_hash());
                        recheck.accept(receipt);
                        return receipt;
                    }
                    if (work == null) throw new Failure(409, "DELIVERY_UNKNOWN");
                    if (!Set.of("spaces.remove", "spaces.mode.cancel", "budget.correct")
                            .contains(action)) db.requireRecovery();
                    Object result = work.get();
                    audit(actor.tenant(), actor.actor(), action, request, digest, result);
                    return result;
                });
    }

    void audit(String tenant, String actor, String action, String request, String digest, Object result) {
        byte[] response = Json.bytes(result);
        if (response.length == 0 || response[0] != '{') throw Failure.invalid();
        String aad = Secrets.hash("command", tenant, actor, action, request, digest);
        if (db.access.write(
                        new AccessStore.AccessAudit(
                                tenant,
                                actor,
                                action,
                                request,
                                digest,
                                config.secrets().seal(aad, response),
                                Secrets.hash(response),
                                System.currentTimeMillis()))
                != 1) throw Failure.unavailable();
    }

    // Resolve the public identifier within its timestamp only. The cursor
    // never needs to disclose a raw audit request id or billing origin.
    <T> List<T> history(
            JsonNode input,
            java.util.function.LongFunction<List<T>> earlier,
            java.util.function.LongFunction<List<T>> at,
            Function<T, String> reference) {
        Fields.only(input, "before", "after");
        long before =
                input.has("before") ? Fields.positive(input, "before") : Fields.MAX_SAFE_INTEGER;
        if (!input.has("after")) return earlier.apply(before);
        if (!input.has("before")) throw Failure.invalid();
        String after = Fields.id(input, "after");
        var rows = new ArrayList<T>();
        boolean matched = false;
        for (var row : at.apply(before)) {
            if (!matched) matched = after.equals(reference.apply(row));
            else rows.add(row);
            if (rows.size() == 100) return rows;
        }
        if (!matched) throw Failure.mismatch();
        for (var row : earlier.apply(before)) {
            rows.add(row);
            if (rows.size() == 100) break;
        }
        return rows;
    }

    String putContent(Db03Actor actor, String purpose, JsonNode object) {
        return store(actor.tenant(), purpose, object);
    }

    String handover(Db03Actor actor, String kind, String resourceId, String fromMember, String toMember,
            long revision, String requestId) {
        if (!Thread.holdsLock(db) || revision <= 0 || fromMember == null || fromMember.equals(toMember))
            throw Failure.invalid();
        var receiver = db.access.read(new AccessStore.AccessCurrent(actor.tenant(), toMember));
        if (receiver == null || receiver.node() != 0) throw Failure.forbidden();
        String id = Database.id();
        var scope = DomainInput.object().put("kind", kind).put("resourceId", resourceId)
                .put("from", fromMember).put("to", toMember).put("revision", revision);
        String ref = putContent(actor, "handover.scope", scope);
        DomainInput.changed(
                db.access.write(
                        new AccessStore.AccessHandover(
                                actor.tenant(),
                                id,
                                kind,
                                resourceId,
                                fromMember,
                                toMember,
                                revision,
                                actor.actor(),
                                requestId,
                                ref,
                                System.currentTimeMillis())));
        return id;
    }

    String store(String tenant, String purpose, JsonNode object) {
        if (!object.isObject() || purpose.isBlank()) throw Failure.invalid();
        String id = Database.id();
        byte[] bytes = Json.bytes(object);
        String digest = Secrets.hash(bytes);
        byte[] payload = config.secrets().seal(Secrets.hash("content", tenant, purpose, id), bytes);
        if (db.core.write(
                        new CoreStore.CorePut(
                                tenant, id, purpose, digest, payload, System.currentTimeMillis()))
                != 1) throw Failure.unavailable();
        return id;
    }

    ObjectNode content(Db03Actor actor, String purpose, String id) {
        return load(actor.tenant(), purpose, id);
    }

    ObjectNode load(String tenant, String purpose, String id) {
        var row = db.core.read(new CoreStore.CoreGet(tenant, purpose, id));
        if (row == null) throw Failure.invisible();
        return config.secrets()
                .open(Secrets.hash("content", tenant, purpose, id), row.payload(), row.digest());
    }
}
