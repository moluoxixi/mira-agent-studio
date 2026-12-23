-- statement
CREATE TABLE m_outbox (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  outbox_id TEXT NOT NULL CHECK (length(outbox_id) BETWEEN 1 AND 96 AND instr(outbox_id, char(0))=0),
  topic TEXT NOT NULL CHECK (length(topic) BETWEEN 1 AND 64 AND instr(topic, char(0))=0),
  aggregate_key TEXT NOT NULL CHECK (length(aggregate_key) BETWEEN 1 AND 192 AND length(CAST(aggregate_key AS BLOB))<=512 AND instr(aggregate_key, char(0))=0),
  version_no INTEGER NOT NULL CHECK (version_no>0),
  destination TEXT NOT NULL CHECK (length(destination) BETWEEN 1 AND 64 AND instr(destination, char(0))=0),
  body_hash TEXT NOT NULL CHECK (length(body_hash)=64 AND body_hash NOT GLOB '*[^0-9a-f]*'),
  envelope TEXT NOT NULL CHECK (length(envelope) BETWEEN 1 AND 96 AND instr(envelope, char(0))=0),
  due_ms INTEGER NOT NULL CHECK (due_ms>=0),
  lock_until INTEGER CHECK (lock_until>=0),
  state TEXT NOT NULL CHECK (state IN ('ready', 'inflight', 'acked', 'unknown', 'quarantined')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, outbox_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, envelope) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_outbox_01 UNIQUE (tenant_id, team_id, topic, aggregate_key, version_no, destination)
) STRICT;
-- statement
CREATE INDEX ix_outbox_02 ON m_outbox (state, due_ms, tenant_id, team_id);
-- statement
CREATE INDEX ix_outbox_03 ON m_outbox (tenant_id, team_id, envelope);
-- statement
CREATE TRIGGER guard_outbox_update BEFORE UPDATE ON m_outbox FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.outbox_id IS NOT NEW.outbox_id OR OLD.topic IS NOT NEW.topic OR OLD.aggregate_key IS NOT NEW.aggregate_key OR OLD.version_no IS NOT NEW.version_no OR OLD.destination IS NOT NEW.destination OR OLD.body_hash IS NOT NEW.body_hash OR OLD.envelope IS NOT NEW.envelope)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_outbox'); END;
-- statement
CREATE TABLE m_submission (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  channel TEXT NOT NULL CHECK (length(channel) BETWEEN 1 AND 64 AND instr(channel, char(0))=0),
  submission_id TEXT NOT NULL CHECK (length(submission_id) BETWEEN 1 AND 128 AND instr(submission_id, char(0))=0),
  platform_seq INTEGER NOT NULL DEFAULT 0 CHECK (platform_seq>=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  contract_ver TEXT NOT NULL CHECK (length(contract_ver) BETWEEN 1 AND 64 AND instr(contract_ver, char(0))=0),
  request_body TEXT NOT NULL CHECK (length(request_body) BETWEEN 1 AND 96 AND instr(request_body, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, channel, submission_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, job_id) REFERENCES m_job (tenant_id, team_id, session_id, job_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, request_body) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (platform_seq=0),
  CONSTRAINT uq_submission_01 UNIQUE (tenant_id, team_id, job_id)
) STRICT;
-- statement
CREATE INDEX ix_submission_02 ON m_submission (tenant_id, team_id, session_id, created_ms);
-- statement
CREATE INDEX ix_submission_03 ON m_submission (tenant_id, team_id, request_body);
-- statement
CREATE TRIGGER guard_submission_update BEFORE UPDATE ON m_submission FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_submission'); END;
-- statement
CREATE TABLE m_approval_request (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  approval_id TEXT NOT NULL CHECK (length(approval_id) BETWEEN 1 AND 96 AND instr(approval_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  step_id TEXT CHECK (length(step_id) BETWEEN 1 AND 96 AND instr(step_id, char(0))=0),
  ordinal INTEGER CHECK (ordinal>0),
  stage_no INTEGER NOT NULL CHECK (stage_no>0),
  applicant TEXT NOT NULL CHECK (length(applicant) BETWEEN 1 AND 96 AND instr(applicant, char(0))=0),
  assignee TEXT NOT NULL CHECK (length(assignee) BETWEEN 1 AND 96 AND instr(assignee, char(0))=0),
  basis_hash TEXT NOT NULL CHECK (length(basis_hash)=64 AND basis_hash NOT GLOB '*[^0-9a-f]*'),
  basis TEXT NOT NULL CHECK (length(basis) BETWEEN 1 AND 96 AND instr(basis, char(0))=0),
  opened_ms INTEGER NOT NULL CHECK (opened_ms>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'reassigned', 'expired', 'cancelled', 'invalid')),
  decided_ms INTEGER CHECK (decided_ms>=0),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, approval_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, attempt, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, step_id, ordinal) REFERENCES m_task_step (tenant_id, team_id, job_id, step_id, ordinal) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, applicant) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, assignee) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, basis) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (applicant<>assignee AND expires_ms>opened_ms),
  CHECK (((step_id IS NULL AND ordinal IS NULL) OR (step_id IS NOT NULL AND ordinal IS NOT NULL))),
  CHECK (state NOT IN ('approved','rejected') OR (proof_ref IS NOT NULL AND decided_ms IS NOT NULL AND decided_ms>=opened_ms AND decided_ms<expires_ms)),
  CONSTRAINT uq_approval_request_01 UNIQUE (tenant_id, team_id, job_id, approval_id)
) STRICT;
-- statement
CREATE INDEX ix_approval_request_02 ON m_approval_request (tenant_id, team_id, assignee, state, expires_ms);
-- statement
CREATE INDEX ix_approval_request_03 ON m_approval_request (tenant_id, team_id, job_id, attempt, stage_no);
-- statement
CREATE INDEX ix_approval_request_04 ON m_approval_request (tenant_id, team_id, applicant);
-- statement
CREATE INDEX ix_approval_request_05 ON m_approval_request (tenant_id, team_id, basis);
-- statement
CREATE TRIGGER guard_approval_request_update BEFORE UPDATE ON m_approval_request FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.approval_id IS NOT NEW.approval_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.wait_id IS NOT NEW.wait_id OR OLD.step_id IS NOT NEW.step_id OR OLD.ordinal IS NOT NEW.ordinal OR OLD.stage_no IS NOT NEW.stage_no OR OLD.applicant IS NOT NEW.applicant OR OLD.assignee IS NOT NEW.assignee OR OLD.basis_hash IS NOT NEW.basis_hash OR OLD.basis IS NOT NEW.basis OR OLD.opened_ms IS NOT NEW.opened_ms OR OLD.expires_ms IS NOT NEW.expires_ms)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_approval_request'); END;
-- statement
CREATE TABLE m_task_command (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 96 AND instr(actor, char(0))=0),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 96 AND instr(command_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  action TEXT NOT NULL CHECK (action IN ('approve', 'reject', 'retry', 'resume', 'rebuild', 'cancel', 'supply', 'stop')),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  approval_id TEXT CHECK (length(approval_id) BETWEEN 1 AND 96 AND instr(approval_id, char(0))=0),
  expected_rev INTEGER NOT NULL CHECK (expected_rev>0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  result_ref TEXT NOT NULL CHECK (length(result_ref) BETWEEN 1 AND 256 AND length(CAST(result_ref AS BLOB))<=512 AND instr(result_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, actor, command_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, actor) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, approval_id) REFERENCES m_approval_request (tenant_id, team_id, job_id, approval_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (action NOT IN ('approve','reject') OR approval_id IS NOT NULL)
) STRICT;
-- statement
CREATE INDEX ix_task_command_01 ON m_task_command (tenant_id, team_id, job_id, attempt, created_ms);
-- statement
CREATE TRIGGER guard_task_command_update BEFORE UPDATE ON m_task_command FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_task_command'); END;
-- statement
CREATE TABLE m_finish_intent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  wait_id TEXT CHECK (length(wait_id) BETWEEN 1 AND 96 AND instr(wait_id, char(0))=0),
  reason TEXT NOT NULL CHECK (reason IN ('complete', 'approval', 'pause', 'cancel', 'reject', 'failure', 'revoke')),
  progress TEXT NOT NULL CHECK (length(progress) BETWEEN 1 AND 96 AND instr(progress, char(0))=0),
  save_state TEXT NOT NULL CHECK (save_state IN ('pending', 'committed', 'gap', 'unneeded')),
  save_ref TEXT CHECK (length(save_ref) BETWEEN 1 AND 256 AND length(CAST(save_ref AS BLOB))<=512 AND instr(save_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, run_id) REFERENCES m_execution_run (tenant_id, team_id, job_id, attempt, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, wait_id) REFERENCES m_job_wait (tenant_id, team_id, job_id, attempt, wait_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, progress) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (save_state='pending' OR save_ref IS NOT NULL)
) STRICT;
-- statement
CREATE INDEX ix_finish_intent_01 ON m_finish_intent (tenant_id, team_id, save_state, changed_ms);
-- statement
CREATE INDEX ix_finish_intent_02 ON m_finish_intent (tenant_id, team_id, job_id, attempt, run_id);
-- statement
CREATE INDEX ix_finish_intent_03 ON m_finish_intent (tenant_id, team_id, progress);
-- statement
CREATE TRIGGER guard_finish_intent_update BEFORE UPDATE ON m_finish_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.run_id IS NOT NEW.run_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.wait_id IS NOT NEW.wait_id OR OLD.reason IS NOT NEW.reason OR OLD.progress IS NOT NEW.progress)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_finish_intent'); END;
-- statement
CREATE TABLE m_execution_node (
  node_id TEXT NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96 AND instr(node_id, char(0))=0),
  boot_epoch INTEGER NOT NULL CHECK (boot_epoch>0),
  protocol_ver TEXT NOT NULL CHECK (length(protocol_ver) BETWEEN 1 AND 64 AND instr(protocol_ver, char(0))=0),
  identity_ref TEXT NOT NULL CHECK (length(identity_ref) BETWEEN 1 AND 256 AND length(CAST(identity_ref AS BLOB))<=512 AND instr(identity_ref, char(0))=0),
  slots INTEGER NOT NULL CHECK (slots>=0),
  heartbeat_ms INTEGER NOT NULL CHECK (heartbeat_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('starting', 'ready', 'draining', 'offline')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (node_id)
) STRICT;
-- statement
CREATE INDEX ix_execution_node_01 ON m_execution_node (state, heartbeat_ms);
-- statement
CREATE TABLE m_pool_item (
  pool_id TEXT NOT NULL CHECK (length(pool_id) BETWEEN 1 AND 96 AND instr(pool_id, char(0))=0),
  pool_request TEXT NOT NULL CHECK (length(pool_request) BETWEEN 1 AND 96 AND instr(pool_request, char(0))=0),
  suite_id TEXT NOT NULL CHECK (length(suite_id) BETWEEN 1 AND 96 AND instr(suite_id, char(0))=0),
  suite_ver TEXT NOT NULL CHECK (length(suite_ver) BETWEEN 1 AND 64 AND instr(suite_ver, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  allocation_ref TEXT CHECK (length(allocation_ref) BETWEEN 1 AND 256 AND length(CAST(allocation_ref AS BLOB))<=512 AND instr(allocation_ref, char(0))=0),
  units INTEGER NOT NULL CHECK (units>0),
  state TEXT NOT NULL CHECK (state IN ('requested', 'ready', 'claimed', 'releasing', 'released', 'unknown')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (pool_id),
  FOREIGN KEY (suite_id, suite_ver) REFERENCES m_runtime_suite (suite_id, suite_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_pool_item_01 UNIQUE (pool_request)
) STRICT;
-- statement
CREATE INDEX ix_pool_item_02 ON m_pool_item (suite_id, suite_ver, state);
-- statement
CREATE TABLE m_provider_resource (
  resource_key TEXT NOT NULL CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  purpose TEXT NOT NULL DEFAULT 'formal' CHECK (purpose IN ('formal', 'test')),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64 AND instr(provider, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  provider_receipt TEXT NOT NULL CHECK (length(provider_receipt)=64 AND provider_receipt NOT GLOB '*[^0-9a-f]*'),
  provider_ref TEXT NOT NULL CHECK (length(provider_ref) BETWEEN 1 AND 256 AND length(CAST(provider_ref AS BLOB))<=512 AND instr(provider_ref, char(0))=0),
  pool_id TEXT CHECK (length(pool_id) BETWEEN 1 AND 96 AND instr(pool_id, char(0))=0),
  stopped_ref TEXT CHECK (length(stopped_ref) BETWEEN 1 AND 256 AND length(CAST(stopped_ref AS BLOB))<=512 AND instr(stopped_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (resource_key),
  FOREIGN KEY (pool_id) REFERENCES m_pool_item (pool_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT uq_provider_resource_01 UNIQUE (resource_key, purpose),
  CONSTRAINT uq_provider_resource_02 UNIQUE (resource_key, purpose, provider, account_scope, region),
  CONSTRAINT uq_provider_resource_03 UNIQUE (resource_key, provider_receipt),
  CONSTRAINT uq_provider_resource_04 UNIQUE (provider, account_scope, region, provider_receipt)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_provider_resource_05 ON m_provider_resource (pool_id) WHERE pool_id IS NOT NULL;
-- statement
CREATE INDEX ix_provider_resource_06 ON m_provider_resource (pool_id);
-- statement
CREATE TRIGGER guard_provider_resource_update BEFORE UPDATE ON m_provider_resource FOR EACH ROW
  WHEN (OLD.resource_key IS NOT NEW.resource_key OR OLD.purpose IS NOT NEW.purpose OR OLD.provider IS NOT NEW.provider OR OLD.account_scope IS NOT NEW.account_scope OR OLD.region IS NOT NEW.region OR OLD.provider_receipt IS NOT NEW.provider_receipt OR OLD.provider_ref IS NOT NEW.provider_ref OR OLD.pool_id IS NOT NEW.pool_id OR (OLD.stopped_ref IS NOT NULL AND OLD.stopped_ref IS NOT NEW.stopped_ref))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_provider_resource'); END;
-- statement
CREATE TABLE m_runtime_instance (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  kind TEXT NOT NULL DEFAULT 'local' CHECK (kind IN ('local', 'remote')),
  node_id TEXT NOT NULL CHECK (length(node_id) BETWEEN 1 AND 96 AND instr(node_id, char(0))=0),
  boot_epoch INTEGER NOT NULL CHECK (boot_epoch>0),
  allocation_id TEXT NOT NULL CHECK (length(allocation_id)=64 AND allocation_id NOT GLOB '*[^0-9a-f]*'),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  provider TEXT NOT NULL CHECK (length(provider) BETWEEN 1 AND 64 AND instr(provider, char(0))=0),
  account_scope TEXT NOT NULL CHECK (length(account_scope) BETWEEN 1 AND 96 AND instr(account_scope, char(0))=0),
  region TEXT NOT NULL CHECK (length(region) BETWEEN 1 AND 64 AND instr(region, char(0))=0),
  pool_id TEXT CHECK (length(pool_id) BETWEEN 1 AND 96 AND instr(pool_id, char(0))=0),
  resource_key TEXT CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  purpose TEXT NOT NULL DEFAULT 'formal' CHECK (purpose IN ('formal', 'test')),
  binding_hash TEXT NOT NULL CHECK (length(binding_hash)=64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  image_digest TEXT NOT NULL CHECK (length(image_digest)=64 AND image_digest NOT GLOB '*[^0-9a-f]*'),
  auth_ref TEXT CHECK (length(auth_ref) BETWEEN 1 AND 256 AND length(CAST(auth_ref AS BLOB))<=512 AND instr(auth_ref, char(0))=0),
  cleanup_due_ms INTEGER NOT NULL CHECK (cleanup_due_ms>=0),
  state TEXT NOT NULL DEFAULT 'creating' CHECK (state IN ('creating', 'active', 'finalizing', 'releasing', 'released', 'cleanup-pending', 'failed')),
  negative_ref TEXT CHECK (length(negative_ref) BETWEEN 1 AND 256 AND length(CAST(negative_ref AS BLOB))<=512 AND instr(negative_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, kind) REFERENCES m_execution_run (tenant_id, team_id, run_id, kind) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (node_id) REFERENCES m_execution_node (node_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (pool_id) REFERENCES m_pool_item (pool_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (resource_key, purpose, provider, account_scope, region) REFERENCES m_provider_resource (resource_key, purpose, provider, account_scope, region) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (kind='local' AND purpose='formal'),
  CHECK (state NOT IN ('active','releasing','released') OR resource_key IS NOT NULL),
  CHECK (state<>'failed' OR (negative_ref IS NOT NULL AND resource_key IS NULL)),
  CONSTRAINT uq_runtime_instance_01 UNIQUE (tenant_id, team_id, run_id),
  CONSTRAINT uq_runtime_instance_02 UNIQUE (tenant_id, team_id, allocation_id),
  CONSTRAINT uq_runtime_instance_05 UNIQUE (tenant_id, team_id, instance_id, resource_key),
  CONSTRAINT uq_runtime_instance_06 UNIQUE (tenant_id, team_id, instance_id, run_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_runtime_instance_03 ON m_runtime_instance (resource_key) WHERE resource_key IS NOT NULL;
-- statement
CREATE UNIQUE INDEX uq_runtime_instance_04 ON m_runtime_instance (pool_id) WHERE pool_id IS NOT NULL;
-- statement
CREATE INDEX ix_runtime_instance_07 ON m_runtime_instance (tenant_id, team_id, state, cleanup_due_ms);
-- statement
CREATE INDEX ix_runtime_instance_08 ON m_runtime_instance (resource_key, purpose, provider, account_scope, region);
-- statement
CREATE INDEX ix_runtime_instance_09 ON m_runtime_instance (node_id);
-- statement
CREATE INDEX ix_runtime_instance_10 ON m_runtime_instance (pool_id);
-- statement
CREATE TRIGGER guard_runtime_instance_update BEFORE UPDATE ON m_runtime_instance FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.run_id IS NOT NEW.run_id OR OLD.kind IS NOT NEW.kind OR OLD.allocation_id IS NOT NEW.allocation_id OR OLD.request_hash IS NOT NEW.request_hash OR OLD.provider IS NOT NEW.provider OR OLD.account_scope IS NOT NEW.account_scope OR OLD.region IS NOT NEW.region OR OLD.pool_id IS NOT NEW.pool_id OR OLD.purpose IS NOT NEW.purpose OR OLD.binding_hash IS NOT NEW.binding_hash OR (OLD.resource_key IS NOT NULL AND OLD.resource_key IS NOT NEW.resource_key))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_runtime_instance'); END;
-- statement
CREATE TABLE m_instance_lease (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  lease_id TEXT NOT NULL CHECK (length(lease_id) BETWEEN 1 AND 96 AND instr(lease_id, char(0))=0),
  holder_id TEXT NOT NULL CHECK (length(holder_id) BETWEEN 1 AND 96 AND instr(holder_id, char(0))=0),
  heartbeat_ms INTEGER NOT NULL CHECK (heartbeat_ms>=0),
  expires_ms INTEGER NOT NULL CHECK (expires_ms>=0),
  ended_ms INTEGER CHECK (ended_ms>=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, instance_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (expires_ms>heartbeat_ms),
  CHECK (ended_ms IS NULL OR ended_ms>=heartbeat_ms),
  CONSTRAINT uq_instance_lease_02 UNIQUE (tenant_id, team_id, lease_id)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_instance_lease_01 ON m_instance_lease (tenant_id, team_id, instance_id) WHERE ended_ms IS NULL;
-- statement
CREATE INDEX ix_instance_lease_03 ON m_instance_lease (tenant_id, team_id, expires_ms, instance_id) WHERE ended_ms IS NULL;
-- statement
CREATE TRIGGER guard_instance_lease_update BEFORE UPDATE ON m_instance_lease FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.instance_epoch IS NOT NEW.instance_epoch OR OLD.lease_id IS NOT NEW.lease_id OR OLD.holder_id IS NOT NEW.holder_id OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS NOT NEW.ended_ms))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_instance_lease'); END;
-- statement
CREATE TABLE m_release_intent (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  provider_receipt TEXT NOT NULL CHECK (length(provider_receipt)=64 AND provider_receipt NOT GLOB '*[^0-9a-f]*'),
  resource_key TEXT NOT NULL CHECK (length(resource_key) BETWEEN 1 AND 96 AND instr(resource_key, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 1 AND 96 AND instr(request_id, char(0))=0),
  mounted INTEGER NOT NULL CHECK (mounted IN (0,1)),
  writer_stop_ref TEXT CHECK (length(writer_stop_ref) BETWEEN 1 AND 256 AND length(CAST(writer_stop_ref AS BLOB))<=512 AND instr(writer_stop_ref, char(0))=0),
  detach_ref TEXT CHECK (length(detach_ref) BETWEEN 1 AND 256 AND length(CAST(detach_ref AS BLOB))<=512 AND instr(detach_ref, char(0))=0),
  terminate_ref TEXT CHECK (length(terminate_ref) BETWEEN 1 AND 256 AND length(CAST(terminate_ref AS BLOB))<=512 AND instr(terminate_ref, char(0))=0),
  local_ref TEXT CHECK (length(local_ref) BETWEEN 1 AND 256 AND length(CAST(local_ref AS BLOB))<=512 AND instr(local_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('prepared', 'sent', 'unknown', 'proved')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, instance_id, provider_receipt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, run_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, resource_key) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, resource_key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (resource_key, provider_receipt) REFERENCES m_provider_resource (resource_key, provider_receipt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id) REFERENCES m_finish_intent (tenant_id, team_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'proved' OR (terminate_ref IS NOT NULL AND local_ref IS NOT NULL AND (mounted=0 OR (writer_stop_ref IS NOT NULL AND detach_ref IS NOT NULL)))),
  CONSTRAINT uq_release_intent_01 UNIQUE (tenant_id, team_id, instance_id),
  CONSTRAINT uq_release_intent_02 UNIQUE (tenant_id, team_id, request_id)
) STRICT;
-- statement
CREATE INDEX ix_release_intent_03 ON m_release_intent (tenant_id, team_id, state, changed_ms);
-- statement
CREATE INDEX ix_release_intent_04 ON m_release_intent (tenant_id, team_id, run_id);
-- statement
CREATE INDEX ix_release_intent_05 ON m_release_intent (resource_key, provider_receipt);
-- statement
CREATE TRIGGER guard_release_intent_update BEFORE UPDATE ON m_release_intent FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.provider_receipt IS NOT NEW.provider_receipt OR OLD.resource_key IS NOT NEW.resource_key OR OLD.run_id IS NOT NEW.run_id OR OLD.instance_epoch IS NOT NEW.instance_epoch OR OLD.request_id IS NOT NEW.request_id OR OLD.mounted IS NOT NEW.mounted)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_release_intent'); END;
-- statement
CREATE TABLE m_workspace (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  path_id TEXT NOT NULL CHECK (length(path_id) BETWEEN 1 AND 96 AND instr(path_id, char(0))=0),
  owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 96 AND instr(owner_id, char(0))=0),
  delegation_id TEXT CHECK (length(delegation_id) BETWEEN 1 AND 96 AND instr(delegation_id, char(0))=0),
  writer_epoch INTEGER NOT NULL DEFAULT 0 CHECK (writer_epoch>=0),
  retention_until INTEGER CHECK (retention_until>=0),
  state TEXT NOT NULL CHECK (state IN ('new', 'open', 'blocked', 'retiring', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, path_id) REFERENCES m_session_binding (tenant_id, team_id, session_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, owner_id) REFERENCES m_principal (tenant_id, team_id, principal_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, delegation_id, path_id) REFERENCES m_delegation (tenant_id, team_id, session_id, delegation_id, path_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((path_id='root' AND delegation_id IS NULL) OR (path_id<>'root' AND delegation_id IS NOT NULL)))
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_workspace_01 ON m_workspace (tenant_id, team_id, session_id) WHERE path_id='root';
-- statement
CREATE UNIQUE INDEX uq_workspace_02 ON m_workspace (tenant_id, team_id, delegation_id) WHERE delegation_id IS NOT NULL;
-- statement
CREATE INDEX ix_workspace_03 ON m_workspace (tenant_id, team_id, state, retention_until);
-- statement
CREATE INDEX ix_workspace_04 ON m_workspace (tenant_id, team_id, session_id, delegation_id, path_id);
-- statement
CREATE INDEX ix_workspace_05 ON m_workspace (tenant_id, team_id, owner_id);
-- statement
CREATE TRIGGER guard_workspace_update BEFORE UPDATE ON m_workspace FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.session_id IS NOT NEW.session_id OR OLD.path_id IS NOT NEW.path_id OR OLD.owner_id IS NOT NEW.owner_id OR OLD.delegation_id IS NOT NEW.delegation_id)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_workspace'); END;
-- statement
CREATE TABLE m_storage_copy (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  copy_id TEXT NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96 AND instr(copy_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  kind TEXT NOT NULL CHECK (kind IN ('volume', 'working', 'candidate', 'snapshot', 'native')),
  identity_hash TEXT NOT NULL CHECK (length(identity_hash)=64 AND identity_hash NOT GLOB '*[^0-9a-f]*'),
  location_ref TEXT NOT NULL CHECK (length(location_ref) BETWEEN 1 AND 256 AND length(CAST(location_ref AS BLOB))<=512 AND instr(location_ref, char(0))=0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes>=0),
  immutable INTEGER NOT NULL CHECK (immutable IN (0,1)),
  digest TEXT CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  delete_ref TEXT CHECK (length(delete_ref) BETWEEN 1 AND 256 AND length(CAST(delete_ref AS BLOB))<=512 AND instr(delete_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'writing', 'ready', 'quarantined', 'deleting', 'erased')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, copy_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id) REFERENCES m_workspace (tenant_id, team_id, workspace_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'erased' OR delete_ref IS NOT NULL),
  CONSTRAINT uq_storage_copy_01 UNIQUE (identity_hash),
  CONSTRAINT uq_storage_copy_02 UNIQUE (tenant_id, team_id, workspace_id, copy_id)
) STRICT;
-- statement
CREATE INDEX ix_storage_copy_03 ON m_storage_copy (tenant_id, team_id, workspace_id, state, changed_ms);
-- statement
CREATE TABLE m_mount_request (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  mount_id TEXT NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96 AND instr(mount_id, char(0))=0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  copy_id TEXT NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96 AND instr(copy_id, char(0))=0),
  source_ver INTEGER CHECK (source_ver>0),
  attach_mode TEXT NOT NULL CHECK (attach_mode IN ('create', 'attach')),
  access_mode TEXT NOT NULL CHECK (access_mode IN ('rw', 'ro')),
  path_ref TEXT NOT NULL CHECK (length(path_ref) BETWEEN 1 AND 256 AND length(CAST(path_ref AS BLOB))<=512 AND instr(path_ref, char(0))=0),
  request_hash TEXT NOT NULL CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  proof_ref TEXT CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  state TEXT NOT NULL CHECK (state IN ('prepared', 'attached', 'unknown', 'invalidated', 'failed')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, mount_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, copy_id) REFERENCES m_storage_copy (tenant_id, team_id, workspace_id, copy_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state NOT IN ('attached','invalidated') OR proof_ref IS NOT NULL),
  CONSTRAINT uq_mount_request_01 UNIQUE (tenant_id, team_id, workspace_id, mount_id),
  CONSTRAINT uq_mount_request_02 UNIQUE (tenant_id, team_id, workspace_id, mount_id, instance_id),
  CONSTRAINT uq_mount_request_03 UNIQUE (tenant_id, team_id, instance_id, workspace_id)
) STRICT;
-- statement
CREATE INDEX ix_mount_request_04 ON m_mount_request (tenant_id, team_id, state, changed_ms);
-- statement
CREATE TRIGGER guard_mount_request_update BEFORE UPDATE ON m_mount_request FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.mount_id IS NOT NEW.mount_id OR OLD.instance_id IS NOT NEW.instance_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.copy_id IS NOT NEW.copy_id OR OLD.source_ver IS NOT NEW.source_ver OR OLD.attach_mode IS NOT NEW.attach_mode OR OLD.access_mode IS NOT NEW.access_mode OR OLD.path_ref IS NOT NEW.path_ref OR OLD.request_hash IS NOT NEW.request_hash)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_mount_request'); END;
-- statement
CREATE TABLE m_writer_grant (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  writer_epoch INTEGER NOT NULL CHECK (writer_epoch>0),
  mount_id TEXT NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96 AND instr(mount_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  instance_id TEXT NOT NULL CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  instance_epoch INTEGER NOT NULL CHECK (instance_epoch>0),
  isolation TEXT NOT NULL CHECK (isolation IN ('exclusive', 'private_copy')),
  fence_ref TEXT CHECK (length(fence_ref) BETWEEN 1 AND 256 AND length(CAST(fence_ref AS BLOB))<=512 AND instr(fence_ref, char(0))=0),
  ended_ms INTEGER CHECK (ended_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('reserved', 'active', 'revoked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, writer_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, mount_id, instance_id) REFERENCES m_mount_request (tenant_id, team_id, workspace_id, mount_id, instance_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt, job_epoch) REFERENCES m_job_lease (tenant_id, team_id, job_id, attempt, job_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (state<>'active' OR (fence_ref IS NOT NULL AND ended_ms IS NULL)),
  CHECK (((state='revoked' AND ended_ms IS NOT NULL) OR (state<>'revoked' AND ended_ms IS NULL)))
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_writer_grant_01 ON m_writer_grant (tenant_id, team_id, workspace_id) WHERE ended_ms IS NULL;
-- statement
CREATE INDEX ix_writer_grant_02 ON m_writer_grant (tenant_id, team_id, instance_id, state);
-- statement
CREATE INDEX ix_writer_grant_03 ON m_writer_grant (tenant_id, team_id, job_id, attempt, job_epoch);
-- statement
CREATE TRIGGER guard_writer_grant_update BEFORE UPDATE ON m_writer_grant FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.workspace_id IS NOT NEW.workspace_id OR OLD.writer_epoch IS NOT NEW.writer_epoch OR OLD.mount_id IS NOT NEW.mount_id OR OLD.job_id IS NOT NEW.job_id OR OLD.attempt IS NOT NEW.attempt OR OLD.job_epoch IS NOT NEW.job_epoch OR OLD.instance_id IS NOT NEW.instance_id OR OLD.instance_epoch IS NOT NEW.instance_epoch OR OLD.isolation IS NOT NEW.isolation OR (OLD.ended_ms IS NOT NULL AND OLD.ended_ms IS NOT NEW.ended_ms))
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_writer_grant'); END;
-- statement
CREATE TABLE m_checkpoint (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER NOT NULL CHECK (checkpoint_ver>0),
  parent_ver INTEGER CHECK (parent_ver>0),
  copy_id TEXT NOT NULL CHECK (length(copy_id) BETWEEN 1 AND 96 AND instr(copy_id, char(0))=0),
  writer_epoch INTEGER NOT NULL CHECK (writer_epoch>0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  format_ver TEXT NOT NULL CHECK (length(format_ver) BETWEEN 1 AND 64 AND instr(format_ver, char(0))=0),
  history_kind TEXT NOT NULL CHECK (history_kind IN ('none', 'empty', 'prior', 'native', 'rebuilt')),
  native_ref TEXT CHECK (length(native_ref) BETWEEN 1 AND 256 AND length(CAST(native_ref AS BLOB))<=512 AND instr(native_ref, char(0))=0),
  manifest_hash TEXT NOT NULL CHECK (length(manifest_hash)=64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
  manifest TEXT NOT NULL CHECK (length(manifest) BETWEEN 1 AND 96 AND instr(manifest, char(0))=0),
  commit_key TEXT NOT NULL CHECK (length(commit_key) BETWEEN 1 AND 96 AND instr(commit_key, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id, checkpoint_ver),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, parent_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, copy_id) REFERENCES m_storage_copy (tenant_id, team_id, workspace_id, copy_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, writer_epoch) REFERENCES m_writer_grant (tenant_id, team_id, workspace_id, writer_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, manifest) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (parent_ver IS NULL OR parent_ver<checkpoint_ver),
  CHECK (history_kind='none' OR native_ref IS NOT NULL),
  CONSTRAINT uq_checkpoint_01 UNIQUE (tenant_id, team_id, workspace_id, commit_key),
  CONSTRAINT uq_checkpoint_02 UNIQUE (tenant_id, team_id, workspace_id, copy_id)
) STRICT;
-- statement
CREATE INDEX ix_checkpoint_03 ON m_checkpoint (tenant_id, team_id, run_id, created_ms);
-- statement
CREATE INDEX ix_checkpoint_04 ON m_checkpoint (tenant_id, team_id, manifest);
-- statement
CREATE TRIGGER guard_checkpoint_update BEFORE UPDATE ON m_checkpoint FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_checkpoint'); END;
-- statement
CREATE TABLE m_workspace_head (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER NOT NULL CHECK (checkpoint_ver>0),
  usable INTEGER NOT NULL DEFAULT 1 CHECK (usable IN (0,1)),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, workspace_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE TABLE m_restore_check (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  restore_id TEXT NOT NULL CHECK (length(restore_id) BETWEEN 1 AND 96 AND instr(restore_id, char(0))=0),
  mount_id TEXT NOT NULL CHECK (length(mount_id) BETWEEN 1 AND 96 AND instr(mount_id, char(0))=0),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 96 AND instr(workspace_id, char(0))=0),
  checkpoint_ver INTEGER CHECK (checkpoint_ver>0),
  purpose TEXT NOT NULL CHECK (purpose IN ('resume', 'next_question', 'rebuild', 'inspect')),
  auth_rev INTEGER NOT NULL CHECK (auth_rev>0),
  engine_pos TEXT CHECK (length(engine_pos) BETWEEN 1 AND 256 AND length(CAST(engine_pos AS BLOB))<=512 AND instr(engine_pos, char(0))=0),
  confirmation_ref TEXT CHECK (length(confirmation_ref) BETWEEN 1 AND 256 AND length(CAST(confirmation_ref AS BLOB))<=512 AND instr(confirmation_ref, char(0))=0),
  gateway_hash TEXT CHECK (length(gateway_hash)=64 AND gateway_hash NOT GLOB '*[^0-9a-f]*'),
  result TEXT NOT NULL CHECK (result IN ('pass', 'gap', 'denied', 'incompatible')),
  proof_ref TEXT NOT NULL CHECK (length(proof_ref) BETWEEN 1 AND 256 AND length(CAST(proof_ref AS BLOB))<=512 AND instr(proof_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, restore_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, mount_id) REFERENCES m_mount_request (tenant_id, team_id, workspace_id, mount_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, workspace_id, checkpoint_ver) REFERENCES m_checkpoint (tenant_id, team_id, workspace_id, checkpoint_ver) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (purpose<>'rebuild' OR result<>'pass' OR confirmation_ref IS NOT NULL)
) STRICT;
-- statement
CREATE INDEX ix_restore_check_01 ON m_restore_check (tenant_id, team_id, workspace_id, created_ms);
-- statement
CREATE TRIGGER guard_restore_check_update BEFORE UPDATE ON m_restore_check FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_restore_check'); END;
-- statement
CREATE TABLE m_source_stream (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  origin_run TEXT NOT NULL CHECK (length(origin_run) BETWEEN 1 AND 96 AND instr(origin_run, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  log_key TEXT NOT NULL CHECK (length(log_key)=64 AND log_key NOT GLOB '*[^0-9a-f]*'),
  generation INTEGER NOT NULL CHECK (generation>0),
  filter_ver TEXT NOT NULL CHECK (length(filter_ver) BETWEEN 1 AND 64 AND instr(filter_ver, char(0))=0),
  first_seq INTEGER NOT NULL CHECK (first_seq>=0),
  covered_seq INTEGER CHECK (covered_seq>=0),
  report_ack INTEGER CHECK (report_ack>=0),
  state TEXT NOT NULL CHECK (state IN ('open', 'gapped', 'sealed', 'expired')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id) REFERENCES m_conversation (tenant_id, team_id, session_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, origin_run) REFERENCES m_execution_run (tenant_id, team_id, session_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (covered_seq IS NULL OR covered_seq>=first_seq),
  CHECK (report_ack IS NULL OR (covered_seq IS NOT NULL AND report_ack>=first_seq AND report_ack<=covered_seq)),
  CONSTRAINT uq_source_stream_01 UNIQUE (tenant_id, team_id, session_id, source_code, stream_id),
  CONSTRAINT uq_source_stream_02 UNIQUE (tenant_id, team_id, session_id, stream_id),
  CONSTRAINT uq_source_stream_03 UNIQUE (tenant_id, team_id, session_id, source_code, log_key, generation)
) STRICT;
-- statement
CREATE INDEX ix_source_stream_04 ON m_source_stream (tenant_id, team_id, state, changed_ms);
-- statement
CREATE TRIGGER guard_source_stream_update BEFORE UPDATE ON m_source_stream FOR EACH ROW
  WHEN (OLD.tenant_id IS NOT NEW.tenant_id OR OLD.team_id IS NOT NEW.team_id OR OLD.stream_id IS NOT NEW.stream_id OR OLD.session_id IS NOT NEW.session_id OR OLD.origin_run IS NOT NEW.origin_run OR OLD.source_code IS NOT NEW.source_code OR OLD.log_key IS NOT NEW.log_key OR OLD.generation IS NOT NEW.generation OR OLD.filter_ver IS NOT NEW.filter_ver OR OLD.first_seq IS NOT NEW.first_seq)
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_source_stream'); END;
-- statement
CREATE TABLE m_stream_attachment (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  session_id TEXT NOT NULL CHECK (length(session_id) BETWEEN 1 AND 96 AND instr(session_id, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  transport_epoch INTEGER NOT NULL CHECK (transport_epoch>0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  instance_id TEXT CHECK (length(instance_id) BETWEEN 1 AND 96 AND instr(instance_id, char(0))=0),
  job_epoch INTEGER NOT NULL CHECK (job_epoch>0),
  instance_epoch INTEGER CHECK (instance_epoch>0),
  anchor_ref TEXT NOT NULL CHECK (length(anchor_ref) BETWEEN 1 AND 256 AND length(CAST(anchor_ref AS BLOB))<=512 AND instr(anchor_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, run_id, source_code, transport_epoch),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, run_id) REFERENCES m_execution_run (tenant_id, team_id, session_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, session_id, source_code, stream_id) REFERENCES m_source_stream (tenant_id, team_id, session_id, source_code, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, run_id) REFERENCES m_runtime_instance (tenant_id, team_id, instance_id, run_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, instance_id, instance_epoch) REFERENCES m_instance_lease (tenant_id, team_id, instance_id, instance_epoch) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((instance_id IS NULL AND instance_epoch IS NULL) OR (instance_id IS NOT NULL AND instance_epoch IS NOT NULL))),
  CONSTRAINT uq_stream_attachment_01 UNIQUE (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id)
) STRICT;
-- statement
CREATE INDEX ix_stream_attachment_02 ON m_stream_attachment (tenant_id, team_id, session_id, source_code, stream_id);
-- statement
CREATE INDEX ix_stream_attachment_03 ON m_stream_attachment (tenant_id, team_id, instance_id, run_id);
-- statement
CREATE TRIGGER guard_stream_attachment_update BEFORE UPDATE ON m_stream_attachment FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_stream_attachment'); END;
-- statement
CREATE TABLE m_source_item (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  stream_id TEXT NOT NULL CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  raw_seq INTEGER NOT NULL CHECK (raw_seq>=0),
  run_id TEXT NOT NULL CHECK (length(run_id) BETWEEN 1 AND 96 AND instr(run_id, char(0))=0),
  source_code TEXT NOT NULL CHECK (length(source_code) BETWEEN 1 AND 64 AND instr(source_code, char(0))=0),
  transport_epoch INTEGER NOT NULL CHECK (transport_epoch>0),
  kind TEXT NOT NULL CHECK (kind IN ('event', 'filtered')),
  event_key TEXT CHECK (length(event_key) BETWEEN 1 AND 192 AND length(CAST(event_key AS BLOB))<=512 AND instr(event_key, char(0))=0),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64 AND instr(event_type, char(0))=0),
  turn_no INTEGER CHECK (turn_no>=0),
  source_ms INTEGER NOT NULL CHECK (source_ms>=0),
  digest TEXT NOT NULL CHECK (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
  body_id TEXT CHECK (length(body_id) BETWEEN 1 AND 96 AND instr(body_id, char(0))=0),
  filter_ref TEXT CHECK (length(filter_ref) BETWEEN 1 AND 256 AND length(CAST(filter_ref AS BLOB))<=512 AND instr(filter_ref, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, stream_id, raw_seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id) REFERENCES m_stream_attachment (tenant_id, team_id, run_id, source_code, transport_epoch, stream_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((kind='event' AND body_id IS NOT NULL AND filter_ref IS NULL) OR (kind='filtered' AND filter_ref IS NOT NULL AND body_id IS NULL AND event_key IS NULL))),
  CONSTRAINT uq_source_item_02 UNIQUE (tenant_id, team_id, stream_id, raw_seq, kind)
) STRICT;
-- statement
CREATE UNIQUE INDEX uq_source_item_01 ON m_source_item (tenant_id, team_id, stream_id, event_key) WHERE event_key IS NOT NULL;
-- statement
CREATE INDEX ix_source_item_03 ON m_source_item (tenant_id, team_id, run_id, source_ms);
-- statement
CREATE INDEX ix_source_item_04 ON m_source_item (tenant_id, team_id, body_id);
-- statement
CREATE TRIGGER guard_source_item_update BEFORE UPDATE ON m_source_item FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_source_item'); END;
-- statement
CREATE TABLE m_task_event (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  seq INTEGER NOT NULL CHECK (seq>0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 192 AND length(CAST(event_key AS BLOB))<=512 AND instr(event_key, char(0))=0),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 64 AND instr(event_type, char(0))=0),
  stream_id TEXT CHECK (length(stream_id) BETWEEN 1 AND 96 AND instr(stream_id, char(0))=0),
  raw_seq INTEGER CHECK (raw_seq>=0),
  detail TEXT NOT NULL CHECK (length(detail) BETWEEN 1 AND 96 AND instr(detail, char(0))=0),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, seq),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, stream_id, raw_seq) REFERENCES m_source_item (tenant_id, team_id, stream_id, raw_seq) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, detail) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CHECK (((stream_id IS NULL AND raw_seq IS NULL) OR (stream_id IS NOT NULL AND raw_seq IS NOT NULL))),
  CONSTRAINT uq_task_event_01 UNIQUE (tenant_id, team_id, job_id, event_key)
) STRICT;
-- statement
CREATE INDEX ix_task_event_02 ON m_task_event (tenant_id, team_id, created_ms, job_id);
-- statement
CREATE INDEX ix_task_event_03 ON m_task_event (tenant_id, team_id, stream_id, raw_seq);
-- statement
CREATE INDEX ix_task_event_04 ON m_task_event (tenant_id, team_id, detail);
-- statement
CREATE TRIGGER guard_task_event_update BEFORE UPDATE ON m_task_event FOR EACH ROW
  BEGIN SELECT RAISE(ABORT, 'protected fact: m_task_event'); END;
-- statement
CREATE TABLE m_answer_snapshot (
  tenant_id TEXT NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 96 AND instr(tenant_id, char(0))=0),
  team_id TEXT NOT NULL CHECK (length(team_id) BETWEEN 1 AND 96 AND instr(team_id, char(0))=0),
  job_id TEXT NOT NULL CHECK (length(job_id) BETWEEN 1 AND 96 AND instr(job_id, char(0))=0),
  attempt INTEGER NOT NULL CHECK (attempt>0),
  body_id TEXT NOT NULL CHECK (length(body_id) BETWEEN 1 AND 96 AND instr(body_id, char(0))=0),
  utf16_end INTEGER NOT NULL CHECK (utf16_end>=0),
  prefix_hash TEXT NOT NULL CHECK (length(prefix_hash)=64 AND prefix_hash NOT GLOB '*[^0-9a-f]*'),
  updated_ms INTEGER NOT NULL CHECK (updated_ms>=0),
  state TEXT NOT NULL CHECK (state IN ('partial', 'delivered', 'blocked')),
  created_ms INTEGER NOT NULL CHECK (created_ms>=0),
  rev INTEGER NOT NULL DEFAULT 1 CHECK (rev>0),
  changed_ms INTEGER NOT NULL CHECK (changed_ms>=0),
  PRIMARY KEY (tenant_id, team_id, job_id, attempt),
  FOREIGN KEY (tenant_id, team_id) REFERENCES m_team (tenant_id, team_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, job_id, attempt) REFERENCES m_job_attempt (tenant_id, team_id, job_id, attempt) ON UPDATE RESTRICT ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, team_id, body_id) REFERENCES m_content (tenant_id, team_id, content_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
-- statement
CREATE INDEX ix_answer_snapshot_01 ON m_answer_snapshot (tenant_id, team_id, state, updated_ms);
-- statement
CREATE INDEX ix_answer_snapshot_02 ON m_answer_snapshot (tenant_id, team_id, body_id);
