package io.mira.platform.access;

import static io.mira.platform.access.SpaceFacts.Batch;
import static io.mira.platform.access.SpaceFacts.CHECKPOINT;
import static io.mira.platform.access.SpaceFacts.integrity;
import static io.mira.platform.access.SpaceFacts.payload;
import static io.mira.platform.access.SpaceFacts.snapshot;
import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.object;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** A candidate is encrypted evidence and does not write the active membership projection. */
public final class Switch {
    private final AccessStore accessStore;
    private final Sp1Store sp1Store;
    public static final Map<String, Set<String>> ROUTES =
            Map.of("spaces", Set.of("mode/preview", "mode/cancel", "mode/commit"));
    private final Database db;
    private final Access access;
    private final Directory directory;

    private record Desired(String id, String external, String name, String state,
            long localRev, long sourceRev, Set<String> members) {}
    private record Review(String digest, long checkpoint, long until, List<Desired> spaces,
            List<Batch> inbox, ObjectNode report) {}

    public Switch(Database db, Access access, Directory directory) {
        this.db = db;
        this.accessStore = new AccessStore(this.db);
        this.sp1Store = new Sp1Store(this.db);
        this.access = access;
        this.directory = directory;
    }

    public Object handle(Actor actor, String operation, JsonNode input) {
        String permission = "spaces.mode.commit".equals(operation) ? "spaces.mode.review" : "spaces.mode";
        return access.command(actor, operation, permission, input, () -> change(actor, operation, input));
    }

    private Object change(Actor actor, String operation, JsonNode input) {
        String tenant = actor.tenant();
        var channel = directory.channel(tenant);
        var st = accessStore.read(new AccessStore.SpaceSettings(tenant));
        long expected = Fields.positive(input, "expectedRevision");
        if (expected != st.settings_rev()) throw conflict();
        String previous = st.manifest_ref();
        var pending = previous == null ? null : access.load(tenant, "space.preview", previous);
        long epoch = pending == null ? st.last_candidate() + 1 : st.pending_epoch();
        String person = access.person(tenant, actor.actor());
        if ("spaces.mode.preview".equals(operation)) {
            Fields.shape(input, "requestId", "mode", "expectedRevision");
            String mode = Fields.choice(input, "mode", "push", "manual");
            if (mode.equals(st.space_mode())
                    || pending != null && !person.equals(pending.get("proposer").textValue()))
                throw conflict();
            var review = inspect(channel, st, epoch, mode);
            var report = review.report();
            report.put("modeEpoch", epoch)
                    .put("mode", mode)
                    .put("digest", review.digest())
                    .put(
                            "expiresAt",
                            Math.min(
                                    System.currentTimeMillis() + 300_000,
                                    review.until() > 0 ? review.until() : Fields.MAX_SAFE_INTEGER));
            var evidence = report.deepCopy().put("proposer", person).put("actor", actor.actor())
                    .put("identityEpoch", actor.identityEpoch());
            String id = access.store(tenant, "space.preview", evidence);
            changed(
                    sp1Store.write(
                            new Sp1Store.Sp1Preview(id, epoch, epoch, tenant, expected, epoch)));
            return report.put("previewId", id);
        }
        Fields.shape(input, "requestId", "previewId", "digest", "expectedRevision");
        if (pending == null || !Fields.id(input, "previewId").equals(previous)
                || !Fields.string(input, "digest").equals(pending.get("digest").textValue())) throw conflict();
        if ("spaces.mode.cancel".equals(operation)) {
            if (!person.equals(pending.get("proposer").textValue())) throw Failure.forbidden();
            changed(sp1Store.write(new Sp1Store.Sp1Cancel(tenant, expected, epoch, previous)));
            return Map.of("mode", st.space_mode(), "modeEpoch", st.mode_epoch(), "cancelled", true);
        }
        String proposer = pending.get("actor").textValue();
        if (person.equals(pending.get("proposer").textValue())
                || !access.eligible(tenant, proposer, "spaces.mode")
                || !access.person(tenant, proposer).equals(pending.get("proposer").textValue())
                || accessStore
                                .read(new AccessStore.AccessCurrent(tenant, proposer))
                                .identity_epoch()
                        != pending.get("identityEpoch").longValue()) throw Failure.forbidden();
        String mode = pending.get("mode").textValue();
        var review = inspect(channel, st, epoch, mode);
        if (!pending.get("ready").booleanValue() || !review.report().path("ready").asBoolean()
                || !review.digest().equals(pending.get("digest").textValue())
                || pending.get("expiresAt").longValue() <= System.currentTimeMillis()) throw conflict();
        if ("push".equals(mode)) {
            for (var next : review.spaces()) {
                directory.reconcile(tenant, next.id(), next.members());
                changed(
                        sp1Store.write(
                                new Sp1Store.Sp1Assign(
                                        next.name(),
                                        next.state(),
                                        next.sourceRev(),
                                        next.external(),
                                        tenant,
                                        next.id(),
                                        next.localRev())));
            }
            for (var batch : review.inbox()) directory.finish(channel, epoch, batch);
        } else {
            sp1Store.write(new Sp1Store.Sp1Detach(tenant));
        }
        changed(
                sp1Store.write(
                        new Sp1Store.Sp1Commit(
                                mode,
                                epoch,
                                "push".equals(mode) ? review.checkpoint() : 0,
                                "push".equals(mode) ? review.until() : 0,
                                tenant,
                                expected,
                                epoch,
                                previous)));
        return Map.of("mode", mode, "modeEpoch", epoch, "settingsRevision", expected + 1);
    }

    private Review inspect(
            Directory.Channel channel,
            AccessStore.SpaceSettingsView settings,
            long epoch,
            String mode) {
        String tenant = channel.tenant();
        boolean push = "push".equals(mode);
        long activeEpoch = settings.mode_epoch();
        var queue = directory.pending(channel, push ? epoch : activeEpoch);
        var local = new TreeMap<String, Sp1Store.Sp1SpacesView>();
        var facts = new ArrayList<String>();
        var report = object();
        var changes = report.putArray("changes");
        var unmatched = report.putArray("unmatched");
        var owners = report.putArray("affectedOwners");
        var desired = new ArrayList<Desired>();
        for (var space : sp1Store.list(new Sp1Store.Sp1Spaces(tenant))) {
            String id = space.space_id();
            local.put(id, space);
            facts.add(Secrets.hash(Json.bytes(Json.sortedFields(space))));
            for (var person : sp1Store.list(new Sp1Store.Sp1People(tenant, id)))
                facts.add(Secrets.hash(Json.bytes(Json.sortedFields(person))));
        }
        var snapshots = new HashMap<String, Batch>();
        Sp1Store.Sp1ReceiptView latest =
                push
                        ? null
                        : sp1Store.read(
                                new Sp1Store.Sp1Latest(tenant, channel.source(), activeEpoch));
        for (var batch : queue) {
            for (var part : batch.parts()) facts.add(part.digest());
            if (!push || batch.conflict()) unmatched.add("unresolved");
            if (CHECKPOINT.equals(batch.type())) {
                if (latest == null || latest.revision() < batch.revision())
                    latest = batch.parts().getFirst();
            } else if (snapshots.putIfAbsent(batch.external(), batch) != null) {
                unmatched.add("revision");
            }
        }
        long cutoff = 0;
        long checkpoint = 0;
        if (latest == null) {
            unmatched.add("checkpoint");
        } else {
            var cp = payload(access, latest);
            cutoff = directory.validUntil(channel, cp);
            checkpoint = latest.revision();
            facts.add(latest.digest());
            if (!mode.equals(cp.path("handover").textValue()) || !integrity(cp, cp.get("spaces"))
                    || cutoff <= System.currentTimeMillis()) unmatched.add("handover");
            if (!push
                    && (settings.gap() != null
                            || settings.valid_until() <= System.currentTimeMillis()
                            || !directory.coverage(channel, cp))) unmatched.add("cutoff");
            if (push) {
                for (var item : cp.get("spaces")) {
                    String id = item.get("spaceId").textValue();
                    String ext = item.get("externalSpaceId").textValue();
                    String state = item.get("state").textValue();
                    var current = local.remove(id);
                    var batch = snapshots.remove(ext);
                    if (current == null
                            || batch == null
                            || batch.revision() != item.get("revision").longValue()
                            || current.external_id() != null && !ext.equals(current.external_id())
                            || "disabled".equals(current.state()) && !"disabled".equals(state)) {
                        unmatched.add(id);
                        continue;
                    }
                    var snapshot = snapshot(access, batch);
                    if (snapshot == null || !Secrets.digest(snapshot).equals(item.get("digest").textValue())) {
                        unmatched.add(id);
                        continue;
                    }
                    var members = new HashSet<String>();
                    for (var subject : snapshot) {
                        var person = directory.resolve(tenant, subject);
                        if (person == null || !members.add(person)) unmatched.add(id);
                    }
                    var old = sp1Store.list(new Sp1Store.Sp1People(tenant, id));
                    var retained =
                            old.stream().filter(row -> members.contains(row.member_id())).count();
                    changes.addObject().put("spaceId", id).put("added", members.size() - retained)
                            .put("removed", old.size() - retained).put("name", item.get("name").textValue())
                            .put("externalSpaceId", ext).put("state", state);
                    if (!"disabled".equals(state) && !members.contains(current.owner()))
                        owners.add(id);
                    desired.add(
                            new Desired(
                                    id,
                                    ext,
                                    item.get("name").textValue(),
                                    state,
                                    current.revision(),
                                    batch.revision(),
                                    Set.copyOf(members)));
                }
                local.keySet().forEach(unmatched::add);
                snapshots.keySet().stream().sorted().forEach(unmatched::add);
            }
        }
        report.put("ready", unmatched.isEmpty() && owners.isEmpty());
        String digest =
                Secrets.hash(
                        tenant,
                        channel.source(),
                        Long.toString(epoch),
                        mode,
                        Long.toString(settings.settings_rev()),
                        Secrets.hash(Json.bytes(facts)),
                        Secrets.digest(report));
        return new Review(digest, checkpoint, cutoff, desired, queue, report);
    }
}
