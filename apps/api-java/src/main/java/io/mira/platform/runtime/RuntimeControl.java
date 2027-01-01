package io.mira.platform.runtime;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;

public final class RuntimeControl {
    private final RuntimeStore runtimeStore;
    private static final String UNVERIFIED_SUITE = "UNVERIFIED_SUITE";
    public static final Set<String> NODE_OPERATIONS =
            Set.of(
                    "claim",
                    "status",
                    "renew",
                    "observe",
                    "connect",
                    "mount",
                    "context",
                    "generate",
                    "freeze",
                    "save",
                    "release",
                    "abort",
                    "handback",
                    "reclaim",
                    "cleanup");
    private static final Set<String> ENVIRONMENT_OPERATIONS = Set.of("catalog","configure","check","publish","withdraw","bind","inspect");
    public static final Map<String, Set<String>> ROUTES;

    static {
        var actions = new HashSet<>(ENVIRONMENT_OPERATIONS);
        actions.addAll(NODE_OPERATIONS);
        actions.add("enqueue");
        ROUTES = Map.of("runtime", Set.copyOf(actions), "environments", ENVIRONMENT_OPERATIONS);
    }

    private final Database db;
    private final Access access;
    private final RuntimeLease leases;
    private final RuntimeIsolation isolation;
    private final RuntimeTurns turns;
    private final RuntimeWorkspace workspace;
    private static final List<String> SUITES = List.of("E1", "E2", "E3", "E4");

    public RuntimeControl(Database db, Access access, Budget budget) {
        this.db = db;
        this.runtimeStore = new RuntimeStore(this.db);
        this.access = access;
        leases = new RuntimeLease(db,access,budget);
        isolation = new RuntimeIsolation(db,access,budget);
        turns = new RuntimeTurns(db, access, leases);
        workspace = new RuntimeWorkspace(db,leases,turns);
    }

    public void attach(RuntimeJobs jobs) {
        leases.attach(jobs);
    }

    public Object handle(Actor actor, String operation, JsonNode input) {
        space(actor);
        String op = operation.substring(operation.indexOf('.') + 1);
        if (NODE_OPERATIONS.contains(op) != actor.node()) throw Failure.forbidden();
        String action = "runtime." + op;
        if (actor.node()) return node(actor, op, input);
        if ("catalog".equals(op) || "inspect".equals(op)) {
            if ("catalog".equals(op)) {
                Fields.only(input, "view");
                if (input.has("view")) Fields.choice(input, "view", "bindings");
            } else Fields.only(input, "jobId");
            return db.transaction(
                    () -> {
                        access.require(actor, action);
                        if ("inspect".equals(op) && input.has("jobId"))
                            return turns.inspect(actor, input);
                        if ("inspect".equals(op))
                            return Map.of(
                                    "resources",
                                    runtimeStore.list(
                                            new RuntimeStore.RuntimeResources(
                                                    actor.tenant(), actor.space())),
                                    "workspaces",
                                    runtimeStore.list(
                                            new RuntimeStore.RuntimeDisks(
                                                    actor.tenant(), actor.space())));
                        var result = new TreeMap<String, Object>();
                        result.put("rehearsal", access.rehearsal());
                        if (!input.has("view"))
                            result.put(
                                    "suites",
                                    SUITES.stream().map(s -> describe(actor, s)).toList());
                        result.put(
                                "bindings",
                                runtimeStore
                                        .list(
                                                new RuntimeStore.RuntimeBindings(
                                                        actor.tenant(),
                                                        actor.space(),
                                                        System.currentTimeMillis()))
                                        .stream()
                                        .filter(this::published)
                                        .map(RuntimeControl::binding)
                                        .toList());
                        return result;
                    });
        }
        if ("enqueue".equals(op) && input.has("lookupOnly")) throw Failure.invalid();
        return access.resourceCommand(actor, action, input, () -> configure(actor, op, input));
    }

    private static Map<String, Object> binding(Projections.RuntimeBindingsView row) {
        var result=new TreeMap<String,Object>();
        result.put("environmentId", row.environmentId());
        result.put("suiteId", row.suiteId());
        result.put("revision", row.revision());
        if (row.sequence() > 1) {
            result.put("sequence", row.sequence());
            result.put("checkNo", row.check_no());
        }
        return result;
    }

    private RuntimeStore.RuntimeLatestView latest(Actor actor, String suite) {
        return runtimeStore.read(
                new RuntimeStore.RuntimeLatest(actor.tenant(), actor.space(), suite));
    }

    private Map<String,Object> describe(Actor a, String suite) {
        RuntimeStore.RuntimeLatestView s = latest(a, suite);
        var data = new TreeMap<String,Object>();
        data.put("suiteId", suite);
        data.put("provider", RuntimeRehearsal.provider(suite));
        data.put("engine", RuntimeRehearsal.engine(suite));
        data.put("revision", s == null ? 0 : s.revision());
        data.put("timeoutSeconds", s == null ? 1200 : s.timeout_seconds());
        data.put("saveReserveSeconds", s == null ? 60 : s.reserve_seconds());
        data.put("idleDestroySeconds", s == null ? 0 : s.idle_seconds());
        String evidence =
                s == null
                        ? "unverified"
                        : "withdraw".equals(s.action())
                                ? "withdrawn"
                                : s.expires_ms() <= System.currentTimeMillis()
                                        ? "expired"
                                        : simulated(s) ? "simulated" : "unverified";
        boolean allowed = s != null && published(s);
        data.put("evidence", evidence);
        data.put("recheck", s == null ? "none" : phase(a, s));
        data.put("sequence", s == null ? 0 : s.sequence());
        data.put("checkNo", s == null ? 0 : s.check_no());
        data.put("expiresAt", s == null ? 0 : s.expires_ms());
        data.put("published", allowed);
        data.put("canBind", allowed);
        return data;
    }

    private boolean simulated(Projections.Suite s) {
        return RuntimeRehearsal.simulated(access, s, System.currentTimeMillis());
    }

    private boolean published(Projections.Suite s) {
        return simulated(s)
                && "fast".equals(s.provider())
                && "publish".equals(s.action())
                && s.released_check() == s.check_no()
                && s.allowed_sequence() != null
                && s.sequence() == s.allowed_sequence();
    }

    private RuntimeStore.RuntimeProbeView probe(Actor a, RuntimeStore.RuntimeLatestView s) {
        return runtimeStore.read(
                new RuntimeStore.RuntimeProbe(
                        a.tenant(),
                        a.space(),
                        s.suite_id(),
                        s.revision(),
                        s.check_no(),
                        s.sequence()));
    }

    private String phase(Actor a, RuntimeStore.RuntimeLatestView s) {
        if (!access.rehearsal() || !"fast".equals(s.provider()) || !"withdraw".equals(s.action()))
            return "none";
        if (!RuntimeRehearsal.simulated(access,s,0)) return "blocked";
        RuntimeStore.RuntimeProbeView probe = probe(a, s);
        if (probe == null || s.expires_ms() <= System.currentTimeMillis()) return "create";
        if ("restore".equals(probe.phase()) && !a.actor().equals(probe.inspector()))
            return "blocked";
        return probe.phase();
    }

    private static void pin(RuntimeStore.RuntimeLatestView s, JsonNode in) {
        // The original one-off publication predates receipt sequence pins.
        boolean pinned = in.has("expectedSequence") || in.has("expectedCheck");
        if (!pinned && s.check_no() == 1 && s.sequence() <= 1) return;
        if (!pinned
                || !Fields.isSafeInteger(in.path("expectedSequence"))
                || in.path("expectedSequence").longValue() != s.sequence()
                || positive(in, "expectedCheck") != s.check_no()) throw conflict();
    }

    private Object check(Actor a, RuntimeStore.RuntimeLatestView s, JsonNode in, long now) {
        shape(in,"requestId","suiteId","expectedRevision","expectedSequence","expectedCheck","phase");
        pin(s,in);
        String t = a.tenant();
        String space = a.space();
        String suite = s.suite_id();
        long revision = s.revision();
        long seq = s.sequence();
        long no = s.check_no();
        String next=Fields.choice(in,"phase","create","restore");
        if (!"fast".equals(s.provider()) || !RuntimeRehearsal.simulated(access, s, 0))
            throw new Failure(409, UNVERIFIED_SUITE);
        if (!next.equals(phase(a, s)) || latest(a, suite).revision() != revision) throw conflict();
        String job=Database.id();
        boolean first="create".equals(next);
        String session = first ? job : found(probe(a, s)).first_job();
        if (first) {
            long expires=now+86400000L;
            no++;
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeProof(
                                    t,
                                    space,
                                    suite,
                                    revision,
                                    "simulated",
                                    RuntimeRehearsal.proof(s.scope_hash(), expires, no),
                                    expires,
                                    no)));
        }
        var target =
                first
                        ? found(
                                runtimeStore.read(
                                        new RuntimeStore.RuntimeSuite(t, space, suite, revision)))
                        : s;
        queue(a, job, session, null, target, 0);
        turns.sample(a,job,DomainInput.object().put("question",next).put("privateNote",first ? "stock=8" : "stock=6"));
        if (first)
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeStartProbe(
                                    t, space, suite, revision, no, seq, a.actor(), job)));
        else
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeContinueProbe(
                                    job, t, space, suite, revision, no, seq, a.actor())));
        return Map.of("suiteId",suite,"revision",revision,"checkNo",no,"sequence",seq,"jobId",job,"phase",next);
    }

    private Object configure(Actor a, String op, JsonNode in) {
        String tenant = a.tenant();
        String space = a.space();
        String suite = id(in,"suiteId");
        if (!SUITES.contains(suite)) throw Failure.invalid();
        long now = System.currentTimeMillis();
        if ("configure".equals(op)) {
            shape(in,"requestId","suiteId","expectedRevision","timeoutSeconds","saveReserveSeconds","idleDestroySeconds");
            RuntimeStore.RuntimeLatestView prior = latest(a, suite);
            long revision = DomainInput.revision(in, prior == null ? 0 : prior.revision());
            long timeout = positive(in,"timeoutSeconds");
            long reserve = positive(in,"saveReserveSeconds");
            long idle = Fields.nonNegativeInteger(in, "idleDestroySeconds");
            if (timeout > 86400 || reserve >= timeout || idle > 86400
                    || "fast".equals(RuntimeRehearsal.provider(suite)) && (timeout < 60 || idle != 0)) throw Failure.invalid();
            String scope = RuntimeRehearsal.scope(access, tenant, space, suite, revision, timeout, reserve, idle);
            if (scope.isEmpty()) throw new Failure(409,UNVERIFIED_SUITE);
            long expires = now + 86400000L;
            runtimeStore.write(
                    new RuntimeStore.RuntimeTemplate(
                            tenant,
                            suite,
                            RuntimeRehearsal.provider(suite),
                            RuntimeRehearsal.engine(suite)));
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeConfigure(
                                    tenant, space, suite, revision, scope, timeout, reserve,
                                    idle)));
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeProof(
                                    tenant,
                                    space,
                                    suite,
                                    revision,
                                    access.rehearsal() ? "simulated" : "unverified",
                                    RuntimeRehearsal.proof(scope, expires, 1),
                                    expires,
                                    1)));
            return describe(a,suite);
        }
        long revision = positive(in, "expectedRevision");
        RuntimeStore.RuntimeLatestView s =
                found(
                        runtimeStore.read(
                                new RuntimeStore.RuntimeSuite(tenant, space, suite, revision)));
        if ("check".equals(op)) return check(a,s,in,now);
        if ("enqueue".equals(op)) {
            Fields.only(in,"requestId","suiteId","expectedRevision","sessionId","question","privateNote");
            if (!simulated(s) || "withdraw".equals(s.action())) throw Failure.forbidden();
            String job = Database.id();
            queue(a,job,id(in,"sessionId"),null,s,0);
            turns.sample(a,job,in);
            return Map.of("jobId",job,"state","queued");
        }
        if ("bind".equals(op)) {
            Fields.only(in,"requestId","suiteId","expectedRevision","environmentId","expectedSequence","expectedCheck");
            pin(s,in);
            if (!published(s)) throw new Failure(409,"SUITE_NOT_PUBLISHED");
            String environment = id(in,"environmentId");
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeBind(
                                    tenant, space, environment, suite, revision, s.sequence())));
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeGrant(
                                    tenant, space, environment, a.actor(), now)));
            runtimeStore.write(new RuntimeStore.RuntimeDefault(tenant, space, environment));
            return Map.of("environmentId",environment,"suiteId",suite,"revision",revision);
        }
        Fields.only(in,"requestId","suiteId","expectedRevision","expectedSequence","expectedCheck");
        pin(s,in);
        if ("publish".equals(op)) {
            if (!simulated(s) || !"fast".equals(s.provider()))
                throw new Failure(409, UNVERIFIED_SUITE);
            if ("publish".equals(s.action()) || latest(a, suite).revision() != revision)
                throw conflict();
            if (s.sequence() != 0 && !"ready".equals(phase(a, s)))
                throw new Failure(409, UNVERIFIED_SUITE);
        } else if (!"withdraw".equals(op) || "withdraw".equals(s.action())) throw conflict();
        long seq = s.sequence() + 1;
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeDecide(
                                tenant,
                                space,
                                suite,
                                revision,
                                seq,
                                op,
                                a.actor(),
                                now,
                                s.check_no())));
        if ("publish".equals(op))
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeAllow(tenant, space, suite, revision, seq)));
        else runtimeStore.write(new RuntimeStore.RuntimeDisallow(tenant, space, suite, revision));
        return Map.of("suiteId",suite,"revision",revision,"sequence",seq,"published","publish".equals(op));
    }

    private RuntimeStore.RuntimeLatestView environment(Actor actor, String id) {
        access.member(actor,space(actor));
        RuntimeStore.RuntimeLatestView s =
                found(
                        runtimeStore.read(
                                new RuntimeStore.RuntimeEnvironment(
                                        actor.tenant(), actor.space(), id)));
        if (!published(s)) throw new Failure(409,"SUITE_NOT_PUBLISHED");
        return s;
    }

    public long requireEnvironment(Actor actor, String environmentId) {
        return environment(actor, environmentId).revision();
    }

    public String isolated(Actor a, String origin, String environmentId, String purpose) {
        return isolated(a, origin, environmentId, purpose, null);
    }

    public String isolated(
            Actor a, String origin, String environmentId, String purpose, String agent) {
        if (!Thread.holdsLock(db) || !access.rehearsal() || a.node()) throw Failure.forbidden();
        return isolation.open(a,a.space(),origin,environmentId,purpose,environment(a,environmentId),
                new Budget.Usage(null, null, agent, null));
    }

    public void releaseIsolated(Actor a, String runId, boolean success) {
        if (!Thread.holdsLock(db) || !access.rehearsal() || a.node()) throw Failure.forbidden();
        isolation.close(a,runId,success);
    }

    public void cancel(String tenant, String jobId) {
        if (!Thread.holdsLock(db)) throw Failure.unavailable();
        if (runtimeStore.write(new RuntimeStore.RuntimeCancelJob(tenant, jobId)) != 1)
            throw new Failure(409, "RUNTIME_CLEANUP_REQUIRED");
    }

    private RuntimeStore.RuntimeLatestView selectedEnvironment(
            Actor original, RuntimeSelection selected) {
        var target = selected.executor();
        if (!Thread.holdsLock(db) || !original.tenant().equals(target.tenant()) || original.node()) throw Failure.forbidden();
        RuntimeStore.RuntimeLatestView suite =
                environment(target, selected.release().environment_id());
        if (suite.revision() != selected.release().environment_rev()) throw Failure.forbidden();
        return suite;
    }

    private String isolateDelegate(
            Actor original, RuntimeSelection selected, String origin, String job) {
        RuntimeStore.RuntimeLatestView suite = selectedEnvironment(original, selected);
        return isolation.open(
                original,
                selected.executor().space(),
                origin,
                selected.release().environment_id(),
                "delegate",
                suite,
                new Budget.Usage(selected.id(), job, null, null));
    }

    public void enqueue(
            Actor original, RuntimeSelection selected, String execution, String session) {
        enqueue(original,selected,execution,session,0);
    }

    public void enqueue(
            Actor original,
            RuntimeSelection selected,
            String execution,
            String session,
            long notBeforeMs) {
        if (!leases.hasJobs()) throw Failure.unavailable();
        queue(
                original,
                execution,
                session,
                selected.release().environment_id(),
                selectedEnvironment(original, selected),
                notBeforeMs);
    }

    private void queue(
            Actor a,
            String job,
            String session,
            String environment,
            RuntimeStore.RuntimeLatestView s,
            long notBeforeMs) {
        if (notBeforeMs < 0 || notBeforeMs > Fields.MAX_SAFE_INTEGER) throw Failure.invalid();
        String t = a.tenant();
        String space = s.space_id();
        int synthetic = environment == null ? 1 : 0;
        long membership = a.space() == null ? a.identityEpoch() : access.member(a,a.space());
        String scope =
                Secrets.hash(
                        s.scope_hash(),
                        Long.toString(s.check_no()),
                        a.actor(),
                        Objects.toString(a.space(), ""),
                        session,
                        String.valueOf(environment),
                        Long.toString(membership),
                        Long.toString(a.identityEpoch()),
                        Integer.toString(synthetic));
        RuntimeStore.RuntimeWorkspaceView disk =
                runtimeStore.read(
                        new RuntimeStore.RuntimeWorkspace(t, space, a.actor(), session, synthetic));
        String workspace = disk == null ? Database.id() : disk.workspace_id();
        if (disk == null)
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeNewWorkspace(
                                    t,
                                    space,
                                    workspace,
                                    a.actor(),
                                    session,
                                    s.suite_id(),
                                    s.revision(),
                                    synthetic,
                                    scope,
                                    s.check_no())));
        else if (!scope.equals(disk.scope_hash()))
            throw new Failure(409, "WORKSPACE_SCOPE_CHANGED");
        RuntimeStore.RuntimeJobView prev =
                runtimeStore.read(new RuntimeStore.RuntimeJob(t, space, job));
        if (prev != null) {
            if (!workspace.equals(prev.workspace_id()) || prev.not_before_ms() != notBeforeMs)
                throw new Failure(409, "SUBMISSION_CONFLICT");
            return;
        }
        if (disk != null && Set.of("gap", "pending").contains(disk.checkpoint_state()))
            throw new Failure(409, "WORKSPACE_RECOVERY_REQUIRED");
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeEnqueue(
                                t,
                                space,
                                job,
                                workspace,
                                a.identityEpoch(),
                                membership,
                                environment,
                                a.space(),
                                System.currentTimeMillis(),
                                notBeforeMs)));
    }

    private Object node(Actor actor, String op, JsonNode in) {
        if (!access.rehearsal()) throw Failure.forbidden();
        String action = "runtime." + op;
        if ("status".equals(op) && in.has("sweep")) return db.transaction(() -> {
            access.require(actor, action);
            access.require(actor, "runtime.cleanup");
            access.require(actor, "runtime.reclaim");
            return leases.sweep(actor,in);
        });
        if ("status".equals(op) && in.has("cleanupRequest")) return db.transaction(() -> {
            access.require(actor, action);
            access.require(actor, "runtime.cleanup");
            return leases.cleanupStatus(actor,in);
        });
        // A restarted worker has no lease. It may close its local receipt, never re-enter the run.
        if ("status".equals(op) && in.has("runId")) {
            boolean original = in.has("claim");
            if (original) {
                shape(in,"runId","instanceId","claim");
                JsonNode claim = in.path("claim");
                Fields.only(claim,"requestId","provider","jobId");
                // Look up only a previously audited claim for this actor, never perform a new claim.
                Object receipt = access.command(actor,"runtime.claim",claim,() -> { throw Failure.invisible(); });
                if (!(receipt instanceof JsonNode prior)
                        || !id(in,"runId").equals(prior.path("ticket").path("runId").textValue())
                        || !id(in,"instanceId").equals(prior.path("ticket").path("instanceId").textValue()))
                    throw Failure.invisible();
            } else shape(in,"runId","instanceId");
            return db.transaction(
                    () -> {
                        access.require(actor, action);
                        RuntimeStore.RuntimeActiveView r =
                                found(
                                        runtimeStore.read(
                                                new RuntimeStore.RuntimeActive(
                                                        actor.tenant(),
                                                        actor.space(),
                                                        id(in, "runId"))));
                        if ((!original && !actor.actor().equals(r.node_id()))
                                || !id(in, "instanceId").equals(r.instance_id()))
                            throw Failure.invisible();
                        boolean closed =
                                r.job_end() != null
                                        && r.instance_end() != null
                                        && r.writer_end() != null
                                        && r.ended_ms() != null;
                        return Map.of("state", closed ? r.state() : "pending");
                    });
        }
        if (leases.hasJobs() && !Set.of("reclaim","release","cleanup","abort","observe").contains(op))
            leases.refresh(actor,op,in);
        if ("generate".equals(op)) return turns.generate(actor,in);
        if ("status".equals(op) || "context".equals(op)) {
            shape(in, "ticket");
            return db.transaction(
                    () -> {
                        access.require(actor, action);
                        RuntimeStore.RuntimeActiveView r =
                                leases.ticket(actor, in, "status".equals(op), false);
                        if ("context".equals(op)) return turns.context(actor, r);
                        return Map.of(
                                "state",
                                r.state(),
                                "version",
                                r.version(),
                                "jobExpiresAt",
                                r.job_until(),
                                "instanceExpiresAt",
                                r.instance_until());
                    });
        }
        return access.command(
                actor,
                action,
                in,
                () -> {
                    if ("claim".equals(op)) return leases.claim(actor, in);
                    if ("cleanup".equals(op)) return leases.cleanup(actor, in);
                    if ("reclaim".equals(op)) return leases.reclaim(actor, in);
                    RuntimeStore.RuntimeActiveView r =
                            leases.ticket(
                                    actor,
                                    in,
                                    false,
                                    Set.of("abort", "release", "observe").contains(op));
                    return switch (op) {
                        case "renew" -> leases.renew(r, in);
                        case "observe" -> leases.observe(actor, r, in);
                        case "abort" -> leases.abort(actor, r, in);
                        case "connect" -> workspace.connect(actor, r, in);
                        case "mount" -> workspace.mount(actor, r, in);
                        case "freeze" -> turns.freeze(actor, r, in);
                        case "save" -> workspace.save(actor, r, in);
                        case "handback" -> workspace.handback(actor, r, in);
                        case "release" -> workspace.release(actor, r, in);
                        default -> throw Failure.invisible();
                    };
                });
    }

    public record DelegateLease(String run, long deadline) {}

    public DelegateLease startDelegate(
            Actor a,
            RuntimeSelection child,
            String origin,
            String job,
            String id,
            String device,
            long deadline,
            long now) {
        String t = a.tenant();
        String s = child.executor().space();
        String key = Database.id();
        String instance = Database.id();
        String run = isolateDelegate(a, child, origin, job);
        var proof = found(runtimeStore.read(new RuntimeStore.RuntimeIsolation(t, s, run)));
        deadline = Math.min(deadline, proof.expires_ms());
        enqueue(a, child, run, id);
        var workspace =
                found(runtimeStore.read(new RuntimeStore.RuntimeJob(t, s, run))).workspace_id();
        access.member(new Actor(t, device, s, "", 0, true), s);
        changed(runtimeStore.write(new RuntimeStore.RuntimeNode(t, s, device, now)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeClaim(t, s, run, System.currentTimeMillis())));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeAllocate(
                                t, s, key, workspace, Database.id(), instance, deadline)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeCapacity(t, s, key, now)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeRun(
                                t, s, run, run, device, "active", now, deadline)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeInstance(t, s, instance, run, key, 1)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeInstanceLease(
                                t, s, instance, Database.id(), device, deadline)));
        String evidence = Secrets.hash("local", proof.file_key(), run);
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeRecord(
                                "active", evidence, t, s, key, 1, instance, 1)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeObserve(
                                t, s, key, 1, Database.id(), "created", evidence, now)));
        return new DelegateLease(run, deadline);
    }

    public void finishDelegate(Actor owner, Projections.ChildLease row, boolean success, long now) {
        String t = owner.tenant();
        String run = row.child_run();
        String s = row.child_space();
        String key = row.resource_key();
        String request = Database.id();
        String actor = owner.actor();
        String state = success ? "done" : "aborted";
        long epoch = row.owner_epoch();
        long rev = row.rev();
        changed(runtimeStore.write(new RuntimeStore.RuntimeFinish(t, s, run, state, now)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeRetire(t, s, key, epoch, rev)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeReleaseIntent(
                                t, s, key, epoch, request, actor, now)));
        releaseIsolated(owner, run, success);
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeObserve(
                                t,
                                s,
                                key,
                                epoch,
                                request,
                                "released",
                                Secrets.hash(run, request),
                                now)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeReleaseReceipt(now, t, s, key, epoch, actor)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeRelease(t, s, key, epoch, rev + 1)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeFree(now, t, s, key)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeStopInstanceLease(
                                now, t, s, row.instance_id(), row.lease_id())));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeStopInstance(
                                now, state, t, s, row.instance_id(), epoch)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeState("released", t, s, run, "active")));
        changed(runtimeStore.write(new RuntimeStore.RuntimeEnd(state, t, s, run)));
    }

    public List<Projections.RuntimeBindingsView> availableEnvironments(
            String tenantId, String spaceId, Long expiresMs) {
        return runtimeStore.list(new RuntimeStore.RuntimeBindings(tenantId, spaceId, expiresMs));
    }

    public Projections.RuntimePriorIsolationView ownedIsolation(
            String tenantId, String ownerId, String runId) {
        return runtimeStore.read(new RuntimeStore.RuntimeByOwner(tenantId, ownerId, runId));
    }
}
