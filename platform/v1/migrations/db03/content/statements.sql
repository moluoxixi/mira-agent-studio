-- name: soul.latest
SELECT tenant_id, space_id, asset_id, revision, author, title, content_id, digest, state, created_ms, published_ms FROM m_soul_version WHERE ((tenant_id = ?) AND (space_id = ?) AND (asset_id = ?)) ORDER BY revision DESC LIMIT 1;
-- name: soul.version
SELECT tenant_id, space_id, asset_id, revision, author, title, content_id, digest, state, created_ms, published_ms FROM m_soul_version WHERE ((tenant_id = ?) AND (space_id = ?) AND (asset_id = ?) AND (revision = ?) AND (state = 'published'));
-- name: soul.save
INSERT INTO m_soul_version(tenant_id, space_id, asset_id, revision, author, title, content_id, digest, state, created_ms, published_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL);
-- name: soul.publish
UPDATE m_soul_version SET state = 'published', published_ms = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (asset_id = ?) AND (revision = ?) AND (state = 'draft') AND (author = ?));
-- name: soul.list
SELECT asset_id AS id, title, revision, state, author, digest, EXISTS (SELECT 1 AS present FROM m_transfer AS t WHERE ((t.tenant_id = v.tenant_id) AND (t.space_id = v.space_id) AND (t.local_id = v.asset_id))) AS imported FROM m_soul_version AS v WHERE ((tenant_id = ?) AND (space_id = ?) AND ((state = 'published') OR (author = ?))) ORDER BY asset_id, revision DESC;
-- name: skill.latest
SELECT tenant_id, space_id, asset_id, revision, author, title, content_id, digest, state, created_ms, published_ms FROM m_skill_draft WHERE ((tenant_id = ?) AND (space_id = ?) AND (asset_id = ?)) ORDER BY revision DESC LIMIT 1;
-- name: skill.version
SELECT tenant_id, space_id, asset_id, revision, author, title, content_id, digest, state, created_ms, published_ms FROM m_skill_draft WHERE ((tenant_id = ?) AND (space_id = ?) AND (asset_id = ?) AND (revision = ?) AND (state = 'published'));
-- name: skill.save
INSERT INTO m_skill_draft(tenant_id, space_id, asset_id, revision, author, title, content_id, digest, state, created_ms, published_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL);
-- name: skill.publish
UPDATE m_skill_draft SET state = 'published', published_ms = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (asset_id = ?) AND (revision = ?) AND (state = 'draft') AND (author = ?));
-- name: skill.list
SELECT asset_id AS id, title, revision, state, author, digest, EXISTS (SELECT 1 AS present FROM m_transfer AS t WHERE ((t.tenant_id = v.tenant_id) AND (t.space_id = v.space_id) AND (t.local_id = v.asset_id))) AS imported FROM m_skill_draft AS v WHERE ((tenant_id = ?) AND (space_id = ?) AND ((state = 'published') OR (author = ?))) ORDER BY asset_id, revision DESC;
-- name: skill.freeze
INSERT INTO m_skill_version(tenant_id, space_id, asset_id, revision, content_id, slug, digest, published_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: skill.file
INSERT INTO m_skill_file(tenant_id, space_id, asset_id, revision, path_hash, encoding, size_bytes, digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: skill.receipt
INSERT INTO m_skill_receipt(tenant_id, receipt_id, space_id, actor, content_id, digest, received_ms) VALUES (?, ?, ?, ?, ?, ?, ?);
-- name: review.start
INSERT INTO m_review_request(tenant_id, review_id, space_id, kind, target, digest, author, submitted_ms, state, reviewer, decided_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL);
-- name: review.decide
UPDATE m_review_request SET state = ?, reviewer = ?, decided_ms = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (review_id = ?) AND (kind = ?) AND (digest = ?) AND (state = 'pending') AND (author <> ?));
-- name: policy.start
INSERT INTO m_access_policy(tenant_id, policy_id, policy_rev, resource_kind, resource_id, action, state) VALUES (?, ?, 1, ?, ?, ?, ?);
-- name: policy.grant
INSERT INTO m_resource_grantee(tenant_id, grant_id, grant_rev, policy_id, policy_rev, target_kind, target_id, state, valid_from, expires_ms) VALUES (?, ?, 1, ?, 1, ?, ?, ?, ?, ?);
-- name: policy.change
UPDATE m_access_policy SET state = ? WHERE ((tenant_id = ?) AND (policy_id = ?) AND (policy_rev = ?) AND (state = ?));
-- name: policy.changeGrant
UPDATE m_resource_grantee SET state = ? WHERE ((tenant_id = ?) AND (grant_id = ?) AND (grant_rev = ?) AND (state = ?));
-- name: catalog.active
SELECT 1 AS present FROM m_space WHERE ((tenant_id = ?) AND (space_id = ?) AND (state = 'active'));
-- name: catalog.submit
INSERT INTO m_catalog_item(tenant_id, item_id, review_id, space_id, kind, asset_id, revision, asset_digest, title, target_id, delivery_mode, grant_id, grant_rev, portable_id, expires_ms, state, item_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'pending', 1);
-- name: catalog.list
SELECT c.item_id AS itemId, c.space_id AS source, c.target_id AS target, c.kind, c.title, c.revision AS version, c.delivery_mode AS mode, c.state, c.expires_ms AS expiresMs, c.item_rev AS revision, t.local_id AS localId, t.state AS received, r.author, r.digest, r.submitted_ms FROM m_catalog_item AS c JOIN m_review_request AS r USING (tenant_id, review_id) LEFT JOIN m_transfer AS t USING (tenant_id, item_id) WHERE ((c.tenant_id = ?) AND ((c.space_id = ?) OR ((c.target_id = ?) AND ((c.state = 'approved') OR (t.transfer_id IS NOT NULL)))) AND ((? = 'all') OR ((? = 'in') AND (c.target_id = ?)) OR ((? = 'out') AND (c.space_id = ?)) OR ((? = 'review') AND (c.space_id = ?) AND (c.state = 'pending')) OR ((? = 'received') AND (c.target_id = ?) AND (t.state = 'installed') AND (c.delivery_mode <> 'copy'))) AND ((r.submitted_ms < ?) OR ((r.submitted_ms = ?) AND (c.item_id > ?)))) ORDER BY r.submitted_ms DESC, c.item_id LIMIT 51;
-- name: catalog.byItem
SELECT c.item_id AS itemId, c.space_id AS source, c.target_id AS target, c.kind, c.title, c.revision AS version, c.delivery_mode AS mode, c.state, c.expires_ms AS expiresMs, c.item_rev AS revision, t.local_id AS localId, t.state AS received, r.author, r.digest, r.submitted_ms FROM m_catalog_item AS c JOIN m_review_request AS r USING (tenant_id, review_id) LEFT JOIN m_transfer AS t USING (tenant_id, item_id) WHERE ((c.tenant_id = ?) AND (c.item_id = ?) AND ((c.space_id = ?) OR ((c.target_id = ?) AND ((c.state = 'approved') OR (t.transfer_id IS NOT NULL)))));
-- name: catalog.totals
SELECT COUNT(*) FILTER (WHERE (c.target_id = ?)) AS inbound, COUNT(*) FILTER (WHERE (c.space_id = ?)) AS sent, COUNT(*) FILTER (WHERE ((c.space_id = ?) AND (c.state = 'pending'))) AS pending FROM m_catalog_item AS c JOIN m_review_request AS r USING (tenant_id, review_id) LEFT JOIN m_transfer AS t USING (tenant_id, item_id) WHERE ((c.tenant_id = ?) AND ((c.space_id = ?) OR ((c.target_id = ?) AND ((c.state = 'approved') OR (t.transfer_id IS NOT NULL)))));
-- name: catalog.get
SELECT c.tenant_id, c.item_id, c.review_id, c.space_id, c.kind, c.asset_id, c.revision, c.asset_digest, c.title, c.target_id, c.delivery_mode, c.grant_id, c.grant_rev, c.portable_id, c.expires_ms, c.state, c.item_rev, r.author, r.digest, r.state AS review_state, g.state AS grant_state, p.state AS policy_state, p.policy_id, p.policy_rev, g.valid_from, g.expires_ms AS grant_end FROM m_catalog_item AS c JOIN m_review_request AS r USING (tenant_id, review_id) JOIN m_resource_grantee AS g USING (tenant_id, grant_id, grant_rev) JOIN m_access_policy AS p USING (tenant_id, policy_id, policy_rev) WHERE ((c.tenant_id = ?) AND (c.item_id = ?) AND (g.target_kind = 'space') AND (g.target_id = c.target_id) AND (p.action = c.delivery_mode) AND (p.resource_kind = c.kind) AND (p.resource_id = c.item_id));
-- name: catalog.change
UPDATE m_catalog_item SET state = ?, item_rev = (item_rev + 1) WHERE ((tenant_id = ?) AND (space_id = ?) AND (item_id = ?) AND (item_rev = ?) AND (state = ?));
-- name: catalog.accept
INSERT INTO m_transfer(tenant_id, transfer_id, item_id, space_id, receiver, local_id, delivery_mode, received_ms, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'installed');
-- name: catalog.transfer
SELECT tenant_id, transfer_id, item_id, space_id, receiver, local_id, delivery_mode, received_ms, state FROM m_transfer WHERE ((tenant_id = ?) AND (space_id = ?) AND (local_id = ?));
-- name: catalog.accepted
SELECT tenant_id, transfer_id, item_id, space_id, receiver, local_id, delivery_mode, received_ms, state FROM m_transfer WHERE ((tenant_id = ?) AND (space_id = ?) AND (item_id = ?));
-- name: catalog.revoke
UPDATE m_transfer SET state = 'revoked' WHERE ((tenant_id = ?) AND (item_id = ?) AND (delivery_mode <> 'copy') AND (state = 'installed'));
-- name: index.skills
SELECT x.rowid AS position, space_id, asset_id, revision, title, digest FROM m_skill_draft AS x WHERE ((x.tenant_id = ?) AND (x.rowid > ?) AND (state = 'published')) ORDER BY x.rowid LIMIT 100;
-- name: index.souls
SELECT x.rowid AS position, space_id, asset_id, revision, title, digest FROM m_soul_version AS x WHERE ((x.tenant_id = ?) AND (x.rowid > ?) AND (state = 'published')) ORDER BY x.rowid LIMIT 100;
-- name: index.offers
SELECT c.rowid AS position, c.item_id, c.expires_ms, c.space_id, c.kind, c.asset_id, c.revision, c.title, c.asset_digest, c.target_id, c.delivery_mode, ((g.target_kind = 'space') AND (g.target_id = c.target_id) AND (p.action = c.delivery_mode) AND (p.resource_kind = c.kind) AND (p.resource_id = c.item_id)) AS matched FROM m_catalog_item AS c JOIN m_review_request AS r USING (tenant_id, review_id) JOIN m_resource_grantee AS g USING (tenant_id, grant_id, grant_rev) JOIN m_access_policy AS p USING (tenant_id, policy_id, policy_rev) WHERE ((c.tenant_id = ?) AND (c.rowid > ?) AND (c.state = 'approved')) ORDER BY c.rowid LIMIT 100;
