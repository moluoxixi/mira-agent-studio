import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { discover, platformSuites, suiteNames, testArgs, testEnvironment } from '../../scripts/test-suites.ts'

test('所有套件递归发现，单次命令不重复执行，普通回归不拉起模型、容器或浏览器', () => {
  const files = discover()
  for (const key of suiteNames) {
    const list = files(key)
    assert.ok(list.length, key)
    assert.equal(new Set(list).size, list.length, key)
    assert.ok(
      list.every((file) => !/(^|\/)(node_modules|dist|helpers|mocks|fixtures)\//.test(file)),
      key,
    )
  }
  const regular = files('test')
  for (const key of [
    'web',
    'api',
    'hono',
    'executor',
    'domain',
    'runner',
    'contracts',
    'contract',
    'architecture',
    'loopback',
  ]) {
    assert.ok(
      files(key).every((file) => regular.includes(file)),
      key,
    )
  }
  for (const key of ['local', 'isolated', 'stack']) {
    assert.ok(
      files(key).every((file) => !regular.includes(file)),
      key,
    )
  }
  assert.deepEqual(
    files('isolated').filter((file) => files('local').includes(file)),
    files('local'),
  )
  assert.deepEqual(
    files('integration').filter((file) => regular.includes(file)),
    files('loopback'),
  )
  assert.deepEqual(
    files('integration').filter((file) => files('isolated').includes(file)),
    files('process'),
  )
  assert.throws(() => files('full'), /未注册/)
  assert.throws(() => testArgs([]), /没有可执行/)
})

test('空套件、未归属用例和重复辅助目录不能悄悄变成成功', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mira-discovery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (file: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  const deep = 'apps/web/src/modules/workbench/tasks/components/Timeline/more/child.test.ts'
  put(deep)
  put('packages/contracts/src/events.test.ts')
  put('tests/architecture/discovery.test.ts')
  for (const dir of [
    'dist',
    'helpers',
    'fixtures',
    'node_modules',
    'mocks',
    'coverage',
    'reports',
    '.generated',
  ])
    put('apps/web/src/' + dir + '/child.test.ts')
  const files = discover(root)
  assert.deepEqual(files('web'), [deep])
  assert.throws(() => files('api'), /为空/)
  assert.throws(() => files('test'), /为空/)
  assert.throws(() => files('missing'), /未注册/)
  put('tests/stray/deep/new.integration.ts')
  assert.throws(() => discover(root), /未归入任何套件/)
})
test('本地测试与完整验收隔离部署环境', () => {
  const env = testEnvironment()
  for (const name of [
    'MIRA_DATA_DIR',
    'MIRA_PG_HOST',
    'MIRA_DIST',
    'MIRA_MODEL_FILE',
    'PGUSER',
    'VITE_ORIGIN',
    'OPENAI_API_KEY',
    'NODE_OPTIONS',
  ])
    assert.equal(env[name], undefined)
  assert.equal(env.NODE_DISABLE_COMPILE_CACHE, '1')
})

test('DB03 对照仅选同一批固定样本，协议和离线归档独立执行', () => {
  const { groups, independent } = platformSuites('platform')
  const auth = platformSuites('authorization')
  const names = groups.map((group) => group.group)
  for (const name of ['evidence', 'operations', 'storage', 'reference-node', 'aliyun-sandbox'])
    assert.ok(independent.includes('tests/platform/' + name + '.test.mjs'))
  assert.ok(independent.includes('tests/platform-ui/library.test.mjs'))
  assert.equal(new Set(independent).size, independent.length)
  assert.ok(independent.every((path) => !path.includes('/db03-')))
  assert.equal(new Set(names).size, names.length)
  assert.ok(groups.every((item) => item.minimum > 0))
  for (const item of auth.groups)
    assert.deepEqual(
      item,
      groups.find((group) => group.group === item.group),
    )
  for (const required of [
    'identity',
    'enterprise',
    'enterprise-read',
    'acceptance',
    'staff',
    'sponsor',
    'recipients',
  ])
    assert.ok(auth.groups.some((item) => item.group === required))
  assert.ok(names.includes('workbench'))
  assert.ok(names.includes('runtime'))
})
