import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { absolute, type ControlConfig } from './config.ts'
import { Failure, asObject, id, ids, list, parseObject, sha256, shape, string } from './input.ts'
import type { CoreStore } from './store.generated.ts'

export type Plan = { statements: Map<string, string>; scripts: Map<string, string> }

function check(condition: unknown): asserts condition {
  if (!condition) throw Failure.unavailable()
}

function checkCapabilities(root: string, domains: Set<string>, enabled: ReadonlySet<string>) {
  const graph = parseObject(readFileSync(join(root, 'capabilities.json')))
  shape(graph, ...domains)
  const pending = new Map<string, string[]>()
  for (const name of domains) {
    const rule = asObject(graph[name])
    const kind = Object.hasOwn(rule, 'anyOf') ? 'anyOf' : 'allOf'
    shape(rule, kind)
    const parents = ids(rule, kind, domains.size)
    check((name === 'access') === (parents.length === 0))
    check(parents.every((parent) => domains.has(parent)))
    if (kind === 'anyOf') {
      check(parents.length >= 2 && (!enabled.has(name) || parents.some((parent) => enabled.has(parent))))
    } else if (enabled.has(name)) check(parents.every((parent) => enabled.has(parent)))
    pending.set(name, parents)
  }
  while (pending.size) {
    const before = pending.size
    for (const [name, parents] of pending)
      if (parents.every((parent) => !pending.has(parent))) pending.delete(name)
    check(pending.size < before)
  }
}

export function loadPlan(config: ControlConfig): Plan {
  const root = join(absolute(config.environment.MIRA_PLATFORM_ROOT ?? process.cwd()), 'spec/control')
  const manifest = parseObject(readFileSync(join(root, 'manifest.json')))
  shape(manifest, 'version', 'files')
  check(manifest.version === 'DB03')
  const scripts = new Map<string, string>()
  const statements = new Map<string, string>()
  const completed = new Set<string>()
  const domains = new Set<string>()
  const revisions = new Map<string, number>()
  for (const item of list(manifest, 'files', 100000)) {
    const entry = asObject(item)
    shape(entry, 'name', 'sha256')
    const path = string(entry, 'name')
    check(/^domains\/[a-z][a-z0-9_-]*\/(?:[0-9]{3}|statements)\.sql$/.test(path))
    // The installation ledger identifies migrations independently of the distribution directory.
    const name = path.slice('domains/'.length)
    const [domain, file] = name.split('/')
    if (domain !== 'core') domains.add(domain)
    if (!config.capabilities.has(domain)) continue
    const bytes = readFileSync(join(root, path))
    const checksum = sha256(bytes)
    check(checksum === entry.sha256 && !completed.has(domain))
    const sql = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (file === 'statements.sql') {
      check(revisions.has(domain))
      completed.add(domain)
      for (const block of sql.split(/^-- name: /gm).filter((text) => text.trim())) {
        const boundary = block.indexOf('\n')
        const key = block.slice(0, boundary).trim()
        const statement = block.slice(boundary + 1)
        check(boundary > 0 && key && !statements.has(key) && statement.trim())
        statements.set(key, statement)
      }
    } else {
      const next = (revisions.get(domain) ?? 0) + 1
      check(file === String(next).padStart(3, '0') + '.sql' && sql.trim())
      scripts.set(name + '@' + checksum, sql)
      revisions.set(domain, next)
    }
  }
  checkCapabilities(root, domains, config.capabilities)
  check(completed.size === config.capabilities.size && scripts.keys().next().value?.startsWith('core/'))
  return { statements, scripts }
}

export function initialize(db: DatabaseSync) {
  // Keep parent index pages hot during the full foreign-key check on catalog reopen.
  db.exec(
    'PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA cache_size=-32768',
  )
}

function schema(db: DatabaseSync) {
  return JSON.stringify(
    db
      .prepare(
        "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name",
      )
      .all(),
  )
}
export function install(
  db: DatabaseSync,
  plan: Plan,
  config: ControlConfig,
  fresh: boolean,
  core: CoreStore,
) {
  const model = new DatabaseSync(':memory:')
  try {
    initialize(model)
    db.exec('BEGIN IMMEDIATE')
    const previous = new Set<string>()
    let epoch = 0
    if (!fresh) {
      const current = core.installation()
      check(
        current?.backend === 'hono' &&
          current.verifier_ref === config.verifier &&
          current.installation_id === config.installationId &&
          current.state === 'serving' &&
          current.format_no === 3 &&
          current.dialect === 'sqlite' &&
          typeof current.baseline === 'string',
      )
      epoch = Number(current.writer_epoch)
      for (const key of current.baseline.split('\n')) {
        const sql = plan.scripts.get(key)
        check(sql && !previous.has(key))
        previous.add(key)
        model.exec(sql)
      }
      check([...plan.scripts.keys()].filter((k) => previous.has(k)).join('\n') === current.baseline)
      check(schema(db) === schema(model))
    }
    for (const [key, sql] of plan.scripts)
      if (!previous.has(key)) {
        db.exec(sql)
        model.exec(sql)
      }
    check(schema(db) === schema(model))
    for (const sql of plan.statements.values()) db.prepare(sql)
    check(!db.prepare('PRAGMA foreign_key_check').get())
    check(
      !db
        .prepare(
          `SELECT 1 FROM sqlite_schema t JOIN pragma_foreign_key_list(t.name) f
      WHERE t.type='table' AND NOT EXISTS (SELECT 1 FROM sqlite_schema p WHERE p.type='table' AND p.name=f."table")
      LIMIT 1`,
        )
        .get(),
    )
    const baseline = [...plan.scripts.keys()].join('\n')
    const capabilities = [...config.capabilities].sort().join(',')
    const { installationId, verifier: verifierRef } = config
    if (fresh)
      check(
        core.coreInstallHono({
          installationId,
          verifierRef,
          capabilities,
          baseline,
          installedMs: Date.now(),
        }) === 1,
      )
    else check(core.coreReopen({ baseline, capabilities, installationId, writerEpoch: epoch }) === 1)
    for (const tenant of config.tenants) core.coreTenant({ tenantId: id(tenant, 'tenant') })
    db.exec('COMMIT')
    return epoch + 1
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  } finally {
    model.close()
  }
}
