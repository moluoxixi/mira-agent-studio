-- name: ndIntent
-- tenant team job run requestHash now now
INSERT INTO m_task_step(tenant_id,team_id,job_id,step_id,ordinal,kind,request_hash,state,created_ms,changed_ms)
VALUES(?,?,?,?,1,'retrieval',?,'sent',?,?);

-- name: ndStep
-- tenant team job run
SELECT request_hash,state,result_id,proof_ref FROM m_task_step
WHERE tenant_id=? AND team_id=? AND job_id=? AND step_id=? AND ordinal=1 AND kind='retrieval';

-- name: ndAccept
-- content digest now tenant team job run
UPDATE m_task_step SET state='confirmed',result_id=?,proof_ref=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND step_id=? AND ordinal=1 AND kind='retrieval' AND state='sent';

-- name: ndReject
-- now tenant team job run
UPDATE m_task_step SET state='rejected',changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND step_id=? AND ordinal=1 AND kind='retrieval' AND state='sent';

-- name: ndRetrieval
-- tenant team run actor
SELECT u.retrieval_id,u.result,u.access_rev,a.rev,u.binding_id,u.product,b.mode,a.state FROM m_knowledge_use u
JOIN m_kb_access a USING(tenant_id,binding_id)
JOIN m_kb_binding b USING(tenant_id,binding_id)
WHERE u.tenant_id=? AND u.team_id=? AND u.run_id=? AND u.actor=? AND u.purpose='query';

-- name: ndSources
-- tenant team retrieval
SELECT excerpt_id FROM m_citation WHERE tenant_id=? AND team_id=? AND retrieval_id=? ORDER BY position;

-- name: ndAnswer
-- tenant team job actor
SELECT s.body_id,s.utf16_end,s.prefix_hash,r.run_id,j.session_id,j.round_no
FROM m_answer_snapshot s JOIN m_job j USING(tenant_id,team_id,job_id)
JOIN m_job_attempt a USING(tenant_id,team_id,job_id,attempt)
JOIN m_execution_run r USING(tenant_id,team_id,job_id,attempt)
JOIN m_conversation c ON c.tenant_id=j.tenant_id AND c.team_id=j.team_id AND c.session_id=j.session_id
WHERE j.tenant_id=? AND j.team_id=? AND j.job_id=? AND c.owner_id=? AND j.closed_ms IS NOT NULL
  AND c.state<>'archived' AND s.attempt=j.current_attempt AND a.state='done' AND a.dc_path_kind='executed'
  AND s.state='delivered' AND r.parent_run IS NULL AND r.state='released';
