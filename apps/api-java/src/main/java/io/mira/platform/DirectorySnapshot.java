package io.mira.platform;

import static io.mira.platform.Fields.*;
import static io.mira.platform.Secrets.hash;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.*;

/** Validates one complete source snapshot before deriving any changes. */
final class DirectorySnapshot {
    private DirectorySnapshot() {}

    record Entry(
            String key,
            String kind,
            String external,
            String member,
            String candidate,
            String state) {
        boolean inactive() {
            return state.equals("inactive");
        }
    }

    record Source(
            String tenant,
            String endpoint,
            String link,
            String scope,
            long sequence,
            String cursor,
            long captured,
            long interval,
            long age,
            JsonNode departments,
            JsonNode people,
            List<Entry> entries,
            List<List<String>> edges,
            String digest,
            String plan) {}

    record Preview(
            Source src,
            List<Entry> entries,
            long floor,
            List<String> add,
            List<String> changed,
            List<String> remove,
            int pending,
            boolean review,
            String signature) {}

    static boolean stale(Row link, long now) {
        return now < link.number("changed_ms")
                || now - link.number("success_ms") >= link.number("max_age_ms");
    }

    static void check(boolean ok) {
        if (!ok) throw new Failure(409, "DIRECTORY_CONFLICT");
    }

    private static String name(JsonNode item) {
        String name = string(item, "name");
        check(
                name.codePointCount(0, name.length()) <= 128
                        && name.codePoints().noneMatch(c -> c < 32 || c == 127)
                        && name.codePoints()
                                .anyMatch(c -> !Character.isSpaceChar(c) && c != 0xfeff));
        return name;
    }

    record Departure(
            String actor,
            String external,
            long sequence,
            long captured,
            String proof,
            String trigger,
            String digest) {}

    static Departure departure(Path folder, String tenant, Row link) {
        byte[] bytes = readFile(folder, tenant, ".stop.json");
        try {
            var data = Json.object(bytes);
            shape(
                    data,
                    "version",
                    "tenant",
                    "linkId",
                    "scope",
                    "sequence",
                    "capturedAt",
                    "externalId",
                    "actor",
                    "active",
                    "proof");
            check(
                    positive(data, "version") == 1
                            && !bool(data, "active")
                            && tenant.equals(string(data, "tenant"))
                            && link.text("link_id").equals(id(data, "linkId"))
                            && hash(folder.toString(), tenant).equals(link.text("endpoint_ref"))
                            && hash(id(data, "scope")).equals(link.text("scope_hash")));
            String actor = id(data, "actor"), external = id(data, "externalId");
            long sequence = positive(data, "sequence"), captured = positive(data, "capturedAt");
            return new Departure(
                    actor,
                    external,
                    sequence,
                    captured,
                    id(data, "proof"),
                    hash("departure", link.text("link_id"), external, String.valueOf(sequence)),
                    hash(bytes));
        } catch (Failure | IOException invalid) {
            throw new Failure(409, "DIRECTORY_CONFLICT");
        }
    }

    private static byte[] readFile(Path folder, String tenant, String suffix) {
        if (folder == null) throw Failure.unavailable();
        var path = folder.resolve(tenant + suffix);
        check(tenant.matches("[a-z0-9_-]{1,64}"));
        if (!Files.exists(folder) || !Files.exists(path, LinkOption.NOFOLLOW_LINKS))
            throw Failure.unavailable();
        check(
                Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS)
                        && Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS));
        byte[] bytes;
        try (var input = Files.newInputStream(path, LinkOption.NOFOLLOW_LINKS)) {
            bytes = input.readNBytes(65537);
        } catch (IOException e) {
            throw Failure.unavailable();
        }
        check(bytes.length <= 65536);
        return bytes;
    }

    static Source read(Path folder, String tenant, long now) {
        byte[] bytes = readFile(folder, tenant, ".json");
        try {
            return parse(
                    Json.object(bytes), hash(bytes), hash(folder.toString(), tenant), tenant, now);
        } catch (Failure | IOException e) {
            throw new Failure(409, "DIRECTORY_CONFLICT");
        }
    }

    private static Source parse(
            JsonNode data, String digest, String endpoint, String tenant, long now) {
        shape(
                data,
                "version",
                "tenant",
                "linkId",
                "scope",
                "sequence",
                "cursor",
                "capturedAt",
                "intervalSeconds",
                "maxAgeSeconds",
                "complete",
                "departments",
                "people");
        check(
                positive(data, "version") == 1
                        && bool(data, "complete")
                        && tenant.equals(string(data, "tenant")));
        String link = id(data, "linkId"), scope = id(data, "scope"), cursor = id(data, "cursor");
        long sequence = positive(data, "sequence"), captured = positive(data, "capturedAt");
        long interval = positive(data, "intervalSeconds"), age = positive(data, "maxAgeSeconds");
        check(
                interval <= 86400
                        && age >= interval
                        && age <= 2592000
                        && captured <= now
                        && now - captured < age * 1000);
        JsonNode departments = data.get("departments"), people = data.get("people");
        check(
                departments.isArray()
                        && !departments.isEmpty()
                        && people.isArray()
                        && !people.isEmpty());
        var org = new HashMap<String, String>();
        var entries = new ArrayList<Entry>();
        var edges = new ArrayList<List<String>>();
        for (var item : departments) {
            if (item.has("parentId")) shape(item, "id", "name", "parentId");
            else shape(item, "id", "name");
            String key = id(item, "id"),
                    parent = item.has("parentId") ? id(item, "parentId") : null;
            String objectId = hash(link, "org", key);
            check(!org.containsKey(key));
            org.put(key, parent);
            entries.add(
                    new Entry(
                            objectId,
                            "org",
                            key,
                            null,
                            hash(name(item), Objects.toString(parent, "")),
                            "matched"));
            if (parent != null) edges.add(List.of(objectId, "parent", hash(link, "org", parent)));
        }
        var done = new HashSet<String>();
        for (String start : org.keySet()) {
            var seen = new HashSet<String>();
            for (String key = start; key != null && !done.contains(key); key = org.get(key)) {
                check(seen.add(key) && org.containsKey(key));
            }
            done.addAll(seen);
        }
        var identities = new HashSet<String>();
        var actors = new HashSet<String>();
        for (var item : people) {
            if (item.has("actor")) shape(item, "id", "name", "active", "departmentId", "actor");
            else shape(item, "id", "name", "active", "departmentId");
            String key = id(item, "id"),
                    department = id(item, "departmentId"),
                    objectId = hash(link, "person", key);
            String actor = item.has("actor") ? id(item, "actor") : null;
            boolean active = bool(item, "active");
            check(
                    identities.add(key)
                            && org.containsKey(department)
                            && (actor == null || actors.add(actor)));
            entries.add(
                    new Entry(
                            objectId,
                            "person",
                            key,
                            actor,
                            hash(name(item), department, Objects.toString(actor, "")),
                            !active ? "inactive" : actor != null ? "matched" : "pending"));
            if (active) edges.add(List.of(objectId, "department", hash(link, "org", department)));
        }
        String plan =
                hash(
                        "directory-plan",
                        endpoint,
                        link,
                        scope,
                        String.valueOf(interval),
                        String.valueOf(age));
        return new Source(
                tenant,
                endpoint,
                link,
                scope,
                sequence,
                cursor,
                captured,
                interval,
                age,
                departments,
                people,
                entries,
                edges,
                digest,
                plan);
    }

    static Preview compare(Database db, Source src, Row link, List<Actor> actors, long now) {
        check(
                link == null
                        || (src.link.equals(link.text("link_id"))
                                && src.endpoint.equals(link.text("endpoint_ref"))
                                && hash(src.scope).equals(link.text("scope_hash"))
                                && Long.parseLong(link.text("snapshot_key")) < src.sequence
                                && src.sequence >= link.number("stop_sequence")
                                && link.number("success_ms") <= src.captured
                                && now >= link.number("changed_ms")
                                && db.one("dirSeenCursor", src.tenant, src.link, src.cursor)
                                        == null));
        var unseen = new LinkedHashMap<String, Row>();
        var assigned = new HashMap<String, String>();
        for (var row : db.all("dirObjects", src.tenant, src.link)) {
            unseen.put(row.text("object_id"), row);
            if (row.text("member_id") != null)
                assigned.put(row.text("member_id"), row.text("object_id"));
        }
        var configured = new HashSet<String>();
        var basis = new ArrayList<String>();
        for (var a : actors) {
            configured.add(a.actor());
            basis.add(a.actor() + "/" + a.team() + "/" + a.admin() + "/" + a.read());
        }
        basis.sort(null);
        var stopped = new HashSet<String>();
        long floor = 0;
        for (var m : db.all("dirMembers", src.tenant)) {
            floor += m.number("stop_rev");
            if (!m.text("state").equals("active") || m.number("stop_rev") > 0)
                stopped.add(m.text("member_id"));
        }
        var entries = new ArrayList<>(src.entries);
        List<String> add = new ArrayList<>(),
                changed = new ArrayList<>(),
                remove = new ArrayList<>();
        int pending = 0;
        boolean expired = link != null && stale(link, now);
        boolean review = link == null || expired || !src.plan.equals(link.text("plan"));
        for (var item : entries) {
            var prev = unseen.remove(item.key);
            if (item.kind.equals("org")) continue;
            String actor = item.member, prior = prev == null ? null : prev.text("member_id");
            boolean wasInactive = prev != null && prev.text("state").equals("inactive");
            check(prior == null || prior.equals(actor));
            if (actor != null) {
                check(!assigned.containsKey(actor) || item.key.equals(assigned.get(actor)));
                check(configured.contains(actor) || (item.inactive() && actor.equals(prior)));
                check(item.inactive() || (!stopped.contains(actor) && !wasInactive));
                if (prev != null && prior == null) review = true;
            }
            if (item.inactive()) {
                if (!wasInactive) remove.add(item.key);
            } else {
                if (prev == null) add.add(item.key);
                else if (!item.candidate.equals(prev.text("candidate_ref"))
                        || !item.state.equals(prev.text("state"))) changed.add(item.key);
                if (item.state.equals("pending")) pending++;
            }
        }
        // Retain identity tombstones instead of letting a later snapshot reuse an old identity.
        for (var prev : unseen.values()) {
            if (prev.text("state").equals("inactive")) continue;
            entries.add(
                    new Entry(
                            prev.text("object_id"),
                            prev.text("kind"),
                            prev.text("external_id"),
                            prev.text("member_id"),
                            prev.text("candidate_ref"),
                            "inactive"));
            if (prev.text("kind").equals("person")) remove.add(prev.text("object_id"));
            review = true;
        }
        review |= remove.size() > 1;
        var signature =
                new ArrayList<>(
                        List.of(
                                src.digest,
                                src.plan,
                                link == null ? "" : link.text("snapshot_key"),
                                String.valueOf(floor),
                                String.valueOf(review),
                                String.valueOf(expired)));
        signature.addAll(basis);
        return new Preview(
                src,
                entries,
                floor,
                add,
                changed,
                remove,
                pending,
                review,
                hash(signature.toArray(String[]::new)));
    }
}
