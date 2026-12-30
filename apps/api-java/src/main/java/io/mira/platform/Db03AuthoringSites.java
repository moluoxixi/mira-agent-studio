package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.conflict;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.Set;

/** Only the authenticated frame can make projections. Published HTML never receives a gateway grant. */
final class Db03AuthoringSites {
    private static final String SITES_REVIEW = "sites.review";
    private static final String VERSION_CONTENT = "sites.version";
    private static final String FRAME_TEMPLATE = """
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
        return FRAME_TEMPLATE + raw;
    }

    Object handle(Db03Actor a, String op, JsonNode input) {
        if ("sites.query".equals(op)) return query(a,input);
        if ("sites.list".equals(op) || "sites.read".equals(op)) {
            return db.transaction(
                    () -> {
                        access.require(a, op);
                        if ("sites.list".equals(op)) {
                            shape(input);
                            return list(a);
                        }
                        if (input.has("checkOnly")) shape(input, "siteId", "version", "checkOnly");
                        else shape(input, "siteId", "version");
                        boolean check = input.has("checkOnly") && Fields.bool(input, "checkOnly");
                        var site = site(a, id(input, "siteId"));
                        var page = describe(a, site, live(a, site, positive(input, "version")), true, false);
                        if (check) page.put("htmlDigest", Secrets.hash(page.remove("html").textValue()));
                        return page;
                    });
        }
        // Pin only the decision. A later private draft must never change a prior command's receipt.
        Runnable recheck = () -> {
            if ("sites.saveDraft".equals(op) && input.has("siteId")) {
                if (!access.config().capabilities().contains("siteedit")) throw Failure.forbidden();
                access.require(a,"siteedit.saveDraft");
            }
        };
        ObjectNode receipt =
                (ObjectNode) access.resourceCommand(a, op, op, input, ignored -> recheck.run(), () -> {
                    recheck.run();
                    return stamp(a, change(a, op, input));
                });
        if (SITES_REVIEW.equals(op) || "sites.withdraw".equals(op)) return receipt;
        return db.transaction(
                () -> {
                    access.require(a, op);
                    if (!"sites.preview".equals(op)) return draft(a, receipt);
                    SitesStore.SitesGetView site = site(a, id(receipt, "siteId"));
                    boolean isOwner = owner(a, site);
                    if (!isOwner) reviewer(a, site);
                    long version = site.current_version();
                    if (positive(input, "version") != version) throw conflict();
                    SitesStore.SitesVersionView row = version(a, site, version);
                    return describe(a, site, row, true, isOwner);
                });
    }

    private SitesStore.SitesGetView site(Db03Actor a, String key) {
        return found(db.sites.read(new SitesStore.SitesGet(a.tenant(), a.space(), key)));
    }

    private static boolean owner(Db03Actor a, SitesStore.SitesGetView site) {
        return a.actor().equals(site.author());
    }

    SitesStore.SitesGetView edit(Db03Actor a, JsonNode in) {
        SitesStore.SitesGetView site = site(a, id(in, "siteId"));
        if (!owner(a,site)) throw Failure.invisible();
        revision(in, site.revision());
        if ("pending".equals(site.state())) throw conflict();
        return site;
    }

    private void reviewer(Db03Actor a, SitesStore.SitesGetView site) {
        access.require(a,SITES_REVIEW);
        if (!independent(a, site) || !"pending".equals(site.state())) throw Failure.forbidden();
    }

    private boolean independent(Db03Actor a, SitesStore.SitesGetView site) {
        return !access.person(a.tenant(), a.actor())
                .equals(access.person(a.tenant(), site.author()));
    }

    SitesStore.SitesVersionView version(Db03Actor a, SitesStore.SitesGetView site, long version) {
        SitesStore.SitesVersionView v =
                found(
                        db.sites.read(
                                new SitesStore.SitesVersion(
                                        a.tenant(), a.space(), site.site_id(), version)));
        String author = site.author();
        long now = System.currentTimeMillis();
        AccessStore.AccessCurrentView identity =
                found(db.access.read(new AccessStore.AccessCurrent(a.tenant(), author)));
        AccessStore.AccessSpaceView member =
                found(
                        db.access.read(
                                new AccessStore.AccessSpace(a.tenant(), a.space(), author, now)));
        ReleaseStore.GrantGetView grant =
                found(db.release.read(new ReleaseStore.GrantGet(a.tenant(), v.basis_id())));
        if (!author.equals(v.actor())
                || identity.identity_epoch() != site.identity_epoch()
                || member.membership_epoch() != site.membership_epoch()
                || !"succeeded".equals(v.job_state())
                || !v.attempt_id().equals(v.last_attempt())
                || !"active".equals(grant.state())
                || !"approved".equals(grant.review_state())
                || !"active".equals(grant.release_state())
                || !"active".equals(grant.grant_state())
                || !"active".equals(grant.policy_state())
                || grant.valid_from() > now
                || grant.expires_ms() <= now) throw Failure.invisible();
        if (owner(a, site)) jobs.requireJob(a, v.job_id());
        return v;
    }

    ObjectNode body(Db03Actor a, SitesStore.SitesVersionView v) {
        var data = access.content(a, VERSION_CONTENT, v.content_id());
        if (!Secrets.digest(data).equals(v.digest())) throw Failure.unavailable();
        return data;
    }

    private SitesStore.SitesVersionView live(
            Db03Actor a, SitesStore.SitesGetView site, long number) {
        access.require(a,"sites.read");
        if (site.live_version() == null || number != site.live_version()) throw Failure.invisible();
        SitesStore.SitesVersionView v = version(a, site, number);
        SitesStore.SitesPublicationView p =
                found(
                        db.sites.read(
                                new SitesStore.SitesPublication(
                                        a.tenant(), a.space(), site.site_id(), "active")));
        long at = System.currentTimeMillis();
        if (!v.digest().equals(p.digest())
                || p.version() != number
                || !"active".equals(p.policy_state())
                || !"active".equals(p.grant_state())
                || !"approved".equals(p.review_state())
                || p.valid_from() > at
                || p.expires_ms() <= at) throw Failure.invisible();
        return v;
    }

    ObjectNode describe(
            Db03Actor a,
            SitesStore.SitesGetView site,
            SitesStore.SitesVersionView v,
            boolean html,
            boolean author) {
        var data = body(a,v);
        boolean managed =
                author
                        || "pending".equals(site.state())
                                && v.version() == site.current_version()
                                && access.permissions(a).contains(SITES_REVIEW)
                                && independent(a, site);
        var result =
                object().put("siteId", site.site_id())
                        .put("version", v.version())
                        .put("sku", Fields.string(data, "sku"))
                        .put("title", Fields.string(data, "title"))
                        .put("state", managed ? site.state() : "published");
        if (managed) result.put("revision", site.revision());
        if (author) result.put("jobId", v.job_id());
        if (site.live_version() != null) result.put("liveVersion", site.live_version());
        if (html) result.put("html",frame(Fields.string(data,"html")));
        return result;
    }

    ObjectNode stamp(Db03Actor a,String key) {
        SitesStore.SitesGetView row = site(a, key);
        var receipt =
                object().put("siteId", key)
                        .put("revision", row.revision())
                        .put("version", row.current_version())
                        .put("state", row.state());
        if (row.live_version() != null) receipt.put("liveVersion", row.live_version());
        return receipt;
    }

    ObjectNode draft(Db03Actor a,ObjectNode receipt) {
        SitesStore.SitesGetView site = site(a, id(receipt, "siteId"));
        if (!owner(a,site)) throw Failure.invisible();
        var version = version(a,site,positive(receipt,"version"));
        var data = body(a,version);
        return receipt.deepCopy()
                .put("jobId", version.job_id())
                .put("sku", Fields.string(data, "sku"))
                .put("title", Fields.string(data, "title"));
    }

    private ObjectNode list(Db03Actor a) {
        var result = object();
        var items = result.putArray("items");
        boolean review = access.permissions(a).contains(SITES_REVIEW);
        for (var row :
                db.sites.list(
                        new SitesStore.SitesList(
                                a.tenant(), a.space(), a.actor(), review ? 1 : 0))) {
            try {
                boolean author = owner(a,row);
                boolean mayPreview =
                        author || review && "pending".equals(row.state()) && independent(a, row);
                if (!mayPreview && row.live_version() == null) continue;
                SitesStore.SitesVersionView v =
                        mayPreview
                                ? version(a, row, row.current_version())
                                : live(a, row, row.live_version());
                items.add(describe(a,row,v,false,author));
            } catch (Failure failure) {
                if (failure.isServerError()) throw failure;
            }
        }
        return result;
    }

    static void requireInventorySku(JsonNode data) {
        if (!id(data,"sku").matches("[A-Z0-9][A-Z0-9_-]{1,31}")) throw Failure.invalid();
    }

    String append(
            Db03Actor a,
            SitesStore.SitesGetView site,
            String job,
            ObjectNode data,
            String origin,
            long base) {
        String key = site.site_id();
        JobsStore.JobGetView source = jobs.requireJob(a, job);
        if (!"succeeded".equals(source.state())) throw new Failure(409, "ANSWER_PENDING");
        String attempt = id(jobs.answer(a,job),"attemptId");
        if (!attempt.equals(source.attempt_id())) throw conflict();
        shape(data,"sku","html","title");
        requireInventorySku(data);
        text(data,"html",131072);
        text(data,"title",128);
        changed(
                db.sites.write(
                        new SitesStore.SitesCreateVersion(
                                a.tenant(),
                                a.space(),
                                key,
                                site.current_version() + 1,
                                job,
                                attempt,
                                access.putContent(a, VERSION_CONTENT, data),
                                Secrets.digest(data),
                                origin,
                                base,
                                System.currentTimeMillis())));
        changed(
                db.sites.write(
                        new SitesStore.SitesDraft(
                                a.tenant(), a.space(), key, site.revision(), a.actor())));
        return key;
    }

    private String change(Db03Actor a,String op,JsonNode in) {
        String t = a.tenant();
        String s = a.space();
        if ("sites.saveDraft".equals(op)) {
            DomainInput.write(in,"siteId","jobId","title","sku","html");
            SitesStore.SitesGetView site;
            if (in.has("siteId")) {
                site = edit(a,in);
                version(a, site, site.current_version());
            } else {
                revision(in,0);
                String key = Database.id();
                changed(
                        db.sites.write(
                                new SitesStore.SitesStart(
                                        t,
                                        s,
                                        key,
                                        a.actor(),
                                        a.identityEpoch(),
                                        access.member(a, s))));
                site = site(a,key);
            }
            var data = object().put("title",text(in,"title",128)).put("html",text(in,"html",131072)).put("sku",id(in,"sku"));
            return append(a, site, id(in, "jobId"), data, "draft", site.current_version());
        }
        String key = id(in,"siteId");
        SitesStore.SitesGetView site = site(a, key);
        if ("sites.preview".equals(op)) {
            shape(in,"requestId","siteId","version");
            if (positive(in, "version") != site.current_version()) throw conflict();
            if (!owner(a,site)) reviewer(a,site);
            version(a, site, site.current_version());
            if (owner(a, site))
                changed(
                        db.sites.write(
                                new SitesStore.SitesPreview(
                                        t, s, key, site.current_version(), a.actor())));
            return key;
        }
        revision(in, site.revision());
        if (SITES_REVIEW.equals(op)) {
            shape(in,"requestId","siteId","expectedRevision","approve");
            reviewer(a,site);
            decide(a,site,Fields.bool(in,"approve"));
            return key;
        }
        if (!owner(a,site)) throw Failure.invisible();
        if ("sites.withdraw".equals(op)) {
            shape(in,"requestId","siteId","expectedRevision");
            withdraw(a,site);
            changed(
                    db.sites.write(
                            new SitesStore.SitesWithdraw(t, s, key, site.revision(), a.actor())));
            return key;
        }
        shape(in,"requestId","siteId","version","expectedRevision");
        long number = positive(in,"version");
        if (site.preview_version() == null
                || site.preview_version() != number
                || site.current_version() != number) throw new Failure(409, "PREVIEW_REQUIRED");
        var v = version(a,site,number);
        requireInventorySku(body(a,v));
        var grant = found(db.release.read(new ReleaseStore.GrantGet(t, v.basis_id())));
        String review = Database.id();
        String policy = Database.id();
        String audience = Database.id();
        long now = System.currentTimeMillis();
        changed(db.sites.write(new SitesStore.SitesSubmit(t, s, key, site.revision(), a.actor())));
        changed(
                db.content.write(
                        new ContentStore.ReviewStart(
                                t, review, s, "site", key, v.digest(), a.actor(), now)));
        changed(
                db.content.write(
                        new ContentStore.PolicyStart(t, policy, "site", key, "read", "pending")));
        changed(
                db.content.write(
                        new ContentStore.PolicyGrant(
                                t,
                                audience,
                                policy,
                                "space",
                                s,
                                "pending",
                                now,
                                grant.expires_ms())));
        changed(
                db.sites.write(
                        new SitesStore.SitesRequest(
                                t, s, key, number, review, policy, audience, now)));
        return key;
    }

    private void transition(Db03Actor a, SitesStore.SitesPublicationView publication, String next) {
        String t = a.tenant();
        String prior = publication.state();
        changed(
                db.content.write(
                        new ContentStore.PolicyChange(
                                next,
                                t,
                                publication.policy_id(),
                                publication.policy_rev(),
                                prior)));
        changed(
                db.content.write(
                        new ContentStore.PolicyChangeGrant(
                                next, t, publication.grant_id(), publication.grant_rev(), prior)));
        changed(
                db.sites.write(
                        new SitesStore.SitesDecision(
                                next,
                                "active".equals(next) ? null : System.currentTimeMillis(),
                                t,
                                a.space(),
                                publication.review_id(),
                                prior)));
    }

    private void withdraw(Db03Actor a, SitesStore.SitesGetView site) {
        if (site.live_version() == null) throw conflict();
        transition(
                a,
                found(
                        db.sites.read(
                                new SitesStore.SitesPublication(
                                        a.tenant(), a.space(), site.site_id(), "active"))),
                "withdrawn");
    }

    private void decide(Db03Actor a, SitesStore.SitesGetView site, boolean approve) {
        String t = a.tenant();
        String s = a.space();
        String key = site.site_id();
        SitesStore.SitesPublicationView pending =
                found(db.sites.read(new SitesStore.SitesPublication(t, s, key, "pending")));
        var snapshot = version(a, site, site.current_version());
        if (approve) requireInventorySku(body(a,snapshot));
        if (!snapshot.digest().equals(pending.digest()) || snapshot.version() != pending.version())
            throw conflict();
        changed(
                db.content.write(
                        new ContentStore.ReviewDecide(
                                approve ? "approved" : "rejected",
                                a.actor(),
                                System.currentTimeMillis(),
                                t,
                                s,
                                pending.review_id(),
                                "site",
                                snapshot.digest(),
                                a.actor())));
        if (approve && site.live_version() != null) withdraw(a, site);
        transition(a,pending,approve ? "active" : "rejected");
        changed(
                db.sites.write(
                        new SitesStore.SitesReview(
                                approve ? "published" : "draft",
                                approve ? 1 : 0,
                                t,
                                s,
                                key,
                                site.revision(),
                                a.actor())));
    }

    private Object query(Db03Actor a,JsonNode in) {
        shape(Db03Access.submitted(in), "requestId", "siteId", "version", "fields");
        var fields = DomainInput.ids(in,"fields",2);
        if (fields.isEmpty() || !Set.of("sku","quantity").containsAll(fields)) throw Failure.invalid();
        if (enterprise == null) throw Failure.unavailable();
        String key = id(in,"siteId");
        long version = positive(in,"version");
        Runnable recheck = () -> {
            access.require(a,"sites.query");
            live(a,site(a,key),version);
        };
        ObjectNode receipt = (ObjectNode) access.resourceCommand(a, "sites.query", in, () -> {
            recheck.run();
            return object().put("origin", Database.id());
        });
        String origin = id(receipt, "origin");
        String sku = db.transaction(() -> {
            recheck.run();
            return id(body(a,live(a,site(a,key),version)),"sku");
        });
        var projected = enterprise.siteInventory(a, origin, sku, in.has("lookupOnly"), recheck);
        return db.transaction(() -> {
            recheck.run();
            if (!sku.equals(id(projected, "sku")) || !Fields.isSafeInteger(projected.path("available")))
                throw Failure.malformed();
            var result = object();
            if (fields.contains("sku")) result.put("sku",sku);
            if (fields.contains("quantity")) result.set("quantity",projected.path("available"));
            return result;
        });
    }
}
