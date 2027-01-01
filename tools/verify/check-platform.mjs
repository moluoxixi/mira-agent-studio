import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { buildManifest, hash, serverManifest, sourceDigest } from '../build/fingerprint.ts'
import { platformSuites, testArgs, testEnvironment } from './test-suites.ts'
import { readSuite, compareInstallations } from './platform-evidence.mjs'

const scope = process.argv[2]
assert.ok(process.argv.length === 3 && ['platform', 'authorization'].includes(scope))
const { groups, independent } = platformSuites(scope)
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function inputs() {
  const web = buildManifest('apps/web/dist'),
    servers = serverManifest()
  assert.ok(
    web['index.html'] && servers['apps/api-hono/dist/bootstrap/main.js'],
    '请先完成工作台与 Hono 构建',
  )
  return {
    source: sourceDigest(),
    web: digest(web),
    db03: hash('spec/control/manifest.json'),
    capabilities: hash('spec/control/capabilities.json'),
    java: hash('apps/api-java/target/mira-api-java.jar'),
    built: digest(servers),
    gateway: digest(buildManifest('apps/gateway/src')),
    inventory: digest([buildManifest('../mira-inventory/src'), hash('../mira-inventory/package-lock.json')]),
    suites: digest({
      groups: groups.map(({ group, path, minimum }) => [group, hash(path), minimum]),
      independent: scope === 'platform' ? independent.map((path) => [path, hash(path)]) : [],
    }),
  }
}
function check(files, extra = {}) {
  const result = spawnSync(process.execPath, ['--test-timeout=360000', ...testArgs(files)], {
    env: { ...testEnvironment(), ...extra },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    console.error(result.stdout.replace(/^# DB03-PROFILE .*$/gm, ''), result.stderr)
    throw Error('回归未通过 ' + files.join(' '))
  }
  return result.stdout
}

const pin = inputs(),
  baseline = digest(pin)
console.log('DB03 ' + scope + ' 验收基线', JSON.stringify(pin))
if (scope === 'platform') {
  const standalone = check(independent)
  assert.match(standalone, /^# tests [1-9]\d*$/m)
  for (const key of ['skipped', 'cancelled', 'todo'])
    assert.match(standalone, new RegExp('^# ' + key + ' 0$', 'm'))
  console.log('独立协议、归档与安装回归', standalone.slice(standalone.lastIndexOf('\n1..')).trim())
}
const sides = []
for (const backend of ['java', 'hono']) {
  const run = randomUUID()
  const side = { backend, run, baseline, groups: [] }
  for (const { group, path, minimum } of groups) {
    console.log(backend + ' · ' + group + ' 开始')
    const raw = check([path], {
      MIRA_TEST_DB03_BACKEND: backend,
      MIRA_TEST_DB03_RUN: run,
      MIRA_TEST_DB03_GROUP: group,
    })
    const record = readSuite(raw, { group, backend, run, minimum })
    side.groups.push(record)
    console.log(
      backend +
        ' · ' +
        group +
        ' 通过 ' +
        record.cases.length +
        ' 项，启动 ' +
        record.boots.length +
        ' 次，样本摘要 ' +
        digest(record.cases),
    )
  }
  assert.deepEqual(inputs(), pin, '验收期间代码、构建或基线改变，请重跑')
  sides.push(side)
}
const verified = compareInstallations(
  sides,
  groups.map((item) => item.group),
  baseline,
)
console.log(
  'DB03-EVIDENCE ' +
    JSON.stringify({
      scope,
      pin,
      runs: Object.fromEntries(sides.map((side) => [side.backend, side.run])),
      passed: verified.map((record, index) => ({ path: groups[index].path, ...record })),
    }),
)
const count = sides[0].groups.reduce((sum, item) => sum + item.cases.length, 0)
console.log(
  'DB03 ' + scope + ' 本机独立对照通过 ' + groups.length + ' 组，每端 ' + count + ' 项。真实现场未计入。',
)
