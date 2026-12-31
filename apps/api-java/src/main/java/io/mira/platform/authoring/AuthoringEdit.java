package io.mira.platform.authoring;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.model.ModelService;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.runtime.RuntimeControl;

import java.util.concurrent.atomic.AtomicReference;

/** An edit can only produce a sealed proposal. Saving and changing an audience are separate commands. */
final class AuthoringEdit {
    private final SiteeditStore siteeditStore;

    private record Request(String edit, String run, ModelService.Binding binding, String prompt) {}
    private final Database db;
    private final Access access;
    private final AuthoringSites sites;
    private final ModelService models;
    private final RuntimeControl runtime;

    AuthoringEdit(Database db, Access access, AuthoringSites sites, ModelService models, RuntimeControl runtime) {
        this.db = db;
        this.siteeditStore = new SiteeditStore(this.db);
        this.access = access;
        this.sites = sites;
        this.models = models;
        this.runtime = runtime;
    }

    Object handle(Actor a,String op,JsonNode in) {
        if ("siteedit.aiEdit".equals(op)) return generate(a,in);
        ObjectNode receipt =
                (ObjectNode)
                        access.resourceCommand(
                                a,
                                op,
                                in,
                                () -> {
                                    SitesStore.SitesGetView site = sites.edit(a, in);
                                    String key = site.site_id();
                                    long current = site.current_version();
                                    SitesStore.SitesVersionView base =
                                            sites.version(a, site, current);
                                    if ("siteedit.restoreAsDraft".equals(op)) {
                                        shape(
                                                in,
                                                "siteId",
                                                "requestId",
                                                "expectedRevision",
                                                "version");
                                        long version = positive(in, "version");
                                        if (version >= current) throw Failure.invalid();
                                        SitesStore.SitesVersionView old =
                                                sites.version(a, site, version);
                                        sites.append(
                                                a,
                                                site,
                                                old.job_id(),
                                                sites.body(a, old),
                                                "restore",
                                                version);
                                    } else {
                                        shape(
                                                in,
                                                "siteId",
                                                "requestId",
                                                "expectedRevision",
                                                "editId");
                                        String edit = id(in, "editId");
                                        SiteeditStore.SiteeditByIdView candidate =
                                                approved(a, in, edit, "ready");
                                        sites.append(
                                                a,
                                                site,
                                                base.job_id(),
                                                snapshot(a, candidate),
                                                "edit",
                                                current);
                                        changed(
                                                siteeditStore.write(
                                                        new SiteeditStore.SiteeditSave(
                                                                a.tenant(),
                                                                a.space(),
                                                                edit,
                                                                a.actor(),
                                                                System.currentTimeMillis())));
                                    }
                                    return sites.stamp(a, key);
                                });
        return db.transaction(() -> {
            access.require(a,op);
            return sites.draft(a,receipt);
        });
    }

    private SiteeditStore.SiteeditByIdView approved(
            Actor a, JsonNode in, String edit, String state) {
        access.require(a,"siteedit.aiEdit");
        access.require(a,"models.use");
        SitesStore.SitesGetView site = sites.edit(a, in);
        SiteeditStore.SiteeditByIdView candidate =
                found(
                        siteeditStore.read(
                                new SiteeditStore.SiteeditById(
                                        a.tenant(), a.space(), site.site_id(), edit, a.actor())));
        boolean pending = in.has("lookupOnly") && "running".equals(candidate.state());
        if ((!pending && !state.equals(candidate.state()))
                || site.revision() != candidate.base_revision()
                || site.current_version() != candidate.base_version()) throw conflict();
        if (candidate.expires_ms() <= System.currentTimeMillis())
            throw new Failure(409, "EDIT_EXPIRED");
        var version = sites.version(a, site, site.current_version());
        if (!version.job_id().equals(candidate.job_id())) throw Failure.forbidden();
        runtime.requireEnvironment(a, candidate.environment_id());
        var binding =
                new ModelService.Binding(a.space(), "", candidate.model_id(), candidate.model_ver());
        models.authorize(a,binding,"edit");
        if (pending) throw new Failure(409, "DELIVERY_UNKNOWN");
        return candidate;
    }

    private ObjectNode snapshot(Actor a, SiteeditStore.SiteeditByIdView candidate) {
        var data = access.content(a, "siteedit.candidate", candidate.candidate_id());
        if (!Secrets.digest(data).equals(candidate.candidate_digest()))
            throw Failure.unavailable();
        return data;
    }

    private Object generate(Actor a,JsonNode in) {
        shape(Access.submitted(in), "siteId", "requestId", "expectedRevision", "instruction",
                "environmentId", "modelId", "modelVersion");
        var task = new AtomicReference<Request>();
        ObjectNode receipt =
                (ObjectNode)
                        access.resourceCommand(
                                a,
                                "siteedit.aiEdit",
                                in,
                                () -> {
                                    access.require(a, "models.use");
                                    SitesStore.SitesGetView site = sites.edit(a, in);
                                    SitesStore.SitesVersionView base =
                                            sites.version(a, site, site.current_version());
                                    var content = sites.body(a, base);
                                    AuthoringSites.requireInventorySku(content);
                                    String key = Database.id();
                                    String env = id(in, "environmentId");
                                    var binding =
                                            new ModelService.Binding(
                                                    a.space(),
                                                    "",
                                                    id(in, "modelId"),
                                                    positive(in, "modelVersion"));
                                    models.authorize(a, binding, "edit");
                                    String prompt =
                                            "仅按要求返回网页 HTML 片段，使用示例数据，不调用工具，不读取企业数据。\n"
                                                    + text(in, "instruction", 4096)
                                                    + "\n当前草稿\n"
                                                    + Fields.string(content, "html");
                                    String run = runtime.isolated(a, "edit-" + key, env, "edit");
                                    changed(
                                            siteeditStore.write(
                                                    new SiteeditStore.SiteeditBegin(
                                                            a.tenant(),
                                                            a.space(),
                                                            site.site_id(),
                                                            key,
                                                            site.current_version(),
                                                            site.revision(),
                                                            a.actor(),
                                                            run,
                                                            base.job_id(),
                                                            env,
                                                            binding.id(),
                                                            binding.version(),
                                                            System.currentTimeMillis() + 900000L)));
                                    task.set(new Request(key, run, binding, prompt));
                                    return object().put("editId", key);
                                });
        String edit = id(receipt, "editId");
        if (task.get() != null) run(a,in,task.get());
        return db.transaction(
                () -> {
                    SiteeditStore.SiteeditByIdView result = approved(a, in, edit, "ready");
                    var data = snapshot(a, result);
                    return object().put("editId", edit)
                            .put("siteId", result.site_id())
                            .put("expiresAt", result.expires_ms())
                            .put("title", Fields.string(data, "title"))
                            .put("html", AuthoringSites.frame(Fields.string(data, "html")))
                            .put("sample", true);
                });
    }

    private void run(Actor a,JsonNode in,Request task) {
        boolean saved = false;
        try {
            String html = models.generate(a,"edit-"+task.edit(),"edit",task.binding(),task.prompt(),
                    () -> approved(a,in,task.edit(),"running"));
            if (html == null || html.isBlank() || html.length() > 131072 || html.indexOf(0)>=0
                    || html.stripLeading().startsWith("{") || html.stripLeading().startsWith("[")
                    || html.stripLeading().startsWith("```")) throw Failure.forbidden();
            db.transaction(
                    () -> {
                        var candidate = approved(a, in, task.edit(), "running");
                        var current = sites.version(a, sites.edit(a, in), candidate.base_version());
                        var data = sites.body(a, current).put("html", html);
                        String ref = access.putContent(a, "siteedit.candidate", data);
                        changed(
                                siteeditStore.write(
                                        new SiteeditStore.SiteeditCheckpoint(
                                                ref,
                                                Secrets.digest(data),
                                                a.tenant(),
                                                a.space(),
                                                task.edit(),
                                                a.actor(),
                                                System.currentTimeMillis())));
                        runtime.releaseIsolated(a, task.run(), true);
                        return null;
                    });
            saved = true;
        } finally {
            if (!saved)
                db.transaction(
                        () -> {
                            runtime.releaseIsolated(a, task.run(), false);
                            changed(
                                    siteeditStore.write(
                                            new SiteeditStore.SiteeditFail(
                                                    a.tenant(),
                                                    a.space(),
                                                    task.edit(),
                                                    a.actor())));
                            return null;
                        });
        }
    }
}
