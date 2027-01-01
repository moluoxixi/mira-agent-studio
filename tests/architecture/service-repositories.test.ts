import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compileService } from '../../tools/database/query-objects.ts'
import { repositoryCallers } from '../../tools/database/service-callers.ts'
import { installPortal, openPortal } from '../../apps/portal/src/schema.ts'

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

test('AI07 · 独立服务从各自空库复现全部仓储，禁止在门户引用其他库或自定义语句', () => {
  const report = execFileSync(process.execPath, ['tools/database/service-repositories.mjs', '--inventory'], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  const operations: { owner: string; domain: string; method: string; callers: string[] }[] =
    JSON.parse(report)
  for (const name of ['portal', 'identity', 'gateway', 'vault', 'onboarding'])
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

test('AI07 · 门户历史查询命中有序索引，不创建临时排序表', () => {
  const scope = { tenant: 'one', app: 'app', actor: 'person' }
  const db = openPortal(':memory:')
  try {
    installPortal(db)
    const operations = JSON.parse(readFileSync('apps/portal/src/queries.json', 'utf8'))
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
