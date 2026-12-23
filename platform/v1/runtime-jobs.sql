-- name: rjNode
-- node identity now now now
INSERT INTO m_execution_node(node_id,boot_epoch,protocol_ver,identity_ref,slots,heartbeat_ms,state,created_ms,changed_ms)
VALUES(?,1,'rehearsal-v1',?,1,?,'ready',?,?)
ON CONFLICT(node_id) DO UPDATE SET heartbeat_ms=excluded.heartbeat_ms,changed_ms=excluded.changed_ms,rev=rev+1
WHERE m_execution_node.identity_ref=excluded.identity_ref AND m_execution_node.boot_epoch=1
 AND m_execution_node.protocol_ver='rehearsal-v1' AND slots=1 AND state='ready';

-- name: rjOccupied
-- node tenant team
SELECT 1 AS occupied FROM m_runtime_instance i
WHERE (i.node_id=? OR (i.tenant_id=? AND i.team_id=?))
 AND (i.state NOT IN ('released','failed') OR EXISTS (
    SELECT 1 FROM m_instance_lease l WHERE l.tenant_id=i.tenant_id AND l.team_id=i.team_id
    AND l.instance_id=i.instance_id AND l.ended_ms IS NULL)) LIMIT 1;

-- name: rjCandidate
-- tenant team now
SELECT j.job_id,j.session_id,j.current_attempt AS attempt,c.binding_hash,b.suite_id,b.suite_ver,
 t.provider,t.region,t.account_scope,t.image_digest
FROM m_job j JOIN m_conversation c USING(tenant_id,team_id,session_id)
JOIN m_job_attempt a ON a.tenant_id=j.tenant_id AND a.team_id=j.team_id AND a.job_id=j.job_id AND a.attempt=j.current_attempt
JOIN m_submission sub USING(tenant_id,team_id,session_id,job_id)
JOIN m_session_binding b ON b.tenant_id=j.tenant_id AND b.team_id=j.team_id AND b.session_id=j.session_id AND b.path_id='root'
JOIN m_runtime_suite s ON s.suite_id=b.suite_id AND s.suite_ver=b.suite_ver AND s.suite_hash=b.suite_hash
JOIN m_sandbox_template t USING(template_id,template_ver)
WHERE j.tenant_id=? AND j.team_id=? AND a.state='queued' AND a.claimed_ms IS NULL AND a.finished_ms IS NULL
 AND a.stop_requested=0 AND (a.due_ms IS NULL OR a.due_ms<=?) AND j.closed_ms IS NULL
 AND c.state='open' AND c.current_round=j.round_no AND sub.actor=c.owner_id AND sub.channel='web'
 AND NOT EXISTS (SELECT 1 FROM m_session_binding x WHERE x.tenant_id=j.tenant_id AND x.team_id=j.team_id AND x.session_id=j.session_id AND x.path_id<>'root')
 AND NOT EXISTS (SELECT 1 FROM m_job_lease x WHERE x.tenant_id=j.tenant_id AND x.team_id=j.team_id AND x.job_id=j.job_id)
 AND NOT EXISTS (SELECT 1 FROM m_task_step x WHERE x.tenant_id=j.tenant_id AND x.team_id=j.team_id AND x.job_id=j.job_id)
 AND NOT EXISTS (SELECT 1 FROM m_job_wait x WHERE x.tenant_id=j.tenant_id AND x.team_id=j.team_id AND x.job_id=j.job_id)
ORDER BY j.created_ms,j.job_id;

-- name: rjCandidateOpen
SAVEPOINT rj_candidate;

-- name: rjCandidateRollback
ROLLBACK TO SAVEPOINT rj_candidate;

-- name: rjCandidateClose
RELEASE SAVEPOINT rj_candidate;

-- name: rjAllocation
-- tenant team node allocation
SELECT instance_id FROM m_runtime_instance WHERE tenant_id=? AND team_id=? AND node_id=? AND allocation_id=?;

-- name: rjJobLease
-- tenant team job attempt epoch lease holder now expires now now
INSERT INTO m_job_lease(tenant_id,team_id,job_id,attempt,job_epoch,lease_id,holder_id,heartbeat_ms,expires_ms,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?,?,?,?);

-- name: rjRoot
-- tenant team run session job attempt epoch trace now now
INSERT INTO m_execution_run(tenant_id,team_id,run_id,session_id,job_id,attempt,job_epoch,kind,path_id,trace_id,state,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,'local','root',?,'creating',?,?);

-- name: rjInstance
-- tenant team instance run node allocation request provider account region binding image auth expires now now
INSERT INTO m_runtime_instance(tenant_id,team_id,instance_id,run_id,node_id,boot_epoch,allocation_id,request_hash,
 provider,account_scope,region,binding_hash,image_digest,auth_ref,cleanup_due_ms,created_ms,changed_ms)
VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?);

-- name: rjInstanceLease
-- tenant team instance epoch lease holder now expires now now
INSERT INTO m_instance_lease(tenant_id,team_id,instance_id,instance_epoch,lease_id,holder_id,heartbeat_ms,expires_ms,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?,?,?);

-- name: rjTicket
-- tenant team node instance
SELECT r.job_id,r.attempt,r.run_id,i.instance_id,r.job_epoch,l.lease_id,il.instance_epoch,il.lease_id AS instance_lease,
 l.holder_id AS job_holder,l.expires_ms AS job_expires,l.ended_ms AS job_ended,
 il.holder_id AS instance_holder,il.expires_ms AS instance_expires,il.ended_ms AS instance_ended,
 a.state,a.stop_requested,j.current_attempt,j.closed_ms,n.state AS node_state,n.identity_ref,
 n.boot_epoch AS current_boot,i.boot_epoch,i.state AS instance_state,r.state AS run_state,
 i.allocation_id,i.request_hash,i.auth_ref,i.binding_hash,i.provider,i.account_scope,i.region,i.image_digest,
 i.resource_key,i.negative_ref,p.provider_receipt,p.provider_ref,p.stopped_ref,
 b.agent_id,b.agent_ver,b.environment_id,b.env_ver,b.suite_id,b.suite_ver,b.suite_hash,s.harness_code,s.storage_mode,
 f.save_state,f.save_ref,f.reason,d.state AS release_state,d.request_id AS release_id,
 d.writer_stop_ref,d.detach_ref,d.terminate_ref,d.local_ref
FROM m_runtime_instance i JOIN m_execution_node n USING(node_id)
JOIN m_execution_run r USING(tenant_id,team_id,run_id)
JOIN m_job j USING(tenant_id,team_id,session_id,job_id)
JOIN m_job_attempt a USING(tenant_id,team_id,job_id,attempt)
JOIN m_job_lease l USING(tenant_id,team_id,job_id,attempt,job_epoch)
JOIN m_instance_lease il USING(tenant_id,team_id,instance_id)
JOIN m_session_binding b ON b.tenant_id=r.tenant_id AND b.team_id=r.team_id AND b.session_id=r.session_id AND b.path_id=r.path_id
JOIN m_runtime_suite s ON s.suite_id=b.suite_id AND s.suite_ver=b.suite_ver
LEFT JOIN m_provider_resource p ON p.resource_key=i.resource_key
LEFT JOIN m_finish_intent f ON f.tenant_id=i.tenant_id AND f.team_id=i.team_id AND f.run_id=r.run_id
 AND f.job_id=r.job_id AND f.attempt=r.attempt AND f.job_epoch=r.job_epoch
LEFT JOIN m_release_intent d ON d.tenant_id=i.tenant_id AND d.team_id=i.team_id AND d.instance_id=i.instance_id
 AND d.run_id=r.run_id AND d.resource_key=i.resource_key AND d.provider_receipt=p.provider_receipt AND d.instance_epoch=il.instance_epoch
WHERE i.tenant_id=? AND i.team_id=? AND i.node_id=? AND i.instance_id=?
 AND r.parent_run IS NULL AND r.kind='local' AND r.path_id='root'
 AND il.instance_epoch=(SELECT max(instance_epoch) FROM m_instance_lease x WHERE x.tenant_id=i.tenant_id AND x.team_id=i.team_id AND x.instance_id=i.instance_id)
 AND l.job_epoch=(SELECT max(job_epoch) FROM m_job_lease x WHERE x.tenant_id=i.tenant_id AND x.team_id=i.team_id AND x.job_id=r.job_id AND x.attempt=r.attempt);

-- name: rjPhase
-- state now now tenant team job attempt prior
UPDATE m_job_attempt SET state=?,claimed_ms=coalesce(claimed_ms,?),changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state=? AND finished_ms IS NULL;

-- name: rjAdvance
-- now tenant team job attempt
UPDATE m_job SET rev=rev+1,changed_ms=? WHERE tenant_id=? AND team_id=? AND job_id=?
 AND current_attempt=? AND closed_ms IS NULL;

-- name: rjResource
-- key provider account region receipt ref now now
INSERT INTO m_provider_resource(resource_key,provider,account_scope,region,provider_receipt,provider_ref,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING;

-- name: rjActivate
-- resource now tenant team instance
UPDATE m_runtime_instance SET state='active',resource_key=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND instance_id=? AND state='creating' AND resource_key IS NULL;

-- name: rjRunState
-- next outcome now tenant team run prior
UPDATE m_execution_run SET state=?,outcome_ref=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND run_id=? AND state=?;

-- name: rjInstanceState
-- next negative now tenant team instance prior
UPDATE m_runtime_instance SET state=?,negative_ref=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND instance_id=? AND state=?;

-- name: rjFinishIntent
-- tenant team run job attempt epoch reason progress now now
INSERT INTO m_finish_intent(tenant_id,team_id,run_id,job_id,attempt,job_epoch,reason,progress,save_state,created_ms,changed_ms)
VALUES(?,?,?,?,?,?,?,?,'pending',?,?);

-- name: rjSaved
-- state proof now tenant team run epoch
UPDATE m_finish_intent SET save_state=?,save_ref=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND run_id=? AND job_epoch=? AND save_state='pending';

-- name: rjReleaseIntent
-- tenant team instance receipt resource run epoch request now now
INSERT INTO m_release_intent(tenant_id,team_id,instance_id,provider_receipt,resource_key,run_id,instance_epoch,
 request_id,mounted,state,created_ms,changed_ms) VALUES(?,?,?,?,?,?,?,?,1,'prepared',?,?);

-- name: rjReleased
-- stop detach terminate cleanup now tenant team instance request receipt
UPDATE m_release_intent SET state='proved',writer_stop_ref=?,detach_ref=?,terminate_ref=?,local_ref=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND instance_id=? AND request_id=? AND provider_receipt=? AND state='prepared';

-- name: rjStopped
-- proof now resource receipt
UPDATE m_provider_resource SET stopped_ref=?,changed_ms=?,rev=rev+1
WHERE resource_key=? AND provider_receipt=? AND stopped_ref IS NULL;

-- name: rjEndJob
-- now now tenant team job attempt epoch lease holder
UPDATE m_job_lease SET ended_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND job_epoch=? AND lease_id=? AND holder_id=? AND ended_ms IS NULL;

-- name: rjEndInstance
-- now now tenant team instance epoch lease holder
UPDATE m_instance_lease SET ended_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND instance_id=? AND instance_epoch=? AND lease_id=? AND holder_id=? AND ended_ms IS NULL;

-- name: rjTerminal
-- state now proof seq now now tenant team job attempt state
UPDATE m_job_attempt AS a SET state=?,finished_ms=?,dc_path_kind='executed',dc_proof_ref=?,dc_final_seq=?,
 dc_created_ms=?,changed_ms=?,rev=rev+1
WHERE tenant_id=? AND team_id=? AND job_id=? AND attempt=? AND state='finalizing' AND claimed_ms IS NOT NULL
 AND dc_path_kind IS NULL AND finished_ms IS NULL
 AND NOT EXISTS (SELECT 1 FROM m_job_lease l WHERE l.tenant_id=a.tenant_id AND l.team_id=a.team_id
    AND l.job_id=a.job_id AND l.attempt=a.attempt AND l.ended_ms IS NULL)
 AND NOT EXISTS (SELECT 1 FROM m_job_wait w WHERE w.tenant_id=a.tenant_id AND w.team_id=a.team_id
    AND w.job_id=a.job_id AND w.attempt=a.attempt)
 AND (SELECT count(*) FROM m_execution_run r WHERE r.tenant_id=a.tenant_id AND r.team_id=a.team_id
    AND r.job_id=a.job_id AND r.attempt=a.attempt)=1
 AND (?='error' OR EXISTS (
    SELECT 1 FROM m_task_step x WHERE x.tenant_id=a.tenant_id AND x.team_id=a.team_id AND x.job_id=a.job_id
     AND x.state='confirmed' AND x.result_id IS NOT NULL AND x.proof_ref IS NOT NULL))
 AND NOT EXISTS (SELECT 1 FROM m_task_step x WHERE x.tenant_id=a.tenant_id AND x.team_id=a.team_id AND x.job_id=a.job_id
   AND (x.kind<>'retrieval' OR x.ordinal<>1 OR x.state NOT IN ('confirmed','rejected')
     OR NOT EXISTS (SELECT 1 FROM m_execution_run r WHERE r.tenant_id=a.tenant_id AND r.team_id=a.team_id
       AND r.job_id=a.job_id AND r.attempt=a.attempt AND r.parent_run IS NULL AND r.run_id=x.step_id)))
 AND NOT EXISTS (SELECT 1 FROM m_execution_run r WHERE r.tenant_id=a.tenant_id AND r.team_id=a.team_id
    AND r.job_id=a.job_id AND r.attempt=a.attempt AND (r.parent_run IS NOT NULL OR r.state NOT IN ('released','failed')));
