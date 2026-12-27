package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import io.mira.platform.Database.Row;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;

final class Db03Runtime {
    interface Jobs {
        void refresh(String tenant, String executionId);
        String prompt(String tenant, String jobId);
        String historyPrompt(String tenant, String jobId, String prior);
        String generate(String tenant, String jobId, String prompt);
        void complete(String tenant, String jobId, String answer);
        void failed(String tenant, String jobId, boolean retryable);
        void recheck(String tenant, String jobId);
    }

    static final Set<String> NODE_OPERATIONS = Set.of("claim","status","renew","observe","connect","mount",
            "context","generate","freeze","save","release","abort","handback","reclaim","cleanup");
    private static final Set<String> ENVIRONMENT = Set.of("catalog","configure","check","publish","withdraw","bind","inspect");
    static final Map<String, Set<String>> ROUTES;
    static {
        var actions = new HashSet<>(ENVIRONMENT);
        actions.addAll(NODE_OPERATIONS);
        actions.add("enqueue");
        ROUTES = Map.of("runtime", Set.copyOf(actions), "environments", ENVIRONMENT);
    }

    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final Db03RuntimeLease leases;
    private final Db03RuntimeIsolation isolation;
    private final Db03RuntimeTurns turns;
    private final Db03RuntimeWorkspace workspace;
    private Jobs jobs;
    private static final List<String> SUITES = List.of("E1", "E2", "E3", "E4");

    Db03Runtime(Database db, Db03Access access, Db03Budget budget) {
        this.db = db;
        this.access = access;
        this.budget = budget;
        leases = new Db03RuntimeLease(db,access,budget);
        isolation = new Db03RuntimeIsolation(db,access,budget);
        turns = new Db03RuntimeTurns(db,access,leases,() -> jobs);
        workspace = new Db03RuntimeWorkspace(db,leases,turns);
    }

    void attach(Jobs service) {
        if (jobs != null) throw Failure.invalid();
        jobs = Objects.requireNonNull(service);
        leases.attach(jobs);
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        space(actor);
        String op = operation.substring(operation.indexOf('.') + 1);
        if (NODE_OPERATIONS.contains(op) != actor.node()) throw Failure.forbidden();
        String action = "runtime." + op;
        if (actor.node()) return node(actor, op, input);
        if (op.equals("catalog") || op.equals("inspect")) {
            if (op.equals("catalog")) shape(input);
            else DomainInput.only(input,"jobId");
            return db.transaction(() -> {
                access.require(actor, action);
                if (op.equals("inspect") && input.has("jobId")) return turns.inspect(actor,input);
                if (op.equals("inspect"))
                    return Map.of("resources", db.all("runtime.resources", actor.tenant(), actor.space())
                                    .stream().map(Row::fields).toList(),
                            "workspaces", db.all("runtime.disks", actor.tenant(), actor.space())
                                    .stream().map(Row::fields).toList());
                return Map.of("rehearsal", access.rehearsal(),
                        "suites", SUITES.stream().map(s -> describe(actor, s)).toList(),
                        "bindings", db.all("runtime.bindings", actor.tenant(), actor.space(), System.currentTimeMillis())
                                .stream().filter(this::published)
                                .map(Db03Runtime::binding).toList());
            });
        }
        return access.command(actor, action, input, () -> configure(actor, op, input));
    }

    private static Map<String,Object> binding(Row row) {
        var result=new TreeMap<String,Object>();
        result.put("environmentId",row.text("environmentId"));
        result.put("suiteId",row.text("suiteId"));
        result.put("revision",row.number("revision"));
        if (row.number("sequence")>1) {
            result.put("sequence",row.number("sequence"));
            result.put("checkNo",row.number("check_no"));
        }
        return result;
    }

    private static String provider(String suite) {
        return suite.equals("E1") || suite.equals("E2") ? "aliyun" : "fast";
    }

    private static String engine(String suite) {
        return suite.equals("E1") || suite.equals("E3") ? "codex" : "dsh";
    }

    private Row latest(Db03Actor actor, String suite) {
        return db.one("runtime.latest", actor.tenant(), actor.space(), suite);
    }

    private Map<String,Object> describe(Db03Actor a, String suite) {
        Row s = latest(a, suite);
        var data = new TreeMap<String,Object>();
        data.put("suiteId", suite);
        data.put("provider", provider(suite));
        data.put("engine", engine(suite));
        data.put("revision", s == null ? 0 : s.number("revision"));
        data.put("timeoutSeconds", s == null ? 1200 : s.number("timeout_seconds"));
        data.put("saveReserveSeconds", s == null ? 60 : s.number("reserve_seconds"));
        data.put("idleDestroySeconds", s == null ? 0 : s.number("idle_seconds"));
        String evidence = s == null ? "unverified" : "withdraw".equals(s.text("action")) ? "withdrawn"
                : s.number("expires_ms") <= System.currentTimeMillis() ? "expired"
                : simulated(s) ? "simulated" : "unverified";
        boolean allowed = s != null && published(s);
        data.put("evidence", evidence);
        String stage = s == null ? "none" : phase(a,s);
        data.put("recheck",stage);
        data.put("sequence",s == null ? 0 : s.number("sequence"));
        data.put("checkNo",s == null ? 0 : s.number("check_no"));
        data.put("expiresAt",s == null ? 0 : s.number("expires_ms"));
        data.put("published", allowed);
        data.put("canBind", allowed);
        data.put("reason", allowed ? "" : evidence.equals("withdrawn") || evidence.equals("expired")
                ? "已撤回或过期，请重新配置和验证新版本" : provider(suite).equals("aliyun")
                ? "尚未实联，需获准后完成云端运行及销毁恢复验证" : access.rehearsal()
                ? "请先配置并发布本地演练套件" : "需核验双节点 Fast 运行与销毁恢复证据");
        if (!stage.equals("none")) data.put("reason", switch (stage) {
            case "create" -> "请发起本地演练，核验保存和销毁。";
            case "running" -> "演练已排队或正在运行，请等节点收尾后刷新。";
            case "restore" -> "首轮已销毁，请发起跨节点恢复演练。";
            case "ready" -> "跨节点恢复已验证。可重发同一修订，原绑定不恢复。";
            default -> "证明已失效，请重新配置并核对运行环境。";
        });
        return data;
    }

    private static String scope(Db03Access access, String tenant, String space, String suite, long revision,
                                long timeout, long reserve, long idle) {
        // runtime-v1 denotes the pinned loopback template, channel, network, storage and Home format.
        String local=Secrets.hash(access.config().installationId(), Database.BACKEND, tenant, space, suite,
                "runtime-v1", Long.toString(revision), Long.toString(timeout), Long.toString(reserve), Long.toString(idle));
        String profile=access.config().environment().get("MIRA_DB03_REHEARSAL_"+suite+"_SCOPE");
        if (profile==null) return local;
        return profile.matches("[a-f0-9]{64}") ? Secrets.hash("runtime-profile-v1",local,profile) : "";
    }

    private static String proof(String scope, long expires, long check) {
        return check==1 ? Secrets.hash("rehearsal-v2",scope,Long.toString(expires))
                : Secrets.hash("rehearsal-v3",scope,Long.toString(expires),Long.toString(check));
    }

    static boolean simulated(Db03Access access, Row s, long now) {
        String suite = s.text("suite_id");
        return access.rehearsal() && "simulated".equals(s.text("evidence")) && s.number("expires_ms") > now
                && !s.text("scope_hash").isEmpty() && provider(suite).equals(s.text("provider")) && engine(suite).equals(s.text("engine"))
                && s.text("scope_hash").equals(scope(access, s.text("tenant_id"), s.text("space_id"), suite,
                    s.number("revision"), s.number("timeout_seconds"), s.number("reserve_seconds"), s.number("idle_seconds")))
                && s.text("proof_hash").equals(proof(s.text("scope_hash"), s.number("expires_ms"),s.number("check_no")));
    }

    private boolean simulated(Row s) {
        return simulated(access, s, System.currentTimeMillis());
    }

    private boolean published(Row s) {
        return simulated(s) && s.text("provider").equals("fast") && "publish".equals(s.text("action"))
                && s.number("released_check") == s.number("check_no")
                && s.fields().get("allowed_sequence") != null && s.number("sequence") == s.number("allowed_sequence");
    }

    private Row probe(Db03Actor a,Row s) {
        return db.one("runtime.probe",a.tenant(),a.space(),s.text("suite_id"),s.number("revision"),
                s.number("check_no"),s.number("sequence"));
    }

    private String phase(Db03Actor a,Row s) {
        if (!access.rehearsal() || !"fast".equals(s.text("provider")) || !"withdraw".equals(s.text("action")))
            return "none";
        if (!simulated(access,s,0)) return "blocked";
        Row probe = probe(a,s);
        if (probe == null || s.number("expires_ms") <= System.currentTimeMillis()) return "create";
        if ("restore".equals(probe.text("phase")) && !a.actor().equals(probe.text("inspector"))) return "blocked";
        return probe.text("phase");
    }

    private static void pin(Row s,JsonNode in) {
        // The original one-off publication predates receipt sequence pins.
        boolean pinned = in.has("expectedSequence") || in.has("expectedCheck");
        if (!pinned && s.number("check_no")==1 && s.number("sequence")<=1) return;
        if (!pinned || !in.path("expectedSequence").isIntegralNumber() || !in.path("expectedSequence").canConvertToLong()
                || in.path("expectedSequence").longValue()!=s.number("sequence")
                || positive(in,"expectedCheck")!=s.number("check_no")) throw conflict();
    }

    private Object check(Db03Actor a,Row s,JsonNode in,long now) {
        shape(in,"requestId","suiteId","expectedRevision","expectedSequence","expectedCheck","phase");
        pin(s,in);
        String t=a.tenant(), space=a.space(), suite=s.text("suite_id");
        long revision=s.number("revision"), seq=s.number("sequence"), no=s.number("check_no");
        String next=DomainInput.choice(in,"phase","create","restore");
        if (!"fast".equals(s.text("provider")) || !simulated(access,s,0)) throw new Failure(409,"UNVERIFIED_SUITE");
        if (!next.equals(phase(a,s)) || latest(a,suite).number("revision")!=revision) throw conflict();
        String job=Database.id();
        boolean first=next.equals("create");
        String session=first ? job : found(probe(a,s)).text("first_job");
        if (first) {
            long expires=now+86400000L;
            no++;
            changed(db.update("runtime.proof",t,space,suite,revision,"simulated",
                    proof(s.text("scope_hash"),expires,no),expires,no));
            s=found(db.one("runtime.suite",t,space,suite,revision));
        }
        queue(a,job,session,null,s,0);
        turns.sample(a,job,DomainInput.object().put("question",next).put("privateNote",first ? "stock=8" : "stock=6"));
        if (first) changed(db.update("runtime.startProbe",t,space,suite,revision,no,seq,a.actor(),job));
        else changed(db.update("runtime.continueProbe",job,t,space,suite,revision,no,seq,a.actor()));
        return Map.of("suiteId",suite,"revision",revision,"checkNo",no,"sequence",seq,"jobId",job,"phase",next);
    }

    private Object configure(Db03Actor a, String op, JsonNode in) {
        String tenant = a.tenant(), space = a.space(), suite = id(in,"suiteId");
        if (!SUITES.contains(suite)) throw Failure.invalid();
        long now = System.currentTimeMillis();
        if (op.equals("configure")) {
            shape(in,"requestId","suiteId","expectedRevision","timeoutSeconds","saveReserveSeconds","idleDestroySeconds");
            Row prior = latest(a,suite);
            long revision = DomainInput.revision(in,prior == null ? 0 : prior.number("revision"));
            long timeout = positive(in,"timeoutSeconds"), reserve = positive(in,"saveReserveSeconds");
            var value = in.path("idleDestroySeconds");
            if (!value.isIntegralNumber() || !value.canConvertToLong()) throw Failure.invalid();
            long idle = value.longValue();
            if (timeout > 86400 || reserve >= timeout || idle < 0 || idle > 86400
                    || provider(suite).equals("fast") && (timeout < 60 || idle != 0)) throw Failure.invalid();
            String scope = scope(access, tenant, space, suite, revision, timeout, reserve, idle);
            if (scope.isEmpty()) throw new Failure(409,"UNVERIFIED_SUITE");
            long expires = now + 86400000L;
            db.update("runtime.template",tenant,suite,provider(suite),engine(suite));
            changed(db.update("runtime.configure",tenant,space,suite,revision,scope,timeout,reserve,idle));
            changed(db.update("runtime.proof",tenant,space,suite,revision,
                    access.rehearsal() ? "simulated" : "unverified", proof(scope, expires,1), expires,1));
            return describe(a,suite);
        }
        long revision = positive(in, "expectedRevision");
        Row s = found(db.one("runtime.suite",tenant,space,suite,revision));
        if (op.equals("check")) return check(a,s,in,now);
        if (op.equals("enqueue")) {
            DomainInput.only(in,"requestId","suiteId","expectedRevision","sessionId","question","privateNote");
            if (!simulated(s) || "withdraw".equals(s.text("action"))) throw Failure.forbidden();
            String job = Database.id();
            queue(a,job,id(in,"sessionId"),null,s,0);
            turns.sample(a,job,in);
            return Map.of("jobId",job,"state","queued");
        }
        if (op.equals("bind")) {
            DomainInput.only(in,"requestId","suiteId","expectedRevision","environmentId","expectedSequence","expectedCheck");
            pin(s,in);
            if (!published(s)) throw new Failure(409,"SUITE_NOT_PUBLISHED");
            String environment = id(in,"environmentId");
            changed(db.update("runtime.bind",tenant,space,environment,suite,revision,s.number("sequence")));
            changed(db.update("runtime.grant",tenant,space,environment,a.actor(),now));
            db.update("runtime.default",tenant,space,environment);
            return Map.of("environmentId",environment,"suiteId",suite,"revision",revision);
        }
        DomainInput.only(in,"requestId","suiteId","expectedRevision","expectedSequence","expectedCheck");
        pin(s,in);
        if (op.equals("publish")) {
            if (!simulated(s) || !s.text("provider").equals("fast")) throw new Failure(409,"UNVERIFIED_SUITE");
            if ("publish".equals(s.text("action")) || latest(a,suite).number("revision") != revision) throw conflict();
            if (s.number("sequence")!=0 && !"ready".equals(phase(a,s))) throw new Failure(409,"UNVERIFIED_SUITE");
        } else if (!op.equals("withdraw") || "withdraw".equals(s.text("action"))) throw conflict();
        long seq = s.number("sequence") + 1;
        changed(db.update("runtime.decide",tenant,space,suite,revision,seq,op,a.actor(),now,s.number("check_no")));
        if (op.equals("publish")) changed(db.update("runtime.allow",tenant,space,suite,revision,seq));
        else db.update("runtime.disallow",tenant,space,suite,revision);
        return Map.of("suiteId",suite,"revision",revision,"sequence",seq,"published",op.equals("publish"));
    }

    private Row environment(Db03Actor actor, String id) {
        access.member(actor,space(actor));
        Row s = found(db.one("runtime.environment",actor.tenant(),actor.space(),id));
        if (!published(s)) throw new Failure(409,"SUITE_NOT_PUBLISHED");
        return s;
    }

    long requireEnvironment(Db03Actor actor, String environmentId) {
        return environment(actor,environmentId).number("revision");
    }

    String isolated(Db03Actor a, String origin, String environmentId, String purpose) {
        return isolated(a, origin, environmentId, purpose, null);
    }

    String isolated(Db03Actor a, String origin, String environmentId, String purpose, String agent) {
        if (!Thread.holdsLock(db) || !access.rehearsal() || a.node()) throw Failure.forbidden();
        return isolation.open(a,a.space(),origin,environmentId,purpose,environment(a,environmentId),
                new Db03Budget.Usage(null, null, agent, null));
    }

    void releaseIsolated(Db03Actor a, String runId, boolean success) {
        if (!Thread.holdsLock(db) || !access.rehearsal() || a.node()) throw Failure.forbidden();
        isolation.close(a,runId,success);
    }

    void cancel(String tenant, String jobId) {
        if (!Thread.holdsLock(db)) throw Failure.unavailable();
        if (db.update("runtime.cancelJob",tenant,jobId) != 1) throw new Failure(409,"RUNTIME_CLEANUP_REQUIRED");
    }

    private Row selectedEnvironment(Db03Actor original, Db03Deployments.Selection selected) {
        var target = selected.executor();
        if (!Thread.holdsLock(db) || !original.tenant().equals(target.tenant()) || original.node()) throw Failure.forbidden();
        Row suite = environment(target,selected.release().text("environment_id"));
        if (suite.number("revision") != selected.release().number("environment_rev")) throw Failure.forbidden();
        return suite;
    }

    String isolateDelegate(Db03Actor original, Db03Deployments.Selection selected, String origin, String job) {
        Row suite = selectedEnvironment(original,selected);
        return isolation.open(original,selected.executor().space(),origin,
                selected.release().text("environment_id"),"delegate",suite,new Db03Budget.Usage(selected.id(), job, null, null));
    }

    void enqueue(Db03Actor original, Db03Deployments.Selection selected, String execution, String session) {
        enqueue(original,selected,execution,session,0);
    }

    void enqueue(Db03Actor original, Db03Deployments.Selection selected, String execution, String session, long notBeforeMs) {
        if (jobs == null) throw Failure.unavailable();
        queue(original,execution,session,selected.release().text("environment_id"),
                selectedEnvironment(original,selected),notBeforeMs);
    }

    void enqueue(Db03Actor actor, String jobId, String sessionId, String environmentId) {
        if (jobs == null || !Thread.holdsLock(db)) throw Failure.unavailable();
        queue(actor,jobId,sessionId,environmentId,environment(actor,environmentId),0);
    }

    private void queue(Db03Actor a, String job, String session, String environment, Row s, long notBeforeMs) {
        if (notBeforeMs < 0 || notBeforeMs > 9007199254740991L) throw Failure.invalid();
        String t = a.tenant(), space = s.text("space_id");
        int synthetic = environment == null ? 1 : 0;
        long membership = a.space() == null ? a.identityEpoch() : access.member(a,a.space());
        String scope = Secrets.hash(s.text("scope_hash"),Long.toString(s.number("check_no")),a.actor(),Objects.toString(a.space(),""),session,String.valueOf(environment),
                Long.toString(membership),Long.toString(a.identityEpoch()),Integer.toString(synthetic));
        Row disk = db.one("runtime.workspace",t,space,a.actor(),session,synthetic);
        String workspace = disk == null ? Database.id() : disk.text("workspace_id");
        if (disk == null) changed(db.update("runtime.newWorkspace",t,space,workspace,a.actor(),session,
                s.text("suite_id"),s.number("revision"),synthetic,scope,s.number("check_no")));
        else if (!scope.equals(disk.text("scope_hash"))) throw new Failure(409,"WORKSPACE_SCOPE_CHANGED");
        Row prev = db.one("runtime.job",t,space,job);
        if (prev != null) {
            if (!workspace.equals(prev.text("workspace_id")) || prev.number("not_before_ms") != notBeforeMs)
                throw new Failure(409,"SUBMISSION_CONFLICT");
            return;
        }
        if (disk != null && Set.of("gap","pending").contains(disk.text("checkpoint_state")))
            throw new Failure(409,"WORKSPACE_RECOVERY_REQUIRED");
        changed(db.update("runtime.enqueue",t,space,job,workspace,a.identityEpoch(),membership,environment,a.space(),
                System.currentTimeMillis(),notBeforeMs));
    }

    private Object node(Db03Actor actor, String op, JsonNode in) {
        if (!access.rehearsal()) throw Failure.forbidden();
        String action = "runtime." + op;
        if (op.equals("status") && in.has("sweep")) return db.transaction(() -> {
            access.require(actor, action);
            access.require(actor, "runtime.cleanup");
            access.require(actor, "runtime.reclaim");
            return leases.sweep(actor,in);
        });
        if (op.equals("status") && in.has("cleanupRequest")) return db.transaction(() -> {
            access.require(actor, action);
            access.require(actor, "runtime.cleanup");
            return leases.cleanupStatus(actor,in);
        });
        // A restarted worker has no lease. It may close its local receipt, never re-enter the run.
        if (op.equals("status") && in.has("runId")) {
            boolean original = in.has("claim");
            if (original) {
                shape(in,"runId","instanceId","claim");
                JsonNode claim = in.path("claim");
                DomainInput.only(claim,"requestId","provider","jobId");
                // Look up only a previously audited claim for this actor, never perform a new claim.
                Object receipt = access.command(actor,"runtime.claim",claim,() -> { throw Failure.invisible(); });
                if (!(receipt instanceof JsonNode prior)
                        || !id(in,"runId").equals(prior.path("ticket").path("runId").textValue())
                        || !id(in,"instanceId").equals(prior.path("ticket").path("instanceId").textValue()))
                    throw Failure.invisible();
            } else shape(in,"runId","instanceId");
            return db.transaction(() -> {
                access.require(actor, action);
                Row r = found(db.one("runtime.active",actor.tenant(),actor.space(),id(in,"runId")));
                if ((!original && !actor.actor().equals(r.text("node_id")))
                        || !id(in,"instanceId").equals(r.text("instance_id")))
                    throw Failure.invisible();
                boolean closed = r.fields().get("job_end") != null && r.fields().get("instance_end") != null
                        && r.fields().get("writer_end") != null && r.fields().get("ended_ms") != null;
                return Map.of("state",closed ? r.text("state") : "pending");
            });
        }
        if (jobs != null && !Set.of("reclaim","release","cleanup","abort","observe").contains(op))
            leases.refresh(actor,op,in);
        if (op.equals("generate")) return turns.generate(actor,in);
        if (op.equals("status") || op.equals("context")) {
            shape(in, "ticket");
            return db.transaction(() -> {
                access.require(actor, action);
                Row r = leases.ticket(actor,in,op.equals("status"),false);
                if (op.equals("context")) return turns.context(actor,r);
                return Map.of("state",r.text("state"),"version",r.number("version"),
                        "jobExpiresAt",r.number("job_until"),"instanceExpiresAt",r.number("instance_until"));
            });
        }
        return access.command(actor,action,in,() -> {
            if (op.equals("claim")) return leases.claim(actor,in);
            if (op.equals("cleanup")) return leases.cleanup(actor,in);
            if (op.equals("reclaim")) return leases.reclaim(actor,in);
            Row r = leases.ticket(actor,in,false,Set.of("abort","release","observe").contains(op));
            return switch (op) {
                case "renew" -> leases.renew(r,in);
                case "observe" -> leases.observe(actor,r,in);
                case "abort" -> leases.abort(actor,r,in);
                case "connect" -> workspace.connect(actor,r,in);
                case "mount" -> workspace.mount(actor,r,in);
                case "freeze" -> turns.freeze(actor,r,in);
                case "save" -> workspace.save(actor,r,in);
                case "handback" -> workspace.handback(actor,r,in);
                case "release" -> workspace.release(actor,r,in);
                default -> throw Failure.invisible();
            };
        });
    }
}
