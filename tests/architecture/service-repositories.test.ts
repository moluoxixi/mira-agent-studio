import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { compileService } from '../../platform/tools/query-objects.ts'
import { repositoryCallers } from '../../platform/tools/service-callers.ts'
import { portalQueries } from '../../services/portal/src/repository.generated.ts'
import { installPortal, openPortal } from '../../services/portal/src/schema.ts'
import { vaultQueries } from '../../services/gateway/src/vault-repository.generated.ts'
import { installVault } from '../../services/gateway/src/vault-schema.ts'
import { storageQueries } from '../../apps/api/src/infrastructure/storage/repository.generated.ts'
import { installKnowledge, installStore } from '../../apps/api/src/infrastructure/storage/schema.ts'
import { billingQueries } from '../../apps/api/src/modules/billing/repository.generated.ts'
import { knowledgeQueries } from '../../apps/api/src/modules/knowledge/repository.generated.ts'

test('AI07 · 仓储清单按方法来源识别调用和方法引用，排除同名字段、对象展开与其他调用', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-repository-callers-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    join(dir, 'repository.generated.ts'),
    'export const repo = { receipt: () => ({receipt: 1}), record: () => 1 }',
  )
  writeFileSync(
    join(dir, 'use.ts'),
    [
      "import {repo as q} from './repository.generated.ts'",
      'const receipt = q.receipt()',
      'const id = receipt.receipt',
      'const result = { ...receipt }',
      'const record = q.record',
      'const other = { record: () => id }',
      'other.record()',
      '// q.record()',
    ].join('\n'),
  )
  const callers = repositoryCallers(dir, ['use.ts'])
  assert.deepEqual(callers.get('repository.generated.ts:receipt'), ['use.ts:2'])
  assert.deepEqual(callers.get('repository.generated.ts:record'), ['use.ts:5'])
})

test('AI07 · 独立服务与保留模块从各自空库复现全部仓储，禁止在门户引用其他库或自定义语句', () => {
  const report = execFileSync(process.execPath, ['platform/tools/service-repositories.mjs', '--inventory'], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  const operations: { owner: string; domain: string; method: string; callers: string[] }[] =
    JSON.parse(report)
  for (const name of ['portal', 'identity', 'gateway', 'vault', 'onboarding', 'api'])
    assert.ok(operations.some((op) => op.owner === name || op.domain === name))
  assert.deepEqual(
    operations.filter((op) => !op.callers.length).map((op) => op.domain + '.' + op.method),
    [],
  )
  const tables = new Set(['requests'])
  const query = {
    mode: 'all',
    params: { tenant: 'text' },
    select: ['id'],
    from: 'requests',
    where: ['=', 'tenant', ':tenant'],
  }
  const built = compileService(query, 'portal', tables)
  assert.deepEqual(built.bindings, ['tenant'])
  for (const change of [
    { from: 'orders' },
    { from: 'main.requests' },
    { joins: [{ from: 'people', on: ['=', 'actor', 'people.id'] }] },
    { where: ['and', query.where, ['exists', { select: ['id'], from: 'pending' }]] },
    { sql: 'SELECT id FROM requests' },
    { where: ['raw', 'tenant = ?'] },
    { order: ['created desc'] },
  ])
    assert.throws(() => compileService({ ...query, ...change }, 'portal', tables))
  assert.throws(() => compileService(query, 'other', tables))
})

test('AI07 · 门户重开按租户、应用、经办人取同时间最新 30 条，有序索引与受限投影', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-portal-reopen-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'requests.sqlite')
  const scope = { tenant: 'one', app: 'app', actor: 'person' }
  const input = { ...scope, tool: 'order', args: '{}', digest: 'sample', created: 100 }
  const first = openPortal(path)
  try {
    installPortal(first)
    const repository = portalQueries(first)
    for (let i = 0; i < 40; i++) repository.addRequests({ ...input, id: String(i).padStart(2, '0') })
    for (const field of ['tenant', 'app', 'actor']) {
      repository.addRequests({ ...input, [field]: 'other', id: 'outside' + field, created: 101 })
    }
    assert.throws(() =>
      repository.addRequests({ ...input, id: 'invalid', created: Number.MAX_SAFE_INTEGER + 1 }),
    )
    const extended = { ...input, id: 'unexpected', secret: 'sample' }
    assert.throws(() => repository.addRequests(extended))
  } finally {
    first.close()
  }
  const db = openPortal(path)
  try {
    installPortal(db)
    const repository = portalQueries(db)
    const rows = repository.listRequestsByTenantAppActor(scope)
    assert.deepEqual(
      rows.map((r) => r.id),
      Array.from({ length: 30 }, (_, i) => String(39 - i)),
    )
    assert.deepEqual(Object.keys(rows[0]), ['id', 'tool', 'args', 'digest'])
    assert.deepEqual(repository.listRequestsByTenantAppActor({ ...scope, actor: '' }), [])
    const operations = JSON.parse(readFileSync('services/portal/src/queries.json', 'utf8'))
    const page = compileService(operations.listRequestsByTenantAppActor, 'portal', new Set(['requests']))
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + page.sql)
      .all(...page.bindings.map((key) => scope[key as keyof typeof scope]))
    assert.ok(plan.some((row) => String(row.detail).includes('requests_history')))
    assert.ok(plan.every((row) => !String(row.detail).includes('TEMP B-TREE')))
  } finally {
    db.close()
  }
})

test('AI07 · 独立保管库只在有效期内领一次，调用方回滚后仍可原号重试', () => {
  const db = new DatabaseSync(':memory:')
  try {
    installVault(db)
    const repository = vaultQueries(db)
    const entry = { id: 'id', expiry: 200, material: new Uint8Array([1, 2, 3]) }
    assert.equal(repository.addPending(entry).changes, 1)
    assert.equal(repository.removePendingById({ id: entry.id, expiry: 200 }), undefined)
    const claim = { id: entry.id, expiry: 199 }
    db.exec('BEGIN IMMEDIATE')
    assert.deepEqual(repository.removePendingById(claim)?.material, entry.material)
    assert.equal(repository.removePendingById(claim), undefined)
    db.exec('ROLLBACK')
    assert.deepEqual(repository.removePendingById(claim)?.material, entry.material)
    assert.equal(repository.removePendingById(claim), undefined)
    assert.equal(repository.removePendingByIdForFlush({ id: entry.id }).changes, 0)
  } finally {
    db.close()
  }
})

test('AI07 · 预算、可空上限、全文检索段号按领域类型解码，空授权集合不扩大可见范围', () => {
  const db = new DatabaseSync(':memory:')
  try {
    installStore(db)
    installKnowledge(db)
    const storage = storageQueries(db)
    const billing = billingQueries(db)
    const id = 'team'
    storage.saveSpaces({ id, body: JSON.stringify({ budget: 25 }) })
    const row = billing.getSpacesById({ id })
    assert.equal(row?.budget, 25)
    assert.equal(row?.ceiling, null)
    storage.saveSpaces({ id, body: JSON.stringify({ budget: '25' }) })
    assert.throws(() => billing.getSpacesById({ id }))
    const index = knowledgeQueries(db)
    const source = { team: id, service: 'library' }
    const doc = { ...source, doc: 'document', label: 'label', part: 1, body: 'example', terms: 'example' }
    index.addPassagesForModify(doc)
    index.addPassagesForModify({ ...doc, team: 'other', part: 2 })
    const query = { ...source, query: 'example' }
    assert.equal(index.listPassagesByTeamServiceDoc({ ...query, permitted: '[]' }).length, 0)
    const hits = index.listPassagesByTeamServiceDoc({ ...query, permitted: JSON.stringify([doc.doc]) })
    assert.deepEqual(
      hits.map((hit) => hit.part),
      [1],
    )
    assert.ok(Number.isFinite(hits[0].score))
  } finally {
    db.close()
  }
})
