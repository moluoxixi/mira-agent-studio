package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.assets.SkillPackage;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.choice;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.list;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;

final class Db03Content {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "souls", Set.of("save", "import", "publish", "list", "draft", "read", "export", "diff"),
            "skills", Set.of("save", "publish", "list", "draft", "read", "export", "diff", "distribute", "revoke"),
            "catalog", Set.of("submit", "review", "accept", "withdraw", "list", "resolve"));
    private final Database db;
    private final Db03Access access;

    Db03Content(Database db, Db03Access access, Db03Budget budget) {
        this.db = db;
        this.access = access;
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        String kind = operation.startsWith("souls.") ? "soul" : "skill";
        space(actor);
        return switch (operation) {
            case "souls.save", "souls.import", "skills.save" ->
                    access.command(actor, operation, input, () -> save(actor, kind, input, operation.equals("souls.import")));
            case "souls.publish", "skills.publish" ->
                    access.command(actor, operation, input, () -> publish(actor, kind, input));
            case "catalog.submit", "skills.distribute" ->
                    access.command(actor, operation, input, () -> submit(actor, input));
            case "catalog.review" -> access.command(actor, operation, input, () -> decide(actor, input, false));
            case "catalog.withdraw", "skills.revoke" ->
                    access.command(actor, operation, input, () -> decide(actor, input, true));
            case "catalog.accept" -> access.command(actor, operation, input, () -> accept(actor, input));
            default -> db.transaction(() -> {
                access.require(actor, operation);
                return read(actor, operation, kind, input);
            });
        };
    }

    private Object read(Db03Actor a, String operation, String kind, JsonNode in) {
        switch (operation) {
            case "catalog.list", "souls.list", "skills.list" -> {
                Fields.shape(in);
                var rows = operation.equals("catalog.list")
                        ? db.all("catalog.list", a.tenant(), a.space(), a.space())
                        : db.all(kind + ".list", a.tenant(), a.space(), a.actor());
                var items = new ArrayList<Map<String, Object>>();
                for (var row : rows) {
                    var entry = new LinkedHashMap<>(row.fields());
                    if (operation.equals("catalog.list")) entry.put("portable", copyPaths(a, row));
                    else entry.put("imported", row.number("imported") == 1);
                    items.add(entry);
                }
                return Map.of("items", items);
            }
            case "catalog.resolve" -> {
                Fields.shape(in, "kind", "id", "version");
                var row = resolve(a, a.space(), choice(in, "kind", "skill", "soul"),
                        Fields.id(in, "id"), Fields.positive(in, "version"));
                return Map.of("version", row.number("revision"), "title", row.text("title"), "digest", row.text("digest"));
            }
            case "souls.draft", "skills.draft" -> {
                Fields.shape(in, "id");
                var row = found(db.one(kind + ".latest", a.tenant(), a.space(), Fields.id(in, "id")));
                return original(a, kind, row);
            }
            case "souls.read", "souls.export", "skills.read", "skills.export" -> {
                Fields.shape(in, "id", "version");
                access.require(a, kind + "s.read");
                return original(a, kind, version(a, kind, Fields.id(in, "id"), Fields.positive(in, "version")));
            }
            case "souls.diff", "skills.diff" -> {
                Fields.shape(in, "id", "before", "after");
                access.require(a, kind + "s.read");
                var before = original(a, kind, version(a, kind, Fields.id(in, "id"), Fields.positive(in, "before")));
                var after = original(a, kind, version(a, kind, Fields.id(in, "id"), Fields.positive(in, "after")));
                var old = files(before);
                var next = files(after);
                return Map.of("changed", next.keySet().stream().filter(k -> !next.get(k).equals(old.get(k))).toList(),
                        "removed", old.keySet().stream().filter(k -> !next.containsKey(k)).toList());
            }
            default -> throw Failure.invisible();
        }
    }

    private List<String> copyPaths(Db03Actor a, Database.Row item) {
        if (!"skill".equals(item.text("kind")) || !"copy".equals(item.text("mode"))) return List.of();
        boolean local = a.space().equals(item.text("source")) || "installed".equals(item.text("received"));
        String id = item.text("itemId");
        Database.Row offer;
        try {
            offer = local ? found(db.one("catalog.get", a.tenant(), id)) : allowed(a, a.space(), id);
        } catch (Failure failure) {
            if (failure.status == 403 || failure.status == 404) return List.of();
            throw failure;
        }
        var paths = new ArrayList<String>();
        var snapshot = access.content(a, "portable", offer.text("portable_id"));
        for (var file : snapshot.path("files")) paths.add(file.path("name").asText());
        return paths;
    }

    private static Map<String, JsonNode> files(JsonNode snapshot) {
        var files = new TreeMap<String, JsonNode>();
        if (snapshot.has("body")) files.put("SOUL.md", snapshot.get("body"));
        else files.put("SKILL.md", snapshot.get("manifest"));
        for (var file : snapshot.path("files")) files.put(file.path("name").asText(), file);
        return files;
    }

    private Database.Row version(Db03Actor a, String kind, String id, long version) {
        return found(db.one(kind + ".version", a.tenant(), a.space(), id, version));
    }

    private static void owner(Db03Actor a, Database.Row row) {
        if (row != null && !a.actor().equals(row.text("author"))) throw Failure.forbidden();
    }

    private ObjectNode original(Db03Actor a, String kind, Database.Row row) {
        owner(a, row);
        access.require(a, kind + "s.read");
        return access.content(a, kind, row.text("content_id")).put("revision", row.number("revision"))
                .put("title", row.text("title")).put("state", row.text("state"));
    }

    private Object save(Db03Actor a, String kind, JsonNode in, boolean importing) {
        String id = Fields.id(in, "id");
        String title = SkillPackage.plain(text(in, "title", 100), 100);
        var row = db.one(kind + ".latest", a.tenant(), a.space(), id);
        owner(a, row);
        long rev = revision(in, row == null ? 0 : row.number("revision"));
        var transfer = db.one("catalog.transfer", a.tenant(), a.space(), id);
        if (transfer != null && !"copy".equals(transfer.text("delivery_mode"))) throw Failure.forbidden();
        ObjectNode data;
        if (kind.equals("soul")) {
            if (importing) {
                write(in, "id", "title", "body", "overwrite");
                boolean overwrite = Fields.bool(in, "overwrite");
                if (row != null && !overwrite) throw new Failure(409, "OVERWRITE_REQUIRED");
            } else write(in, "id", "title", "body");
            data = object().put("body", SkillPackage.plain(text(in, "body", 6000), 6000));
        } else {
            write(in, "id", "title", "manifest", "files", "deleted");
            var deleted = list(in, "deleted", 64).stream().map(JsonNode::textValue).toList();
            data = SkillPackage.merge(row == null ? null : original(a, kind, row),
                    Fields.string(in, "manifest"), list(in, "files", 64), deleted);
        }
        return store(a, kind, id, rev, title, data);
    }

    private Object store(Db03Actor a, String kind, String id, long rev, String title, ObjectNode data) {
        String digest = Db03Access.digest(data);
        String content = access.putContent(a, kind, data);
        changed(db.update(kind + ".save", a.tenant(), a.space(), id, rev, a.actor(), title,
                content, digest, System.currentTimeMillis()));
        return Map.of("id", id, "revision", rev, "digest", digest);
    }

    private Object publish(Db03Actor a, String kind, JsonNode in) {
        write(in, "id");
        String id = Fields.id(in, "id");
        var draft = found(db.one(kind + ".latest", a.tenant(), a.space(), id));
        owner(a, draft);
        long version = draft.number("revision");
        revision(in, version);
        if (!"draft".equals(draft.text("state"))) throw conflict();
        freeze(a, kind, id, draft);
        return Map.of("id", id, "version", version, "digest", draft.text("digest"));
    }

    private void freeze(Db03Actor a, String kind, String id, Database.Row draft) {
        long now = System.currentTimeMillis(), rev = draft.number("revision");
        if (kind.equals("skill")) {
            var data = access.content(a, kind, draft.text("content_id"));
            var published = SkillPackage.publish(data);
            changed(db.update("skill.freeze", a.tenant(), a.space(), id, rev, draft.text("content_id"),
                    published.slug(), draft.text("digest"), now));
            for (var file : data.path("files")) {
                byte[] bytes = SkillPackage.bytes(file);
                changed(db.update("skill.file", a.tenant(), a.space(), id, rev, Secrets.hash(file.path("name").asText()),
                        file.path("encoding").asText("utf8"), bytes.length, Secrets.hash(bytes)));
            }
            changed(db.update("skill.receipt", a.tenant(), Database.id(), a.space(), a.actor(),
                    draft.text("content_id"), draft.text("digest"), now));
        }
        changed(db.update(kind + ".publish", now, a.tenant(), a.space(), id, rev, a.actor()));
    }

    private Object submit(Db03Actor a, JsonNode in) {
        write(in, "kind", "id", "version", "mode", "target", "expiresMs", "portable");
        revision(in, 0);
        String kind = choice(in, "kind", "soul", "skill");
        String mode = choice(in, "mode", "reference", "shared", "copy");
        String target = Fields.id(in, "target"), id = Fields.id(in, "id");
        long version = Fields.positive(in, "version"), expires = Fields.positive(in, "expiresMs");
        access.require(a, kind + "s.grant");
        long now = System.currentTimeMillis();
        if (expires <= now || db.one("catalog.active", a.tenant(), target) == null) throw Failure.invalid();
        if (db.one("catalog.transfer", a.tenant(), a.space(), id) != null) throw Failure.forbidden();
        var asset = version(a, kind, id, version);
        owner(a, asset);
        var portable = object();
        var allowedFiles = list(in, "portable", 64);
        if (!mode.equals("copy") && !allowedFiles.isEmpty()) throw Failure.invalid();
        if (mode.equals("copy")) {
            access.require(a, kind + "s.copy");
            var snapshot = original(a, kind, asset);
            if (kind.equals("soul")) {
                if (!allowedFiles.isEmpty()) throw Failure.invalid();
                portable.put("body", snapshot.path("body").asText());
            } else {
                var available = files(snapshot);
                var selected = allowedFiles.stream().map(name -> {
                    if (!name.isTextual() || name.asText().equals("SKILL.md") || !available.containsKey(name.textValue()))
                        throw Failure.invalid();
                    return available.get(name.textValue());
                }).toList();
                portable = SkillPackage.merge(null, snapshot.path("manifest").asText(), selected, List.of());
                SkillPackage.publish(portable);
            }
        }
        String item = Database.id(), review = Database.id(), grant = Database.id();
        String digest = Secrets.hash(asset.text("digest"), target, mode, Db03Access.digest(in));
        changed(db.update("review.start", a.tenant(), review, a.space(), "transfer", item, digest, a.actor(), now));
        changed(db.update("policy.start", a.tenant(), grant, kind, item, mode, "pending"));
        changed(db.update("policy.grant", a.tenant(), grant, grant, "space", target, "pending", now, expires));
        changed(db.update("catalog.submit", a.tenant(), item, review, a.space(), kind, id, version, asset.text("digest"),
                asset.text("title"), target, mode, grant, access.putContent(a, "portable", portable), expires));
        return Map.of("itemId", item, "revision", 1, "digest", digest);
    }

    private Object decide(Db03Actor a, JsonNode in, boolean withdraw) {
        if (withdraw) write(in, "itemId");
        else write(in, "itemId", "digest", "decision");
        String item = Fields.id(in, "itemId");
        var row = found(db.one("catalog.get", a.tenant(), item));
        if (!a.space().equals(row.text("space_id"))) throw Failure.forbidden();
        long next = revision(in, row.number("item_rev"));
        long now = System.currentTimeMillis();
        String state = withdraw ? "withdrawn" : choice(in, "decision", "approved", "rejected");
        if (!withdraw) {
            if (access.person(a.tenant(), a.actor()).equals(access.person(a.tenant(), row.text("author"))))
                throw Failure.forbidden();
            if (now >= row.number("expires_ms") || !row.text("digest").equals(Fields.string(in, "digest"))) throw conflict();
            changed(db.update("review.decide", state, a.actor(), now, a.tenant(), a.space(), row.text("review_id"),
                    "transfer", row.text("digest"), a.actor()));
        }
        changed(db.update("catalog.change", state, a.tenant(), a.space(), item, next - 1, withdraw ? "approved" : "pending"));
        String policy = "approved".equals(state) ? "active" : "revoked";
        String from = withdraw ? "active" : "pending";
        changed(db.update("policy.change", policy, a.tenant(), row.text("policy_id"), row.number("policy_rev"), from));
        changed(db.update("policy.changeGrant", policy, a.tenant(), row.text("grant_id"), row.number("grant_rev"), from));
        if (withdraw) db.update("catalog.revoke", a.tenant(), item);
        return Map.of("itemId", item, "revision", next, "state", state);
    }

    private Database.Row allowed(Db03Actor a, String target, String item) {
        var row = found(db.one("catalog.get", a.tenant(), item));
        long now = System.currentTimeMillis();
        if (!row.text("target_id").equals(target) || !row.text("state").equals("approved")
                || !"approved".equals(row.text("review_state")) || !"active".equals(row.text("grant_state"))
                || !"active".equals(row.text("policy_state")) || now < row.number("valid_from")
                || now >= Math.min(row.number("grant_end"), row.number("expires_ms"))
                || db.one("catalog.active", a.tenant(), row.text("space_id")) == null) throw Failure.forbidden();
        return row;
    }

    private Object accept(Db03Actor a, JsonNode in) {
        write(in, "itemId", "digest");
        String item = Fields.id(in, "itemId");
        var row = allowed(a, a.space(), item);
        revision(in, row.number("item_rev"));
        if (!row.text("digest").equals(Fields.string(in, "digest"))) throw conflict();
        var prior = db.one("catalog.accepted", a.tenant(), a.space(), item);
        if (prior != null) return receipt(prior);
        String mode = row.text("delivery_mode"), kind = row.text("kind"), local = Database.id();
        if (mode.equals("copy")) {
            access.require(a, kind + "s.save");
            access.require(a, kind + "s.publish");
            var portable = access.content(a, "portable", row.text("portable_id"));
            store(a, kind, local, 1, row.text("title"), portable);
            freeze(a, kind, local, found(db.one(kind + ".latest", a.tenant(), a.space(), local)));
        }
        changed(db.update("catalog.accept", a.tenant(), Database.id(), item, a.space(), a.actor(),
                local, mode, System.currentTimeMillis()));
        return receipt(found(db.one("catalog.accepted", a.tenant(), a.space(), item)));
    }

    private static Object receipt(Database.Row transfer) {
        return Map.of("transferId", transfer.text("transfer_id"), "localId", transfer.text("local_id"),
                "mode", transfer.text("delivery_mode"), "state", transfer.text("state"));
    }

    List<Map<String, Object>> received(Db03Actor a) {
        var items = new ArrayList<Map<String, Object>>();
        if (!access.permissions(a).containsAll(Set.of("catalog.list", "catalog.resolve"))) return items;
        for (var row : db.all("catalog.list", a.tenant(), a.space(), a.space())) {
            if (!a.space().equals(row.text("target")) || !"installed".equals(row.text("received"))
                    || "copy".equals(row.text("mode"))) continue;
            String id = row.text("localId"), kind = row.text("kind");
            long version = row.number("version");
            try {
                var asset = resolve(a, a.space(), kind, id, version);
                items.add(Map.of("id", id, "kind", kind, "version", version, "mode", row.text("mode"),
                        "title", asset.text("title")));
            } catch (Failure unavailable) {
                if (unavailable.status >= 500) throw unavailable;
            }
        }
        return items;
    }

    private Database.Row resolve(Db03Actor a, String source, String kind, String id, long version) {
        var transfer = db.one("catalog.transfer", a.tenant(), source, id);
        if (transfer == null || transfer.text("delivery_mode").equals("copy"))
            return found(db.one(kind + ".version", a.tenant(), source, id, version));
        if (!transfer.text("state").equals("installed")) throw Failure.forbidden();
        var item = allowed(a, source, transfer.text("item_id"));
        if (version != item.number("revision") || !kind.equals(item.text("kind"))) throw Failure.forbidden();
        var row = found(db.one(kind + ".version", a.tenant(), item.text("space_id"), item.text("asset_id"), version));
        if (!item.text("asset_digest").equals(row.text("digest"))) throw conflict();
        return row;
    }

    // The caller has already checked the consumer release and its exact, immutable dependency.
    String context(Db03Actor a, String source, String kind, JsonNode binding) {
        Fields.shape(binding, "id", "version");
        var row = resolve(a, source, kind, Fields.id(binding, "id"), Fields.positive(binding, "version"));
        var data = access.content(a, kind, row.text("content_id"));
        return kind.equals("skill") ? SkillPackage.publish(data).context() : data.path("body").textValue();
    }
}
