package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.LongSupplier;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

final class Db03RuntimeLease {
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final LongSupplier now;
    private RuntimeJobs jobs;

    Db03RuntimeLease(Database db, Db03Access access, Db03Budget budget) {
        this(db,access,budget,System::currentTimeMillis);
    }

    Db03RuntimeLease(Database db, Db03Access access, Db03Budget budget, LongSupplier now) {
        this.db = db;
        this.now = now;
        this.access = access;
        this.budget = budget;
    }

    void attach(RuntimeJobs service) {
        if (jobs != null) throw Failure.invalid();
        jobs = Objects.requireNonNull(service);
    }

    boolean hasJobs() {
        return jobs != null;
    }

    RuntimeJobs jobs() {
        if (jobs == null) throw Failure.unavailable();
        return jobs;
    }

    static void state(boolean condition) {
        if (!condition) throw new Failure(409, "RUNTIME_STATE_CONFLICT");
    }

    private static void current(boolean condition) {
        if (!condition) throw new Failure(409, "STALE_RUNTIME_LEASE");
    }

    private static boolean recovery(RuntimeStore.RuntimeActiveView row) {
        return row.job_epoch() > 1 || row.instance_epoch() > 1;
    }

    Db03Actor owner(Projections.Execution r) {
        String t = r.tenant_id();
        String space = r.space_id();
        String owner = r.owner_id();
        AccessStore.AccessCurrentView identity =
                db.access.read(new AccessStore.AccessCurrent(t, owner));
        String consumer = r.consumer_space();
        AccessStore.AccessSpaceView membership =
                consumer == null
                        ? null
                        : db.access.read(
                                new AccessStore.AccessSpace(t, consumer, owner, now.getAsLong()));
        RuntimeStore.RuntimeLatestView suite =
                db.runtime.read(
                        new RuntimeStore.RuntimeSuite(t, space, r.suite_id(), r.revision()));
        if (identity == null
                || (consumer != null && membership == null)
                || suite == null
                || identity.identity_epoch() != r.identity_epoch()
                || (consumer == null ? identity.identity_epoch() : membership.membership_epoch())
                        != r.membership_epoch()
                || r.check_no() != suite.check_no()
                || ("withdraw".equals(suite.action()) && r.probe() != 1)
                || !RuntimeRehearsal.simulated(access, suite, now.getAsLong()))
            throw Failure.forbidden();
        if (r.synthetic() == 0) {
            if (jobs == null) throw Failure.forbidden();
            jobs.recheck(t, r.job_id());
            RuntimeStore.RuntimeLatestView env =
                    db.runtime.read(
                            new RuntimeStore.RuntimeEnvironment(t, space, r.environment_id()));
            if (env == null
                    || !"publish".equals(env.action())
                    || !"fast".equals(env.provider())
                    || env.allowed_sequence() == null
                    || env.allowed_sequence() != env.sequence()
                    || !env.scope_hash().equals(suite.scope_hash())) throw Failure.forbidden();
        }
        return new Db03Actor(t, owner, consumer, "", identity.identity_epoch(), false);
    }

    static String signature(Db03Actor actor, Object body) {
        if (!actor.node() || !actor.sessionId().startsWith("w-")) throw Failure.forbidden();
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(actor.sessionId().substring(2).getBytes(StandardCharsets.US_ASCII),"HmacSHA256"));
            var canonical = Secrets.canonical(Json.object(Json.bytes(body)));
            return HexFormat.of().formatHex(mac.doFinal(Json.bytes(canonical)));
        } catch (GeneralSecurityException | IOException exception) {
            throw Failure.unavailable();
        }
    }

    private static Map<String, Object> plan(
            Db03Actor a, RuntimeStore.RuntimeActiveView r, boolean reuse) {
        var ticket =
                Map.of(
                        "jobId",
                        r.job_id(),
                        "runId",
                        r.run_id(),
                        "instanceId",
                        r.instance_id(),
                        "jobLease",
                        r.job_lease(),
                        "instanceLease",
                        r.instance_lease(),
                        "jobEpoch",
                        r.job_epoch(),
                        "instanceEpoch",
                        r.instance_epoch(),
                        "ownerEpoch",
                        r.acquired_epoch(),
                        "writerEpoch",
                        r.issued_writer());
        var data = new TreeMap<String,Object>();
        data.put("ticket",ticket);
        data.put("state", r.state());
        data.put("reuse",reuse);
        data.put("synthetic", r.synthetic() == 1);
        data.put("scope", r.scope_hash());
        data.put("engine", r.engine());
        data.put("suiteId", r.suite_id());
        data.put("revision", r.revision());
        data.put("provider", r.provider());
        data.put("workspaceId", r.workspace_id());
        data.put("allocationId", r.allocation_id());
        data.put("resourceKey", r.resource_key());
        data.put("candidateId", r.candidate_id());
        data.put("mountId", r.mount_id());
        data.put("deadline", r.deadline_ms());
        data.put("jobExpiresAt", r.job_until());
        data.put("instanceExpiresAt", r.instance_until());
        data.put("timeoutSeconds", r.timeout_seconds());
        data.put("saveReserveSeconds", r.reserve_seconds());
        data.put("idleDestroySeconds", r.idle_seconds());
        if (reuse) data.put("providerReceipt", r.provider_receipt());
        if (r.version() != 0) {
            data.put(
                    "base",
                    Map.of(
                            "id",
                            r.copy_id(),
                            "version",
                            r.version(),
                            "digest",
                            r.digest(),
                            "bytes",
                            r.size_bytes()));
            data.put("threadId", r.thread_id());
            data.put("offset", r.native_offset());
        }
        data.put("signature",signature(a,data));
        return data;
    }

    private static Db03Actor payer(Db03Actor actor, Projections.Resource r) {
        return new Db03Actor(
                actor.tenant(),
                r.owner_id(),
                r instanceof RuntimeStore.RuntimeActiveView active
                        ? active.consumer_space()
                        : actor.space(),
                "",
                0,
                false);
    }

    private static void matches(Projections.Resource row, JsonNode in) {
        current(
                row.owner_epoch() == positive(in, "ownerEpoch")
                        && row.rev() == positive(in, "expectedRevision"));
    }

    // A detached instance has no live job or instance lease. Only the cleanup right can be renewed.
    private static boolean cleanupExpired(Projections.Cleanup row, long at) {
        return row.cleanup_since() <= at - 90_000;
    }

    private boolean dispatched(Db03Actor a, RuntimeStore.RuntimeOwnedView row, JsonNode in) {
        if (!a.actor().equals(row.cleaner())
                || !id(in, "cleanupRequest").equals(row.cleanup_request()))
            throw Failure.invisible();
        state(
                "cleaning".equals(row.owner_kind())
                        && row.workspace_id().equals(row.holder_id())
                        && row.confirmed_ms() == null);
        current(!cleanupExpired(row,now.getAsLong()));
        return row.dispatched_ms() != null;
    }

    Object cleanupStatus(Db03Actor a, JsonNode in) {
        shape(in,"resourceKey","ownerEpoch","expectedRevision","cleanupRequest");
        RuntimeStore.RuntimeOwnedView row =
                found(
                        db.runtime.read(
                                new RuntimeStore.RuntimeOwned(
                                        a.tenant(), a.space(), id(in, "resourceKey"))));
        matches(row,in);
        return Map.of("state","cleaning","sent",dispatched(a,row,in));
    }

    // The scan is advisory. The later claim or cleanup must still win on owner epoch and revision.
    Object sweep(Db03Actor a, JsonNode in) {
        Fields.only(in,"sweep","provider");
        state(Fields.bool(in,"sweep"));
        long at = now.getAsLong();
        String provider = in.has("provider") ? Fields.choice(in,"provider","aliyun","fast") : "aliyun";
        for (RuntimeStore.RuntimeSweepView row :
                db.runtime.list(
                        new RuntimeStore.RuntimeSweep(a.tenant(), a.space(), provider, at))) {
            String kind = row.owner_kind();
            String key = row.resource_key();
            if (row.ended_ms() == null)
                return Map.of(
                        "state",
                        "reclaim",
                        "resourceKey",
                        key,
                        "ownerEpoch",
                        row.owner_epoch(),
                        "expectedRevision",
                        row.rev());
            if ("cleaning".equals(kind)) {
                if (cleanupExpired(row, at))
                    return Map.of(
                            "state",
                            "takeover",
                            "resourceKey",
                            key,
                            "ownerEpoch",
                            row.owner_epoch(),
                            "expectedRevision",
                            row.rev(),
                            "cleanupRequest",
                            row.cleanup_request());
                if (!a.actor().equals(row.cleaner())) continue;
                return Map.of(
                        "state",
                        "resume",
                        "cleanupRequest",
                        row.cleanup_request(),
                        "plan",
                        cleanupPlan(row, row.rev()));
            }
            boolean expired = row.hold_until_ms() <= at;
            if (!expired && authorizedUntil(a,key) > at) {
                try { owner(row); continue; }
                catch (Failure failure) { if (failure.status != 403) throw failure; }
            }
            return Map.of(
                    "state",
                    "cleanup",
                    "resourceKey",
                    key,
                    "ownerEpoch",
                    row.owner_epoch(),
                    "expectedRevision",
                    row.rev(),
                    "reason",
                    expired ? "expired" : "retire");
        }
        return Map.of("state","idle");
    }

    private static Object cleanupPlan(Projections.Cleanup row, long rev) {
        return Map.of(
                "state",
                "cleaning",
                "revision",
                rev,
                "resourceKey",
                row.resource_key(),
                "allocationId",
                row.allocation_id(),
                "providerReceipt",
                row.provider_receipt(),
                "ownerEpoch",
                row.owner_epoch(),
                "expiresAt",
                row.expires_ms(),
                "scope",
                row.scope_hash(),
                "version",
                row.version());
    }

    long authorizedUntil(Db03Actor a, String key) {
        RuntimeStore.RuntimeHoldPolicyView policy =
                db.runtime.read(new RuntimeStore.RuntimeHoldPolicy(a.tenant(), a.space(), key));
        return policy == null ? 0 : policy.authorized_until();
    }

    Object cleanup(Db03Actor a, JsonNode in) {
        String t = a.tenant();
        String s = a.space();
        String key = id(in,"resourceKey");
        RuntimeStore.RuntimeOwnedView row =
                found(db.runtime.read(new RuntimeStore.RuntimeOwned(t, s, key)));
        matches(row,in);
        if (in.has("takeover")) {
            shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","cleanupRequest","takeover");
            access.require(a,"runtime.reclaim");
            state(
                    Fields.bool(in, "takeover")
                            && "cleaning".equals(row.owner_kind())
                            && row.workspace_id().equals(row.holder_id())
                            && row.confirmed_ms() == null
                            && id(in, "cleanupRequest").equals(row.cleanup_request()));
            current(cleanupExpired(row,now.getAsLong()));
            long epoch = row.owner_epoch();
            long rev = row.rev();
            changed(db.runtime.write(new RuntimeStore.RuntimeHandoff(t, s, key, epoch, rev)));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeAssumeCleanup(a.actor(), t, s, key, epoch)));
            observation(row,in,"cleanup_takeover");
            return cleanupPlan(row,rev+1);
        }
        if (in.has("dispatch")) {
            shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","cleanupRequest","dispatch");
            state(Fields.bool(in,"dispatch") && !dispatched(a,row,in));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeDispatchCleanup(
                                    now.getAsLong(),
                                    t,
                                    s,
                                    key,
                                    row.owner_epoch(),
                                    a.actor(),
                                    id(in, "cleanupRequest"))));
            return Map.of("state","cleaning","sent",true);
        }
        if (!in.has("terminated")) {
            shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","reason");
            String reason = Fields.choice(in,"reason","expired","retire");
            state(
                    "custody".equals(row.owner_kind())
                            && ("retire".equals(reason) || row.hold_until_ms() <= now.getAsLong()));
            retire(a,row,id(in,"requestId"));
            return cleanupPlan(row, row.rev() + 1);
        }
        shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","cleanupRequest",
                "stop","terminated","cleaned","detached","providerReceipt");
        state(dispatched(a,row,in));
        proved(row,in);
        free(a,row);
        return Map.of("state","released");
    }

    // Recovery never replays a create or model submission. It only transfers reconciliation and cleanup rights.
    Object reclaim(Db03Actor a, JsonNode in) {
        shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision");
        String t = a.tenant();
        String s = a.space();
        String key = id(in,"resourceKey");
        RuntimeStore.RuntimeActiveView r =
                found(db.runtime.read(new RuntimeStore.RuntimeExpired(t, s, key)));
        matches(r,in);
        long at = now.getAsLong();
        current(r.job_until() <= at || r.instance_until() <= at);
        String run = r.run_id();
        String kind = r.owner_kind();
        changed(db.runtime.write(new RuntimeStore.RuntimeNode(t, s, a.actor(), at)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRecoverJob(
                                Database.id(),
                                a.actor(),
                                at + 120000,
                                t,
                                s,
                                run,
                                r.job_lease(),
                                r.job_epoch())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRecoverInstance(
                                Database.id(),
                                a.actor(),
                                at + 90000,
                                t,
                                s,
                                r.instance_id(),
                                r.instance_lease(),
                                r.instance_epoch())));
        boolean allocated = "active".equals(kind) || "cleaning".equals(kind);
        if ("active".equals(kind)) retire(a,r,id(in,"requestId"));
        else {
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeHandoff(t, s, key, r.owner_epoch(), r.rev())));
            if ("cleaning".equals(kind))
                changed(
                        db.runtime.write(
                                new RuntimeStore.RuntimeAssumeCleanup(
                                        a.actor(), t, s, key, r.owner_epoch())));
        }
        if (r.finish_kind() == null)
            changed(db.runtime.write(new RuntimeStore.RuntimeFinish(t, s, run, "abort", at)));
        else if ("complete".equals(r.finish_kind())
                && db.runtime.read(new RuntimeStore.RuntimeCandidate(t, s, r.candidate_id(), run))
                        == null)
            changed(db.runtime.write(new RuntimeStore.RuntimeCancel(t, s, run)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRecover(
                                a.actor(),
                                allocated ? "releasing" : "pending",
                                t,
                                s,
                                run,
                                r.node_id(),
                                r.state())));
        observation(r,in,"reclaim");
        return plan(
                a, found(db.runtime.read(new RuntimeStore.RuntimeActive(t, s, run))), allocated);
    }

    // Keep the IAM call outside the lease transaction. Recheck the ticket and all local rights on commit.
    void refresh(Db03Actor a, String op, JsonNode in) {
        boolean claim = "claim".equals(op);
        String t = a.tenant();
        String action = "runtime." + op;
        java.util.List<? extends Projections.Execution> candidates =
                db.transaction(
                        () -> {
                            access.require(a, action);
                            if (in.has("requestId")
                                    && db.access.read(
                                                    new AccessStore.AccessReceipt(
                                                            t,
                                                            a.actor(),
                                                            action,
                                                            id(in, "requestId")))
                                            != null) return java.util.List.of();
                            if (!claim) {
                                RuntimeStore.RuntimeActiveView run =
                                        ticket(a, in, "status".equals(op), true);
                                if (recovery(run)) {
                                    current("status".equals(op));
                                    return java.util.List.of();
                                }
                                return run.job_end() != null || "releasing".equals(run.state())
                                        ? java.util.List.of()
                                        : java.util.List.of(run);
                            }
                            String provider =
                                    in.has("provider")
                                            ? Fields.choice(in, "provider", "fast", "aliyun")
                                            : null;
                            String job = in.has("jobId") ? id(in, "jobId") : null;
                            return db.runtime.list(
                                    new RuntimeStore.RuntimeSelect(
                                            t,
                                            a.space(),
                                            now.getAsLong(),
                                            job,
                                            provider,
                                            a.actor()));
                        });
        for (var row : candidates) {
            if (row.synthetic() != 0) continue;
            try {
                jobs().refresh(t, row.job_id());
            } catch (Failure failure) {
                if (!claim || in.has("jobId") || !Set.of(401,403,404).contains(failure.status)) throw failure;
            }
        }
    }

    Object claim(Db03Actor a, JsonNode in) {
        Fields.only(in,"requestId","jobId","provider");
        String provider = in.has("provider") ? Fields.choice(in,"provider","fast","aliyun") : null;
        String job = in.has("jobId") ? id(in,"jobId") : null;
        String t = a.tenant();
        String s = a.space();
        for (RuntimeStore.RuntimeSelectView row :
                db.runtime.list(
                        new RuntimeStore.RuntimeSelect(
                                t, s, now.getAsLong(), job, provider, a.actor()))) {
            Db03Actor payer;
            try {
                payer = owner(row);
            } catch (Failure reason) {
                if (job != null || !Set.of(401,403,404).contains(reason.status)) throw reason;
                continue;
            }
            long now = this.now.getAsLong();
            String workspace = row.workspace_id();
            String run = Database.id();
            String instance = Database.id();
            long expires = Math.min(row.proof_expires(), now + row.timeout_seconds() * 1000);
            long reserve = row.reserve_seconds() * 1000;
            RuntimeStore.RuntimeResourceView resource =
                    db.runtime.read(new RuntimeStore.RuntimeResource(t, s, workspace));
            String key;
            long epoch;
            if (resource == null) {
                if (db.runtime.read(new RuntimeStore.RuntimeOccupied(t)).n() >= 8
                        || expires <= now + reserve) continue;
                key = Database.id();
                epoch = 1;
                var usage =
                        row.synthetic() == 0
                                ? Db03Budget.Usage.forJob(
                                        DomainInput.found(
                                                db.jobs.read(
                                                        new JobsStore.JobByExecution(
                                                                t, row.job_id()))))
                                : Db03Budget.Usage.EMPTY;
                budget.reserve(payer,key,"runtime.compute",100,usage);
                changed(
                        db.runtime.write(
                                new RuntimeStore.RuntimeAllocate(
                                        t, s, key, workspace, Database.id(), instance, expires)));
                changed(db.runtime.write(new RuntimeStore.RuntimeCapacity(t, s, key, now)));
                budget.sent(payer,key);
            } else {
                expires =
                        Math.min(
                                expires,
                                Math.min(
                                        resource.expires_ms(),
                                        authorizedUntil(a, resource.resource_key())));
                if (!"custody".equals(resource.owner_kind())
                        || !"aliyun".equals(row.provider())
                        || resource.hold_until_ms() <= now
                        || expires <= now + reserve) continue;
                key = resource.resource_key();
                epoch = resource.owner_epoch() + 1;
                changed(
                        db.runtime.write(
                                new RuntimeStore.RuntimeReuse(
                                        instance,
                                        t,
                                        s,
                                        key,
                                        epoch - 1,
                                        resource.rev(),
                                        now,
                                        now + reserve)));
            }
            String jobId = row.job_id();
            changed(db.runtime.write(new RuntimeStore.RuntimeNode(t, s, a.actor(), now)));
            changed(db.runtime.write(new RuntimeStore.RuntimeClaim(t, s, jobId, now)));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeRun(
                                    t,
                                    s,
                                    run,
                                    jobId,
                                    a.actor(),
                                    resource == null ? "creating" : "allocated",
                                    now,
                                    expires)));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeLease(
                                    t,
                                    s,
                                    run,
                                    Database.id(),
                                    a.actor(),
                                    Math.min(now + 120000, expires))));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeInstance(t, s, instance, run, key, epoch)));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeInstanceLease(
                                    t,
                                    s,
                                    instance,
                                    Database.id(),
                                    a.actor(),
                                    Math.min(now + 90000, expires))));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeMountPlan(
                                    t, s, run, Database.id(), Database.id(), row.version())));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeNextWriter(
                                    t, s, workspace, row.writer_epoch())));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeWriter(
                                    t, s, workspace, row.writer_epoch() + 1, run)));
            return plan(
                    a,
                    found(db.runtime.read(new RuntimeStore.RuntimeActive(t, s, run))),
                    resource != null);
        }
        return Map.of("state","idle");
    }

    RuntimeStore.RuntimeActiveView ticket(
            Db03Actor a, JsonNode input, boolean status, boolean cleanup) {
        JsonNode ticket = input.path("ticket");
        shape(ticket,"jobId","runId","instanceId","jobLease","instanceLease","jobEpoch","instanceEpoch","ownerEpoch","writerEpoch");
        RuntimeStore.RuntimeActiveView r =
                found(
                        db.runtime.read(
                                new RuntimeStore.RuntimeActive(
                                        a.tenant(), a.space(), id(ticket, "runId"))));
        current(
                a.actor().equals(r.node_id())
                        && id(ticket, "jobId").equals(r.job_id())
                        && id(ticket, "instanceId").equals(r.instance_id())
                        && id(ticket, "jobLease").equals(r.job_lease())
                        && id(ticket, "instanceLease").equals(r.instance_lease())
                        && positive(ticket, "jobEpoch") == r.job_epoch()
                        && positive(ticket, "instanceEpoch") == r.instance_epoch()
                        && positive(ticket, "ownerEpoch") == r.acquired_epoch()
                        && positive(ticket, "writerEpoch") == r.issued_writer());
        if (status && r.job_end() != null) return r;
        long now = this.now.getAsLong();
        current(
                r.job_end() == null
                        && r.instance_end() == null
                        && r.writer_end() == null
                        && r.job_until() > now
                        && r.instance_until() > now
                        && r.owner_epoch() == r.acquired_epoch()
                        && r.instance_id().equals(r.holder_id())
                        && r.issued_writer() == r.writer_epoch()
                        && "running".equals(r.job_state()));
        if (recovery(r)) current(cleanup || status);
        else if (!cleanup && !(status && "releasing".equals(r.state()))) {
            current(r.deadline_ms() > now && r.expires_ms() > now);
            owner(r);
        }
        return r;
    }

    void transition(RuntimeStore.RuntimeActiveView r, String next) {
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeState(
                                next, r.tenant_id(), r.space_id(), r.run_id(), r.state())));
    }

    void observation(Projections.Resource r, JsonNode in, String kind) {
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeObserve(
                                r.tenant_id(),
                                r.space_id(),
                                r.resource_key(),
                                r.owner_epoch(),
                                id(in, "requestId"),
                                kind,
                                Secrets.digest(in),
                                now.getAsLong())));
    }

    Object renew(RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId");
        long now = this.now.getAsLong();
        long tail = Math.min(r.expires_ms(), r.deadline_ms());
        long job = Math.min(tail,now+120000);
        long instance = Math.min(tail,now+90000);
        current(tail > now && !Set.of("pending", "releasing").contains(r.state()));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRenewJob(
                                job,
                                r.tenant_id(),
                                r.space_id(),
                                r.run_id(),
                                r.job_lease(),
                                r.job_epoch(),
                                r.node_id(),
                                now)));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRenewInstance(
                                instance,
                                r.tenant_id(),
                                r.space_id(),
                                r.instance_id(),
                                r.instance_lease(),
                                r.instance_epoch(),
                                r.node_id(),
                                now)));
        return Map.of("jobExpiresAt",job,"instanceExpiresAt",instance);
    }

    Object observe(Db03Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        String result = Fields.choice(in,"outcome","unique","unknown","unallocated");
        state(Set.of("creating", "pending").contains(r.state()));
        String t = a.tenant();
        String s = a.space();
        String key = r.resource_key();
        boolean unique = "unique".equals(result);
        String receipt = null;
        if (unique) {
            shape(in,"requestId","ticket","outcome","providerReceipt");
            receipt = id(in,"providerReceipt");
            if (db.runtime.read(new RuntimeStore.RuntimeFindReceipt(receipt)) != null)
                throw Failure.invisible();
        } else if ("unallocated".equals(result)) {
            shape(in,"requestId","ticket","outcome","finalRefusal");
            state(Fields.bool(in,"finalRefusal"));
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeUnallocated(
                                    t, s, key, r.owner_epoch(), r.rev())));
            changed(db.runtime.write(new RuntimeStore.RuntimeFree(now.getAsLong(), t, s, key)));
            budget.settle(payer(a,r),key,0);
            observation(r,in,"unallocated");
            close(a,r,"aborted");
            return Map.of("state","aborted");
        } else shape(in,"requestId","ticket","outcome");
        String next = unique ? "allocated" : "pending";
        observation(r,in,result);
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRecord(
                                unique ? "active" : "pending",
                                receipt,
                                t,
                                s,
                                key,
                                r.owner_epoch(),
                                r.instance_id(),
                                r.rev())));
        if (unique && recovery(r)) {
            retire(
                    a,
                    found(db.runtime.read(new RuntimeStore.RuntimeActive(t, s, r.run_id()))),
                    id(in, "requestId"));
            next = "releasing";
        }
        transition(r,next);
        return Map.of("state",next);
    }

    void retire(Db03Actor a, Projections.Resource r, String request) {
        String key = r.resource_key();
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRetire(
                                a.tenant(), a.space(), key, r.owner_epoch(), r.rev())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeReleaseIntent(
                                a.tenant(),
                                a.space(),
                                key,
                                r.owner_epoch(),
                                request,
                                a.actor(),
                                now.getAsLong())));
    }

    Object abort(Db03Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId");
        if ("releasing".equals(r.state())) {
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeCancel(a.tenant(), a.space(), r.run_id())));
            return Map.of("state","releasing");
        }
        state("active".equals(r.owner_kind()));
        if ("complete".equals(r.finish_kind()))
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeCancel(a.tenant(), a.space(), r.run_id())));
        else
            changed(
                    db.runtime.write(
                            new RuntimeStore.RuntimeFinish(
                                    a.tenant(), a.space(), r.run_id(), "abort", now.getAsLong())));
        retire(a,r,id(in,"requestId"));
        transition(r,"releasing");
        return Map.of("state","releasing");
    }

    static void proved(Projections.Resource r, JsonNode in) {
        state(
                Objects.equals(id(in, "providerReceipt"), r.provider_receipt())
                        && Fields.bool(in, "stop")
                        && Fields.bool(in, "detached")
                        && Fields.bool(in, "terminated")
                        && Fields.bool(in, "cleaned"));
    }

    void free(Db03Actor a, Projections.Resource r) {
        long now = this.now.getAsLong();
        String t = a.tenant();
        String s = a.space();
        String key = r.resource_key();
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeReleaseReceipt(
                                now, t, s, key, r.owner_epoch(), a.actor())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeRelease(t, s, key, r.owner_epoch(), r.rev())));
        changed(db.runtime.write(new RuntimeStore.RuntimeFree(now, t, s, key)));
        budget.settle(payer(a,r),key,60);
    }

    void close(Db03Actor a, RuntimeStore.RuntimeActiveView r, String outcome) {
        long now = this.now.getAsLong();
        String t = a.tenant();
        String s = a.space();
        String run = r.run_id();
        String instance = r.instance_id();
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeStopWriter(now, t, s, run, r.issued_writer())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeStopInstance(
                                now, outcome, t, s, instance, r.acquired_epoch())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeStopInstanceLease(
                                now, t, s, instance, r.instance_lease())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeStopJobLease(now, t, s, run, r.job_lease())));
        changed(
                db.runtime.write(
                        new RuntimeStore.RuntimeEnd(
                                "aborted".equals(outcome) ? "aborted" : "done", t, s, r.job_id())));
        if ("aborted".equals(outcome) && r.synthetic() == 0) {
            jobs().failed(
                    t,
                    r.job_id(),
                    db.runtime.read(new RuntimeStore.RuntimeResult(t, s, run)) == null);
        }
        transition(r,outcome);
    }
}
