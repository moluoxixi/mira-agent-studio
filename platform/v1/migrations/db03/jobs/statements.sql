-- name: chat.create
INSERT INTO m_conversation VALUES(?,?,?,?,?,1,?,?);
-- name: chat.bind
INSERT INTO m_session_binding VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);
-- name: chat.get
SELECT s.*,c.actor,c.space_id,c.channel,c.round,c.latest_job FROM m_session_binding s JOIN m_conversation c USING(tenant_id,session_id)
 WHERE s.tenant_id=? AND s.session_id=?;
-- name: chat.advance
UPDATE m_conversation SET round=round+1,latest_job=? WHERE tenant_id=? AND session_id=? AND round=? AND actor=?;
-- name: job.new
INSERT INTO m_job VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,0,1,?);
-- name: job.get
SELECT * FROM m_job WHERE tenant_id=? AND job_id=?;
-- name: job.byExecution
SELECT j.*,a.attempt_no FROM m_job_attempt a JOIN m_job j USING(tenant_id,job_id,attempt_id)
 WHERE a.tenant_id=? AND a.execution_id=?;
-- name: job.execution
SELECT * FROM m_job_attempt WHERE tenant_id=? AND job_id=? AND attempt_id=?;
-- name: job.attempt
INSERT INTO m_job_attempt VALUES(?,?,?,?,?,?,0);
-- name: job.attemptState
UPDATE m_job_attempt SET state=?,retryable=? WHERE tenant_id=? AND job_id=? AND attempt_id=?;
-- name: job.advance
UPDATE m_job SET state=?,attempt_id=?,revision=revision+1,updated_ms=?
 WHERE tenant_id=? AND job_id=? AND revision=? AND state=?;
-- name: job.recent
SELECT * FROM m_job WHERE tenant_id=? AND actor=? AND space_id IS ? ORDER BY updated_ms DESC,job_id LIMIT 100;
-- name: job.submit
INSERT INTO m_submission VALUES(?,?,?,?,?,?,?);
-- name: job.original
SELECT * FROM m_submission WHERE tenant_id=? AND actor=? AND channel=? AND submission_id=?;
-- name: job.input
INSERT INTO m_runtime_input VALUES(?,?,?,?,?);
-- name: job.inputs
SELECT * FROM m_runtime_input WHERE tenant_id=? AND job_id=? ORDER BY ordinal;
-- name: job.step
INSERT INTO m_task_step VALUES(?,?,?, ?,NULL,NULL,?,1);
-- name: job.changeStep
UPDATE m_task_step SET call_id=?,operation_id=?,state=?,revision=revision+1
 WHERE tenant_id=? AND job_id=? AND step_id=? AND revision=? AND (call_id IS NULL OR call_id=?);
-- name: job.stepInfo
SELECT * FROM m_task_step WHERE tenant_id=? AND job_id=? AND step_id=?;
-- name: job.wait
INSERT INTO m_job_wait VALUES(?,?,?,?,?,NULL);
-- name: job.endWait
UPDATE m_job_wait SET closed_ms=? WHERE tenant_id=? AND job_id=? AND closed_ms IS NULL;
-- name: job.command
INSERT INTO m_task_command VALUES(?,?,?,?,?,?,?);
-- name: job.upload
INSERT INTO m_file_asset VALUES(?,?,?,?,?,?,?,?,?,?);
-- name: job.file
SELECT * FROM m_file_asset WHERE tenant_id=? AND file_id=?;
-- name: job.attach
INSERT INTO m_file_use VALUES(?,?,?,?,?);
-- name: job.files
SELECT * FROM m_file_use WHERE tenant_id=? AND job_id=? ORDER BY ordinal;
-- name: job.source
INSERT INTO m_source_stream VALUES(?,?,'job',1);
-- name: job.stream
INSERT INTO m_stream_attachment VALUES(?,?,?,?);
-- name: job.item
INSERT INTO m_source_item VALUES(?,?,?,?,?);
-- name: job.emit
INSERT INTO m_task_event VALUES(?,?,?,?,?,?);
-- name: job.sequence
UPDATE m_job SET last_seq=last_seq+1,first_seq=MAX(first_seq,last_seq-254) WHERE tenant_id=? AND job_id=? AND last_seq=?;
-- name: job.events
SELECT seq,attempt_id AS attemptId,type,occurred_ms AS occurredMs FROM m_task_event WHERE tenant_id=? AND job_id=? AND seq>? ORDER BY seq LIMIT 64;
-- name: job.node
INSERT INTO m_node_stream VALUES(?,?,?,?,?);
-- name: job.started
SELECT * FROM m_node_stream WHERE tenant_id=? AND attempt_id=?;
-- name: job.receipt
INSERT INTO m_node_receipt VALUES(?,?,?,?);
-- name: job.snapshot
INSERT INTO m_answer_snapshot VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(tenant_id,job_id,attempt_id) DO UPDATE SET
 content_id=excluded.content_id,digest=excluded.digest,utf16_length=excluded.utf16_length,
 updated_ms=excluded.updated_ms,phase=excluded.phase
 WHERE phase='partial' AND excluded.updated_ms>updated_ms;
-- name: job.dropPartial
DELETE FROM m_tenant_content WHERE tenant_id=? AND content_id=? AND purpose='answer';
-- name: job.rebind
UPDATE m_job SET authority_id=? WHERE tenant_id=? AND job_id=? AND actor=? AND revision=?;
-- name: job.answer
SELECT * FROM m_answer_snapshot WHERE tenant_id=? AND job_id=? AND attempt_id=?;
-- name: job.basisImpact
SELECT count(DISTINCT session_id) AS sessions,
 count(*) FILTER(WHERE state NOT IN ('succeeded','failed','cancelled','rejected')) AS unfinished_jobs
 FROM m_job WHERE tenant_id=? AND basis_id=?;
-- name: job.purchase
SELECT * FROM m_task_step WHERE tenant_id=? AND job_id=? AND kind='purchase_fulfillment' AND step_id IN('purchase','reserve','ship')
 ORDER BY CASE step_id WHEN 'ship' THEN 3 WHEN 'reserve' THEN 2 WHEN 'purchase' THEN 1 ELSE 0 END DESC LIMIT 1;
-- name: job.fileUses
SELECT job_id FROM m_file_use WHERE tenant_id=? AND file_id=?;
-- name: job.history
SELECT * FROM m_job WHERE tenant_id=? AND session_id=? AND actor=? AND space_id IS ? AND round<=? ORDER BY round;
-- name: job.subjects
SELECT json_group_array(job_id) AS ids FROM m_job WHERE tenant_id=? AND session_id=? AND round<=?
 AND (job_id=? OR state='succeeded');

-- name: model.jobImpact
SELECT COUNT(*) AS jobs,COUNT(CASE WHEN j.state NOT IN('queued','running') THEN 1 END) AS waiting
 FROM m_job j JOIN m_agent_release r USING(tenant_id,agent_id,version)
 WHERE j.tenant_id=? AND r.model_id=? AND r.model_ver=? AND j.state NOT IN('succeeded','failed','cancelled','rejected');
-- name: enterprise.todo
SELECT job_id,tool,state FROM m_job
WHERE tenant_id=? AND space_id=? AND actor=? AND channel='chat' AND tool IS NOT NULL AND due_ms<=?
 AND (state IN ('waiting','confirm','ready','interaction_required','enterprise_pending','unknown','receipt')
 OR (state='failed' AND tool='purchase_fulfillment'))
ORDER BY updated_ms DESC,job_id;
-- name: job.recipient
SELECT * FROM m_job_recipient WHERE tenant_id=? AND job_id=? ORDER BY revision DESC LIMIT 1;
-- name: job.deliver
INSERT INTO m_job_recipient(tenant_id,job_id,revision,delivery_id,recipient,identity_epoch,membership_epoch,created_ms)
VALUES(?,?,?,?,?,?,?,?);
-- name: job.received
SELECT r.* FROM m_job_recipient r JOIN m_job j USING(tenant_id,job_id)
 WHERE r.tenant_id=? AND r.recipient=? AND j.space_id=? AND r.delivery_id=? AND j.state='succeeded'
 AND r.revision=(SELECT MAX(revision) FROM m_job_recipient WHERE tenant_id=r.tenant_id AND job_id=r.job_id);
-- name: job.inbox
SELECT r.* FROM m_job_recipient r JOIN m_job j USING(tenant_id,job_id)
 WHERE r.tenant_id=? AND r.recipient=? AND j.space_id=? AND r.delivery_id>? AND j.state='succeeded'
 AND r.revision=(SELECT MAX(revision) FROM m_job_recipient WHERE tenant_id=r.tenant_id AND job_id=r.job_id)
 ORDER BY r.delivery_id LIMIT 100;
