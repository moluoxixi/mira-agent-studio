package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.agents.AgentSpec;
import io.mira.platform.assets.SkillPackage;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.list;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.space;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;

final class Db03Agents {
    static final Map<String, Set<String>> ROUTES = Map.of("agents", Set.of(
            "save", "delete", "start", "rollback", "list", "draft", "diff", "samples", "setSamples", "options"));
    private final Database db;
    private final Db03Access access;
    private final Db03Content content;
    private final Db03Model models;
    private final Db03Runtime runtime;
    private final Db03Knowledge knowledge;
    private final Db03Enterprise enterprise;
    private Db03Collaboration collaboration;

    void attach(Db03Collaboration service) {
        collaboration = service;
    }

    Db03Collaboration collaboration() {
        if (collaboration == null) throw Failure.forbidden();
        return collaboration;
    }

    record Samples(long revision, List<ObjectNode> items) {
        ObjectNode sample(String id) {
            return items.stream().filter(s -> id.equals(s.path("id").asText())).findFirst().orElseThrow(Failure::invisible);
        }
    }

    Db03Agents(Database db, Db03Access access, Db03Content content, Db03Model models,
            Db03Runtime runtime, Db03Knowledge knowledge, Db03Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.content = content;
        this.models = models;
        this.runtime = runtime;
        this.knowledge = knowledge;
        this.enterprise = enterprise;
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        space(a);
        return switch (op) {
            case "agents.save", "agents.start", "agents.rollback" ->
                    access.command(a, op, in, () -> save(a, op, in));
            case "agents.delete" -> access.command(a, op, in, () -> {
                write(in, "agentId", "draftId");
                var row = draft(a, Fields.id(in, "agentId"), Fields.id(in, "draftId"));
                revision(in, row.number("draft_rev"));
                changed(db.update("agent.archive", a.tenant(), row.text("draft_id"), row.number("draft_rev"), a.actor()));
                return Map.of("archived", true);
            });
            case "agents.setSamples" -> access.command(a, op, in, () -> changeSamples(a, in));
            default -> db.transaction(() -> {
                access.require(a, "agents.options".equals(op) ? "agents.save" : op);
                return read(a, op, in);
            });
        };
    }

    private Object read(Db03Actor a, String op, JsonNode in) {
        if (op.equals("agents.list")) {
            Fields.shape(in);
            return Map.of("drafts", db.all("agent.drafts", a.tenant(), a.space(), a.actor()).stream().map(Row::fields).toList(),
                    "versions", db.all("agent.versions", a.tenant(), a.space()).stream().map(Row::fields).toList());
        }
        var id = Fields.id(in, "agentId");
        switch (op) {
            case "agents.options" -> {
                Fields.shape(in, "agentId");
                return options(a, id);
            }
            case "agents.draft" -> {
                Fields.shape(in, "agentId", "draftId");
                var row = draft(a, id, Fields.id(in, "draftId"));
                return Map.of("config", config(a, row), "revision", row.number("draft_rev"), "title", row.text("title"));
            }
            case "agents.samples" -> {
                Fields.shape(in, "agentId");
                ownSpace(a, id);
                return samples(a, id);
            }
            case "agents.diff" -> {
                Fields.shape(in, "agentId", "before", "after");
                access.require(a, "agents.draft");
                var before = config(a, draft(a, id, Fields.id(in, "before")));
                var after = config(a, draft(a, id, Fields.id(in, "after")));
                var keys = new TreeSet<String>();
                before.fieldNames().forEachRemaining(keys::add);
                after.fieldNames().forEachRemaining(keys::add);
                keys.removeIf(key -> before.path(key).equals(after.path(key)));
                return Map.of("changed", keys);
            }
            default -> throw Failure.invisible();
        }
    }

    private Object options(Db03Actor a, String agent) {
        var owner = db.one("agent.get", a.tenant(), agent);
        if (owner != null && !a.space().equals(owner.text("space_id"))) throw Failure.invisible();
        var result = object();
        var choices = result.putArray("models");
        if (access.permissions(a).contains("models.use")) {
            var settings = found(db.one("model.settings", a.tenant()));
            for (var row : db.all("model.list", a.tenant())) {
                String id = row.text("id");
                long version = row.number("version");
                if (!"enabled".equals(row.text("state"))) continue;
                try {
                    models.authorize(a, new Db03Model.Binding(a.space(), agent, id, version), "trial");
                    choices.addObject().put("id", id).put("version", version).put("preferred",
                            id.equals(settings.text("default_model_id")) && settings.number("default_model_ver") == version);
                } catch (Failure failure) {
                    if (failure.status >= 500) throw failure;
                }
            }
        }
        var targets = result.putArray("environments");
        var preferred = db.one("agent.defaultEnvironment", a.tenant(), a.space());
        for (var row : db.all("runtime.bindings", a.tenant(), a.space(), System.currentTimeMillis())) {
            String id = row.text("environmentId");
            try {
                long revision = runtime.requireEnvironment(a, id);
                targets.addObject().put("environmentId", id).put("suiteId", row.text("suiteId"))
                        .put("revision", revision).put("preferred", preferred != null && id.equals(preferred.text("environment_id")));
            } catch (Failure failure) {
                if (failure.status >= 500) throw failure;
            }
        }
        result.putPOJO("received", content.received(a));
        return result;
    }

    Row ownSpace(Db03Actor a, String id) {
        var row = found(db.one("agent.get", a.tenant(), id));
        if (!space(a).equals(row.text("space_id"))) throw Failure.invisible();
        return row;
    }

    Row draft(Db03Actor a, String id, String draft) {
        var row = found(db.one("agent.draft", a.tenant(), draft));
        if (!space(a).equals(row.text("space_id")) || row.number("archived") != 0
                || !id.equals(row.text("agent_id"))) throw Failure.invisible();
        if (!a.actor().equals(row.text("author"))) throw Failure.forbidden();
        return row;
    }

    ObjectNode config(Db03Actor a, Row row) {
        return access.content(a, "agent", row.text("content_id"));
    }

    private Object save(Db03Actor a, String op, JsonNode in) {
        access.require(a, "agents.save");
        String id = Fields.id(in, "agentId"), draft = Fields.id(in, "draftId");
        long now = System.currentTimeMillis();
        var previous = db.one("agent.draft", a.tenant(), draft);
        if (previous != null) draft(a, id, draft);
        long next = revision(in, previous == null ? 0 : previous.number("draft_rev"));
        Long sourceVersion = previous == null || previous.fields().get("source_version") == null
                ? null : previous.number("source_version");
        String title;
        JsonNode config;
        if (op.equals("agents.save")) {
            write(in, "agentId", "draftId", "title", "config");
            title = SkillPackage.plain(text(in, "title", 100), 100);
            config = in.path("config");
            if (db.one("agent.get", a.tenant(), id) == null) {
                if (db.one("agent.count", a.tenant(), a.space()).number("n") >= 250)
                    throw new Failure(409, "AGENT_LIMIT");
                changed(db.update("agent.start", a.tenant(), id, a.space(), a.actor(), now));
            }
        } else {
            write(in, "agentId", "draftId", "version");
            if (previous != null) throw conflict();
            sourceVersion = Fields.positive(in, "version");
            var release = found(db.one("agent.release", a.tenant(), id, sourceVersion));
            if (!a.actor().equals(release.text("publisher"))) throw Failure.forbidden();
            title = release.text("title");
            config = config(a, release);
        }
        ownSpace(a, id);
        AgentSpec.validate(config, false);
        if (!config.path("collaborators").isEmpty()) collaboration().validate(a, id, config, 0, false);
        if (config.has("environmentId")) runtime.requireEnvironment(a, Fields.id(config, "environmentId"));
        if (config.has("model")) {
            access.require(a, "models.use");
            models.authorize(a, binding(a.space(), id, config), "trial");
        }
        if (config.has("skills") || config.has("soul")) instructions(a, a.space(), config);
        String digest = Secrets.hash(a.space(), id, title, Db03Access.digest(config));
        String contentId = access.putContent(a, "agent", config);
        changed(db.update("agent.save", a.tenant(), draft, next, id, a.actor(), title, contentId, digest, sourceVersion, now));
        return Map.of("agentId", id, "draftId", draft, "revision", next, "digest", digest);
    }

    static Db03Model.Binding binding(String source, String agent, JsonNode config) {
        var model = config.path("model");
        return new Db03Model.Binding(source, agent, Fields.id(model, "id"), Fields.positive(model, "version"));
    }

    String instructions(Db03Actor a, String source, JsonNode config) {
        String soul = config.has("soul") ? content.context(a, source, "soul", config.path("soul"))
                : config.path("prompt").asText();
        var prompt = new StringBuilder(soul);
        for (var skill : config.path("skills")) prompt.append("\n\n").append(content.context(a, source, "skill", skill));
        return prompt.toString();
    }

    void refreshTools(Db03Actor a, String op, JsonNode in) {
        boolean required = db.transaction(() -> {
            if (op.equals("agents.readiness")) access.require(a, "agents.submit");
            else {
                access.require(a, op);
                if (db.one("access.receipt", a.tenant(), a.actor(), op, Fields.id(in, "requestId")) != null) return false;
            }
            var row = in.has("reviewId") ? found(db.one("agent.candidate", a.tenant(), a.space(), Fields.id(in, "reviewId")))
                    : draft(a, Fields.id(in, "agentId"), Fields.id(in, "draftId"));
            return !config(a, row).path("tools").isEmpty();
        });
        if (required) {
            if (enterprise == null) throw Failure.unavailable();
            enterprise.refreshTools(a);
        }
    }

    String evidence(Db03Actor a, Row draft, JsonNode config, long sampleRevision) {
        AgentSpec.validate(config, true);
        if (!space(a).equals(draft.text("space_id"))) throw Failure.invisible();
        var binding = binding(a.space(), draft.text("agent_id"), config);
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
        String links = config.path("collaborators").isEmpty() ? "" :
                collaboration().validate(a, draft.text("agent_id"), config, 0, false);
        return Secrets.hash(draft.text("draft_id"), Long.toString(draft.number("draft_rev")),
                draft.text("draft_digest") == null ? draft.text("digest") : draft.text("draft_digest"),
                Long.toString(sampleRevision), Long.toString(env), Long.toString(grant.revision()),
                knowledgeStamp, tools, links, Secrets.hash(instructions(a, a.space(), config)));
    }

    Samples samples(Db03Actor a, String agent) {
        long revision = db.one("agent.sampleRev", a.tenant(), agent).number("revision");
        var items = new ArrayList<ObjectNode>();
        for (var row : db.all("agent.samples", a.tenant(), agent, revision)) {
            if (!row.text("sample_id").isEmpty()) items.add(access.content(a, "test-sample", row.text("content_id")));
        }
        return new Samples(revision, items);
    }

    private Object changeSamples(Db03Actor a, JsonNode in) {
        write(in, "agentId", "samples");
        String agent = Fields.id(in, "agentId");
        ownSpace(a, agent);
        long next = revision(in, db.one("agent.sampleRev", a.tenant(), agent).number("revision"));
        var samples = list(in, "samples", 100);
        var seen = new HashSet<String>();
        int position = 0;
        long now = System.currentTimeMillis();
        for (var sample : samples) {
            DomainInput.only(sample, "id", "question", "required", "contains");
            String id = Fields.id(sample, "id");
            if (!seen.add(id)) throw Failure.invalid();
            SkillPackage.plain(text(sample, "question", 5000), 5000);
            SkillPackage.plain(text(sample, "contains", 500), 500);
            if (sample.has("required")) Fields.bool(sample, "required");
            changed(db.update("agent.sample", a.tenant(), agent, next, id, position++, Db03Access.digest(sample),
                    access.putContent(a, "test-sample", sample), now));
        }
        if (samples.isEmpty()) changed(db.update("agent.sample", a.tenant(), agent, next, "", 0, Secrets.hash("[]"),
                access.putContent(a, "test-sample", object()), now));
        return Map.of("revision", next, "count", samples.size());
    }
}
