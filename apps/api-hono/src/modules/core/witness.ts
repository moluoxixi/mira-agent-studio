import { existsSync, lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { Secrets, type Db03Config } from './config.ts'
import { Lease, identity, realFile } from './lease.ts'
import { requiredColumn, Failure, hash, sha256, type Json } from './input.ts'
import type { Repositories } from './repositories.ts'

type WitnessRepositories = Pick<Repositories, 'core' | 'access'>
type Cut = { position: number; digest: string }
function check(valid: unknown): asserts valid {
  if (!valid) throw Failure.unavailable()
}

export class Witness {
  private readonly file: string
  private readonly fileKey: string
  private readonly lease: Lease
  private readonly store: DatabaseSync
  private cutStatement?: StatementSync
  private readonly installation: string
  private readonly root: string
  private readonly receipts: Secrets
  private readonly guards?: Secrets
  private readonly journal?: Secrets

  static location(file: string, config: Db03Config, fresh: boolean) {
    const location = config.environment.MIRA_DB03_WITNESS_DB
    if (!location && !config.rehearsal) throw Failure.unavailable()
    const path = realFile(location ?? file + '.witness')
    check(
      path !== file &&
        existsSync(path) !== fresh &&
        !lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink(),
    )
    if (!fresh) check(identity(path) !== identity(file))
    return path
  }
  constructor(file: string, config: Db03Config, fresh: boolean) {
    this.file = Witness.location(file, config, fresh)
    this.installation = config.installationId
    this.root = hash('witness', config.verifier)
    this.receipts = config.secrets
    const { MIRA_DB03_JOURNAL_KEY: journal, MIRA_DB03_GUARD_KEY: guard } = config.environment
    if (journal) this.journal = new Secrets(journal)
    if (config.rehearsal) this.guards = new Secrets(hash('rehearsal', this.root))
    else if (guard) this.guards = new Secrets(guard)
    this.lease = new Lease(this.file)
    let store: DatabaseSync | undefined
    try {
      store = this.store = new DatabaseSync(this.file)
      this.fileKey = identity(this.file)
      store.exec('PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON')
      if (fresh) this.create(config.rehearsal)
    } catch (error) {
      try {
        store?.close()
      } finally {
        this.lease.release()
      }
      throw error
    }
  }
  private create(rehearsal: boolean) {
    const db = this.store
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE m_witness_entry(installation_id TEXT NOT NULL,position INTEGER NOT NULL,
        chain_hash TEXT NOT NULL,PRIMARY KEY(installation_id,position));
      CREATE TABLE m_witness_cut(installation_id TEXT PRIMARY KEY NOT NULL,position INTEGER NOT NULL,chain_hash TEXT NOT NULL);
      CREATE TABLE m_witness_guard(installation_id TEXT NOT NULL,kind TEXT NOT NULL,valid_until INTEGER NOT NULL,
        proof BLOB NOT NULL,proof_hash TEXT NOT NULL,PRIMARY KEY(installation_id,kind));`)
    if (this.journal) {
      db.exec(`CREATE TABLE m_witness_journal(installation_id TEXT NOT NULL,position INTEGER NOT NULL,
        previous_hash TEXT NOT NULL,journal BLOB NOT NULL,journal_hash TEXT NOT NULL,PRIMARY KEY(installation_id,position),
        FOREIGN KEY(installation_id,position) REFERENCES m_witness_entry(installation_id,position));
        CREATE TABLE m_witness_fence(installation_id TEXT PRIMARY KEY NOT NULL,epoch INTEGER NOT NULL)`)
      db.prepare('INSERT INTO m_witness_fence VALUES(?,1)').run(this.installation)
    }
    if (rehearsal) {
      const until = Date.now() + 86400000
      for (const kind of ['preservation', 'backup']) {
        const bytes = Buffer.from(JSON.stringify({ installation: this.installation, kind, until }))
        db.prepare('INSERT INTO m_witness_guard VALUES(?,?,?,?,?)').run(
          this.installation,
          kind,
          until,
          this.guards!.seal(hash('guard', this.installation, kind), bytes),
          sha256(bytes),
        )
      }
    }
    db.prepare('INSERT INTO m_witness_cut VALUES(?,0,?)').run(this.installation, this.root)
    db.exec('COMMIT')
  }
  get journaling() {
    return !!this.journal
  }
  private sameFile() {
    this.lease.verify()
    check(identity(this.file) === this.fileKey)
  }
  requireRecovery() {
    try {
      this.sameFile()
      check(this.guards)
      const rows = this.store
        .prepare(
          `SELECT kind,valid_until,proof,proof_hash FROM m_witness_guard
        WHERE installation_id=? AND kind IN('preservation','backup')`,
        )
        .all(this.installation)
      check(rows.length === 2)
      for (const row of rows) {
        const scope = hash('guard', this.installation, String(row.kind))
        const proof = this.guards.open(scope, row.proof as Uint8Array, String(row.proof_hash))
        check(
          proof.installation === this.installation &&
            proof.kind === row.kind &&
            proof.until === row.valid_until &&
            Number(proof.until) > Date.now(),
        )
      }
    } catch {
      throw Failure.unavailable()
    }
  }
  private local(db: WitnessRepositories): Cut {
    const row = db.access.accessCut({ installationId: this.installation })
    return row ? { position: row.position, digest: row.chain_hash } : { position: 0, digest: this.root }
  }
  private writer(db: WitnessRepositories) {
    this.sameFile()
    if (!this.journal) return
    const fence = this.store
      .prepare('SELECT epoch FROM m_witness_fence WHERE installation_id=?')
      .get(this.installation)
    check(fence && Number(fence.epoch) <= db.core.installation()!.writer_epoch)
  }
  private scope(previous: Cut, next: Cut, kind: string, event: string) {
    return hash('cut', this.installation, previous.digest, next.digest, String(next.position), kind, event)
  }
  verify(db: WitnessRepositories) {
    try {
      this.writer(db)
      const local = this.local(db)
      check(db.core.installation()!.recovery_point === local.position)
      // Both index bounds must prove a single installation before using SQLite's whole-tree count.
      this.cutStatement ??= this.store.prepare(
        `SELECT c.position,c.chain_hash,(SELECT COALESCE(MAX(position),0) FROM m_witness_entry e
        WHERE e.installation_id=c.installation_id) AS tip,
        CASE WHEN (SELECT MIN(installation_id) FROM m_witness_entry)=c.installation_id
              AND (SELECT MAX(installation_id) FROM m_witness_entry)=c.installation_id
             THEN (SELECT COUNT(*) FROM m_witness_entry)
             ELSE (SELECT COUNT(*) FROM m_witness_entry e WHERE e.installation_id=c.installation_id) END
        AS entries FROM m_witness_cut c WHERE c.installation_id=? AND
        (c.position=0 OR EXISTS(SELECT 1 FROM m_witness_entry e WHERE e.installation_id=c.installation_id
        AND e.position=c.position AND e.chain_hash=c.chain_hash))`,
      )
      const row = this.cutStatement.get(this.installation)
      check(
        row &&
          Number(row.position) <= local.position &&
          row.position === row.tip &&
          row.position === row.entries,
      )
      let previous: Cut = { position: Number(row.position), digest: String(row.chain_hash) }
      if (previous.position === 0) check(previous.digest === this.root)
      if (previous.position === local.position) {
        check(previous.digest === local.digest)
        return
      }
      const pending: Cut[] = []
      for (const record of db.access.accessUnpublished({
        installationId: this.installation,
        position: previous.position,
      })) {
        const next = { position: record.position, digest: record.chain_hash }
        check(next.position === previous.position + 1 && record.previous_hash === previous.digest)
        const scope = this.scope(previous, next, record.kind, record.event_hash)
        const receipt = this.receipts.open(
          scope,
          requiredColumn(record.proof),
          requiredColumn(record.proof_hash),
        )
        check(receipt.installation === this.installation)
        pending.push(next)
        previous = next
      }
      check(previous.position === local.position && previous.digest === local.digest)
      for (const next of pending) this.publish(db, next)
    } catch {
      throw Failure.unavailable()
    }
  }
  record(db: WitnessRepositories, event: string, deny: boolean) {
    const previous = this.local(db)
    const position = previous.position + 1
    const digest = hash(previous.digest, String(position), event, randomUUID())
    const next = { position, digest }
    const kind = deny ? 'restriction' : 'change'
    const bytes = Buffer.from(JSON.stringify({ installation: this.installation }))
    const proof = this.receipts.seal(this.scope(previous, next, kind, event), bytes)
    check(
      db.access.accessAppend({
        installationId: this.installation,
        position,
        eventHash: event,
        chainHash: digest,
        previousHash: previous.digest,
        kind,
        proof,
        proofHash: sha256(bytes),
      }) === 1,
    )
    check(
      db.access.accessCheckpoint({
        recoveryPoint: position,
        installationId: this.installation,
        previousRecoveryPoint: previous.position,
      }) === 1,
    )
    return next
  }
  stage(db: WitnessRepositories, cut: Cut, steps: Json[]) {
    const prior = db.access.accessJournalRead({
      installationId: this.installation,
      position: cut.position,
    })!.previous_hash
    const scope = hash('journal', this.installation, String(cut.position), requiredColumn(prior), cut.digest)
    const bytes = Buffer.from(JSON.stringify({ steps }))
    check(
      db.access.accessJournal({
        journal: this.journal!.seal(scope, bytes),
        journalHash: sha256(bytes),
        installationId: this.installation,
        position: cut.position,
      }) === 1,
    )
  }
  publish(db: WitnessRepositories, cut: Cut) {
    const witness = this.store
    try {
      this.writer(db)
      witness.exec('BEGIN IMMEDIATE')
      witness
        .prepare('INSERT INTO m_witness_entry VALUES(?,?,?)')
        .run(this.installation, cut.position, cut.digest)
      check(
        witness
          .prepare('UPDATE m_witness_cut SET position=?,chain_hash=? WHERE installation_id=? AND position=?')
          .run(cut.position, cut.digest, this.installation, cut.position - 1).changes === 1,
      )
      if (this.journal) {
        const row = db.access.accessJournalRead({
          installationId: this.installation,
          position: cut.position,
        })!
        witness
          .prepare('INSERT INTO m_witness_journal VALUES(?,?,?,?,?)')
          .run(this.installation, cut.position, row.previous_hash, row.journal, row.journal_hash)
      }
      witness.exec('COMMIT')
    } catch {
      if (witness.isTransaction) witness.exec('ROLLBACK')
      throw Failure.unavailable()
    }
  }
  close() {
    try {
      this.store.close()
    } finally {
      this.lease.release()
    }
  }
}
