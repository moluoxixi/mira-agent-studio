package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import io.mira.platform.Database.Row;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;
import java.util.Objects;
import java.util.TreeMap;
import java.util.function.LongSupplier;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;

final class Db03RuntimeLease {
    private final Database db;
    private final Db03Access access;
    private final Db03Budget budget;
    private final LongSupplier now;
    private Db03Runtime.Jobs jobs;

    Db03RuntimeLease(Database db, Db03Access access, Db03Budget budget) {
        this(db,access,budget,System::currentTimeMillis);
    }

    void attach(Db03Runtime.Jobs jobs) {
        this.jobs = jobs;
    }

    Db03RuntimeLease(Database db, Db03Access access, Db03Budget budget, LongSupplier now) {
        this.db = db;
        this.now = now;
        this.access = access;
        this.budget = budget;
    }

    static void state(boolean condition) {
        if (!condition) throw new Failure(409, "RUNTIME_STATE_CONFLICT");
    }

    private static void current(boolean condition) {
        if (!condition) throw new Failure(409, "STALE_RUNTIME_LEASE");
    }

    private static boolean recovery(Row row) {
        return row.number("job_epoch") > 1 || row.number("instance_epoch") > 1;
    }

    Db03Actor owner(Row r) {
        String t = r.text("tenant_id"), space = r.text("space_id"), owner = r.text("owner_id");
        Row identity = db.one("access.current", t,owner);
        String consumer = r.text("consumer_space");
        Row membership = consumer == null ? identity : db.one("access.space",t,consumer,owner,now.getAsLong());
        Row suite = db.one("runtime.suite", t,space,r.text("suite_id"),r.number("revision"));
        if (identity == null || membership == null || suite == null
                || identity.number("identity_epoch") != r.number("identity_epoch")
                || (consumer == null ? identity.number("identity_epoch") : membership.number("membership_epoch")) != r.number("membership_epoch")
                || r.number("check_no")!=suite.number("check_no")
                || ("withdraw".equals(suite.text("action")) && r.number("probe")!=1) || !Db03Runtime.simulated(access, suite, now.getAsLong()))
            throw Failure.forbidden();
        if (r.number("synthetic") == 0) {
            if (jobs == null) throw Failure.forbidden();
            jobs.recheck(t,r.text("job_id"));
            Row env = db.one("runtime.environment",t,space,r.text("environment_id"));
            if (env == null || !"publish".equals(env.text("action")) || !"fast".equals(env.text("provider"))
                    || env.fields().get("allowed_sequence") == null || env.number("allowed_sequence") != env.number("sequence")
                    || !env.text("scope_hash").equals(suite.text("scope_hash"))) throw Failure.forbidden();
        }
        return new Db03Actor(t,owner,consumer,"",identity.number("identity_epoch"),false);
    }

    static String signature(Db03Actor actor, Object body) {
        if (!actor.node() || !actor.sessionId().startsWith("w-")) throw Failure.forbidden();
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(actor.sessionId().substring(2).getBytes(StandardCharsets.US_ASCII),"HmacSHA256"));
            var canonical = Db03Access.canonical(Json.object(Json.bytes(body)));
            return HexFormat.of().formatHex(mac.doFinal(Json.bytes(canonical)));
        } catch (GeneralSecurityException | IOException exception) {
            throw Failure.unavailable();
        }
    }

    private static Map<String, Object> plan(Db03Actor a, Row r, boolean reuse) {
        var ticket = Map.of("jobId",r.text("job_id"),"runId",r.text("run_id"),"instanceId",r.text("instance_id"),
                "jobLease",r.text("job_lease"),"instanceLease",r.text("instance_lease"),
                "jobEpoch",r.number("job_epoch"),"instanceEpoch",r.number("instance_epoch"),
                "ownerEpoch",r.number("acquired_epoch"),"writerEpoch",r.number("issued_writer"));
        var data = new TreeMap<String,Object>();
        data.put("ticket",ticket);
        data.put("state",r.text("state"));
        data.put("reuse",reuse);
        data.put("synthetic",r.number("synthetic") == 1);
        data.put("scope",r.text("scope_hash"));
        data.put("engine",r.text("engine"));
        data.put("suiteId",r.text("suite_id"));
        data.put("revision",r.number("revision"));
        data.put("provider",r.text("provider"));
        data.put("workspaceId",r.text("workspace_id"));
        data.put("allocationId",r.text("allocation_id"));
        data.put("resourceKey",r.text("resource_key"));
        data.put("candidateId",r.text("candidate_id"));
        data.put("mountId",r.text("mount_id"));
        data.put("deadline",r.number("deadline_ms"));
        data.put("jobExpiresAt",r.number("job_until"));
        data.put("instanceExpiresAt",r.number("instance_until"));
        data.put("timeoutSeconds",r.number("timeout_seconds"));
        data.put("saveReserveSeconds",r.number("reserve_seconds"));
        data.put("idleDestroySeconds",r.number("idle_seconds"));
        if (reuse) data.put("providerReceipt",r.text("provider_receipt"));
        if (r.number("version") != 0) {
            data.put("base",Map.of("id",r.text("copy_id"),"version",r.number("version"),
                    "digest",r.text("digest"),"bytes",r.number("size_bytes")));
            data.put("threadId",r.text("thread_id"));
            data.put("offset",r.number("native_offset"));
        }
        data.put("signature",signature(a,data));
        return data;
    }

    private static Db03Actor payer(Db03Actor actor, Row r) {
        return new Db03Actor(actor.tenant(),r.text("owner_id"),r.fields().containsKey("consumer_space") ? r.text("consumer_space") : actor.space(),"",0,false);
    }

    private static void matches(Row row, JsonNode in) {
        current(row.number("owner_epoch") == positive(in,"ownerEpoch")
                && row.number("rev") == positive(in,"expectedRevision"));
    }

    // A detached instance has no live job or instance lease. Only the cleanup right can be renewed.
    private static boolean cleanupExpired(Row row, long at) {
        return row.number("cleanup_since") <= at - 90_000;
    }

    private boolean dispatched(Db03Actor a, Row row, JsonNode in) {
        if (!a.actor().equals(row.fields().get("cleaner"))
                || !id(in,"cleanupRequest").equals(row.fields().get("cleanup_request")))
            throw Failure.invisible();
        state("cleaning".equals(row.text("owner_kind")) && row.text("workspace_id").equals(row.text("holder_id"))
                && row.fields().get("confirmed_ms") == null);
        current(!cleanupExpired(row,now.getAsLong()));
        return row.fields().get("dispatched_ms") != null;
    }

    Object cleanupStatus(Db03Actor a, JsonNode in) {
        shape(in,"resourceKey","ownerEpoch","expectedRevision","cleanupRequest");
        Row row = found(db.one("runtime.owned",a.tenant(),a.space(),id(in,"resourceKey")));
        matches(row,in);
        return Map.of("state","cleaning","sent",dispatched(a,row,in));
    }

    // The scan is advisory. The later claim or cleanup must still win on owner epoch and revision.
    Object sweep(Db03Actor a, JsonNode in) {
        DomainInput.only(in,"sweep","provider");
        state(Fields.bool(in,"sweep"));
        long at = now.getAsLong();
        String provider = in.has("provider") ? DomainInput.choice(in,"provider","aliyun","fast") : "aliyun";
        for (Row row : db.all("runtime.sweep",a.tenant(),a.space(),provider,at)) {
            String kind = row.text("owner_kind"), key = row.text("resource_key");
            if (row.fields().get("ended_ms") == null)
                return Map.of("state","reclaim","resourceKey",key,"ownerEpoch",row.number("owner_epoch"),
                        "expectedRevision",row.number("rev"));
            if ("cleaning".equals(kind)) {
                if (cleanupExpired(row,at))
                    return Map.of("state","takeover","resourceKey",key,"ownerEpoch",row.number("owner_epoch"),
                            "expectedRevision",row.number("rev"),"cleanupRequest",row.text("cleanup_request"));
                if (!a.actor().equals(row.text("cleaner"))) continue;
                return Map.of("state","resume","cleanupRequest",row.text("cleanup_request"),"plan",cleanupPlan(row,row.number("rev")));
            }
            boolean expired = row.number("hold_until_ms") <= at;
            if (!expired && authorizedUntil(a,key) > at) {
                try { owner(row); continue; }
                catch (Failure failure) { if (failure.status != 403) throw failure; }
            }
            return Map.of("state","cleanup","resourceKey",key,"ownerEpoch",row.number("owner_epoch"),
                    "expectedRevision",row.number("rev"),"reason",expired ? "expired" : "retire");
        }
        return Map.of("state","idle");
    }

    private static Object cleanupPlan(Row row,long rev) {
        return Map.of("state","cleaning","revision",rev,"resourceKey",row.text("resource_key"),
                "allocationId",row.text("allocation_id"),"providerReceipt",row.text("provider_receipt"),
                "ownerEpoch",row.number("owner_epoch"),"expiresAt",row.number("expires_ms"),"scope",row.text("scope_hash"),
                "version",row.number("version"));
    }

    long authorizedUntil(Db03Actor a, String key) {
        Row policy = db.one("runtime.holdPolicy",a.tenant(),a.space(),key);
        return policy == null ? 0 : policy.number("authorized_until");
    }

    Object cleanup(Db03Actor a, JsonNode in) {
        String t = a.tenant(), s = a.space(), key = id(in,"resourceKey");
        Row row = found(db.one("runtime.owned",t,s,key));
        matches(row,in);
        if (in.has("takeover")) {
            shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","cleanupRequest","takeover");
            access.require(a,"runtime.reclaim");
            state(Fields.bool(in,"takeover") && "cleaning".equals(row.text("owner_kind"))
                    && row.text("workspace_id").equals(row.text("holder_id")) && row.fields().get("confirmed_ms") == null
                    && id(in,"cleanupRequest").equals(row.fields().get("cleanup_request")));
            current(cleanupExpired(row,now.getAsLong()));
            long epoch = row.number("owner_epoch"), rev = row.number("rev");
            changed(db.update("runtime.handoff",t,s,key,epoch,rev));
            changed(db.update("runtime.assumeCleanup",a.actor(),t,s,key,epoch));
            observation(row,in,"cleanup_takeover");
            return cleanupPlan(row,rev+1);
        }
        if (in.has("dispatch")) {
            shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","cleanupRequest","dispatch");
            state(Fields.bool(in,"dispatch") && !dispatched(a,row,in));
            changed(db.update("runtime.dispatchCleanup",now.getAsLong(),t,s,key,row.number("owner_epoch"),
                    a.actor(),id(in,"cleanupRequest")));
            return Map.of("state","cleaning","sent",true);
        }
        if (!in.has("terminated")) {
            shape(in,"requestId","resourceKey","ownerEpoch","expectedRevision","reason");
            String reason = DomainInput.choice(in,"reason","expired","retire");
            state("custody".equals(row.text("owner_kind"))
                    && ("retire".equals(reason) || row.number("hold_until_ms") <= now.getAsLong()));
            retire(a,row,id(in,"requestId"));
            return cleanupPlan(row,row.number("rev")+1);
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
        String t = a.tenant(), s = a.space(), key = id(in,"resourceKey");
        Row r = found(db.one("runtime.expired",t,s,key));
        matches(r,in);
        long at = now.getAsLong();
        current(r.number("job_until") <= at || r.number("instance_until") <= at);
        String run = r.text("run_id"), kind = r.text("owner_kind");
        changed(db.update("runtime.node",t,s,a.actor(),at));
        changed(db.update("runtime.recoverJob",Database.id(),a.actor(),at+120000,t,s,run,
                r.text("job_lease"),r.number("job_epoch")));
        changed(db.update("runtime.recoverInstance",Database.id(),a.actor(),at+90000,t,s,r.text("instance_id"),
                r.text("instance_lease"),r.number("instance_epoch")));
        boolean allocated = "active".equals(kind) || "cleaning".equals(kind);
        if ("active".equals(kind)) retire(a,r,id(in,"requestId"));
        else {
            changed(db.update("runtime.handoff",t,s,key,r.number("owner_epoch"),r.number("rev")));
            if ("cleaning".equals(kind))
                changed(db.update("runtime.assumeCleanup",a.actor(),t,s,key,r.number("owner_epoch")));
        }
        if (r.text("finish_kind") == null) changed(db.update("runtime.finish",t,s,run,"abort",at));
        else if ("complete".equals(r.text("finish_kind"))
                && db.one("runtime.candidate",t,s,r.text("candidate_id"),run) == null)
            changed(db.update("runtime.cancel",t,s,run));
        changed(db.update("runtime.recover",a.actor(),allocated ? "releasing" : "pending",t,s,run,r.text("node_id"),r.text("state")));
        observation(r,in,"reclaim");
        return plan(a,found(db.one("runtime.active",t,s,run)),allocated);
    }

    // Keep the IAM call outside the lease transaction. Recheck the ticket and all local rights on commit.
    void refresh(Db03Actor a, String op, JsonNode in) {
        boolean claim = op.equals("claim");
        String t = a.tenant(), action = "runtime." + op;
        java.util.List<Row> candidates = db.transaction(() -> {
            access.require(a, action);
            if (in.has("requestId") && db.one("access.receipt",t,a.actor(),action,id(in,"requestId")) != null)
                return java.util.List.of();
            if (!claim) {
                Row run = ticket(a,in,op.equals("status"),true);
                if (recovery(run)) {
                    current(op.equals("status"));
                    return java.util.List.of();
                }
                return run.fields().get("job_end") != null || "releasing".equals(run.text("state"))
                        ? java.util.List.of() : java.util.List.of(run);
            }
            String provider = in.has("provider") ? DomainInput.choice(in,"provider","fast","aliyun") : null;
            String job = in.has("jobId") ? id(in,"jobId") : null;
            return db.all("runtime.select",t,a.space(),now.getAsLong(),job,job,provider,provider,a.actor());
        });
        for (Row row : candidates) {
            if (row.number("synthetic") != 0) continue;
            try {
                jobs.refresh(t,row.text("job_id"));
            } catch (Failure failure) {
                if (!claim || in.has("jobId") || !Set.of(401,403,404).contains(failure.status)) throw failure;
            }
        }
    }

    Object claim(Db03Actor a, JsonNode in) {
        DomainInput.only(in,"requestId","jobId","provider");
        String provider = in.has("provider") ? DomainInput.choice(in,"provider","fast","aliyun") : null;
        String job = in.has("jobId") ? id(in,"jobId") : null;
        String t = a.tenant(), s = a.space();
        for (Row row : db.all("runtime.select",t,s,now.getAsLong(),job,job,provider,provider,a.actor())) {
            Db03Actor payer;
            try {
                payer = owner(row);
            } catch (Failure reason) {
                if (job != null || !Set.of(401,403,404).contains(reason.status)) throw reason;
                continue;
            }
            long now = this.now.getAsLong();
            String workspace = row.text("workspace_id");
            String run = Database.id(), instance = Database.id();
            long expires = Math.min(row.number("proof_expires"),now + row.number("timeout_seconds")*1000);
            long reserve = row.number("reserve_seconds")*1000;
            Row resource = db.one("runtime.resource",t,s,workspace);
            String key;
            long epoch;
            if (resource == null) {
                if (db.one("runtime.occupied",t).number("n") >= 8 || expires <= now + reserve) continue;
                key = Database.id();
                epoch = 1;
                var usage = row.number("synthetic") == 0
                        ? Db03Budget.Usage.forJob(DomainInput.found(db.one("job.byExecution",t,row.text("job_id"))))
                        : Db03Budget.Usage.EMPTY;
                budget.reserve(payer,key,"runtime.compute",100,usage);
                changed(db.update("runtime.allocate",t,s,key,workspace,Database.id(),instance,expires));
                changed(db.update("runtime.capacity",t,s,key,now));
                budget.sent(payer,key);
            } else {
                expires = Math.min(expires,Math.min(resource.number("expires_ms"),authorizedUntil(a,resource.text("resource_key"))));
                if (!"custody".equals(resource.text("owner_kind")) || !"aliyun".equals(row.text("provider"))
                        || resource.number("hold_until_ms") <= now || expires <= now + reserve) continue;
                key = resource.text("resource_key");
                epoch = resource.number("owner_epoch")+1;
                changed(db.update("runtime.reuse",instance,t,s,key,epoch-1,resource.number("rev"),now,now + reserve));
            }
            String jobId = row.text("job_id");
            changed(db.update("runtime.node",t,s,a.actor(),now));
            changed(db.update("runtime.claim",t,s,jobId,now));
            changed(db.update("runtime.run",t,s,run,jobId,a.actor(),resource == null ? "creating" : "allocated",now,expires));
            changed(db.update("runtime.lease",t,s,run,Database.id(),a.actor(),Math.min(now+120000,expires)));
            changed(db.update("runtime.instance",t,s,instance,run,key,epoch));
            changed(db.update("runtime.instanceLease",t,s,instance,Database.id(),a.actor(),Math.min(now+90000,expires)));
            changed(db.update("runtime.mountPlan",t,s,run,Database.id(),Database.id(),row.number("version")));
            changed(db.update("runtime.nextWriter",t,s,workspace,row.number("writer_epoch")));
            changed(db.update("runtime.writer",t,s,workspace,row.number("writer_epoch")+1,run));
            return plan(a,found(db.one("runtime.active",t,s,run)),resource != null);
        }
        return Map.of("state","idle");
    }

    Row ticket(Db03Actor a,JsonNode input,boolean status,boolean cleanup) {
        JsonNode ticket = input.path("ticket");
        shape(ticket,"jobId","runId","instanceId","jobLease","instanceLease","jobEpoch","instanceEpoch","ownerEpoch","writerEpoch");
        Row r = found(db.one("runtime.active",a.tenant(),a.space(),id(ticket,"runId")));
        current(a.actor().equals(r.text("node_id")) && id(ticket,"jobId").equals(r.text("job_id"))
                && id(ticket,"instanceId").equals(r.text("instance_id"))
                && id(ticket,"jobLease").equals(r.text("job_lease"))
                && id(ticket,"instanceLease").equals(r.text("instance_lease"))
                && positive(ticket,"jobEpoch") == r.number("job_epoch")
                && positive(ticket,"instanceEpoch") == r.number("instance_epoch")
                && positive(ticket,"ownerEpoch") == r.number("acquired_epoch")
                && positive(ticket,"writerEpoch") == r.number("issued_writer"));
        if (status && r.fields().get("job_end") != null) return r;
        long now = this.now.getAsLong();
        current(r.fields().get("job_end") == null && r.fields().get("instance_end") == null
                && r.fields().get("writer_end") == null && r.number("job_until") > now
                && r.number("instance_until") > now && r.number("owner_epoch") == r.number("acquired_epoch")
                && r.text("instance_id").equals(r.text("holder_id")) && r.number("issued_writer") == r.number("writer_epoch")
                && "running".equals(r.text("job_state")));
        if (recovery(r)) current(cleanup || status);
        else if (!cleanup && !(status && "releasing".equals(r.text("state")))) {
            current(r.number("deadline_ms") > now && r.number("expires_ms") > now);
            owner(r);
        }
        return r;
    }

    void transition(Row r,String next) {
        changed(db.update("runtime.state",next,r.text("tenant_id"),r.text("space_id"),r.text("run_id"),r.text("state")));
    }

    void observation(Row r, JsonNode in, String kind) {
        changed(db.update("runtime.observe",r.text("tenant_id"),r.text("space_id"),r.text("resource_key"),
                r.number("owner_epoch"),id(in,"requestId"),kind,Db03Access.digest(in),now.getAsLong()));
    }

    Object renew(Row r, JsonNode in) {
        shape(in,"ticket","requestId");
        long now = this.now.getAsLong(), tail = Math.min(r.number("expires_ms"),r.number("deadline_ms"));
        long job = Math.min(tail,now+120000), instance = Math.min(tail,now+90000);
        current(tail>now && !Set.of("pending","releasing").contains(r.text("state")));
        changed(db.update("runtime.renewJob",job,r.text("tenant_id"),r.text("space_id"),r.text("run_id"),
                r.text("job_lease"),r.number("job_epoch"),r.text("node_id"),now));
        changed(db.update("runtime.renewInstance",instance,r.text("tenant_id"),r.text("space_id"),r.text("instance_id"),
                r.text("instance_lease"),r.number("instance_epoch"),r.text("node_id"),now));
        return Map.of("jobExpiresAt",job,"instanceExpiresAt",instance);
    }

    Object observe(Db03Actor a, Row r, JsonNode in) {
        String result = DomainInput.choice(in,"outcome","unique","unknown","unallocated");
        state(Set.of("creating","pending").contains(r.text("state")));
        String t = a.tenant(), s = a.space(), key = r.text("resource_key");
        boolean unique = result.equals("unique");
        String receipt = null;
        if (unique) {
            shape(in,"requestId","ticket","outcome","providerReceipt");
            receipt = id(in,"providerReceipt");
            if (db.one("runtime.findReceipt",receipt) != null) throw Failure.invisible();
        } else if (result.equals("unallocated")) {
            shape(in,"requestId","ticket","outcome","finalRefusal");
            state(Fields.bool(in,"finalRefusal"));
            changed(db.update("runtime.unallocated",t,s,key,r.number("owner_epoch"),r.number("rev")));
            changed(db.update("runtime.free",now.getAsLong(),t,s,key));
            budget.settle(payer(a,r),key,0);
            observation(r,in,"unallocated");
            close(a,r,"aborted");
            return Map.of("state","aborted");
        } else shape(in,"requestId","ticket","outcome");
        String next = unique ? "allocated" : "pending";
        observation(r,in,result);
        changed(db.update("runtime.record",unique ? "active" : "pending",receipt,t,s,key,r.number("owner_epoch"),
                r.text("instance_id"),r.number("rev")));
        if (unique && recovery(r)) {
            retire(a,found(db.one("runtime.active",t,s,r.text("run_id"))),id(in,"requestId"));
            next = "releasing";
        }
        transition(r,next);
        return Map.of("state",next);
    }

    void retire(Db03Actor a, Row r, String request) {
        String key = r.text("resource_key");
        changed(db.update("runtime.retire",a.tenant(),a.space(),key,r.number("owner_epoch"),r.number("rev")));
        changed(db.update("runtime.releaseIntent",a.tenant(),a.space(),key,r.number("owner_epoch"),request,
                a.actor(),now.getAsLong()));
    }

    Object abort(Db03Actor a, Row r,JsonNode in) {
        shape(in,"ticket","requestId");
        if ("releasing".equals(r.text("state"))) {
            changed(db.update("runtime.cancel",a.tenant(),a.space(),r.text("run_id")));
            return Map.of("state","releasing");
        }
        state("active".equals(r.text("owner_kind")));
        if ("complete".equals(r.text("finish_kind")))
            changed(db.update("runtime.cancel",a.tenant(),a.space(),r.text("run_id")));
        else changed(db.update("runtime.finish",a.tenant(),a.space(),r.text("run_id"),"abort",now.getAsLong()));
        retire(a,r,id(in,"requestId"));
        transition(r,"releasing");
        return Map.of("state","releasing");
    }

    static void proved(Row r, JsonNode in) {
        state(Objects.equals(id(in,"providerReceipt"),r.text("provider_receipt"))
                && Fields.bool(in,"stop") && Fields.bool(in,"detached")
                && Fields.bool(in,"terminated") && Fields.bool(in,"cleaned"));
    }

    void free(Db03Actor a,Row r) {
        long now = this.now.getAsLong();
        String t = a.tenant(), s = a.space(), key = r.text("resource_key");
        changed(db.update("runtime.releaseReceipt",now,t,s,key,r.number("owner_epoch"),a.actor()));
        changed(db.update("runtime.release",t,s,key,r.number("owner_epoch"),r.number("rev")));
        changed(db.update("runtime.free",now,t,s,key));
        budget.settle(payer(a,r),key,60);
    }

    void close(Db03Actor a, Row r, String outcome) {
        long now = this.now.getAsLong();
        String t = a.tenant(), s = a.space(), run = r.text("run_id"), instance = r.text("instance_id");
        changed(db.update("runtime.stopWriter",now,t,s,run,r.number("issued_writer")));
        changed(db.update("runtime.stopInstance",now,outcome,t,s,instance,r.number("acquired_epoch")));
        changed(db.update("runtime.stopInstanceLease",now,t,s,instance,r.text("instance_lease")));
        changed(db.update("runtime.stopJobLease",now,t,s,run,r.text("job_lease")));
        changed(db.update("runtime.end",outcome.equals("aborted") ? "aborted" : "done",t,s,r.text("job_id")));
        if ("aborted".equals(outcome) && r.number("synthetic") == 0) {
            if (jobs == null) throw Failure.unavailable();
            jobs.failed(t,r.text("job_id"),db.one("runtime.result",t,s,run) == null);
        }
        transition(r,outcome);
    }
}
