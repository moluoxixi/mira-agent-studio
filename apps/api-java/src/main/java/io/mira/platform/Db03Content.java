package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.list;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.agents.AgentBrief;
import io.mira.platform.assets.PlainText;
import io.mira.platform.assets.SkillPackage;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

final class Db03Content {
    static final Map<String, Set<String>> ROUTES = Map.of(
            "souls", Set.of("save", "import", "publish", "list", "draft", "read", "export", "diff"),
            "skills", Set.of("save", "publish", "list", "draft", "read", "export", "diff", "distribute", "revoke"),
            "catalog", Set.of("submit", "review", "accept", "withdraw", "list", "resolve"));
    private final Database db;
    private final Db03Access access;

    Db03Content(Database db, Db03Access access) {
        this.db = db;
        this.access = access;
    }

    Object handle(Db03Actor actor, String operation, JsonNode input) {
        String kind = operation.startsWith("souls.") ? "soul" : "skill";
        space(actor);
        return switch (operation) {
            case "souls.save", "souls.import", "skills.save" ->
                    access.resourceCommand(actor, operation, input, () -> save(actor, kind, input, "souls.import".equals(operation)));
            case "souls.publish", "skills.publish" ->
                    access.resourceCommand(actor, operation, input, () -> publish(actor, kind, input));
            case "catalog.submit", "skills.distribute" ->
                    access.resourceCommand(actor, operation, input, () -> submit(actor, input));
            case "catalog.review" -> access.resourceCommand(actor, operation, input, () -> decide(actor, input, false));
            case "catalog.withdraw", "skills.revoke" ->
                    access.resourceCommand(actor, operation, input, () -> decide(actor, input, true));
            case "catalog.accept" -> access.resourceCommand(actor, operation, input, () -> accept(actor, input));
            default -> db.transaction(() -> {
                access.require(actor, operation);
                return read(actor, operation, kind, input);
            });
        };
    }

    private Object read(Db03Actor a, String operation, String kind, JsonNode in) {
        switch (operation) {
            case "catalog.list" -> {
                return offers(a, in);
            }
            case "souls.list", "skills.list" -> {
                Fields.shape(in);
                var rows =
                        "skill".equals(kind)
                                ? db.content.list(new ContentStore.SkillList(a.tenant(), a.space(), a.actor()))
                                : db.content.list(new ContentStore.SoulList(a.tenant(), a.space(), a.actor()));
                var items = new ArrayList<ObjectNode>();
                for (var row : rows) items.add(Json.projection(row).put("imported", row.imported() == 1));
                return Map.of("items", items);
            }
            case "catalog.resolve" -> {
                Fields.shape(in, "kind", "id", "version");
                var row = resolve(a, a.space(), choice(in, "kind", "skill", "soul"),
                        Fields.id(in, "id"), Fields.positive(in, "version"));
                return Map.of(
                        "version", row.revision(), "title", row.title(), "digest", row.digest());
            }
            case "souls.draft", "skills.draft" -> {
                Fields.shape(in, "id");
                var row =
                        found(
                                ("skill".equals(kind)
                                        ? db.content.read(
                                                new ContentStore.SkillLatest(
                                                        a.tenant(), a.space(), Fields.id(in, "id")))
                                        : db.content.read(
                                                new ContentStore.SoulLatest(
                                                        a.tenant(),
                                                        a.space(),
                                                        Fields.id(in, "id")))));
                return original(a, kind, row);
            }
            case "souls.read", "souls.export", "skills.read", "skills.export" -> {
                boolean names = "skills.read".equals(operation) && in.has("view");
                if (names) {
                    Fields.shape(in, "id", "version", "view");
                    choice(in, "view", "files");
                } else Fields.shape(in, "id", "version");
                access.require(a, kind + "s.read");
                var row = version(a, kind, Fields.id(in, "id"), Fields.positive(in, "version"));
                var snapshot = original(a, kind, row);
                if (!names) return snapshot;
                var result = object().put("revision", row.revision()).put("state", row.state());
                var files = result.putArray("files");
                for (var file : snapshot.path("files")) files.addObject().put("name", Fields.string(file, "name"));
                return result;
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

    private ObjectNode offers(Db03Actor a, JsonNode in) {
        var result = object();
        var items = result.putArray("items");
        if (in.has("itemId")) {
            Fields.shape(in, "itemId");
            var offer = db.content.read(new ContentStore.CatalogByItem(a.tenant(), a.space(), Fields.id(in, "itemId")));
            if (offer != null) {
                var entry = Json.projection(offer);
                entry.remove("submitted_ms");
                items.add(entry.putPOJO("portable", copyPaths(a, offer)));
            }
            return result;
        }
        Fields.only(in, "view", "after");
        String view = in.has("view") ? choice(in, "view", "in", "out", "review") : "all";
        String after = in.has("after") ? Fields.id(in, "after") : "";
        long before = Fields.MAX_SAFE_INTEGER;
        if (!after.isEmpty()) {
            var anchor = found(db.content.read(new ContentStore.CatalogByItem(a.tenant(), a.space(), after)));
            if (("in".equals(view) && !a.space().equals(anchor.target()))
                    || ("out".equals(view) && !a.space().equals(anchor.source()))
                    || ("review".equals(view) && (!a.space().equals(anchor.source()) || !"pending".equals(anchor.state()))))
                throw conflict();
            before = anchor.submitted_ms();
        }
        var rows = db.content.list(new ContentStore.CatalogList(a.tenant(), a.space(), view, before, after));
        for (var row : rows) {
            if (items.size() == 50) {
                result.put("next", rows.get(49).itemId());
                break;
            }
            var entry = Json.projection(row);
            entry.remove("submitted_ms");
            items.add(entry);
        }
        result.set("totals", Json.projection(found(db.content.read(new ContentStore.CatalogTotals(a.tenant(), a.space())))));
        return result;
    }

    private List<String> copyPaths(Db03Actor a, ContentStore.CatalogListView item) {
        if (!"skill".equals(item.kind()) || !"copy".equals(item.mode())) return List.of();
        boolean local = a.space().equals(item.source()) || "installed".equals(item.received());
        String id = item.itemId();
        ContentStore.CatalogGetView offer;
        try {
            offer =
                    local
                            ? found(db.content.read(new ContentStore.CatalogGet(a.tenant(), id)))
                            : allowed(a, a.space(), id);
        } catch (Failure failure) {
            if (failure.status == 403 || failure.status == 404) return List.of();
            throw failure;
        }
        var paths = new ArrayList<String>();
        var snapshot = access.content(a, "portable", offer.portable_id());
        for (var file : snapshot.path("files")) paths.add(file.path("name").asText());
        return paths;
    }

    private static Map<String, JsonNode> files(JsonNode snapshot) {
        var files = new TreeMap<String, JsonNode>();
        if (snapshot.has("body")) files.put("SOUL.md", snapshot.get("body"));
        else {
            files.put("SKILL.md", snapshot.get("manifest"));
            files.put(SkillRequirements.FILE, snapshot.get("requirements"));
        }
        for (var file : snapshot.path("files")) files.put(file.path("name").asText(), file);
        return files;
    }

    private ContentStore.SoulLatestView version(Db03Actor a, String kind, String id, long version) {
        return found(
                ("skill".equals(kind)
                        ? db.content.read(
                                new ContentStore.SkillVersion(a.tenant(), a.space(), id, version))
                        : db.content.read(
                                new ContentStore.SoulVersion(a.tenant(), a.space(), id, version))));
    }

    private static void owner(Db03Actor a, ContentStore.SoulLatestView row) {
        if (row != null && !a.actor().equals(row.author())) throw Failure.forbidden();
    }

    private ObjectNode original(Db03Actor a, String kind, ContentStore.SoulLatestView row) {
        owner(a, row);
        access.require(a, kind + "s.read");
        return access.content(a, kind, row.content_id())
                .put("revision", row.revision())
                .put("title", row.title())
                .put("state", row.state());
    }

    record SkillDraft(String id, long revision, String digest, ObjectNode document) {}

    SkillDraft skillDraft(Db03Actor a, String id) {
        access.require(a, "skills.save");
        access.require(a, "skills.draft");
        var row = found(db.content.read(new ContentStore.SkillLatest(a.tenant(), space(a), id)));
        return new SkillDraft(id, row.revision(), row.digest(), original(a, "skill", row));
    }

    SkillDraft saveCreation(Db03Actor a, JsonNode in) {
        access.require(a, "skills.save");
        save(a, "skill", in, false, true);
        return skillDraft(a, Fields.id(in, "id"));
    }

    private Object save(Db03Actor a, String kind, JsonNode in, boolean importing) {
        return save(a, kind, in, importing, false);
    }

    private Object save(
            Db03Actor a, String kind, JsonNode in, boolean importing, boolean assisted) {
        String id = Fields.id(in, "id");
        String title = PlainText.require(text(in, "title", 100), 100);
        var row =
                ("skill".equals(kind)
                        ? db.content.read(new ContentStore.SkillLatest(a.tenant(), a.space(), id))
                        : db.content.read(new ContentStore.SoulLatest(a.tenant(), a.space(), id)));
        owner(a, row);
        long rev = revision(in, row == null ? 0 : row.revision());
        var transfer = db.content.read(new ContentStore.CatalogTransfer(a.tenant(), a.space(), id));
        if (transfer != null && !"copy".equals(transfer.delivery_mode())) throw Failure.forbidden();
        ObjectNode data;
        if ("soul".equals(kind)) {
            if (importing) {
                write(in, "id", "title", "body", "overwrite");
                boolean overwrite = Fields.bool(in, "overwrite");
                if (row != null && !overwrite) throw new Failure(409, "OVERWRITE_REQUIRED");
            } else write(in, "id", "title", "body");
            data = object().put("body", PlainText.require(text(in, "body", 6000), 6000));
        } else {
            write(in, "id", "title", "manifest", "requirements", "files", "deleted");
            var deleted = list(in, "deleted", 64).stream().map(JsonNode::textValue).toList();
            data =
                    SkillPackage.merge(
                            row == null ? null : original(a, kind, row),
                            Fields.string(in, "manifest"),
                            in.path("requirements"),
                            list(in, "files", 64),
                            deleted);
            if (assisted) {
                SkillPackage.validateFiles(data);
                SkillLinks.validate(data);
            }
        }
        return store(a, kind, id, rev, title, data);
    }

    private Object store(Db03Actor a, String kind, String id, long rev, String title, ObjectNode data) {
        String digest = Secrets.digest(data);
        String content = access.putContent(a, kind, data);
        changed(
                ("skill".equals(kind)
                        ? db.content.write(
                                new ContentStore.SkillSave(
                                        a.tenant(),
                                        a.space(),
                                        id,
                                        rev,
                                        a.actor(),
                                        title,
                                        content,
                                        digest,
                                        System.currentTimeMillis()))
                        : db.content.write(
                                new ContentStore.SoulSave(
                                        a.tenant(),
                                        a.space(),
                                        id,
                                        rev,
                                        a.actor(),
                                        title,
                                        content,
                                        digest,
                                        System.currentTimeMillis()))));
        return Map.of("id", id, "revision", rev, "digest", digest);
    }

    private Object publish(Db03Actor a, String kind, JsonNode in) {
        write(in, "id");
        String id = Fields.id(in, "id");
        var draft =
                found(
                        ("skill".equals(kind)
                                ? db.content.read(
                                        new ContentStore.SkillLatest(a.tenant(), a.space(), id))
                                : db.content.read(
                                        new ContentStore.SoulLatest(a.tenant(), a.space(), id))));
        owner(a, draft);
        long version = draft.revision();
        revision(in, version);
        if (!"draft".equals(draft.state())) throw conflict();
        freeze(a, kind, id, draft);
        return Map.of("id", id, "version", version, "digest", draft.digest());
    }

    private void freeze(Db03Actor a, String kind, String id, ContentStore.SoulLatestView draft) {
        long now = System.currentTimeMillis();
        long rev = draft.revision();
        if ("skill".equals(kind)) {
            var data = access.content(a, kind, draft.content_id());
            var published = SkillPackage.publish(data);
            changed(
                    db.content.write(
                            new ContentStore.SkillFreeze(
                                    a.tenant(),
                                    a.space(),
                                    id,
                                    rev,
                                    draft.content_id(),
                                    published.slug(),
                                    draft.digest(),
                                    now)));
            for (var file : data.path("files")) {
                byte[] bytes = SkillPackage.bytes(file);
                changed(
                        db.content.write(
                                new ContentStore.SkillFile(
                                        a.tenant(),
                                        a.space(),
                                        id,
                                        rev,
                                        Secrets.hash(file.path("name").asText()),
                                        file.path("encoding").asText("utf8"),
                                        bytes.length,
                                        Secrets.hash(bytes))));
            }
            changed(
                    db.content.write(
                            new ContentStore.SkillReceipt(
                                    a.tenant(),
                                    Database.id(),
                                    a.space(),
                                    a.actor(),
                                    draft.content_id(),
                                    draft.digest(),
                                    now)));
        }
        changed(
                ("skill".equals(kind)
                        ? db.content.write(
                                new ContentStore.SkillPublish(
                                        now, a.tenant(), a.space(), id, rev, a.actor()))
                        : db.content.write(
                                new ContentStore.SoulPublish(
                                        now, a.tenant(), a.space(), id, rev, a.actor()))));
        if (CapabilityEvents.enabled(access))
            CapabilityEvents.local(access, a, kind, id, rev, draft.title(), draft.digest())
                    .write(db, true, false, now);
    }

    private Object submit(Db03Actor a, JsonNode in) {
        write(in, "kind", "id", "version", "mode", "target", "expiresMs", "portable");
        revision(in, 0);
        String kind = choice(in, "kind", "soul", "skill");
        String mode = choice(in, "mode", "reference", "shared", "copy");
        String target = Fields.id(in, "target");
        String id = Fields.id(in, "id");
        long version = Fields.positive(in, "version");
        long expires = Fields.positive(in, "expiresMs");
        access.require(a, kind + "s.grant");
        long now = System.currentTimeMillis();
        if (expires <= now
                || db.content.read(new ContentStore.CatalogActive(a.tenant(), target)) == null)
            throw Failure.invalid();
        if (db.content.read(new ContentStore.CatalogTransfer(a.tenant(), a.space(), id)) != null)
            throw Failure.forbidden();
        var asset = version(a, kind, id, version);
        owner(a, asset);
        var portable = object();
        var allowedFiles = list(in, "portable", 64);
        if (!"copy".equals(mode) && !allowedFiles.isEmpty()) throw Failure.invalid();
        if ("copy".equals(mode)) {
            access.require(a, kind + "s.copy");
            var snapshot = original(a, kind, asset);
            if ("soul".equals(kind)) {
                if (!allowedFiles.isEmpty()) throw Failure.invalid();
                portable.put("body", snapshot.path("body").asText());
            } else {
                var available = files(snapshot);
                var selected =
                        allowedFiles.stream()
                                .map(
                                        name -> {
                                            if (!name.isTextual()
                                                    || "SKILL.md".equals(name.asText())
                                                    || SkillRequirements.FILE.equals(name.asText())
                                                    || !available.containsKey(name.textValue()))
                                                throw Failure.invalid();
                                            return available.get(name.textValue());
                                        })
                                .toList();
                portable =
                        SkillPackage.merge(
                                null,
                                snapshot.path("manifest").asText(),
                                snapshot.path("requirements"),
                                selected,
                                List.of());
                SkillPackage.publish(portable);
            }
        }
        String item = Database.id();
        String review = Database.id();
        String grant = Database.id();
        String digest = Secrets.hash(asset.digest(), target, mode, Secrets.digest(in));
        changed(
                db.content.write(
                        new ContentStore.ReviewStart(
                                a.tenant(),
                                review,
                                a.space(),
                                "transfer",
                                item,
                                digest,
                                a.actor(),
                                now)));
        changed(
                db.content.write(
                        new ContentStore.PolicyStart(
                                a.tenant(), grant, kind, item, mode, "pending")));
        changed(
                db.content.write(
                        new ContentStore.PolicyGrant(
                                a.tenant(),
                                grant,
                                grant,
                                "space",
                                target,
                                "pending",
                                now,
                                expires)));
        changed(
                db.content.write(
                        new ContentStore.CatalogSubmit(
                                a.tenant(),
                                item,
                                review,
                                a.space(),
                                kind,
                                id,
                                version,
                                asset.digest(),
                                asset.title(),
                                target,
                                mode,
                                grant,
                                access.putContent(a, "portable", portable),
                                expires)));
        return Map.of("itemId", item, "revision", 1, "digest", digest);
    }

    private Object decide(Db03Actor a, JsonNode in, boolean withdraw) {
        if (withdraw) write(in, "itemId");
        else write(in, "itemId", "digest", "decision");
        String item = Fields.id(in, "itemId");
        var row = found(db.content.read(new ContentStore.CatalogGet(a.tenant(), item)));
        if (!a.space().equals(row.space_id())) throw Failure.forbidden();
        long next = revision(in, row.item_rev());
        long now = System.currentTimeMillis();
        String state = withdraw ? "withdrawn" : choice(in, "decision", "approved", "rejected");
        if (!withdraw) {
            if (access.person(a.tenant(), a.actor())
                    .equals(access.person(a.tenant(), row.author()))) throw Failure.forbidden();
            if (now >= row.expires_ms() || !row.digest().equals(Fields.string(in, "digest")))
                throw conflict();
            changed(
                    db.content.write(
                            new ContentStore.ReviewDecide(
                                    state,
                                    a.actor(),
                                    now,
                                    a.tenant(),
                                    a.space(),
                                    row.review_id(),
                                    "transfer",
                                    row.digest(),
                                    a.actor())));
        }
        changed(
                db.content.write(
                        new ContentStore.CatalogChange(
                                state,
                                a.tenant(),
                                a.space(),
                                item,
                                next - 1,
                                withdraw ? "approved" : "pending")));
        String policy = "approved".equals(state) ? "active" : "revoked";
        String from = withdraw ? "active" : "pending";
        changed(
                db.content.write(
                        new ContentStore.PolicyChange(
                                policy, a.tenant(), row.policy_id(), row.policy_rev(), from)));
        changed(
                db.content.write(
                        new ContentStore.PolicyChangeGrant(
                                policy, a.tenant(), row.grant_id(), row.grant_rev(), from)));
        if (withdraw) db.content.write(new ContentStore.CatalogRevoke(a.tenant(), item));
        if (CapabilityEvents.enabled(access) && !"rejected".equals(state))
            CapabilityEvents.offer(access, a, row).write(db, !withdraw, false, now);
        return Map.of("itemId", item, "revision", next, "state", state);
    }

    ContentStore.CatalogGetView allowed(Db03Actor a, String target, String item) {
        var row = found(db.content.read(new ContentStore.CatalogGet(a.tenant(), item)));
        long now = System.currentTimeMillis();
        if (!row.target_id().equals(target)
                || !"approved".equals(row.state())
                || !"approved".equals(row.review_state())
                || !"active".equals(row.grant_state())
                || !"active".equals(row.policy_state())
                || now < row.valid_from()
                || now >= Math.min(row.grant_end(), row.expires_ms())
                || db.content.read(new ContentStore.CatalogActive(a.tenant(), row.space_id()))
                        == null) throw Failure.forbidden();
        return row;
    }

    private Object accept(Db03Actor a, JsonNode in) {
        write(in, "itemId", "digest");
        String item = Fields.id(in, "itemId");
        var row = allowed(a, a.space(), item);
        revision(in, row.item_rev());
        if (!row.digest().equals(Fields.string(in, "digest"))) throw conflict();
        var prior = db.content.read(new ContentStore.CatalogAccepted(a.tenant(), a.space(), item));
        if (prior != null) return receipt(prior);
        String mode = row.delivery_mode();
        String kind = row.kind();
        String local = Database.id();
        if ("copy".equals(mode)) {
            access.require(a, kind + "s.save");
            access.require(a, kind + "s.publish");
            var portable = access.content(a, "portable", row.portable_id());
            store(a, kind, local, 1, row.title(), portable);
            freeze(
                    a,
                    kind,
                    local,
                    found(
                            ("skill".equals(kind)
                                    ? db.content.read(
                                            new ContentStore.SkillLatest(
                                                    a.tenant(), a.space(), local))
                                    : db.content.read(
                                            new ContentStore.SoulLatest(
                                                    a.tenant(), a.space(), local)))));
        }
        changed(
                db.content.write(
                        new ContentStore.CatalogAccept(
                                a.tenant(),
                                Database.id(),
                                item,
                                a.space(),
                                a.actor(),
                                local,
                                mode,
                                System.currentTimeMillis())));
        if (CapabilityEvents.enabled(access))
            CapabilityEvents.offer(access, a, row)
                    .write(db, true, true, System.currentTimeMillis());
        return receipt(
                found(
                        db.content.read(
                                new ContentStore.CatalogAccepted(a.tenant(), a.space(), item))));
    }

    private static Object receipt(ContentStore.CatalogTransferView transfer) {
        return Map.of(
                "transferId",
                transfer.transfer_id(),
                "localId",
                transfer.local_id(),
                "mode",
                transfer.delivery_mode(),
                "state",
                transfer.state());
    }

    List<Map<String, Object>> received(Db03Actor a) {
        var items = new ArrayList<Map<String, Object>>();
        if (!access.permissions(a).containsAll(Set.of("catalog.list", "catalog.resolve"))) return items;
        long before = Fields.MAX_SAFE_INTEGER;
        String after = "";
        for (;;) {
            var rows = db.content.list(new ContentStore.CatalogList(a.tenant(), a.space(), "received", before, after));
            for (var row : rows) {
                try {
                    var asset = resolve(a, a.space(), row.kind(), row.localId(), row.version());
                    items.add(Map.of("id", row.localId(), "kind", row.kind(), "version", row.version(),
                            "mode", row.mode(), "title", asset.title()));
                } catch (Failure unavailable) {
                    if (unavailable.isServerError()) throw unavailable;
                }
            }
            if (rows.size() < 51) return items;
            before = rows.getLast().submitted_ms();
            after = rows.getLast().itemId();
        }
    }

    private ContentStore.SoulLatestView resolve(
            Db03Actor a, String source, String kind, String id, long version) {
        var transfer = db.content.read(new ContentStore.CatalogTransfer(a.tenant(), source, id));
        if (transfer == null || "copy".equals(transfer.delivery_mode()))
            return found(
                    ("skill".equals(kind)
                            ? db.content.read(
                                    new ContentStore.SkillVersion(a.tenant(), source, id, version))
                            : db.content.read(
                                    new ContentStore.SoulVersion(
                                            a.tenant(), source, id, version))));
        if (!"installed".equals(transfer.state())) throw Failure.forbidden();
        var item = allowed(a, source, transfer.item_id());
        if (version != item.revision() || !kind.equals(item.kind())) throw Failure.forbidden();
        var row =
                found(
                        ("skill".equals(kind)
                                ? db.content.read(
                                        new ContentStore.SkillVersion(
                                                a.tenant(),
                                                item.space_id(),
                                                item.asset_id(),
                                                version))
                                : db.content.read(
                                        new ContentStore.SoulVersion(
                                                a.tenant(),
                                                item.space_id(),
                                                item.asset_id(),
                                                version))));
        if (!item.asset_digest().equals(row.digest())) throw conflict();
        return row;
    }

    // Incomplete drafts may keep references but must not read or execute another space's private
    // content.
    void checkReferences(Db03Actor a, JsonNode config) {
        if (config.has("soul")) {
            var soul = config.path("soul");
            resolve(a, space(a), "soul", Fields.id(soul, "id"), Fields.positive(soul, "version"));
        }
        var blocked = AgentBrief.restricted(config);
        for (var pin : config.path("skills")) {
            var row =
                    resolve(
                            a,
                            space(a),
                            "skill",
                            Fields.id(pin, "id"),
                            Fields.positive(pin, "version"));
            if (!blocked.isEmpty()) {
                var declarations =
                        SkillRequirements.read(
                                access.content(a, "skill", row.content_id()).path("requirements"));
                for (var item : declarations.items())
                    if (item.required() && blocked.contains(item.action()))
                        throw AgentBrief.restriction();
            }
        }
    }

    // The caller has already checked the consumer release and its exact, immutable dependency.
    String soulContext(Db03Actor a, String source, JsonNode binding) {
        return snapshot(a, source, "soul", binding).path("body").textValue();
    }

    SkillRequirements dependencySkill(Db03Actor actor, JsonNode binding) {
        access.require(actor, "catalog.resolve");
        var data = snapshot(actor, space(actor), "skill", binding);
        var declaration = SkillRequirements.read(data.path("requirements"));
        if (!declaration.confirmed()) throw Failure.forbidden();
        return declaration;
    }

    String skillContext(
            Db03Actor a,
            String source,
            JsonNode binding,
            JsonNode config,
            java.util.List<SkillRequirements.Evidence> supplies) {
        var data = snapshot(a, source, "skill", binding);
        var declaration = SkillRequirements.read(data.path("requirements"));
        for (var tool : config.path("tools")) {
            String action = tool.path("policy").path("action").asText();
            if (declaration.items().stream().anyMatch(row -> row.forbidden().contains(action)))
                throw new Failure(409, "SKILL_ACTION_FORBIDDEN");
        }
        var selected = new java.util.HashMap<String, SkillRequirements.Evidence>();
        for (var row : declaration.items()) {
            var matches =
                    supplies.stream()
                            .filter(proof -> declaration.mismatch(row, source, proof) == null)
                            .toList();
            if (matches.size() == 1) selected.put(row.id(), matches.getFirst());
        }
        if (declaration.match(source, selected).stream()
                .anyMatch(SkillRequirements.Issue::required))
            throw new Failure(409, "SKILL_REQUIREMENTS_MISSING");
        return SkillPackage.publish(data).context();
    }

    private ObjectNode snapshot(Db03Actor a, String source, String kind, JsonNode binding) {
        Fields.shape(binding, "id", "version");
        var row = resolve(a, source, kind, Fields.id(binding, "id"), Fields.positive(binding, "version"));
        return access.content(a, kind, row.content_id());
    }
}
