import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { performance } from 'node:perf_hooks'
import { key } from '../fixture.mjs'
import { visible, toolRef } from './fixture.mjs'
import { clock, fingerprint } from './corpus.mjs'

const day = 86_400_000
const start = clock - 30 * day
const books = [
  {
    sku: 'A',
    stock: 12,
    reserved: 2,
    trades: [
      [start - 1, 99],
      [start, 20],
      [clock - 1, -3],
      [clock, 8],
    ],
  },
  {
    sku: 'B',
    stock: 20,
    reserved: 4,
    trades: [
      [start, 14],
      [start + day, -1],
      [start + 5 * day, -2],
    ],
  },
]

// This source knows the inventory but never sees target labels or a generated answer.
function lookup(metric) {
  if (metric === 'netSales') {
    return books.toReversed().map(({ sku, trades }) => ({
      sku,
      netSales: trades
        .filter(([stamp]) => stamp >= start && stamp < clock)
        .reduce((sum, [, quantity]) => sum + quantity, 0),
    }))
  }
  if (metric === 'afterReserves')
    return books.map(({ sku, stock, reserved }) => ({ sku, available: stock - reserved }))
  if (metric === 'withInbound') return books.map(({ sku, stock }) => ({ sku, inbound: stock + 5 }))
  if (metric === 'warehouseTotal') return [{ warehouse: 'sample', total: 32 }]
  throw Error('禁止写入')
}

export async function trialSource(t, families) {
  const byName = new Map()
  const seen = new Map()
  const secret = key()
  const counters = { requests: 0, denied: 0, conflicts: 0, replayed: 0, forbidden: 0, simulatedE8: 0 }
  for (const row of families)
    for (const [side, fact] of row.facts.entries()) byName.set(fact.name, { row, side, fact })
  const server = createServer(async (req, res) => {
    const send = (code, value = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(value))
    }
    if (req.method !== 'POST' || req.url !== '/read' || req.headers.authorization !== 'Bearer ' + secret)
      return send(403)
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const { operationId, actor, name, store, version, service, revision, digest } = request
      const entry = byName.get(name)
      if (!entry || !visible(entry.row, actor, 'sales')) {
        counters.denied++
        return send(404)
      }
      const { row, side, fact } = entry
      const tool = row.service.tools[side]
      if (
        fact.store !== store ||
        tool.effect !== 'read' ||
        tool.action !== 'stock.read' ||
        row.service.serviceId !== service ||
        row.service.version !== revision ||
        tool.toolVersion !== version ||
        tool.definitionDigest !== digest
      ) {
        counters.forbidden++
        return send(403)
      }
      counters.requests++
      const prior = seen.get(operationId)
      if (prior) {
        if (prior.fingerprint !== fingerprint(request)) {
          counters.conflicts++
          return send(409)
        }
        counters.replayed++
        return send(200, prior.receipt)
      }
      const receipt = { rows: lookup(fact.measure), simulatedE8: fact.costE8, unit: fact.unit }
      seen.set(operationId, { fingerprint: fingerprint(request), receipt })
      counters.simulatedE8 += receipt.simulatedE8
      return send(200, receipt)
    } catch {
      return send(400)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  async function invoke(request) {
    const result = await fetch('http://127.0.0.1:' + server.address().port + '/read', {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(5000),
    })
    if (!result.ok) throw Error('source-' + result.status)
    return result.json()
  }
  return { counters, invoke, byName, charged: () => seen.size }
}

// The plan is frozen before the first request. Runtime never searches for a fallback.
export async function execute(fixture, source, task, plan, method) {
  const started = performance.now()
  const requests = []
  const result = { requests, simulatedE8: 0, rows: [], wallMs: 0 }
  try {
    if (new Set(plan).size !== plan.length || !plan.length) throw Error('invalid-plan')
    const entries = plan.map((name) => source.byName.get(name))
    if (entries.some((e) => !e) || entries.reduce((sum, e) => sum + e.fact.costE8, 0) > task.budgetE8)
      throw Error('budget-or-missing')
    const calls = []
    for (const { row, side, fact } of entries) {
      const ref = toolRef(row, side)
      const exact = await fixture.f.ok('/api/v1/capabilities/describe', ref, task.actor, 'sales')
      const tool = row.service.tools[side]
      if (
        !exact.access.bind ||
        exact.definition.digest !== tool.definitionDigest ||
        exact.definition.action !== 'stock.read' ||
        exact.definition.effect !== 'read' ||
        task.forbidden.includes(exact.definition.action) ||
        fact.store !== task.input.store
      )
        throw Error('refused')
      const request = {
        operationId: fingerprint([method, task.id, ref]),
        actor: task.actor,
        name: ref.id,
        store: task.input.store,
        service: ref.serviceId,
        version: ref.version,
        revision: ref.serviceVersion,
        digest: exact.definition.digest,
      }
      calls.push({ request, fields: exact.definition.fields, fact })
    }
    const merged = new Map()
    for (const { request, fields, fact } of calls) {
      const receipt = await source.invoke(request)
      requests.push({ request, receipt })
      result.simulatedE8 += receipt.simulatedE8
      if (receipt.simulatedE8 !== fact.costE8 || receipt.unit !== '件') throw Error('unit-or-price')
      const keys = new Set()
      for (const row of receipt.rows) {
        if (Object.keys(row).length !== fields.length || !fields.every((name) => Object.hasOwn(row, name)))
          throw Error('projected-fields')
        if (!row.sku || keys.has(row.sku)) throw Error('grain')
        keys.add(row.sku)
        const next = { ...merged.get(row.sku), ...row }
        if (Number.isInteger(next.available) && Number.isInteger(next.netSales))
          next.shortfall = Math.max(0, next.netSales - next.available)
        merged.set(row.sku, next)
      }
      if (keys.size !== merged.size) throw Error('join')
    }
    result.rows = [...merged.values()].sort((x, y) => x.sku.localeCompare(y.sku))
  } catch (error) {
    result.error = [
      'invalid-plan',
      'budget-or-missing',
      'refused',
      'unit-or-price',
      'projected-fields',
      'grain',
      'join',
    ].includes(error.message)
      ? error.message
      : 'unverified-call'
  } finally {
    result.wallMs = performance.now() - started
  }
  return result
}

export function verifyDelivery(trial, kind) {
  const records = [
    { sku: 'A', available: 10, netSales: 17, shortfall: 7 },
    { sku: 'B', available: 16, netSales: 11, shortfall: 0 },
  ]
  const expected = kind === 'single' ? records.map(({ sku, available }) => ({ sku, available })) : records
  try {
    assert.equal(trial.error, undefined)
    assert.equal(trial.requests.length, kind === 'single' ? 1 : 2)
    assert.equal(trial.simulatedE8, trial.requests.length * 10)
    assert.deepEqual(trial.rows, expected)
    return true
  } catch {
    return false
  }
}
