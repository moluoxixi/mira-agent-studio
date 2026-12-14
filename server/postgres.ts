import { exportPolicyTables } from './export-policy.ts'
import { incidentTables } from './incident-data.ts'
import { noticeTables } from './notify.ts'
import { retentionTables } from './retention.ts'
import { impactTables } from './impact.ts'
import { inboxTables } from './inbox-data.ts'
import { skillDistributionTables } from './skill-distribution.ts'
import { assertRestoredCurrent, recoveryTables } from './recovery-ledger.ts'
import { gatewayTables } from './gateway.ts'
import { logTables } from './logs-data.ts'
import { Client, type ClientConfig } from 'pg'
import { check, AppError } from './core.ts'
import { Envelope, Objects } from './objects.ts'
import { attach, split, type Row } from './resource-bundle.ts'
import type { Asset } from './file-assets.ts'
import { Store } from './store.ts'
import type { DatabaseSync } from 'node:sqlite'

// PostgreSQL is the durable store in this profile. The existing SQLite domain model
// and FTS5 index are in-process projections only. No on-disk SQLite is opened.
// Keep rowids for stable ordering, paging, and the initial deployment operator.
export const tables = [
  'accounts',
  'spaces',
  'memberships',
  'sessions',
  'invites',
  'federation',
  'connections',
  'documents',
  'runs',
  'audit',
  'jobs',
  'conversations',
  'staffCases',
  'staffMemories',
  'staffPlans',
  'catalog',
  'skillReceipts',
  ...gatewayTables,
  ...logTables,
  ...recoveryTables,
  ...skillDistributionTables,
  ...inboxTables,
  ...noticeTables,
  ...exportPolicyTables,
  ...incidentTables,
  ...retentionTables,
  ...impactTables,
  'operations',
  'quality',
  'billingCalls',
  'billingEntries',
  'policyIssues',
  'policyLinks',
  'fileAssets',
] as const
type Table = (typeof tables)[number]
type Change = { relation: Table; ordinal: number; row?: Row }
const identity = (relation: Table, ordinal: number) => relation + '/' + ordinal
const offline = () => new AppError('中心存储不可用，平台已暂停写入。请检查连接后重启。', 503)

function config(): ClientConfig {
  const host = process.env.MIRA_PG_HOST,
    password = process.env.MIRA_PG_PASSWORD
  const database = process.env.MIRA_PG_DATABASE,
    user = process.env.MIRA_PG_USER
  const port = Number(process.env.MIRA_PG_PORT || 5432)
  check(
    host && database && user && password && Number.isInteger(port) && port > 0 && port <= 65535,
    '请检查 PostgreSQL 地址、数据库和账号配置',
  )
  const local = ['localhost', '127.0.0.1', '::1'].includes(host)
  return {
    host,
    port,
    user,
    database,
    password,
    ssl: local ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 8000,
    statement_timeout: 15000,
    query_timeout: 20000,
    keepAlive: true,
    application_name: 'mira-web',
  }
}
export function storageId() {
  const id = process.env.MIRA_STORAGE_ID
  check(id && /^[a-z][a-z0-9-]{1,46}$/.test(id), '请指定独立的 MIRA_STORAGE_ID，使用小写字母、数字和短横线')
  return id
}

function watch(db: DatabaseSync) {
  db.exec(
    'CREATE TEMP TABLE mira_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,relation TEXT,ordinal INTEGER)',
  )
  for (const table of tables)
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      const source = op === 'DELETE' ? 'OLD' : 'NEW'
      db.exec(
        'CREATE TEMP TRIGGER mirror_' +
          table +
          '_' +
          op +
          ' AFTER ' +
          op +
          ' ON ' +
          table +
          " BEGIN INSERT INTO mira_changes(relation,ordinal) VALUES('" +
          table +
          "'," +
          source +
          '.rowid); END;',
      )
    }
}
function capture(db: DatabaseSync) {
  const last = Number(db.prepare('SELECT max(seq) AS n FROM mira_changes').get()?.n)
  if (!last) return
  const rows = db.prepare('SELECT DISTINCT relation,ordinal FROM mira_changes WHERE seq<=?').all(last)
  const changes = rows.map((r) => {
    const relation = r.relation as Table,
      ordinal = Number(r.ordinal)
    check(tables.includes(relation) && Number.isSafeInteger(ordinal))
    const row = db.prepare('SELECT * FROM ' + relation + ' WHERE rowid=?').get(ordinal) as Row | undefined
    return { relation, ordinal, row }
  })
  return { last, changes }
}
const ddl = String.raw`
CREATE TABLE IF NOT EXISTS mira_installations(
  installation text PRIMARY KEY, verifier text NOT NULL, version integer NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mira_records(
  installation text NOT NULL REFERENCES mira_installations(installation),
  relation text NOT NULL, ordinal bigint NOT NULL, team text, payload bytea NOT NULL,
  object_key text, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(installation,relation,ordinal)
);
CREATE INDEX IF NOT EXISTS mira_records_by_team ON mira_records(installation,team,relation);
CREATE UNIQUE INDEX IF NOT EXISTS mira_object_refs ON mira_records(installation,object_key) WHERE object_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS mira_object_gc(
  installation text NOT NULL REFERENCES mira_installations(installation), object_key text NOT NULL,
  PRIMARY KEY(installation,object_key)
);
`

export class PostgresControl {
  private pg = new Client(config())
  private id = storageId()
  private key: Envelope
  private blobs?: Objects
  private refs = new Map<string, string>()
  private work: Promise<void> = Promise.resolve()
  private db: DatabaseSync
  private closed = false
  private problem = false
  private gcPending = false
  private uploading = new Set<string>()
  private pins = 0
  private upgrade = false
  private lastPing = 0
  private constructor(db: DatabaseSync) {
    this.db = db
    this.key = new Envelope(Buffer.from(process.env.MIRA_MASTER_KEY || '', 'base64'), this.id)
    if (process.env.MIRA_S3_URL) this.blobs = new Objects(this.id, this.key)
    this.pg.on('error', () => {
      this.problem = true
    })
    this.pg.on('end', () => {
      this.problem = true
    })
  }
  info() {
    return { online: !this.problem && !this.closed, objects: !!this.blobs, cleanup: this.gcPending }
  }
  assertOnline() {
    if (this.problem || this.closed) throw offline()
  }
  static async open() {
    const store = new Store(':memory:')
    let owner: PostgresControl | undefined
    try {
      owner = new PostgresControl(store.db)
      await owner.connect(store)
      store.control = owner
      return store
    } catch (e) {
      await owner?.stop()
      store.db.close()
      if (e instanceof AppError) throw e
      throw new AppError('无法读取中心存储，请检查 PostgreSQL、对象存储和主密钥配置', 503)
    }
  }
  private async connect(store: Store) {
    this.db.exec('PRAGMA temp_store=MEMORY')
    await this.pg.connect()
    const locked = await this.pg.query(
      "SELECT pg_try_advisory_lock(hashtext('mira-control-v1'),hashtext($1)) AS acquired",
      [this.id],
    )
    check(locked.rows[0]?.acquired, '这个中心存储已经有 Mira 实例在运行', 409)
    await this.blobs?.check()
    await this.pg.query(ddl)
    // Endpoints and passwords may rotate. The bucket is part of the data namespace.
    const verifier = this.key.fingerprint('mira-control/1/' + (process.env.MIRA_S3_BUCKET || ''))
    await this.pg.query(
      'INSERT INTO mira_installations(installation,verifier,version) VALUES($1,$2,1) ON CONFLICT DO NOTHING',
      [this.id, verifier],
    )
    const meta = (
      await this.pg.query('SELECT version,verifier FROM mira_installations WHERE installation=$1', [this.id])
    ).rows[0]
    check(
      (meta.version === 1 || (meta.version === 2 && this.blobs)) && meta.verifier === verifier,
      '中心存储的版本、主密钥或对象存储配置不匹配',
    )
    this.upgrade = meta.version === 1 && !!this.blobs
    for (const table of tables) {
      const fields = this.db
        .prepare('PRAGMA table_info(' + table + ')')
        .all()
        .map((r) => String(r.name))
      const sql =
        'INSERT INTO ' +
        table +
        '(rowid,' +
        fields.join(',') +
        ') VALUES (?,' +
        fields.map(() => '?').join(',') +
        ')'
      const insert = this.db.prepare(sql)
      let after = 0
      while (true) {
        const { rows } = await this.pg.query(
          'SELECT ordinal,payload,object_key FROM mira_records WHERE installation=$1 AND relation=$2 AND ordinal>$3 ORDER BY ordinal LIMIT 128',
          [this.id, table, after],
        )
        for (const r of rows) {
          const id = Number(r.ordinal)
          check(Number.isSafeInteger(id) && id > after)
          const at = identity(table, id)
          const { record, ref } = JSON.parse(this.key.open(at, r.payload)) as { record: Row; ref?: string }
          check((ref || null) === r.object_key)
          if (table === 'fileAssets') {
            check(
              this.blobs && ref && ref === this.blobs.fileReference(String(record.team), String(record.id)),
            )
            this.refs.set(at, ref)
          } else if (ref) {
            check(this.blobs)
            const data = await this.blobs.read(ref)
            check(this.blobs.reference(String(record.team), at, data) === ref)
            attach(table, record, data, this.upgrade)
            this.refs.set(at, ref)
          }
          insert.run(id, ...fields.map((k) => record[k]))
          after = id
        }
        if (rows.length < 128) break
      }
    }
    // The in-memory Store was empty at construction. Validate the loaded
    // restore point before rebuilding indexes or permitting a new write.
    assertRestoredCurrent(this.db)
    store.knowledge.rebuild()
    watch(this.db)
    // v1 bundled the completed answer with the attachments. Repack all
    // affected rows, including older file steps which had no object at all.
    // The format marker advances in the same PG transaction as the rewrites.
    if (this.upgrade) this.db.exec("INSERT INTO mira_changes(relation,ordinal) SELECT 'jobs',rowid FROM jobs")
    store.purgeExpired()
    await this.collect()
    await this.flush()
  }
  // Bind the batch to one synchronous snapshot. Changes during network I/O
  // receive larger sequence numbers and remain for the next commit.
  private async commit(changes: Change[]) {
    const batch = []
    for (const { relation, ordinal, row } of changes) {
      const at = identity(relation, ordinal),
        old = this.refs.get(at)
      let ref: string | undefined
      if (row && relation === 'fileAssets') {
        check(this.blobs, '原件需要对象存储')
        ref = this.blobs.fileReference(String(row.team), String(row.id))
        check(ref === old || this.uploading.has(ref), '文件尚未上传')
      } else if (row && this.blobs) {
        const data = split(relation, row)
        if (data) {
          ref = this.blobs.reference(String(row.team), at, data)
          if (ref !== old) {
            await this.pg.query('INSERT INTO mira_object_gc VALUES ($1,$2) ON CONFLICT DO NOTHING', [
              this.id,
              ref,
            ])
            await this.blobs.save(ref, data)
          }
        }
      }
      batch.push({ relation, ordinal, at, old, ref, row })
    }
    await this.pg.query('BEGIN')
    try {
      for (const { relation, ordinal, row, old, ref, at } of batch) {
        if (row) {
          const payload = this.key.seal(at, JSON.stringify({ record: row, ref }))
          const team = relation === 'spaces' ? row.id : row.team || null
          await this.pg.query(
            'INSERT INTO mira_records (installation,relation,ordinal,team,payload,object_key) VALUES ($1,$2,$3,$4,$5,$6) ' +
              'ON CONFLICT (installation,relation,ordinal) DO UPDATE SET team=EXCLUDED.team,payload=EXCLUDED.payload,object_key=EXCLUDED.object_key,updated_at=now()',
            [this.id, relation, ordinal, team, payload, ref || null],
          )
        } else {
          await this.pg.query(
            'DELETE FROM mira_records WHERE installation=$1 AND relation=$2 AND ordinal=$3',
            [this.id, relation, ordinal],
          )
        }
        if (ref && ref !== old)
          await this.pg.query('DELETE FROM mira_object_gc WHERE installation=$1 AND object_key=$2', [
            this.id,
            ref,
          ])
        if (old && old !== ref) {
          await this.pg.query('INSERT INTO mira_object_gc VALUES($1,$2) ON CONFLICT DO NOTHING', [
            this.id,
            old,
          ])
          this.gcPending = true
        }
      }
      if (this.upgrade)
        await this.pg.query('UPDATE mira_installations SET version=2 WHERE installation=$1 AND version=1', [
          this.id,
        ])
      await this.pg.query('COMMIT')
      this.upgrade = false
      for (const { at, ref } of batch) {
        if (ref) {
          this.refs.set(at, ref)
          this.uploading.delete(ref)
        } else this.refs.delete(at)
      }
    } catch (e) {
      await this.pg.query('ROLLBACK').catch(() => {})
      throw e
    }
    if (this.gcPending) await this.collect()
  }
  private async collect() {
    if (!this.blobs || this.pins) return
    const { rows } = await this.pg.query(
      'SELECT g.object_key AS key FROM mira_object_gc g WHERE g.installation=$1 AND NOT EXISTS (SELECT 1 FROM mira_records r WHERE r.installation=g.installation AND r.object_key=g.object_key) LIMIT 100',
      [this.id],
    )
    this.gcPending = rows.length >= 100
    for (const { key } of rows) {
      if (this.uploading.has(key)) {
        this.gcPending = true
        continue
      }
      try {
        await this.blobs.delete(key)
      } catch {
        this.gcPending = true
        break
      }
      await this.pg.query('DELETE FROM mira_object_gc WHERE installation=$1 AND object_key=$2', [
        this.id,
        key,
      ])
    }
  }
  // Serialize only PG work. An upload must never block unrelated queries
  // while a browser is still sending bytes, nor join an unrelated transaction.
  private serial(task: () => Promise<void>) {
    const result = this.work.then(task).catch(() => {
      this.problem = true
      throw offline()
    })
    this.work = result.catch(() => {})
    return result
  }
  async upload(
    team: string,
    id: string,
    source: AsyncIterable<Uint8Array>,
    size: number,
    signal: AbortSignal,
  ) {
    const blobs = this.blobs
    check(blobs, '原件需要对象存储')
    const ref = blobs.fileReference(team, id)
    await this.serial(async () => {
      this.assertOnline()
      await this.pg.query('INSERT INTO mira_object_gc VALUES ($1,$2)', [this.id, ref])
      this.uploading.add(ref)
    })
    return blobs.upload(ref, source, size, signal)
  }
  async discard(team: string, id: string) {
    if (!this.blobs) return
    const ref = this.blobs.fileReference(team, id)
    if (!this.uploading.delete(ref)) return
    this.gcPending = true
    if (!this.closed && !this.problem) await this.serial(() => this.collect())
  }
  async download(file: Asset, signal?: AbortSignal) {
    this.assertOnline()
    check(this.blobs)
    try {
      return await this.blobs.download(
        this.blobs.fileReference(file.team, file.id),
        file.size,
        file.hash,
        signal,
      )
    } catch {
      throw new AppError('原件无法读取或校验失败，请联系部署管理员', 503)
    }
  }
  pinSnapshot() {
    this.pins++
    return () => {
      this.pins--
    }
  }
  flush() {
    return this.serial(async () => {
      this.assertOnline()
      const snapshot = capture(this.db)
      if (snapshot) {
        await this.commit(snapshot.changes)
        this.db.prepare('DELETE FROM mira_changes WHERE seq<=?').run(snapshot.last)
      } else if (this.upgrade) await this.commit([])
      else if (this.gcPending && !this.pins && Date.now() - this.lastPing > 2500) await this.collect()
      else if (Date.now() - this.lastPing > 2500) {
        await this.pg.query('SELECT 1')
      } else return
      this.lastPing = Date.now()
    })
  }
  async checkEmpty() {
    this.assertOnline()
    const { rowCount } = await this.pg.query('SELECT 1 FROM mira_records WHERE installation=$1 LIMIT 1', [
      this.id,
    ])
    check(!rowCount, '恢复目标已有数据，请使用全新的 MIRA_STORAGE_ID', 409)
  }
  private async stop() {
    this.closed = true
    this.blobs?.close()
    await this.pg.end().catch(() => {})
  }
  async close() {
    if (this.closed) return
    try {
      if (!this.problem) {
        await this.flush()
        // Shutdown runs after producers have drained. An aborted restore can
        // leave staged uploads whose SQLite rows were rolled back.
        if (this.uploading.size || this.gcPending) {
          this.uploading.clear()
          await this.serial(() => this.collect())
        }
      }
    } finally {
      await this.stop()
    }
  }
}
