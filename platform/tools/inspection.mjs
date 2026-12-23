import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export const digest = (data) => createHash('sha256').update(data).digest('hex')

export class OfflineError extends Error {}
export function check(condition, code) {
  if (!condition) throw new OfflineError(code)
}

const layout = (db) =>
  db
    .prepare(
      "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
    )
    .all()

function approvedLayout() {
  const path = new URL('../v1/migrations/', import.meta.url)
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', path), 'utf8'))
  check(
    manifest.version === 1 && Array.isArray(manifest.files) && manifest.files.length === 3,
    'MANIFEST_MISMATCH',
  )
  const memory = new DatabaseSync(':memory:')
  try {
    const sums = []
    for (const [i, entry] of manifest.files.entries()) {
      const file = String(i + 1).padStart(3, '0') + '.sql'
      check(entry.name === file, 'MANIFEST_MISMATCH')
      const sql = readFileSync(new URL(file, path), 'utf8')
      check(digest(sql) === entry.sha256, 'MANIFEST_MISMATCH')
      sums.push(entry.sha256)
      for (const step of sql.split(/^-- statement\r?\n/m)) if (step.trim()) memory.exec(step)
    }
    return { schema: JSON.stringify(layout(memory)), migration: digest(sums.join('\n')) }
  } finally {
    memory.close()
  }
}

function counts(db, targets) {
  const result = {}
  for (const [name, from] of Object.entries(targets)) {
    // All fragments are source constants below. Never interpolate names read from an input database.
    result[name] = db.prepare('SELECT count(*) AS n FROM ' + from).get().n
  }
  return result
}

function legacy(db, names) {
  check(
    ['spaces', 'accounts', 'memberships', 'jobs', 'conversations', 'runs', 'sessions'].every((n) =>
      names.has(n),
    ) && ![...names].some((n) => n.startsWith('m_')),
    'UNSUPPORTED_LAYOUT',
  )
  const totals = counts(db, {
    teams: 'spaces',
    accounts: 'accounts',
    memberships: 'memberships',
    sessions: 'sessions',
    conversations: 'conversations',
    jobs: 'jobs',
    runs: 'runs',
    missingTeamOrAccount:
      'memberships m LEFT JOIN spaces s ON s.id=m.team LEFT JOIN accounts a ON a.id=m.user WHERE s.id IS NULL OR a.id IS NULL',
    usersInMultipleTeams: '(SELECT user FROM memberships GROUP BY user HAVING count(DISTINCT team)>1)',
    jobsWithoutOwner:
      'jobs j LEFT JOIN memberships m ON j.team=m.team AND j.user=m.user WHERE m.user IS NULL',
    conversationsWithoutOwner:
      'conversations c LEFT JOIN memberships m ON c.team=m.team AND c.user=m.user WHERE m.user IS NULL',
  })
  const details = {
    documents: ['documents', 'documents'],
    teamsWithMultipleSources: [
      'documents',
      '(SELECT team FROM documents GROUP BY team HAVING count(DISTINCT service)>1)',
    ],
    unmappedDocuments: ['documents', 'documents d LEFT JOIN spaces s ON s.id=d.team WHERE s.id IS NULL'],
    orphanFederatedUsers: [
      'federation',
      'federation f LEFT JOIN accounts a ON a.id=f.user WHERE a.id IS NULL',
    ],
    erasureRecords: ['recoveryErasures', 'recoveryErasures'],
    connections: ['connections', 'connections'],
    operations: ['operations', 'operations'],
  }
  const pending = counts(db, {
    jobs: "jobs WHERE status IS NULL OR status NOT IN ('done','cancelled','error','rejected')",
  })
  const unavailable = []
  for (const [key, [table, sql]] of Object.entries(details)) {
    if (names.has(table)) Object.assign(totals, counts(db, { [key]: sql }))
    else unavailable.push(key)
  }
  if (names.has('jobLeases'))
    pending.leases = db.prepare('SELECT count(*) n FROM jobLeases WHERE until>0 OR until IS NULL').get().n
  else unavailable.push('leases')
  if (names.has('operations')) {
    pending.operations = db
      .prepare(
        "SELECT count(*) n FROM operations WHERE CASE WHEN json_valid(body) THEN coalesce(json_extract(body,'$.state'),'') NOT IN ('done','denied','invalid') ELSE 1 END",
      )
      .get().n
    totals.duplicateRequests = db
      .prepare(
        "SELECT count(*) n FROM (SELECT team,request FROM operations WHERE request IS NOT NULL AND request<>'' GROUP BY team,request HAVING count(*)>1)",
      )
      .get().n
  } else unavailable.push('pendingOperations')
  return {
    format: 'legacy',
    totals,
    pending,
    unavailable,
    ownership: { unclaimedTeams: totals.teams, assignedTenants: 0 },
    blockers: [
      'TENANT_CLAIMS_REQUIRED',
      'NO_MIGRATION_MAP',
      'LEGACY_AUTHORITATIVE',
      'STORAGE_AND_OBJECT_INVENTORY_REQUIRED',
    ],
  }
}

function modern(db, schema) {
  const expected = approvedLayout()
  check(JSON.stringify(schema) === expected.schema, 'SCHEMA_MISMATCH')
  const rows = db
    .prepare('SELECT installation_id,writer_epoch,state,format_no,verifier_ref FROM m_installation')
    .all()
  const row = rows[0]
  check(rows.length === 1 && row.format_no === 1, 'INSTALLATION_MISMATCH')
  const match = /^(java|nest):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(row.verifier_ref)
  check(match && match[2] === expected.migration, 'INSTALLATION_MISMATCH')
  const witness = {
    backend: match[1],
    installation: digest(row.installation_id),
    migration: expected.migration,
    writerEpoch: row.writer_epoch,
    installationState: row.state,
  }
  const totals = counts(db, {
    tenants: 'm_tenant',
    teams: 'm_team',
    members: 'm_member',
    bindings: 'm_kb_binding',
    documents: 'm_document',
    versions: 'm_document_version',
    sessions: 'm_conversation',
    jobs: 'm_job',
    checkpoints: 'm_checkpoint',
    auditEvents: 'm_audit_event',
    barriers: 'm_membership_barrier',
    sourceMappings: 'm_connection',
    directoryAuthorities: "m_directory_link WHERE state='authority'",
    objectReferences:
      '(SELECT object_ref FROM m_tenant_content UNION ALL SELECT object_ref FROM m_content UNION ALL SELECT object_ref FROM m_platform_content) WHERE object_ref IS NOT NULL',
    volumeCopies: "m_storage_copy WHERE state<>'erased'",
    incompleteBindings: `m_kb_binding b LEFT JOIN m_kb_access a USING(tenant_id,binding_id)
        WHERE a.binding_id IS NULL OR NOT (
          (a.product=b.product AND ((b.mode='managed' AND a.route='local' AND a.access_level='document')
            OR (b.mode IN ('api','direct') AND b.mode=a.route AND a.access_level='whole')))
          OR (b.mode='managed' AND b.product='managed' AND a.route='managed_index' AND a.product='ragflow'
            AND a.access_level='document' AND a.guarantee_ref IS NOT NULL AND a.connection_id=b.binding_id
            AND EXISTS (SELECT 1 FROM m_connection c WHERE c.tenant_id=b.tenant_id AND c.connection_id=b.binding_id AND c.purpose='index')
            AND EXISTS (SELECT 1 FROM m_kb_scope i WHERE i.tenant_id=b.tenant_id AND i.binding_id=b.binding_id AND i.scope_kind='index')))
        OR NOT EXISTS(SELECT 1 FROM m_kb_scope s WHERE s.tenant_id=b.tenant_id AND s.binding_id=b.binding_id AND s.scope_kind='readable-range')`,
    remoteCopies: "m_document_copy WHERE state<>'erased'",
    staleIndexMappings: `m_kb_access a WHERE a.route='managed_index' AND (
        NOT EXISTS (SELECT 1 FROM m_document d WHERE d.tenant_id=a.tenant_id AND d.binding_id=a.binding_id AND d.state='active')
        OR EXISTS(SELECT 1 FROM m_document d WHERE d.tenant_id=a.tenant_id AND d.binding_id=a.binding_id AND d.state='active'
         AND NOT EXISTS(SELECT 1 FROM m_document_copy c JOIN m_document_version v USING(tenant_id,doc_id,doc_ver)
          WHERE c.tenant_id=a.tenant_id AND c.doc_id=d.doc_id AND c.doc_ver=d.rev AND c.digest=v.digest
          AND c.conn_rev=a.conn_rev AND c.connection_id=a.connection_id AND c.state='verified'
          AND c.remote_doc IS NOT NULL AND c.proof_ref=a.guarantee_ref))
        OR EXISTS (SELECT 1 FROM m_document_copy c WHERE c.tenant_id=a.tenant_id AND c.connection_id=a.connection_id AND c.conn_rev=a.conn_rev
          AND NOT EXISTS (SELECT 1 FROM m_document d WHERE d.tenant_id=c.tenant_id AND d.doc_id=c.doc_id AND d.rev=c.doc_ver AND d.state='active')))`,
    disabledOrBlockedKnowledge: "m_kb_access WHERE state<>'ready'",
    missingDocumentVersions:
      "m_document d WHERE d.state='active' AND NOT EXISTS (SELECT 1 FROM m_document_version v WHERE v.tenant_id=d.tenant_id AND v.doc_id=d.doc_id AND v.doc_ver=d.rev)",
    orphanedDirectoryStops:
      'm_member m WHERE m.stop_rev>0 AND NOT EXISTS (SELECT 1 FROM m_membership_barrier b WHERE b.tenant_id=m.tenant_id AND b.member_id=m.member_id AND b.stop_rev=m.stop_rev)',
    missingCheckpoints:
      "m_workspace w LEFT JOIN m_workspace_head h USING(tenant_id,team_id,workspace_id) WHERE w.state IN ('open','blocked') AND (h.usable IS NULL OR h.usable<>1)",
  })
  totals.wrongBackend = db
    .prepare('SELECT count(*) n FROM m_kb_access WHERE backend<>?')
    .get(witness.backend).n
  const pending = counts(db, {
    directory: "m_sync_batch WHERE state NOT IN ('applied','aborted')",
    reviews: "m_review_request WHERE state='pending'",
    approvals: "m_approval_request WHERE state='pending'",
    jobs: 'm_job WHERE closed_ms IS NULL',
    attempts: "m_job_attempt WHERE state NOT IN ('done','error','cancelled','rejected')",
    steps: "m_task_step WHERE state NOT IN ('confirmed','rejected','skipped')",
    waits: "m_job_wait WHERE state NOT IN ('consumed','cancelled')",
    delegations: "m_delegation WHERE state NOT IN ('done','rejected','cancelled')",
    executionRuns: "m_execution_run WHERE state NOT IN ('released','done','rejected','cancelled')",
    outbox: "m_outbox WHERE state<>'acked'",
    finishIntents: "m_finish_intent WHERE save_state IN ('pending','gap')",
    jobLeases: 'm_job_lease WHERE ended_ms IS NULL',
    instanceLeases: 'm_instance_lease WHERE ended_ms IS NULL',
    pooledInstances: "m_pool_item WHERE state<>'released'",
    providerResources: 'm_provider_resource WHERE stopped_ref IS NULL',
    runtimeInstances: "m_runtime_instance WHERE state<>'released'",
    releaseIntents: "m_release_intent WHERE state<>'proved'",
    mounts: "m_mount_request WHERE state NOT IN ('invalidated','failed')",
    workspaceWriters: "m_writer_grant WHERE state<>'revoked'",
    copies: "m_storage_copy WHERE state NOT IN ('ready','erased')",
    restoreGaps: "m_restore_check WHERE result<>'pass'",
    streams: "m_source_stream WHERE state IN ('open','gapped')",
    responses: "m_answer_snapshot WHERE state<>'delivered'",
  })
  const blockers = ['SOURCE_FENCE_REQUIRED', 'KEY_AND_CONFIGURATION_REQUIRED', 'OBJECT_INVENTORY_REQUIRED']
  if (totals.remoteCopies) blockers.push('REMOTE_COPY_INVENTORY_REQUIRED')
  if (row.state !== 'serving') blockers.push('INSTALLATION_NOT_SERVING')
  if (
    totals.incompleteBindings ||
    totals.staleIndexMappings ||
    totals.wrongBackend ||
    totals.missingDocumentVersions ||
    totals.orphanedDirectoryStops ||
    totals.missingCheckpoints
  )
    blockers.push('CONTROL_FACTS_INCOMPLETE')
  return { format: 'v1', ...witness, totals, pending, blockers, unavailable: ['turns'] }
}

export function inspect(db, bytes) {
  db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;PRAGMA temp_store=MEMORY;PRAGMA foreign_keys=ON')
  const schema = layout(db)
  const names = new Set(schema.filter((r) => r.type === 'table').map((r) => r.name))
  const facts = names.has('m_installation') ? modern(db, schema) : legacy(db, names)
  const integrity = db.prepare('PRAGMA integrity_check(1)').get()
  check(integrity?.integrity_check === 'ok', 'INTEGRITY_FAILED')
  check(!db.prepare('PRAGMA foreign_key_check').get(), 'FOREIGN_KEYS_FAILED')
  if (Object.values(facts.pending).some((n) => n > 0)) facts.blockers.push('UNRESOLVED_WORK')
  facts.blockers.push('INDEPENDENT_CUTOFF_REQUIRED', 'ERASURES_UNVERIFIED', 'CURRENT_AUTHORITY_UNVERIFIED')
  return { ...facts, sourceDigest: digest(bytes), tableCount: names.size, canActivate: false }
}
