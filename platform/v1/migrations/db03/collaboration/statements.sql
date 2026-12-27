-- name: collab.link
INSERT INTO m_collaboration_link VALUES(?,?,?,?,?,?,?,?,?,?,'verdict');
-- name: collab.links
SELECT * FROM m_collaboration_link WHERE tenant_id=? AND agent_id=? AND version=? ORDER BY position;
-- name: collab.root
SELECT * FROM runtime_active WHERE tenant_id=? AND job_id=? AND state='generating' AND job_state='running'
 AND job_end IS NULL AND instance_end IS NULL AND writer_end IS NULL AND owner_kind='active' AND finish_kind IS NULL
 AND holder_id=instance_id AND acquired_epoch=owner_epoch AND issued_writer=writer_epoch
 AND MIN(job_until,instance_until,deadline_ms,expires_ms)>?;
-- name: collab.start
INSERT INTO m_delegation VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);
-- name: collab.receipt
INSERT INTO m_delegation_receipt VALUES(?,?,?,?,?,?,?,?);
-- name: collab.change
UPDATE m_delegation SET state=? WHERE tenant_id=? AND delegation_id=? AND state=?;
-- name: collab.previous
SELECT d.*,r.result_id FROM m_delegation d LEFT JOIN m_delegation_receipt r USING(tenant_id,delegation_id)
 WHERE d.tenant_id=? AND d.job_id=? AND d.step_id=? AND d.ordinal=? ORDER BY r.revision DESC LIMIT 1;
-- name: collab.items
SELECT d.*,r.result_id,i.ended_ms,
 (SELECT COALESCE(SUM(delta_e8),0) FROM m_invoice_line b WHERE b.tenant_id=d.tenant_id
 AND b.origin_key IN (d.child_run,'delegate-'||d.delegation_id,w.child_run)) AS amount_e8
 FROM m_delegation d JOIN m_runtime_instance i ON i.tenant_id=d.tenant_id AND i.space_id=d.child_space AND d.child_run=i.run_id
 LEFT JOIN m_delegation_wait w ON w.tenant_id=d.tenant_id AND w.delegation_id=d.delegation_id
 LEFT JOIN m_delegation_receipt r ON r.tenant_id=d.tenant_id AND d.delegation_id=r.delegation_id AND r.revision=1
 WHERE d.tenant_id=? AND d.job_id=? AND d.kind='internal' ORDER BY d.step_id;
-- name: collab.child
SELECT d.*,j.space_id AS consumer_space,i.instance_id,i.resource_key,l.lease_id,p.rev,p.owner_epoch,h.outcome,h.cleaned_ms
 FROM m_delegation d JOIN m_runtime_instance i ON i.tenant_id=d.tenant_id AND i.space_id=d.child_space AND d.child_run=i.run_id
 JOIN m_instance_lease l USING(tenant_id,space_id,instance_id)
 JOIN m_provider_resource p USING(tenant_id,space_id,resource_key)
 JOIN m_runtime_isolation h ON d.tenant_id=h.tenant_id AND d.child_run=h.run_id
 JOIN m_job j ON d.tenant_id=j.tenant_id AND d.job_id=j.job_id
 WHERE d.tenant_id=? AND d.delegation_id=? AND d.state='running' AND i.ended_ms IS NULL;
-- name: collab.stale
SELECT delegation_id FROM m_delegation WHERE tenant_id=? AND kind='internal' AND state='running' AND deadline_ms<=? LIMIT 50;
-- name: collab.pause
INSERT INTO m_delegation_wait
 SELECT tenant_id,delegation_id,root_run,parent_run,child_space,child_run,?,?,?,NULL
 FROM m_delegation WHERE tenant_id=? AND delegation_id=? AND state='running' AND kind='internal';
-- name: collab.wait
SELECT w.step_id,w.expires_ms,d.delegation_id FROM m_delegation d JOIN m_delegation_wait w USING(tenant_id,delegation_id)
 WHERE d.tenant_id=? AND d.job_id=? AND d.state='waiting' AND w.resumed_ms IS NULL;
-- name: collab.consume
UPDATE m_delegation_wait AS w SET resumed_ms=?
 WHERE tenant_id=? AND delegation_id=? AND resumed_ms IS NULL AND expires_ms>?
 AND EXISTS (SELECT 1 FROM m_delegation d JOIN m_job_wait j USING(tenant_id,job_id)
  JOIN m_task_step s ON s.tenant_id=j.tenant_id AND s.job_id=j.job_id AND s.step_id=j.step_id
  WHERE d.tenant_id=w.tenant_id AND d.delegation_id=w.delegation_id AND d.state='waiting'
  AND j.step_id=w.step_id AND j.closed_ms IS NOT NULL AND j.closed_ms>=w.saved_ms
  AND ((j.step_id='tool' AND s.state='succeeded' AND s.call_id IS NOT NULL) OR
   (j.step_id='input' AND EXISTS (SELECT 1 FROM m_runtime_input i WHERE i.tenant_id=j.tenant_id AND i.job_id=j.job_id AND i.ordinal=2))));
-- name: collab.resume
UPDATE m_delegation SET root_run=?,parent_run=?,child_run=?,deadline_ms=?,state='running'
 WHERE tenant_id=? AND delegation_id=? AND state='waiting' AND child_space=?;
-- name: collab.parent
SELECT
 COALESCE(sum((SELECT COALESCE(sum(delta_e8),0) FROM m_invoice_line b WHERE b.tenant_id=a.tenant_id
    AND b.origin_key IN ('job-'||a.attempt_id,CASE WHEN i.acquired_epoch=1 THEN i.resource_key END))),0) AS amount_e8,
 count(i.instance_id) AS instances,count(i.ended_ms) AS released
 FROM m_job_attempt a LEFT JOIN m_execution_run e ON e.tenant_id=a.tenant_id AND e.job_id=a.execution_id
 LEFT JOIN m_runtime_instance i USING(tenant_id,space_id,run_id)
 WHERE a.tenant_id=? AND a.job_id=?;
-- name: collab.costOrigins
WITH branches AS (
 SELECT d.tenant_id,d.delegation_id,d.child_run,w.child_run AS paused FROM m_delegation d
 LEFT JOIN m_delegation_wait w USING(tenant_id,delegation_id)
 WHERE d.tenant_id=? AND d.job_id=? AND d.kind='internal'
)
SELECT child_run AS origin,0 AS uncertain FROM branches
UNION SELECT paused,0 FROM branches WHERE paused IS NOT NULL
UNION SELECT m.origin_key,0 FROM branches d JOIN m_metered_call m ON m.tenant_id=d.tenant_id
 AND m.origin_key='delegate-'||d.delegation_id;
