package io.mira.platform.authoring;

import static io.mira.platform.protocol.DomainInput.changed;
import static io.mira.platform.protocol.DomainInput.conflict;
import static io.mira.platform.protocol.DomainInput.found;
import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.DomainInput.revision;
import static io.mira.platform.protocol.DomainInput.text;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.access.Access;
import io.mira.platform.content.Publication;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.jobs.Jobs;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.release.Deployments;

import java.util.Set;

/** Only the authenticated frame can make projections. Published HTML never receives a gateway grant. */
final class AuthoringSites {
    private final Deployments deployments;
    private final Publication publication;
    private final SitesStore sitesStore;
    private static final String SITES_REVIEW = "sites.review";
    private static final String VERSION_CONTENT = "sites.version";
    private static final String FRAME_TEMPLATE = """
            <!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
            """;
    private final Database db;
    private final Access access;
    private final Jobs jobs;
    private final Enterprise enterprise;

    AuthoringSites(
            Database db,
            Access access,
            Jobs jobs,
            Enterprise enterprise,
            Publication publication,
            Deployments deployments) {
        this.deployments = deployments;
        this.publication = publication;
        this.db = db;
        this.sitesStore = new SitesStore(this.db);
        this.access = access;
        this.jobs = jobs;
        this.enterprise = enterprise;
    }

    static String frame(String raw) {
        return FRAME_TEMPLATE + raw;
    }

    Object handle(Actor a, String op, JsonNode input) {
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

    private SitesStore.SitesGetView site(Actor a, String key) {
        return found(sitesStore.read(new SitesStore.SitesGet(a.tenant(), a.space(), key)));
    }

    private static boolean owner(Actor a, SitesStore.SitesGetView site) {
        return a.actor().equals(site.author());
    }

    SitesStore.SitesGetView edit(Actor a, JsonNode in) {
        SitesStore.SitesGetView site = site(a, id(in, "siteId"));
        if (!owner(a,site)) throw Failure.invisible();
        revision(in, site.revision());
        if ("pending".equals(site.state())) throw conflict();
        return site;
    }

    private void reviewer(Actor a, SitesStore.SitesGetView site) {
        access.require(a,SITES_REVIEW);
        if (!independent(a, site) || !"pending".equals(site.state())) throw Failure.forbidden();
    }

    private boolean independent(Actor a, SitesStore.SitesGetView site) {
        return !access.person(a.tenant(), a.actor())
                .equals(access.person(a.tenant(), site.author()));
    }

    SitesStore.SitesVersionView version(Actor a, SitesStore.SitesGetView site, long version) {
        SitesStore.SitesVersionView v =
                found(
                        sitesStore.read(
                                new SitesStore.SitesVersion(
                                        a.tenant(), a.space(), site.site_id(), version)));
        String author = site.author();
        long now = System.currentTimeMillis();
        Projections.AccessCurrentView identity = found(access.currentMember(a.tenant(), author));
        Projections.AccessSpaceView member =
                found(access.membershipAt(a.tenant(), a.space(), author, now));
        Projections.GrantGetView grant = found(deployments.grant(a.tenant(), v.basis_id()));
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

    ObjectNode body(Actor a, SitesStore.SitesVersionView v) {
        var data = access.content(a, VERSION_CONTENT, v.content_id());
        if (!Secrets.digest(data).equals(v.digest())) throw Failure.unavailable();
        return data;
    }

    private SitesStore.SitesVersionView live(
            Actor a, SitesStore.SitesGetView site, long number) {
        access.require(a,"sites.read");
        if (site.live_version() == null || number != site.live_version()) throw Failure.invisible();
        SitesStore.SitesVersionView v = version(a, site, number);
        SitesStore.SitesPublicationView p =
                found(
                        sitesStore.read(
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
            Actor a,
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

    ObjectNode stamp(Actor a,String key) {
        SitesStore.SitesGetView row = site(a, key);
        var receipt =
                object().put("siteId", key)
                        .put("revision", row.revision())
                        .put("version", row.current_version())
                        .put("state", row.state());
        if (row.live_version() != null) receipt.put("liveVersion", row.live_version());
        return receipt;
    }

    ObjectNode draft(Actor a,ObjectNode receipt) {
        SitesStore.SitesGetView site = site(a, id(receipt, "siteId"));
        if (!owner(a,site)) throw Failure.invisible();
        var version = version(a,site,positive(receipt,"version"));
        var data = body(a,version);
        return receipt.deepCopy()
                .put("jobId", version.job_id())
                .put("sku", Fields.string(data, "sku"))
                .put("title", Fields.string(data, "title"));
    }

    private ObjectNode list(Actor a) {
        var result = object();
        var items = result.putArray("items");
        boolean review = access.permissions(a).contains(SITES_REVIEW);
        for (var row :
                sitesStore.list(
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
            Actor a,
            SitesStore.SitesGetView site,
            String job,
            ObjectNode data,
            String origin,
            long base) {
        String key = site.site_id();
        Projections.JobGetView source = jobs.requireJob(a, job);
        if (!"succeeded".equals(source.state())) throw new Failure(409, "ANSWER_PENDING");
        String attempt = id(jobs.answer(a,job),"attemptId");
        if (!attempt.equals(source.attempt_id())) throw conflict();
        shape(data,"sku","html","title");
        requireInventorySku(data);
        text(data,"html",131072);
        text(data,"title",128);
        changed(
                sitesStore.write(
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
                sitesStore.write(
                        new SitesStore.SitesDraft(
                                a.tenant(), a.space(), key, site.revision(), a.actor())));
        return key;
    }

    private String change(Actor a,String op,JsonNode in) {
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
                        sitesStore.write(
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
                        sitesStore.write(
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
                    sitesStore.write(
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
        var grant = found(deployments.grant(t, v.basis_id()));
        String review = Database.id();
        String policy = Database.id();
        String audience = Database.id();
        long now = System.currentTimeMillis();
        changed(
                sitesStore.write(
                        new SitesStore.SitesSubmit(t, s, key, site.revision(), a.actor())));
        publication.submit(a, review, "site", key, v.digest(), now);
        publication.propose(
                a, policy, audience, "site", key, "read", "space", s, now, grant.expires_ms());
        changed(
                sitesStore.write(
                        new SitesStore.SitesRequest(
                                t, s, key, number, review, policy, audience, now)));
        return key;
    }

    private void transition(Actor a, SitesStore.SitesPublicationView publication, String next) {
        String t = a.tenant();
        String prior = publication.state();
        this.publication.transition(
                a,
                publication.policy_id(),
                publication.policy_rev(),
                publication.grant_id(),
                publication.grant_rev(),
                prior,
                next);
        changed(
                sitesStore.write(
                        new SitesStore.SitesDecision(
                                next,
                                "active".equals(next) ? null : System.currentTimeMillis(),
                                t,
                                a.space(),
                                publication.review_id(),
                                prior)));
    }

    private void withdraw(Actor a, SitesStore.SitesGetView site) {
        if (site.live_version() == null) throw conflict();
        transition(
                a,
                found(
                        sitesStore.read(
                                new SitesStore.SitesPublication(
                                        a.tenant(), a.space(), site.site_id(), "active"))),
                "withdrawn");
    }

    private void decide(Actor a, SitesStore.SitesGetView site, boolean approve) {
        String t = a.tenant();
        String s = a.space();
        String key = site.site_id();
        SitesStore.SitesPublicationView pending =
                found(sitesStore.read(new SitesStore.SitesPublication(t, s, key, "pending")));
        var snapshot = version(a, site, site.current_version());
        if (approve) requireInventorySku(body(a,snapshot));
        if (!snapshot.digest().equals(pending.digest()) || snapshot.version() != pending.version())
            throw conflict();
        publication.decide(
                a,
                pending.review_id(),
                "site",
                snapshot.digest(),
                approve ? "approved" : "rejected",
                System.currentTimeMillis());
        if (approve && site.live_version() != null) withdraw(a, site);
        transition(a,pending,approve ? "active" : "rejected");
        changed(
                sitesStore.write(
                        new SitesStore.SitesReview(
                                approve ? "published" : "draft",
                                approve ? 1 : 0,
                                t,
                                s,
                                key,
                                site.revision(),
                                a.actor())));
    }

    private Object query(Actor a,JsonNode in) {
        shape(Access.submitted(in), "requestId", "siteId", "version", "fields");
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
