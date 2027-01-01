import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, globSync } from 'node:fs'
import { moduleFor } from '../../tools/database/db03-domains.ts'
import { DatabaseSync } from 'node:sqlite'
import { compile } from '../../tools/database/query-objects.ts'
import { violations } from '../../tools/verify/check-data-access.ts'

test('DB03 每项能力仅安装声明的前置项即可解析全部外键和命名语句', () => {
  const root = 'spec/control/'
  type Rule = { allOf: string[] } | { anyOf: string[] }
  const graph: Record<string, Rule> = JSON.parse(readFileSync(root + 'capabilities.json', 'utf8'))
  const { files }: { files: { name: string }[] } = JSON.parse(readFileSync(root + 'manifest.json', 'utf8'))
  assert.deepEqual(
    new Set(files.map(({ name }) => name.split('/')[1])),
    new Set(['core', ...Object.keys(graph)]),
  )
  for (const name of Object.keys(graph)) {
    const selected = new Set([name])
    for (const domain of selected) {
      const rule = graph[domain]
      for (const parent of 'allOf' in rule ? rule.allOf : [rule.anyOf[0]]) selected.add(parent)
    }
    selected.add('core')
    const db = new DatabaseSync(':memory:')
    try {
      const statements = []
      for (const file of files) {
        if (!selected.has(file.name.split('/')[1])) continue
        const sql = readFileSync(root + file.name, 'utf8')
        if (file.name.endsWith('/statements.sql')) statements.push(...sql.split(/^-- name: .*$/gm))
        else db.exec(sql)
      }
      for (const sql of statements) if (sql.trim()) db.prepare(sql)
      const missing = db
        .prepare(
          `SELECT f."table" FROM sqlite_schema t, pragma_foreign_key_list(t.name) f
        WHERE t.type='table' AND NOT EXISTS (SELECT 1 FROM sqlite_schema p WHERE p.name=f."table")`,
        )
        .all()
      assert.deepEqual(missing, [], name)
    } finally {
      db.close()
    }
  }
})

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
    const path = 'spec/control/domains/' + domain + '/queries.json'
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
  const root = 'spec/control/'
  const { files } = JSON.parse(readFileSync(root + 'manifest.json', 'utf8'))
  for (const { name } of files)
    if (!name.endsWith('statements.sql')) db.exec(readFileSync(root + name, 'utf8'))
  for (const [domain, name, index] of [
    ['content', 'index.offers', 'ix_catalog_offer_load'],
    ['release', 'index.deployments', 'ix_deployment_load'],
    ['capabilities', 'capability.batch', 'tenant_id=? AND capability_id=?'],
  ]) {
    const queries = JSON.parse(readFileSync(root + 'domains/' + domain + '/queries.json', 'utf8'))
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
    'db.readBound(name, types, values, fields)',
    'db.writeBound(name, types, values)',
    'const { listBound: rows } = this.db',
    "import { JobsStore as Access } from '../jobs/store.generated.ts'",
    "export { BudgetStore } from '../budget/store.generated.js'",
    "const read = await import('../content/store.generated.ts')",
    "type Foreign = import('../jobs/store.generated.ts').JobsStore",
    "export { ModelStore as Models } from '@mira/api-hono/modules/model/store.generated.ts'",
    "const make = require('../jobs/store.generated.js?x')",
    'const driver = db; driver.prepareStatement(sql)',
    "import { Row } from '../core/database.ts'",
  ])
    assert.ok(violations(file, source).length, source)
  assert.ok(
    violations('apps/api-java/src/main/java/io/mira/platform/jobs/Jobs.java', 'import java.sql.Connection;')
      .length,
  )
  const service = 'apps/identity/src/lookup.ts'
  for (const code of [
    "import {repositories as make} from '@mira/server/repository'",
    "export * from '@mira/server/repository'",
    "const r = await import('@mira/server/repository')",
    "import type { Statement } from '@mira/server/repository'",
    "import { repositories } from '../../../packages/server/src/repository.ts'",
    "const factory = require('@mira/server/repository')",
    "export { repositories as make } from '@mira/server/repository'",
    "const load = () => import('../../../packages/server/src/repository.js')",
  ])
    assert.ok(violations(service, code).length, code)
  assert.deepEqual(violations(service, "import type { Connection } from '@mira/server/repository'"), [])
  assert.deepEqual(violations(file, "const stop = {unified: 'stop', raw: 'stop'}"), [])
  assert.ok(
    violations(
      'apps/api-java/src/main/java/io/mira/platform/OtherStore.java',
      '// Generated from spec/control/domains/\nclass OtherStore { void go(){db.readBound(key);} }',
    ).length,
  )
  assert.deepEqual(violations(file, "import { AccessStore } from './store.generated.ts'"), [])
  assert.deepEqual(violations(file, 'this.accessStore.accessCurrent({tenantId, memberId})'), [])
  assert.ok(
    violations(file.replace('account.ts', 'public.ts'), "export { AccessStore } from './store.generated.ts'")
      .length,
  )
  assert.deepEqual(violations('tests/platform/db03-core.test.mjs', "seed.exec('SELECT 1')"), [])
  assert.deepEqual(
    violations('apps/api-hono/src/modules/core/database.ts', "import { DatabaseSync } from 'node:sqlite'"),
    [],
  )
})
test('AI01 · 所有仓储和参数化产物都能由受审对象重建，无业务层旁路', () => {
  execFileSync(process.execPath, ['tools/database/db03-manifest.mjs'])
  execFileSync(process.execPath, ['tools/database/service-repositories.mjs'])
  const java = 'apps/api-java/src/main/java/io/mira/platform/'
  const hono = 'apps/api-hono/src/modules/'
  const generated = new Set<string>()
  for (const file of globSync('spec/control/domains/*/queries.json')) {
    const name = file.split('/')[3]
    const owner = moduleFor(name)
    generated.add(java + owner + '/' + name[0].toUpperCase() + name.slice(1) + 'Store.java')
    generated.add(hono + owner + '/store.generated.ts')
  }
  assert.deepEqual(new Set(globSync([java + '**/*Store.java', hono + '**/store.generated.ts'])), generated)
  for (const file of globSync(hono + '**/store.generated.ts')) {
    const code = readFileSync(file, 'utf8')
    assert.doesNotMatch(code, /\bDatabase\b/, file)
    assert.match(code, /constructor\(db: BoundStatements\)/, file)
  }
  for (const file of [java + 'core/Database.java', hono + 'core/database.ts'])
    assert.doesNotMatch(
      readFileSync(file, 'utf8'),
      /extends Repositories|\b\w+Store\s+\w+\s*[;=]|:\s*\w+Store\b/,
    )
  for (const file of globSync([
    'apps/{gateway,identity,portal}/src/queries.json',
    'apps/gateway/src/{onboarding,vault}-queries.json',
  ])) {
    generated.add(file.replace('queries.json', 'repository.generated.ts'))
  }
  const paths = globSync([
    'apps/api-hono/src/**/*.ts',
    'apps/api-java/src/main/java/**/*.java',
    'apps/{gateway,identity,portal,stock-mcp}/src/**/*.{ts,mjs}',
    'packages/server/src/**/*.{ts,mjs}',
  ])
  const failures = paths
    .filter((file) => /\.(?:ts|mjs|java)$/.test(file))
    .flatMap((file) =>
      violations(file, readFileSync(file, 'utf8'), generated).map((reason) => file + ' ' + reason),
    )
  assert.deepEqual(failures, [])
})
