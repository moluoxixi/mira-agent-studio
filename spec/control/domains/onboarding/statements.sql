-- name: onboarding.request
SELECT operation FROM m_onboarding_request WHERE ((tenant_id = ?) AND (space_id = ?) AND (actor = ?) AND (request_id = ?) AND (identity_epoch = ?) AND (membership_epoch = ?));
-- name: onboarding.reserve
INSERT INTO m_onboarding_request(tenant_id, space_id, actor, request_id, identity_epoch, membership_epoch, operation, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: onboarding.pending
SELECT order_ref FROM m_onboarding_review WHERE ((tenant_id = ?) AND (space_id = ?) AND (call_id = ?) AND (intent_ref = ?) AND (expires_ms > ?));
-- name: onboarding.capture
INSERT INTO m_onboarding_review(tenant_id, space_id, call_id, intent_ref, order_ref, expires_ms) VALUES (?, ?, ?, ?, ?, ?);
