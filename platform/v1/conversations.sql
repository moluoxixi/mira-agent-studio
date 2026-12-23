-- name: cvPut
-- tenant team id schema digest size key ciphertext now now
INSERT INTO m_content (tenant_id,team_id,content_id,schema_code,digest,size_bytes,key_ref,cipher_body,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,?,?,?);

-- name: cvRead
-- tenant team key schema
SELECT digest,cipher_body FROM m_content
WHERE tenant_id=? AND team_id=? AND content_id=? AND schema_code=? AND state='ready';

-- name: cvListAgents
-- tenant team
SELECT a.agent_id,MAX(r.agent_ver) AS agent_ver
FROM m_agent a JOIN m_agent_release r USING(tenant_id,team_id,agent_id)
WHERE a.tenant_id=? AND a.team_id=? AND a.state='live' GROUP BY a.agent_id ORDER BY a.agent_id;

-- name: cvVersion
-- tenant team agent
SELECT MAX(agent_ver) AS latest FROM m_agent_release WHERE tenant_id=? AND team_id=? AND agent_id=?;

-- name: cvSuite
-- tenant team agent version
SELECT r.release_hash,r.use_kb,r.spec,s.declaration_hash,s.suite_hash
FROM m_agent_release r JOIN m_runtime_suite s USING(suite_id,suite_ver)
WHERE r.tenant_id=? AND r.team_id=? AND r.agent_id=? AND r.agent_ver=?;

-- name: cvHistory
-- tenant team owner
SELECT j.job_id,j.current_attempt,j.session_id,j.round_no,j.agent_id,j.agent_ver,j.rev,a.state,s.request_body
FROM m_job j JOIN m_submission s USING (tenant_id,team_id,session_id,job_id)
JOIN m_job_attempt a ON a.tenant_id=j.tenant_id AND a.team_id=j.team_id AND a.job_id=j.job_id AND a.attempt=j.current_attempt
WHERE j.tenant_id=? AND j.team_id=? AND s.actor=? AND s.channel='web'
ORDER BY j.created_ms DESC,j.session_id,j.round_no DESC LIMIT 100;

-- name: cvJob
-- tenant team job
SELECT j.job_id,j.current_attempt,j.session_id,j.round_no,j.agent_id,j.agent_ver,j.rev,j.closed_ms,
       j.next_seq,j.auth_rev,j.context_set,a.state,a.claimed_ms,s.request_body,s.request_hash,s.actor,
       c.binding_hash,c.current_round,c.state AS session_state,c.owner_id
FROM m_job j JOIN m_submission s USING (tenant_id,team_id,session_id,job_id)
JOIN m_conversation c USING(tenant_id,team_id,session_id)
JOIN m_job_attempt a ON a.tenant_id=j.tenant_id AND a.team_id=j.team_id AND a.job_id=j.job_id AND a.attempt=j.current_attempt
WHERE j.tenant_id=? AND j.team_id=? AND j.job_id=? AND s.channel='web' AND s.actor=c.owner_id;

-- name: cvOnce
-- tenant team actor submission
SELECT job_id, request_hash FROM m_submission WHERE tenant_id=? AND team_id=? AND actor=? AND channel='web' AND submission_id=?;

-- name: cvExisting
-- tenant team session owner
SELECT session_id, agent_id,agent_ver,binding_hash,current_round,state
FROM m_conversation WHERE tenant_id=? AND team_id=? AND session_id=? AND owner_id=? AND channel='web';

-- name: cvStart
-- tenant team session owner agent version binding now now
INSERT INTO m_conversation(tenant_id,team_id,session_id,owner_id,channel,agent_id,agent_ver,binding_hash,current_round,state,created_ms,changed_ms)
VALUES(?,?,?,?,'web',?,?,?,1,'open',?,?);

-- name: cvContinue
-- now tenant team session owner expectedRound
UPDATE m_conversation AS c SET current_round=current_round+1, rev=rev+1, changed_ms=?
WHERE tenant_id=? AND team_id=? AND session_id=? AND owner_id=? AND current_round=? AND state='open'
  AND current_round<100 AND NOT EXISTS (
    SELECT 1 FROM m_job j WHERE j.tenant_id=c.tenant_id AND j.team_id=c.team_id AND j.session_id=c.session_id AND j.closed_ms IS NULL
  );

-- name: cvPath
-- tenant team session path parent link agent agentVer environment envVer suite suiteVer declaration digest auth now
INSERT INTO m_session_binding(tenant_id,team_id,session_id,path_id,parent_path,link_id,agent_id,agent_ver,
 environment_id,env_ver,suite_id,suite_ver,declaration_hash,suite_hash,auth_rev,created_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);

-- name: cvPaths
-- tenant team session
SELECT path_id,parent_path,link_id,agent_id,agent_ver,environment_id,env_ver,suite_id,suite_ver,
       declaration_hash,suite_hash,auth_rev
FROM m_session_binding WHERE tenant_id=? AND team_id=? AND session_id=? ORDER BY path_id;

-- name: cvCreateJob
-- tenant team job session round agent version auth context now now
INSERT INTO m_job(tenant_id,team_id,job_id,session_id,round_no,agent_id,agent_ver,auth_rev,context_set,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?);

-- name: cvSubmit
-- tenant team actor submission hash body session job now
INSERT INTO m_submission (tenant_id,team_id,actor,channel,submission_id,request_hash,contract_ver,request_body,session_id,job_id,created_ms)
VALUES(?,?,?,'web',?,?,'1',?,?,?,?);

-- name: cvAttempt
-- tenant team job now now
INSERT INTO m_job_attempt (tenant_id,team_id,job_id,attempt,state,created_ms,changed_ms)
VALUES (?,?,?,1,'queued',?,?);

-- name: cvEvent
-- tenant team job seq attempt key event detail now
INSERT INTO m_task_event (tenant_id,team_id,job_id,seq,attempt,event_key,event_type,detail,created_ms)
VALUES(?,?,?,?,?,?,?,?,?);

-- name: cvSeq
-- now tenant team job seq
UPDATE m_job SET next_seq=next_seq+1,changed_ms=? WHERE tenant_id=? AND team_id=? AND job_id=? AND next_seq=?;

-- name: cvFinish
-- state finished proof finalSeq created changed tenant team job attempt
UPDATE m_job_attempt AS a SET state=?,finished_ms=?,dc_path_kind='unclaimed',dc_proof_ref=?,dc_final_seq=?,
 dc_created_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND dc_path_kind IS NULL AND claimed_ms IS NULL
 AND state IN ('approval','queued','scheduled','paused')
 AND NOT EXISTS (SELECT 1 FROM m_execution_run r WHERE r.tenant_id=a.tenant_id AND r.team_id=a.team_id
                  AND r.job_id=a.job_id AND r.attempt=a.attempt)
 AND NOT EXISTS (SELECT 1 FROM m_job_lease l WHERE l.tenant_id=a.tenant_id AND l.team_id=a.team_id
                  AND l.job_id=a.job_id AND l.attempt=a.attempt)
 AND NOT EXISTS (SELECT 1 FROM m_task_step s WHERE s.tenant_id=a.tenant_id AND s.team_id=a.team_id
                  AND s.job_id=a.job_id AND s.state IN ('sent','accepted','unknown'));

-- name: cvClose
-- closed changed tenant team job attempt
UPDATE m_job SET closed_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND current_attempt=? AND closed_ms IS NULL;

-- name: cvSnapshot
-- tenant team job attempt body end hash updated state now now
INSERT INTO m_answer_snapshot (tenant_id,team_id,job_id,attempt,body_id,utf16_end,prefix_hash,updated_ms,state,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,?,?,?,?);

-- name: cvOut
-- tenant team id job attempt bodyHash envelope due now now
INSERT INTO m_outbox (tenant_id,team_id,outbox_id,topic,aggregate_key,version_no,destination,body_hash,envelope,due_ms,state,created_ms,changed_ms)
VALUES (?,?,?,'job.closed',?,?,'inbox',?,?,?,'ready',?,?);

-- name: azClaim
UPDATE m_job_attempt SET state='running',claimed_ms=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state='queued' AND stop_requested=0
 AND claimed_ms IS NULL AND finished_ms IS NULL AND (due_ms IS NULL OR due_ms<=?)
 AND NOT EXISTS(SELECT 1 FROM m_task_step s WHERE s.tenant_id=m_job_attempt.tenant_id AND s.team_id=m_job_attempt.team_id AND s.job_id=m_job_attempt.job_id);

-- name: azStep
INSERT INTO m_task_step(tenant_id,team_id,job_id,step_id,ordinal,kind,request_hash,state,created_ms,changed_ms)
 VALUES(?,?,?,?,1,?,?,'planned',?,?);

-- name: azDelegate
INSERT INTO m_delegation(tenant_id,team_id,delegation_id,session_id,job_id,step_id,ordinal,kind,path_id,target_hash,payload_hash,state,created_ms,changed_ms)
 VALUES(?,?,?,?,?,?,1,'local',?,?,?,'accepted',?,?);

-- name: azRun
INSERT INTO m_execution_run(tenant_id,team_id,run_id,session_id,job_id,attempt,job_epoch,parent_run,delegation_id,kind,path_id,trace_id,state,created_ms,changed_ms)
 VALUES(?,?,?,?,?,?,1,?,?,'local',?,?,'active',?,?);

-- name: azWait
INSERT INTO m_job_wait(tenant_id,team_id,wait_id,job_id,attempt,reason,actor,auth_rev,required_set,manifest_hash,state,created_ms,changed_ms)
 VALUES(?,?,?,?,?,'auth',?,?,?,?,'collecting',?,?);

-- name: azRuns
SELECT r.run_id,r.state,r.path_id,r.delegation_id,b.suite_id,b.suite_ver,b.agent_id,b.agent_ver,b.environment_id,b.env_ver,
 r.outcome_ref,f.save_ref,l.lease_id,l.expires_ms,l.ended_ms,w.wait_id,w.state AS wait_state,w.manifest_hash,w.required_set
 FROM m_execution_run r JOIN m_session_binding b USING(tenant_id,team_id,session_id,path_id)
 JOIN m_job_lease l USING(tenant_id,team_id,job_id,attempt,job_epoch)
 JOIN m_job_wait w USING(tenant_id,team_id,job_id,attempt)
 LEFT JOIN m_finish_intent f ON f.tenant_id=r.tenant_id AND f.team_id=r.team_id AND f.run_id=r.run_id AND f.wait_id=w.wait_id AND f.save_state='committed'
 WHERE r.tenant_id=? AND r.team_id=? AND r.job_id=? AND r.attempt=? AND l.holder_id=? AND w.reason='auth'
 AND (r.parent_run IS NULL OR EXISTS(SELECT 1 FROM m_delegation d WHERE d.tenant_id=r.tenant_id AND d.team_id=r.team_id AND d.delegation_id=r.delegation_id AND d.state='accepted'))
 ORDER BY r.parent_run IS NOT NULL;

-- name: azSeal
INSERT INTO m_finish_intent(tenant_id,team_id,run_id,job_id,attempt,job_epoch,wait_id,reason,progress,save_state,save_ref,created_ms,changed_ms)
 VALUES(?,?,?,?,?,1,?,'pause',?,'committed',?,?,?);

-- name: azRelease
UPDATE m_execution_run SET state='released',outcome_ref=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND run_id=? AND state='active';

-- name: azPause
UPDATE m_job_attempt SET state='paused',changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state='running' AND stop_requested=0
 AND NOT EXISTS(SELECT 1 FROM m_execution_run r WHERE r.tenant_id=m_job_attempt.tenant_id AND r.team_id=m_job_attempt.team_id AND r.job_id=m_job_attempt.job_id AND r.attempt=m_job_attempt.attempt AND r.state<>'released');

-- name: azEndLease
UPDATE m_job_lease SET ended_ms=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND lease_id=? AND ended_ms IS NULL AND expires_ms>?;

-- name: azWaitState
UPDATE m_job_wait SET state=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND wait_id=? AND state=?;

-- name: azValidate
SELECT 1 AS valid FROM m_task_step s JOIN m_job_attempt a USING(tenant_id,team_id,job_id)
 JOIN m_job_wait w USING(tenant_id,team_id,job_id,attempt)
 WHERE s.tenant_id=? AND s.team_id=? AND s.job_id=? AND a.attempt=? AND s.step_id=? AND s.ordinal=1 AND s.kind='tool'
 AND a.stop_requested=0 AND a.finished_ms IS NULL AND s.state='planned' AND w.wait_id=? AND w.reason='auth' AND s.request_hash=w.manifest_hash
 AND (s.proof_ref IS NOT NULL OR NOT EXISTS(SELECT 1 FROM m_job_wait prior WHERE prior.tenant_id=s.tenant_id
   AND prior.team_id=s.team_id AND prior.job_id=s.job_id AND prior.next_attempt=a.attempt));

-- name: azResolveSteps
UPDATE m_task_step SET state=?,result_id=?,proof_ref=?,rev=rev+1,changed_ms=?
 WHERE tenant_id=? AND team_id=? AND job_id=? AND kind IN ('tool','delegate') AND state='planned';

-- name: azResolveDelegate
UPDATE m_delegation SET state=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND state='accepted';

-- name: azFinish
UPDATE m_job_attempt SET state=?,finished_ms=?,dc_path_kind='executed',dc_proof_ref=?,dc_final_seq=?,dc_created_ms=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state='paused' AND stop_requested=0 AND finished_ms IS NULL;

-- name: azSingle
SELECT 1 AS valid FROM m_job j WHERE j.tenant_id=? AND j.team_id=? AND j.job_id=?
 AND (SELECT count(*) FROM m_session_binding b WHERE b.tenant_id=j.tenant_id AND b.team_id=j.team_id AND b.session_id=j.session_id)=1
 AND (SELECT count(*) FROM m_task_step s WHERE s.tenant_id=j.tenant_id AND s.team_id=j.team_id AND s.job_id=j.job_id)=1
 AND NOT EXISTS(SELECT 1 FROM m_delegation d WHERE d.tenant_id=j.tenant_id AND d.team_id=j.team_id AND d.job_id=j.job_id)
 AND NOT EXISTS(SELECT 1 FROM m_execution_run r JOIN m_stream_attachment a USING(tenant_id,team_id,run_id)
   WHERE r.tenant_id=j.tenant_id AND r.team_id=j.team_id AND r.job_id=j.job_id);

-- A resumed, single-agent read may only replace a draft that never sent.
-- The original lease, wait, run and checkpoint remain immutable evidence.
-- name: azResumePrior
SELECT w.wait_id,w.state,w.next_attempt,r.run_id,r.outcome_ref,f.save_ref,s.request_hash
 FROM m_job_wait w JOIN m_execution_run r USING(tenant_id,team_id,job_id,attempt)
 JOIN m_job_lease l USING(tenant_id,team_id,job_id,attempt,job_epoch)
 JOIN m_finish_intent f USING(tenant_id,team_id,job_id,attempt,run_id,wait_id)
 JOIN m_task_step s ON s.tenant_id=w.tenant_id AND s.team_id=w.team_id AND s.job_id=w.job_id AND s.step_id=w.wait_id
 WHERE w.tenant_id=? AND w.team_id=? AND w.job_id=? AND w.attempt=? AND r.path_id='root'
 AND w.reason='auth' AND w.manifest_hash=s.request_hash AND s.kind='tool' AND s.ordinal=1
 AND r.state='released' AND f.save_state='committed' AND l.ended_ms IS NOT NULL AND l.holder_id=?;

-- name: azSupersede
UPDATE m_job_attempt SET successor=attempt+1,finished_ms=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=?
 AND state='paused' AND successor IS NULL AND finished_ms IS NULL AND stop_requested=0;

-- name: azMove
UPDATE m_job SET current_attempt=current_attempt+1,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND current_attempt=? AND closed_ms IS NULL;

-- name: azConsumePrior
UPDATE m_job_wait SET state='consumed',next_attempt=attempt+1,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND wait_id=? AND state='ready' AND next_attempt IS NULL;

-- name: azResumeClaim
UPDATE m_job_attempt SET state='running',claimed_ms=?,changed_ms=?,rev=rev+1
 WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state='queued' AND stop_requested=0
 AND claimed_ms IS NULL AND finished_ms IS NULL AND (due_ms IS NULL OR due_ms<=?)
 AND EXISTS(SELECT 1 FROM m_job_wait w WHERE w.tenant_id=m_job_attempt.tenant_id AND w.team_id=m_job_attempt.team_id
   AND w.job_id=m_job_attempt.job_id AND w.next_attempt=m_job_attempt.attempt AND w.state='consumed')
 AND NOT EXISTS(SELECT 1 FROM m_task_step s WHERE s.tenant_id=m_job_attempt.tenant_id AND s.team_id=m_job_attempt.team_id
   AND s.job_id=m_job_attempt.job_id AND s.state<>'skipped');

-- name: azMountEvidence
SELECT s.proof_ref FROM m_task_step s WHERE s.tenant_id=? AND s.team_id=? AND s.job_id=? AND s.step_id=?
 AND s.ordinal=1 AND s.kind='tool' AND s.state='planned';

-- name: azMountAccept
UPDATE m_task_step SET proof_ref=?,changed_ms=?,rev=rev+1 WHERE tenant_id=? AND team_id=? AND job_id=? AND step_id=?
 AND ordinal=1 AND kind='tool' AND state='planned' AND proof_ref IS NULL;
