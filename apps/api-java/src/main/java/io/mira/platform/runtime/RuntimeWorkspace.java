package io.mira.platform.runtime;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.Fields.bool;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.isSafeInteger;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.runtime.RuntimeLease.state;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Actor;

import java.util.Map;

/** Version candidates are immutable. Only the transaction delivering the result can advance the visible head. */
final class RuntimeWorkspace {
    private final RuntimeStore runtimeStore;
    private final Database db;
    private final RuntimeLease leases;
    private final RuntimeTurns turns;

    RuntimeWorkspace(Database db, RuntimeLease leases, RuntimeTurns turns) {
        this.db = db;
        this.runtimeStore = new RuntimeStore(this.db);
        this.leases = leases;
        this.turns = turns;
    }

    private static long deadline(RuntimeStore.RuntimeActiveView r, long expires) {
        state(
                expires <= Math.min(r.deadline_ms(), r.expires_ms())
                        && expires > System.currentTimeMillis() + 1000 * r.reserve_seconds());
        return expires;
    }

    Object connect(Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId","providerReceipt","expiresAt");
        state(
                "aliyun".equals(r.provider())
                        && "allocated".equals(r.state())
                        && id(in, "providerReceipt").equals(r.provider_receipt()));
        long previous = deadline(r,positive(in,"expiresAt"));
        state(r.acquired_epoch() > 1 && previous == r.expires_ms());
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeConnectIntent(
                                a.tenant(), a.space(), r.run_id(), id(in, "requestId"), previous)));
        leases.observation(r,in,"connect");
        leases.transition(r,"connecting");
        return Map.of("state","connecting","deadline",previous);
    }

    Object mount(Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId","mountId","baseVersion","proof","expiresAt","providerReceipt");
        boolean reuse = r.acquired_epoch() > 1;
        long base = r.base_version();
        String run = r.run_id();
        String mount = id(in, "mountId");
        String expected =
                Secrets.hash(
                        run,
                        mount,
                        r.scope_hash(),
                        Long.toString(base),
                        base == 0 ? "" : r.digest(),
                        Long.toString(r.issued_writer()));
        state(
                (reuse ? "connecting" : "allocated").equals(r.state())
                        && mount.equals(r.mount_id())
                        && expected.equals(id(in, "proof"))
                        && isSafeInteger(in.path("baseVersion"))
                        && in.path("baseVersion").longValue() == base
                        && base == r.version()
                        && id(in, "providerReceipt").equals(r.provider_receipt()));
        String t = a.tenant();
        String s = a.space();
        long expires = deadline(r,positive(in,"expiresAt"));
        if (reuse)
            changed(
                    runtimeStore.write(
                            new RuntimeStore.RuntimeConnected(
                                    expires, System.currentTimeMillis(), t, s, run, expires)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeWindow(
                                expires,
                                t,
                                s,
                                r.resource_key(),
                                r.owner_epoch(),
                                r.instance_id(),
                                r.rev(),
                                expires)));
        changed(runtimeStore.write(new RuntimeStore.RuntimeMount(expected, t, s, run, mount)));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeRestore(t, s, run, r.scope_hash(), expected)));
        leases.observation(r,in,reuse ? "reconnected" : "mounted");
        leases.transition(r,"active");
        return Map.of("state","active","deadline",expires);
    }

    Object save(Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId","checkpoint","nativePosition","retain","quiescent");
        state(
                "finalizing".equals(r.state())
                        && "complete".equals(r.finish_kind())
                        && bool(in, "quiescent"));
        JsonNode ref = in.path("checkpoint");
        JsonNode pos = in.path("nativePosition");
        shape(ref,"id","version","digest","bytes");
        shape(pos,"engine","format","threadId","offset");
        boolean hold = bool(in,"retain");
        if (hold) state("aliyun".equals(r.provider()) && r.idle_seconds() > 0);
        String copy = id(ref,"id");
        String digest = id(ref,"digest");
        String thread = id(pos,"threadId");
        long bytes = positive(ref,"bytes");
        long offset = positive(pos,"offset");
        long version = positive(ref,"version");
        state(
                copy.equals(r.candidate_id())
                        && digest.matches("[a-f0-9]{64}")
                        && bytes <= 12 * 1024 * 1024
                        && r.version() == r.base_version()
                        && version == r.base_version() + 1
                        && "mira-rehearsal-v1".equals(id(pos, "format"))
                        && id(pos, "engine").equals(r.engine())
                        && (version == 1
                                ? offset == 1
                                : offset == r.native_offset() + 1 && thread.equals(r.thread_id())));
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeCopy(
                                a.tenant(),
                                a.space(),
                                copy,
                                r.workspace_id(),
                                digest,
                                bytes,
                                System.currentTimeMillis(),
                                r.run_id(),
                                thread,
                                offset)));
        if (!hold) leases.retire(a,r,id(in,"requestId"));
        String next = hold ? "saved" : "releasing";
        leases.transition(r,next);
        return Map.of("state",next,"version",version);
    }

    static long holdUntil(long now, long idleSeconds, long provider, long proof, long policy) {
        return Math.min(Math.min(now+1000*idleSeconds,provider),Math.min(proof,policy));
    }

    Object handback(Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        shape(in,"ticket","requestId","stop","detached","cleaned","channelRevoked","providerReceipt");
        state(
                "aliyun".equals(r.provider())
                        && r.idle_seconds() > 0
                        && "saved".equals(r.state())
                        && bool(in, "stop")
                        && bool(in, "detached")
                        && bool(in, "cleaned")
                        && bool(in, "channelRevoked")
                        && id(in, "providerReceipt").equals(r.provider_receipt()));
        long now = System.currentTimeMillis();
        long until =
                holdUntil(
                        now,
                        r.idle_seconds(),
                        r.expires_ms(),
                        r.proof_expires(),
                        leases.authorizedUntil(a, r.resource_key()));
        state(until > now && r.expires_ms() > now + 1000 * r.reserve_seconds());
        changed(
                runtimeStore.write(
                        new RuntimeStore.RuntimeHandback(
                                until,
                                a.tenant(),
                                a.space(),
                                r.resource_key(),
                                r.owner_epoch(),
                                r.instance_id(),
                                r.rev())));
        leases.observation(r,in,"handback");
        turns.complete(a,r);
        leases.close(a,r,"detached");
        return Map.of("state", "done", "holdUntil", until, "ownerEpoch", r.owner_epoch() + 1);
    }

    Object release(Actor a, RuntimeStore.RuntimeActiveView r, JsonNode in) {
        state("releasing".equals(r.state()));
        if (in.has("dispatch")) {
            shape(in,"ticket","requestId","dispatch");
            state("aliyun".equals(r.provider()) && bool(in, "dispatch"));
            String key = r.resource_key();
            RuntimeStore.RuntimeOwnedView intent =
                    found(
                            runtimeStore.read(
                                    new RuntimeStore.RuntimeOwned(a.tenant(), a.space(), key)));
            state(
                    "cleaning".equals(intent.owner_kind())
                            && a.actor().equals(intent.cleaner())
                            && r.instance_id().equals(intent.holder_id())
                            && intent.confirmed_ms() == null);
            boolean first = intent.dispatched_ms() == null;
            if (first)
                changed(
                        runtimeStore.write(
                                new RuntimeStore.RuntimeDispatchCleanup(
                                        System.currentTimeMillis(),
                                        a.tenant(),
                                        a.space(),
                                        key,
                                        r.owner_epoch(),
                                        a.actor(),
                                        intent.cleanup_request())));
            return Map.of("state","releasing","maySend",first);
        }
        shape(in,"ticket","requestId","stop","detached","terminated","cleaned","providerReceipt");
        RuntimeLease.proved(r,in);
        boolean delivered = "complete".equals(r.finish_kind());
        if (delivered) turns.complete(a,r);
        leases.free(a,r);
        leases.close(a,r,delivered ? "released" : "aborted");
        return Map.of("state",delivered ? "done" : "aborted");
    }
}
