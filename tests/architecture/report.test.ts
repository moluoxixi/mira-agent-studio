import test from 'node:test'
import assert from 'node:assert/strict'
import { buildManifest, matchesBuild, sourceDigest } from '../../tools/build/fingerprint.ts'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discover } from '../../tools/verify/test-suites.ts'
import { renderReport, type Report } from '../../tools/verify/report.ts'

test('验收摘要绑定 Java、独立服务与 DB03 迁移，排除测试产生的报告和临时库', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mira-inputs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of [
    'apps/api-java/target',
    'apps/api-java/.mvn',
    'packages',
    'docs/examples',
    'tools/database',
    'tools/deploy',
    'tests',
    'apps/gateway/src',
    'spec/control/domains/core',
  ])
    mkdirSync(join(root, dir), { recursive: true })
  const put = (file: string) => writeFileSync(join(root, file), 'sample')
  for (const file of [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.base.json',
    'tsconfig.build.json',
    '启动 Mira.command',
    '验收完整方案.command',
  ])
    put(file)
  let before = sourceDigest(root)
  put('apps/api-java/target/report.txt')
  put('spec/control/temporary.sqlite')
  assert.equal(sourceDigest(root), before)
  for (const file of [
    'apps/api-java/Main.java',
    'apps/api-java/pom.xml',
    'apps/api-java/.mvn/jvm.config',
    'apps/gateway/src/main.ts',
    'docs/examples/sample.csv',
    'tools/deploy/Dockerfile',
    'spec/control/domains/core/001.sql',
    'spec/control/manifest.json',
    'spec/control/capabilities.json',
    'tools/database/db03-backup.mjs',
  ]) {
    put(file)
    const changed = sourceDigest(root)
    assert.notEqual(changed, before, file)
    before = changed
  }
})

const sample = (): Report => ({
  scope: 'stack',
  started: '2026-12-01T01:00:00Z',
  finished: '2026-12-01T01:01:03Z',
  node: 'v24',
  platform: 'fixture',
  version: '0.0.0',
  sourceSha256: '0',
  imagesSha256: '1',
  lockSha256: '2',
  isolation: { image: '3', revision: '4' },
  total: 1,
  passed: 1,
  stages: [
    {
      name: '流程',
      suite: 'stack',
      files: discover()('stack'),
      tests: 1,
      pass: 1,
      fail: 0,
      skipped: 0,
      cancelled: 0,
      todo: 0,
      ms: 50000,
      cases: ['测试 </li><script>unsafe()</script> & <返回>'],
      evidence: [],
    },
  ],
})

test('离线验收报告按实际运行数据呈现，检查名称作为纯文本展示', () => {
  const data = sample()
  const html = renderReport(data)
  for (const literal of [
    '1 / 1 项通过',
    '验收中断与资源回收',
    '1 分 3 秒',
    '&lt;script&gt;',
    '&amp; &lt;返回&gt;',
  ])
    assert.ok(html.includes(literal), literal)
  assert.doesNotMatch(html, /<script|https?:\/\//i)
  assert.equal(renderReport(data), html)
})

test('跳过、失败、取消、计数不符、缺失证据时不能生成通过报告', () => {
  for (const key of ['fail', 'skipped', 'todo', 'cancelled'] as const) {
    const data = sample()
    data.stages[0][key] = 1
    assert.throws(() => renderReport(data))
  }
  const data = sample()
  assert.throws(() => renderReport({ ...data, total: 2 }))
  assert.throws(() => renderReport({ ...data, scope: 'all' }))
  data.stages[0].cases = []
  assert.throws(() => renderReport(data))
  const inconsistent = sample()
  inconsistent.stages[0].evidence.push({
    test: 'remote-takeover',
    nodes: 2,
    modelCalls: 1,
    ack: [1, 2],
    recovered: true,
  })
  assert.throws(() => renderReport(inconsistent), /验收证据/)
  const incomplete = sample()
  incomplete.scope = 'isolated'
  incomplete.stages[0].suite = 'isolated'
  incomplete.stages[0].files = discover()('isolated')
  assert.throws(() => renderReport(incomplete), /缺少或重复验收证据/)
  incomplete.stages[0].evidence.push({
    test: 'remote-takeover',
    nodes: 2,
    modelCalls: 1,
    ack: [1, 2],
    recovered: false,
  })
  assert.throws(() => renderReport(incomplete), /验收证据不完整/)
  assert.throws(() => renderReport({ ...sample(), scope: 'full' }))
})

test('验收核对入口和所有页面资源，保留旧标签页仍使用的历史资源', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-build-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'assets'))
  const file = join(dir, 'assets', 'bundle.js')
  writeFileSync(join(dir, 'index.html'), 'html')
  writeFileSync(file, 'original')
  const uiFiles = buildManifest(dir)
  assert.deepEqual(Object.keys(uiFiles), ['assets/bundle.js', 'index.html'])
  const data = { ...sample(), uiSha256: uiFiles['index.html'], uiFiles }
  assert.match(renderReport(data), /assets\/bundle\.js/)
  assert.throws(() => renderReport({ ...data, uiSha256: 'wrong' }), /清单/)
  assert.throws(() => renderReport({ ...data, uiFiles: undefined }), /清单/)
  writeFileSync(join(dir, 'assets', 'older.js'), 'history')
  assert.ok(matchesBuild(uiFiles, buildManifest(dir)))
  writeFileSync(file, 'changed')
  assert.ok(!matchesBuild(uiFiles, buildManifest(dir)))
  rmSync(file)
  assert.ok(!matchesBuild(uiFiles, buildManifest(dir)))
})

test('缺少并发隔离与两个预热模式的回收证据时拒绝通过', () => {
  const report = sample()
  report.scope = 'isolated'
  report.stages[0].suite = 'isolated'
  report.stages[0].files = discover()('isolated')
  assert.throws(() => renderReport(report), /缺少或重复验收证据/)
})

test('错套件、漏文件、重复匹配和工具文件假通过均不能出具报告', () => {
  for (const changes of [
    { suite: 'test' },
    { files: [] },
    { files: ['tests/stack/cancel.integration.ts', 'tests/stack/cancel.integration.ts'] },
    { cases: ['tests/stack/cancel.integration.ts'] },
  ]) {
    const data = sample()
    Object.assign(data.stages[0], changes)
    assert.throws(() => renderReport(data), /发现文件/)
  }
})
test('构建清单包含执行节点和 Hono，拒绝遗漏入口、越界文件和误编译的测试', () => {
  const data = sample()
  const built = (data.serverFiles = Object.fromEntries(
    [
      'apps/api-hono/dist/bootstrap/main.js',
      'apps/executor/dist/main.js',
      'apps/api-hono/dist/modules/jobs/jobs.js',
      'apps/gateway/dist/main.js',
      'apps/identity/dist/main.js',
      'apps/portal/dist/main.js',
      'apps/stock-mcp/dist/main.js',
      'packages/contracts/dist/jobs/platform.js',
      'packages/server/dist/authority.js',
      'packages/skills/dist/manifest.js',
    ].map((file) => [file, 'a'.repeat(64)]),
  ))
  assert.match(renderReport(data), /jobs\.js/)
  for (const path of [
    'apps/api-hono/dist/../main.js',
    'apps/api-hono/dist/file.test.js',
    'apps/api-hono/dist/http/app.test.js',
    'apps/api-hono/dist/file.integration.js',
    'apps/api-hono/dist/file.e2e.js',
  ]) {
    built[path] = 'b'.repeat(64)
    assert.throws(() => renderReport(data), /构建清单/)
    delete built[path]
  }
  for (const entry of Object.keys(built).filter(
    (file) => file.endsWith('/main.js') || file.startsWith('packages/'),
  )) {
    const digest = built[entry]
    delete built[entry]
    assert.throws(() => renderReport(data), /构建清单/)
    built[entry] = digest
  }
})
