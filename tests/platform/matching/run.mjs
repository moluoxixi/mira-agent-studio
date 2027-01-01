import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { arch, cpus, platform, totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildManifest, hash } from '../../../tools/build/fingerprint.ts'
import { testEnvironment } from '../../../tools/verify/test-suites.ts'
import { seed, sizes, fingerprint } from './corpus.mjs'
import { allocate, freeze, inventory, json, jsonLines } from './evidence.mjs'
import { independentCatalog } from './fixture.mjs'
import { quality } from './grade.mjs'
import { counts, collector, pressure, revocation, catchUp } from './pressure.mjs'
import { snapshot } from './ranking.mjs'

const sides = ['java', 'hono']
const runner = fileURLToPath(import.meta.url)

function pin() {
  const manifest = (dir) => fingerprint(buildManifest(dir))
  const processors = cpus()
  return {
    cpu: processors[0]?.model,
    logicalCores: processors.length,
    memoryBytes: totalmem(),
    platform: platform(),
    arch: arch(),
    node: process.version,
    migration: hash('spec/control/manifest.json'),
    capabilities: hash('spec/control/capabilities.json'),
    java: hash('apps/api-java/target/mira-api-java.jar'),
    hono: manifest('apps/api-hono/dist'),
    skills: manifest('packages/skills/dist'),
    contracts: manifest('packages/contracts/dist'),
    server: manifest('packages/server/dist'),
    testJvm: ['-XX:ActiveProcessorCount=2', '-XX:TieredStopAtLevel=1'],
    evaluation: manifest('tests/platform/matching'),
    loader: hash('tests/platform/db03-fixture.mjs'),
    child: hash('tests/platform/fixture.mjs'),
  }
}

async function measure(backend, size, directory) {
  assert.ok(sides.includes(backend) && sizes.includes(size))
  assert.equal(process.env.MIRA_TEST_DB03_BACKEND, backend)
  assert.ok(process.env.MIRA_TEST_DB03_RUN)
  const cleanup = []
  const t = { after: (action) => cleanup.unshift(action) }
  const evidence = (name) => jsonLines(directory, name)
  try {
    const metrics = collector()
    const fixture = await independentCatalog(t, size, backend, { partition: seed, onMetric: metrics.record })
    const installed = await catchUp(fixture, 'initial')
    const projection = snapshot(fixture)
    const visible = {}
    for (const actor of ['admin', 'reader']) {
      const allowed = projection.series.filter(
        (row) => row.kind === 'skill' || row.row.readers.includes(actor),
      )
      visible[actor] = {
        count: allowed.length,
        bindable: allowed.filter((row) => row.kind !== 'service').length,
        kinds: Object.fromEntries(
          ['service', 'tool', 'skill'].map((kind) => [
            kind,
            allowed.filter((row) => row.kind === kind).length,
          ]),
        ),
      }
    }
    const index = {
      backend,
      size,
      visible,
      installed,
      sourceLoadMs: fixture.loadMs,
      reopenMs: fixture.openMs,
      generation: projection.generation,
      vocabulary: projection.vocabulary,
      content: projection.sourceDigest,
      inSpace: projection.documents,
    }
    json(directory, 'installation.json', index)
    const measured = await quality(t, fixture, projection, evidence)
    json(directory, 'quality.json', measured)
    const before = counts(fixture.f)
    assert.equal(before.catalogE8, installed.catalogE8, '同一索引重复计费')
    const latency = await pressure(fixture, metrics, evidence)
    json(directory, 'latency.json', latency)
    const removal = await revocation(fixture)
    json(directory, 'revocation.json', removal)
    const safe =
      Object.values(measured.safe).every((number) => number === 0) &&
      latency.results.every((row) => row.unauthorized === 0)
    const complete =
      latency.malformed === 0 &&
      latency.results.every(
        (row) => row.samples === 1000 && row.localMs.n === row.samples && row.failures === 0,
      )
    const qualityMet = Object.values(measured.scores.constrained).every((group) => group.targetMet)
    const latencyMet = latency.results.every((row) => row.targetMet !== false)
    json(directory, 'summary.json', {
      backend,
      size,
      safe,
      complete,
      qualityMet,
      latencyMet,
      index,
      removal,
      outcomes: Object.fromEntries(
        Object.entries(measured.scores).map(([key, groups]) => [
          key,
          Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.stats])),
        ]),
      ),
      alerts: measured.safe,
      simulatedE8: measured.simulatedE8,
      measuredIndexE8: latency.after.catalogE8,
      suggestionsMs: Object.fromEntries(
        Object.entries(measured.scores.constrained).map(([key, group]) => [key, group.suggestionMs]),
      ),
      trialMs: Object.fromEntries(
        Object.entries(measured.scores.constrained).map(([key, group]) => [key, group.trialMs]),
      ),
      incrementalE8: latency.incrementalE8,
      providerInvoice: null,
      pressure: latency.results,
    })
  } finally {
    const failures = []
    for (const close of cleanup) {
      try {
        await close()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, '隔离安装清理失败')
  }
}

function run() {
  assert.equal(process.argv.length, 2)
  const baseline = pin()
  const output = allocate()
  const contract = freeze(output, baseline)
  console.log('独立评测目录', output)
  const results = []
  for (const size of sizes)
    for (const backend of sides) {
      assert.deepEqual(pin(), baseline, '评测产物发生变化')
      const folder = join(output, backend + '-' + size)
      mkdirSync(folder, { mode: 0o700 })
      console.log('开始独立安装', backend, size)
      const result = spawnSync(
        process.execPath,
        ['--conditions=mira-built', runner, backend, String(size), folder],
        {
          env: {
            ...testEnvironment(),
            MIRA_TEST_DB03_RUN: randomUUID(),
            MIRA_TEST_DB03_GROUP: 'matching-evaluation',
            MIRA_TEST_DB03_BACKEND: backend,
          },
          stdio: 'inherit',
        },
      )
      if (result.error) throw result.error
      assert.equal(result.status, 0, '独立安装评测未完成 ' + backend + ' ' + size)
      const row = JSON.parse(readFileSync(join(folder, 'summary.json'), 'utf8'))
      const peer = results.find((item) => item.size === size)
      if (peer) {
        assert.equal(peer.index.content, row.index.content)
        assert.equal(peer.index.generation, row.index.generation)
        assert.deepEqual(peer.index.visible, row.index.visible)
      }
      results.push(row)
    }
  assert.deepEqual(pin(), baseline, '评测产物发生变化')
  const files = inventory(output)
  const machine = results.every((r) => r.safe && r.complete && r.qualityMet && r.latencyMet)
  const report = { machine, manual: 'pending', contract, files, results }
  json(output, 'report.json', report)
  const folder = 'docs/tasks/evidence/matching'
  mkdirSync(folder, { recursive: true })
  json(folder, 'summary-' + fingerprint(report).slice(0, 12) + '.json', report)
  console.log('原始记录与摘要', output, '人工盲审待完成')
  assert.ok(machine, '自动评测存在未通过项，见报告原始分项')
}

if (process.argv.length === 5) {
  await measure(process.argv[2], Number(process.argv[3]), process.argv[4])
} else run()
