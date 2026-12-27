-- name: installation
SELECT installation_id, backend, format_no, dialect, verifier_ref, state, writer_epoch, recovery_point, capabilities, baseline, installed_ms FROM m_installation;
-- name: core.install
INSERT INTO m_installation(installation_id, backend, format_no, dialect, verifier_ref, state, writer_epoch, recovery_point, capabilities, baseline, installed_ms) VALUES (?, 'java', 3, 'sqlite', ?, 'serving', 1, 0, ?, ?, ?);
-- name: core.installHono
INSERT INTO m_installation(installation_id, backend, format_no, dialect, verifier_ref, state, writer_epoch, recovery_point, capabilities, baseline, installed_ms) VALUES (?, 'hono', 3, 'sqlite', ?, 'serving', 1, 0, ?, ?, ?);
-- name: core.reopen
UPDATE m_installation SET writer_epoch = (writer_epoch + 1), baseline = ?, capabilities = ? WHERE ((installation_id = ?) AND (writer_epoch = ?) AND (state = 'serving'));
-- name: core.tenant
INSERT INTO m_tenant(tenant_id) VALUES (?) ON CONFLICT DO NOTHING;
-- name: core.put
INSERT INTO m_tenant_content(tenant_id, content_id, purpose, digest, payload, created_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: core.get
SELECT payload, digest FROM m_tenant_content WHERE ((tenant_id = ?) AND (purpose = ?) AND (content_id = ?));
