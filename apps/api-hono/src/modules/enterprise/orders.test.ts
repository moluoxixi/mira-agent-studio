import { warehouseBinding, type WarehouseTool } from '@mira/contracts/tool-binding'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { billing } from '../../bootstrap/billing.ts'
import { Access, openJournal } from '../access/public.ts'
import { Budget } from '../budget/public.ts'
import { Database, Failure, asObject, id, parseObject, type Json } from '../core/public.ts'
import { JobHistory } from '../jobs/public.ts'
import { OrderIntents } from '../onboarding/public.ts'
import { checkedRows } from './delivery.ts'
import { wireDigest } from './gateway.ts'
import { Enterprise } from './public.ts'

const check = '/api/gateway/dispatch-authorizations/check'
const consume = '/api/gateway/dispatch-authorizations/consume'
const events = '/api/gateway/events'
const callbackKey = 'y'.repeat(43)

test('Registered query receipts contain only named, bounded scalar fields in at most 100 rows', () => {
  const row = { sku: 'MILK-01', available: 120, stocked: true }
  const fields = Object.keys(row)
  const rows = Array.from({ length: 100 }, () => row)
  rows[0] = { ...row, sku: 'x'.repeat(512), available: 10.0 }
  assert.equal(checkedRows({ rows }, fields), rows)
  const malformed = { code: 'UPSTREAM_INVALID' }
  assert.throws(() => checkedRows({ rows, extra: 'no' }, fields), malformed)
  assert.throws(() => checkedRows({ rows: [...rows, row] }, fields), malformed)
  for (const invalid of [
    { ...row, available: null },
    { ...row, available: Number.MAX_SAFE_INTEGER + 1 },
    { ...row, available: 0.5 },
    { ...row, sku: 'x'.repeat(513) },
    { ...row, sku: 'row\nbreak' },
    { ...row, bin: 'extra' },
    { available: 120, stocked: true },
  ])
    assert.throws(() => checkedRows({ rows: [...rows.slice(0, -1), invalid] }, fields), malformed)
})
const headers = new Headers({
  Authorization: 'Basic ' + Buffer.from('app:' + callbackKey).toString('base64'),
})

function installation(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-hono-orders-'))
  let active: Database | undefined
  t.after(() => {
    try {
      active?.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const env = {
    MIRA_PLATFORM_CONFIG: join(dir, 'profile.json'),
    MIRA_PLATFORM_DB: join(dir, 'control.db'),
    MIRA_PLATFORM_ROOT: fileURLToPath(new URL('../../../../../', import.meta.url)),
    MIRA_DB03_GATEWAY_CONFIG: join(dir, 'gateway.json'),
    DATA: 'a'.repeat(64),
    USER: 'b'.repeat(64),
  }
  writeFileSync(
    env.MIRA_PLATFORM_CONFIG,
    JSON.stringify({
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: 'unit',
      keyEnv: 'DATA',
      rehearsal: true,
      capabilities: ['access', 'budget', 'enterprise'],
      tenants: [
        {
          tenant: 'north',
          budgetE8: 10,
          members: [
            {
              actor: 'a',
              tokenEnv: 'USER',
              space: 'sales',
              permissions: [
                'enterprise.read',
                'enterprise.write',
                'enterprise.confirm',
                'enterprise.receipt',
              ],
            },
          ],
          spaces: [{ spaceId: 'sales', name: 'sales', owner: 'a', members: ['a'] }],
        },
      ],
    }),
  )
  writeFileSync(
    env.MIRA_DB03_GATEWAY_CONFIG,
    JSON.stringify({
      tenant: 'north',
      clientId: 'app',
      gateway: 'http://127.0.0.1:48111',
      gatewayKey: 'x'.repeat(43),
      callbackKey,
    }),
    { mode: 0o600 },
  )
  const db = Database.open(openJournal, env)
  active = db
  const access = new Access(db),
    budget = new Budget(db, access, billing(db))
  const actor = db.transaction(() =>
    access.authenticate(new Headers({ Authorization: 'Bearer ' + env.USER })),
  )
  const api = new Enterprise(db, access, budget, { work: new JobHistory(db), intents: new OrderIntents(db) })
  return { api, db, actor, balance: () => db.transaction(() => budget.balance(actor)) }
}

function progress(originKey: string, eventId: string, kind: string, revision: number) {
  const occurredAt = Math.floor(Date.now() / 1000)
  const receiptId = kind === 'done' ? 'warehouse-slip' : undefined
  const payloadHash = wireDigest(
    JSON.stringify([
      eventId,
      'north',
      'app',
      1,
      originKey,
      'order',
      revision,
      kind,
      occurredAt,
      ...(receiptId ? [receiptId] : []),
    ]),
  )
  return {
    eventId,
    tenantRef: 'north',
    installationRef: 'app',
    sourceEpoch: 1,
    originKey,
    operationId: 'order',
    operationRevision: revision,
    kind,
    occurredAt,
    ...(receiptId ? { receiptId } : {}),
    payloadHash,
  }
}

for (const early of [true, false]) {
  test(
    'Enterprise receipt ' +
      (early ? 'before HTTP completion' : 'after a dropped HTTP reply') +
      ' closes the original once',
    async (t) => {
      const { api, db, actor, balance } = installation(t)
      const history: string[] = []
      let calls = 0,
        revoked = false
      function requireJob() {
        assert.ok(db.inTransaction())
        if (revoked) throw Failure.invisible()
      }
      api.attach({
        toolBinding(_user, _job, tool) {
          requireJob()
          return warehouseBinding(tool as WarehouseTool, 'workbench', 'sales')
        },
        purchaseState() {
          throw Failure.forbidden()
        },
        requireReceipt: requireJob,
        requireTool: requireJob,
        toolResult(_user, _job, _id, status) {
          assert.ok(db.inTransaction())
          history.push(status)
        },
      })
      const send = async (op: string, input: Json) =>
        asObject(await api.handle(actor, 'enterprise.' + op, input))
      const prepare = {
        jobId: 'job',
        requestId: 'start',
        step: 'stock',
        ordinal: 1,
        tool: 'submit_outbound',
        args: { sku: 'MILK-01', quantity: 1 },
      }
      const draft = await send('prepare', prepare)
      const callId = id(draft, 'id')
      assert.equal(draft.status, 'confirmation')
      const confirm = { id: callId, requestId: 'confirm', expectedRevision: 1, decision: 'confirm' }
      const dispatch = { id: callId, requestId: 'send', expectedRevision: 1 }
      await assert.rejects(send('dispatch', dispatch), { code: 'REVISION_CONFLICT' })
      const ready = await send('confirm', confirm)
      assert.equal(ready.revision, 2)
      dispatch.expectedRevision = 2
      const observed: string[] = []
      t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
        assert.ok(!db.inTransaction())
        if (path.endsWith('/operations/disclosure')) {
          assert.equal(parseObject(String(init.body)).operationId, 'order')
          return Response.json({
            operationId: 'order',
            revision: 4,
            fields: ['operationId', 'status', 'revision', 'sku', 'quantity', 'receipt'],
          })
        }
        calls++
        assert.equal(path, 'http://127.0.0.1:48111/gateway/v1/invocations')
        const wire = String(init.body)
        const { tenant, actor, action, permitId } = parseObject(wire)
        const proof = {
          tenant,
          client: 'app',
          actor,
          callId,
          permitId,
          requestHash: wireDigest(wire),
          dispatchEpoch: 'send-1',
          operationId: 'order',
          action,
          intentRevision: 1,
          interactionId: '',
        }
        await assert.rejects(api.gateway(check, new Headers(), proof), { code: 'UNAUTHENTICATED' })
        await assert.rejects(api.gateway(check, headers, { ...proof, requestHash: 'wrong' }), {
          code: 'FORBIDDEN',
        })
        await api.gateway(check, headers, proof)
        await api.gateway(consume, headers, proof)
        await assert.rejects(api.gateway(consume, headers, proof), { code: 'REVISION_CONFLICT' })
        observed.push('charged')
        if (!early) throw Error('lost')
        const received = progress(callId, 'accepted', 'pending', 2)
        await api.gateway(events, headers, received)
        await api.gateway(events, headers, received)
        return Response.json({ operationId: 'order', revision: 2, status: 'pending' })
      })
      const reply = await send('dispatch', dispatch)
      assert.deepEqual(observed, ['charged'])
      assert.equal(reply.status, early ? 'enterprise_pending' : 'unknown')
      assert.deepEqual(await send('dispatch', dispatch), reply)
      assert.equal(calls, 1)
      assert.deepEqual(history, ['confirmation', 'ready', reply.status])
      assert.equal(balance().heldE8, early ? 0 : 1)
      assert.throws(() => db.transaction(() => api.receiptText(actor, callId)), { code: 'REVISION_CONFLICT' })
      if (!early) await api.gateway(events, headers, progress(callId, 'late', 'pending', 2))
      const done = progress(callId, 'executed', 'done', 4)
      await assert.rejects(api.gateway(events, headers, done), { code: 'REVISION_CONFLICT' })
      await api.gateway(events, headers, progress(callId, 'approved', 'approved', 3))
      await api.gateway(events, headers, done)
      await api.gateway(events, headers, done)
      await assert.rejects(api.gateway(events, headers, progress(callId, 'executed', 'rejected', 4)), {
        code: 'REVISION_CONFLICT',
      })
      const result = await send('receipt', { operationId: 'order' })
      assert.equal(result.status, 'succeeded')
      assert.equal(result.receiptId, 'warehouse-slip')
      assert.deepEqual(await send('receipt', { receiptId: 'warehouse-slip' }), result)
      assert.equal(
        db.transaction(() => api.receiptText(actor, callId)),
        '出库单 order 已执行。',
      )
      assert.equal(history.filter((value) => value === 'succeeded').length, 1)
      assert.equal(balance().heldE8, 0)
      assert.equal(balance().spentE8, 1)
      revoked = true
      await assert.rejects(send('prepare', prepare), { code: 'NOT_VISIBLE' })
      await assert.rejects(send('confirm', confirm), { code: 'NOT_VISIBLE' })
      await assert.rejects(send('receipt', { id: callId }), { code: 'NOT_VISIBLE' })
      assert.equal(calls, 1)
    },
  )
}

test('Purchase dispatch requires the original job and replay rechecks receipt access', async (t) => {
  const { api, actor, db } = installation(t)
  let revoked = false
  const state: Json = { purchaseStep: 'purchase', state: 'waiting', attemptId: 'attempt' }
  api.attach({
    toolBinding() {
      throw Failure.forbidden()
    },
    purchaseState: () => state,
    requireTool() {
      assert.ok(db.inTransaction())
    },
    requireReceipt() {
      assert.ok(db.inTransaction())
      if (revoked) throw Failure.invisible()
    },
    toolResult(_user, _job, call) {
      state.callId = call
    },
  })
  const prepare = {
    requestId: 'start',
    jobId: 'job',
    tool: 'purchase_fulfillment',
    step: 'purchase',
    ordinal: 1,
    args: { reference: 'PO-01', sku: 'MILK-01', quantity: 2, destination: 'shop' },
  }
  const draft = asObject(await api.handle(actor, 'enterprise.prepare', prepare))
  const call = { id: id(draft, 'id') }
  const confirm = { ...call, requestId: 'confirm', decision: 'confirm', expectedRevision: 1 }
  const ready = asObject(await api.handle(actor, 'enterprise.confirm', confirm))
  assert.equal(ready.status, 'ready')
  assert.deepEqual(await api.handle(actor, 'enterprise.receipt', call), ready)
  for (const op of ['enterprise.dispatch', 'enterprise.continue'])
    await assert.rejects(api.handle(actor, op, call), { code: 'FORBIDDEN' })
  state.state = 'running'
  await assert.rejects(api.purchaseExecute(actor, 'job', 'another-attempt'), { code: 'REVISION_CONFLICT' })
  revoked = true
  await assert.rejects(api.handle(actor, 'enterprise.prepare', prepare), { code: 'NOT_VISIBLE' })
  await assert.rejects(api.handle(actor, 'enterprise.confirm', confirm), { code: 'NOT_VISIBLE' })
  await assert.rejects(api.handle(actor, 'enterprise.receipt', call), { code: 'NOT_VISIBLE' })
})
