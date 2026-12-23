-- name: apOpen
-- tenant team request job attempt applicant assignee hash basis opened expires now now
INSERT INTO m_approval_request(tenant_id,team_id,approval_id,job_id,attempt,stage_no,applicant,assignee,
 basis_hash,basis,opened_ms,expires_ms,created_ms,changed_ms)
VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?,?);

-- name: apPending
-- tenant team
SELECT r.approval_id,r.job_id,r.attempt,r.applicant,r.assignee,r.basis_hash,r.basis,r.opened_ms,r.expires_ms,r.state
FROM m_approval_request r JOIN m_job j USING(tenant_id,team_id,job_id)
WHERE r.tenant_id=? AND r.team_id=? AND r.state='pending' AND r.stage_no=1
 AND r.wait_id IS NULL AND r.step_id IS NULL AND j.current_attempt=r.attempt AND j.closed_ms IS NULL
ORDER BY r.expires_ms,r.approval_id;

-- name: apRequest
-- tenant team job request
SELECT approval_id,job_id,attempt,applicant,assignee,basis_hash,basis,opened_ms,expires_ms,state
FROM m_approval_request
WHERE tenant_id=? AND team_id=? AND job_id=? AND approval_id=?
 AND stage_no=1 AND wait_id IS NULL AND step_id IS NULL;

-- name: apRequired
-- tenant team job
SELECT 1 AS required FROM m_approval_request
WHERE tenant_id=? AND team_id=? AND job_id=? AND stage_no=1 AND wait_id IS NULL AND step_id IS NULL LIMIT 1;

-- name: apExecution
-- tenant team job attempt
SELECT r.approval_id,r.job_id,r.attempt,r.applicant,r.assignee,r.basis_hash,r.basis,r.opened_ms,r.expires_ms,
 r.proof_ref,r.decided_ms,c.command_id,c.expected_rev,c.request_hash,c.result_ref
FROM m_approval_request r JOIN m_task_command c USING(tenant_id,team_id,job_id,attempt,approval_id)
WHERE r.tenant_id=? AND r.team_id=? AND r.job_id=? AND r.attempt=?
 AND r.state='approved' AND r.stage_no=1 AND r.wait_id IS NULL AND r.step_id IS NULL
 AND c.actor=r.assignee AND c.action='approve';

-- name: apResolve
-- state proof decided changed tenant team job attempt request
UPDATE m_approval_request SET state=?,proof_ref=?,decided_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND approval_id=? AND state='pending'
 AND stage_no=1 AND wait_id IS NULL AND step_id IS NULL;

-- name: apWithdraw
-- proof now now tenant team job attempt
UPDATE m_approval_request SET state='cancelled',proof_ref=?,decided_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state='pending'
 AND stage_no=1 AND wait_id IS NULL AND step_id IS NULL;

-- name: apAvailable
-- tenant team job attempt
SELECT a.state,a.dc_path_kind FROM m_job_attempt a
WHERE a.tenant_id=? AND a.team_id=? AND a.job_id=? AND a.attempt=? AND a.claimed_ms IS NULL
 AND a.stop_requested=0 AND a.successor IS NULL
 AND NOT EXISTS (SELECT 1 FROM m_execution_run r WHERE r.tenant_id=a.tenant_id AND r.team_id=a.team_id AND r.job_id=a.job_id)
 AND NOT EXISTS (SELECT 1 FROM m_job_lease l WHERE l.tenant_id=a.tenant_id AND l.team_id=a.team_id AND l.job_id=a.job_id)
 AND NOT EXISTS (SELECT 1 FROM m_task_step t WHERE t.tenant_id=a.tenant_id AND t.team_id=a.team_id AND t.job_id=a.job_id)
 AND NOT EXISTS (SELECT 1 FROM m_job_wait w WHERE w.tenant_id=a.tenant_id AND w.team_id=a.team_id AND w.job_id=a.job_id)
 AND NOT EXISTS (SELECT 1 FROM m_finish_intent f WHERE f.tenant_id=a.tenant_id AND f.team_id=a.team_id AND f.job_id=a.job_id);

-- name: apState
-- state now tenant team job attempt prior
UPDATE m_job_attempt SET state=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state=?
 AND claimed_ms IS NULL AND finished_ms IS NULL AND stop_requested=0 AND dc_path_kind IS NULL;

-- name: apAdvance
-- now tenant team job attempt revision
UPDATE m_job SET rev=rev+1,changed_ms=? WHERE tenant_id=? AND team_id=? AND job_id=?
 AND current_attempt=? AND rev=? AND closed_ms IS NULL;

-- name: apTerminal
-- tenant team job attempt
SELECT a.dc_proof_ref FROM m_job_attempt a
JOIN m_task_event e USING(tenant_id,team_id,job_id,attempt)
JOIN m_answer_snapshot s USING(tenant_id,team_id,job_id,attempt)
JOIN m_outbox o ON o.tenant_id=a.tenant_id AND o.team_id=a.team_id AND o.topic='job.closed'
 AND o.aggregate_key=a.job_id AND o.version_no=a.attempt AND o.destination='inbox'
WHERE a.tenant_id=? AND a.team_id=? AND a.job_id=? AND a.attempt=? AND a.dc_path_kind='unclaimed'
 AND a.state IN ('rejected','cancelled','error') AND a.finished_ms IS NOT NULL AND a.successor IS NULL
 AND e.seq=a.dc_final_seq AND e.event_type='closed' AND s.state='blocked';

-- name: apAttempt
-- tenant team job attempt now now
INSERT INTO m_job_attempt(tenant_id,team_id,job_id,attempt,state,created_ms,changed_ms)
VALUES(?,?,?,?,'queued',?,?);

-- name: apReopen
-- now tenant team job oldAttempt revision
UPDATE m_job AS j SET current_attempt=current_attempt+1,rev=rev+1,closed_ms=NULL,changed_ms=?
WHERE tenant_id=? AND team_id=? AND job_id=? AND current_attempt=? AND rev=? AND closed_ms IS NOT NULL
 AND EXISTS(SELECT 1 FROM m_conversation c WHERE c.tenant_id=j.tenant_id AND c.team_id=j.team_id
   AND c.session_id=j.session_id AND c.state='open' AND c.current_round=j.round_no)
 AND NOT EXISTS(SELECT 1 FROM m_job other WHERE other.tenant_id=j.tenant_id AND other.team_id=j.team_id
   AND other.session_id=j.session_id AND other.closed_ms IS NULL);

-- name: apCommand
-- tenant team actor command
SELECT job_id,attempt,approval_id,request_hash,result_ref FROM m_task_command
WHERE tenant_id=? AND team_id=? AND actor=? AND command_id=?;

-- name: apReceipt
-- tenant team actor command job attempt action approval revision digest result now
INSERT INTO m_task_command(tenant_id,team_id,actor,command_id,job_id,attempt,action,approval_id,
 expected_rev,request_hash,result_ref,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?);
