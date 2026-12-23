-- name: wsTicket
-- tenant team run instance job attempt jobEpoch lease instanceEpoch instanceLease node node node
SELECT r.session_id,r.state AS run_state,j.auth_rev,j.current_attempt,j.round_no,j.closed_ms,
  a.state AS attempt_state,a.stop_requested,c.owner_id,c.binding_hash,c.state AS conversation_state,c.current_round,
  b.suite_id,b.auth_rev AS bound_auth,i.state AS instance_state,i.boot_epoch,n.boot_epoch AS current_boot,
  i.resource_key,n.state AS node_state,l.ended_ms AS job_end,l.heartbeat_ms AS job_beat,l.expires_ms AS job_expiry,
  k.ended_ms AS instance_end,k.heartbeat_ms AS instance_beat,k.expires_ms AS instance_expiry,
  f.save_state,f.save_ref
FROM m_execution_run r
JOIN m_job j USING(tenant_id,team_id,session_id,job_id)
JOIN m_job_attempt a ON a.tenant_id=r.tenant_id AND a.team_id=r.team_id AND a.job_id=r.job_id AND a.attempt=r.attempt
JOIN m_conversation c ON c.tenant_id=r.tenant_id AND c.team_id=r.team_id AND c.session_id=r.session_id
JOIN m_session_binding b ON b.tenant_id=r.tenant_id AND b.team_id=r.team_id AND b.session_id=r.session_id AND b.path_id='root'
JOIN m_runtime_instance i ON i.tenant_id=r.tenant_id AND i.team_id=r.team_id AND i.run_id=r.run_id AND i.binding_hash=c.binding_hash
JOIN m_execution_node n ON n.node_id=i.node_id
JOIN m_job_lease l ON l.tenant_id=r.tenant_id AND l.team_id=r.team_id AND l.job_id=r.job_id AND l.attempt=r.attempt AND l.job_epoch=r.job_epoch
JOIN m_instance_lease k ON k.tenant_id=i.tenant_id AND k.team_id=i.team_id AND k.instance_id=i.instance_id
LEFT JOIN m_finish_intent f ON f.tenant_id=r.tenant_id AND f.team_id=r.team_id AND f.run_id=r.run_id
WHERE r.tenant_id=? AND r.team_id=? AND r.run_id=? AND i.instance_id=? AND r.job_id=? AND r.attempt=?
AND r.job_epoch=? AND l.lease_id=? AND k.instance_epoch=? AND k.lease_id=? AND i.node_id=? AND l.holder_id=? AND k.holder_id=?
AND r.kind='local' AND r.path_id='root' AND r.parent_run IS NULL AND i.kind='local' AND j.entry_path='root'
AND c.agent_id=j.agent_id AND c.agent_ver=j.agent_ver AND c.agent_id=b.agent_id AND c.agent_ver=b.agent_ver
AND NOT EXISTS(SELECT 1 FROM m_session_binding x WHERE x.tenant_id=b.tenant_id AND x.team_id=b.team_id AND x.session_id=b.session_id AND x.path_id<>'root');

-- name: wsRoot
-- tenant team session
SELECT w.workspace_id,w.writer_epoch,w.owner_id,w.state,w.rev,h.checkpoint_ver,h.usable,
  (SELECT max(c.checkpoint_ver) FROM m_checkpoint c WHERE c.tenant_id=w.tenant_id AND c.team_id=w.team_id AND c.workspace_id=w.workspace_id) AS latest,
  (SELECT count(*) FROM m_checkpoint c WHERE c.tenant_id=w.tenant_id AND c.team_id=w.team_id AND c.workspace_id=w.workspace_id) AS versions,
  (SELECT count(*) FROM m_writer_grant g WHERE g.tenant_id=w.tenant_id AND g.team_id=w.team_id AND g.workspace_id=w.workspace_id AND g.ended_ms IS NULL) AS writers
FROM m_workspace w LEFT JOIN m_workspace_head h USING(tenant_id,team_id,workspace_id)
WHERE w.tenant_id=? AND w.team_id=? AND w.session_id=? AND w.path_id='root';

-- name: wsPrior
-- tenant team session round
SELECT count(*) AS successes FROM m_job j JOIN m_job_attempt a USING(tenant_id,team_id,job_id)
WHERE j.tenant_id=? AND j.team_id=? AND j.session_id=? AND j.round_no<? AND a.state='done';

-- name: wsNew
-- tenant team workspace session owner now now
INSERT INTO m_workspace (tenant_id,team_id,workspace_id,session_id,path_id,owner_id,state,created_ms,changed_ms)
VALUES (?,?,?,?,'root',?,'new',?,?);

-- name: wsReserve
-- now tenant team workspace owner epoch revision
UPDATE m_workspace SET writer_epoch=writer_epoch+1,state='open',rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND workspace_id=? AND owner_id=? AND writer_epoch=? AND rev=? AND state IN ('new','open');

-- name: wsWorking
-- tenant team copy workspace identity location now now
INSERT INTO m_storage_copy (tenant_id,team_id,copy_id,workspace_id,kind,identity_hash,location_ref,size_bytes,immutable,state,created_ms,changed_ms)
VALUES (?,?,?,?,'working',?,?,0,0,'reserved',?,?);

-- name: wsMount
-- tenant team mount instance workspace working baseVersion path digest now now
INSERT INTO m_mount_request (tenant_id,team_id,mount_id,instance_id,workspace_id,copy_id,source_ver,attach_mode,access_mode,path_ref,request_hash,state,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,'create','rw',?,?,'prepared',?,?);

-- name: wsGrant
-- tenant team workspace epoch mount job attempt jobEpoch instance instanceEpoch now now
INSERT INTO m_writer_grant (tenant_id,team_id,workspace_id,writer_epoch,mount_id,job_id,attempt,job_epoch,instance_id,instance_epoch,isolation,state,created_ms,changed_ms)
VALUES (?,?,?,?,?,?,?,?,?,?,'private_copy','reserved',?,?);

-- name: wsPlan
-- tenant team instance job attempt jobEpoch instanceEpoch
SELECT w.workspace_id,w.writer_epoch AS current_writer,w.session_id,w.owner_id,w.state AS workspace_state,w.rev AS workspace_rev,
  g.writer_epoch,g.state AS writer_state,g.fence_ref,g.ended_ms,q.mount_id,q.copy_id,q.source_ver,q.request_hash,
  q.proof_ref,q.state AS mount_state,x.state AS working_state,x.identity_hash,x.location_ref
FROM m_writer_grant g JOIN m_workspace w USING(tenant_id,team_id,workspace_id)
JOIN m_mount_request q USING(tenant_id,team_id,workspace_id,mount_id,instance_id)
JOIN m_storage_copy x USING(tenant_id,team_id,workspace_id,copy_id)
WHERE g.tenant_id=? AND g.team_id=? AND g.instance_id=? AND g.job_id=? AND g.attempt=? AND g.job_epoch=? AND g.instance_epoch=?
AND w.path_id='root' AND q.access_mode='rw' AND q.attach_mode='create' AND q.path_ref='private'
AND g.isolation='private_copy' AND x.kind='working' AND x.immutable=0;

-- name: wsCheckpoint
-- tenant team workspace version
SELECT c.checkpoint_ver,c.parent_ver,c.writer_epoch,c.auth_rev,c.manifest_hash,c.manifest,c.run_id,c.commit_key,
       x.copy_id,x.digest,x.size_bytes,x.identity_hash,x.location_ref,i.node_id,g.state AS writer_state,
       q.mount_id,q.source_ver,q.request_hash,q.instance_id,a.state AS attempt_state
FROM m_checkpoint c JOIN m_storage_copy x USING(tenant_id,team_id,workspace_id,copy_id)
JOIN m_writer_grant g USING(tenant_id,team_id,workspace_id,writer_epoch)
JOIN m_mount_request q USING(tenant_id,team_id,workspace_id,mount_id,instance_id)
JOIN m_runtime_instance i ON i.tenant_id=c.tenant_id AND i.team_id=c.team_id AND i.run_id=c.run_id AND i.instance_id=q.instance_id
JOIN m_job_attempt a ON a.tenant_id=g.tenant_id AND a.team_id=g.team_id AND a.job_id=g.job_id AND a.attempt=g.attempt
JOIN m_content m ON m.tenant_id=c.tenant_id AND m.team_id=c.team_id AND m.content_id=c.manifest AND m.digest=c.manifest_hash
WHERE c.tenant_id=? AND c.team_id=? AND c.workspace_id=? AND c.checkpoint_ver=? AND c.history_kind='none' AND c.format_ver='rehearsal-v1'
AND m.state='ready' AND m.schema_code='checkpoint.manifest' AND m.format_no=1 AND m.size_bytes=length(m.cipher_body)-28
AND x.state='ready' AND x.kind='snapshot' AND x.immutable=1 AND c.parent_ver IS q.source_ver;

-- name: wsAttach
-- proof now tenant team mount hash
UPDATE m_mount_request SET state='attached',proof_ref=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND mount_id=? AND request_hash=? AND state='prepared';

-- name: wsFence
-- proof now tenant team workspace epoch
UPDATE m_writer_grant SET state='active',fence_ref=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND workspace_id=? AND writer_epoch=? AND ended_ms IS NULL AND state='reserved';

-- name: wsBegin
-- now tenant team copy
UPDATE m_storage_copy SET state='writing',rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND copy_id=? AND kind='working' AND state='reserved';

-- name: wsRestored
-- tenant team proofId mount workspace baseVersion auth history proof now
INSERT INTO m_restore_check(tenant_id,team_id,restore_id,mount_id,workspace_id,checkpoint_ver,purpose,auth_rev,gateway_hash,result,proof_ref,created_ms)
VALUES (?,?,?,?,?,?,'next_question',?,?,'pass',?,?);

-- name: wsSnapshot
-- tenant team copy workspace identity location size digest now now
INSERT INTO m_storage_copy (tenant_id,team_id,copy_id,workspace_id,kind,identity_hash,location_ref,size_bytes,immutable,digest,state,created_ms,changed_ms)
VALUES (?,?,?,?,'snapshot',?,?,?,1,?,'ready',?,?);

-- name: wsCommit
-- tenant team workspace version parent copy writer run auth manifestHash manifest proof now
INSERT INTO m_checkpoint (tenant_id,team_id,workspace_id,checkpoint_ver,parent_ver,copy_id,writer_epoch,run_id,auth_rev,format_ver,history_kind,
  manifest_hash,manifest,commit_key,created_ms)
VALUES (?,?,?,?,?,?,?,?,?,'rehearsal-v1','none',?,?,?,?);

-- name: wsVersion
-- tenant team run
SELECT checkpoint_ver,workspace_id,commit_key,copy_id FROM m_checkpoint WHERE tenant_id=? AND team_id=? AND run_id=?;

-- name: wsPendingHead
-- tenant team workspace version now now prior
INSERT INTO m_workspace_head (tenant_id,team_id,workspace_id,checkpoint_ver,usable,created_ms,changed_ms)
VALUES (?,?,?,?,0,?,?) ON CONFLICT(tenant_id,team_id,workspace_id) DO UPDATE SET checkpoint_ver=excluded.checkpoint_ver,
  usable=0,rev=rev+1,changed_ms=excluded.changed_ms WHERE checkpoint_ver=? AND usable=1;

-- name: wsPublish
-- now tenant team workspace version
UPDATE m_workspace_head SET usable=1,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND workspace_id=? AND checkpoint_ver=? AND usable=0;

-- name: wsRevoke
-- now now tenant team workspace epoch
UPDATE m_writer_grant SET state='revoked',ended_ms=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND workspace_id=? AND writer_epoch=? AND ended_ms IS NULL AND state IN ('reserved','active');

-- name: wsDetach
-- proof now tenant team mount
UPDATE m_mount_request SET state='invalidated',proof_ref=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND mount_id=? AND state IN ('prepared','attached');

-- name: wsEraseWorking
-- proof now tenant team copy
UPDATE m_storage_copy SET state='erased',delete_ref=?,rev=rev+1,changed_ms=?
WHERE tenant_id=? AND team_id=? AND copy_id=? AND kind='working' AND state IN ('reserved','writing');

-- name: wsProof
-- tenant team mount workspace version auth history proof
SELECT 1 FROM m_restore_check WHERE tenant_id=? AND team_id=? AND mount_id=? AND workspace_id=?
AND checkpoint_ver IS ? AND auth_rev=? AND gateway_hash IS ? AND proof_ref=? AND result='pass';
