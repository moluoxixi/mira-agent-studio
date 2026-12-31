// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform.core;

import io.mira.platform.core.BoundStatements;

final class CoreStore {
    private final BoundStatements db;
    CoreStore(BoundStatements db) { this.db = db; }
    record InstallationView(String installation_id, String backend, long format_no, String dialect, String verifier_ref, String state, long writer_epoch, long recovery_point, String capabilities, String baseline, long installed_ms) {}
    private static InstallationView decodeInstallationView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new InstallationView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.text(6), r.integer(7), r.integer(8), r.text(9), r.text(10), r.integer(11));
    }
    record Installation() {}
    InstallationView read(Installation q) {
        return db.readBound("installation", "", CoreStore::decodeInstallationView);
    }
    record CoreInstall(String installationId, String verifierRef, String capabilities, String baseline, long installedMs) {}
    int write(CoreInstall q) {
        return db.writeBound("core.install", "installation text text text int", q.installationId(), q.verifierRef(), q.capabilities(), q.baseline(), q.installedMs());
    }
    record CoreInstallHono(String installationId, String verifierRef, String capabilities, String baseline, long installedMs) {}
    int write(CoreInstallHono q) {
        return db.writeBound("core.installHono", "installation text text text int", q.installationId(), q.verifierRef(), q.capabilities(), q.baseline(), q.installedMs());
    }
    record CoreReopen(String baseline, String capabilities, String installationId, long writerEpoch) {}
    int write(CoreReopen q) {
        return db.writeBound("core.reopen", "text text installation int", q.baseline(), q.capabilities(), q.installationId(), q.writerEpoch());
    }
    record CoreTenant(String tenantId) {}
    int write(CoreTenant q) {
        return db.writeBound("core.tenant", "tenant", q.tenantId());
    }
    record CorePut(String tenantId, String contentId, String purpose, String digest, byte[] payload, long createdMs) {}
    int write(CorePut q) {
        return db.writeBound("core.put", "tenant text text text blob int", q.tenantId(), q.contentId(), q.purpose(), q.digest(), q.payload(), q.createdMs());
    }
    record CoreGetView(byte[] payload, String digest) {}
    private static CoreGetView decodeCoreGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new CoreGetView(r.bytes(1), r.text(2));
    }
    record CoreGet(String tenantId, String purpose, String contentId) {}
    CoreGetView read(CoreGet q) {
        return db.readBound("core.get", "tenant text text", CoreStore::decodeCoreGetView, q.tenantId(), q.purpose(), q.contentId());
    }
}
