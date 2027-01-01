-- name: staff.get
SELECT tenant_id, space_id, staff_id, principal_id, title, supervisor, supervisor_epoch, supervisor_membership, state, hired_case, revision, created_ms, updated_ms FROM m_staff WHERE ((tenant_id = ?) AND (space_id = ?) AND (staff_id = ?));
-- name: staff.list
SELECT tenant_id, space_id, staff_id, principal_id, title, supervisor, supervisor_epoch, supervisor_membership, state, hired_case, revision, created_ms, updated_ms FROM m_staff WHERE ((tenant_id = ?) AND (space_id = ?)) ORDER BY staff_id;
-- name: staff.create
INSERT INTO m_staff(tenant_id, space_id, staff_id, principal_id, title, supervisor, supervisor_epoch, supervisor_membership, state, hired_case, revision, created_ms, updated_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'trial', NULL, 1, ?, ?);
-- name: staff.state
UPDATE m_staff SET state = ?, hired_case = COALESCE(?, hired_case), revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (staff_id = ?) AND (revision = ?));
-- name: staff.transfer
UPDATE m_staff SET state = 'paused', supervisor = ?, supervisor_epoch = ?, supervisor_membership = ?, revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (staff_id = ?) AND (revision = ?));
-- name: staff.stop
UPDATE m_staff_assignment SET state = 'revoked', revision = (revision + 1) WHERE ((tenant_id = ?) AND (staff_id = ?) AND (state <> 'revoked'));
-- name: staff.pause
UPDATE m_staff_trigger SET enabled = 0, last_decision = 'paused' WHERE ((tenant_id = ?) AND (staff_id = ?) AND (superseded_ms IS NULL) AND (enabled = 1));
-- name: staff.takeover
UPDATE m_staff_case SET state = 'human', updated_ms = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (staff_id = ?) AND (NOT (state IN ('closed', 'cancelled', 'human'))) AND (private_owner IS NULL));
-- name: staff.expireCases
UPDATE m_staff_case SET state = CASE WHEN (private_owner IS NULL) THEN 'human' ELSE 'cancelled' END, updated_ms = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (NOT (state IN ('closed', 'cancelled'))) AND ((state <> 'human') OR (private_owner IS NOT NULL)) AND EXISTS (SELECT 1 AS present FROM m_staff_assignment AS a WHERE ((a.tenant_id = m_staff_case.tenant_id) AND (a.assignment_id = m_staff_case.assignment_id) AND ((a.state = 'revoked') OR (a.expires_ms <= ?)))));
-- name: staff.overdueCases
UPDATE m_staff_case SET state = 'human', updated_ms = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (NOT (state IN ('closed', 'cancelled', 'human'))) AND (due_ms <= ?));
-- name: staff.assign
INSERT INTO m_staff_assignment(tenant_id, assignment_id, staff_id, space_id, mode, principal_id, identity_epoch, membership_epoch, supervisor, basis_id, agent_id, version, grant_rev, contract_hash, creator, revision, state, valid_from, expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'current', ?, ?);
-- name: staff.replace
UPDATE m_staff_assignment SET state = 'superseded' WHERE ((tenant_id = ?) AND (staff_id = ?) AND (mode = ?) AND (principal_id = ?) AND (agent_id = ?) AND (state = 'current'));
-- name: staff.assignment
SELECT tenant_id, assignment_id, staff_id, space_id, mode, principal_id, identity_epoch, membership_epoch, supervisor, basis_id, agent_id, version, grant_rev, contract_hash, creator, revision, state, valid_from, expires_ms FROM m_staff_assignment WHERE ((tenant_id = ?) AND (assignment_id = ?) AND (space_id = ?));
-- name: staff.assignments
SELECT tenant_id, assignment_id, staff_id, space_id, mode, principal_id, identity_epoch, membership_epoch, supervisor, basis_id, agent_id, version, grant_rev, contract_hash, creator, revision, state, valid_from, expires_ms FROM m_staff_assignment WHERE ((tenant_id = ?) AND (staff_id = ?) AND (state = 'current') AND (expires_ms > ?)) ORDER BY assignment_id;
-- name: staff.open
INSERT INTO m_staff_case(tenant_id, space_id, staff_id, case_id, assignment_id, initiator, private_owner, trial, state, revision, due_ms, created_ms, updated_ms, verified_job, verified_by, verified_digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'working', 1, ?, ?, ?, NULL, NULL, NULL);
-- name: staff.case
SELECT tenant_id, space_id, staff_id, case_id, assignment_id, initiator, private_owner, trial, state, revision, due_ms, created_ms, updated_ms, verified_job, verified_by, verified_digest FROM m_staff_case WHERE ((tenant_id = ?) AND (space_id = ?) AND (case_id = ?));
-- name: staff.cases
SELECT tenant_id, space_id, staff_id, case_id, assignment_id, initiator, private_owner, trial, state, revision, due_ms, created_ms, updated_ms, verified_job, verified_by, verified_digest FROM m_staff_case WHERE ((tenant_id = ?) AND (staff_id = ?) AND ((private_owner IS NULL) OR (private_owner = ?))) ORDER BY created_ms DESC, case_id;
-- name: staff.advance
UPDATE m_staff_case SET state = ?, updated_ms = ?, verified_job = ?, verified_by = ?, verified_digest = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (case_id = ?) AND (revision = ?) AND (NOT (state IN ('closed', 'cancelled'))));
-- name: staff.round
INSERT INTO m_case_job(tenant_id, staff_id, case_id, round, job_id, assignment_id, memory_selection, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: staff.rounds
SELECT tenant_id, staff_id, case_id, round, job_id, assignment_id, memory_selection, created_ms FROM m_case_job WHERE ((tenant_id = ?) AND (case_id = ?)) ORDER BY round;
-- name: staff.selected
SELECT j.staff_id, j.assignment_id, j.memory_selection, c.private_owner, c.state, c.due_ms, c.case_id, c.trial FROM m_case_job AS j JOIN m_staff_case AS c USING (tenant_id, staff_id, case_id) WHERE ((j.tenant_id = ?) AND (j.job_id = ?) AND (c.space_id = ?));
-- name: staff.action
INSERT INTO m_case_action(tenant_id, case_id, action_id, actor, action, job_id, content_id, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: staff.actions
SELECT actor, action, job_id, created_ms, content_id FROM m_case_action WHERE ((tenant_id = ?) AND (case_id = ?)) ORDER BY created_ms, action_id;
-- name: staff.memory
SELECT tenant_id, staff_id, memory_id, revision, private_owner, actor, pinned, state, content_id, changed_ms FROM m_staff_memory WHERE ((tenant_id = ?) AND (staff_id = ?) AND (memory_id = ?)) ORDER BY revision DESC LIMIT 1;
-- name: staff.activeSelections
SELECT c.case_id, c.revision, j.memory_selection FROM m_staff_case AS c JOIN m_case_job AS j USING (tenant_id, staff_id, case_id) WHERE ((c.tenant_id = ?) AND (c.staff_id = ?) AND (c.private_owner IS ?) AND (c.state = 'working') AND (j.round = (SELECT MAX(r.round) FROM m_case_job AS r WHERE ((r.tenant_id = c.tenant_id) AND (r.case_id = c.case_id)))));
-- name: staff.memories
SELECT tenant_id, staff_id, memory_id, revision, private_owner, actor, pinned, state, content_id, changed_ms FROM m_staff_memory WHERE ((tenant_id = ?) AND (staff_id = ?) AND (private_owner IS ?) AND (state = 'current')) ORDER BY pinned DESC, changed_ms DESC, memory_id;
-- name: staff.saveMemory
INSERT INTO m_staff_memory(tenant_id, staff_id, memory_id, revision, private_owner, actor, pinned, state, content_id, changed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: staff.archiveMemory
UPDATE m_staff_memory SET state = 'past' WHERE ((tenant_id = ?) AND (staff_id = ?) AND (memory_id = ?) AND (revision = ?) AND (state = 'current'));
-- name: staff.plan
SELECT tenant_id, space_id, staff_id, plan_id, revision, assignment_id, author, recipient, kind, source, enabled, effective_ms, superseded_ms, next_due, last_slot, last_decision, body_id FROM m_staff_trigger WHERE ((tenant_id = ?) AND (space_id = ?) AND (plan_id = ?) AND (superseded_ms IS NULL));
-- name: staff.plans
SELECT tenant_id, space_id, staff_id, plan_id, revision, assignment_id, author, recipient, kind, source, enabled, effective_ms, superseded_ms, next_due, last_slot, last_decision, body_id FROM m_staff_trigger WHERE ((tenant_id = ?) AND (staff_id = ?) AND (superseded_ms IS NULL)) ORDER BY plan_id;
-- name: staff.due
SELECT tenant_id, space_id, staff_id, plan_id, revision, assignment_id, author, recipient, kind, source, enabled, effective_ms, superseded_ms, next_due, last_slot, last_decision, body_id FROM m_staff_trigger WHERE ((tenant_id = ?) AND (superseded_ms IS NULL) AND (enabled = 1) AND (next_due <= ?)) ORDER BY next_due, plan_id LIMIT 32;
-- name: staff.beginPlan
INSERT INTO m_staff_trigger(tenant_id, space_id, staff_id, plan_id, revision, assignment_id, author, recipient, kind, source, enabled, effective_ms, superseded_ms, next_due, last_slot, last_decision, body_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?);
-- name: staff.endPlan
UPDATE m_staff_trigger SET superseded_ms = ? WHERE ((tenant_id = ?) AND (plan_id = ?) AND (revision = ?) AND (superseded_ms IS NULL));
-- name: staff.cursor
UPDATE m_staff_trigger SET last_slot = ?, next_due = ?, last_decision = ? WHERE ((tenant_id = ?) AND (plan_id = ?) AND (revision = ?) AND (superseded_ms IS NULL) AND (enabled = 1));
-- name: staff.skipped
SELECT 1 AS present FROM m_staff_trigger WHERE ((tenant_id = ?) AND (staff_id = ?) AND (plan_id = ?) AND (source = 'clock') AND (last_slot = ?) AND (last_decision = 'skipped')) LIMIT 1;
-- name: staff.suspendPlan
UPDATE m_staff_trigger SET enabled = 0, last_decision = ? WHERE ((tenant_id = ?) AND (plan_id = ?) AND (revision = ?) AND (superseded_ms IS NULL) AND (enabled = 1));
-- name: staff.receipt
SELECT tenant_id, staff_id, plan_id, plan_revision, source, event_ref, operation_key, input_digest, case_id, job_id, due_ms, created_ms FROM m_trigger_receipt WHERE ((tenant_id = ?) AND (staff_id = ?) AND (plan_id = ?) AND (source = ?) AND (event_ref = ?));
-- name: staff.accept
INSERT INTO m_trigger_receipt(tenant_id, staff_id, plan_id, plan_revision, source, event_ref, operation_key, input_digest, case_id, job_id, due_ms, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: staff.revoke
UPDATE m_staff_assignment SET state = 'revoked', revision = (revision + 1) WHERE ((tenant_id = ?) AND (assignment_id = ?) AND (state <> 'revoked'));
-- name: staff.stopPlan
UPDATE m_staff_trigger SET enabled = 0, last_decision = 'revoked' WHERE ((tenant_id = ?) AND (assignment_id = ?) AND (superseded_ms IS NULL));
-- name: staff.openWork
SELECT 1 AS present FROM m_staff_case WHERE ((tenant_id = ?) AND (staff_id = ?) AND (NOT (state IN ('closed', 'cancelled')))) LIMIT 1;
-- name: staff.transferPlans
SELECT p.plan_id, p.revision, p.enabled FROM m_staff_trigger AS p JOIN m_staff_assignment AS a USING (tenant_id, assignment_id) WHERE ((p.tenant_id = ?) AND (p.staff_id = ?) AND (p.superseded_ms IS NULL) AND (a.mode = 'position')) ORDER BY p.plan_id;
-- name: staff.closePrivate
UPDATE m_staff_case SET state = 'cancelled', revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (staff_id = ?) AND (private_owner IS NOT NULL) AND (NOT (state IN ('closed', 'cancelled'))));
-- name: staff.expirePlans
UPDATE m_staff_trigger SET enabled = 0, last_decision = 'review_required' WHERE ((tenant_id = ?) AND (enabled = 1) AND (superseded_ms IS NULL) AND EXISTS (SELECT 1 AS present FROM m_staff_assignment AS a WHERE ((a.tenant_id = m_staff_trigger.tenant_id) AND (a.assignment_id = m_staff_trigger.assignment_id) AND ((a.state <> 'current') OR (a.expires_ms <= ?)))));
-- name: staff.inventoryJob
SELECT j.space_id, j.state, r.assignment_id FROM m_case_job AS r JOIN m_job AS j USING (tenant_id, job_id) JOIN m_staff_case AS c ON ((c.tenant_id = r.tenant_id) AND (c.case_id = r.case_id)) WHERE ((j.tenant_id = ?) AND (j.job_id = ?) AND (j.channel = 'staff') AND (j.tool = 'stock_lookup') AND (c.state = 'working') AND (j.state IN ('waiting', 'ready', 'receipt')));
-- name: staff.inventoryDue
SELECT j.job_id FROM m_case_job AS r JOIN m_job AS j USING (tenant_id, job_id) JOIN m_staff_case AS c ON ((c.tenant_id = r.tenant_id) AND (c.case_id = r.case_id)) WHERE ((j.tenant_id = ?) AND (j.channel = 'staff') AND (j.tool = 'stock_lookup') AND (c.state = 'working') AND (j.state IN ('waiting', 'ready', 'receipt'))) ORDER BY j.updated_ms, j.job_id LIMIT 16;
-- name: staff.inventoryReview
UPDATE m_staff_case SET state = 'human', revision = (revision + 1), updated_ms = ? WHERE (((tenant_id, case_id) IN (SELECT tenant_id, case_id FROM m_case_job WHERE ((tenant_id = ?) AND (job_id = ?)))) AND (state = 'working'));
-- name: staff.inventorySuspend
UPDATE m_staff_trigger SET enabled = 0, last_decision = 'review_required' WHERE (((tenant_id, plan_id, revision) IN (SELECT tenant_id, plan_id, plan_revision FROM m_trigger_receipt WHERE ((tenant_id = ?) AND (job_id = ?)))) AND (superseded_ms IS NULL));
-- name: recovery.memory
WITH scope(tenant_id, category, cutoff) AS (VALUES (?, ?, ?)), refs AS (SELECT r.content_id AS ref FROM m_staff_memory AS r JOIN scope USING (tenant_id)) SELECT c.content_id AS object_id, c.content_id, c.purpose, c.digest, c.created_ms, (COUNT(refs.ref) > 0) AS bound, (COUNT(refs.ref) > 1) AS shared FROM m_tenant_content AS c JOIN scope USING (tenant_id) LEFT JOIN refs ON (refs.ref = c.content_id) WHERE ((c.created_ms <= scope.cutoff) AND (LENGTH(c.payload) > 0) AND ((scope.category = 'memories') AND (c.purpose = 'staff.memory'))) GROUP BY c.content_id ORDER BY c.content_id;
-- name: model.planImpact
SELECT COUNT(*) AS plans FROM m_staff_trigger AS t JOIN m_staff_assignment AS a USING (tenant_id, staff_id, assignment_id) JOIN m_agent_release AS r USING (tenant_id, agent_id, version) WHERE ((t.tenant_id = ?) AND (r.model_id = ?) AND (r.model_ver = ?) AND (t.enabled = 1) AND (t.superseded_ms IS NULL) AND (a.state = 'current') AND (a.expires_ms > ?));
-- name: staff.skipSlot
INSERT INTO m_staff_skipped_slot(tenant_id, staff_id, plan_id, plan_revision, due_ms, recorded_ms, reason) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: staff.priorSkip
SELECT reason FROM m_staff_skipped_slot WHERE ((tenant_id = ?) AND (staff_id = ?) AND (plan_id = ?) AND (due_ms = ?));
-- name: staff.skips
SELECT COUNT(*) AS skippedCount, MAX(due_ms) AS lastSkippedMs FROM m_staff_skipped_slot WHERE ((tenant_id = ?) AND (staff_id = ?) AND (plan_id = ?));
-- name: staff.currentRound
SELECT job_id, memory_selection FROM m_case_job WHERE ((tenant_id = ?) AND (case_id = ?)) ORDER BY round DESC LIMIT 1;
-- name: staff.costVersions
SELECT tenant_id, space_id, staff_id, baseline_ver, sample_from, sample_to, sample_count, duration_ms, reviewer, reviewed_ms, proof_ref, created_ms FROM m_staff_cost_baseline WHERE ((tenant_id = ?) AND (space_id = ?) AND (staff_id = ?)) ORDER BY baseline_ver DESC;
-- name: staff.costVersion
SELECT COALESCE(MAX(baseline_ver), 0) AS ver FROM m_staff_cost_baseline WHERE ((tenant_id = ?) AND (space_id = ?) AND (staff_id = ?));
-- name: staff.costRecord
INSERT INTO m_staff_cost_baseline(tenant_id, space_id, staff_id, baseline_ver, sample_from, sample_to, sample_count, duration_ms, reviewer, reviewed_ms, proof_ref, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: staff.costReview
UPDATE m_staff_case_measure SET review_ms = ? WHERE ((tenant_id = ?) AND (space_id = ?) AND (staff_id = ?) AND (case_id = ?) AND (review_ms IS NULL));
-- name: staff.costMeasure
SELECT x.baseline_ver, x.review_ms, b.duration_ms FROM m_staff_case_measure AS x LEFT JOIN m_staff_cost_baseline AS b USING (tenant_id, space_id, staff_id, baseline_ver) WHERE ((x.tenant_id = ?) AND (x.space_id = ?) AND (x.staff_id = ?) AND (x.case_id = ?));
-- name: staff.costMain
WITH attempts AS (SELECT tenant_id, attempt_id, execution_id FROM m_job_attempt WHERE ((tenant_id = ?) AND (job_id = ?))) SELECT d.origin AS origin, (d.state IN ('sent', 'unknown')) AS uncertain FROM attempts AS a JOIN m_model_delivery AS d ON ((d.tenant_id = a.tenant_id) AND (d.origin = ('job-' || a.attempt_id))) UNION SELECT i.resource_key AS origin, 0 AS uncertain FROM attempts AS a JOIN m_execution_run AS e ON ((e.tenant_id = a.tenant_id) AND (e.job_id = a.execution_id)) JOIN m_runtime_instance AS i ON ((i.tenant_id = e.tenant_id) AND (i.space_id = e.space_id) AND (i.run_id = e.run_id)) WHERE (i.acquired_epoch = 1);
