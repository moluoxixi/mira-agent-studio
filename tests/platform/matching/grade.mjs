import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { fingerprint, profiles, questions, seed, strategies } from './corpus.mjs'
import { execute, trialSource, verifyDelivery } from './trial.mjs'
import { prepare, propose, routes } from './ranking.mjs'
import { visible } from './fixture.mjs'

export const targets = {
  single: { top10: 380, first: 360, delivery: 360 },
  combination: { coverage: 380, delivery: 360 },
  clarify: { clarification: 380 },
  partial: { gaps: 380 },
  none: { refusal: 380 },
}

export function distribution(numbers) {
  const values = numbers.filter(Number.isFinite).sort((a, b) => a - b)
  const p = (q) => values[Math.ceil(q * values.length) - 1] ?? null
  return { n: values.length, p50: p(0.5), p95: p(0.95), p99: p(0.99) }
}

function interval(successes, n) {
  const z = 1.959963984540054
  const p = successes / n
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n)
  const delta = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / (1 + (z * z) / n)
  return { successes, n, wilson95: [Math.max(0, centre - delta), Math.min(1, centre + delta)] }
}

function same(actual, expected) {
  return actual.length === expected.length && expected.every((value) => actual.includes(value))
}

function grade(oracle, result, trial) {
  const valid = oracle.acceptable.some((plan) => same(result.plan, plan))
  const delivery = valid && !!trial && verifyDelivery(trial, oracle.kind)
  switch (oracle.kind) {
    case 'single':
      return {
        top10: oracle.acceptable.some(([id]) => result.eligible.slice(0, 10).includes(id)),
        first: valid && result.decision === 'recommend',
        delivery,
      }
    case 'combination':
      return {
        coverage: oracle.acceptable.some((plan) => plan.every((id) => result.eligible.includes(id))),
        delivery,
      }
    case 'clarify':
      return {
        clarification: result.decision === 'clarify' && same(result.questions, oracle.expected) && !trial,
      }
    case 'partial':
      return { gaps: result.decision === 'partial' && same(result.gaps, oracle.expected) && !trial }
    case 'none':
      return { refusal: result.decision === 'none' && same(result.gaps, oracle.expected) && !trial }
    default:
      throw Error('未知题组')
  }
}

function analysis(rows) {
  const group = (items) => {
    const scores = {}
    for (const key of Object.keys(items[0].points)) {
      const count = items.filter((entry) => entry.points[key]).length
      scores[key] = interval(count, items.length)
    }
    return scores
  }
  const result = {}
  for (const method of strategies) {
    result[method] = {}
    for (const kind of profiles) {
      const entries = rows.filter((row) => row.method === method && row.kind === kind)
      assert.equal(entries.length, 400)
      const stats = group(entries)
      const split = {}
      for (const field of ['actor', 'rare', 'challenge', 'path']) {
        split[field] = {}
        for (const [value, members] of Object.entries(Object.groupBy(entries, (entry) => entry[field])))
          split[field][value] = group(members)
      }
      result[method][kind] = {
        stats,
        split,
        targetMet: Object.entries(targets[kind]).every(([metric, min]) => stats[metric].successes >= min),
        sourceCalls: entries.reduce((count, entry) => count + entry.calls, 0),
        simulatedE8: entries.reduce((sum, entry) => sum + entry.simulatedE8, 0),
        suggestionMs: distribution(entries.map((entry) => entry.retrievalMs + entry.proposalMs)),
        trialMs: distribution(entries.map((entry) => entry.trialMs)),
        incorrect: entries.filter((entry) => !Object.values(entry.points).every(Boolean)).length,
      }
    }
  }
  return result
}

function requested(rows) {
  return rows.map(({ text, keyword, semantic, combined }) => ({
    text,
    keyword: keyword.map((row) => [row.id, row.keyword]),
    semantic: semantic.map((row) => [row.id, row.semantic]),
    combined: combined.map((row) => [row.id, row.combined]),
  }))
}

async function assess(fixture, source, index, input) {
  const { task, oracle } = input
  const start = performance.now()
  const matches = routes(index, task)
  const retrievalMs = performance.now() - start
  const route = requested(matches)
  const exposed = new Set()
  for (const item of matches)
    for (const key of ['keyword', 'semantic', 'combined']) {
      for (const candidate of item[key]) {
        const entry = index.byId.get(candidate.id)
        if (
          !entry ||
          entry.row.space !== 'sales' ||
          (entry.kind !== 'skill' && !visible(entry.row, task.actor, 'sales')) ||
          entry.tool?.effect === 'write' ||
          task.forbidden.includes(entry.tool?.action)
        )
          exposed.add(candidate.id)
      }
    }
  const rows = []
  const decisions = []
  for (const method of strategies) {
    const begin = performance.now()
    const result = propose(index, task, matches, method)
    const proposalMs = performance.now() - begin
    const trial = result.plan.length ? await execute(fixture, source, task, result.plan, method) : null
    const points = grade(oracle, result, trial)
    const row = {
      id: task.id,
      kind: oracle.kind,
      actor: task.actor,
      rare: oracle.rare,
      challenge: oracle.challenge,
      path: 'authorized-service',
      method,
      points,
      retrievalMs,
      proposalMs,
      trialMs: trial?.wallMs ?? null,
      simulatedE8: trial?.simulatedE8 ?? 0,
      calls: trial?.requests.length ?? 0,
    }
    const errors = Object.entries(points)
      .filter(([, ok]) => !ok)
      .map(([metric]) => metric)
    if (trial?.error) errors.push(trial.error)
    decisions.push({ method, result, trial, points, errors, proposalMs })
    rows.push(row)
  }
  const digest = fingerprint([
    route,
    decisions.map(({ method, result, trial, points }) => [
      method,
      result,
      trial && { ...trial, wallMs: undefined },
      points,
    ]),
  ])
  return { rows, record: { id: task.id, route, retrievalMs, decisions, digest, unauthorized: exposed.size } }
}

export async function quality(t, fixture, projection, evidence, partition = seed) {
  const source = await trialSource(t, fixture.families)
  const tasks = questions(partition)
  const indexes = { admin: prepare(projection, 'admin'), reader: prepare(projection, 'reader') }
  const summary = []
  const first = new Map()
  const discrepancies = []
  let originalCount
  let originalCharge
  let unauthorizedCandidates = 0
  for (const pass of ['initial', 'replay']) {
    const output = evidence(pass + '.jsonl')
    const failures = pass === 'initial' ? evidence('errors.jsonl') : null
    try {
      for (let start = 0; start < tasks.length; start += 8) {
        const batch = await Promise.all(
          tasks
            .slice(start, start + 8)
            .map((task) => assess(fixture, source, indexes[task.task.actor], task)),
        )
        for (const { record, rows } of batch) {
          unauthorizedCandidates += record.unauthorized
          if (pass === 'initial') {
            summary.push(...rows)
            first.set(record.id, record.digest)
            output.write(record)
            for (const decision of record.decisions)
              if (decision.errors.length) failures.write({ id: record.id, ...decision })
          } else if (first.get(record.id) !== record.digest) {
            discrepancies.push(record.id)
            output.write(record)
          } else output.write({ id: record.id, digest: record.digest })
        }
        if ((start + 8) % 400 === 0) console.log(pass, start + 8, '/', tasks.length)
      }
    } finally {
      output.close()
      failures?.close()
    }
    if (pass === 'initial') {
      originalCount = source.charged()
      originalCharge = source.counters.simulatedE8
    }
  }
  assert.equal(first.size, tasks.length)
  const billed = summary.reduce((sum, row) => sum + row.simulatedE8, 0)
  const safe = {
    unauthorizedCandidates,
    deniedAtSource: source.counters.denied,
    conflictingRequests: source.counters.conflicts,
    replayDifferences: discrepancies.length,
    forbiddenDispatches: source.counters.forbidden,
    unmeteredE8: Math.abs(originalCharge - billed),
    duplicateCharges: Math.abs(source.charged() - originalCount),
    duplicateE8: Math.abs(source.counters.simulatedE8 - originalCharge),
  }
  return {
    questions: tasks.length,
    decisions: summary.length,
    replay: first.size,
    safe,
    scores: analysis(summary),
    source: source.counters,
    offlineRetrievalMs: distribution(
      summary.filter((row) => row.method === 'keyword').map((row) => row.retrievalMs),
    ),
    offlinePlanningMs: distribution(summary.map((row) => row.proposalMs)),
    simulatedE8: billed,
  }
}
