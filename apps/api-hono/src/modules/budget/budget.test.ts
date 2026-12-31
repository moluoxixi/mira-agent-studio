import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { billing } from '../../bootstrap/billing.ts'
import { Access, openJournal } from '../access/public.ts'
import { Database, Failure, type Json } from '../core/public.ts'
import { Budget } from './public.ts'
import { periodWindow } from './rates.ts'
import { BudgetStore } from './store.generated.ts'

function withBudget(t: TestContext, overrides: Json = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-hono-budget-'))
  let writer: Database | undefined
  t.after(() => {
    try {
      writer?.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const env = {
    MIRA_PLATFORM_CONFIG: join(dir, 'profile.json'),
    MIRA_PLATFORM_DB: join(dir, 'control.sqlite'),
    MIRA_PLATFORM_ROOT: fileURLToPath(new URL('../../../../../', import.meta.url)),
    DATA: 'a'.repeat(64),
    A: 'b'.repeat(48),
    B: 'c'.repeat(48),
  }
  writeFileSync(
    env.MIRA_PLATFORM_CONFIG,
    JSON.stringify({
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: 'test',
      keyEnv: 'DATA',
      capabilities: ['access', 'budget'],
      rehearsal: true,
      tenants: [
        {
          tenant: 'north',
          budgetE8: 100,
          members: [
            {
              actor: 'a',
              tokenEnv: 'A',
              permissions: ['budget.correct', 'budget.balance', 'budget.alerts', 'budget.exception'],
            },
            { actor: 'b', tokenEnv: 'B', permissions: ['budget.decide'] },
          ],
          ...overrides,
        },
      ],
    }),
  )
  const db = Database.open(openJournal, env)
  writer = db
  const access = new Access(db)
  const budget = new Budget(db, access, billing(db))
  const actor = (key: string) => access.authenticate(new Headers({ authorization: 'Bearer ' + key }))
  const reopen = () => {
    db.close()
    const next = Database.open(openJournal, env)
    writer = next
    return next
  }
  return { db, access, reopen, budget, a: actor(env.A), b: actor(env.B) }
}
const rejected = (code: string) => (error: unknown) => error instanceof Failure && error.code === code

test('T31 · a member threshold alerts once at the boundary, even with spare tenant budget', (t) => {
  const { db, budget, a } = withBudget(t, {
    budgetE8: 10000,
    alertPercent: 80,
    limits: [{ rule: 2, dimension: 'member', subject: 'a', period: 'day', limitE8: 100 }],
  })
  const alerts = () =>
    new BudgetStore(db).budgetAlerts({ tenantId: 'north', createdMs: Number.MAX_SAFE_INTEGER })
  db.transaction(() => {
    budget.reserve(a, 'below', 'model.trial', 79)
    assert.equal(alerts().length, 0)
    budget.reserve(a, 'cross', 'model.trial', 1)
    budget.sent(a, 'cross')
  })
  assert.deepEqual(
    alerts().map((row) => [row.rule, row.kind]),
    [[2, 'threshold']],
  )
})

test('T31 · quoted units bind the producer and the original reservation, including free deliveries', (t) => {
  const price = (purpose: string, unit: string, rateE8: number) => ({
    purpose,
    unit,
    rateE8,
    currency: 'CNY',
    revision: 1,
    source: 'local',
    validFrom: 0,
    validUntil: Date.now() + 60000,
  })
  const prices = [
    price('model.chat', 'token', 2),
    price('model.edit', 'token', 0),
    price('enterprise.stock_lookup', 'request', 3),
    price('a2a.send', 'request', 5),
    price('runtime.trial', 'E8', 1),
  ]
  const { db, budget, a } = withBudget(t, { prices })
  db.transaction(() => budget.reserveModel(a, 'hold', 'chat', 10, 2))
  assert.throws(
    () => db.transaction(() => budget.reserveModel(a, 'hold', 'chat', 20, 1)),
    rejected('PRICE_UNAVAILABLE'),
  )
  db.transaction(() => budget.releaseUnsent(a, 'hold'))
  for (const [purpose, amount] of [
    ['enterprise.stock_lookup', 6],
    ['a2a.send', 10],
  ] as const)
    assert.throws(
      () => db.transaction(() => budget.reserve(a, 'bad', purpose, amount)),
      rejected('PRICE_UNAVAILABLE'),
    )
  db.transaction(() => {
    budget.reserveModel(a, 'free', 'edit', 20, 0)
    budget.sent(a, 'free')
    budget.settle(a, 'free', 0)
    budget.reserve(a, 'trial', 'runtime.trial', 100)
    budget.sent(a, 'trial')
    budget.settle(a, 'trial', 60)
  })
  assert.equal(budget.balance(a).spentE8, 60)
  assert.equal(budget.balance(a).heldE8, 0)
})

test('T31 · malformed rule collections cannot hide limits or replace an installed threshold', (t) => {
  const { db, access } = withBudget(t, { alertPercent: 70 })
  const tenant = db.config.tenants[0]!
  for (const field of ['limits', 'prices']) {
    tenant[field] = 'unexpected'
    assert.throws(() => new Budget(db, access, billing(db)), rejected('INVALID_REQUEST'))
    delete tenant[field]
  }
  tenant.alertPercent = 100
  assert.throws(() => new Budget(db, access, billing(db)), rejected('INVALID_REQUEST'))
  tenant.alertPercent = 70
  new Budget(db, access, billing(db))
  assert.equal(new BudgetStore(db).budgetThresholdGet({ tenantId: 'north', ruleRev: 1 })?.threshold, 70)
})

test('T31 · concurrent last-unit hold, attributed settlement, append-only correction', async (t) => {
  const { db, budget, a, b } = withBudget(t)
  const efforts = await Promise.allSettled(
    ['first', 'second'].map(async (key) => {
      await Promise.resolve()
      db.transaction(() => budget.reserve(a, key, 'model.trial', 100))
      return key
    }),
  )
  const result = efforts.filter((item) => item.status === 'fulfilled')
  assert.equal(result.length, 1)
  assert.ok(efforts.some((item) => item.status === 'rejected' && rejected('BUDGET_EXCEEDED')(item.reason)))
  const origin = result[0].value
  assert.throws(() => db.transaction(() => budget.sent(b, origin)), rejected('FORBIDDEN'))
  db.transaction(() => budget.sent(a, origin))
  assert.throws(() => db.transaction(() => budget.releaseUnsent(a, origin)), rejected('BUDGET_CONFLICT'))
  assert.equal(budget.balance(a).heldE8, 100)
  db.transaction(() => {
    budget.settle(a, origin, 80)
    budget.settle(a, origin, 80)
  })
  const correction = { requestId: 'amend', origin, expectedRevision: 1, receipt: 'r1', actualE8: 70 }
  assert.throws(() => budget.correct(b, correction), rejected('FORBIDDEN'))
  const receipt = budget.correct(a, correction)
  assert.deepEqual(budget.correct(a, correction), receipt)
  assert.throws(
    () => budget.correct(a, { ...correction, requestId: 'other', actualE8: 71 }),
    rejected('BUDGET_CONFLICT'),
  )
  assert.equal(budget.balance(a).heldE8, 0)
  assert.equal(budget.balance(a).spentE8, 70)
  assert.equal(
    new BudgetStore(db).budgetPrevious({ tenantId: 'north', originKey: origin, source: 'original' })
      ?.amount_e8,
    80,
  )
  assert.equal(
    new BudgetStore(db).budgetPrevious({ tenantId: 'north', originKey: origin, source: 'r1' })?.amount_e8,
    70,
  )
})

test('T31 · explicit price gaps and scope limits deny the call but preserve alerts', (t) => {
  const prices = [
    {
      purpose: 'model.trial',
      revision: 1,
      rateE8: 10,
      unit: 'token',
      source: 'manual',
      currency: 'CNY',
      validFrom: 0,
      validUntil: Date.now() + 60000,
    },
  ]
  const limits = [{ dimension: 'member', subject: 'a', period: 'day', rule: 2, limitE8: 30 }]
  const { db, budget, a } = withBudget(t, { prices, limits, budgetZone: 'Asia/Shanghai' })
  assert.throws(
    () => db.transaction(() => budget.reserve(a, 'free', 'other', 0)),
    rejected('PRICE_UNAVAILABLE'),
  )
  assert.throws(
    () => db.transaction(() => budget.reserve(a, 'cost', 'model.trial', 31)),
    rejected('PRICE_UNAVAILABLE'),
  )
  assert.throws(
    () => db.transaction(() => budget.reserve(a, 'more', 'model.trial', 40)),
    rejected('BUDGET_EXCEEDED'),
  )
  assert.equal(budget.balance(a).heldE8, 0)
  assert.equal(
    new BudgetStore(db).budgetAlerts({ tenantId: 'north', createdMs: Number.MAX_SAFE_INTEGER }).length,
    3,
  )
  db.transaction(() => {
    budget.reserve(a, 'ok', 'model.trial', 30)
    budget.releaseUnsent(a, 'ok')
  })
  assert.equal(budget.balance(a).heldE8, 0)
})

test('T31 · a day across daylight-saving transitions uses calendar boundaries', () => {
  const zone = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  })
  const [spring, end] = periodWindow(zone, 'day', Date.parse('2025-03-09T16:00:00Z'))
  assert.equal(end - spring, 23 * 3600000)
  const [fall, next] = periodWindow(zone, 'day', Date.parse('2025-11-02T16:00:00Z'))
  assert.equal(next - fall, 25 * 3600000)
})

test('T31 · cross-day sending competes for the new period, pending holds survive restart', (t) => {
  const limits = [{ dimension: 'tenant', subject: 'north', period: 'day', rule: 2, limitE8: 50 }]
  const { db, access, a, reopen } = withBudget(t, { limits, budgetZone: 'UTC' })
  const before = () => Date.parse('2025-11-25T23:59:59Z'),
    after = () => Date.parse('2025-11-26T00:00:01Z')
  const prior = new Budget(db, access, billing(db), before)
  db.transaction(() => prior.reserve(a, 'prior', 'model.trial', 40))
  const today = new Budget(db, access, billing(db), after)
  db.transaction(() => today.reserve(a, 'today', 'model.trial', 40))
  assert.throws(() => db.transaction(() => today.sent(a, 'prior')), rejected('BUDGET_EXCEEDED'))
  db.transaction(() => {
    today.releaseUnsent(a, 'today')
    today.sent(a, 'prior')
  })
  const next = reopen()
  const recovered = new Budget(next, new Access(next), billing(next), after)
  assert.equal(recovered.balance(a).heldE8, 40)
  assert.throws(
    () => next.transaction(() => recovered.reserve(a, 'more', 'model.trial', 11)),
    rejected('BUDGET_EXCEEDED'),
  )
  next.transaction(() => {
    recovered.settle(a, 'prior', 30)
    recovered.settle(a, 'prior', 30)
  })
  assert.equal(recovered.balance(a).heldE8, 0)
  assert.equal(recovered.balance(a).spentE8, 30)
})
