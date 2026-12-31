-- name: quality.feedback
INSERT INTO m_answer_feedback(tenant_id, feedback_id, job_id, attempt_id, actor, category, content_id, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: quality.open
INSERT INTO m_quality_case(tenant_id, case_id, feedback_id, agent_id, version, basis_id, state, revision) VALUES (?, ?, ?, ?, ?, ?, 'open', 1);
-- name: quality.case
SELECT c.tenant_id, c.case_id, c.feedback_id, c.agent_id, c.version, c.basis_id, c.state, c.revision, f.actor, f.job_id, f.attempt_id, f.category FROM m_quality_case AS c JOIN m_answer_feedback AS f USING (tenant_id, feedback_id) WHERE ((c.tenant_id = ?) AND (c.case_id = ?));
-- name: quality.list
SELECT c.case_id AS caseId, c.version, c.state, c.revision, f.category, f.attempt_id AS attemptId, f.created_ms AS createdMs FROM m_quality_case AS c JOIN m_answer_feedback AS f USING (tenant_id, feedback_id) WHERE ((c.tenant_id = ?) AND (f.job_id = ?) AND (f.actor = ?)) ORDER BY f.created_ms DESC, c.case_id LIMIT 100;
-- name: quality.revise
UPDATE m_quality_case SET state = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (case_id = ?) AND (revision = ?));
-- name: quality.assess
INSERT INTO m_assessment(tenant_id, case_id, revision, operator, decision, score, sample_ref, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: verification.start
INSERT INTO m_verify_batch(tenant_id, batch_id, job_id, attempt_id, actor, file_id, source_digest, answer_digest, sheet, rule_version, first_row, last_row, next_row, total_rows, revision, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?);
-- name: verification.get
SELECT tenant_id, batch_id, job_id, attempt_id, actor, file_id, source_digest, answer_digest, sheet, rule_version, first_row, last_row, next_row, total_rows, revision, created_ms FROM m_verify_batch WHERE ((tenant_id = ?) AND (batch_id = ?) AND (actor = ?));
-- name: verification.advance
UPDATE m_verify_batch SET next_row = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (batch_id = ?) AND (revision = ?) AND (next_row = ?));
-- name: verification.fact
INSERT INTO m_verify_fact(tenant_id, batch_id, data_row, source_row, revision, state, reason, content_id, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: verification.rows
SELECT data_row AS dataRow, source_row AS sourceRow, revision, state, reason FROM m_verify_fact AS f WHERE ((tenant_id = ?) AND (batch_id = ?) AND (data_row > ?) AND (NOT EXISTS (SELECT 1 AS present FROM m_verify_fact AS newer WHERE ((newer.tenant_id = f.tenant_id) AND (newer.batch_id = f.batch_id) AND (newer.data_row = f.data_row) AND (newer.revision > f.revision))))) ORDER BY data_row LIMIT 100;
-- name: verification.counts
SELECT state, COUNT(*) AS total FROM m_verify_fact AS f WHERE ((tenant_id = ?) AND (batch_id = ?) AND (NOT EXISTS (SELECT 1 AS present FROM m_verify_fact AS newer WHERE ((newer.tenant_id = f.tenant_id) AND (newer.batch_id = f.batch_id) AND (newer.data_row = f.data_row) AND (newer.revision > f.revision))))) GROUP BY state;
-- name: governance.policy
INSERT INTO m_log_policy(tenant_id, retention_days, archive, revision) VALUES (?, 90, 1, 1) ON CONFLICT DO NOTHING;
-- name: governance.batch
INSERT INTO m_log_batch(tenant_id, batch_id, scanned_ms, operator) VALUES (?, ?, ?, ?);
-- name: governance.scan
WITH scope(tenant_id) AS (VALUES (?)), events AS (SELECT j.tenant_id, j.job_id, j.updated_ms, j.first_seq, j.last_seq, COUNT(t.seq) AS actual FROM m_job AS j JOIN scope USING (tenant_id) LEFT JOIN m_task_event AS t ON ((t.tenant_id = j.tenant_id) AND (t.job_id = j.job_id) AND (t.seq BETWEEN j.first_seq AND j.last_seq)) GROUP BY j.tenant_id, j.job_id) SELECT ('budget.' || kind) AS category, alert_id AS source, origin_ref AS origin, created_ms AS occurred, NULL AS expected, NULL AS observed FROM m_usage_alert JOIN scope USING (tenant_id) UNION ALL SELECT 'meter.pending', origin_key, origin_key, sent_ms, NULL, NULL FROM m_metered_call JOIN scope USING (tenant_id) WHERE ((state = 'sent') AND (sent_ms <= ?)) UNION ALL SELECT ('job.' || state), job_id, attempt_id, updated_ms, NULL, NULL FROM m_job JOIN scope USING (tenant_id) WHERE (state IN ('unknown', 'enterprise_pending')) UNION ALL SELECT 'log.gap', job_id, job_id, updated_ms, ((last_seq - first_seq) + 1), actual FROM events WHERE (actual < ((last_seq - first_seq) + 1));
-- name: governance.event
INSERT INTO m_log_event(tenant_id, batch_id, trace_id, category, occurred_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: governance.gap
INSERT INTO m_log_gap(tenant_id, trace_id, expected_count, observed_count) VALUES (?, ?, ?, ?);
-- name: governance.cursor
INSERT INTO m_scan_cursor(tenant_id, scope, scanned_ms, batch_id) VALUES (?, 'control', ?, ?) ON CONFLICT(tenant_id, scope) DO UPDATE SET scanned_ms = excluded.scanned_ms, batch_id = excluded.batch_id WHERE (scanned_ms <= excluded.scanned_ms);
-- name: governance.impact
INSERT INTO m_change_impact(tenant_id, impact_id, trace_id, source_ref) VALUES (?, ?, ?, ?);
-- name: governance.review
INSERT INTO m_impact_review(tenant_id, impact_id, revision, reviewer, decision, occurred_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: governance.open
INSERT INTO m_incident(tenant_id, incident_id, impact_id, owner, revision, state, updated_ms) VALUES (?, ?, ?, ?, 1, 'open', ?);
-- name: governance.fact
INSERT INTO m_incident_fact(tenant_id, incident_id, revision, actor, decision, occurred_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: governance.list
SELECT i.incident_id AS incidentId, i.revision, i.state, i.updated_ms AS updatedMs, e.trace_id AS traceId, e.category, f.decision AS latest FROM m_incident AS i JOIN m_change_impact AS c USING (tenant_id, impact_id) JOIN m_incident_fact AS f ON ((f.tenant_id = i.tenant_id) AND (f.incident_id = i.incident_id) AND (f.revision = i.revision)) JOIN m_log_event AS e USING (tenant_id, trace_id) WHERE ((i.tenant_id = ?) AND (i.owner = ?) AND (i.incident_id > ?)) ORDER BY i.incident_id LIMIT 100;
-- name: governance.incident
SELECT i.tenant_id, i.incident_id, i.impact_id, i.owner, i.revision, i.state, i.updated_ms, c.source_ref, e.trace_id, e.category, e.occurred_ms, g.expected_count, g.observed_count FROM m_incident AS i JOIN m_change_impact AS c USING (tenant_id, impact_id) JOIN m_log_event AS e USING (tenant_id, trace_id) LEFT JOIN m_log_gap AS g USING (tenant_id, trace_id) WHERE ((i.tenant_id = ?) AND (i.incident_id = ?) AND (i.owner = ?));
-- name: governance.facts
SELECT revision, decision, actor, occurred_ms AS occurredMs FROM m_incident_fact WHERE ((tenant_id = ?) AND (incident_id = ?)) ORDER BY revision;
-- name: governance.advance
UPDATE m_incident SET owner = ?, state = ?, updated_ms = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (incident_id = ?) AND (owner = ?) AND (revision = ?) AND (state <> 'resolved'));
-- name: governance.export
INSERT INTO m_export_job(tenant_id, export_id, actor, incident_id, content_id, created_ms, expires_ms, retired_ms) VALUES (?, ?, ?, ?, ?, ?, ?, NULL);
-- name: notices.intent
INSERT INTO m_notice_intent(tenant_id, notice_id, recipient, incident_id, incident_rev, created_ms, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: notices.list
WITH cursor(before_ms, after_id) AS (VALUES (?, ?)) SELECT n.notice_id AS noticeId, n.incident_id AS incidentId, n.incident_rev AS revision, n.expires_ms AS expiresMs, n.created_ms AS createdMs, (s.seen_ms IS NOT NULL) AS seen, f.decision AS latest FROM m_notice_intent AS n JOIN m_incident AS i USING (tenant_id, incident_id) JOIN m_incident_fact AS f ON ((f.tenant_id = i.tenant_id) AND (f.incident_id = i.incident_id) AND (f.revision = i.revision)) LEFT JOIN m_inbox_seen AS s USING (tenant_id, notice_id, recipient) CROSS JOIN cursor WHERE ((n.tenant_id = ?) AND (n.recipient = ?) AND (n.expires_ms > ?) AND (i.owner = n.recipient) AND ((cursor.before_ms IS NULL) OR (n.created_ms < cursor.before_ms) OR ((n.created_ms = cursor.before_ms) AND (n.notice_id > cursor.after_id))) AND (i.revision = n.incident_rev) AND (i.state <> 'resolved')) ORDER BY n.created_ms DESC, n.notice_id LIMIT 100;
-- name: notices.current
SELECT n.incident_id, n.incident_rev FROM m_notice_intent AS n JOIN m_incident AS i USING (tenant_id, incident_id) WHERE ((n.tenant_id = ?) AND (n.notice_id = ?) AND (n.recipient = ?) AND (n.expires_ms > ?) AND (i.owner = n.recipient) AND (i.revision = n.incident_rev) AND (i.state <> 'resolved'));
-- name: notices.seen
INSERT INTO m_inbox_seen(tenant_id, notice_id, recipient, seen_ms) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: notices.routeGet
SELECT revision FROM m_notification_route WHERE ((tenant_id = ?) AND (channel = 'inbox'));
-- name: notices.route
INSERT INTO m_notification_route(tenant_id, channel, enabled, revision) VALUES (?, 'inbox', ?, 1) ON CONFLICT(tenant_id, channel) DO UPDATE SET enabled = excluded.enabled, revision = (revision + 1) WHERE (revision = ?);
-- name: notices.consentGet
SELECT revision FROM m_notification_consent WHERE ((tenant_id = ?) AND (actor = ?) AND (channel = 'inbox'));
-- name: notices.consent
INSERT INTO m_notification_consent(tenant_id, actor, channel, enabled, revision) VALUES (?, ?, 'inbox', ?, 1) ON CONFLICT(tenant_id, actor, channel) DO UPDATE SET enabled = excluded.enabled, revision = (revision + 1) WHERE (revision = ?);
-- name: notices.allowed
SELECT r.enabled FROM m_notification_route AS r JOIN m_notification_consent AS c USING (tenant_id, channel) WHERE ((r.tenant_id = ?) AND (r.channel = 'inbox') AND (r.enabled = 1) AND (c.actor = ?) AND (c.enabled = 1));
-- name: notices.delivery
INSERT INTO m_notice_delivery(tenant_id, notice_id, channel, delivery_id, state, delivered_ms) VALUES (?, ?, 'inbox', ?, 'delivered', ?) ON CONFLICT DO NOTHING;
-- name: notices.receipt
SELECT delivery_id AS deliveryId, state, delivered_ms AS deliveredMs FROM m_notice_delivery WHERE ((tenant_id = ?) AND (notice_id = ?) AND (channel = 'inbox'));
-- name: recovery.policy
SELECT tenant_id, category, days, automatic, revision, updated_ms, next_check_ms, operator FROM m_retention_policy WHERE ((tenant_id = ?) AND (category = ?));
-- name: recovery.set
INSERT INTO m_retention_policy(tenant_id, category, days, automatic, revision, updated_ms, next_check_ms, operator) VALUES (?, ?, ?, ?, 1, ?, ?, ?) ON CONFLICT(tenant_id, category) DO UPDATE SET days = excluded.days, automatic = excluded.automatic, revision = (revision + 1), updated_ms = excluded.updated_ms, next_check_ms = excluded.next_check_ms, operator = excluded.operator WHERE (revision = ?);
-- name: recovery.plans
SELECT category, days, automatic, revision FROM m_retention_policy WHERE (tenant_id = ?) ORDER BY category;
-- name: recovery.due
SELECT tenant_id, category, days, automatic, revision, updated_ms, next_check_ms, operator FROM m_retention_policy WHERE ((tenant_id = ?) AND (automatic = 1) AND (next_check_ms <= ?));
-- name: recovery.delay
UPDATE m_retention_policy SET next_check_ms = ? WHERE ((tenant_id = ?) AND (category = ?) AND (revision = ?) AND (next_check_ms <= ?));
-- name: recovery.work
INSERT INTO m_retention_work(tenant_id, work_id, category, actor, policy_rev, digest, created_ms, expires_ms, completed_ms, removed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0);
-- name: recovery.plan
SELECT tenant_id, work_id, category, actor, policy_rev, digest, created_ms, expires_ms, completed_ms, removed FROM m_retention_work WHERE ((tenant_id = ?) AND (work_id = ?) AND (actor = ?));
-- name: recovery.complete
UPDATE m_retention_work SET completed_ms = ?, removed = ? WHERE ((tenant_id = ?) AND (work_id = ?) AND (completed_ms IS NULL) AND (expires_ms > ?));
-- name: recovery.hold
INSERT INTO m_incident_hold(tenant_id, hold_id, scope, object_id, actor, reason, created_ms, released_ms, released_by, revision) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1) ON CONFLICT DO NOTHING;
-- name: recovery.release
UPDATE m_incident_hold SET released_ms = ?, released_by = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (hold_id = ?) AND (revision = ?) AND (released_ms IS NULL));
-- name: recovery.holds
SELECT hold_id AS holdId, scope AS category, object_id AS objectId, reason, revision, created_ms AS createdMs FROM m_incident_hold WHERE ((tenant_id = ?) AND (released_ms IS NULL) AND ((created_ms, hold_id) > (?, ?))) ORDER BY created_ms, hold_id LIMIT 101;
-- name: recovery.holdCursor
SELECT 1 AS present FROM m_incident_hold WHERE ((tenant_id = ?) AND (created_ms = ?) AND (hold_id = ?));
-- name: recovery.retained
SELECT hold_id FROM m_incident_hold WHERE ((tenant_id = ?) AND (scope = ?) AND (object_id = ?) AND (released_ms IS NULL)) ORDER BY hold_id;
-- name: recovery.files
SELECT f.file_id AS object_id, f.content_id, 'file' AS purpose, f.digest, f.created_ms, EXISTS (SELECT 1 AS present FROM m_file_use AS u WHERE ((u.tenant_id = f.tenant_id) AND (u.file_id = f.file_id))) AS bound, EXISTS (SELECT 1 AS present FROM m_file_asset AS other WHERE ((other.tenant_id = f.tenant_id) AND (other.file_id <> f.file_id) AND (other.content_id = f.content_id))) AS shared FROM m_file_asset AS f WHERE ((f.tenant_id = ?) AND (f.created_ms <= ?)) ORDER BY f.file_id;
-- name: recovery.evidence
WITH scope(tenant_id, category, cutoff) AS (VALUES (?, ?, ?)), refs AS (SELECT r.content_id AS ref FROM m_answer_snapshot AS r JOIN scope USING (tenant_id) UNION ALL SELECT r.content_id AS ref FROM m_runtime_input AS r JOIN scope USING (tenant_id) UNION ALL SELECT r.sample_ref AS ref FROM m_assessment AS r JOIN scope USING (tenant_id) UNION ALL SELECT r.sample_ref AS ref FROM m_quality_run AS r JOIN scope USING (tenant_id)) SELECT c.content_id AS object_id, c.content_id, c.purpose, c.digest, c.created_ms, (COUNT(refs.ref) > 0) AS bound, (COUNT(refs.ref) > 1) AS shared FROM m_tenant_content AS c JOIN scope USING (tenant_id) LEFT JOIN refs ON (refs.ref = c.content_id) WHERE ((c.created_ms <= scope.cutoff) AND (LENGTH(c.payload) > 0) AND (((scope.category = 'chats') AND (c.purpose IN ('answer', 'job-input'))) OR ((scope.category = 'samples') AND (c.purpose = 'quality.synthetic')))) GROUP BY c.content_id ORDER BY c.content_id;
-- name: recovery.eraseUnlinked
DELETE FROM m_tenant_content WHERE ((tenant_id = ?) AND (content_id = ?) AND (purpose = ?) AND (digest = ?) AND (purpose IN ('answer', 'job-input', 'quality.synthetic', 'staff.memory', 'enterprise-arguments', 'enterprise-outcome', 'kb-doc', 'kb-result', 'citation')));
-- name: recovery.uncertain
WITH scope(tenant_id, now_ms) AS (VALUES (?, ?)) SELECT (EXISTS (SELECT 1 AS present FROM m_job JOIN scope USING (tenant_id) WHERE (NOT (state IN ('succeeded', 'failed', 'cancelled', 'rejected')))) OR EXISTS (SELECT 1 AS present FROM m_metered_call JOIN scope USING (tenant_id) WHERE (state IN ('sent', 'held'))) OR EXISTS (SELECT 1 AS present FROM m_budget_exception JOIN m_budget_ledger USING (tenant_id, rule_rev) JOIN scope USING (tenant_id) WHERE ((state = 'pending') AND (expires_ms > now_ms))) OR EXISTS (SELECT 1 AS present FROM m_review_request JOIN scope USING (tenant_id) WHERE (state = 'pending')) OR EXISTS (SELECT 1 AS present FROM m_reminder_dispatch JOIN scope USING (tenant_id) WHERE (state IN ('prepared', 'sending', 'unknown', 'missing'))) OR EXISTS (SELECT 1 AS present FROM m_incident_hold JOIN scope USING (tenant_id) WHERE ((reason = 'billing') AND (released_ms IS NULL)))) AS pending;
-- name: recovery.unbind
DELETE FROM m_file_asset WHERE ((tenant_id = ?) AND (file_id = ?) AND (content_id = ?) AND (digest = ?) AND (NOT EXISTS (SELECT 1 AS present FROM m_file_use WHERE ((tenant_id = ?) AND (file_id = ?)))));
-- name: recovery.erase
DELETE FROM m_tenant_content WHERE ((tenant_id = ?) AND (content_id = ?) AND (purpose = 'file'));
-- name: recovery.gc
INSERT INTO m_object_gc(tenant_id, object_id, category, work_id, object_digest, removed_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: verification.batches
SELECT batch_id AS batchId, revision, first_row AS firstRow, last_row AS lastRow, next_row AS nextRow, sheet AS sheet, file_id AS fileId, total_rows AS totalRows, created_ms AS createdMs FROM m_verify_batch WHERE ((tenant_id = ?) AND (job_id = ?) AND (actor = ?) AND (attempt_id = ?)) ORDER BY created_ms DESC, batch_id LIMIT 100;
-- name: notices.settings
SELECT r.enabled AS enabled, r.revision AS revision, COALESCE(c.enabled, 0) AS consent, COALESCE(c.revision, 0) AS consentRevision FROM m_notification_route AS r LEFT JOIN m_notification_consent AS c ON ((c.tenant_id = r.tenant_id) AND (c.channel = r.channel) AND (c.actor = ?)) WHERE ((r.tenant_id = ?) AND (r.channel = 'inbox'));
-- name: quality.evaluation
SELECT c.tenant_id, c.case_id, c.feedback_id, c.agent_id, c.version, c.basis_id, c.state, c.revision, f.actor, f.job_id, f.attempt_id, f.content_id, f.category, d.decision, d.score, s.sample_ref FROM m_quality_case AS c JOIN m_answer_feedback AS f USING (tenant_id, feedback_id) LEFT JOIN m_assessment AS d ON ((d.tenant_id = c.tenant_id) AND (d.case_id = c.case_id) AND (d.revision = 2)) LEFT JOIN m_assessment AS s ON ((s.tenant_id = c.tenant_id) AND (s.case_id = c.case_id) AND (s.revision = 3)) WHERE ((c.tenant_id = ?) AND (c.case_id = ?));
-- name: quality.plan
INSERT INTO m_quality_run(tenant_id, case_id, revision, origin_key, operator, sample_ref, rule, target_job_id, target_attempt_id, agent_id, version, release_digest, environment_id, environment_rev, model_id, model_ver, grant_rev, created_ms, state, finished_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL);
-- name: quality.runForVersion
SELECT tenant_id, case_id, revision, origin_key, operator, sample_ref, rule, target_job_id, target_attempt_id, agent_id, version, release_digest, environment_id, environment_rev, model_id, model_ver, grant_rev, created_ms, state, finished_ms FROM m_quality_run WHERE ((tenant_id = ?) AND (case_id = ?) AND (version = ?));
-- name: quality.runs
SELECT tenant_id, case_id, revision, origin_key, operator, sample_ref, rule, target_job_id, target_attempt_id, agent_id, version, release_digest, environment_id, environment_rev, model_id, model_ver, grant_rev, created_ms, state, finished_ms FROM m_quality_run WHERE ((tenant_id = ?) AND (case_id = ?)) ORDER BY revision;
-- name: quality.complete
UPDATE m_quality_run SET state = ?, finished_ms = ? WHERE ((tenant_id = ?) AND (case_id = ?) AND (revision = ?) AND (state = 'pending'));
-- name: trace.search
WITH q(tenant, actor, space, kind, value, after) AS (VALUES (?, ?, ?, ?, ?, ?)) SELECT j.job_id FROM m_job AS j JOIN m_submission AS s USING (tenant_id, job_id) JOIN m_asset_access AS a ON ((a.tenant_id = j.tenant_id) AND (a.basis_id = j.basis_id)) JOIN q ON 1 WHERE ((j.tenant_id = q.tenant) AND (j.actor = q.actor) AND (j.space_id IS q.space) AND (j.job_id > q.after) AND (((q.kind = 'job') AND (j.job_id = q.value)) OR ((q.kind = 'basis') AND (j.basis_id = q.value)) OR ((q.kind = 'grant') AND (a.grant_id = q.value)) OR ((q.kind = 'submission') AND (s.submission_id = q.value)) OR ((q.kind = 'attempt') AND EXISTS (SELECT 1 AS present FROM m_job_attempt AS u WHERE ((u.tenant_id = j.tenant_id) AND (u.job_id = j.job_id) AND (u.attempt_id = q.value)))) OR ((q.kind IN ('call', 'operation')) AND EXISTS (SELECT 1 AS present FROM m_task_step AS p WHERE ((p.tenant_id = j.tenant_id) AND (p.job_id = j.job_id) AND (CASE q.kind WHEN 'call' THEN p.call_id ELSE p.operation_id END = q.value)))))) ORDER BY j.job_id;
-- name: trace.source
SELECT c.source_ref, e.category FROM m_incident AS i JOIN m_change_impact AS c USING (tenant_id, impact_id) JOIN m_log_event AS e USING (tenant_id, trace_id) WHERE ((i.tenant_id = ?) AND (i.owner = ?) AND (c.trace_id = ?));
-- name: trace.basis
SELECT s.submission_id, a.grant_id, a.grant_rev FROM m_job AS j JOIN m_submission AS s USING (tenant_id, job_id) JOIN m_asset_access AS a ON ((a.tenant_id = j.tenant_id) AND (a.basis_id = j.basis_id)) WHERE ((j.tenant_id = ?) AND (j.job_id = ?));
-- name: trace.attempts
SELECT a.attempt_id, a.attempt_no, a.state, r.run_id, r.state AS run_state, r.started_ms, i.resource_key, m.origin, m.state AS model_state, m.model_id, m.model_ver, m.created_ms, d.phase, d.updated_ms FROM m_job_attempt AS a JOIN m_job AS j USING (tenant_id, job_id) JOIN m_agent_release AS p ON ((p.tenant_id = j.tenant_id) AND (p.agent_id = j.agent_id) AND (p.version = j.version)) JOIN m_agent AS g ON ((g.tenant_id = p.tenant_id) AND (g.agent_id = p.agent_id)) LEFT JOIN m_runtime_queue AS q ON ((q.tenant_id = a.tenant_id) AND (q.job_id = a.execution_id) AND (q.space_id = g.space_id) AND (q.environment_id = p.environment_id) AND (q.consumer_space IS j.space_id)) LEFT JOIN m_execution_run AS r ON ((r.tenant_id = q.tenant_id) AND (r.job_id = q.job_id) AND (r.space_id = q.space_id)) LEFT JOIN m_runtime_instance AS i ON ((i.tenant_id = r.tenant_id) AND (i.space_id = r.space_id) AND (i.run_id = r.run_id)) LEFT JOIN m_model_delivery AS m ON ((m.tenant_id = a.tenant_id) AND (m.origin = ('job-' || a.attempt_id))) LEFT JOIN m_answer_snapshot AS d ON ((d.tenant_id = a.tenant_id) AND (d.job_id = a.job_id) AND (d.attempt_id = a.attempt_id)) WHERE ((a.tenant_id = ?) AND (a.job_id = ?)) ORDER BY a.attempt_no;
-- name: trace.steps
SELECT step_id, kind, call_id, operation_id, state FROM m_task_step WHERE ((tenant_id = ?) AND (job_id = ?) AND (step_id IN ('tool', 'purchase', 'reserve', 'ship'))) ORDER BY CASE step_id WHEN 'reserve' THEN 2 WHEN 'ship' THEN 3 ELSE 1 END;
-- name: trace.alerts
SELECT kind, origin_ref, alert_id FROM m_usage_alert WHERE ((tenant_id = ?) AND (origin_ref IN (SELECT value FROM json_each(?))));
-- name: trace.incidents
SELECT i.incident_id, i.state, e.category, e.trace_id, e.occurred_ms FROM m_incident AS i JOIN m_change_impact AS c USING (tenant_id, impact_id) JOIN m_log_event AS e USING (tenant_id, trace_id) WHERE ((i.tenant_id = ?) AND (i.owner = ?) AND (e.trace_id IN (SELECT value FROM json_each(?)))) ORDER BY e.occurred_ms, i.incident_id;
-- name: trace.notices
SELECT n.notice_id, n.created_ms, n.expires_ms, s.seen_ms, d.state AS inbox_state, r.state AS external_state FROM m_notice_intent AS n LEFT JOIN m_inbox_seen AS s USING (tenant_id, notice_id, recipient) LEFT JOIN m_notice_delivery AS d ON ((d.tenant_id = n.tenant_id) AND (d.notice_id = n.notice_id) AND (d.channel = 'inbox')) LEFT JOIN m_reminder_dispatch AS r ON ((r.tenant_id = n.tenant_id) AND (r.notice_id = n.notice_id)) WHERE ((n.tenant_id = ?) AND (n.incident_id = ?) AND (n.recipient = ?)) ORDER BY n.created_ms, n.notice_id;
-- name: trace.export
INSERT INTO m_trace_export(tenant_id, export_id, actor, job_id, digest, created_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: trace.pending
SELECT job_id FROM m_job WHERE ((tenant_id = ?) AND (actor = ?) AND (space_id IS ?) AND (job_id > ?) AND (state IN ('confirm', 'ready', 'interaction_required', 'receipt', 'enterprise_pending', 'needs_input', 'unknown', 'waiting'))) ORDER BY job_id LIMIT 51;
-- name: reminder.route
SELECT tenant_id, receiver_ref, enabled, revision FROM m_reminder_route WHERE (tenant_id = ?);
-- name: reminder.setRoute
INSERT INTO m_reminder_route(tenant_id, receiver_ref, enabled, revision) VALUES (?, ?, ?, 1) ON CONFLICT(tenant_id) DO UPDATE SET receiver_ref = excluded.receiver_ref, enabled = excluded.enabled, revision = (revision + 1) WHERE (revision = ?);
-- name: reminder.consent
SELECT tenant_id, actor, route_revision, enabled, expires_ms, revision FROM m_reminder_consent WHERE ((tenant_id = ?) AND (actor = ?));
-- name: reminder.setConsent
INSERT INTO m_reminder_consent(tenant_id, actor, route_revision, enabled, expires_ms, revision) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(tenant_id, actor) DO UPDATE SET enabled = excluded.enabled, route_revision = excluded.route_revision, expires_ms = excluded.expires_ms, revision = (revision + 1) WHERE (revision = ?);
-- name: reminder.item
SELECT tenant_id, notice_id, delivery_id, recipient, receiver_ref, route_revision, consent_revision, state, created_ms, checked_ms, delivered_ms FROM m_reminder_dispatch WHERE ((tenant_id = ?) AND (notice_id = ?) AND (recipient = ?));
-- name: reminder.prepare
INSERT INTO m_reminder_dispatch(tenant_id, notice_id, delivery_id, recipient, receiver_ref, route_revision, consent_revision, state, created_ms, checked_ms, delivered_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 'prepared', ?, NULL, NULL) ON CONFLICT(tenant_id, notice_id) DO NOTHING;
-- name: reminder.claim
UPDATE m_reminder_dispatch SET state = 'sending' WHERE ((tenant_id = ?) AND (notice_id = ?) AND (state = 'prepared'));
-- name: reminder.observe
UPDATE m_reminder_dispatch SET state = ?, checked_ms = ?, delivered_ms = ? WHERE ((tenant_id = ?) AND (notice_id = ?) AND (delivery_id = ?) AND (state IN ('sending', 'unknown', 'missing')));
-- name: reminder.pending
SELECT n.notice_id FROM m_notice_intent AS n JOIN m_incident AS i USING (tenant_id, incident_id) LEFT JOIN m_reminder_dispatch AS r USING (tenant_id, notice_id) WHERE ((n.tenant_id = ?) AND (n.recipient = ?) AND (n.expires_ms > ?) AND (i.owner = n.recipient) AND (i.revision = n.incident_rev) AND (i.state <> 'resolved') AND (r.notice_id IS NULL)) ORDER BY n.created_ms, n.notice_id LIMIT 3;
-- name: trace.charge
SELECT origin_key, purpose, reserved_ms FROM m_metered_call WHERE ((tenant_id = ?) AND (origin_key = COALESCE(?, (SELECT origin_key FROM m_metered_call WHERE ((tenant_id = ?) AND (origin_ref = ?))))));
-- name: trace.executionOwner
WITH scope(tenant, origin) AS (VALUES (?, ?)) SELECT a.job_id, a.attempt_id FROM m_job_attempt AS a JOIN scope AS z ON (a.tenant_id = z.tenant) JOIN m_model_delivery AS m ON ((m.tenant_id = a.tenant_id) AND (m.origin = z.origin) AND (m.origin = ('job-' || a.attempt_id))) UNION SELECT a.job_id, a.attempt_id FROM scope AS z JOIN m_runtime_instance AS i ON ((i.tenant_id = z.tenant) AND (i.resource_key = z.origin)) JOIN m_execution_run AS r USING (tenant_id, space_id, run_id) JOIN m_runtime_queue AS q USING (tenant_id, space_id, job_id) JOIN m_job_attempt AS a ON ((a.tenant_id = q.tenant_id) AND (a.execution_id = q.job_id)) JOIN m_job AS j ON ((j.tenant_id = a.tenant_id) AND (j.job_id = a.job_id) AND (j.space_id IS q.consumer_space)) JOIN m_agent_release AS p ON ((p.tenant_id = j.tenant_id) AND (p.agent_id = j.agent_id) AND (p.version = j.version) AND (p.environment_id = q.environment_id)) JOIN m_agent AS g ON ((g.tenant_id = p.tenant_id) AND (g.agent_id = p.agent_id) AND (g.space_id = q.space_id));
-- name: trace.toolOwner
SELECT step_id, operation_id FROM m_task_step WHERE ((tenant_id = ?) AND (call_id = ?) AND (job_id = ?) AND (step_id IN ('tool', 'purchase', 'reserve', 'ship')));
-- name: trace.sentAttempt
WITH scope(tenant, job, sent) AS (VALUES (?, ?, ?)), events AS (SELECT e.attempt_id, e.occurred_ms FROM m_task_event AS e JOIN scope AS z ON ((e.tenant_id = z.tenant) AND (e.job_id = z.job) AND (e.occurred_ms <= z.sent))) SELECT DISTINCT attempt_id FROM events WHERE (occurred_ms = (SELECT MAX(occurred_ms) FROM events)) LIMIT 2;
-- name: trace.citationOwners
SELECT j.job_id FROM json_each(?) AS k CROSS JOIN m_job AS j WHERE ((j.tenant_id = ?) AND (j.job_id = k.value) AND (j.actor = ?) AND (j.space_id = ?)) LIMIT 2;
-- name: log.read
SELECT e.trace_id AS traceId, e.occurred_ms AS occurredMs, e.category, i.state FROM m_log_event AS e JOIN m_change_impact AS c USING (tenant_id, trace_id) JOIN m_incident AS i USING (tenant_id, impact_id) WHERE ((e.tenant_id = ?) AND (e.occurred_ms < ?)) ORDER BY e.occurred_ms DESC, e.trace_id LIMIT 100;
-- name: log.readAt
SELECT e.trace_id AS traceId, e.occurred_ms AS occurredMs, e.category, i.state FROM m_log_event AS e JOIN m_change_impact AS c USING (tenant_id, trace_id) JOIN m_incident AS i USING (tenant_id, impact_id) WHERE ((e.tenant_id = ?) AND (e.occurred_ms = ?)) ORDER BY e.trace_id;
-- name: log.export
SELECT e.trace_id AS traceId, e.occurred_ms AS occurredMs, e.category, i.state FROM m_log_event AS e JOIN m_change_impact AS c USING (tenant_id, trace_id) JOIN m_incident AS i USING (tenant_id, impact_id) WHERE ((e.tenant_id = ?) AND (e.trace_id = ?));
