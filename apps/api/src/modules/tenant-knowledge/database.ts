import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import {
  type Actor,
  type Deployment,
  type ActiveSource,
  hash,
  parseObject,
  requireThat,
  shape,
} from './access.ts'
import { packages } from './providers/index.ts'
import { packageReceipts } from './package-receipts.ts'

const backend = 'nest'
const capability = (provider: string) => 'whole-read-v1:' + provider
type Row = ReturnType<StatementSync['get']>
export type Binding = {
  tenant_id: string
  binding_id: string
  request_id: string
  request_hash: string
  product: string
  mode: string
  owner_team: string
  origin_hash: string
  state: 'ready' | 'blocked' | 'offline'
  rev: number
  backend: string
  connection_id: string
  conn_rev: number
  scope_rev: number
  source_id: string
  receiver_key: string
  proof_ref: string
  initial_source_id: string
  connection_state: string
  route: string
  access_product: string
  guarantee_ref: string | null
  endpoint: string | null
}
function catalog(db: DatabaseSync) {
  return JSON.stringify(
    db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
      )
      .all(),
  )
}
function migration(root: string) {
  const folder = join(root, 'migrations')
  const manifest = parseObject(readFileSync(join(folder, 'manifest.json')))
  shape(manifest, 'version', 'files')
  const names = ['001.sql', '002.sql', '003.sql']
  requireThat(
    manifest.version === 1 && Array.isArray(manifest.files) && manifest.files.length === names.length,
  )
  const digests: string[] = [],
    steps: string[] = []
  for (const [i, name] of names.entries()) {
    const file: unknown = manifest.files[i]
    shape(file, 'name', 'sha256')
    const sql = readFileSync(join(folder, name), 'utf8')
    const sha = hash(sql)
    requireThat(file.name === name && file.sha256 === sha)
    digests.push(sha)
    steps.push(...sql.split(/^-- statement\r?\n/m).filter((s) => s.trim()))
  }
  const digest = hash(...digests)
  const expected = new DatabaseSync(':memory:')
  try {
    for (const statement of steps) expected.exec(statement)
    return { steps, digest, expected: catalog(expected) }
  } finally {
    expected.close()
  }
}
function queries(folder: string) {
  const map = new Map<string, string>()
  const files = [
    'statements.sql',
    'directory.sql',
    'environments.sql',
    'conversations.sql',
    'approvals.sql',
    'node.sql',
    'runtime-jobs.sql',
    'workspace.sql',
  ]
  for (const block of files.flatMap((file) =>
    readFileSync(join(folder, file), 'utf8').split(/^-- name: /m),
  )) {
    if (!block.trim()) continue
    const index = block.indexOf('\n')
    const name = block.slice(0, index).trim()
    requireThat(index > 0 && !map.has(name))
    map.set(name, block.slice(index + 1))
  }
  return map
}

// This store is deliberately separate from the existing workbench installation.
// Only the shared, integrity-checked migration can initialize an empty file.
export class PlatformDatabase {
  readonly #db: DatabaseSync
  readonly #statements = new Map<string, StatementSync>()
  readonly #verifier: string
  readonly #receipts: ReturnType<typeof packageReceipts>
  readonly #release: () => void
  #closed = false
  constructor(root: string, path: string, config: Deployment) {
    requireThat(isAbsolute(path) && isAbsolute(root))
    const { steps, digest, expected } = migration(root)
    const queriesByName = queries(root)
    this.#receipts = packageReceipts(root)
    const file = existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path))
    const lock = file + '.writer'
    this.#verifier = [backend, digest, config.keyHash].join(':')
    mkdirSync(lock, { mode: 0o700 })
    const meta = lstatSync(lock, { bigint: true })
    this.#release = () => {
      const now = lstatSync(lock, { bigint: true })
      if (now.ino === meta.ino && now.dev === meta.dev && now.isDirectory()) rmdirSync(lock)
    }
    let db: DatabaseSync | undefined
    try {
      const fresh = !existsSync(file) || statSync(file).size === 0
      this.#db = db = new DatabaseSync(file)
      db.exec(
        'PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE;',
      )
      if (fresh) for (const statement of steps) db.exec(statement)
      requireThat(catalog(db) === expected && !db.prepare('PRAGMA foreign_key_check').get())
      for (const [name, body] of queriesByName) this.#statements.set(name, db.prepare(body))
      const now = Date.now()
      if (fresh) {
        this.run('install', randomUUID(), this.#verifier, now, now)
        for (const provider of packages()) {
          const label = capability(provider),
            key = hash(label)
          this.run('capabilities', key, key, Buffer.byteLength(label), 'builtin:' + provider, now, now)
          this.run('package', backend, provider, key, this.#receipts.get(provider)!.build, now, now)
        }
      }
      this.verify()
      db.exec('COMMIT')
    } catch (error) {
      try {
        db?.close()
      } finally {
        this.#release()
      }
      throw error
    }
  }
  close() {
    if (this.#closed) return
    this.#closed = true
    try {
      this.#db.close()
    } finally {
      this.#release()
    }
  }
  get(key: string, ...args: SQLInputValue[]): Row {
    return this.statement(key).get(...args)
  }
  all(key: string, ...args: SQLInputValue[]) {
    return this.statement(key).all(...args)
  }
  run(key: string, ...args: SQLInputValue[]) {
    return this.statement(key).run(...args).changes
  }
  private statement(key: string) {
    const stmt = this.#statements.get(key)
    if (!stmt || this.#closed) throw Error('平台存储不可用')
    return stmt
  }
  private verify() {
    const rows = this.all('installation')
    const row = rows[0]
    requireThat(
      rows.length === 1 &&
        row?.format_no === 1 &&
        row.state === 'serving' &&
        row.verifier_ref === this.#verifier,
      'CAPABILITY_UNAVAILABLE',
    )
  }
  // The callback must finish synchronously. Network calls run between transactions.
  transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      this.verify()
      const result = work()
      if (result instanceof Promise) throw Error('跨事务等待')
      this.#db.exec('COMMIT')
      return result
    } catch (err) {
      this.#db.exec('ROLLBACK')
      throw err
    }
  }
  connectionVersion(config: Deployment, source: ActiveSource, bindingId: string, rev: number, now: number) {
    const snapshot = randomUUID(),
      receiver = config.receiver(source)
    this.run(
      'settings',
      source.tenant,
      snapshot,
      hash(receiver),
      Buffer.byteLength(receiver),
      'config:' + source.id,
      now,
      now,
    )
    this.run(
      'connectionVersion',
      source.tenant,
      bindingId,
      rev,
      source.id,
      source.tokenEnv + config.credentialTag(source),
      snapshot,
      hash(receiver),
      source.proof,
      now,
    )
  }
  current(tenant: string) {
    requireThat(!this.get('retiredLibrary', tenant, tenant), 'CAPABILITY_UNAVAILABLE')
    return this.get('current', tenant) as Binding | undefined
  }
  enabled(provider: string) {
    const receipt = this.#receipts.get(provider),
      row = this.get('enabled', backend, provider)
    return (
      !!receipt?.configured &&
      row?.build_hash === receipt.build &&
      row.capabilities === hash(capability(provider))
    )
  }
  authorize(u: Actor) {
    const { tenant, team, actor } = u,
      accountId = hash(tenant, actor)
    requireThat(!this.get('dirStale', tenant, actor, Date.now()), 'FORBIDDEN')
    // A pre-provisioned subject may join once, but this path cannot reactivate a disabled row.
    if (!this.get('authorized', tenant, team, actor, accountId)) {
      const ms = Date.now()
      this.run('tenant', tenant, tenant, tenant, ms, ms)
      this.run('team', tenant, team, team, team, ms, ms)
      this.run('account', accountId, actor, ms, ms)
      this.run('member', tenant, actor, accountId, actor, ms, ms)
      this.run('teamMember', tenant, team, actor, ms, ms)
      this.run('principal', tenant, team, actor, actor, actor, ms, ms)
      requireThat(this.get('authorized', tenant, team, actor, accountId), 'FORBIDDEN')
    }
  }
  audit(
    u: Actor,
    action: string,
    result: 'allowed' | 'failed' | 'denied',
    target: string,
    req: string,
    proof = 'config',
    before: number | null = null,
    after: number | null = null,
  ) {
    this.run(
      'audit',
      u.tenant,
      randomUUID(),
      u.team,
      u.actor,
      req,
      action,
      action.startsWith('job.') ? 'job' : 'knowledge',
      target,
      before,
      after,
      result,
      proof,
      Date.now(),
    )
  }
}
