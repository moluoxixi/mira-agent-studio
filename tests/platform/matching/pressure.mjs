import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { isCapabilityPage } from '@mira/contracts/capabilities'
import { distribution } from './grade.mjs'
import { hex, questions, seed } from './corpus.mjs'
import { toolRef, visible } from './fixture.mjs'

const endpoint = '/api/v1/capabilities/search'
const review = '/api/v1/capabilities/reviewDescription'
export const pressurePlan = {
  clients: [1, 10, 30],
  runs: [1, 2, 3],
  states: ['cold', 'warm', 'updating'],
  samples: 1000,
  updates: 1000,
  warmup: 100,
}

export function collector() {
  const samples = new Map()
  let malformed = 0
  return {
    record(value) {
      if (
        !value ||
        typeof value.requestHash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(value.requestHash) ||
        value.lookupMs > value.elapsedMs ||
        ![value.elapsedMs, value.lookupMs, value.queries, value.visible].every(
          (v) => Number.isFinite(v) && v >= 0,
        )
      ) {
        malformed++
        return
      }
      samples.set(value.requestHash, value)
    },
    sample(id) {
      return samples.get(hex(id))
    },
    clear() {
      samples.clear()
    },
    errors() {
      return malformed
    },
  }
}

export function counts(f) {
  return f.sql((db) => ({
    ...db
      .prepare(
        "SELECT COUNT(*) AS jobs, COALESCE(SUM(cost_e8),0) AS catalogE8 FROM m_catalog_work WHERE tenant_id='north'",
      )
      .get(),
    ...db.prepare("SELECT COUNT(*) AS documents FROM m_catalog_document WHERE tenant_id='north'").get(),
    ...db.prepare("SELECT COUNT(*) AS vectors FROM m_catalog_vector WHERE tenant_id='north'").get(),
    ...db
      .prepare(
        "SELECT COALESCE(SUM(head),0) AS head, COALESCE(SUM(sequence),0) AS done FROM m_catalog_stream WHERE tenant_id='north'",
      )
      .get(),
  }))
}

export async function catchUp(fixture, phase) {
  const { f } = fixture
  const started = performance.now()
  const maxPages = Math.ceil(fixture.records.size / 50) + 20
  for (let n = 0; n < maxPages; n++) {
    const input = { requestId: 'sync-' + phase + '-' + n, purpose: 'browse', query: 'fixturewatermark' }
    // Installation has a separate clock. A long indexing page is recorded in
    // full here. User-facing requests retain their 15-second failure boundary.
    const response = await fetch(f.base + endpoint, {
      method: 'POST',
      headers: f.headers(),
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(120000),
    })
    assert.equal(response.status, 200, '目录准备失败')
    const page = await response.json()
    assert.ok(isCapabilityPage(page, input))
    if (page.coverage === 'complete') {
      const after = counts(f)
      assert.equal(after.head, after.done)
      return { ...after, elapsedMs: performance.now() - started, pages: n + 1 }
    }
    if (n % 100 === 99) console.log(phase, '索引推进', n + 1)
  }
  throw Error('索引水位未追平')
}

async function update(fixture, n) {
  const started = performance.now()
  const skill = fixture.families[n].skills[0]
  const ref = { kind: 'skill', id: skill.id, version: 1 }
  const input = { ref, reason: '按来源核对本地库存口径', sourceRevision: 1 }
  const pending = await fixture.f.ok(review, {
    ...input,
    action: 'propose',
    title: skill.title + ' · 本期',
    requestId: 'propose-' + n,
    expectedRevision: 0,
  })
  const accepted = await fixture.f.ok(
    review,
    {
      ...input,
      action: 'approve',
      requestId: 'approve-' + n,
      expectedRevision: pending.revision,
    },
    'reader',
  )
  assert.equal(accepted.state, 'approved')
  return performance.now() - started
}

async function query(fixture, task, requestId) {
  const payload = { requestId, query: task.query, purpose: 'match', pageSize: 10 }
  const start = performance.now()
  const result = { requestId, task: task.id, actor: task.actor, wallMs: 0, status: 0 }
  try {
    const { status, body } = await fixture.f.call(endpoint, payload, task.actor)
    result.status = status
    if (status !== 200) result.error = 'http-' + status
    else if (!isCapabilityPage(body, payload)) result.error = 'invalid-contract'
    else {
      result.coverage = body.coverage
      result.total = body.total
      result.items = body.items.map((item) => {
        const source = fixture.records.get(item.capabilityId)
        if (
          !source ||
          source.row.space !== 'sales' ||
          source.version !== item.ref.version ||
          (source.kind !== 'skill' && !visible(source.row, task.actor, 'sales'))
        ) {
          result.error = 'unauthorized'
          return 'withheld'
        }
        return source.id
      })
    }
  } catch (error) {
    result.error = error.name === 'TimeoutError' ? 'timeout' : 'transport'
  }
  result.wallMs = performance.now() - start
  return result
}

async function batch(fixture, metrics, tasks, plan, onUpdate) {
  const { state, clients, run, samples } = plan
  const { f } = fixture
  const label = [state, clients, run].join('-')
  let startupMs = null
  if (state === 'cold') {
    await f.stop()
    const start = performance.now()
    await f.start()
    startupMs = performance.now() - start
  }
  let position = 0
  const records = []
  const updates = []
  const worker = async () => {
    for (;;) {
      const n = position++
      if (n >= samples) return
      const task = tasks[(n * 73 + run * 173) % tasks.length].task
      const result = await query(fixture, task, label + '-' + n)
      records.push(result)
      if (state === 'updating' && n % 9 === 0) {
        const timing = await onUpdate()
        if (timing != null) updates.push(timing)
      }
    }
  }
  metrics.clear()
  const start = performance.now()
  await Promise.all(Array.from({ length: clients }, worker))
  const elapsedMs = performance.now() - start
  // Standard output and HTTP use separate pipes. Wait outside the timed
  // interval for a late metric, without discarding a request that had none.
  const until = performance.now() + 1000
  while (performance.now() < until && records.some((item) => !item.error && !metrics.sample(item.requestId)))
    await delay(10)
  for (const item of records) {
    const sample = metrics.sample(item.requestId)
    item.localMs = sample ? Math.max(0, sample.elapsedMs - sample.lookupMs) : null
    item.lookupMs = sample?.lookupMs ?? null
    item.statements = sample?.queries ?? null
    item.visible = sample?.visible ?? null
  }
  assert.equal(records.length, samples)
  const successes = records.filter((entry) => !entry.error).length
  const local = distribution(records.map((entry) => entry.localMs))
  return {
    records,
    summary: {
      ...plan,
      elapsedMs,
      startupMs,
      throughput: (successes * 1000) / elapsedMs,
      successes,
      timeouts: records.filter((entry) => entry.error === 'timeout').length,
      failures: records.length - successes,
      unauthorized: records.filter((entry) => entry.error === 'unauthorized').length,
      incomplete: records.filter((entry) => entry.coverage !== 'complete').length,
      localMs: local,
      wallMs: distribution(records.map((entry) => entry.wallMs)),
      gatewayMs: distribution(records.map((entry) => entry.lookupMs)),
      visible: distribution(records.map((entry) => entry.visible)),
      statements: distribution(records.map((entry) => entry.statements)),
      updates: distribution(updates),
      modelTokens: null,
      modelCall: false,
      targetMet:
        state === 'warm' && clients === 10 && fixture.records.size === 100000
          ? local.n === samples && successes === samples && local.p95 <= 500 && local.p99 <= 1000
          : null,
    },
  }
}

export async function pressure(fixture, metrics, evidence) {
  const tasks = questions(seed)
  const { clients, states, runs, samples, warmup, updates } = pressurePlan
  const results = []
  const output = evidence('pressure.jsonl')
  const before = counts(fixture.f)
  let changed = 0
  const next = () => (changed < updates ? update(fixture, changed++) : null)
  try {
    for (const state of states)
      for (const count of clients)
        for (const run of runs) {
          if (state === 'warm') {
            for (let n = 0; n < warmup; n++) {
              const row = await query(fixture, tasks[n].task, ['prime', count, run, n].join('-'))
              output.write({ state: 'prime', clients: count, run, ...row })
            }
          }
          const batchPlan = { state, clients: count, run, samples }
          const result = await batch(fixture, metrics, tasks, batchPlan, next)
          for (const record of result.records) output.write({ ...batchPlan, ...record })
          results.push(result.summary)
          console.log(state, count, run, '完成', result.summary.successes, '/', samples)
        }
  } finally {
    output.close()
  }
  assert.equal(results.length, 27)
  assert.equal(changed, 1000)
  const after = await catchUp(fixture, 'updated')
  return {
    results,
    malformed: metrics.errors(),
    changed,
    incrementalE8: after.catalogE8 - before.catalogE8,
    after,
  }
}

export async function revocation(fixture) {
  const { f } = fixture
  const row = fixture.families[0]
  const ref = toolRef(row)
  const path = '/api/v1/capabilities/describe'
  const { capabilityId } = await f.ok(path, ref)
  const exists = () =>
    f.sql(
      (db) =>
        db
          .prepare('SELECT COUNT(*) AS n FROM m_catalog_document WHERE tenant_id=? AND capability_id=?')
          .get('north', capabilityId).n,
    )
  assert.ok(exists())
  const start = performance.now()
  fixture.retire(row)
  await f.reject(404, 'NOT_VISIBLE', path, ref)
  const deniedMs = performance.now() - start
  await catchUp(fixture, 'revoke')
  assert.equal(exists(), 0)
  const cleanupMs = performance.now() - start
  await f.start()
  await f.reject(404, 'NOT_VISIBLE', path, ref)
  assert.equal(exists(), 0)
  return { deniedMs, cleanupMs, retained: 0 }
}
