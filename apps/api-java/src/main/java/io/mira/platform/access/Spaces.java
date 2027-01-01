package io.mira.platform.access;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.choice;
import static io.mira.platform.protocol.Fields.only;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.core.Database;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class Spaces {
    private final AccessStore accessStore;
    private static final String SPACES_APPOINT = "spaces.appoint";
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "spaces",
                    Set.of(
                            "list",
                            "members",
                            "create",
                            "rename",
                            "add",
                            "remove",
                            "role",
                            "transfer",
                            "appoint"));
    private final Database db;
    private final Access access;

    public Spaces(Database db, Access access) {
        this.db = db;
        this.accessStore = new AccessStore(this.db);
        this.access = access;
    }

    public Object handle(Actor actor, String operation, JsonNode input) {
        if ("spaces.list".equals(operation) || "spaces.members".equals(operation))
            return db.transaction(() -> read(actor, operation, input));
        return access.command(actor, operation, input, () -> write(actor, operation, input));
    }

    private static <T> Map<String, Object> page(
            List<T> rows, java.util.function.Function<T, String> id) {
        Map<String, Object> result = new HashMap<>();
        result.put("items", rows.stream().limit(100).toList());
        if (rows.size() > 100) result.put("next", id.apply(rows.get(99)));
        return result;
    }

    private Object read(Actor actor, String op, JsonNode input) {
        access.require(actor, op);
        String tenant = actor.tenant();
        boolean admin = access.permissions(actor).contains("spaces.create");
        String after = input.has("after") ? Fields.id(input, "after") : "";
        var settings = accessStore.read(new AccessStore.SpaceSettings(tenant));
        if ("spaces.list".equals(op)) {
            only(input, "after");
            var result =
                    page(
                            accessStore.list(
                                    new AccessStore.SpaceList(
                                            actor.actor(),
                                            System.currentTimeMillis(),
                                            tenant,
                                            after,
                                            admin ? 1 : 0)),
                            AccessStore.SpaceListView::spaceId);
            result.put("mode", settings.space_mode());
            result.put("modeEpoch", settings.mode_epoch());
            result.put("settingsRevision", settings.settings_rev());
            result.put("validUntil", settings.valid_until());
            result.put("gap", settings.gap());
            var permissions = access.permissions(actor);
            boolean canReview = permissions.contains("spaces.mode") || permissions.contains("spaces.mode.review");
            if (canReview && "push".equals(settings.space_mode()))
                result.put(
                        "repairFrom",
                        "SP1-" + settings.mode_epoch() + "-" + settings.checkpoint_seq());
            if (canReview && settings.manifest_ref() != null) {
                var pending = access.load(tenant, "space.preview", settings.manifest_ref());
                pending.put("proposedByMe", access.person(tenant, actor.actor()).equals(pending.get("proposer").textValue()));
                pending.remove(List.of("proposer", "actor", "identityEpoch"));
                result.put("pending", pending.put("previewId", settings.manifest_ref()));
            }
            return result;
        }
        only(input, "spaceId", "after");
        String id = Fields.id(input, "spaceId");
        found(accessStore.read(new AccessStore.SpaceGet(tenant, id)));
        if (!admin) access.member(actor, id);
        return page(
                accessStore.list(new AccessStore.SpaceMembers(tenant, id, after)),
                AccessStore.SpaceMembersView::actor);
    }

    private void eligible(String tenant, String actor) {
        var member = accessStore.read(new AccessStore.AccessCurrent(tenant, actor));
        if (member == null || member.node() != 0 || !access.knownHuman(tenant, actor))
            throw Failure.forbidden();
    }

    private Object write(Actor actor, String op, JsonNode input) {
        String tenant = actor.tenant();
        var settings = accessStore.read(new AccessStore.SpaceSettings(tenant));
        if ("push".equals(settings.space_mode())
                && (!Set.of("spaces.role", "spaces.transfer", SPACES_APPOINT).contains(op)
                        || settings.valid_until() <= System.currentTimeMillis()
                        || settings.gap() != null)) throw Failure.forbidden();
        if ("spaces.create".equals(op)) {
            Fields.shape(input, "requestId", "name", "owner");
            String owner = Fields.id(input, "owner");
            eligible(tenant, owner);
            String id = Database.id();
            changed(
                    accessStore.write(
                            new AccessStore.SpaceCreate(tenant, id, text(input, "name", 120))));
            changed(accessStore.write(new AccessStore.SpaceAdd(tenant, id, owner)));
            changed(accessStore.write(new AccessStore.SpaceRole("owner", tenant, id, owner)));
            return Map.of("spaceId", id, "revision", 1);
        }
        String id = Fields.id(input, "spaceId");
        var space = found(accessStore.read(new AccessStore.SpaceGet(tenant, id)));
        if (space.source_gap() != null) throw Failure.forbidden();
        long revision = Fields.positive(input, "expectedRevision");
        if (space.revision() != revision) throw conflict();
        String state = space.state();
        String name = space.name();
        boolean owner = actor.actor().equals(space.owner());
        boolean pending = "unclaimed".equals(state);
        if ("disabled".equals(state) || pending && !Set.of(SPACES_APPOINT, "spaces.add",
                "spaces.remove").contains(op)) throw Failure.forbidden();
        if ("spaces.rename".equals(op)) {
            Fields.shape(input, "requestId", "spaceId", "expectedRevision", "name");
            name = text(input, "name", 120);
        } else {
            String target = Fields.id(input, "actor");
            if ("spaces.role".equals(op))
                Fields.shape(input, "requestId", "spaceId", "expectedRevision", "actor", "role");
            else Fields.shape(input, "requestId", "spaceId", "expectedRevision", "actor");
            if (!"spaces.remove".equals(op)) eligible(tenant, target);
            var relation = accessStore.read(new AccessStore.SpaceActiveMember(tenant, id, target));
            if (!"spaces.add".equals(op) && relation == null) throw Failure.invisible();
            switch (op) {
                case "spaces.add" -> {
                    if (pending) access.require(actor, SPACES_APPOINT);
                    changed(accessStore.write(new AccessStore.SpaceAdd(tenant, id, target)));
                }
                case "spaces.remove" -> {
                    changed(accessStore.write(new AccessStore.SpaceRemove(tenant, id, target)));
                    if (target.equals(space.owner())) state = "unclaimed";
                }
                case "spaces.role" -> {
                    String role = choice(input, "role", "manager", "developer", "member");
                    if (access.person(tenant, target).equals(access.person(tenant, actor.actor()))
                            || target.equals(space.owner())
                            || !owner
                                    && ("manager".equals(role)
                                            || "manager".equals(relation.role())))
                        throw Failure.forbidden();
                    changed(accessStore.write(new AccessStore.SpaceRole(role, tenant, id, target)));
                }
                case "spaces.transfer", SPACES_APPOINT -> {
                    boolean appoint = SPACES_APPOINT.equals(op);
                    if (access.person(tenant, target).equals(access.person(tenant, actor.actor()))
                            || appoint != pending || !appoint && !owner)
                        throw Failure.forbidden();
                    if (!appoint) {
                        access.handover(actor, "space", id, actor.actor(), target, revision + 1,
                                Fields.id(input, "requestId"));
                        changed(
                                accessStore.write(
                                        new AccessStore.SpaceRole(
                                                "member", tenant, id, actor.actor())));
                    }
                    changed(
                            accessStore.write(
                                    new AccessStore.SpaceRole("owner", tenant, id, target)));
                    state = "active";
                }
                default -> throw Failure.invisible();
            }
        }
        changed(accessStore.write(new AccessStore.SpaceRevise(name, state, tenant, id, revision)));
        return Map.of("spaceId", id, "revision", revision + 1, "state", state);
    }
}
