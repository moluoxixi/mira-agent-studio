package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

import static io.mira.platform.Db03SpaceFacts.*;
import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.object;

/** A candidate is encrypted evidence and does not write the active membership projection. */
final class Db03Switch {
    static final Map<String, Set<String>> ROUTES = Map.of("spaces",
            Set.of("mode/preview", "mode/cancel", "mode/commit"));
    private final Database db;
    private final Db03Access access;
    private final Db03Directory directory;

    private record Desired(String id, String external, String name, String state,
            long localRev, long sourceRev, Set<String> members) {}
    private record Review(String digest, long checkpoint, long until, List<Desired> spaces,
            List<Batch> inbox, ObjectNode report) {}

    Db03Switch(Database db, Db03Access access, Db03Directory directory) {
        this.db = db;
        this.access = access;
        this.directory = directory;
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        String permission = operation.equals("spaces.mode.commit") ? "spaces.mode.review" : "spaces.mode";
        return access.command(actor, operation, permission, input, () -> change(actor, operation, input));
    }

    private Object change(Db03Actor actor, String operation, JsonNode input) {
        String tenant = actor.tenant();
        var channel = directory.channel(tenant);
        var st = db.one("space.settings", tenant);
        long expected = Fields.positive(input, "expectedRevision");
        if (expected != st.number("settings_rev")) throw conflict();
        String previous = st.text("manifest_ref");
        var pending = previous == null ? null : access.load(tenant, "space.preview", previous);
        long epoch = pending == null ? st.number("last_candidate") + 1 : st.number("pending_epoch");
        String person = access.person(tenant, actor.actor());
        if (operation.equals("spaces.mode.preview")) {
            Fields.shape(input, "requestId", "mode", "expectedRevision");
            String mode = DomainInput.choice(input, "mode", "push", "manual");
            if (mode.equals(st.text("space_mode")) || pending != null
                    && !person.equals(pending.get("proposer").textValue())) throw conflict();
            var review = inspect(channel, st, epoch, mode);
            var report = review.report();
            report.put("modeEpoch", epoch).put("mode", mode).put("digest", review.digest())
                    .put("expiresAt", Math.min(System.currentTimeMillis() + 300_000,
                            review.until() > 0 ? review.until() : Long.MAX_VALUE));
            var evidence = report.deepCopy().put("proposer", person).put("actor", actor.actor())
                    .put("identityEpoch", actor.identityEpoch());
            String id = access.store(tenant, "space.preview", evidence);
            changed(db.update("sp1.preview", id, epoch, epoch, tenant, expected, epoch));
            return report.put("previewId", id);
        }
        Fields.shape(input, "requestId", "previewId", "digest", "expectedRevision");
        if (pending == null || !Fields.id(input, "previewId").equals(previous)
                || !Fields.string(input, "digest").equals(pending.get("digest").textValue())) throw conflict();
        if (operation.equals("spaces.mode.cancel")) {
            if (!person.equals(pending.get("proposer").textValue())) throw Failure.forbidden();
            changed(db.update("sp1.cancel", tenant, expected, epoch, previous));
            return Map.of("mode", st.text("space_mode"), "modeEpoch", st.number("mode_epoch"), "cancelled", true);
        }
        String proposer = pending.get("actor").textValue();
        if (person.equals(pending.get("proposer").textValue())
                || !access.eligible(tenant, proposer, "spaces.mode")
                || !access.person(tenant, proposer).equals(pending.get("proposer").textValue())
                || db.one("access.current", tenant, proposer).number("identity_epoch")
                        != pending.get("identityEpoch").longValue()) throw Failure.forbidden();
        String mode = pending.get("mode").textValue();
        var review = inspect(channel, st, epoch, mode);
        if (!pending.get("ready").booleanValue() || !review.report().path("ready").asBoolean()
                || !review.digest().equals(pending.get("digest").textValue())
                || pending.get("expiresAt").longValue() <= System.currentTimeMillis()) throw conflict();
        if (mode.equals("push")) {
            for (var next : review.spaces()) {
                directory.reconcile(tenant, next.id(), next.members());
                changed(db.update("sp1.assign", next.name(), next.state(), next.sourceRev(), next.external(),
                        tenant, next.id(), next.localRev()));
            }
            for (var batch : review.inbox()) directory.finish(channel, epoch, batch);
        } else {
            db.update("sp1.detach", tenant);
        }
        changed(db.update("sp1.commit", mode, epoch, mode.equals("push") ? review.checkpoint() : 0,
                mode.equals("push") ? review.until() : 0, tenant, expected, epoch, previous));
        return Map.of("mode", mode, "modeEpoch", epoch, "settingsRevision", expected + 1);
    }

    private Review inspect(Db03Directory.Channel channel, Database.Row settings, long epoch, String mode) {
        String tenant = channel.tenant();
        boolean push = "push".equals(mode);
        long activeEpoch = settings.number("mode_epoch");
        var queue = directory.pending(channel, push ? epoch : activeEpoch);
        var local = new TreeMap<String, Database.Row>();
        var facts = new ArrayList<String>();
        var report = object();
        var changes = report.putArray("changes");
        var unmatched = report.putArray("unmatched");
        var owners = report.putArray("affectedOwners");
        var desired = new ArrayList<Desired>();
        for (var space : db.all("sp1.spaces", tenant)) {
            String id = space.text("space_id");
            local.put(id, space);
            facts.add(Secrets.hash(Json.bytes(new TreeMap<>(space.fields()))));
            for (var person : db.all("sp1.people", tenant, id))
                facts.add(Secrets.hash(Json.bytes(new TreeMap<>(person.fields()))));
        }
        var snapshots = new HashMap<String, Batch>();
        Database.Row latest = push ? null : db.one("sp1.latest", tenant, channel.source(), activeEpoch);
        for (var batch : queue) {
            for (var part : batch.parts()) facts.add(part.text("digest"));
            if (!push || batch.conflict()) unmatched.add("unresolved");
            if (CHECKPOINT.equals(batch.type())) {
                if (latest == null || latest.number("revision") < batch.revision())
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
            checkpoint = latest.number("revision");
            facts.add(latest.text("digest"));
            if (!mode.equals(cp.path("handover").textValue()) || !integrity(cp, cp.get("spaces"))
                    || cutoff <= System.currentTimeMillis()) unmatched.add("handover");
            if (!push && (settings.text("gap") != null || settings.number("valid_until") <= System.currentTimeMillis()
                    || !directory.coverage(channel, cp))) unmatched.add("cutoff");
            if (push) {
                for (var item : cp.get("spaces")) {
                    String id = item.get("spaceId").textValue();
                    String ext = item.get("externalSpaceId").textValue();
                    String state = item.get("state").textValue();
                    var current = local.remove(id);
                    var batch = snapshots.remove(ext);
                    if (current == null || batch == null || batch.revision() != item.get("revision").longValue()
                            || current.text("external_id") != null && !ext.equals(current.text("external_id"))
                            || "disabled".equals(current.text("state")) && !"disabled".equals(state)) {
                        unmatched.add(id);
                        continue;
                    }
                    var snapshot = snapshot(access, batch);
                    if (snapshot == null || !Db03Access.digest(snapshot).equals(item.get("digest").textValue())) {
                        unmatched.add(id);
                        continue;
                    }
                    var members = new HashSet<String>();
                    for (var subject : snapshot) {
                        var person = directory.resolve(tenant, subject);
                        if (person == null || !members.add(person)) unmatched.add(id);
                    }
                    var old = db.all("sp1.people", tenant, id);
                    var retained = old.stream().filter(row -> members.contains(row.text("member_id"))).count();
                    changes.addObject().put("spaceId", id).put("added", members.size() - retained)
                            .put("removed", old.size() - retained).put("name", item.get("name").textValue())
                            .put("externalSpaceId", ext).put("state", state);
                    if (!"disabled".equals(state) && !members.contains(current.text("owner"))) owners.add(id);
                    desired.add(new Desired(id, ext, item.get("name").textValue(), state, current.number("revision"),
                            batch.revision(), Set.copyOf(members)));
                }
                local.keySet().forEach(unmatched::add);
                snapshots.keySet().stream().sorted().forEach(unmatched::add);
            }
        }
        report.put("ready", unmatched.isEmpty() && owners.isEmpty());
        String digest = Secrets.hash(tenant, channel.source(), Long.toString(epoch), mode,
                Long.toString(settings.number("settings_rev")), Secrets.hash(Json.bytes(facts)), Db03Access.digest(report));
        return new Review(digest, checkpoint, cutoff, desired, queue, report);
    }
}
