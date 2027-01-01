CREATE TABLE m_sandbox_template (
 tenant_id TEXT NOT NULL REFERENCES m_tenant(tenant_id), template_id TEXT NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('fast','aliyun')), engine TEXT NOT NULL CHECK(engine IN ('codex','dsh')),
 PRIMARY KEY(tenant_id,template_id)
);
-- statement
CREATE TABLE m_runtime_suite (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,suite_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 scope_hash TEXT NOT NULL,timeout_seconds INTEGER NOT NULL CHECK(timeout_seconds BETWEEN 1 AND 86400),
 reserve_seconds INTEGER NOT NULL CHECK(reserve_seconds>0 AND reserve_seconds<timeout_seconds),
 idle_seconds INTEGER NOT NULL CHECK(idle_seconds BETWEEN 0 AND 86400),
 CHECK(suite_id IN('E1','E2') OR (suite_id IN('E3','E4') AND idle_seconds=0 AND timeout_seconds>=60)),
 PRIMARY KEY(tenant_id,space_id,suite_id,revision),UNIQUE(tenant_id,scope_hash),
 FOREIGN KEY(tenant_id,space_id) REFERENCES m_space(tenant_id,space_id),
 FOREIGN KEY(tenant_id,suite_id) REFERENCES m_sandbox_template(tenant_id,template_id)
);
-- statement
CREATE TABLE m_suite_check (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,suite_id TEXT NOT NULL,revision INTEGER NOT NULL,
 evidence TEXT NOT NULL CHECK(evidence IN('unverified','simulated')),proof_hash TEXT NOT NULL,expires_ms INTEGER NOT NULL,
 check_no INTEGER NOT NULL CHECK(check_no>0),PRIMARY KEY(tenant_id,space_id,suite_id,revision,check_no),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision) REFERENCES m_runtime_suite(tenant_id,space_id,suite_id,revision)
);
-- statement
CREATE TABLE m_suite_release (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,suite_id TEXT NOT NULL,revision INTEGER NOT NULL,
 sequence INTEGER NOT NULL,action TEXT NOT NULL CHECK(action IN('publish','withdraw')),actor_id TEXT NOT NULL,at_ms INTEGER NOT NULL,
 check_no INTEGER NOT NULL,PRIMARY KEY(tenant_id,space_id,suite_id,revision,sequence),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision,check_no) REFERENCES m_suite_check(tenant_id,space_id,suite_id,revision,check_no),
 FOREIGN KEY(tenant_id,actor_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_allowed_suite (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,suite_id TEXT NOT NULL,revision INTEGER NOT NULL,sequence INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,suite_id,revision),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision,sequence) REFERENCES m_suite_release(tenant_id,space_id,suite_id,revision,sequence)
);
-- statement
CREATE TABLE m_environment (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,environment_id TEXT NOT NULL,suite_id TEXT NOT NULL,revision INTEGER NOT NULL,
 release_sequence INTEGER NOT NULL,PRIMARY KEY(tenant_id,space_id,environment_id),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision,release_sequence) REFERENCES m_suite_release(tenant_id,space_id,suite_id,revision,sequence)
);
-- statement
CREATE TABLE m_environment_access (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,environment_id TEXT NOT NULL,author_id TEXT NOT NULL,granted_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,environment_id),
 FOREIGN KEY(tenant_id,space_id,environment_id) REFERENCES m_environment(tenant_id,space_id,environment_id),
 FOREIGN KEY(tenant_id,author_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_deployment_default (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,environment_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,space_id),
 FOREIGN KEY(tenant_id,space_id,environment_id) REFERENCES m_environment_access(tenant_id,space_id,environment_id)
);
-- statement
CREATE VIEW runtime_suite_status AS
 SELECT s.*,t.provider,t.engine,c.evidence,c.proof_hash,c.expires_ms,c.check_no,r.action,r.check_no AS released_check,
 COALESCE(r.sequence,0) AS sequence,a.sequence AS allowed_sequence
 FROM m_runtime_suite s JOIN m_sandbox_template t ON t.tenant_id=s.tenant_id AND t.template_id=s.suite_id
 JOIN m_suite_check c USING(tenant_id,space_id,suite_id,revision)
 LEFT JOIN m_suite_release r USING(tenant_id,space_id,suite_id,revision)
 LEFT JOIN m_allowed_suite a USING(tenant_id,space_id,suite_id,revision)
 WHERE c.check_no=(SELECT max(x.check_no) FROM m_suite_check x WHERE x.tenant_id=s.tenant_id
 AND x.space_id=s.space_id AND x.suite_id=s.suite_id AND x.revision=s.revision)
 AND (r.sequence IS NULL OR r.sequence=(SELECT max(sequence) FROM m_suite_release p
 WHERE p.tenant_id=s.tenant_id AND p.space_id=s.space_id AND p.suite_id=s.suite_id AND p.revision=s.revision));
-- statement
CREATE TABLE m_workspace (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,session_id TEXT NOT NULL,
 suite_id TEXT NOT NULL,revision INTEGER NOT NULL,synthetic INTEGER NOT NULL CHECK(synthetic IN(0,1)),
 scope_hash TEXT NOT NULL,writer_epoch INTEGER NOT NULL DEFAULT 0,check_no INTEGER NOT NULL,
 FOREIGN KEY(tenant_id,space_id,suite_id,revision,check_no) REFERENCES m_suite_check(tenant_id,space_id,suite_id,revision,check_no),
 PRIMARY KEY(tenant_id,space_id,workspace_id),UNIQUE(tenant_id,space_id,owner_id,session_id,synthetic),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision) REFERENCES m_runtime_suite(tenant_id,space_id,suite_id,revision),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES m_member(tenant_id,member_id)
);
-- statement
CREATE TABLE m_runtime_queue (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,job_id TEXT NOT NULL,workspace_id TEXT NOT NULL,
 identity_epoch INTEGER NOT NULL,membership_epoch INTEGER NOT NULL,environment_id TEXT,consumer_space TEXT,
 state TEXT NOT NULL CHECK(state IN('queued','running','done','aborted')),created_ms INTEGER NOT NULL,
 not_before_ms INTEGER NOT NULL DEFAULT 0 CHECK(typeof(not_before_ms)='integer' AND not_before_ms BETWEEN 0 AND 9007199254740991),
 PRIMARY KEY(tenant_id,space_id,job_id),
 FOREIGN KEY(tenant_id,space_id,workspace_id) REFERENCES m_workspace(tenant_id,space_id,workspace_id),
 FOREIGN KEY(tenant_id,space_id,environment_id) REFERENCES m_environment(tenant_id,space_id,environment_id)
);
-- statement
CREATE TABLE m_suite_probe (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,suite_id TEXT NOT NULL,revision INTEGER NOT NULL,
 check_no INTEGER NOT NULL,sequence INTEGER NOT NULL,inspector TEXT NOT NULL,first_job TEXT NOT NULL,second_job TEXT,
 PRIMARY KEY(tenant_id,space_id,suite_id,revision,check_no),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision,check_no) REFERENCES m_suite_check(tenant_id,space_id,suite_id,revision,check_no),
 FOREIGN KEY(tenant_id,space_id,suite_id,revision,sequence) REFERENCES m_suite_release(tenant_id,space_id,suite_id,revision,sequence),
 FOREIGN KEY(tenant_id,inspector) REFERENCES m_member(tenant_id,member_id),
 FOREIGN KEY(tenant_id,space_id,first_job) REFERENCES m_runtime_queue(tenant_id,space_id,job_id),
 FOREIGN KEY(tenant_id,space_id,second_job) REFERENCES m_runtime_queue(tenant_id,space_id,job_id),
 UNIQUE(tenant_id,space_id,first_job),UNIQUE(tenant_id,space_id,second_job)
);
-- statement
CREATE UNIQUE INDEX runtime_workspace_busy ON m_runtime_queue(tenant_id,space_id,workspace_id)
 WHERE state IN('queued','running');
-- statement
CREATE INDEX runtime_due ON m_runtime_queue(tenant_id,space_id,not_before_ms,created_ms,job_id)
 WHERE state='queued';
-- statement
CREATE TABLE m_execution_node (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,node_id TEXT NOT NULL,seen_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,node_id),
 FOREIGN KEY(tenant_id,space_id,node_id) REFERENCES m_space_member(tenant_id,space_id,member_id)
);
-- statement
CREATE TABLE m_provider_resource (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,resource_key TEXT NOT NULL,workspace_id TEXT NOT NULL,
 allocation_id TEXT NOT NULL UNIQUE,provider_receipt TEXT UNIQUE,owner_kind TEXT NOT NULL
 CHECK(owner_kind IN('creating','active','custody','cleaning','pending','released')),
 owner_epoch INTEGER NOT NULL CHECK(owner_epoch>0),holder_id TEXT NOT NULL,expires_ms INTEGER NOT NULL,
 hold_until_ms INTEGER NOT NULL DEFAULT 0,rev INTEGER NOT NULL DEFAULT 1,pool_id TEXT CHECK(pool_id IS NULL),
 PRIMARY KEY(tenant_id,space_id,resource_key),
 FOREIGN KEY(tenant_id,space_id,workspace_id) REFERENCES m_workspace(tenant_id,space_id,workspace_id)
);
-- statement
CREATE UNIQUE INDEX runtime_workspace_custody ON m_provider_resource(tenant_id,space_id,workspace_id)
 WHERE owner_kind!='released';
-- statement
CREATE INDEX runtime_custody_due ON m_provider_resource(tenant_id,space_id,owner_kind,hold_until_ms);
-- statement
CREATE TABLE m_capacity_claim (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,resource_key TEXT NOT NULL,held_ms INTEGER NOT NULL,released_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,resource_key),
 FOREIGN KEY(tenant_id,space_id,resource_key) REFERENCES m_provider_resource(tenant_id,space_id,resource_key)
);
-- statement
CREATE TABLE m_execution_run (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,job_id TEXT NOT NULL,node_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('creating','allocated','connecting','active','generating','answered','finalizing','saved','detached','releasing','released','pending','aborted')),
 started_ms INTEGER NOT NULL,deadline_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,run_id),UNIQUE(tenant_id,space_id,job_id),
 FOREIGN KEY(tenant_id,space_id,job_id) REFERENCES m_runtime_queue(tenant_id,space_id,job_id),
 FOREIGN KEY(tenant_id,space_id,node_id) REFERENCES m_execution_node(tenant_id,space_id,node_id)
);
-- statement
CREATE TABLE m_job_lease (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,lease_id TEXT NOT NULL UNIQUE,
 job_epoch INTEGER NOT NULL,holder TEXT NOT NULL,expires_ms INTEGER NOT NULL,ended_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
-- statement
CREATE TABLE m_runtime_instance (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,instance_id TEXT NOT NULL,run_id TEXT NOT NULL,
 resource_key TEXT NOT NULL,acquired_epoch INTEGER NOT NULL,ended_ms INTEGER,outcome TEXT,pool_id TEXT CHECK(pool_id IS NULL),
 PRIMARY KEY(tenant_id,space_id,instance_id),UNIQUE(tenant_id,space_id,run_id),
 UNIQUE(tenant_id,space_id,resource_key,acquired_epoch),
 FOREIGN KEY(tenant_id,space_id,resource_key) REFERENCES m_provider_resource(tenant_id,space_id,resource_key),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
-- statement
CREATE UNIQUE INDEX runtime_one_holder ON m_runtime_instance(tenant_id,space_id,resource_key) WHERE ended_ms IS NULL;
-- statement
CREATE TABLE m_instance_lease (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,instance_id TEXT NOT NULL,lease_id TEXT NOT NULL UNIQUE,
 instance_epoch INTEGER NOT NULL,holder TEXT NOT NULL,expires_ms INTEGER NOT NULL,ended_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,instance_id),
 FOREIGN KEY(tenant_id,space_id,instance_id) REFERENCES m_runtime_instance(tenant_id,space_id,instance_id)
);
-- statement
CREATE TABLE m_resource_observation (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,resource_key TEXT NOT NULL,owner_epoch INTEGER NOT NULL,
 request_id TEXT NOT NULL,kind TEXT NOT NULL,proof_hash TEXT NOT NULL,observed_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,resource_key,owner_epoch,request_id,kind),
 FOREIGN KEY(tenant_id,space_id,resource_key) REFERENCES m_provider_resource(tenant_id,space_id,resource_key)
);
-- statement
CREATE TABLE m_release_intent (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,resource_key TEXT NOT NULL,owner_epoch INTEGER NOT NULL,
 request_id TEXT NOT NULL,holder TEXT NOT NULL,created_ms INTEGER NOT NULL,confirmed_ms INTEGER,dispatched_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,resource_key),
 FOREIGN KEY(tenant_id,space_id,resource_key) REFERENCES m_provider_resource(tenant_id,space_id,resource_key)
);
-- statement
CREATE TABLE m_finish_intent (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,created_ms INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);

-- statement
CREATE TABLE m_mount_request (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,mount_id TEXT NOT NULL UNIQUE,
 candidate_id TEXT NOT NULL UNIQUE,base_version INTEGER NOT NULL,proof TEXT,
 PRIMARY KEY(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
-- statement
CREATE TABLE m_writer_grant (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,workspace_id TEXT NOT NULL,writer_epoch INTEGER NOT NULL,
 run_id TEXT NOT NULL,ended_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,workspace_id,writer_epoch),UNIQUE(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,workspace_id) REFERENCES m_workspace(tenant_id,space_id,workspace_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
-- statement
CREATE UNIQUE INDEX runtime_one_writer ON m_writer_grant(tenant_id,space_id,workspace_id) WHERE ended_ms IS NULL;
-- statement
CREATE TABLE m_storage_copy (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,copy_id TEXT NOT NULL,workspace_id TEXT NOT NULL,
 digest TEXT NOT NULL,size_bytes INTEGER NOT NULL CHECK(size_bytes>0),confirmed_ms INTEGER NOT NULL,
 run_id TEXT NOT NULL,thread_id TEXT NOT NULL,native_offset INTEGER NOT NULL CHECK(native_offset>0),
 PRIMARY KEY(tenant_id,space_id,copy_id),UNIQUE(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,workspace_id) REFERENCES m_workspace(tenant_id,space_id,workspace_id)
);
-- statement
CREATE TABLE m_checkpoint (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,workspace_id TEXT NOT NULL,version INTEGER NOT NULL,
 run_id TEXT NOT NULL,copy_id TEXT NOT NULL,thread_id TEXT NOT NULL,native_offset INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,workspace_id,version),UNIQUE(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,workspace_id) REFERENCES m_workspace(tenant_id,space_id,workspace_id),
 FOREIGN KEY(tenant_id,space_id,copy_id) REFERENCES m_storage_copy(tenant_id,space_id,copy_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
-- statement
CREATE TABLE m_workspace_head (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,workspace_id TEXT NOT NULL,version INTEGER NOT NULL,
 PRIMARY KEY(tenant_id,space_id,workspace_id),
 FOREIGN KEY(tenant_id,space_id,workspace_id,version) REFERENCES m_checkpoint(tenant_id,space_id,workspace_id,version)
);
-- statement
CREATE TABLE m_restore_check (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,scope_hash TEXT NOT NULL,proof_hash TEXT NOT NULL,
 PRIMARY KEY(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
-- statement
CREATE TABLE m_runtime_turn (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,origin TEXT NOT NULL UNIQUE,
 request_hash TEXT NOT NULL,result_id TEXT,result_hash TEXT,
 PRIMARY KEY(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,result_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE VIEW runtime_workspace_status AS SELECT w.rowid AS created_order,w.*,COALESCE(h.version,0) AS head_version,
 CASE WHEN a.result_id IS NOT NULL AND r.state='aborted' THEN 'gap'
 WHEN a.result_id IS NOT NULL AND r.state IN ('answered','finalizing','saved','releasing') THEN 'pending'
 WHEN h.version IS NOT NULL THEN 'confirmed' ELSE 'empty' END AS checkpoint_state
 FROM m_workspace w LEFT JOIN m_workspace_head h USING(tenant_id,space_id,workspace_id)
 LEFT JOIN m_writer_grant g USING(tenant_id,space_id,workspace_id,writer_epoch)
 LEFT JOIN m_execution_run r USING(tenant_id,space_id,run_id)
 LEFT JOIN m_runtime_turn a USING(tenant_id,space_id,run_id);
-- statement
CREATE VIEW runtime_schedule AS SELECT
 q.tenant_id,q.space_id,q.job_id,q.workspace_id,q.identity_epoch,q.membership_epoch,q.environment_id,q.consumer_space,q.created_ms,
 q.not_before_ms,q.state AS job_state,w.owner_id,w.session_id,w.suite_id,w.revision,w.synthetic,w.scope_hash,w.writer_epoch,w.check_no,s.check_no AS active_check,
 CASE WHEN w.synthetic=1 AND s.provider='fast' AND p.sequence=s.sequence AND p.inspector=w.owner_id
 AND q.job_id IN(p.first_job,p.second_job) THEN 1 ELSE 0 END AS probe,
 CASE WHEN q.job_id=p.second_job THEN prior.node_id END AS exclude_node,
 s.provider,s.engine,s.timeout_seconds,s.reserve_seconds,s.idle_seconds,s.expires_ms AS proof_expires,
 COALESCE(h.version,0) AS version,c.copy_id,c.thread_id,c.native_offset,f.digest,f.size_bytes
 FROM m_runtime_queue q JOIN m_workspace w USING(tenant_id,space_id,workspace_id)
 JOIN runtime_suite_status s USING(tenant_id,space_id,suite_id,revision)
 LEFT JOIN m_suite_probe p ON p.tenant_id=w.tenant_id AND p.space_id=w.space_id AND p.suite_id=w.suite_id
 AND p.revision=w.revision AND p.check_no=w.check_no
 LEFT JOIN m_execution_run prior ON prior.tenant_id=p.tenant_id AND prior.space_id=p.space_id AND prior.job_id=p.first_job
 LEFT JOIN m_workspace_head h USING(tenant_id,space_id,workspace_id)
 LEFT JOIN m_checkpoint c USING(tenant_id,space_id,workspace_id,version)
 LEFT JOIN m_storage_copy f USING(tenant_id,space_id,workspace_id,copy_id);
-- statement
CREATE VIEW runtime_active AS SELECT q.*,r.run_id,r.node_id,r.state,r.deadline_ms,i.instance_id,i.resource_key,
 i.acquired_epoch,i.ended_ms,l.job_epoch,l.lease_id AS job_lease,l.expires_ms AS job_until,l.ended_ms AS job_end,
 k.instance_epoch,k.lease_id AS instance_lease,k.expires_ms AS instance_until,k.ended_ms AS instance_end,
 p.allocation_id,p.provider_receipt,p.owner_kind,p.owner_epoch,p.holder_id,p.expires_ms,p.hold_until_ms,p.rev,
 m.mount_id,m.candidate_id,m.base_version,g.writer_epoch AS issued_writer,g.ended_ms AS writer_end,
 z.kind AS finish_kind
 FROM runtime_schedule q JOIN m_execution_run r USING(tenant_id,space_id,job_id)
 JOIN m_runtime_instance i USING(tenant_id,space_id,run_id)
 JOIN m_job_lease l USING(tenant_id,space_id,run_id)
 JOIN m_instance_lease k USING(tenant_id,space_id,instance_id)
 JOIN m_provider_resource p USING(tenant_id,space_id,workspace_id,resource_key)
 JOIN m_mount_request m USING(tenant_id,space_id,run_id)
 JOIN m_writer_grant g USING(tenant_id,space_id,workspace_id,run_id)
 LEFT JOIN m_finish_intent z USING(tenant_id,space_id,run_id);

-- statement
CREATE TABLE m_runtime_isolation (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,owner_id TEXT NOT NULL,origin_hash TEXT NOT NULL,
 purpose TEXT NOT NULL CHECK(purpose IN('trial','edit','delegate')),environment_id TEXT NOT NULL,file_key TEXT NOT NULL,consumer_space TEXT,
 expires_ms INTEGER NOT NULL,outcome TEXT,cleaned_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,run_id),UNIQUE(tenant_id,space_id,owner_id,origin_hash),
 FOREIGN KEY(tenant_id,space_id,environment_id) REFERENCES m_environment(tenant_id,space_id,environment_id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES m_member(tenant_id,member_id)
);

-- statement
CREATE TABLE m_runtime_sample (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,job_id TEXT NOT NULL,content_id TEXT NOT NULL,
 PRIMARY KEY(tenant_id,space_id,job_id),
 FOREIGN KEY(tenant_id,space_id,job_id) REFERENCES m_runtime_queue(tenant_id,space_id,job_id),
 FOREIGN KEY(tenant_id,content_id) REFERENCES m_tenant_content(tenant_id,content_id)
);
-- statement
CREATE TABLE m_runtime_connection (
 tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,run_id TEXT NOT NULL,request_id TEXT NOT NULL,
 old_expiry INTEGER NOT NULL,new_expiry INTEGER,connected_ms INTEGER,
 PRIMARY KEY(tenant_id,space_id,run_id),
 FOREIGN KEY(tenant_id,space_id,run_id) REFERENCES m_execution_run(tenant_id,space_id,run_id)
);
