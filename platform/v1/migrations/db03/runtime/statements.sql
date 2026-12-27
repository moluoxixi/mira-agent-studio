-- name: runtime.template
INSERT INTO m_sandbox_template VALUES(?,?,?,?) ON CONFLICT DO NOTHING;
-- name: runtime.configure
INSERT INTO m_runtime_suite VALUES(?,?,?,?,?,?,?,?);
-- name: runtime.proof
INSERT INTO m_suite_check VALUES(?,?,?,?,?,?,?,?);
-- name: runtime.decide
INSERT INTO m_suite_release VALUES(?,?,?,?,?,?,?,?,?);
-- name: runtime.allow
INSERT INTO m_allowed_suite VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,space_id,suite_id,revision)
DO UPDATE SET sequence=excluded.sequence;
-- name: runtime.disallow
DELETE FROM m_allowed_suite WHERE tenant_id=? AND space_id=? AND suite_id=? AND revision=?;
-- name: runtime.latest
SELECT * FROM runtime_suite_status WHERE tenant_id=? AND space_id=? AND suite_id=? ORDER BY revision DESC LIMIT 1;
-- name: runtime.suite
SELECT * FROM runtime_suite_status WHERE tenant_id=? AND space_id=? AND suite_id=? AND revision=?;
-- name: runtime.bind
INSERT INTO m_environment VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING;
-- name: runtime.grant
INSERT INTO m_environment_access VALUES(?,?,?,?,?);
-- name: runtime.default
INSERT INTO m_deployment_default VALUES(?,?,?) ON CONFLICT DO NOTHING;
-- name: runtime.bindings
SELECT e.environment_id AS environmentId,e.suite_id AS suiteId,s.* FROM m_environment e
JOIN m_environment_access USING(tenant_id,space_id,environment_id)
JOIN runtime_suite_status s USING(tenant_id,space_id,suite_id,revision)
WHERE e.tenant_id=? AND e.space_id=? AND e.release_sequence=s.sequence AND s.allowed_sequence=s.sequence AND s.action='publish' AND s.expires_ms>?
ORDER BY e.environment_id LIMIT 100;
-- name: runtime.environment
SELECT s.* FROM m_environment e JOIN m_environment_access USING(tenant_id,space_id,environment_id)
JOIN runtime_suite_status s USING(tenant_id,space_id,suite_id,revision)
WHERE e.tenant_id=? AND e.space_id=? AND e.environment_id=? AND e.release_sequence=s.sequence;
-- name: runtime.workspace
SELECT * FROM runtime_workspace_status WHERE tenant_id=? AND space_id=? AND owner_id=? AND session_id=? AND synthetic=?;
-- name: runtime.newWorkspace
INSERT INTO m_workspace(tenant_id,space_id,workspace_id,owner_id,session_id,suite_id,revision,synthetic,scope_hash,check_no)
VALUES(?,?,?,?,?,?,?,?,?,?);
-- name: runtime.job
SELECT * FROM m_runtime_queue WHERE tenant_id=? AND space_id=? AND job_id=?;
-- name: runtime.enqueue
INSERT INTO m_runtime_queue(tenant_id,space_id,job_id,workspace_id,identity_epoch,membership_epoch,
 environment_id,consumer_space,state,created_ms,not_before_ms)
VALUES(?,?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT DO NOTHING;
-- name: runtime.resources
SELECT resource_key AS resourceKey,allocation_id AS allocationId,owner_kind AS state,owner_epoch AS ownerEpoch,
 expires_ms AS expiresAt,hold_until_ms AS holdUntil,rev AS revision
FROM m_provider_resource WHERE tenant_id=? AND space_id=? ORDER BY rowid DESC LIMIT 100;
-- name: runtime.disks
SELECT workspace_id AS workspaceId,suite_id AS suiteId,revision,writer_epoch AS writerEpoch,
 head_version AS headVersion,checkpoint_state AS checkpointState
FROM runtime_workspace_status WHERE tenant_id=? AND space_id=? ORDER BY created_order DESC LIMIT 100;

-- name: runtime.select
SELECT q.* FROM runtime_schedule q WHERE q.tenant_id=? AND q.space_id=? AND q.job_state='queued'
 AND q.not_before_ms<=? AND (? IS NULL OR q.job_id=?) AND (? IS NULL OR q.provider=?)
 AND q.check_no=q.active_check AND (q.exclude_node IS NULL OR q.exclude_node<>?)
 ORDER BY q.created_ms,q.job_id LIMIT 32;
-- name: runtime.node
INSERT INTO m_execution_node VALUES(?,?,?,?) ON CONFLICT(tenant_id,space_id,node_id) DO UPDATE SET seen_ms=excluded.seen_ms;
-- name: runtime.resource
SELECT * FROM m_provider_resource WHERE tenant_id=? AND space_id=? AND workspace_id=? AND owner_kind!='released';
-- name: runtime.occupied
WITH scope(tenant) AS (VALUES(?))
SELECT (SELECT count(*) FROM m_capacity_claim WHERE tenant_id=scope.tenant AND released_ms IS NULL)
 + (SELECT count(*) FROM m_runtime_isolation WHERE tenant_id=scope.tenant AND cleaned_ms IS NULL AND purpose!='delegate') AS n
FROM scope;
-- name: runtime.allocate
INSERT INTO m_provider_resource(tenant_id,space_id,resource_key,workspace_id,allocation_id,owner_kind,owner_epoch,holder_id,expires_ms)
 VALUES(?,?,?,?,?,'creating',1,?,?);
-- name: runtime.capacity
INSERT INTO m_capacity_claim VALUES(?,?,?,?,NULL);
-- name: runtime.claim
UPDATE m_runtime_queue SET state='running' WHERE tenant_id=? AND space_id=? AND job_id=? AND state='queued' AND not_before_ms<=?;
-- name: runtime.run
INSERT INTO m_execution_run VALUES(?,?,?,?,?,?,?,?);
-- name: runtime.lease
INSERT INTO m_job_lease VALUES(?,?,?,?,1,?,?,NULL);
-- name: runtime.instance
INSERT INTO m_runtime_instance(tenant_id,space_id,instance_id,run_id,resource_key,acquired_epoch)
 VALUES(?,?,?,?,?,?);
-- name: runtime.instanceLease
INSERT INTO m_instance_lease VALUES(?,?,?,?,1,?,?,NULL);
-- name: runtime.mountPlan
INSERT INTO m_mount_request VALUES(?,?,?,?,?,?,NULL);
-- name: runtime.nextWriter
UPDATE m_workspace SET writer_epoch=writer_epoch+1 WHERE tenant_id=? AND space_id=? AND workspace_id=? AND writer_epoch=?;
-- name: runtime.writer
INSERT INTO m_writer_grant VALUES(?,?,?,?,?,NULL);
-- name: runtime.active
SELECT * FROM runtime_active WHERE tenant_id=? AND space_id=? AND run_id=?;
-- name: runtime.state
UPDATE m_execution_run SET state=? WHERE tenant_id=? AND space_id=? AND run_id=? AND state=?;
-- name: runtime.renewJob
UPDATE m_job_lease SET expires_ms=? WHERE tenant_id=? AND space_id=? AND run_id=? AND lease_id=? AND job_epoch=?
 AND holder=? AND ended_ms IS NULL AND expires_ms>?;
-- name: runtime.renewInstance
UPDATE m_instance_lease SET expires_ms=? WHERE tenant_id=? AND space_id=? AND instance_id=? AND lease_id=? AND instance_epoch=?
 AND holder=? AND ended_ms IS NULL AND expires_ms>?;
-- name: runtime.observe
INSERT INTO m_resource_observation VALUES(?,?,?,?,?,?,?,?);
-- name: runtime.findReceipt
SELECT resource_key FROM m_provider_resource WHERE provider_receipt=?;
-- name: runtime.record
UPDATE m_provider_resource SET owner_kind=?,provider_receipt=COALESCE(provider_receipt,?),rev=rev+1
 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND holder_id=? AND rev=?
 AND owner_kind IN ('creating','pending','active');
-- name: runtime.finish
INSERT INTO m_finish_intent VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING;
-- name: runtime.retire
UPDATE m_provider_resource SET owner_kind='cleaning',rev=rev+1
 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND rev=? AND owner_kind IN ('active','custody');
-- name: runtime.releaseIntent
INSERT INTO m_release_intent(tenant_id,space_id,resource_key,owner_epoch,request_id,holder,created_ms)
 VALUES(?,?,?,?,?,?,?);
-- name: runtime.dispatchCleanup
UPDATE m_release_intent SET dispatched_ms=? WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=?
 AND holder=? AND request_id=? AND dispatched_ms IS NULL AND confirmed_ms IS NULL;
-- name: runtime.releaseReceipt
UPDATE m_release_intent SET confirmed_ms=? WHERE tenant_id=? AND space_id=? AND resource_key=?
 AND owner_epoch=? AND holder=? AND confirmed_ms IS NULL;
-- name: runtime.release
UPDATE m_provider_resource SET owner_kind='released',rev=rev+1
 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND rev=? AND owner_kind='cleaning';
-- name: runtime.unallocated
UPDATE m_provider_resource SET owner_kind='released',rev=rev+1
 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND rev=?
 AND provider_receipt IS NULL AND owner_kind IN ('creating','pending');
-- name: runtime.free
UPDATE m_capacity_claim SET released_ms=? WHERE tenant_id=? AND space_id=? AND resource_key=? AND released_ms IS NULL;
-- name: runtime.stopWriter
UPDATE m_writer_grant SET ended_ms=? WHERE tenant_id=? AND space_id=? AND run_id=? AND writer_epoch=? AND ended_ms IS NULL;
-- name: runtime.stopInstance
UPDATE m_runtime_instance SET ended_ms=?,outcome=? WHERE tenant_id=? AND space_id=? AND instance_id=?
 AND acquired_epoch=? AND ended_ms IS NULL;
-- name: runtime.stopInstanceLease
UPDATE m_instance_lease SET ended_ms=? WHERE tenant_id=? AND space_id=? AND instance_id=? AND lease_id=? AND ended_ms IS NULL;
-- name: runtime.stopJobLease
UPDATE m_job_lease SET ended_ms=? WHERE tenant_id=? AND space_id=? AND run_id=? AND lease_id=? AND ended_ms IS NULL;
-- name: runtime.end
UPDATE m_runtime_queue SET state=? WHERE tenant_id=? AND space_id=? AND job_id=? AND state='running';
-- name: runtime.mount
UPDATE m_mount_request SET proof=? WHERE tenant_id=? AND space_id=? AND run_id=? AND mount_id=? AND proof IS NULL;
-- name: runtime.restore
INSERT INTO m_restore_check VALUES(?,?,?,?,?);
-- name: runtime.turn
INSERT INTO m_runtime_turn VALUES(?,?,?,?,?,NULL,NULL);
-- name: runtime.answer
UPDATE m_runtime_turn SET result_id=?,result_hash=? WHERE tenant_id=? AND space_id=? AND run_id=?
 AND request_hash=? AND result_id IS NULL;
-- name: runtime.result
SELECT * FROM m_runtime_turn WHERE tenant_id=? AND space_id=? AND run_id=?;
-- name: runtime.copy
INSERT INTO m_storage_copy VALUES(?,?,?,?,?,?,?,?,?,?);
-- name: runtime.checkpoint
INSERT INTO m_checkpoint VALUES(?,?,?,?,?,?,?,?);
-- name: runtime.publish
INSERT INTO m_workspace_head VALUES(?,?,?,?) ON CONFLICT(tenant_id,space_id,workspace_id)
 DO UPDATE SET version=excluded.version WHERE m_workspace_head.version=excluded.version-1;
-- name: runtime.handback
UPDATE m_provider_resource SET owner_kind='custody',owner_epoch=owner_epoch+1,holder_id=workspace_id,hold_until_ms=?,rev=rev+1
 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND holder_id=? AND rev=? AND owner_kind='active';
-- name: runtime.reuse
UPDATE m_provider_resource SET owner_kind='active',owner_epoch=owner_epoch+1,holder_id=?,hold_until_ms=0,rev=rev+1
 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND rev=? AND owner_kind='custody'
 AND hold_until_ms>? AND expires_ms>? AND NOT EXISTS (SELECT 1 FROM m_release_intent r
 WHERE r.tenant_id=m_provider_resource.tenant_id AND r.space_id=m_provider_resource.space_id
 AND r.resource_key=m_provider_resource.resource_key);
-- name: runtime.owned
SELECT p.*,w.owner_id,w.scope_hash,COALESCE(h.version,0) AS version,
 i.request_id AS cleanup_request,i.holder AS cleaner,i.confirmed_ms,i.dispatched_ms,
 COALESCE((SELECT MAX(o.observed_ms) FROM m_resource_observation o WHERE o.tenant_id=i.tenant_id AND o.space_id=i.space_id
 AND o.resource_key=i.resource_key AND o.owner_epoch=i.owner_epoch AND o.kind='cleanup_takeover'),i.created_ms) AS cleanup_since
 FROM m_provider_resource p JOIN m_workspace w USING(tenant_id,space_id,workspace_id)
 LEFT JOIN m_workspace_head h USING(tenant_id,space_id,workspace_id)
 LEFT JOIN m_release_intent i USING(tenant_id,space_id,resource_key,owner_epoch)
 WHERE p.tenant_id=? AND p.space_id=? AND p.resource_key=?;
-- name: runtime.expired
SELECT * FROM runtime_active WHERE tenant_id=? AND space_id=? AND resource_key=? AND ended_ms IS NULL;
-- name: runtime.sweep
SELECT x.*,i.request_id AS cleanup_request,i.holder AS cleaner,
 COALESCE((SELECT MAX(o.observed_ms) FROM m_resource_observation o WHERE o.tenant_id=i.tenant_id AND o.space_id=i.space_id
 AND o.resource_key=i.resource_key AND o.owner_epoch=i.owner_epoch AND o.kind='cleanup_takeover'),i.created_ms) AS cleanup_since
 FROM runtime_active x
 LEFT JOIN m_release_intent i ON i.tenant_id=x.tenant_id AND i.space_id=x.space_id
 AND i.resource_key=x.resource_key AND i.owner_epoch=x.owner_epoch
 WHERE x.tenant_id=? AND x.space_id=? AND x.provider=? AND (x.provider='fast' OR x.synthetic=1) AND
 ((x.ended_ms IS NULL AND x.holder_id=x.instance_id AND x.owner_epoch=x.acquired_epoch
 AND MIN(x.job_until,x.instance_until)<=?) OR
 (x.state='detached' AND x.holder_id=x.workspace_id AND x.owner_epoch=x.acquired_epoch+1
 AND (x.owner_kind='custody' OR (x.owner_kind='cleaning' AND i.holder IS NOT NULL AND i.confirmed_ms IS NULL))))
 ORDER BY COALESCE(i.created_ms,NULLIF(x.hold_until_ms,0),x.instance_until),x.resource_key;
-- name: runtime.holdPolicy
SELECT CASE WHEN l.rule_rev=c.rule_rev AND c.state='sent' AND h.amount_e8=c.max_e8
 THEN CASE WHEN st.space_mode='manual' THEN 9007199254740991 ELSE COALESCE(st.valid_until,0) END
 ELSE 0 END AS authorized_until
 FROM m_metered_call c JOIN m_budget_ledger l USING(tenant_id) JOIN m_tenant_settings st USING(tenant_id)
 LEFT JOIN m_budget_hold h USING(tenant_id,origin_key)
 WHERE c.tenant_id=? AND c.space_id=? AND c.origin_key=? AND c.purpose='runtime.compute';

-- name: runtime.isolate
INSERT INTO m_runtime_isolation VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL);
-- name: runtime.priorIsolation
SELECT * FROM m_runtime_isolation WHERE tenant_id=? AND space_id=? AND owner_id=? AND origin_hash=?;
-- name: runtime.isolation
SELECT * FROM m_runtime_isolation WHERE tenant_id=? AND space_id=? AND run_id=?;
-- name: runtime.byOwner
SELECT * FROM m_runtime_isolation WHERE tenant_id=? AND owner_id=? AND run_id=?;
-- name: runtime.outstanding
SELECT * FROM m_runtime_isolation WHERE tenant_id=? AND cleaned_ms IS NULL;
-- name: runtime.cleaned
UPDATE m_runtime_isolation SET outcome=?,cleaned_ms=? WHERE tenant_id=? AND space_id=? AND run_id=? AND cleaned_ms IS NULL;

-- name: runtime.sample
INSERT INTO m_runtime_sample VALUES(?,?,?,?);
-- name: runtime.example
SELECT c.content_id FROM m_runtime_sample c WHERE tenant_id=? AND space_id=? AND job_id=?;
-- name: runtime.inspect
SELECT q.*,r.state,r.run_id,a.result_id FROM runtime_schedule q
 JOIN m_execution_run r USING(tenant_id,space_id,job_id) JOIN m_runtime_turn a USING(tenant_id,space_id,run_id)
 WHERE q.tenant_id=? AND q.space_id=? AND q.owner_id=? AND q.job_id=? AND q.synthetic=1 AND q.job_state='done';
-- name: runtime.history
SELECT q.job_id,a.result_id FROM m_runtime_queue q JOIN m_execution_run r USING(tenant_id,space_id,job_id)
 JOIN m_runtime_turn a USING(tenant_id,space_id,run_id) JOIN m_checkpoint c USING(tenant_id,space_id,run_id,workspace_id)
 WHERE q.tenant_id=? AND q.space_id=? AND q.workspace_id=? AND q.state='done' AND c.version<=?
 ORDER BY c.version;
-- name: runtime.connectIntent
INSERT INTO m_runtime_connection VALUES(?,?,?,?,?,NULL,NULL);
-- name: runtime.connected
UPDATE m_runtime_connection SET new_expiry=?,connected_ms=? WHERE tenant_id=? AND space_id=? AND run_id=?
 AND new_expiry IS NULL AND old_expiry>=?;
-- name: runtime.window
UPDATE m_provider_resource SET expires_ms=?,rev=rev+1 WHERE tenant_id=? AND space_id=? AND resource_key=?
 AND owner_epoch=? AND holder_id=? AND rev=? AND owner_kind='active' AND expires_ms>=?;
-- name: runtime.connection
SELECT * FROM m_runtime_connection WHERE tenant_id=? AND space_id=? AND run_id=?;
-- name: runtime.cancel
UPDATE m_finish_intent SET kind='abort' WHERE tenant_id=? AND space_id=? AND run_id=? AND kind='complete';

-- name: runtime.candidate
SELECT * FROM m_storage_copy WHERE tenant_id=? AND space_id=? AND copy_id=? AND run_id=?;

-- name: runtime.cancelJob
UPDATE m_runtime_queue SET state='aborted' WHERE tenant_id=? AND job_id=? AND state='queued' AND environment_id IS NOT NULL;
-- name: runtime.recoverJob
UPDATE m_job_lease SET lease_id=?, holder=?, job_epoch=job_epoch+1, expires_ms=?
 WHERE tenant_id=? AND space_id=? AND run_id=? AND lease_id=? AND job_epoch=? AND ended_ms IS NULL;
-- name: runtime.recoverInstance
UPDATE m_instance_lease SET lease_id=?, holder=?, instance_epoch=instance_epoch+1, expires_ms=?
 WHERE tenant_id=? AND space_id=? AND instance_id=? AND lease_id=? AND instance_epoch=? AND ended_ms IS NULL;
-- name: runtime.recover
UPDATE m_execution_run SET node_id=?, state=? WHERE tenant_id=? AND space_id=? AND run_id=? AND node_id=? AND state=?;
-- name: runtime.assumeCleanup
UPDATE m_release_intent SET holder=? WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND confirmed_ms IS NULL;
-- name: runtime.handoff
UPDATE m_provider_resource SET rev=rev+1 WHERE tenant_id=? AND space_id=? AND resource_key=? AND owner_epoch=? AND rev=?
 AND owner_kind IN('creating','pending','active','cleaning');

-- name: runtime.startProbe
INSERT INTO m_suite_probe VALUES(?,?,?,?,?,?,?,?,NULL);
-- name: runtime.continueProbe
UPDATE m_suite_probe SET second_job=? WHERE tenant_id=? AND space_id=? AND suite_id=? AND revision=? AND check_no=?
 AND sequence=? AND inspector=? AND second_job IS NULL;
-- name: runtime.probe
SELECT p.first_job,p.inspector,
 CASE WHEN q.state='aborted' OR next.state='aborted' THEN 'create'
 WHEN q.state<>'done' THEN 'running'
 WHEN one.state<>'released' OR one.ended_ms IS NULL OR one.base_version<>0 OR first.version IS NOT 1
 OR one.owner_kind<>'released' OR one.synthetic<>1 OR one.probe<>1 THEN 'blocked'
 WHEN p.second_job IS NULL THEN 'restore'
 WHEN next.state<>'done' THEN 'running'
 WHEN two.state='released' AND two.ended_ms IS NOT NULL AND two.owner_kind='released'
 AND two.synthetic=1 AND two.probe=1 AND two.base_version=1 AND second.version=2
 AND first.workspace_id=second.workspace_id AND first.thread_id=second.thread_id
 AND first.native_offset=1 AND second.native_offset=2 AND one.node_id<>two.node_id
 AND one.resource_key<>two.resource_key AND restored.scope_hash=two.scope_hash THEN 'ready'
 ELSE 'blocked' END AS phase
 FROM m_suite_probe p JOIN m_runtime_queue q ON q.tenant_id=p.tenant_id AND q.space_id=p.space_id AND q.job_id=p.first_job
 LEFT JOIN m_runtime_queue next ON next.tenant_id=p.tenant_id AND next.space_id=p.space_id AND next.job_id=p.second_job
 LEFT JOIN runtime_active one ON one.tenant_id=p.tenant_id AND one.space_id=p.space_id AND one.job_id=p.first_job
 LEFT JOIN runtime_active two ON two.tenant_id=p.tenant_id AND two.space_id=p.space_id AND two.job_id=p.second_job
 LEFT JOIN m_checkpoint first ON first.tenant_id=p.tenant_id AND first.space_id=p.space_id AND first.run_id=one.run_id
 LEFT JOIN m_checkpoint second ON second.tenant_id=p.tenant_id AND second.space_id=p.space_id AND second.run_id=two.run_id
 LEFT JOIN m_restore_check restored ON restored.tenant_id=p.tenant_id AND restored.space_id=p.space_id AND restored.run_id=two.run_id
 WHERE p.tenant_id=? AND p.space_id=? AND p.suite_id=? AND p.revision=? AND p.check_no=? AND p.sequence=?;
