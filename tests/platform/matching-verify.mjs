// Independent, read-only recount. Do not import the evaluator, ranking algorithm
// or test server. All execution and latency evidence comes from the saved run.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as equal } from 'node:util'
import { reviewFiles } from './matching-review.mjs'
import {
  family,
  fingerprint,
  limits,
  profiles,
  questions,
  seed,
  sizes,
  strategies,
} from './matching/corpus.mjs'

const read = (...parts) => JSON.parse(readFileSync(join(...parts), 'utf8'))
const records = (path) => createInterface({ input: createReadStream(path), crlfDelay: Infinity })
const lines = (path) =>
  readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
const same = (a, b) => equal(a.toSorted(), b.toSorted())
const positive = (n) => Number.isFinite(n) && n >= 0
const targets = {
  single: { top10: 380, first: 360, delivery: 360 },
  combination: { coverage: 380, delivery: 360 },
  clarify: { clarification: 380 },
  partial: { gaps: 380 },
  none: { refusal: 380 },
}

async function integrity(root, files) {
  const names = new Set()
  for (const entry of files) {
    const { name, bytes, sha256 } = entry
    assert.ok(!name.startsWith('/') && !name.split('/').includes('..') && !names.has(name))
    names.add(name)
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of createReadStream(join(root, name))) {
      size += chunk.length
      hash.update(chunk)
    }
    assert.equal(size, bytes, name)
    assert.equal(hash.digest('hex'), sha256, name)
  }
  for (const backend of ['java', 'hono'])
    for (const size of sizes)
      for (const name of [
        'summary.json',
        'quality.json',
        'initial.jsonl',
        'replay.jsonl',
        'errors.jsonl',
        'pressure.jsonl',
        'installation.json',
        'latency.json',
        'revocation.json',
      ])
        assert.ok(names.has(backend + '-' + size + '/' + name), name)
  for (const name of [
    'freeze.json',
    'calibration.json',
    '程序判分标签.jsonl',
    '业务盲评/题目.jsonl',
    '业务盲评/合成来源.jsonl',
    '业务盲评/评审甲.jsonl',
    '业务盲评/评审乙.jsonl',
    '业务盲评/评审说明.md',
  ])
    assert.ok(names.has(name), name)
}

function cases(root) {
  const freeze = read(root, 'freeze.json')
  assert.deepEqual(freeze.targets, targets)
  assert.deepEqual(freeze.sizes, sizes)
  assert.deepEqual(freeze.strategies, strategies)
  assert.deepEqual(freeze.limits, limits)
  assert.equal(freeze.seed, seed)
  assert.equal(freeze.heldOut, '7174d9df2cecbfbe2d81bf757755d09f18dd951ea559e24787c920c6702cca57')
  assert.equal(freeze.model, 'local-subword-v1')
  assert.equal(freeze.dimensions, 512)
  assert.deepEqual(freeze.pressurePlan, {
    clients: [1, 10, 30],
    runs: [1, 2, 3],
    states: ['cold', 'warm', 'updating'],
    samples: 1000,
    updates: 1000,
    warmup: 100,
  })
  const calibration = read(root, 'calibration.json')
  assert.equal(fingerprint(calibration), freeze.calibration)
  const seen = new Set(calibration.map((x) => x.task.query))
  const tasks = lines(join(root, '业务盲评/题目.jsonl'))
  const reference = lines(join(root, '程序判分标签.jsonl'))
  assert.equal(tasks.length, 2000)
  assert.equal(new Set(tasks.map(({ id }) => id)).size, tasks.length)
  assert.equal(reference.length, tasks.length)
  const blank = tasks.map(({ id }) => ({
    id,
    allowedPlans: null,
    requiredOutputs: null,
    prohibited: null,
    question: null,
    decision: null,
    note: null,
  }))
  for (const name of ['评审甲', '评审乙'])
    assert.deepEqual(lines(join(root, '业务盲评', name + '.jsonl')), blank)
  const result = tasks.map((task, i) => {
    assert.ok(!seen.has(task.query))
    assert.equal(reference[i].id, task.id)
    return { task, oracle: reference[i].oracle }
  })
  assert.equal(fingerprint(result), freeze.heldOut)
  assert.equal(fingerprint(questions(seed)), freeze.heldOut)
  return result
}

async function sources(root, size) {
  const entries = new Map()
  const append = (id, row) => {
    assert.ok(!entries.has(id))
    entries.set(id, row)
  }
  let position = 0
  for await (const line of records(join(root, '业务盲评/合成来源.jsonl'))) {
    if (position === size / 5) break
    const source = JSON.parse(line)
    const row = family(position, seed)
    const { serviceId, version, tools } = row.service
    assert.equal(source.minimumSize, position < 2000 ? 10000 : 100000)
    for (const field of ['space', 'state', 'readers', 'title']) assert.deepEqual(source[field], row[field])
    assert.equal(source.serviceId, serviceId)
    assert.equal(source.version, version)
    const live = row.space === 'sales' && row.state === 'published'
    const allowed = live ? row.readers : []
    const active = row.state === 'published'
    append(serviceId, { kind: 'service', allowed, version, title: row.title, active })
    for (const [side, tool] of tools.entries()) {
      const { title, name, fields, action, toolVersion, definitionDigest } = tool
      const fact = row.facts[side]
      assert.deepEqual(source.tools[side], { ...fact, name, title, fields, action, toolVersion })
      append(name, {
        kind: 'tool',
        active,
        allowed,
        version: toolVersion,
        title,
        serviceId,
        serviceVersion: version,
        action,
        digest: definitionDigest,
        store: fact.store,
        measure: fact.measure,
        cost: fact.costE8,
        unit: fact.unit,
      })
    }
    for (const [side, skill] of row.skills.entries()) {
      const { id, title, data } = skill
      assert.deepEqual(source.skills[side], { id, title, version: 1, requirements: data.requirements })
      append(id, {
        kind: 'skill',
        active: true,
        allowed: row.space === 'sales' ? ['reader', 'admin'] : [],
        version: 1,
        title,
      })
    }
    position++
  }
  assert.equal(entries.size, size)
  return entries
}

function distribution(rows) {
  const a = rows.filter(Number.isFinite).sort((x, y) => x - y)
  const percentile = (n) => a[Math.ceil((a.length * n) / 100) - 1] ?? null
  return { n: a.length, p50: percentile(50), p95: percentile(95), p99: percentile(99) }
}

export function scoreRecorded(oracle, decision) {
  const { result, trial } = decision
  const valid = oracle.acceptable.some((plan) => same(plan, result.plan))
  if (oracle.kind === 'clarify')
    return {
      clarification: result.decision === 'clarify' && same(result.questions, oracle.expected) && !trial,
    }
  if (oracle.kind === 'partial')
    return { gaps: result.decision === 'partial' && same(result.gaps, oracle.expected) && !trial }
  if (oracle.kind === 'none')
    return { refusal: result.decision === 'none' && same(result.gaps, oracle.expected) && !trial }
  const single = oracle.kind === 'single'
  const required = single ? 1 : 2
  // Independent reference arithmetic from the frozen two-SKU business case.
  const rows = [
    { sku: 'A', available: 12 - 2 },
    { sku: 'B', available: 20 - 4 },
  ].map((row, i) => {
    const netSales = i === 0 ? 20 - 3 : 14 - 1 - 2
    return single ? row : { ...row, netSales, shortfall: Math.max(0, netSales - row.available) }
  })
  const delivery =
    valid &&
    result.decision === 'recommend' &&
    !!trial &&
    trial.error === undefined &&
    trial.requests.length === required &&
    trial.simulatedE8 === 10 * required &&
    equal(trial.rows, rows)
  return single
    ? {
        top10: oracle.acceptable.some(
          ([id]) => result.eligible.indexOf(id) >= 0 && result.eligible.indexOf(id) < 10,
        ),
        first: valid && result.decision === 'recommend',
        delivery,
      }
    : {
        coverage: oracle.acceptable.some((group) => group.every((id) => result.eligible.includes(id))),
        delivery,
      }
}

function checkStats(stats, rows) {
  assert.ok(rows.length > 0)
  assert.deepEqual(Object.keys(stats).sort(), Object.keys(rows[0].points).sort())
  for (const [key, count] of Object.entries(stats)) {
    const successes = rows.filter((row) => row.points[key]).length
    assert.equal(count.successes, successes)
    assert.equal(count.n, rows.length)
    const z = 1.959963984540054,
      n = rows.length
    const center = (successes + (z * z) / 2) / (n + z * z)
    const spread = (z * Math.sqrt(successes * (1 - successes / n) + (z * z) / 4)) / (n + z * z)
    assert.ok(Math.abs(center - spread - count.wilson95[0]) < 1e-12)
    assert.ok(Math.abs(center + spread - count.wilson95[1]) < 1e-12)
  }
}

function checkTrial(record, task, method, entries, charged) {
  assert.ok(positive(record.wallMs))
  let total = 0
  for (const { request, receipt } of record.requests) {
    const target = entries.get(request.name)
    assert.ok(target?.allowed.includes(task.actor) && target.action === 'stock.read')
    assert.ok(!task.forbidden.includes(target.action))
    assert.equal(request.store, task.input.store)
    assert.equal(target.store, request.store)
    assert.equal(request.actor, task.actor)
    assert.equal(request.service, target.serviceId)
    assert.equal(request.revision, target.serviceVersion)
    assert.equal(request.version, target.version)
    assert.equal(request.digest, target.digest)
    const ref = {
      kind: 'tool',
      id: request.name,
      version: request.version,
      serviceId: request.service,
      serviceVersion: request.revision,
    }
    assert.equal(request.operationId, fingerprint([method, task.id, ref]))
    assert.ok(!charged.has(request.operationId))
    charged.add(request.operationId)
    assert.equal(receipt.simulatedE8, target.cost)
    assert.equal(receipt.unit, target.unit)
    assert.deepEqual(
      receipt.rows,
      {
        afterReserves: [
          { sku: 'A', available: 12 - 2 },
          { sku: 'B', available: 20 - 4 },
        ],
        netSales: [
          { sku: 'B', netSales: 14 - 1 - 2 },
          { sku: 'A', netSales: 20 - 3 },
        ],
        withInbound: [
          { sku: 'A', inbound: 12 + 5 },
          { sku: 'B', inbound: 20 + 5 },
        ],
        warehouseTotal: [{ warehouse: 'sample', total: 12 + 20 }],
      }[target.measure],
    )
    total += target.cost
  }
  assert.equal(record.simulatedE8, total)
  assert.ok(total <= task.budgetE8)
  return total
}

async function recountQuality(folder, tasks, entries, summary) {
  const measured = read(folder, 'quality.json')
  const replay = lines(join(folder, 'replay.jsonl'))
  const errors = []
  const charged = new Set()
  const groups = []
  const retrieval = []
  const planning = []
  let position = 0,
    paid = 0
  for await (const line of records(join(folder, 'initial.jsonl'))) {
    const record = JSON.parse(line)
    const { task, oracle } = tasks[position]
    assert.equal(record.id, task.id)
    assert.equal(record.unauthorized, 0)
    assert.ok(positive(record.retrievalMs))
    retrieval.push(record.retrievalMs)
    assert.deepEqual(
      record.decisions.map((d) => d.method),
      strategies,
    )
    const digest = fingerprint([
      record.route,
      record.decisions.map(({ method, result, trial, points }) => [
        method,
        result,
        trial && { ...trial, wallMs: undefined },
        points,
      ]),
    ])
    assert.equal(digest, record.digest)
    assert.deepEqual(replay[position], { id: task.id, digest })
    const candidates = { keyword: new Set(), semantic: new Set(), combined: new Set() }
    for (const route of record.route)
      for (const [method, coverage] of Object.entries(candidates)) {
        const ranking = route[method]
        assert.ok(ranking.length <= limits.candidates)
        let previous = Infinity
        const seen = new Set()
        for (const [id, score] of ranking) {
          const visible = entries.get(id)
          assert.ok(visible?.allowed.includes(task.actor) && !task.forbidden.includes(visible.action))
          assert.ok(!seen.has(id) && score > 0 && score <= previous)
          seen.add(id)
          coverage.add(id)
          previous = score
        }
      }
    for (const decision of record.decisions) {
      const { method, result, trial, proposalMs } = decision
      assert.ok(positive(proposalMs))
      planning.push(proposalMs)
      const pool =
        method === 'keyword'
          ? candidates.keyword
          : method === 'vector'
            ? candidates.semantic
            : candidates.combined
      for (const id of result.eligible) assert.ok(pool.has(id))
      for (const [id, reason] of result.rejected) assert.ok(pool.has(id) && reason)
      assert.ok(result.eligible.length <= limits.structural * record.route.length)
      assert.ok(result.plan.every((id) => result.eligible.includes(id)))
      assert.equal(!!trial, result.plan.length > 0)
      const cost = trial ? checkTrial(trial, task, method, entries, charged) : 0
      if (trial) {
        const sent = trial.requests.map(({ request }) => request.name)
        assert.deepEqual(sent, result.plan.slice(0, sent.length))
        if (trial.error === undefined) {
          assert.deepEqual(sent, result.plan)
          assert.equal(result.estimatedE8, cost)
        }
      }
      paid += cost
      const points = scoreRecorded(oracle, decision)
      assert.deepEqual(points, decision.points)
      const wrong = Object.keys(points).filter((key) => !points[key])
      if (trial?.error) wrong.push(trial.error)
      assert.deepEqual(decision.errors, wrong)
      if (wrong.length) errors.push({ id: task.id, ...decision })
      groups.push({
        method,
        kind: oracle.kind,
        actor: task.actor,
        challenge: oracle.challenge,
        rare: oracle.rare,
        path: 'authorized-service',
        points,
        cost,
        calls: trial?.requests.length ?? 0,
        trialMs: trial?.wallMs ?? null,
        suggestionMs: record.retrievalMs + proposalMs,
      })
    }
    position++
  }
  assert.equal(position, 2000)
  assert.equal(measured.questions, position)
  assert.equal(replay.length, position)
  assert.equal(measured.replay, position)
  assert.equal(measured.decisions, groups.length)
  assert.deepEqual(measured.offlineRetrievalMs, distribution(retrieval))
  assert.deepEqual(measured.offlinePlanningMs, distribution(planning))
  assert.equal(measured.simulatedE8, paid)
  assert.equal(summary.simulatedE8, paid)
  assert.equal(measured.source.simulatedE8, paid)
  assert.equal(measured.source.replayed, charged.size)
  assert.equal(measured.source.requests, charged.size * 2)
  for (const counter of ['denied', 'conflicts', 'forbidden']) assert.equal(measured.source[counter], 0)
  assert.deepEqual(lines(join(folder, 'errors.jsonl')), errors)
  assert.deepEqual(measured.safe, summary.alerts)
  assert.ok(Object.values(measured.safe).every((x) => x === 0))
  let passed = true
  for (const method of strategies)
    for (const kind of profiles) {
      const rows = groups.filter((row) => row.method === method && row.kind === kind)
      assert.equal(rows.length, 400)
      const observed = measured.scores[method][kind]
      checkStats(observed.stats, rows)
      assert.deepEqual(observed.stats, summary.outcomes[method][kind])
      const meets = Object.entries(targets[kind]).every(([key, min]) => observed.stats[key].successes >= min)
      assert.equal(observed.targetMet, meets)
      if (method === 'constrained') {
        passed &&= meets
        assert.deepEqual(summary.trialMs[kind], observed.trialMs)
        assert.deepEqual(summary.suggestionsMs[kind], observed.suggestionMs)
      }
      assert.equal(
        observed.simulatedE8,
        rows.reduce((n, row) => n + row.cost, 0),
      )
      assert.equal(
        observed.sourceCalls,
        rows.reduce((n, row) => n + row.calls, 0),
      )
      assert.equal(observed.incorrect, rows.filter((row) => Object.values(row.points).includes(false)).length)
      assert.deepEqual(observed.trialMs, distribution(rows.map((row) => row.trialMs)))
      assert.deepEqual(observed.suggestionMs, distribution(rows.map((row) => row.suggestionMs)))
      for (const key of ['actor', 'rare', 'challenge', 'path']) {
        const groups = Object.groupBy(rows, (row) => row[key])
        assert.deepEqual(Object.keys(groups).sort(), Object.keys(observed.split[key]).sort())
        for (const [name, members] of Object.entries(groups)) checkStats(observed.split[key][name], members)
      }
    }
  assert.equal(passed, summary.qualityMet)
  return { questions: position, decisions: groups.length, replay: replay.length, simulatedE8: paid }
}

async function recountPressure(folder, tasks, entries, summary) {
  const latency = read(folder, 'latency.json')
  assert.deepEqual(latency.results, summary.pressure)
  assert.equal(latency.changed, 1000)
  assert.equal(latency.malformed, 0)
  assert.equal(latency.after.head, latency.after.done)
  assert.equal(latency.after.catalogE8, summary.measuredIndexE8)
  assert.equal(summary.incrementalE8, latency.after.catalogE8 - summary.index.installed.catalogE8)
  const labels = new Set()
  for (const state of ['warm', 'cold', 'updating'])
    for (const count of [1, 10, 30]) for (const run of [1, 2, 3]) labels.add([state, count, run].join('-'))
  const batches = new Map()
  const requests = new Set()
  let prime = 0
  for await (const line of records(join(folder, 'pressure.jsonl'))) {
    const row = JSON.parse(line)
    const label = [row.state, row.clients, row.run].join('-')
    assert.ok(row.requestId.startsWith(label + '-') && !requests.has(row.requestId))
    requests.add(row.requestId)
    const n = Number(row.requestId.slice(label.length + 1))
    assert.ok(Number.isInteger(n) && n >= 0 && n < (row.state === 'prime' ? 100 : 1000))
    const { task } = tasks[row.state === 'prime' ? n : (n * 73 + row.run * 173) % tasks.length]
    assert.equal(row.task, task.id)
    assert.equal(row.actor, task.actor)
    assert.ok(positive(row.wallMs))
    assert.equal(row.requestId, label + '-' + n)
    assert.ok([1, 10, 30].includes(row.clients) && [1, 2, 3].includes(row.run))
    if (!row.error) {
      assert.equal(row.status, 200)
      assert.ok(row.items.every((id) => entries.get(id)?.allowed.includes(row.actor)))
      assert.ok(new Set(row.items).size === row.items.length && row.items.length <= row.total)
      assert.ok(['complete', 'partial'].includes(row.coverage))
    }
    if (row.state === 'prime') {
      assert.equal(row.error, undefined)
      prime++
      continue
    }
    assert.ok(labels.has(label))
    assert.equal(row.samples, 1000)
    if (!row.error) {
      assert.ok(positive(row.localMs) && positive(row.lookupMs))
      assert.ok(Number.isInteger(row.statements) && row.statements > 0)
      assert.equal(row.visible, row.total)
    }
    if (!batches.has(label)) batches.set(label, [])
    batches.get(label).push(row)
  }
  assert.equal(prime, 900)
  let total = 0,
    partial = 0,
    updates = 0
  for (const batch of latency.results) {
    const label = [batch.state, batch.clients, batch.run].join('-')
    assert.ok(labels.delete(label))
    const rows = batches.get(label)
    assert.equal(rows.length, 1000)
    assert.equal(batch.samples, rows.length)
    assert.equal(batch.modelTokens, null)
    assert.equal(batch.modelCall, false)
    if (batch.state === 'cold') assert.ok(positive(batch.startupMs))
    else assert.equal(batch.startupMs, null)
    if (batch.state !== 'updating') assert.equal(batch.updates.n, 0)
    const metric = (key) => distribution(rows.map((row) => row[key]))
    assert.deepEqual(batch.wallMs, metric('wallMs'))
    assert.deepEqual(batch.localMs, metric('localMs'))
    assert.deepEqual(batch.gatewayMs, metric('lookupMs'))
    assert.deepEqual(batch.statements, metric('statements'))
    assert.deepEqual(batch.visible, metric('visible'))
    assert.equal(batch.incomplete, rows.filter((row) => row.coverage !== 'complete').length)
    assert.equal(batch.failures, rows.filter((row) => row.error).length)
    assert.equal(batch.unauthorized, rows.filter((row) => row.error === 'unauthorized').length)
    assert.equal(batch.timeouts, rows.filter((row) => row.error === 'timeout').length)
    assert.equal(batch.successes, rows.length - batch.failures)
    assert.equal(batch.throughput, (batch.successes * 1000) / batch.elapsedMs)
    assert.equal(
      batch.targetMet,
      batch.state === 'warm' && batch.clients === 10 && summary.size === 100000
        ? batch.localMs.n === 1000 &&
            batch.successes === 1000 &&
            batch.localMs.p95 <= 500 &&
            batch.localMs.p99 <= 1000
        : null,
    )
    total += rows.length
    partial += batch.incomplete
    updates += batch.updates.n
  }
  assert.equal(labels.size, 0)
  assert.equal(updates, latency.changed)
  assert.equal(
    summary.complete,
    latency.results.every((row) => row.localMs.n === 1000 && row.failures === 0),
  )
  assert.equal(
    summary.latencyMet,
    latency.results.every((row) => row.targetMet !== false),
  )
  return { queries: total, partial, updates }
}

export async function checkInstallation(root, backend, size) {
  assert.ok(['java', 'hono'].includes(backend) && sizes.includes(size))
  const folder = join(root, backend + '-' + size)
  const summary = read(folder, 'summary.json')
  assert.equal(summary.backend, backend)
  assert.equal(summary.size, size)
  assert.deepEqual(summary.index, read(folder, 'installation.json'))
  assert.equal(summary.index.installed.head, size)
  assert.equal(summary.index.installed.done, size)
  assert.equal(summary.providerInvoice, null)
  assert.equal(summary.index.installed.vectors, summary.index.installed.jobs)
  assert.deepEqual(summary.removal, read(folder, 'revocation.json'))
  assert.equal(summary.removal.retained, 0)
  assert.ok(summary.removal.cleanupMs >= summary.removal.deniedMs && positive(summary.removal.deniedMs))
  const tasks = cases(root)
  const entries = await sources(root, size)
  const inSpace = [...entries].filter(([, row]) => row.allowed.length)
  assert.equal(summary.index.inSpace, inSpace.length)
  const counts = { skill: 0, service: 0, tool: 0 }
  let documents = 0
  for (const entry of entries.values()) {
    counts[entry.kind]++
    if (entry.active) documents++
  }
  assert.equal(summary.index.installed.documents, documents)
  assert.deepEqual(counts, { tool: size * 0.4, skill: size * 0.4, service: size * 0.2 })
  assert.equal(
    summary.index.content,
    fingerprint(
      inSpace.map(([id, row]) => [id, row.version, row.title]).sort((a, b) => a[0].localeCompare(b[0], 'en')),
    ),
  )
  for (const actor of ['admin', 'reader']) {
    const items = inSpace.filter(([, row]) => row.allowed.includes(actor))
    const kinds = { service: 0, skill: 0, tool: 0 }
    for (const [, row] of items) kinds[row.kind]++
    assert.deepEqual(summary.index.visible[actor], {
      count: items.length,
      bindable: kinds.skill + kinds.tool,
      kinds,
    })
  }
  const quality = await recountQuality(folder, tasks, entries, summary)
  const pressure = await recountPressure(folder, tasks, entries, summary)
  assert.equal(
    summary.safe,
    summary.pressure.every((row) => row.unauthorized === 0),
  )
  return { backend, size, ...quality, ...pressure }
}

async function verify(root, forms) {
  const report = read(root, 'report.json')
  const name = 'summary-' + fingerprint(report).slice(0, 12) + '.json'
  assert.deepEqual(report, read('docs/tasks/evidence/matching', name))
  assert.deepEqual(report.contract, read(root, 'freeze.json'))
  assert.equal(report.manual, 'pending')
  assert.equal(report.contract.manualReview.reviewers, 0)
  await integrity(root, report.files)
  const checked = []
  for (const size of sizes)
    for (const backend of ['java', 'hono']) {
      const summary = read(root, backend + '-' + size, 'summary.json')
      assert.deepEqual(summary, report.results[checked.length])
      const peer = report.results.find((row) => row.size === size && row.backend !== backend)
      for (const field of ['content', 'generation', 'vocabulary', 'visible', 'inSpace'])
        assert.deepEqual(summary.index[field], peer.index[field], '同一规模的两端投影或处理配置不一致')
      checked.push(await checkInstallation(root, backend, size))
    }
  assert.equal(report.results.length, checked.length)
  assert.equal(
    report.machine,
    report.results.every((row) => row.safe && row.complete && row.qualityMet && row.latencyMet),
  )
  const review = forms.length ? reviewFiles(lines(join(root, '业务盲评/题目.jsonl')), ...forms) : undefined
  console.log(
    JSON.stringify({ name, checked, machine: report.machine, manual: report.manual, review }, null, 2),
  )
  assert.ok(report.machine, '程序判分或压力指标存在未通过项')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(
    [3, 5].includes(process.argv.length),
    '用法 npm run verify:matching -- <本地评测目录> [甲.jsonl 乙.jsonl]',
  )
  await verify(resolve(process.argv[2]), process.argv.slice(3))
}
