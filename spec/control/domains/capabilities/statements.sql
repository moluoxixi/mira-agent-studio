-- name: capability.get
SELECT tenant_id, capability_id, source_installation, source_epoch, source_space, kind, resource_id, version, scope_id, target_space, reference_id, reference_version, delivery_mode, title, digest, state, revision, changed_ms FROM m_capability WHERE ((tenant_id = ?) AND (capability_id = ?));
-- name: capability.batch
SELECT tenant_id, capability_id, source_installation, source_epoch, source_space, kind, resource_id, version, scope_id, target_space, reference_id, reference_version, delivery_mode, title, digest, state, revision, changed_ms FROM m_capability WHERE ((tenant_id = ?) AND (capability_id IN (SELECT value FROM json_each(?)))) LIMIT 100;
-- name: capability.put
INSERT INTO m_capability(tenant_id, capability_id, source_installation, source_epoch, source_space, kind, resource_id, version, scope_id, target_space, reference_id, reference_version, delivery_mode, title, digest, state, revision, changed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, capability_id) DO UPDATE SET state = ?, revision = ?, changed_ms = ?, reference_id = ?, reference_version = ? WHERE ((source_installation = ?) AND (source_epoch = ?) AND (source_space = ?) AND (kind = ?) AND (resource_id = ?) AND (version = ?) AND (scope_id = ?) AND (target_space = ?) AND (delivery_mode = ?) AND (title = ?) AND (digest = ?) AND (state = 'active') AND ((revision + 1) = ?));
-- name: capability.append
INSERT INTO m_capability_event(tenant_id, source_installation, source_epoch, source_space, event_id, capability_id, revision, kind, state, occurred_ms, digest, sequence) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (COALESCE((SELECT MAX(sequence) FROM m_capability_event WHERE ((tenant_id = ?) AND (source_installation = ?) AND (source_epoch = ?) AND (source_space = ?))), 0) + 1) FROM m_capability WHERE ((tenant_id = ?) AND (source_installation = ?) AND (source_epoch = ?) AND (source_space = ?) AND (capability_id = ?) AND (revision = ?) AND (kind = ?) AND (state = ?));
-- name: capability.head
SELECT source_epoch, sequence FROM m_capability_delivery WHERE ((tenant_id = ?) AND (source_installation = ?) AND (source_space = ?)) ORDER BY sequence DESC LIMIT 1;
-- name: capability.receipt
SELECT source_epoch, sequence, event_id, digest FROM m_capability_delivery WHERE ((tenant_id = ?) AND (source_installation = ?) AND (source_space = ?) AND (sequence = ?));
-- name: capability.receive
INSERT INTO m_capability_delivery(tenant_id, source_installation, source_space, source_epoch, sequence, event_id, digest) VALUES (?, ?, ?, ?, ?, ?, ?);
-- name: capability.scopes
SELECT tenant_id, capability_id, source_installation, source_epoch, source_space, kind, resource_id, version, scope_id, target_space, reference_id, reference_version, delivery_mode, title, digest, state, revision, changed_ms FROM m_capability WHERE ((tenant_id = ?) AND (resource_id = ?) AND (version = ?) AND (source_installation = ?) AND (source_space = ?) AND (kind = ?) AND (state = 'active') AND (capability_id > ?)) ORDER BY capability_id LIMIT 100;
