package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

/** An edit can only produce a sealed proposal. Saving and changing an audience are separate commands. */
final class Db03AuthoringEdit {
    private record Request(String edit, String run, Db03Model.Binding binding, String prompt) {}
    private final Database db;
    private final Db03Access access;
    private final Db03AuthoringSites sites;
    private final Db03Model models;
    private final Db03Runtime runtime;

    Db03AuthoringEdit(Database db, Db03Access access, Db03AuthoringSites sites, Db03Model models, Db03Runtime runtime) {
        this.db = db;
        this.access = access;
        this.sites = sites;
        this.models = models;
        this.runtime = runtime;
    }

    Object handle(Db03Actor a,String op,JsonNode in) {
        if (op.equals("siteedit.aiEdit")) return generate(a,in);
        ObjectNode receipt = (ObjectNode) access.command(a,op,in,() -> {
            Row site = sites.edit(a,in);
            String key = site.text("site_id");
            long current = site.number("current_version");
            Row base = sites.version(a,site,current);
            if (op.equals("siteedit.restoreAsDraft")) {
                shape(in,"siteId","requestId","expectedRevision","version");
                long version = positive(in,"version");
                if (version >= current) throw Failure.invalid();
                Row old = sites.version(a,site,version);
                sites.append(a,site,old.text("job_id"),sites.body(a,old),"restore",version);
            } else {
                shape(in,"siteId","requestId","expectedRevision","editId");
                String edit = id(in,"editId");
                Row candidate = approved(a,in,edit,"ready");
                sites.append(a,site,base.text("job_id"),snapshot(a,candidate),"edit",current);
                changed(db.update("siteedit.save",a.tenant(),a.space(),edit,a.actor(),System.currentTimeMillis()));
            }
            return sites.stamp(a,key);
        });
        return db.transaction(() -> {
            access.require(a,op);
            return sites.draft(a,receipt);
        });
    }

    private Row approved(Db03Actor a,JsonNode in,String edit,String state) {
        access.require(a,"siteedit.aiEdit");
        access.require(a,"models.use");
        Row site = sites.edit(a,in);
        Row candidate = found(db.one("siteedit.byId",a.tenant(),a.space(),site.text("site_id"),edit,a.actor()));
        if (!state.equals(candidate.text("state")) || site.number("revision") != candidate.number("base_revision")
                || site.number("current_version") != candidate.number("base_version")) throw conflict();
        if (candidate.number("expires_ms") <= System.currentTimeMillis()) throw new Failure(409,"EDIT_EXPIRED");
        var version = sites.version(a,site,site.number("current_version"));
        if (!version.text("job_id").equals(candidate.text("job_id"))) throw Failure.forbidden();
        runtime.requireEnvironment(a,candidate.text("environment_id"));
        var binding = new Db03Model.Binding(a.space(),"",candidate.text("model_id"),candidate.number("model_ver"));
        models.authorize(a,binding,"edit");
        return candidate;
    }

    private ObjectNode snapshot(Db03Actor a,Row candidate) {
        var data = access.content(a,"siteedit.candidate",candidate.text("candidate_id"));
        if (!Db03Access.digest(data).equals(candidate.text("candidate_digest"))) throw Failure.unavailable();
        return data;
    }

    private Object generate(Db03Actor a,JsonNode in) {
        shape(in,"siteId","requestId","expectedRevision","instruction","environmentId","modelId","modelVersion");
        var task = new AtomicReference<Request>();
        Object receipt = access.command(a,"siteedit.aiEdit",in,() -> {
            access.require(a,"models.use");
            Row site = sites.edit(a,in);
            Row base = sites.version(a,site,site.number("current_version"));
            var content = sites.body(a,base);
            Db03AuthoringSites.requireInventorySku(content);
            String key = Database.id(), env = id(in,"environmentId");
            var binding = new Db03Model.Binding(a.space(),"",id(in,"modelId"),positive(in,"modelVersion"));
            models.authorize(a,binding,"edit");
            String prompt = "仅按要求返回网页 HTML 片段，使用示例数据，不调用工具，不读取企业数据。\n"
                    + text(in,"instruction",4096) + "\n当前草稿\n" + Fields.string(content,"html");
            String run = runtime.isolated(a,"edit-"+key,env,"edit");
            changed(db.update("siteedit.begin",a.tenant(),a.space(),site.text("site_id"),key,site.number("current_version"),
                    site.number("revision"),a.actor(),run,base.text("job_id"),env,binding.id(),binding.version(),
                    System.currentTimeMillis()+900000L));
            task.set(new Request(key,run,binding,prompt));
            return Map.of("editId",key);
        });
        if (task.get() != null) run(a,in,task.get());
        String edit = Db03Authoring.key(receipt,"editId");
        return db.transaction(() -> {
            Row result = approved(a,in,edit,"ready");
            var data = snapshot(a,result);
            return object().put("editId",edit).put("siteId",result.text("site_id"))
                    .put("expiresAt",result.number("expires_ms")).put("title",Fields.string(data,"title"))
                    .put("html",Db03AuthoringSites.frame(Fields.string(data,"html"))).put("sample",true);
        });
    }

    private void run(Db03Actor a,JsonNode in,Request task) {
        boolean saved = false;
        try {
            String html = models.generate(a,"edit-"+task.edit(),"edit",task.binding(),task.prompt(),
                    () -> approved(a,in,task.edit(),"running"));
            if (html == null || html.isBlank() || html.length() > 131072 || html.indexOf(0)>=0
                    || html.stripLeading().startsWith("{") || html.stripLeading().startsWith("[")
                    || html.stripLeading().startsWith("```")) throw Failure.forbidden();
            db.transaction(() -> {
                var candidate = approved(a,in,task.edit(),"running");
                var current = sites.version(a,sites.edit(a,in),candidate.number("base_version"));
                var data = sites.body(a,current).put("html",html);
                String ref = access.putContent(a,"siteedit.candidate",data);
                changed(db.update("siteedit.checkpoint",ref,Db03Access.digest(data),a.tenant(),a.space(),task.edit(),
                        a.actor(),System.currentTimeMillis()));
                runtime.releaseIsolated(a,task.run(),true);
                return null;
            });
            saved = true;
        } finally {
            if (!saved) db.transaction(() -> {
                runtime.releaseIsolated(a,task.run(),false);
                changed(db.update("siteedit.fail",a.tenant(),a.space(),task.edit(),a.actor()));
                return null;
            });
        }
    }
}
