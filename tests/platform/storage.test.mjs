import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync, cpSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { root, startup } from './fixture.mjs'

const read = (file) => readFileSync(join(root, file), 'utf8')
const digest = (data) => createHash('sha256').update(data).digest('hex')

// Compare actual DDL, not just names or the two implementations' agreement with one another.
test('PF07 | DB01 归档链每个迁移片段、索引、触发器与获批表定义一致，按清单顺序交付', () => {
  const design = read('docs/设计/评审稿/修订定义/控制库-SQLite.md')
  const plan = read('docs/设计/评审稿/DB01-分阶段实施清单.md')
  const names = [...plan.matchAll(/<a id="plan-m_(\w+)"/g)].map((match) => match[1])
  assert.equal(names.length, 194)
  assert.equal(new Set(names).size, 194)
  const sections = new Map(
    [...design.matchAll(/-- 域 \d+ · m_(\w+)\n([\s\S]*?)(?=\n-- 域 |\nCOMMIT;)/g)].map((block) => [
      block[1],
      block[2],
    ]),
  )
  const manifest = JSON.parse(read('platform/v1/migrations/manifest.json'))
  const migrated = new Set()
  const normalize = (s) =>
    s
      .replace(/^-- statement\n/gm, '')
      .replace(/\n+/g, '\n')
      .trim()
  for (const { name, sha256 } of manifest.files) {
    const sql = read('platform/v1/migrations/' + name)
    assert.equal(digest(sql), sha256)
    const included = [...sql.matchAll(/^CREATE TABLE m_(\w+) \(/gm)].map((match) => match[1])
    assert.deepEqual(
      included,
      names.filter((k) => included.includes(k)),
    )
    assert.equal(normalize(sql), normalize(included.map((k) => sections.get(k)).join('\n')))
    for (const name of included) {
      assert.ok(!migrated.has(name))
      migrated.add(name)
    }
  }
  for (const name of migrated)
    for (const [, parent] of sections.get(name).matchAll(/REFERENCES m_(\w+)/g))
      assert.ok(migrated.has(parent), name + ' 缺少 ' + parent)
  // Keep installation at the smallest closure of the named business statements.
  // The inspection tool must report an absent capability instead of creating unused tables for it.
  const required = new Set()
  for (const file of readdirSync(join(root, 'platform/v1')).filter((name) => name.endsWith('.sql'))) {
    const sql = read('platform/v1/' + file).replace(/^--.*$/gm, '')
    for (const [, table] of sql.matchAll(/\bm_(\w+)\b/g)) required.add(table)
  }
  for (const name of required) {
    const definition = sections.get(name)
    assert.ok(definition, '未登记 ' + name)
    for (const [, parent] of definition.matchAll(/REFERENCES m_(\w+)/g)) required.add(parent)
  }
  assert.deepEqual(migrated, required)
  assert.equal(migrated.size, 73)
  assert.deepEqual(
    [names.slice(0, 83), names.slice(83, 166), names.slice(166)].map(
      (group) => group.filter((k) => migrated.has(k)).length,
    ),
    [40, 33, 0],
  )
})

test('DB03 | 三批现行责任、独立网关与退役编号逐项守恒', () => {
  const [active, retired] = read('docs/设计/评审稿/分阶段实施清单.md').split('## 退役追溯')
  const rows = (section) => [
    ...section.matchAll(/^\| (?:<a id="plan-\w+"><\/a>)*<a id="plan-(\w+)"><\/a>(\d{3}) \|.*$/gm),
  ]
  const batches = active
    .split(/^## 第 [123] 批/gm)
    .slice(1)
    .map(rows)
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [74, 83, 28],
  )
  const live = batches.flat()
  const removed = rows(retired)
  assert.equal(removed.length, 19)
  const all = [...live, ...removed]
  assert.equal(new Set(all.map((row) => row[1])).size, 204)
  assert.deepEqual(
    all.map((row) => Number(row[2])).sort((a, b) => a - b),
    Array.from({ length: 204 }, (_, i) => i + 1),
  )
  assert.deepEqual(
    removed.map((row) => Number(row[2])),
    [2, 4, 7, 8, 9, 10, 11, 15, 16, 17, 18, 19, 20, 21, 69, 78, 79, 81, 155],
  )
  for (const row of live) assert.doesNotMatch(row[0], /m_migration_(?:batch|map)\b/)
  assert.deepEqual(
    live
      .filter((row) => row[0].includes('网关 ·'))
      .map((row) => Number(row[2]))
      .sort((a, b) => a - b),
    [52, 53, 54, 56, 70, 84, 160, 161, 162, 200, 201, 202, 203, 204],
  )
})

test('PF07 DB03 | neither implementation can adopt the other installation or its live writer', async (t) => {
  const { db03Fixture } = await import('./db03-fixture.mjs')
  const f = await db03Fixture(t)
  f.save()
  const jar = join(f.dir, 'mira-api-java.jar')
  if (process.env.MIRA_TEST_JAVA_JAR && !existsSync(jar)) cpSync(process.env.MIRA_TEST_JAVA_JAR, jar)
  const refuse = async (backend, env) => {
    const other = startup(backend, env, f.dir)
    try {
      await assert.rejects(other.ready, /MIRA_PLATFORM_START_FAILED/)
    } finally {
      await other.close()
    }
  }
  for (const backend of ['java', 'hono']) {
    const foreign = backend === 'java' ? 'hono' : 'java'
    const database = join(f.dir, backend + '.sqlite')
    const env = { ...f.env, MIRA_PLATFORM_DB: database }
    const service = startup(backend, env, f.dir)
    try {
      const base = await service.ready
      await refuse(foreign, env)
      assert.deepEqual(await (await fetch(base + '/api/v1/profile')).json(), {
        backend,
        schemaVersion: 'DB03',
      })
    } finally {
      await service.close()
    }
    const files = [database, database + '.witness']
    const fingerprints = () => files.map((file) => digest(readFileSync(file)))
    const original = fingerprints()
    await refuse(foreign, env)
    assert.deepEqual(fingerprints(), original)
    const reopened = startup(backend, env, f.dir)
    try {
      await reopened.ready
    } finally {
      await reopened.close()
    }
  }
})
