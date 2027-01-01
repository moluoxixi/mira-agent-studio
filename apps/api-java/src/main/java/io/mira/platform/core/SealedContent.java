package io.mira.platform.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Json;

public final class SealedContent {
    private final CoreStore store;
    private final ControlConfig config;

    public SealedContent(BoundStatements db, ControlConfig config) {
        this.store = new CoreStore(db);
        this.config = config;
    }

    public String store(String tenant, String purpose, JsonNode object) {
        if (!object.isObject() || purpose.isBlank()) throw Failure.invalid();
        String id = Database.id();
        byte[] bytes = Json.bytes(object);
        String digest = Secrets.hash(bytes);
        byte[] payload = config.secrets().seal(Secrets.hash("content", tenant, purpose, id), bytes);
        if (store.write(
                        new CoreStore.CorePut(
                                tenant, id, purpose, digest, payload, System.currentTimeMillis()))
                != 1) throw Failure.unavailable();
        return id;
    }

    public ObjectNode load(String tenant, String purpose, String id) {
        var row = store.read(new CoreStore.CoreGet(tenant, purpose, id));
        if (row == null) throw Failure.invisible();
        return config.secrets()
                .open(Secrets.hash("content", tenant, purpose, id), row.payload(), row.digest());
    }
}
