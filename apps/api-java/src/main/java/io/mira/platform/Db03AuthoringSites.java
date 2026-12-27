package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.Fields.id;
import static io.mira.platform.Fields.positive;
import static io.mira.platform.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;
import java.util.Map;
import java.util.Set;

/** Only the authenticated frame can make projections. Published HTML never receives a gateway grant. */
final class Db03AuthoringSites {
    private static final String BODY = "sites.version";
    private static final String FRAME = """
            <!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
            """;
    private final Database db;
    private final Db03Access access;
    private final Db03Jobs jobs;
    private final Db03Enterprise enterprise;

    Db03AuthoringSites(Database db, Db03Access access, Db03Jobs jobs, Db03Enterprise enterprise) {
        this.db = db;
        this.access = access;
        this.jobs = jobs;
        this.enterprise = enterprise;
    }

    static String frame(String raw) {
        return FRAME + raw;
    }

    Object handle(Db03Actor a, String op, JsonNode input) {
        if (op.equals("sites.query")) return query(a,input);
        if (op.equals("sites.list") || op.equals("sites.read")) {
            return db.transaction(() -> {
                access.require(a,op);
                if (op.equals("sites.list")) {
                    shape(input);
                    return list(a);
                }
                shape(input,"siteId","version");
                Row site = site(a,id(input,"siteId"));
                return describe(a,site,live(a,site,positive(input,"version")),true,false);
            });
        }
        // Pin only the decision. A later private draft must never change a prior command's receipt.
        Runnable recheck = () -> {
            if (op.equals("sites.saveDraft") && input.has("siteId")) {
                if (!access.config().capabilities().contains("siteedit")) throw Failure.forbidden();
                access.require(a,"siteedit.saveDraft");
            }
        };
        ObjectNode receipt = (ObjectNode) access.command(a,op,op,input,recheck,() -> {
            recheck.run();
            return stamp(a,change(a,op,input));
        });
        if (op.equals("sites.review") || op.equals("sites.withdraw")) return receipt;
        return db.transaction(() -> {
            access.require(a,op);
            if (!op.equals("sites.preview")) return draft(a,receipt);
            Row site = site(a,id(receipt,"siteId"));
            boolean isOwner = owner(a,site);
            if (!isOwner) reviewer(a,site);
            long version = site.number("current_version");
            if (positive(input,"version") != version) throw conflict();
            Row row = version(a,site,version);
            return describe(a,site,row,true,isOwner);
        });
    }

    private Row site(Db03Actor a, String key) {
        return found(db.one("sites.get",a.tenant(),a.space(),key));
    }

    private static boolean owner(Db03Actor a,Row site) {
        return a.actor().equals(site.text("author"));
    }

    Row edit(Db03Actor a,JsonNode in) {
        Row site = site(a,id(in,"siteId"));
        if (!owner(a,site)) throw Failure.invisible();
        revision(in,site.number("revision"));
        if ("pending".equals(site.text("state"))) throw conflict();
        return site;
    }

    private void reviewer(Db03Actor a,Row site) {
        access.require(a,"sites.review");
        if (!independent(a,site) || !"pending".equals(site.text("state"))) throw Failure.forbidden();
    }

    private boolean independent(Db03Actor a,Row site) {
        return !access.person(a.tenant(),a.actor()).equals(access.person(a.tenant(),site.text("author")));
    }

    Row version(Db03Actor a,Row site,long version) {
        Row v = found(db.one("sites.version",a.tenant(),a.space(),site.text("site_id"),version));
        String author = site.text("author");
        long now = System.currentTimeMillis();
        Row identity = found(db.one("access.current",a.tenant(),author));
        Row member = found(db.one("access.space",a.tenant(),a.space(),author,now));
        Row grant = found(db.one("grant.get",a.tenant(),v.text("basis_id")));
        if (!author.equals(v.text("actor")) || identity.number("identity_epoch") != site.number("identity_epoch")
                || member.number("membership_epoch") != site.number("membership_epoch")
                || !"succeeded".equals(v.text("job_state")) || !v.text("attempt_id").equals(v.text("last_attempt"))
                || !"active".equals(grant.text("state")) || !"approved".equals(grant.text("review_state"))
                || !"active".equals(grant.text("release_state")) || !"active".equals(grant.text("grant_state"))
                || !"active".equals(grant.text("policy_state")) || grant.number("valid_from") > now
                || grant.number("expires_ms") <= now) throw Failure.invisible();
        if (owner(a,site)) jobs.requireJob(a,v.text("job_id"));
        return v;
    }

    ObjectNode body(Db03Actor a,Row v) {
        var data = access.content(a,BODY,v.text("content_id"));
        if (!Db03Access.digest(data).equals(v.text("digest"))) throw Failure.unavailable();
        return data;
    }

    private Row live(Db03Actor a,Row site,long number) {
        access.require(a,"sites.read");
        if (site.fields().get("live_version") == null || number != site.number("live_version")) throw Failure.invisible();
        Row v = version(a,site,number);
        Row p = found(db.one("sites.publication",a.tenant(),a.space(),site.text("site_id"),"active"));
        long at = System.currentTimeMillis();
        if (!v.text("digest").equals(p.text("digest")) || p.number("version") != number
                || !"active".equals(p.text("policy_state")) || !"active".equals(p.text("grant_state"))
                || !"approved".equals(p.text("review_state")) || p.number("valid_from") > at
                || p.number("expires_ms") <= at) throw Failure.invisible();
        return v;
    }

    ObjectNode describe(Db03Actor a,Row site,Row v,boolean html,boolean author) {
        var data = body(a,v);
        boolean managed = author || "pending".equals(site.text("state"))
                && v.number("version") == site.number("current_version")
                && access.permissions(a).contains("sites.review") && independent(a,site);
        var result = object().put("siteId",site.text("site_id")).put("version",v.number("version"))
                .put("sku",Fields.string(data,"sku")).put("title",Fields.string(data,"title"))
                .put("state",managed ? site.text("state") : "published");
        if (managed) result.put("revision",site.number("revision"));
        if (author) result.put("jobId",v.text("job_id"));
        if (site.fields().get("live_version") != null) result.put("liveVersion",site.number("live_version"));
        if (html) result.put("html",frame(Fields.string(data,"html")));
        return result;
    }

    ObjectNode stamp(Db03Actor a,String key) {
        Row row = site(a,key);
        var receipt = object().put("siteId",key).put("revision",row.number("revision"))
                .put("version",row.number("current_version")).put("state",row.text("state"));
        if (row.fields().get("live_version") != null) receipt.put("liveVersion",row.number("live_version"));
        return receipt;
    }

    ObjectNode draft(Db03Actor a,ObjectNode receipt) {
        Row site = site(a,id(receipt,"siteId"));
        if (!owner(a,site)) throw Failure.invisible();
        var version = version(a,site,positive(receipt,"version"));
        var data = body(a,version);
        return receipt.deepCopy().put("jobId",version.text("job_id"))
                .put("sku",Fields.string(data,"sku")).put("title",Fields.string(data,"title"));
    }

    private ObjectNode list(Db03Actor a) {
        var result = object();
        var items = result.putArray("items");
        boolean review = access.permissions(a).contains("sites.review");
        for (var row : db.all("sites.list",a.tenant(),a.space(),a.actor(),review ? 1 : 0)) {
            try {
                boolean author = owner(a,row);
                boolean mayPreview = author || review && "pending".equals(row.text("state")) && independent(a,row);
                if (!mayPreview && row.fields().get("live_version") == null) continue;
                Row v = mayPreview ? version(a,row,row.number("current_version")) : live(a,row,row.number("live_version"));
                items.add(describe(a,row,v,false,author));
            } catch (Failure failure) {
                if (failure.status >= 500) throw failure;
            }
        }
        return result;
    }

    static void requireInventorySku(JsonNode data) {
        if (!id(data,"sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")) throw Failure.invalid();
    }

    String append(Db03Actor a,Row site,String job,ObjectNode data,String origin,long base) {
        String key = site.text("site_id");
        Row source = jobs.requireJob(a,job);
        if (!"succeeded".equals(source.text("state"))) throw new Failure(409,"ANSWER_PENDING");
        String attempt = id(jobs.answer(a,job),"attemptId");
        if (!attempt.equals(source.text("attempt_id"))) throw conflict();
        shape(data,"sku","html","title");
        requireInventorySku(data);
        text(data,"html",131072);
        text(data,"title",128);
        changed(db.update("sites.createVersion",a.tenant(),a.space(),key,site.number("current_version")+1,
                job,attempt,access.putContent(a,BODY,data),Db03Access.digest(data),origin,base,System.currentTimeMillis()));
        changed(db.update("sites.draft",a.tenant(),a.space(),key,site.number("revision"),a.actor()));
        return key;
    }

    private String change(Db03Actor a,String op,JsonNode in) {
        String t = a.tenant(), s = a.space();
        if (op.equals("sites.saveDraft")) {
            DomainInput.write(in,"siteId","jobId","title","sku","html");
            Row site;
            if (in.has("siteId")) {
                site = edit(a,in);
                version(a,site,site.number("current_version"));
            } else {
                revision(in,0);
                String key = Database.id();
                changed(db.update("sites.start",t,s,key,a.actor(),a.identityEpoch(),access.member(a,s)));
                site = site(a,key);
            }
            var data = object().put("title",text(in,"title",128)).put("html",text(in,"html",131072)).put("sku",id(in,"sku"));
            return append(a,site,id(in,"jobId"),data,"draft",site.number("current_version"));
        }
        String key = id(in,"siteId");
        Row site = site(a,key);
        if (op.equals("sites.preview")) {
            shape(in,"requestId","siteId","version");
            if (positive(in,"version") != site.number("current_version")) throw conflict();
            if (!owner(a,site)) reviewer(a,site);
            version(a,site,site.number("current_version"));
            if (owner(a,site)) changed(db.update("sites.preview",t,s,key,site.number("current_version"),a.actor()));
            return key;
        }
        revision(in,site.number("revision"));
        if (op.equals("sites.review")) {
            shape(in,"requestId","siteId","expectedRevision","approve");
            reviewer(a,site);
            decide(a,site,Fields.bool(in,"approve"));
            return key;
        }
        if (!owner(a,site)) throw Failure.invisible();
        if (op.equals("sites.withdraw")) {
            shape(in,"requestId","siteId","expectedRevision");
            withdraw(a,site);
            changed(db.update("sites.withdraw",t,s,key,site.number("revision"),a.actor()));
            return key;
        }
        shape(in,"requestId","siteId","version","expectedRevision");
        long number = positive(in,"version");
        if (site.fields().get("preview_version") == null || site.number("preview_version") != number
                || site.number("current_version") != number) throw new Failure(409,"PREVIEW_REQUIRED");
        var v = version(a,site,number);
        requireInventorySku(body(a,v));
        var grant = found(db.one("grant.get",t,v.text("basis_id")));
        String review = Database.id(), policy = Database.id(), audience = Database.id();
        long now = System.currentTimeMillis();
        changed(db.update("sites.submit",t,s,key,site.number("revision"),a.actor()));
        changed(db.update("review.start",t,review,s,"site",key,v.text("digest"),a.actor(),now));
        changed(db.update("policy.start",t,policy,"site",key,"read","pending"));
        changed(db.update("policy.grant",t,audience,policy,"space",s,"pending",now,grant.number("expires_ms")));
        changed(db.update("sites.request",t,s,key,number,review,policy,audience,now));
        return key;
    }

    private void transition(Db03Actor a,Row publication,String next) {
        String t = a.tenant(), prior = publication.text("state");
        changed(db.update("policy.change",next,t,publication.text("policy_id"),publication.number("policy_rev"),prior));
        changed(db.update("policy.changeGrant",next,t,publication.text("grant_id"),publication.number("grant_rev"),prior));
        changed(db.update("sites.decision",next,next.equals("active") ? null : System.currentTimeMillis(),
                t,a.space(),publication.text("review_id"),prior));
    }

    private void withdraw(Db03Actor a,Row site) {
        if (site.fields().get("live_version") == null) throw conflict();
        transition(a,found(db.one("sites.publication",a.tenant(),a.space(),site.text("site_id"),"active")),"withdrawn");
    }

    private void decide(Db03Actor a,Row site,boolean approve) {
        String t = a.tenant(), s = a.space(), key = site.text("site_id");
        Row pending = found(db.one("sites.publication",t,s,key,"pending"));
        var snapshot = version(a,site,site.number("current_version"));
        if (approve) requireInventorySku(body(a,snapshot));
        if (!snapshot.text("digest").equals(pending.text("digest"))
                || snapshot.number("version") != pending.number("version")) throw conflict();
        changed(db.update("review.decide",approve ? "approved" : "rejected",a.actor(),System.currentTimeMillis(),t,s,
                pending.text("review_id"),"site",snapshot.text("digest"),a.actor()));
        if (approve && site.fields().get("live_version") != null) withdraw(a,site);
        transition(a,pending,approve ? "active" : "rejected");
        changed(db.update("sites.review",approve ? "published" : "draft",approve ? 1 : 0,
                t,s,key,site.number("revision"),a.actor()));
    }

    private Object query(Db03Actor a,JsonNode in) {
        shape(in,"requestId","siteId","version","fields");
        var fields = DomainInput.ids(in,"fields",2);
        if (fields.isEmpty() || !Set.of("sku","quantity").containsAll(fields)) throw Failure.invalid();
        if (enterprise == null) throw Failure.unavailable();
        String key = id(in,"siteId");
        long version = positive(in,"version");
        Runnable recheck = () -> {
            access.require(a,"sites.query");
            live(a,site(a,key),version);
        };
        var receipt = access.command(a,"sites.query",in,() -> {
            recheck.run();
            return Map.of("origin",Database.id());
        });
        String sku = db.transaction(() -> {
            recheck.run();
            return id(body(a,live(a,site(a,key),version)),"sku");
        });
        var projected = enterprise.siteInventory(a,Db03Authoring.key(receipt,"origin"),sku,recheck);
        return db.transaction(() -> {
            recheck.run();
            if (!sku.equals(id(projected,"sku")) || !projected.path("available").isIntegralNumber()) throw Failure.malformed();
            var result = object();
            if (fields.contains("sku")) result.put("sku",sku);
            if (fields.contains("quantity")) result.set("quantity",projected.path("available"));
            return result;
        });
    }
}
