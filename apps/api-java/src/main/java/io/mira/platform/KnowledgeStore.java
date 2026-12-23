package io.mira.platform;

import static io.mira.platform.Database.BACKEND;
import static io.mira.platform.Database.id;

import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.Database.Row;
import io.mira.platform.Deployment.Actor;
import io.mira.platform.Deployment.Source;
import io.mira.platform.knowledge.Hit;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

final class KnowledgeStore {
    record Binding(
            String id,
            String provider,
            String mode,
            String origin,
            String sourceId,
            String receiver,
            String requestId,
            String requestHash,
            String initialSource,
            String state,
            long revision,
            long connRevision,
            String proof,
            String connectionState,
            String backend,
            List<String> scopes,
            String ownerTeam) {
        boolean matches(Source source) {
            return provider.equals(source.provider())
                    && mode.equals(source.mode())
                    && origin.equals(source.originHash())
                    && scopes.equals(source.scopeHashes());
        }
    }

    record Citation(
            String citationId,
            String documentId,
            String chunkId,
            String title,
            String text,
            double score) {
        Citation(Hit value) {
            this(
                    id(),
                    value.documentId(),
                    value.chunkId(),
                    value.title(),
                    value.text(),
                    value.score());
        }
    }

    private final Deployment deployment;
    private final Database db;

    KnowledgeStore(Deployment deployment, Database db) {
        this.deployment = deployment;
        this.db = db;
    }

    Binding current(String tenant) {
        if (db.one("retiredLibrary", tenant, tenant) != null) throw Failure.unavailable();
        Row row = db.one("current", tenant);
        if (row == null) return null;
        List<String> scopes =
                db.all("scopes", tenant).stream().map(r -> r.text("scope_hash")).toList();
        return new Binding(
                row.text("binding_id"),
                row.text("product"),
                row.text("mode"),
                row.text("origin_hash"),
                row.text("source_id"),
                row.text("receiver_key"),
                row.text("request_id"),
                row.text("request_hash"),
                row.text("initial_source_id"),
                row.text("state"),
                row.number("rev"),
                row.number("conn_rev"),
                row.text("proof_ref"),
                row.text("connection_state"),
                row.text("backend"),
                scopes,
                row.text("owner_team"));
    }

    boolean enabled(String provider) {
        return db.enabled(provider);
    }

    boolean claimedByOther(Source source) {
        return db.one("credentialOwner", source.tenant(), deployment.secrets.credentialTag(source))
                != null;
    }

    void checkAvailable(Source source) {
        if (db.one("occupied", source.originHash()) != null
                || source.scopeHashes().stream()
                        .anyMatch(scope -> db.one("scopeOccupied", scope) != null))
            throw new Failure(409, "SCOPE_CONFLICT");
    }

    Binding bind(Actor actor, Source source, String requestId, String requestHash) {
        String id = id(), tenant = actor.tenant();
        long now = System.currentTimeMillis();
        checkAvailable(source);
        db.update(
                "bind",
                tenant,
                id,
                requestId,
                requestHash,
                source.provider(),
                source.mode(),
                actor.team(),
                source.originHash(),
                source.proof(),
                now);
        for (String scope : source.scopeHashes())
            db.update("scope", tenant, scope, id, source.proof(), now);
        db.update("connection", tenant, id, source.originHash(), now, now);
        connection(source, id, 1, now);
        db.update(
                "access",
                tenant,
                id,
                id,
                BACKEND,
                source.provider(),
                source.mode(),
                source.proof(),
                now,
                now);
        return current(tenant);
    }

    void disable(String tenant, long revision) {
        if (db.update("disable", System.currentTimeMillis(), tenant, revision) != 1)
            throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    void repair(Source source, Binding binding) {
        long now = System.currentTimeMillis();
        connection(source, binding.id(), binding.connRevision() + 1, now);
        if (db.update("repair", source.proof(), now, source.tenant(), binding.revision()) != 1)
            throw new Failure(409, "RECONFIRM_REQUIRED");
    }

    void connection(Source source, String id, long revision, long now) {
        String settings = id();
        db.update(
                "settings",
                source.tenant(),
                settings,
                source.receiverKey(),
                source.receiver().getBytes(StandardCharsets.UTF_8).length,
                "config:" + source.id(),
                now,
                now);
        db.update(
                "connectionVersion",
                source.tenant(),
                id,
                revision,
                source.id(),
                source.tokenEnv() + deployment.secrets.credentialTag(source),
                settings,
                source.receiverKey(),
                source.proof(),
                now);
    }

    boolean readDenied(Actor actor, Binding binding) {
        String id = Secrets.hash(actor.tenant(), actor.team(), actor.actor(), binding.id());
        return db.one("readDenied", actor.tenant(), actor.team(), id, System.currentTimeMillis()) != null;
    }

    String grant(Actor actor, Binding binding, boolean create) {
        String tenant = actor.tenant(), team = actor.team(), user = actor.actor();
        String grantId = Secrets.hash(tenant, team, user, binding.id());
        long now = System.currentTimeMillis();
        if (create)
            db.update(
                    "grantRead",
                    tenant,
                    team,
                    grantId,
                    binding.id(),
                    user,
                    binding.proof(),
                    now,
                    now);
        Row record = db.one("allowed", tenant, team, user, now);
        if (record == null || !grantId.equals(record.text("grant_id")))
            throw create ? Failure.forbidden() : Failure.invisible();
        return grantId;
    }

    void usage(Actor actor, Binding binding, String retrieval, String result, String runId) {
        long now = System.currentTimeMillis();
        db.update(
                "use",
                actor.tenant(),
                actor.team(),
                retrieval,
                binding.id(),
                binding.revision(),
                actor.actor(),
                binding.id(),
                binding.connRevision(),
                BACKEND,
                binding.provider(),
                "query",
                result,
                binding.proof(),
                now,
                now,
                runId);
    }

    List<Citation> capture(Actor actor, String retrieval, String grant, List<Hit> hits) {
        var result = new ArrayList<Citation>();
        long now = System.currentTimeMillis();
        for (Hit hit : hits) {
            Citation citation = new Citation(hit);
            String citationId = citation.citationId();
            byte[] bytes = Json.bytes(citation);
            byte[] blob = deployment.secrets.seal(actor.aad(citationId), bytes);
            db.update(
                    "excerpt",
                    actor.tenant(),
                    actor.team(),
                    citationId,
                    Secrets.hash(bytes),
                    bytes.length,
                    deployment.keyName,
                    blob,
                    now,
                    now);
            db.update(
                    "cite",
                    actor.tenant(),
                    actor.team(),
                    retrieval,
                    result.size() + 1,
                    Secrets.hash(hit.documentId(), hit.chunkId()),
                    citationId,
                    grant,
                    now);
            result.add(citation);
        }
        return result;
    }

    ObjectNode read(Actor actor, String citationId, String grant) {
        Row row =
                db.one("citation", actor.tenant(), actor.team(), actor.actor(), citationId, grant);
        if (row == null) throw Failure.invisible();
        ObjectNode result =
                deployment.secrets.open(
                        actor.aad(citationId), row.bytes("cipher_body"), row.text("digest"));
        if (!citationId.equals(result.path("citationId").textValue())) throw Failure.unavailable();
        return result;
    }
}
