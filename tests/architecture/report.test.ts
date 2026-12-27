import test from 'node:test'
import assert from 'node:assert/strict'
import { buildManifest, matchesBuild, sourceDigest } from '../../scripts/fingerprint.ts'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discover } from '../../scripts/test-suites.ts'
import { renderReport, type Report } from '../../scripts/report.ts'

test('验收摘要绑定 Java、独立服务与 DB03 迁移，排除测试产生的报告和临时库', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mira-inputs-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of [
    'apps/api-java/target',
    'apps/api-java/.mvn',
    'packages',
    'deploy',
    'examples',
    'scripts',
    'tests',
    'services',
    'platform/v1',
    'platform/tools',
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
  put('platform/v1/temporary.sqlite')
  assert.equal(sourceDigest(root), before)
  for (const file of [
    'apps/api-java/Main.java',
    'apps/api-java/pom.xml',
    'apps/api-java/.mvn/jvm.config',
    'services/gateway.ts',
    'platform/v1/001.sql',
    'platform/tools/backup.mjs',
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
      evidence: [{ test: 'remote-takeover', nodes: 2, modelCalls: 1, ack: [1, 2], recovered: true }],
    },
  ],
})

test('离线验收报告按实际运行数据呈现，检查名称作为纯文本展示', () => {
  const data = sample()
  const html = renderReport(data)
  for (const literal of [
    '1 / 1 项通过',
    '独立节点故障接管',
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
  const row = inconsistent.stages[0].evidence[0]
  assert.ok(row.test === 'remote-takeover')
  row.recovered = false
  assert.throws(() => renderReport(inconsistent), /验收证据/)
  const incomplete = sample()
  incomplete.stages[0].cases = ['ARCH-05 至 09']
  incomplete.stages[0].evidence = []
  assert.throws(() => renderReport(incomplete), /缺少或重复验收证据/)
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

test('数字员工验收证据必须来自两个不同的已回收 DSH 工作区', () => {
  const report = sample()
  const workers = ['work-a', 'work-b'].map((workspace) => ({
    workspace,
    release: 'released',
    tokens: 20,
    dsh: true,
    policy: true,
  }))
  report.stages[0].evidence.push({ test: 'employee', matched: '4628', closed: true, workers })
  assert.match(renderReport(report), /数字员工与协作 Agent/)
  workers[0].dsh = false
  assert.throws(() => renderReport(report), /验收证据/)
  workers[0].dsh = true
  workers[1].workspace = workers[0].workspace
  assert.throws(() => renderReport(report), /验收证据/)
})

test('更换执行程序的验收需保留引擎一致、互不相同的两次工作区回收记录和唯一回执', () => {
  const report = sample()
  const workers = ['first', 'second'].map((workspace, i) => ({
    workspace,
    rounds: 2 - i,
    release: 'released',
    provider: 'opensandbox',
    engine: 'codex',
    tokens: 12,
  }))
  const record = {
    test: 'purchase-codex-3' as const,
    engine: 'codex' as const,
    model: 'local',
    turns: 3,
    receipts: 1,
    workers,
    active: 0,
    answer: '3194 牛奶 乳品',
  }
  report.stages[0].evidence.push(record)
  assert.match(renderReport(report), /采购核对 · Codex/)
  for (const changed of [
    { engine: 'dsh' },
    { provider: 'docker' },
    { workspace: 'first' },
    { release: 'cleanup-pending' },
    { rounds: 2 },
  ]) {
    const old = workers[1]
    workers[1] = { ...old, ...changed }
    assert.throws(() => renderReport(report), /验收证据/)
    workers[1] = old
  }
  record.receipts = 2
  assert.throws(() => renderReport(report), /验收证据/)
  record.receipts = 1
  const dockerWorkers = workers.map((w) => ({ ...w, provider: 'docker' }))
  report.stages[0].evidence.push({ ...record, test: 'purchase-codex-6', workers: dockerWorkers })
  assert.throws(() => renderReport(report), /验收证据/)
  for (const w of dockerWorkers) w.workspace = 'docker-' + w.workspace
  assert.match(renderReport(report), /采购核对 · Codex · Docker 直连/)
})

test('错套件、漏文件、重复匹配和工具文件假通过均不能出具报告', () => {
  for (const changes of [
    { suite: 'test' },
    { files: [] },
    { files: ['tests/stack/recovery.integration.ts', 'tests/stack/recovery.integration.ts'] },
    { cases: ['tests/stack/recovery.integration.ts'] },
  ]) {
    const data = sample()
    Object.assign(data.stages[0], changes)
    assert.throws(() => renderReport(data), /发现文件/)
  }
})
test('构建清单包含业务库和 Hono，拒绝遗漏入口、越界文件和误编译的测试', () => {
  const data = sample()
  const built = (data.serverFiles = Object.fromEntries(
    [
      'apps/api/dist/infrastructure/storage/store.js',
      'apps/api-hono/dist/bootstrap/main.js',
      'apps/executor/dist/main.js',
      'apps/api/dist/modules/jobs/jobs.js',
      'packages/contracts/dist/jobs/events.js',
      'packages/runner/dist/ports.js',
      'packages/domain/dist/types.js',
    ].map((file) => [file, 'a'.repeat(64)]),
  ))
  assert.match(renderReport(data), /jobs\.js/)
  for (const path of [
    'apps/api/dist/../main.js',
    'apps/api/dist/file.test.js',
    'apps/api-hono/dist/http/app.test.js',
    'apps/api/dist/file.integration.js',
    'apps/api/dist/file.e2e.js',
  ]) {
    built[path] = 'b'.repeat(64)
    assert.throws(() => renderReport(data), /构建清单/)
    delete built[path]
  }
  for (const entry of [
    'apps/api/dist/infrastructure/storage/store.js',
    'apps/api-hono/dist/bootstrap/main.js',
  ]) {
    const digest = built[entry]
    delete built[entry]
    assert.throws(() => renderReport(data), /构建清单/)
    built[entry] = digest
  }
})
