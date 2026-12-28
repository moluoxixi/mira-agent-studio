import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, globSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { compile } from '../../platform/tools/query-objects.ts'
import { violations } from '../../scripts/check-data-access.ts'

const drafts = {
  params: { tenantId: 'text', spaceId: 'text', author: 'text', take: 'int' },
  select: ['draft_id', 'revision'],
  from: 'm_draft',
  where: ['and', ['=', 'tenant_id', ':tenantId'], ['=', 'space_id', ':spaceId'], ['=', 'author', ':author']],
  order: ['-revision', '-draft_id'],
  limit: ':take',
}
test('AI01 · 编译封闭查询对象，拒绝任意片段、排序、空范围和未绑定的值', () => {
  const query = compile(drafts)
  assert.equal(query.sql.match(/\?/g)?.length, 4)
  assert.deepEqual(query.bindings, ['tenantId', 'spaceId', 'author', 'take'])
  assert.match(query.sql, /ORDER BY revision DESC, draft_id DESC LIMIT \?/)
  for (const change of [
    { where: 'tenant_id = ?' },
    { where: ['raw', 'tenant_id = ?'] },
    { order: ['revision DESC; DELETE FROM m_draft'] },
    { from: 'm_draft JOIN m_other' },
    { select: ['*'] },
    { select: ['draft_id', { sql: '1' }] },
    { select: ['draft_id', ':unbound'] },
    { sql: 'SELECT 1' },
    { where: ['and'] },
    { where: ['in', 'tenant_id'] },
    { limit: -1 },
    { where: ['=', 'author', ':tenantId'] },
    { where: ['or', drafts.where, ['=', 1, 1]] },
  ])
    assert.throws(() => compile({ ...drafts, ...change }))
})

test('T62 · 目录分页回填沿用单条读取的租户、授权对象和策略约束', () => {
  for (const [domain, list, one, key] of [
    ['content', 'index.offers', 'catalog.get', ':itemId'],
    ['release', 'index.deployments', 'grant.get', ':basisId'],
  ]) {
    const path = 'platform/v1/migrations/db03/' + domain + '/queries.json'
    const queries = JSON.parse(readFileSync(path, 'utf8'))
    const page = queries[list]
    const original = queries[one]
    assert.deepEqual(page.from, original.from)
    assert.deepEqual(page.joins, original.joins)
    assert.deepEqual(page.where[1], original.where[1])
    const checks = original.where.slice(2).filter((term: unknown[]) => term[2] !== key)
    const match = page.select.find((column: { as?: string }) => column.as === 'matched')
    assert.deepEqual(match.expr, ['and', ...checks])
    assert.equal(page.limit, 100)
  }
})

test('T62 · 目录回填按租户和游标走索引，能力批读按复合主键定位', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const root = 'platform/v1/migrations/db03/'
  const { files } = JSON.parse(readFileSync(root + 'manifest.json', 'utf8'))
  for (const { name } of files)
    if (!name.endsWith('statements.sql')) db.exec(readFileSync(root + name, 'utf8'))
  for (const [domain, name, index] of [
    ['content', 'index.offers', 'ix_catalog_offer_load'],
    ['release', 'index.deployments', 'ix_deployment_load'],
    ['capabilities', 'capability.batch', 'tenant_id=? AND capability_id=?'],
  ]) {
    const queries = JSON.parse(readFileSync(root + domain + '/queries.json', 'utf8'))
    const query = queries[name]
    assert.equal(query.limit, 100)
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + compile(query, name).sql)
      .all('north', name === 'capability.batch' ? '[]' : 0)
      .map((row) => row.detail)
      .join('\n')
    assert.ok(plan.includes(index), plan)
    assert.doesNotMatch(plan, /TEMP B-TREE/)
  }
})

test('AI01 · 架构检查区分维护适配器和业务路径，业务禁止借用驱动与位置参数', () => {
  const file = 'apps/api-hono/src/modules/access/account.ts'
  for (const source of [
    "import { DatabaseSync as Client } from 'node:sqlite'",
    "import * as driver from 'node:sqlite'",
    "const { all: rows } = db; rows('access.current', tenant)",
    "db.one('access.current', tenant)",
    'db.update("agent.save", args)',
    "const sql = { body: 'SELECT * FROM m_member' }",
    "const store = db; store.prepare('statement')",
    "const order = { raw: 'revision DESC' }",
    "const byKey = store['readBound']; byKey(key, names, args)",
    'const execute = this.db.writeBound.bind(this.db)',
    'const driver = db; driver.prepareStatement(sql)',
    "import { Row } from '../core/database.ts'",
  ])
    assert.ok(violations(file, source).length, source)
  assert.ok(
    violations('apps/api-java/src/main/java/io/mira/platform/Db03Jobs.java', 'import java.sql.Connection;')
      .length,
  )
  const service = 'services/identity/src/lookup.ts'
  for (const code of [
    "import {repositories as make} from '../../shared/src/repository.ts'",
    "export * from '../../shared/src/repository.ts'",
    "const r = await import('../../shared/src/repository.ts')",
    "import type { Statement } from '../../shared/src/repository.ts'",
  ])
    assert.ok(violations(service, code).length, code)
  assert.deepEqual(
    violations(service, "import type { Connection } from '../../shared/src/repository.ts'"),
    [],
  )
  assert.deepEqual(violations(file, "const stop = {unified: 'stop', raw: 'stop'}"), [])
  assert.ok(
    violations(
      'apps/api-java/src/main/java/io/mira/platform/OtherStore.java',
      '// Generated from platform/v1/migrations/db03/\nclass OtherStore { void go(){db.readBound(key);} }',
    ).length,
  )
  assert.deepEqual(violations(file, 'db.access.accessCurrent({tenantId, memberId})'), [])
  assert.deepEqual(violations('tests/platform/db03-core.test.mjs', "seed.exec('SELECT 1')"), [])
  assert.deepEqual(
    violations('apps/api-hono/src/modules/core/database.ts', "import { DatabaseSync } from 'node:sqlite'"),
    [],
  )
})
test('AI01 · 所有仓储和参数化产物都能由受审对象重建，无业务层旁路', () => {
  execFileSync(process.execPath, ['platform/tools/db03-manifest.mjs'])
  execFileSync(process.execPath, ['platform/tools/service-repositories.mjs'])
  const generated = new Set(['apps/api-hono/src/modules/core/repositories.ts'])
  for (const file of globSync('platform/v1/migrations/db03/*/queries.json')) {
    const name = file.split('/').at(-2)!
    generated.add(
      'apps/api-java/src/main/java/io/mira/platform/' + name[0].toUpperCase() + name.slice(1) + 'Store.java',
    )
  }
  for (const file of globSync([
    'services/{gateway,identity,portal}/src/queries.json',
    'services/gateway/src/{onboarding,vault}-queries.json',
    'apps/api/src/{modules/*,infrastructure/storage}/queries.json',
  ])) {
    generated.add(file.replace('queries.json', 'repository.generated.ts'))
  }
  const paths = globSync([
    'apps/{api,api-hono}/src/**/*.ts',
    'apps/api-java/src/main/java/**/*.java',
    'services/*/src/**/*.{ts,mjs}',
  ])
  const failures = paths
    .filter((file) => /\.(?:ts|mjs|java)$/.test(file))
    .flatMap((file) =>
      violations(file, readFileSync(file, 'utf8'), generated).map((reason) => file + ' ' + reason),
    )
  assert.deepEqual(failures, [])
})
