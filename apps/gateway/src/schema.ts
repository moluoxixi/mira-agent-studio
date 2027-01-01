import type { DatabaseSync } from 'node:sqlite'

// New approvals extend the verified prefix. A rewrite, removal or out-of-order
// insertion must invalidate it on every gateway sharing this journal.
const historyGuards = ['policies', 'tool_revisions']
  .map((table) => {
    const overlaps = `EXISTS(SELECT 1 FROM ${table} WHERE version >= NEW.version AND approver IS NOT NULL)`
    const invalidate = 'UPDATE approval_history SET revision=revision+1 WHERE id=1;'
    return `
    CREATE TRIGGER IF NOT EXISTS ${table}_history_insert BEFORE INSERT ON ${table}
      WHEN ${overlaps} BEGIN ${invalidate} END;
    CREATE TRIGGER IF NOT EXISTS ${table}_history_update BEFORE UPDATE ON ${table}
      WHEN OLD.approver IS NOT NULL OR ${overlaps} BEGIN ${invalidate} END;
    CREATE TRIGGER IF NOT EXISTS ${table}_history_delete BEFORE DELETE ON ${table}
      WHEN OLD.approver IS NOT NULL BEGIN ${invalidate} END;`
  })
  .join('\n')

export const schemas = {
  installJournal: `CREATE TABLE registration(digest TEXT PRIMARY KEY, tenant TEXT NOT NULL) STRICT;
    CREATE TABLE policies(version INTEGER PRIMARY KEY, rules TEXT NOT NULL, digest TEXT NOT NULL, author TEXT NOT NULL, approver TEXT, created INTEGER NOT NULL) STRICT;
    CREATE TABLE tool_revisions(version INTEGER PRIMARY KEY, rules TEXT NOT NULL, digest TEXT NOT NULL, author TEXT NOT NULL, approver TEXT, created INTEGER NOT NULL) STRICT;
    CREATE TABLE admin_commands(installation TEXT NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(installation,actor,request)) STRICT;
    CREATE TABLE external_grants(client TEXT PRIMARY KEY, valid_from INTEGER NOT NULL, expires_ms INTEGER NOT NULL, daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 1 AND 1000), CHECK(expires_ms>valid_from AND expires_ms-valid_from<=7776000000)) STRICT;
    CREATE TABLE sessions(id TEXT PRIMARY KEY,app TEXT NOT NULL,actor TEXT NOT NULL,grant_id TEXT NOT NULL,url INTEGER NOT NULL,expiry INTEGER NOT NULL) STRICT;
    CREATE TABLE calls(id TEXT PRIMARY KEY,origin TEXT NOT NULL,domain TEXT NOT NULL,owner TEXT NOT NULL,action TEXT NOT NULL,
      digest TEXT NOT NULL,operation TEXT,policy INTEGER NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,source TEXT) STRICT;
    CREATE INDEX calls_usage ON calls(owner,created,state);
    CREATE TABLE call_tools(call TEXT PRIMARY KEY REFERENCES calls(id),mode TEXT NOT NULL,tool TEXT NOT NULL,
      version INTEGER NOT NULL REFERENCES tool_revisions(version),generation TEXT NOT NULL,client TEXT NOT NULL) STRICT;
    CREATE TABLE external_usage(call TEXT PRIMARY KEY REFERENCES calls(id), client TEXT NOT NULL REFERENCES external_grants(client), day INTEGER NOT NULL, sent INTEGER, deadline INTEGER NOT NULL) STRICT;
    CREATE INDEX external_daily ON external_usage(client,day);
    CREATE TABLE orders(operation TEXT PRIMARY KEY,owner TEXT NOT NULL,action TEXT NOT NULL,business TEXT NOT NULL,
      digest TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,intent INTEGER NOT NULL,fact TEXT,origin TEXT,created INTEGER NOT NULL,UNIQUE(owner,business)) STRICT;
    CREATE TABLE procurement_operations(operation TEXT PRIMARY KEY,origin TEXT NOT NULL,owner TEXT NOT NULL,
      job TEXT NOT NULL,step TEXT NOT NULL,reference TEXT NOT NULL,arguments TEXT NOT NULL,
      call TEXT UNIQUE NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,intent INTEGER NOT NULL,
      UNIQUE(origin,job,step),UNIQUE(reference,step)) STRICT;
    CREATE TABLE procurement_dispatches(permit TEXT PRIMARY KEY,operation TEXT NOT NULL REFERENCES procurement_operations(operation),
      attempt TEXT UNIQUE NOT NULL,intent TEXT UNIQUE NOT NULL,revision INTEGER NOT NULL,digest TEXT NOT NULL,
      sent_ms INTEGER NOT NULL, UNIQUE(operation,revision)) STRICT;
    CREATE TABLE occurrences(occurrence TEXT PRIMARY KEY, operation TEXT UNIQUE NOT NULL REFERENCES orders(operation)) STRICT;
    CREATE TABLE intents(ref TEXT PRIMARY KEY,operation TEXT NOT NULL REFERENCES orders(operation),revision INTEGER NOT NULL,
     expires INTEGER NOT NULL,created INTEGER NOT NULL, UNIQUE(operation,revision)) STRICT;
    CREATE TABLE interactions(id TEXT PRIMARY KEY,call TEXT NOT NULL REFERENCES calls(id),domain TEXT NOT NULL,
      owner TEXT NOT NULL,actor TEXT NOT NULL,display TEXT NOT NULL,redirect TEXT NOT NULL,
      action TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL,expires INTEGER NOT NULL,operation TEXT,digest TEXT NOT NULL,
      kind TEXT NOT NULL,authorization TEXT NOT NULL,command TEXT UNIQUE,round INTEGER NOT NULL,UNIQUE(call,round)) STRICT;
    CREATE INDEX interactions_call ON interactions(call);
    CREATE INDEX interactions_outstanding ON interactions(operation,state);
    CREATE TABLE dispatches(epoch TEXT PRIMARY KEY,call TEXT NOT NULL UNIQUE REFERENCES calls(id),operation TEXT,
      proof TEXT NOT NULL UNIQUE,credential TEXT NOT NULL,exclusive INTEGER NOT NULL,at INTEGER NOT NULL,
      outcome TEXT NOT NULL,elapsed INTEGER) STRICT;
    CREATE UNIQUE INDEX dispatch_once ON dispatches(operation) WHERE operation IS NOT NULL;
    CREATE INDEX credential_use ON dispatches(credential);
    CREATE TABLE receipts(id TEXT PRIMARY KEY,operation TEXT NOT NULL REFERENCES orders(operation),revision INTEGER NOT NULL,source TEXT NOT NULL,fact TEXT NOT NULL,at INTEGER NOT NULL, UNIQUE(operation,revision)) STRICT;
    CREATE TABLE write_windows(credential TEXT PRIMARY KEY,domain TEXT NOT NULL,deadline INTEGER NOT NULL) STRICT;
    CREATE TABLE blocked(id TEXT PRIMARY KEY,kind TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
    CREATE TABLE audit(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,correlation TEXT NOT NULL,detail TEXT) STRICT;
    CREATE TABLE outbox(id TEXT PRIMARY KEY,installation TEXT NOT NULL,operation TEXT NOT NULL,revision INTEGER NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,confirmed INTEGER) STRICT;
    CREATE TABLE events(id TEXT PRIMARY KEY,digest TEXT NOT NULL,received INTEGER NOT NULL) STRICT;
    CREATE TABLE authority(sequence INTEGER PRIMARY KEY,actor TEXT NOT NULL,client TEXT,kind TEXT NOT NULL,at INTEGER NOT NULL,revision INTEGER NOT NULL) STRICT;
    CREATE INDEX authority_actor ON authority(actor,client,sequence);
    CREATE TABLE gaps(source TEXT PRIMARY KEY,expected INTEGER NOT NULL) STRICT;`,
  installHandovers: `CREATE TABLE IF NOT EXISTS handovers (
       id TEXT PRIMARY KEY,previous TEXT NOT NULL,successor TEXT NOT NULL,plan TEXT NOT NULL,
       decision TEXT,finished INTEGER,proof TEXT
     ) STRICT;
     CREATE TABLE IF NOT EXISTS previous_authority (
       handover TEXT NOT NULL REFERENCES handovers(id),sequence INTEGER NOT NULL,actor TEXT NOT NULL,
       client TEXT,kind TEXT NOT NULL,at INTEGER NOT NULL,revision INTEGER NOT NULL,
       PRIMARY KEY(handover,sequence)
     ) STRICT;`,
  installRotations: `CREATE TABLE IF NOT EXISTS rotations(domain TEXT PRIMARY KEY,expires INTEGER NOT NULL,claim TEXT,material BLOB NOT NULL) STRICT`,
  installOutboxTickets: `CREATE TABLE IF NOT EXISTS outbox_ticket(event TEXT PRIMARY KEY REFERENCES outbox(id),receipt TEXT NOT NULL) STRICT`,
  installHistory: `CREATE TABLE approval_history(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL) STRICT;
    INSERT INTO approval_history VALUES(1,0);`,
  guardHistory: `UPDATE approval_history SET revision=revision+1 WHERE id=1;
    ${historyGuards}`,
  indexExpiries: `CREATE INDEX IF NOT EXISTS interactions_expiry ON interactions(expires) WHERE state IN ('waiting','ready');
    CREATE INDEX IF NOT EXISTS external_usage_expiry ON external_usage(deadline) WHERE sent IS NULL;`,
} as const

export function installRotations(db: DatabaseSync) {
  db.exec(schemas.installRotations)
}
export function installJournal(db: DatabaseSync) {
  db.exec(schemas.installJournal)
}
export function hasHistoryRevision(db: DatabaseSync) {
  return !!db.prepare('SELECT 1 FROM approval_history WHERE id=1 AND revision>0').get()
}
export function hasHistoryGuards(db: DatabaseSync) {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='trigger' AND name IN (
    'policies_history_insert','policies_history_update','policies_history_delete',
    'tool_revisions_history_insert','tool_revisions_history_update','tool_revisions_history_delete')`,
      )
      .get()?.n === 6
  )
}
export function guardHistory(db: DatabaseSync) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='approval_history'").get())
    db.exec(schemas.installHistory)
  db.exec(schemas.guardHistory)
}
export function hasExpiryIndexes(db: DatabaseSync) {
  return (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='index' AND name IN ('interactions_expiry','external_usage_expiry')",
      )
      .get()?.n === 2
  )
}
export function indexExpiries(db: DatabaseSync) {
  db.exec(schemas.indexExpiries)
}
export function hasOutboxTickets(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='outbox_ticket'").get()
}
export function installOutboxTickets(db: DatabaseSync) {
  db.exec(schemas.installOutboxTickets)
}
export function installHandovers(db: DatabaseSync) {
  db.exec(schemas.installHandovers)
}
