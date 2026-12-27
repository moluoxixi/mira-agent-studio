-- name: enterprise.original
SELECT tenant_id, call_id, installation_ref, space_id, member_id, identity_epoch, membership_epoch, job_id, site_request_id, step_id, ordinal, tool, action, input_digest, input_ref, state, revision, intent_ref, intent_expires_ms, intent_revision, interaction_id, interaction_round, interaction_revision, operation_id, operation_revision, operation_status, receipt_ref, updated_ms FROM m_enterprise_call WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (job_id = ?) AND (step_id = ?) AND (ordinal = ?));
-- name: enterprise.prepare
INSERT INTO m_enterprise_call(tenant_id, call_id, installation_ref, space_id, member_id, identity_epoch, membership_epoch, job_id, step_id, ordinal, tool, action, input_digest, input_ref, state, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: enterprise.site
SELECT tenant_id, call_id, installation_ref, space_id, member_id, identity_epoch, membership_epoch, job_id, site_request_id, step_id, ordinal, tool, action, input_digest, input_ref, state, revision, intent_ref, intent_expires_ms, intent_revision, interaction_id, interaction_round, interaction_revision, operation_id, operation_revision, operation_status, receipt_ref, updated_ms FROM m_enterprise_call WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (space_id = ?) AND (member_id = ?) AND (site_request_id = ?));
-- name: enterprise.prepareSite
INSERT INTO m_enterprise_call(tenant_id, call_id, installation_ref, space_id, member_id, identity_epoch, membership_epoch, site_request_id, step_id, ordinal, tool, action, input_digest, input_ref, state, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inventory', 1, 'stock_availability', 'stock.read', ?, ?, 'ready', ?);
-- name: enterprise.call
SELECT tenant_id, call_id, installation_ref, space_id, member_id, identity_epoch, membership_epoch, job_id, site_request_id, step_id, ordinal, tool, action, input_digest, input_ref, state, revision, intent_ref, intent_expires_ms, intent_revision, interaction_id, interaction_round, interaction_revision, operation_id, operation_revision, operation_status, receipt_ref, updated_ms FROM m_enterprise_call WHERE ((tenant_id = ?) AND (call_id = ?));
-- name: enterprise.intent
INSERT INTO m_action_confirmation(tenant_id, call_id, call_revision, confirmation_id, member_id, input_digest, decision, confirmed_ms, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: enterprise.confirm
UPDATE m_enterprise_call SET state = ?, intent_ref = ?, intent_expires_ms = ?, revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (call_id = ?) AND (revision = ?) AND (state = 'confirmation'));
-- name: enterprise.send
UPDATE m_enterprise_call SET state = 'sending', revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (call_id = ?) AND (revision = ?) AND (state = ?));
-- name: enterprise.permit
INSERT INTO m_outbox(tenant_id, outbox_id, call_id, call_revision, request_hash, session_ref, interaction_id, probe, expires_ms, price_e8, envelope_ref, request_id, command, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: enterprise.originalEnvelope
SELECT tenant_id, outbox_id, call_id, call_revision, request_hash, session_ref, interaction_id, envelope_ref, request_id, command, delivery, created_ms, claimed_ms, probe, expires_ms, price_e8, consumed_ms, dispatch_epoch, operation_id, intent_revision, settled_ms FROM m_outbox WHERE ((tenant_id = ?) AND (call_id = ?) AND (command = ?) AND (request_id = ?));
-- name: enterprise.claim
UPDATE m_outbox SET delivery = 'sending', claimed_ms = ? WHERE ((tenant_id = ?) AND (outbox_id = ?) AND (delivery = 'prepared') AND (expires_ms > ?));
-- name: enterprise.delivered
UPDATE m_outbox SET delivery = ? WHERE ((tenant_id = ?) AND (outbox_id = ?) AND (delivery IN ('sending', 'uncertain', 'prepared')));
-- name: enterprise.lookup
SELECT tenant_id, outbox_id, call_id, call_revision, request_hash, session_ref, interaction_id, envelope_ref, request_id, command, delivery, created_ms, claimed_ms, probe, expires_ms, price_e8, consumed_ms, dispatch_epoch, operation_id, intent_revision, settled_ms FROM m_outbox WHERE ((tenant_id = ?) AND (outbox_id = ?) AND (call_id = ?));
-- name: enterprise.consume
UPDATE m_outbox SET consumed_ms = ?, dispatch_epoch = ?, operation_id = ?, intent_revision = ? WHERE ((tenant_id = ?) AND (outbox_id = ?) AND (call_id = ?) AND (call_revision = ?) AND (probe = 0) AND (delivery = 'sending') AND (consumed_ms IS NULL) AND (expires_ms > ?));
-- name: enterprise.consumed
SELECT tenant_id, outbox_id, call_id, call_revision, request_hash, session_ref, interaction_id, envelope_ref, request_id, command, delivery, created_ms, claimed_ms, probe, expires_ms, price_e8, consumed_ms, dispatch_epoch, operation_id, intent_revision, settled_ms FROM m_outbox WHERE ((tenant_id = ?) AND (call_id = ?) AND (consumed_ms IS NOT NULL)) ORDER BY call_revision DESC LIMIT 1;
-- name: enterprise.cancellableReads
SELECT c.job_id, c.call_id, c.tool FROM m_enterprise_call AS c WHERE ((c.tenant_id = ?) AND (c.call_id IN (SELECT value FROM json_each(?))) AND (c.job_id IS NOT NULL) AND (c.installation_ref = ?) AND (c.space_id = ?) AND (c.member_id = ?) AND (c.identity_epoch = ?) AND (c.membership_epoch = ?) AND (c.state = 'ready') AND (c.action = 'stock.read') AND (NOT EXISTS (SELECT 1 FROM m_outbox AS o WHERE ((o.tenant_id = c.tenant_id) AND (o.call_id = c.call_id)))));
-- name: enterprise.latest
SELECT tenant_id, outbox_id, call_id, call_revision, request_hash, session_ref, interaction_id, envelope_ref, request_id, command, delivery, created_ms, claimed_ms, probe, expires_ms, price_e8, consumed_ms, dispatch_epoch, operation_id, intent_revision, settled_ms FROM m_outbox WHERE ((tenant_id = ?) AND (call_id = ?)) ORDER BY call_revision DESC LIMIT 1;
-- name: enterprise.settled
UPDATE m_outbox SET settled_ms = ? WHERE ((tenant_id = ?) AND (outbox_id = ?) AND (settled_ms IS NULL));
-- name: enterprise.outcome
UPDATE m_enterprise_call SET state = ?, operation_id = COALESCE(?, operation_id), operation_revision = ?, operation_status = ?, interaction_id = ?, interaction_round = ?, interaction_revision = ?, receipt_ref = COALESCE(?, receipt_ref), intent_revision = ?, revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (call_id = ?) AND (revision = ?));
-- name: enterprise.event
SELECT tenant_id, installation_ref, event_id, digest, call_id, operation_id, operation_revision, status, occurred_ms, received_ms FROM m_enterprise_event WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (event_id = ?));
-- name: enterprise.receive
INSERT OR IGNORE INTO m_enterprise_event(tenant_id, installation_ref, event_id, digest, call_id, operation_id, operation_revision, status, occurred_ms, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: enterprise.progress
SELECT tenant_id, installation_ref, event_id, digest, call_id, operation_id, operation_revision, status, occurred_ms, received_ms FROM m_enterprise_event WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (call_id = ?) AND (operation_id = ?)) ORDER BY operation_revision DESC LIMIT 1;
-- name: enterprise.byOperation
SELECT call_id FROM m_enterprise_call WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (space_id = ?) AND (member_id = ?) AND (operation_id = ?) AND (action IN ('stock.submit', 'stock.cancel')) AND (job_id IS NOT NULL));
-- name: enterprise.purchaseOperation
SELECT call_id FROM m_enterprise_call WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (space_id = ?) AND (tool = 'purchase_fulfillment') AND (operation_id = ?));
-- name: enterprise.retry
UPDATE m_enterprise_call SET state = 'confirmation', intent_ref = NULL, intent_expires_ms = 0, revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (call_id = ?) AND (revision = ?) AND (tool = 'purchase_fulfillment') AND (state = 'failed') AND (operation_status = 'not_delivered') AND (operation_id IS NOT NULL) AND (receipt_ref IS NOT NULL));
-- name: enterprise.intentEvidence
SELECT tenant_id, call_id, call_revision, confirmation_id, member_id, input_digest, decision, confirmed_ms, expires_ms FROM m_action_confirmation WHERE ((tenant_id = ?) AND (call_id = ?) AND (confirmation_id = ?));
-- name: recovery.documents
WITH scope(tenant_id, category, cutoff) AS (VALUES (?, ?, ?)), refs AS (SELECT r.input_ref AS ref FROM m_enterprise_call AS r JOIN scope USING (tenant_id) UNION ALL SELECT r.receipt_ref AS ref FROM m_enterprise_call AS r JOIN scope USING (tenant_id)) SELECT c.content_id AS object_id, c.content_id, c.purpose, c.digest, c.created_ms, (COUNT(refs.ref) > 0) AS bound, (COUNT(refs.ref) > 1) AS shared FROM m_tenant_content AS c JOIN scope USING (tenant_id) LEFT JOIN refs ON (refs.ref = c.content_id) WHERE ((c.created_ms <= scope.cutoff) AND (LENGTH(c.payload) > 0) AND (((scope.category = 'documents') AND (c.purpose = 'enterprise-arguments')) OR ((scope.category = 'receipts') AND (c.purpose = 'enterprise-outcome')))) GROUP BY c.content_id ORDER BY c.content_id;
-- name: enterprise.storeReceipt
INSERT INTO m_enterprise_receipt(tenant_id, installation_ref, call_id, operation_id, receipt_id, operation_revision, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: enterprise.ticket
SELECT receipt_id, operation_id, operation_revision FROM m_enterprise_receipt WHERE ((tenant_id = ?) AND (installation_ref = ?) AND (call_id = ?));
-- name: enterprise.byReceipt
SELECT c.call_id FROM m_enterprise_receipt AS r JOIN m_enterprise_call AS c USING (tenant_id, installation_ref, call_id, operation_id) WHERE ((c.tenant_id = ?) AND (c.installation_ref = ?) AND (c.space_id = ?) AND (c.member_id = ?) AND (r.receipt_id = ?) AND (c.action = 'stock.submit') AND (c.job_id IS NOT NULL));
-- name: enterprise.costOrigins
SELECT ('enterprise/' || o.outbox_id) AS origin, (c.state IN ('sending', 'unknown', 'interaction_required', 'enterprise_pending')) AS uncertain FROM m_enterprise_call AS c JOIN m_outbox AS o ON ((o.tenant_id = c.tenant_id) AND (o.call_id = c.call_id)) WHERE ((c.tenant_id = ?) AND (c.job_id = ?) AND (o.probe = 0));
-- name: enterprise.supply
SELECT proof_digest, content_id FROM m_enterprise_supply WHERE ((tenant_id = ?) AND (space_id = ?) AND (binding_digest = ?));
-- name: enterprise.prove
INSERT INTO m_enterprise_supply(tenant_id, space_id, binding_digest, proof_digest, content_id) VALUES (?, ?, ?, ?, ?);
-- name: enterprise.billedCall
SELECT c.job_id, o.call_id, o.consumed_ms, o.operation_id FROM m_outbox AS o JOIN m_enterprise_call AS c USING (tenant_id, call_id) WHERE ((o.tenant_id = ?) AND (o.outbox_id = ?) AND (c.job_id IS NOT NULL) AND (o.consumed_ms IS NOT NULL));
