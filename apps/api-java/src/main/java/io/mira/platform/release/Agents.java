package io.mira.platform.release;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.space;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.DomainInput.write;
import static io.mira.platform.protocol.Fields.list;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.agents.AgentBrief;
import io.mira.platform.agents.AgentSpec;
import io.mira.platform.assets.PlainText;
import io.mira.platform.assets.SkillRequirements;
import io.mira.platform.budget.Budget;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.knowledge.Knowledge;
import io.mira.platform.model.ModelService;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;
import io.mira.platform.runtime.RuntimeControl;

import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

public final class Agents {
    private final ReleaseStore releaseStore;
    private static final String AGENTS_SAVE = "agents.save";
    public static final Map<String, Set<String>> ROUTES =
            Map.of(
                    "agents",
                    Set.of(
                            "save",
                            "delete",
                            "start",
                            "rollback",
                            "list",
                            "draft",
                            "diff",
                            "samples",
                            "setSamples",
                            "options"));
    private final Database db;
    private final Access access;
    private final AgentContent assets;
    private final ModelService models;
    private final RuntimeControl runtime;
    private final Knowledge knowledge;
    private final Enterprise enterprise;
    private final AgentPlan plans;
    private final DelegationRules collaborators;

    record Samples(long revision, List<ObjectNode> items) {
        ObjectNode sample(String id) {
            return items.stream().filter(s -> id.equals(s.path("id").asText())).findFirst().orElseThrow(Failure::invisible);
        }
    }

    public Agents(
            Database db,
            AgentContent assets,
            ModelService models,
            RuntimeControl runtime,
            Knowledge knowledge,
            Budget budget,
            DelegationRules collaborators,
            AgentPlan.History history) {
        this.db = db;
        this.releaseStore = new ReleaseStore(this.db);
        this.access = assets.access();
        this.assets = assets;
        this.collaborators = collaborators;
        this.models = models;
        this.runtime = runtime;
        this.knowledge = knowledge;
        this.enterprise = assets.enterprise();
        this.plans = new AgentPlan(db, access, budget, enterprise, history);
    }

    public Object handle(Actor a, String op, JsonNode in) {
        space(a);
        return switch (op) {
            case AGENTS_SAVE, "agents.start", "agents.rollback" ->
                    access.command(
                            a,
                            op,
                            op,
                            in,
                            receipt -> {
                                access.require(a, AGENTS_SAVE);
                                draft(
                                        a,
                                        Fields.id(receipt, "agentId"),
                                        Fields.id(receipt, "draftId"));
                            },
                            () -> save(a, op, in));
            case "agents.delete" ->
                    access.command(
                            a,
                            op,
                            in,
                            () -> {
                                write(in, "agentId", "draftId");
                                var row =
                                        draft(
                                                a,
                                                Fields.id(in, "agentId"),
                                                Fields.id(in, "draftId"));
                                revision(in, row.draft_rev());
                                changed(
                                        releaseStore.write(
                                                new ReleaseStore.AgentArchive(
                                                        a.tenant(),
                                                        row.draft_id(),
                                                        row.draft_rev(),
                                                        a.actor(),
                                                        a.space(),
                                                        row.agent_id())));
                                return Map.of("archived", true);
                            });
            case "agents.setSamples" ->
                    access.resourceCommand(a, op, in, () -> changeSamples(a, in));
            default ->
                    db.transaction(
                            () -> {
                                access.require(a, "agents.options".equals(op) ? AGENTS_SAVE : op);
                                return read(a, op, in);
                            });
        };
    }

    private Object read(Actor a, String op, JsonNode in) {
        if ("agents.list".equals(op)) return page(a, in);
        var id = Fields.id(in, "agentId");
        switch (op) {
            case "agents.options" -> {
                Fields.shape(in, "agentId");
                return options(a, id);
            }
            case "agents.draft" -> {
                Fields.shape(in, "agentId", "draftId");
                var row = draft(a, id, Fields.id(in, "draftId"));
                return Map.of(
                        "config",
                        assets.config(a, row),
                        "revision",
                        row.draft_rev(),
                        "title",
                        row.title());
            }
            case "agents.samples" -> {
                Fields.shape(in, "agentId");
                ownSpace(a, id);
                return samples(a, id, null);
            }
            case "agents.diff" -> {
                Fields.shape(in, "agentId", "before", "after");
                access.require(a, "agents.draft");
                var before = assets.config(a, draft(a, id, Fields.id(in, "before")));
                var after = assets.config(a, draft(a, id, Fields.id(in, "after")));
                var keys = new TreeSet<String>();
                before.fieldNames().forEachRemaining(keys::add);
                after.fieldNames().forEachRemaining(keys::add);
                keys.removeIf(key -> before.path(key).equals(after.path(key)));
                return Map.of("changed", keys);
            }
            default -> throw Failure.invisible();
        }
    }

    private Object page(Actor a, JsonNode in) {
        Fields.only(in, "kind", "state", "pageSize", "pageToken");
        String kind = Fields.choice(in, "kind", "drafts", "versions");
        boolean drafts = "drafts".equals(kind);
        if (drafts && in.has("state")) throw Failure.invalid();
        String state = in.has("state") ? Fields.choice(in, "state", "active") : null;
        long requested = in.has("pageSize") ? Fields.expected(in, "pageSize") : 0;
        int size = requested == 0 ? 20 : (int) Math.min(requested, 100);
        var secrets = access.config().secrets();
        var scope =
                Secrets.hash(
                        "agents.list",
                        access.config().installationId(),
                        a.tenant(),
                        a.space(),
                        a.actor(),
                        Long.toString(a.identityEpoch()),
                        Long.toString(access.member(a, a.space())),
                        kind,
                        state == null ? "" : state);
        var encoder = Base64.getUrlEncoder().withoutPadding();
        ObjectNode cursor = null;
        if (in.has("pageToken")) {
            String token = text(in, "pageToken", 512);
            if (token.length() <= 64) throw Failure.invalid();
            String encoded = token.substring(64);
            try {
                byte[] sealed = Base64.getUrlDecoder().decode(encoded);
                if (!encoder.encodeToString(sealed).equals(encoded)) throw Failure.invalid();
                cursor = secrets.open(scope, sealed, token.substring(0, 64));
            } catch (Failure | IllegalArgumentException error) {
                throw Failure.invalid();
            }
        }
        // Each appended revision and each irreversible archive or withdrawal advances this list.
        long stamp =
                found(
                                drafts
                                        ? releaseStore.read(
                                                new ReleaseStore.AgentDraftRevision(
                                                        a.tenant(), a.space(), a.actor()))
                                        : releaseStore.read(
                                                new ReleaseStore.AgentVersionRevision(
                                                        a.tenant(), a.space())))
                        .revision();
        if (cursor != null
                && (Fields.positive(cursor, "revision") != stamp
                        || Fields.positive(cursor, "expiresMs") <= System.currentTimeMillis()))
            throw conflict();
        long beforeMs = cursor == null ? Fields.MAX_SAFE_INTEGER : Fields.positive(cursor, "ms");
        String beforeId = cursor == null ? "~" : Fields.id(cursor, "id");
        var rows =
                drafts
                        ? releaseStore.list(
                                new ReleaseStore.AgentDrafts(
                                        a.tenant(),
                                        a.space(),
                                        a.actor(),
                                        beforeMs,
                                        beforeId,
                                        size + 1))
                        : releaseStore.list(
                                new ReleaseStore.AgentVersions(
                                        a.tenant(),
                                        a.space(),
                                        state,
                                        beforeMs,
                                        beforeId,
                                        cursor == null
                                                ? Fields.MAX_SAFE_INTEGER
                                                : Fields.positive(cursor, "version"),
                                        size + 1));
        var result =
                object().put("kind", kind)
                        .putPOJO("items", rows.subList(0, Math.min(size, rows.size())));
        if (rows.size() <= size) return result;
        var last = rows.get(size - 1);
        ObjectNode key;
        if (last instanceof ReleaseStore.AgentDraftsView draft) {
            key = object().put("ms", draft.changedMs()).put("id", draft.draftId());
        } else if (last instanceof ReleaseStore.AgentVersionsView version) {
            key =
                    object().put("ms", version.publishedMs())
                            .put("id", version.agentId())
                            .put("version", version.version());
        } else throw Failure.unavailable();
        byte[] bytes =
                Json.bytes(
                        key.put("revision", stamp)
                                .put("expiresMs", System.currentTimeMillis() + 900_000));
        return result.put(
                "nextPageToken",
                Secrets.hash(bytes) + encoder.encodeToString(secrets.seal(scope, bytes)));
    }

    private Object options(Actor a, String agent) {
        var owner = releaseStore.read(new ReleaseStore.AgentGet(a.tenant(), agent));
        if (owner != null && !a.space().equals(owner.space_id())) throw Failure.invisible();
        var result = object();
        var choices = result.putArray("models");
        if (access.permissions(a).contains("models.use")) {
            var settings = found(models.preferences(a.tenant()));
            for (var row : models.availableModels(a.tenant())) {
                String id = row.id();
                long version = row.version();
                if (!"enabled".equals(row.state())) continue;
                try {
                    models.authorize(a, new ModelService.Binding(a.space(), agent, id, version), "trial");
                    choices.addObject()
                            .put("id", id)
                            .put("version", version)
                            .put(
                                    "preferred",
                                    id.equals(settings.default_model_id())
                                            && settings.default_model_ver() == version);
                } catch (Failure failure) {
                    if (failure.isServerError()) throw failure;
                }
            }
        }
        var targets = result.putArray("environments");
        var preferred =
                releaseStore.read(new ReleaseStore.AgentDefaultEnvironment(a.tenant(), a.space()));
        for (var row :
                runtime.availableEnvironments(a.tenant(), a.space(), System.currentTimeMillis())) {
            String id = row.environmentId();
            try {
                long revision = runtime.requireEnvironment(a, id);
                targets.addObject()
                        .put("environmentId", id)
                        .put("suiteId", row.suiteId())
                        .put("revision", revision)
                        .put(
                                "preferred",
                                preferred != null && id.equals(preferred.environment_id()));
            } catch (Failure failure) {
                if (failure.isServerError()) throw failure;
            }
        }
        result.putPOJO("received", assets.content().received(a));
        return result;
    }

    ReleaseStore.AgentGetView ownSpace(Actor a, String id) {
        var row = found(releaseStore.read(new ReleaseStore.AgentGet(a.tenant(), id)));
        if (!space(a).equals(row.space_id())) throw Failure.invisible();
        return row;
    }

    public void checkDraft(Actor a, String id, String draft) {
        draft(a, id, draft);
    }

    ReleaseStore.AgentDraftView draft(Actor a, String id, String draft) {
        var row = found(releaseStore.read(new ReleaseStore.AgentDraft(a.tenant(), draft)));
        return requireDraft(a, id, row);
    }

    private ReleaseStore.AgentDraftView requireDraft(
            Actor a, String id, ReleaseStore.AgentDraftView row) {
        if (!space(a).equals(row.space_id()) || row.archived() != 0 || !id.equals(row.agent_id()))
            throw Failure.invisible();
        if (!a.actor().equals(row.author())) throw Failure.forbidden();
        return row;
    }

    public record CreationDraft(String title, long revision, ObjectNode config) {}

    public CreationDraft creationDraft(Actor a, String agentId, String draftId) {
        access.require(a, "agents.draft");
        var row = releaseStore.read(new ReleaseStore.AgentDraft(a.tenant(), draftId));
        if (row == null) {
            if (releaseStore.read(new ReleaseStore.AgentGet(a.tenant(), agentId)) != null)
                throw Failure.invisible();
            var config = object();
            config.putArray("tools");
            return new CreationDraft("", 0, config);
        }
        if (row.archived() != 0
                || !space(a).equals(row.space_id())
                || !agentId.equals(row.agent_id())) throw Failure.invisible();
        if (!a.actor().equals(row.author())) throw Failure.forbidden();
        return new CreationDraft(
                row.title(), row.draft_rev(), assets.config(a, row));
    }

    public SkillRequirements dependencySkill(Actor a, JsonNode binding) {
        return assets.content().dependencySkill(a, binding);
    }

    public long saveCreation(Actor a, JsonNode in) {
        save(a, AGENTS_SAVE, in, true, null);
        return Fields.expected(in) + 1;
    }

    private Object save(Actor a, String op, JsonNode in) {
        return save(a, op, in, false, null);
    }

    public String saveUpgrade(
            Actor a,
            String requestId,
            String agentId,
            long version,
            String title,
            ObjectNode config) {
        access.require(a, "agents.start");
        String draftId = Database.id();
        var in =
                object().put("requestId", requestId)
                        .put("agentId", agentId)
                        .put("draftId", draftId)
                        .put("expectedRevision", 0)
                        .put("title", title);
        in.set("config", config);
        save(a, AGENTS_SAVE, in, true, version);
        return draftId;
    }

    private Object save(
            Actor a, String op, JsonNode in, boolean fromCreation, Long upgradeFrom) {
        access.require(a, AGENTS_SAVE);
        String id = Fields.id(in, "agentId");
        String draft = Fields.id(in, "draftId");
        long now = System.currentTimeMillis();
        var previous = releaseStore.read(new ReleaseStore.AgentDraft(a.tenant(), draft));
        if (previous != null) requireDraft(a, id, previous);
        long next = revision(in, previous == null ? 0 : previous.draft_rev());
        Long sourceVersion = previous == null ? upgradeFrom : previous.source_version();
        String title;
        JsonNode config;
        if (AGENTS_SAVE.equals(op)) {
            write(in, "agentId", "draftId", "title", "config");
            title = PlainText.require(text(in, "title", 100), 100);
            config = in.path("config");
            if (releaseStore.read(new ReleaseStore.AgentGet(a.tenant(), id)) == null) {
                if (releaseStore.read(new ReleaseStore.AgentCount(a.tenant(), a.space())).n()
                        >= 250) throw new Failure(409, "AGENT_LIMIT");
                changed(
                        releaseStore.write(
                                new ReleaseStore.AgentStart(
                                        a.tenant(), id, a.space(), a.actor(), now)));
            }
        } else {
            write(in, "agentId", "draftId", "version");
            if (previous != null) throw conflict();
            sourceVersion = Fields.positive(in, "version");
            var release =
                    found(
                            releaseStore.read(
                                    new ReleaseStore.AgentRelease(a.tenant(), id, sourceVersion)));
            if (!a.actor().equals(release.publisher())) throw Failure.forbidden();
            title = release.title();
            config = assets.config(a, release);
        }
        ownSpace(a, id);
        AgentSpec.validate(config, false);
        AgentBrief.protect(
                config,
                previous == null ? null : assets.config(a, previous),
                fromCreation || !AGENTS_SAVE.equals(op));
        requireRecipient(a, config);
        collaborators.validate(a, id, config, 0, false);
        if (config.has("environmentId")) runtime.requireEnvironment(a, Fields.id(config, "environmentId"));
        if (config.has("model")) {
            access.require(a, "models.use");
            models.authorize(a, AgentContent.binding(a.space(), id, config), "trial");
        }
        if (config.has("skills") || config.has("soul")) assets.content().checkReferences(a, config);
        String digest = Secrets.hash(a.space(), id, title, Secrets.digest(config));
        String contentId = access.putContent(a, "agent", config);
        changed(
                releaseStore.write(
                        new ReleaseStore.AgentSave(
                                draft,
                                next,
                                a.actor(),
                                title,
                                contentId,
                                digest,
                                sourceVersion,
                                now,
                                a.tenant(),
                                a.space(),
                                id,
                                next - 1)));
        return Map.of("agentId", id, "draftId", draft, "revision", next, "digest", digest);
    }

    TrialCheck judge(Actor actor, JsonNode sample, String run, JsonNode config) {
        return new TrialCheck(sample, run, config, actor, enterprise);
    }

    void refreshTools(Actor a, String op, JsonNode in) {
        refreshTools(a, op, in, false);
    }

    void refreshTools(Actor a, String op, JsonNode in, boolean activeTrial) {
        record Demand(String author, JsonNode tools) {}
        Demand required =
                db.transaction(
                        () -> {
                            if ("agents.readiness".equals(op)) access.require(a, "agents.submit");
                            else {
                                access.require(a, op);
                                if (!activeTrial
                                        && access.priorReceipt(
                                                        a.tenant(),
                                                        a.actor(),
                                                        op,
                                                        Fields.id(in, "requestId"))
                                                != null) return null;
                            }
                            var row =
                                    in.has("reviewId")
                                            ? found(
                                                    releaseStore.read(
                                                            new ReleaseStore.AgentCandidate(
                                                                    a.tenant(),
                                                                    a.space(),
                                                                    Fields.id(in, "reviewId"))))
                                            : draft(
                                                    a,
                                                    Fields.id(in, "agentId"),
                                                    Fields.id(in, "draftId"));
                            var tools = assets.config(a, row).path("tools");
                            String author =
                                    row instanceof ReleaseStore.AgentCandidateView c
                                            ? c.author()
                                            : ((ReleaseStore.AgentDraftView) row).author();
                            return tools.isEmpty() ? null : new Demand(author, tools);
                        });
        if (required != null) {
            if (enterprise == null) throw Failure.unavailable();
            enterprise.refreshTools(a, required.author(), required.tools());
        }
    }

    String evidence(
            Actor a, Projections.DraftRevision draft, JsonNode config, long sampleRevision) {
        AgentSpec.validate(config, true);
        requireRecipient(a, config);
        if (!space(a).equals(draft.space_id())) throw Failure.invisible();
        var binding = AgentContent.binding(a.space(), draft.agent_id(), config);
        var grant = models.authorize(a, binding, "trial");
        long env = runtime.requireEnvironment(a, Fields.id(config, "environmentId"));
        String knowledgeStamp = "";
        if (config.has("knowledgeRevision")) {
            if (knowledge == null) throw Failure.unavailable();
            access.require(a, "knowledge.search");
            var check = knowledge.ready(a, Fields.positive(config, "knowledgeRevision"), "search");
            knowledgeStamp = check.digest() + "/" + check.grant();
        }
        String tools = "";
        if (!config.path("tools").isEmpty()) {
            if (enterprise == null) throw Failure.unavailable();
            tools = enterprise.requireTools(a, config.path("tools"));
        }
        String links = collaborators.validate(a, draft.agent_id(), config, 0, false);
        return Secrets.hash(
                draft.draft_id(),
                Long.toString(draft.draft_rev()),
                draft instanceof ReleaseStore.AgentCandidateView review
                        ? review.draft_digest()
                        : draft.digest(),
                Long.toString(sampleRevision),
                Long.toString(env),
                Long.toString(grant.revision()),
                knowledgeStamp,
                tools,
                links,
                plans.evidence(a, draft, config),
                Secrets.hash(assets.instructions(a, a.space(), config)));
    }

    @FunctionalInterface
    public interface SampleOrigin {
        void verify(Actor a, String agent, JsonNode sample);
    }

    private SampleOrigin verifySample;

    public void attachSamples(SampleOrigin verify) {
        verifySample = verify;
    }

    Samples samples(Actor a, String agent, String author) {
        long revision =
                releaseStore.read(new ReleaseStore.AgentSampleRev(a.tenant(), agent)).revision();
        var items = new ArrayList<ObjectNode>();
        for (var row :
                releaseStore.list(new ReleaseStore.AgentSamples(a.tenant(), agent, revision))) {
            if (row.sample_id().isEmpty()) continue;
            var sample = access.content(a, "test-sample", row.content_id());
            if (author != null && sample.has("holdout")) {
                String curator = row.curator();
                if (curator == null) throw Failure.forbidden();
                var member =
                        releaseStore.read(
                                new ReleaseStore.GrantMember(a.tenant(), a.space(), curator));
                if (member == null
                        || !Long.valueOf(member.identity_epoch()).equals(row.curator_epoch())
                        || !Long.valueOf(member.membership_epoch()).equals(row.curator_membership())
                        || !access.configuredForMember(
                                a.tenant(), curator, Set.of("agents.curate", "agents.setSamples"))
                        || access.person(a.tenant(), author)
                                .equals(access.person(a.tenant(), curator)))
                    throw Failure.forbidden();
            }
            items.add(sample);
        }
        return new Samples(revision, items);
    }

    private Object changeSamples(Actor a, JsonNode in) {
        write(in, "agentId", "samples");
        String agent = Fields.id(in, "agentId");
        String creator = ownSpace(a, agent).creator();
        long next =
                revision(
                        in,
                        releaseStore
                                .read(new ReleaseStore.AgentSampleRev(a.tenant(), agent))
                                .revision());
        var previous = new java.util.HashMap<String, ReleaseStore.AgentSamplesView>();
        for (var row :
                releaseStore.list(new ReleaseStore.AgentSamples(a.tenant(), agent, next - 1))) {
            if (!row.sample_id().isEmpty()) previous.put(row.sample_id(), row);
        }
        var samples = list(in, "samples", 100);
        var seen = new HashSet<String>();
        int position = 0;
        long now = System.currentTimeMillis();
        boolean curated = false;
        boolean ordinary = false;
        for (var sample : samples) {
            Fields.only(
                    sample, "id", "question", "required", "contains", "holdout", "origin", "check");
            String id = Fields.id(sample, "id");
            if (!seen.add(id)) throw Failure.invalid();
            PlainText.require(text(sample, "question", 5000), 5000);
            PlainText.require(text(sample, "contains", 500), 500);
            boolean required = sample.has("required") && Fields.bool(sample, "required");
            boolean holdout = sample.has("holdout");
            if (holdout && (!Fields.bool(sample, "holdout") || !required || sample.has("origin"))
                    || sample.has("check") && !holdout) throw Failure.invalid();
            if (sample.has("check")) TrialCheck.validate(sample.path("check"));
            String fingerprint = Secrets.digest(sample);
            var old = previous.remove(id);
            boolean same = old != null && fingerprint.equals(old.fingerprint());
            if (!same) {
                if (holdout || old != null && old.curator() != null) curated = true;
                if (!holdout || old != null && old.curator() == null) ordinary = true;
                if (sample.has("origin")) {
                    if (verifySample == null) throw Failure.forbidden();
                    verifySample.verify(a, agent, sample);
                }
            }
            String contentId =
                    same ? old.content_id() : access.putContent(a, "test-sample", sample);
            changed(
                    releaseStore.write(
                            new ReleaseStore.AgentSample(
                                    a.tenant(),
                                    agent,
                                    next,
                                    id,
                                    position,
                                    fingerprint,
                                    contentId,
                                    now)));
            position++;
            if (!same && holdout)
                changed(
                        releaseStore.write(
                                new ReleaseStore.AgentCurate(
                                        a.tenant(),
                                        agent,
                                        contentId,
                                        a.actor(),
                                        a.identityEpoch(),
                                        access.member(a, a.space()))));
        }
        for (var row : previous.values()) {
            if (row.curator() != null) curated = true;
            else ordinary = true;
        }
        if (ordinary) access.require(a, AGENTS_SAVE);
        if (curated) {
            access.require(a, "agents.curate");
            if (ordinary
                    || access.person(a.tenant(), creator)
                            .equals(access.person(a.tenant(), a.actor())))
                throw Failure.forbidden();
        }
        if (samples.isEmpty())
            changed(
                    releaseStore.write(
                            new ReleaseStore.AgentSample(
                                    a.tenant(),
                                    agent,
                                    next,
                                    "",
                                    0,
                                    Secrets.hash("[]"),
                                    access.putContent(a, "test-sample", object()),
                                    now)));
        return Map.of("revision", next, "count", samples.size());
    }

    private void requireRecipient(Actor actor, JsonNode config) {
        if (!config.path("brief").has("recipient")) return;
        access.require(actor, "spaces.members");
        var row = config.path("brief").path("recipient");
        var member = Fields.id(row, "actor");
        var identity = access.currentMember(actor.tenant(), member);
        var space =
                access.membershipAt(
                        actor.tenant(), space(actor), member, System.currentTimeMillis());
        if (!access.knownHuman(actor.tenant(), member)
                || identity == null
                || identity.node() != 0
                || space == null
                || space.membership_epoch() != Fields.positive(row, "epoch"))
            throw Failure.forbidden();
    }

    public Projections.AgentDraftRevisionView draftRevisions(String tenantId, String spaceId) {
        return releaseStore.read(new ReleaseStore.AgentVersionRevision(tenantId, spaceId));
    }
}
