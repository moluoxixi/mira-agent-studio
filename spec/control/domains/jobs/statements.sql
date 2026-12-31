-- name: chat.create
INSERT INTO m_conversation(tenant_id, session_id, actor, space_id, channel, round, latest_job, created_ms) VALUES (?, ?, ?, ?, ?, 1, ?, ?);
-- name: chat.bind
INSERT INTO m_session_binding(tenant_id, session_id, basis_id, grant_rev, agent_id, version, identity_epoch, membership_epoch, purpose, payer, fields, environment_id, environment_rev, choice_kind, choice_revision, pilot_expires_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: chat.get
SELECT s.tenant_id, s.session_id, s.basis_id, s.grant_rev, s.agent_id, s.version, s.identity_epoch, s.membership_epoch, s.purpose, s.payer, s.fields, s.environment_id, s.environment_rev, s.choice_kind, s.choice_revision, s.pilot_expires_ms, c.actor, c.space_id, c.channel, c.round, c.latest_job FROM m_session_binding AS s JOIN m_conversation AS c USING (tenant_id, session_id) WHERE ((s.tenant_id = ?) AND (s.session_id = ?));
-- name: chat.forJobs
SELECT s.tenant_id, s.session_id, s.basis_id, s.grant_rev, s.agent_id, s.version, s.identity_epoch, s.membership_epoch, s.purpose, s.payer, s.fields, s.environment_id, s.environment_rev, s.choice_kind, s.choice_revision, s.pilot_expires_ms, c.actor, c.space_id, c.channel, c.round, c.latest_job FROM m_session_binding AS s JOIN m_conversation AS c USING (tenant_id, session_id) WHERE ((s.tenant_id = ?) AND (c.actor = ?) AND (c.space_id IS ?) AND (s.session_id IN (SELECT value FROM json_each(?)))) LIMIT 100;
-- name: chat.advance
UPDATE m_conversation SET round = (round + 1), latest_job = ? WHERE ((tenant_id = ?) AND (session_id = ?) AND (round = ?) AND (actor = ?));
-- name: job.new
INSERT INTO m_job(tenant_id, job_id, session_id, actor, space_id, agent_id, version, basis_id, attempt_id, state, revision, created_ms, updated_ms, round, channel, authority_id, tool, last_seq, first_seq, due_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, 1, ?);
-- name: job.get
SELECT tenant_id, job_id, session_id, actor, space_id, agent_id, version, basis_id, attempt_id, state, revision, created_ms, updated_ms, round, channel, authority_id, tool, last_seq, first_seq, due_ms FROM m_job WHERE ((tenant_id = ?) AND (job_id = ?));
-- name: job.byExecution
SELECT j.tenant_id, j.job_id, j.session_id, j.actor, j.space_id, j.agent_id, j.version, j.basis_id, j.attempt_id, j.state, j.revision, j.created_ms, j.updated_ms, j.round, j.channel, j.authority_id, j.tool, j.last_seq, j.first_seq, j.due_ms FROM m_job_attempt AS a JOIN m_job AS j USING (tenant_id, job_id, attempt_id) WHERE ((a.tenant_id = ?) AND (a.execution_id = ?));
-- name: job.execution
SELECT tenant_id, job_id, attempt_id, attempt_no, execution_id, state, retryable FROM m_job_attempt WHERE ((tenant_id = ?) AND (job_id = ?) AND (attempt_id = ?));
-- name: job.attempt
INSERT INTO m_job_attempt(tenant_id, job_id, attempt_id, attempt_no, execution_id, state, retryable) VALUES (?, ?, ?, ?, ?, ?, 0);
-- name: job.attemptState
UPDATE m_job_attempt SET state = ?, retryable = ? WHERE ((tenant_id = ?) AND (job_id = ?) AND (attempt_id = ?));
-- name: job.advance
UPDATE m_job SET state = ?, attempt_id = ?, revision = (revision + 1), updated_ms = ? WHERE ((tenant_id = ?) AND (job_id = ?) AND (revision = ?) AND (state = ?));
-- name: job.recent
SELECT tenant_id, job_id, session_id, actor, space_id, agent_id, version, basis_id, attempt_id, state, revision, created_ms, updated_ms, round, channel, authority_id, tool, last_seq, first_seq, due_ms FROM m_job WHERE ((tenant_id = ?) AND (actor = ?) AND (space_id IS ?)) ORDER BY updated_ms DESC, job_id LIMIT 100;
-- name: job.submit
INSERT INTO m_submission(tenant_id, actor, channel, submission_id, digest, job_id, receipt_id) VALUES (?, ?, ?, ?, ?, ?, ?);
-- name: job.original
SELECT tenant_id, actor, channel, submission_id, digest, job_id, receipt_id FROM m_submission WHERE ((tenant_id = ?) AND (actor = ?) AND (channel = ?) AND (submission_id = ?));
-- name: job.input
INSERT INTO m_runtime_input(tenant_id, job_id, ordinal, content_id, digest) VALUES (?, ?, ?, ?, ?);
-- name: job.inputs
SELECT tenant_id, job_id, ordinal, content_id, digest FROM m_runtime_input WHERE ((tenant_id = ?) AND (job_id = ?)) ORDER BY ordinal;
-- name: job.step
INSERT INTO m_task_step(tenant_id, job_id, step_id, kind, call_id, operation_id, state, revision) VALUES (?, ?, ?, ?, NULL, NULL, ?, 1);
-- name: job.changeStep
UPDATE m_task_step SET call_id = ?, operation_id = ?, state = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (job_id = ?) AND (step_id = ?) AND (revision = ?) AND ((call_id IS NULL) OR (call_id = ?)));
-- name: job.stepInfo
SELECT tenant_id, job_id, step_id, kind, call_id, operation_id, state, revision FROM m_task_step WHERE ((tenant_id = ?) AND (job_id = ?) AND (step_id = ?));
-- name: job.wait
INSERT INTO m_job_wait(tenant_id, job_id, step_id, entered_ms, reason, closed_ms) VALUES (?, ?, ?, ?, ?, NULL);
-- name: job.endWait
UPDATE m_job_wait SET closed_ms = ? WHERE ((tenant_id = ?) AND (job_id = ?) AND (closed_ms IS NULL));
-- name: job.command
INSERT INTO m_task_command(tenant_id, job_id, request_id, action, actor, expected_revision, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?);
-- name: job.upload
INSERT INTO m_file_asset(tenant_id, file_id, actor, space_id, membership_epoch, media_type, size_bytes, digest, content_id, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: job.file
SELECT tenant_id, file_id, actor, space_id, membership_epoch, media_type, size_bytes, digest, content_id, created_ms FROM m_file_asset WHERE ((tenant_id = ?) AND (file_id = ?));
-- name: job.attach
INSERT INTO m_file_use(tenant_id, job_id, file_id, ordinal, digest) VALUES (?, ?, ?, ?, ?);
-- name: job.files
SELECT tenant_id, job_id, file_id, ordinal, digest FROM m_file_use WHERE ((tenant_id = ?) AND (job_id = ?)) ORDER BY ordinal;
-- name: job.source
INSERT INTO m_source_stream(tenant_id, stream_id, stream_kind, start_seq) VALUES (?, ?, 'job', 1);
-- name: job.stream
INSERT INTO m_stream_attachment(tenant_id, stream_id, job_id, attached_ms) VALUES (?, ?, ?, ?);
-- name: job.item
INSERT INTO m_source_item(tenant_id, stream_id, source_seq, kind, occurred_ms) VALUES (?, ?, ?, ?, ?);
-- name: job.emit
INSERT INTO m_task_event(tenant_id, job_id, seq, attempt_id, type, occurred_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: job.sequence
UPDATE m_job SET last_seq = (last_seq + 1), first_seq = MAX(first_seq, (last_seq - 254)) WHERE ((tenant_id = ?) AND (job_id = ?) AND (last_seq = ?));
-- name: job.events
SELECT seq, attempt_id AS attemptId, type, occurred_ms AS occurredMs FROM m_task_event WHERE ((tenant_id = ?) AND (job_id = ?) AND (seq > ?)) ORDER BY seq LIMIT 64;
-- name: job.node
INSERT INTO m_node_stream(tenant_id, attempt_id, execution_id, request_digest, sent_ms) VALUES (?, ?, ?, ?, ?);
-- name: job.receipt
INSERT INTO m_node_receipt(tenant_id, attempt_id, answer_digest, received_ms) VALUES (?, ?, ?, ?);
-- name: job.snapshot
INSERT INTO m_answer_snapshot(tenant_id, job_id, attempt_id, content_id, digest, utf16_length, updated_ms, phase) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, job_id, attempt_id) DO UPDATE SET content_id = excluded.content_id, digest = excluded.digest, utf16_length = excluded.utf16_length, updated_ms = excluded.updated_ms, phase = excluded.phase WHERE ((phase = 'partial') AND (excluded.updated_ms > updated_ms));
-- name: job.dropPartial
DELETE FROM m_tenant_content WHERE ((tenant_id = ?) AND (content_id = ?) AND (purpose = 'answer'));
-- name: job.rebind
UPDATE m_job SET authority_id = ? WHERE ((tenant_id = ?) AND (job_id = ?) AND (actor = ?) AND (revision = ?));
-- name: job.answer
SELECT tenant_id, job_id, attempt_id, content_id, digest, utf16_length, updated_ms, phase FROM m_answer_snapshot WHERE ((tenant_id = ?) AND (job_id = ?) AND (attempt_id = ?));
-- name: job.basisImpact
SELECT COUNT(DISTINCT session_id) AS sessions, COUNT(*) FILTER (WHERE (NOT (state IN ('succeeded', 'failed', 'cancelled', 'rejected')))) AS unfinished_jobs FROM m_job WHERE ((tenant_id = ?) AND (basis_id = ?));
-- name: job.purchase
SELECT tenant_id, job_id, step_id, kind, call_id, operation_id, state, revision FROM m_task_step WHERE ((tenant_id = ?) AND (job_id = ?) AND (kind = 'purchase_fulfillment') AND (step_id IN ('purchase', 'reserve', 'ship'))) ORDER BY CASE step_id WHEN 'ship' THEN 3 WHEN 'reserve' THEN 2 WHEN 'purchase' THEN 1 ELSE 0 END DESC LIMIT 1;
-- name: job.fileUses
SELECT job_id FROM m_file_use WHERE ((tenant_id = ?) AND (file_id = ?));
-- name: job.history
SELECT tenant_id, job_id, session_id, actor, space_id, agent_id, version, basis_id, attempt_id, state, revision, created_ms, updated_ms, round, channel, authority_id, tool, last_seq, first_seq, due_ms FROM m_job WHERE ((tenant_id = ?) AND (session_id = ?) AND (actor = ?) AND (space_id IS ?) AND (round <= ?)) ORDER BY round;
-- name: job.subjects
SELECT JSON_GROUP_ARRAY(job_id) AS ids FROM m_job WHERE ((tenant_id = ?) AND (session_id = ?) AND (round <= ?) AND ((job_id = ?) OR (state = 'succeeded')));
-- name: model.jobImpact
SELECT COUNT(*) AS jobs, COUNT(CASE WHEN (NOT (j.state IN ('queued', 'running'))) THEN 1 ELSE NULL END) AS waiting FROM m_job AS j JOIN m_agent_release AS r USING (tenant_id, agent_id, version) WHERE ((j.tenant_id = ?) AND (r.model_id = ?) AND (r.model_ver = ?) AND (NOT (j.state IN ('succeeded', 'failed', 'cancelled', 'rejected'))));
-- name: job.readyCalls
SELECT j.job_id, s.call_id, j.tool FROM m_job AS j JOIN m_conversation AS v USING (tenant_id, session_id) JOIN m_task_step AS s USING (tenant_id, job_id) WHERE ((j.tenant_id = ?) AND (j.space_id = ?) AND (j.actor = ?) AND (j.job_id IN (SELECT value FROM json_each(?))) AND (j.state = 'ready') AND (v.latest_job = j.job_id) AND (s.step_id = 'tool') AND (s.state = 'ready') AND (s.call_id IS NOT NULL) AND (j.tool IS NOT NULL));
-- name: enterprise.todo
SELECT job_id, tool, state FROM m_job WHERE ((tenant_id = ?) AND (space_id = ?) AND (actor = ?) AND (channel = 'chat') AND (tool IS NOT NULL) AND (due_ms <= ?) AND ((state IN ('waiting', 'confirm', 'ready', 'interaction_required', 'enterprise_pending', 'unknown', 'receipt')) OR ((state = 'failed') AND (tool = 'purchase_fulfillment')))) ORDER BY updated_ms DESC, job_id;
-- name: job.recipient
SELECT tenant_id, job_id, revision, delivery_id, recipient, identity_epoch, membership_epoch, created_ms FROM m_job_recipient WHERE ((tenant_id = ?) AND (job_id = ?)) ORDER BY revision DESC LIMIT 1;
-- name: job.deliver
INSERT INTO m_job_recipient(tenant_id, job_id, revision, delivery_id, recipient, identity_epoch, membership_epoch, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
-- name: job.received
SELECT r.tenant_id, r.job_id, r.revision, r.delivery_id, r.recipient, r.identity_epoch, r.membership_epoch, r.created_ms FROM m_job_recipient AS r JOIN m_job AS j USING (tenant_id, job_id) WHERE ((r.tenant_id = ?) AND (r.recipient = ?) AND (j.space_id = ?) AND (r.delivery_id = ?) AND (j.state = 'succeeded') AND (r.revision = (SELECT MAX(revision) FROM m_job_recipient WHERE ((tenant_id = r.tenant_id) AND (job_id = r.job_id)))));
-- name: job.inbox
SELECT r.tenant_id, r.job_id, r.revision, r.delivery_id, r.recipient, r.identity_epoch, r.membership_epoch, r.created_ms FROM m_job_recipient AS r JOIN m_job AS j USING (tenant_id, job_id) WHERE ((r.tenant_id = ?) AND (r.recipient = ?) AND (j.space_id = ?) AND (r.delivery_id > ?) AND (j.state = 'succeeded') AND (r.revision = (SELECT MAX(revision) FROM m_job_recipient WHERE ((tenant_id = r.tenant_id) AND (job_id = r.job_id))))) ORDER BY r.delivery_id LIMIT 100;
