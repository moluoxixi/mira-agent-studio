import { DatabaseSync } from 'node:sqlite'

export function openStore(file: string) {
  return new DatabaseSync(file)
}

// Installation, connection-local projections and recovery checks. Domain calls supply no SQL.
export function tableInfo(db: DatabaseSync, table: string) {
  return db
    .prepare('SELECT cid,name,type,"notnull",dflt_value,pk FROM pragma_table_info(?) ORDER BY cid')
    .all(table)
}
export function mainFile(db: DatabaseSync) {
  return db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get()
}

export function useTempMemory(db: DatabaseSync) {
  db.exec('PRAGMA temp_store=MEMORY')
}

export function installRecovery(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS recoverySettings(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recoveryEvents(id TEXT PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recovery_history ON recoveryEvents(at);
    CREATE TABLE IF NOT EXISTS recoveryCopies(id TEXT PRIMARY KEY,at INTEGER NOT NULL,expires INTEGER NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recovery_expiry ON recoveryCopies(expires);
    CREATE TABLE IF NOT EXISTS recoveryErasures(id TEXT PRIMARY KEY,at INTEGER NOT NULL,token TEXT NOT NULL);`)
}

export function beginWrite(db: DatabaseSync) {
  db.exec('BEGIN IMMEDIATE')
}

export function commitWrite(db: DatabaseSync) {
  db.exec('COMMIT')
}

export function rollbackWrite(db: DatabaseSync) {
  db.exec('ROLLBACK')
}

export function installFiles(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS fileAssets(
     id TEXT PRIMARY KEY,team TEXT NOT NULL,actor TEXT NOT NULL,kind TEXT NOT NULL,
     target TEXT NOT NULL,scope TEXT NOT NULL,slot INTEGER NOT NULL,
     name TEXT NOT NULL,media TEXT NOT NULL,size INTEGER NOT NULL,hash TEXT NOT NULL,
     textHash TEXT NOT NULL,login TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX IF NOT EXISTS file_owner ON fileAssets(team,kind,target,scope,slot,actor) WHERE target<>'';
   CREATE INDEX IF NOT EXISTS file_expiry ON fileAssets(expires) WHERE expires>0;
   CREATE TRIGGER IF NOT EXISTS remove_job_files AFTER DELETE ON jobs BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND (
       (kind='attachment' AND target=OLD.id) OR (kind='export' AND target IN (OLD.id,OLD.session)));
   END;
   CREATE TRIGGER IF NOT EXISTS redact_job_files AFTER UPDATE OF body ON jobs BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND (
       (kind='attachment' AND target=OLD.id AND coalesce(json_array_length(NEW.body,'$.files'),0)<=slot)
       OR (kind='export' AND target IN (OLD.id,OLD.session)));
   END;
   CREATE TRIGGER IF NOT EXISTS remove_document_file AFTER DELETE ON documents BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND kind='document' AND scope=OLD.service
       AND target=OLD.doc AND slot=OLD.v;
   END;
   CREATE TRIGGER IF NOT EXISTS remove_session_export AFTER DELETE ON conversations BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND kind='export' AND target=OLD.id;
   END;
   CREATE TRIGGER IF NOT EXISTS revoke_pending_uploads AFTER DELETE ON sessions BEGIN
     DELETE FROM fileAssets WHERE login=OLD.digest AND target='';
   END;`)
}

export function installPolicyDoc(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS policyIssues(
      id TEXT PRIMARY KEY,team TEXT NOT NULL,library TEXT NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS policy_issues_team ON policyIssues(team,library);
    CREATE TABLE IF NOT EXISTS policyLinks(
      id TEXT PRIMARY KEY,team TEXT NOT NULL,recipient TEXT NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS policy_links_source ON policyLinks(team);
    CREATE INDEX IF NOT EXISTS policy_links_target ON policyLinks(recipient);`)
}

export function installJobEvents(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS jobEvents(
      team TEXT NOT NULL, job TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY(team,job,seq));
    CREATE INDEX IF NOT EXISTS job_event_time ON jobEvents(at);
    CREATE TRIGGER IF NOT EXISTS erase_job_events AFTER DELETE ON jobs BEGIN
      DELETE FROM jobEvents WHERE team=OLD.team AND job=OLD.id;
    END;`)
}

export function installOwnership(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS jobLeases(
    job TEXT PRIMARY KEY,team TEXT NOT NULL,attempt INTEGER NOT NULL,owner TEXT NOT NULL,
    epoch INTEGER NOT NULL,heartbeat INTEGER NOT NULL,until INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS erase_job_owner AFTER DELETE ON jobs BEGIN
      DELETE FROM jobLeases WHERE job=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS finish_job_owner AFTER UPDATE OF status ON jobs
      WHEN NEW.status<>'running' AND OLD.status='running' BEGIN
        UPDATE jobLeases SET until=0 WHERE job=OLD.id;
      END;`)
}

export function installBilling(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS billingCalls(id TEXT,team TEXT,run TEXT,root TEXT,at INTEGER,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS billing_time ON billingCalls(team,at);
    CREATE INDEX IF NOT EXISTS billing_task ON billingCalls(team,root,at);
    CREATE INDEX IF NOT EXISTS billing_run ON billingCalls(team,run);
    CREATE TABLE IF NOT EXISTS billingEntries(team TEXT,kind TEXT,id TEXT,at INTEGER,body TEXT NOT NULL,PRIMARY KEY(team,kind,id));
    CREATE INDEX IF NOT EXISTS billing_history ON billingEntries(team,kind,at);`)
}

export function hasStaffPlans(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staffPlans'").get()
}

export function indexGatewayPlans(db: DatabaseSync) {
  db.exec(`CREATE INDEX IF NOT EXISTS staff_gateway_plans ON staffPlans(team,employee)
      WHERE json_extract(body,'$.gatewayGrant') IS NOT NULL AND json_extract(body,'$.active')=1`)
}

export function installGateway(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS mcpAccess(
      id TEXT PRIMARY KEY,team TEXT NOT NULL,server TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mcp_grants_for_service ON mcpAccess(team,server,at);
    CREATE TABLE IF NOT EXISTS gatewaySpaces(team TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS gatewayCalls(
      id TEXT PRIMARY KEY,team TEXT,enterprise TEXT,app TEXT,service TEXT,at INTEGER,untilTime INTEGER
    );
    CREATE INDEX IF NOT EXISTS gateway_meter ON gatewayCalls(enterprise,at);
    CREATE TABLE IF NOT EXISTS gatewayEvents(id TEXT PRIMARY KEY,team TEXT,at INTEGER,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS gateway_history ON gatewayEvents(team,at);
    CREATE TABLE IF NOT EXISTS gatewayOrders(
      team TEXT,storeId TEXT,code TEXT,supplier TEXT,stock INTEGER,price INTEGER,status TEXT,revision INTEGER,
      PRIMARY KEY(team,storeId,code)
    );
    CREATE TABLE IF NOT EXISTS gatewayReceipts(
      id TEXT PRIMARY KEY,team TEXT,app TEXT,grantId TEXT,operation TEXT,body TEXT NOT NULL,
      UNIQUE(team,app,operation)
    );
    CREATE INDEX IF NOT EXISTS gateway_receipts ON gatewayReceipts(team,grantId);`)
}

export function hasOperations(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='operations'").get()
}

export function hasGatewaySpaces(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gatewaySpaces'").get()
}

export function installLogs(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS logEvents(
    team TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,
    body TEXT,hash TEXT,batch TEXT,PRIMARY KEY(team,id));
  CREATE INDEX IF NOT EXISTS log_time ON logEvents(team,at);
  CREATE INDEX IF NOT EXISTS log_kind ON logEvents(team,kind,at);
  CREATE TABLE IF NOT EXISTS logArchive(
    team TEXT NOT NULL,batch TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,batch,id));
  CREATE TABLE IF NOT EXISTS logBatches(
    team TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
  CREATE TABLE IF NOT EXISTS logPolicies(
    team TEXT NOT NULL,kind TEXT NOT NULL,level INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,kind));
  CREATE TABLE IF NOT EXISTS logGaps(
    team TEXT NOT NULL,id TEXT NOT NULL,source TEXT NOT NULL,since INTEGER NOT NULL,
    updated INTEGER NOT NULL,dropped INTEGER NOT NULL,recovered INTEGER,PRIMARY KEY(team,id));
  CREATE UNIQUE INDEX IF NOT EXISTS log_gap_open ON logGaps(team,source) WHERE recovered IS NULL;
  CREATE TEMP TABLE IF NOT EXISTS logDirty(team TEXT,source TEXT,ordinal INTEGER,PRIMARY KEY(team,source,ordinal));`)
}

export function installedTables(db: DatabaseSync) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
}

export function saveLogArchive(db: DatabaseSync) {
  db.exec('SAVEPOINT log_archive')
}

export function rollbackLogArchive(db: DatabaseSync) {
  db.exec('ROLLBACK TO log_archive')
}

export function releaseLogArchive(db: DatabaseSync) {
  db.exec('RELEASE log_archive')
}

export function hasBillingCalls(db: DatabaseSync) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='billingCalls'").get()
}

export function hasBillingEntries(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE name='billingEntries'").get()
}

export function installQuality(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS quality(
    team TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, agent TEXT NOT NULL,
    updated INTEGER NOT NULL, due INTEGER, body TEXT NOT NULL, PRIMARY KEY(team,kind,id));
    CREATE INDEX IF NOT EXISTS quality_team ON quality(team,kind,agent,updated);
    CREATE INDEX IF NOT EXISTS quality_due ON quality(due) WHERE due IS NOT NULL;`)
}

export function installSkillDistribution(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS skillDistributions(
      id TEXT PRIMARY KEY, team TEXT NOT NULL, recipient TEXT NOT NULL,
      family TEXT NOT NULL, state TEXT NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS skill_distribution_source ON skillDistributions(team,family);
    CREATE INDEX IF NOT EXISTS skill_distribution_recipient ON skillDistributions(recipient,state);`)
}

export function installInbox(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS inboxReceipts(
      team TEXT NOT NULL, user TEXT NOT NULL, scope TEXT NOT NULL,
      event TEXT NOT NULL, stamp TEXT NOT NULL, seen INTEGER NOT NULL,
      PRIMARY KEY(team,user,scope,event)
    );
    CREATE TABLE IF NOT EXISTS inboxHandovers(
      id TEXT PRIMARY KEY, team TEXT NOT NULL, user TEXT NOT NULL, scope TEXT NOT NULL,
      nonce TEXT NOT NULL, updated INTEGER NOT NULL, expires INTEGER NOT NULL, body TEXT NOT NULL,
      UNIQUE(team,user,scope,nonce)
    );
    CREATE INDEX IF NOT EXISTS inbox_expiry ON inboxHandovers(expires);`)
}

export function installNotify(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS noticeRoutes(
    team TEXT NOT NULL,user TEXT NOT NULL,stamp TEXT NOT NULL,scope TEXT NOT NULL,until INTEGER NOT NULL,rev TEXT NOT NULL,
    PRIMARY KEY(team,user));
  CREATE TABLE IF NOT EXISTS noticeDeliveries(
    id TEXT PRIMARY KEY,team TEXT NOT NULL,user TEXT NOT NULL,scope TEXT NOT NULL,item TEXT NOT NULL,at INTEGER NOT NULL,
    status TEXT NOT NULL,attempts INTEGER NOT NULL,revision TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS notice_time ON noticeDeliveries(team,user,scope,at);`)
}

export function installTerminal(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS terminalNotices(
    id TEXT PRIMARY KEY,team TEXT,user TEXT,job TEXT,attempt INTEGER,seq INTEGER,terminal TEXT,stamp TEXT,
    state TEXT,tries INTEGER,due INTEGER,updated INTEGER,UNIQUE(team,job,seq));
    CREATE INDEX IF NOT EXISTS due_terminal ON terminalNotices(state,due);
    CREATE TRIGGER IF NOT EXISTS erase_terminal AFTER DELETE ON jobs BEGIN DELETE FROM terminalNotices WHERE job=OLD.id;END;`)
}

export function hasInboxHandovers(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inboxHandovers'").get()
}

export function hasInboxReceipts(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inboxReceipts'").get()
}

export function installRetention(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS retentionPolicies(
      team TEXT NOT NULL,kind TEXT NOT NULL,due INTEGER,body TEXT NOT NULL,PRIMARY KEY(team,kind));
    CREATE INDEX IF NOT EXISTS retention_due ON retentionPolicies(due) WHERE due IS NOT NULL;
    CREATE TABLE IF NOT EXISTS retentionPending(
      team TEXT NOT NULL,id TEXT NOT NULL,due INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS retention_pending ON retentionPending(due);`)
}

export function secureDeletion(db: DatabaseSync) {
  return db.prepare('PRAGMA secure_delete').get()
}

export function installKnowledge(db: DatabaseSync) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS documents(team TEXT,service TEXT,doc TEXT,v INTEGER,body TEXT,meta TEXT,PRIMARY KEY(team,service,doc,v)); CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(team UNINDEXED, service UNINDEXED, doc UNINDEXED, label UNINDEXED, part UNINDEXED, body UNINDEXED, terms, tokenize='unicode61')`,
  )
}

export function installStore(db: DatabaseSync) {
  db.exec(`PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS federation(issuer TEXT,subject TEXT,user TEXT UNIQUE,PRIMARY KEY(issuer,subject));
      CREATE TABLE IF NOT EXISTS skillDrafts(id TEXT PRIMARY KEY,team TEXT NOT NULL,user TEXT NOT NULL,source TEXT,at INTEGER NOT NULL,summary TEXT NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS skillDraftOwner ON skillDrafts(team,user,at);
      CREATE TABLE IF NOT EXISTS skillFiles(team TEXT NOT NULL,hash TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,hash));
      CREATE TABLE IF NOT EXISTS skillReceipts(id TEXT PRIMARY KEY,user TEXT,team TEXT,hash TEXT,origin TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS catalog(id TEXT PRIMARY KEY,team TEXT,status TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS catalog_team ON catalog(team,status);
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,team TEXT,user TEXT,agent TEXT,scope TEXT,updated INTEGER,body TEXT);
      CREATE INDEX IF NOT EXISTS conv_owner ON conversations(team,user,updated);
      CREATE TABLE IF NOT EXISTS staffCases(id TEXT PRIMARY KEY,team TEXT,employee TEXT,lane TEXT,nonce TEXT,alarm INTEGER,updated INTEGER,body TEXT,UNIQUE(team,employee,lane,nonce));
      CREATE INDEX IF NOT EXISTS staff_case_due ON staffCases(alarm) WHERE alarm IS NOT NULL;
      CREATE INDEX IF NOT EXISTS staff_case_team ON staffCases(team,employee,lane,updated);
      CREATE TABLE IF NOT EXISTS staffMemories(id TEXT PRIMARY KEY,team TEXT,employee TEXT,lane TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS staff_recall ON staffMemories(team,employee,lane);
      CREATE TABLE IF NOT EXISTS staffPlans(id TEXT PRIMARY KEY,team TEXT,employee TEXT,due INTEGER,body TEXT);
      CREATE INDEX IF NOT EXISTS staff_plan_due ON staffPlans(due) WHERE due IS NOT NULL;
      CREATE INDEX IF NOT EXISTS staff_plans ON staffPlans(team,employee);
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,team TEXT,user TEXT,session TEXT,status TEXT,due INTEGER,updated INTEGER,body TEXT);
      CREATE INDEX IF NOT EXISTS job_owner ON jobs(team,user,session,updated);
      CREATE INDEX IF NOT EXISTS job_session ON jobs(session);
      CREATE INDEX IF NOT EXISTS job_message ON jobs(user,team,json_extract(body,'$.messageId'),json_extract(body,'$.via'));
      CREATE INDEX IF NOT EXISTS job_due ON jobs(status,due);
      CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,name TEXT NOT NULL,login TEXT UNIQUE,secret TEXT);
      CREATE TABLE IF NOT EXISTS sessions(digest TEXT PRIMARY KEY,user TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memberships(user TEXT,team TEXT,PRIMARY KEY(user,team));
      CREATE TABLE IF NOT EXISTS invites(digest TEXT PRIMARY KEY,team TEXT,role TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS audit(team TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS audit_team ON audit(team);
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,at INTEGER,team TEXT,body TEXT);
      CREATE INDEX IF NOT EXISTS runs_team ON runs(team,at);
      CREATE INDEX IF NOT EXISTS draft_runs ON runs(team,json_extract(body,'$.agentId'),at) WHERE json_extract(body,'$.v') IS NULL;`)
}

export function tableExists(db: DatabaseSync, name: string) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)
}

export function integrityCheck(db: DatabaseSync) {
  return db.prepare('PRAGMA integrity_check').get()
}

export function foreignKeyCheck(db: DatabaseSync) {
  return db.prepare('PRAGMA foreign_key_check').get()
}

export function createUpgradeProbe(db: DatabaseSync) {
  db.exec(
    `CREATE TABLE recoveryUpgradeProbe(id TEXT PRIMARY KEY,rev INTEGER); INSERT INTO recoveryUpgradeProbe SELECT id,1 FROM spaces`,
  )
}

export function checkUpgradeProbe(db: DatabaseSync) {
  return db.prepare('SELECT 1 FROM recoveryUpgradeProbe').get()
}

export function hasUpgradeProbe(db: DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE name='recoveryUpgradeProbe'").get()
}

export function disablePassages(db: DatabaseSync) {
  db.exec('ALTER TABLE passages RENAME TO recoveryOffline')
}

export function enablePassages(db: DatabaseSync) {
  db.exec('ALTER TABLE recoveryOffline RENAME TO passages')
}

export function installExportPolicy(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS exportPolicies(
    team TEXT NOT NULL, person TEXT NOT NULL, agent TEXT NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY(team,person,agent)
  )`)
}

export function installImpact(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS impactEvents(id TEXT PRIMARY KEY,team TEXT,at INTEGER,body TEXT);
    CREATE INDEX IF NOT EXISTS impact_events_team ON impactEvents(team,at);
    CREATE TABLE IF NOT EXISTS impactNotices(id TEXT PRIMARY KEY,team TEXT,user TEXT,at INTEGER,seen INTEGER,body TEXT);
    CREATE INDEX IF NOT EXISTS impact_notices_user ON impactNotices(team,user,seen,at);
    CREATE TABLE IF NOT EXISTS impactReviews(team TEXT,grantId TEXT,at INTEGER,body TEXT,PRIMARY KEY(team,grantId));`)
}

export function installIncident(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS incidentCases(
      team TEXT NOT NULL,id TEXT NOT NULL,scope TEXT NOT NULL,stage TEXT NOT NULL,
      updated INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS incident_open ON incidentCases(team,stage,updated);
    CREATE INDEX IF NOT EXISTS incident_scope ON incidentCases(team,scope,updated);
    CREATE TABLE IF NOT EXISTS incidentFacts(
      team TEXT NOT NULL,id TEXT NOT NULL,scope TEXT NOT NULL,at INTEGER NOT NULL,
      incident TEXT,event TEXT NOT NULL,latest TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(team,id));
    CREATE INDEX IF NOT EXISTS incident_window ON incidentFacts(team,scope,at);
    CREATE INDEX IF NOT EXISTS incident_detail ON incidentFacts(team,incident,at);
    CREATE INDEX IF NOT EXISTS incident_event ON incidentFacts(team,event);
    CREATE INDEX IF NOT EXISTS incident_latest ON incidentFacts(team,latest);
    CREATE TABLE IF NOT EXISTS incidentScans(
      team TEXT PRIMARY KEY,position INTEGER NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS incidentHolds(
      team TEXT NOT NULL,kind TEXT NOT NULL,target TEXT NOT NULL,incident TEXT NOT NULL,
      boundary TEXT NOT NULL,PRIMARY KEY(team,kind,target,incident));
    CREATE INDEX IF NOT EXISTS incident_application ON incidentHolds(boundary,kind,target);`)
}

export function watchIncidents(db: DatabaseSync) {
  db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS incident_stop_guard BEFORE UPDATE OF body ON spaces
    WHEN EXISTS (
      SELECT 1 FROM incidentHolds h WHERE h.team=NEW.id AND h.kind!='application'
        AND NOT EXISTS (SELECT 1 FROM json_each(NEW.body,'$.business.stops') s
          WHERE json_extract(s.value,'$.kind')=h.kind AND json_extract(s.value,'$.key')=h.target)
    ) BEGIN SELECT mira_incident_locked(); END;
    CREATE TEMP TRIGGER IF NOT EXISTS incident_app_guard BEFORE UPDATE OF body ON gatewaySpaces
    WHEN EXISTS (
      SELECT 1 FROM incidentHolds h JOIN json_each(NEW.body,'$.apps') a
        ON json_extract(a.value,'$.id')=h.target
      WHERE h.boundary=NEW.team AND h.kind='application' AND NOT json_extract(a.value,'$.disabled')
    ) BEGIN SELECT mira_incident_locked(); END;`)
}

export function installConnections(db: DatabaseSync) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,team TEXT,body TEXT,secret TEXT); CREATE INDEX IF NOT EXISTS con_team ON connections(team)`,
  )
}

export function installOperations(db: DatabaseSync) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,team TEXT,job TEXT,at INTEGER,request TEXT,body TEXT);CREATE INDEX IF NOT EXISTS operation_team ON operations(team,at);CREATE INDEX IF NOT EXISTS operation_key ON operations(team,request);CREATE INDEX IF NOT EXISTS operation_job ON operations(job)`,
  )
}
export function initLibraryRegistry(db: DatabaseSync) {
  const select = (team: string, body: string) => `SELECT ${team},j.value->>'$.id'
    FROM json_each(${body},'$.services') j WHERE j.value->>'$.type' IN ('knowledge','ragflow','external')
    AND j.value->>'$.policy.link' IS NULL AND coalesce(j.value->>'$.policy.retired',0)=0`
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS miraLibraryRoots(team TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(team,id));
    DELETE FROM miraLibraryRoots;
    INSERT INTO miraLibraryRoots SELECT p.id,j.value->>'$.id'
      FROM spaces p,json_each(p.body,'$.services') j
      WHERE j.value->>'$.type' IN ('knowledge','ragflow','external') AND j.value->>'$.policy.link' IS NULL
      AND coalesce(j.value->>'$.policy.retired',0)=0;
    CREATE TEMP TRIGGER IF NOT EXISTS library_root_insert AFTER INSERT ON main.spaces BEGIN
      INSERT INTO miraLibraryRoots ${select('NEW.id', 'NEW.body')};
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS library_root_update AFTER UPDATE ON main.spaces BEGIN
      DELETE FROM miraLibraryRoots WHERE team=OLD.id;
      INSERT INTO miraLibraryRoots ${select('NEW.id', 'NEW.body')};
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS library_root_delete AFTER DELETE ON main.spaces BEGIN
      DELETE FROM miraLibraryRoots WHERE team=OLD.id;
    END;`)
}

export const logSources = [
  'billingEntries',
  'gatewayEvents',
  'billingCalls',
  'audit',
  'runs',
  'jobs',
  'staffCases',
] as const
export type LogSource = (typeof logSources)[number]
export function watchLogs(db: DatabaseSync, table: LogSource) {
  if (!logSources.includes(table)) throw Error('Unknown log source')
  const condition = table === 'billingEntries' ? " WHERE kind='audit'" : ''
  const when = table === 'billingEntries' ? " WHEN NEW.kind='audit'" : ''
  db.exec(`INSERT OR IGNORE INTO logDirty SELECT team,'${table}',rowid FROM ${table}${condition}`)
  for (const op of ['INSERT', 'UPDATE'])
    db.exec(`CREATE TEMP TRIGGER dirty_${table}_${op} AFTER ${op} ON ${table}${when}
      BEGIN INSERT INTO logDirty VALUES(NEW.team,'${table}',NEW.rowid) ON CONFLICT DO NOTHING; END;`)
  if (table === 'jobs' || table === 'runs' || table === 'staffCases') {
    const space = table === 'staffCases' ? '(SELECT body FROM spaces WHERE id=OLD.team)' : 'NULL'
    for (const op of ['UPDATE', 'DELETE'])
      db.exec(`CREATE TEMP TRIGGER retain_${table}_${op} BEFORE ${op} ON ${table}
        BEGIN
          INSERT INTO logEvents(team,id,kind,at,body,hash)
          SELECT OLD.team,json_extract(value,'$.id'),json_extract(value,'$.kind'),json_extract(value,'$.at'),
            CASE WHEN json_extract(value,'$.level')>=coalesce(p.level,0) THEN json_extract(value,'$.body') END,
            CASE WHEN json_extract(value,'$.level')>=coalesce(p.level,0) THEN json_extract(value,'$.hash') END
          FROM json_each(mira_log_previous('${table}',OLD.team,OLD.rowid,OLD.body,${space}))
          LEFT JOIN logPolicies p ON p.team=OLD.team AND p.kind=json_extract(value,'$.kind')
          WHERE true ON CONFLICT(team,id) DO NOTHING;
        END;`)
  }
}

export function watchRecovery(db: DatabaseSync) {
  for (const [table, action, condition] of [
    ['staffMemories', 'DELETE', '1'],
    ['connections', 'DELETE', '1'],
    [
      'connections',
      'UPDATE',
      "OLD.secret IS NOT NEW.secret OR (json_extract(OLD.body,'$.enabled') AND NOT json_extract(NEW.body,'$.enabled'))",
    ],
    ['accounts', 'UPDATE', 'OLD.secret IS NOT NULL AND OLD.secret IS NOT NEW.secret'],
  ]) {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
      db.exec(
        'CREATE TEMP TRIGGER recovery_' +
          table +
          '_' +
          action +
          ' AFTER ' +
          action +
          ' ON ' +
          table +
          " WHEN EXISTS (SELECT 1 FROM recoverySettings WHERE id='guard') AND (" +
          condition +
          ") BEGIN SELECT mira_recovery_changed('" +
          table +
          "',OLD.id); END",
      )
  }
}
