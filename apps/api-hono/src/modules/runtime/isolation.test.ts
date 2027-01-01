import type { RuntimeGrant } from '@mira/contracts/execution'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { billing } from '../../bootstrap/billing.ts'
import { Access, openJournal } from '../access/public.ts'
import { Budget } from '../budget/public.ts'
import { Database, Failure, hash, type Json } from '../core/public.ts'
import { RuntimeControl } from './public.ts'
import { RuntimeStore } from './store.generated.ts'
import { Workspace } from './workspace.ts'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-run-capacity-'))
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
    MIRA_PLATFORM_DB: join(dir, 'control.sqlite'),
    MIRA_PLATFORM_ROOT: fileURLToPath(new URL('../../../../../', import.meta.url)),
    DATA: 'a'.repeat(64),
    USER: 'b'.repeat(64),
    FIRST: 'c'.repeat(64),
    SECOND: 'd'.repeat(64),
    SOUTH: 'e'.repeat(64),
  }
  writeFileSync(
    env.MIRA_PLATFORM_CONFIG,
    JSON.stringify({
      schemaVersion: 'DB03',
      dialect: 'sqlite',
      installationId: 'runtime',
      keyEnv: 'DATA',
      capabilities: ['access', 'budget', 'runtime'],
      rehearsal: true,
      tenants: [
        {
          tenant: 'south',
          budgetE8: 1000,
          members: [{ actor: 'alice', tokenEnv: 'SOUTH', space: 'shop', permissions: ['runtime.catalog'] }],
          spaces: [{ spaceId: 'shop', name: 'shop', owner: 'alice', members: ['alice'] }],
        },
        {
          tenant: 'north',
          budgetE8: 1000,
          members: [
            {
              actor: 'alice',
              tokenEnv: 'USER',
              space: 'shop',
              permissions: ['runtime.configure', 'runtime.publish', 'runtime.bind', 'runtime.enqueue'],
            },
            ...['FIRST', 'SECOND'].map((tokenEnv) => ({
              actor: tokenEnv.toLowerCase(),
              tokenEnv,
              space: 'shop',
              node: true,
              permissions: [
                'runtime.claim',
                'runtime.status',
                'runtime.renew',
                'runtime.observe',
                'runtime.reclaim',
                'runtime.mount',
                'runtime.context',
                'runtime.generate',
                'runtime.freeze',
                'runtime.release',
              ],
            })),
          ],
          spaces: [{ spaceId: 'shop', name: 'shop', owner: 'alice', members: ['alice', 'first', 'second'] }],
        },
      ],
    }),
  )
  const db = Database.open(openJournal, env)
  active = db
  db.transaction(() => {
    assert.throws(() => new RuntimeStore(db).runtimeOccupied({ tenantId: 'unknown' }), Failure)
    assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: 'north' })?.n, 0)
    assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: 'south' })?.n, 0)
  })
  const access = new Access(db)
  const budget = new Budget(db, access, billing(db))
  const runtime = new RuntimeControl(db, access, budget)
  const authenticate = (token: string) =>
    db.transaction(() => access.authenticate(new Headers({ Authorization: 'Bearer ' + token })))
  const actor = authenticate(env.USER)
  runtime.handle(actor, 'runtime.configure', {
    requestId: 'config',
    suiteId: 'E3',
    expectedRevision: 0,
    timeoutSeconds: 1200,
    saveReserveSeconds: 60,
    idleDestroySeconds: 0,
  })
  return { db, actor, runtime, budget, dir, first: authenticate(env.FIRST), second: authenticate(env.SECOND) }
}

test('演练安装未装配业务任务时不能按部署排队或预留费用', (t) => {
  const { db, actor, runtime, budget } = fixture(t)
  const selection = {
    executor: actor,
    id: 'basis',
    get release(): never {
      throw new Error('应先拒绝未装配的业务任务')
    },
  }
  db.transaction(() => {
    assert.throws(
      () => runtime.enqueue(actor, selection, 'job', 'session'),
      (e) => e instanceof Failure && e.code === 'CAPABILITY_UNAVAILABLE',
    )
    assert.equal(budget.balance(actor).heldE8, 0)
    assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: actor.tenant })?.n, 0)
  })
})

test('T42 · 短留从停写交还开始，至空闲、物理、证明及授权预算中最早的截止', () => {
  const at = (10 * 60 + 4) * 60000,
    cloud = at + 960000,
    proof = at + 1200000,
    policy = at + 1800000
  assert.equal(Workspace.holdUntil(at, 300, cloud, proof, policy), (10 * 60 + 9) * 60000)
  assert.equal(Workspace.holdUntil(at, 300, at + 120000, proof, policy), (10 * 60 + 6) * 60000)
  assert.equal(Workspace.holdUntil(at, 300, cloud, at + 1000, policy), at + 1000)
  assert.equal(Workspace.holdUntil(at, 300, cloud, proof, at + 2000), at + 2000)
  assert.equal(Workspace.holdUntil(at, 0, cloud, proof, policy), at)
})

test('T46 · 一次按租户统计实例和独立工作区，无工作时不占名额', (t) => {
  const { db, actor, runtime, dir } = fixture(t)
  const pin = { suiteId: 'E3', expectedRevision: 1 }
  runtime.handle(actor, 'runtime.publish', { ...pin, requestId: 'pub' })
  runtime.handle(actor, 'runtime.bind', { ...pin, requestId: 'bind', environmentId: 'local' })
  let abandoned = ''
  assert.throws(
    () =>
      db.transaction(() => {
        abandoned = runtime.isolated(actor, 'abandoned', 'local', 'trial')
        throw Failure.invalid()
      }),
    Failure,
  )
  assert.ok(abandoned)
  assert.equal(existsSync(join(dir, '.mira-isolated-' + abandoned)), false)
  const first = db.transaction(() => runtime.isolated(actor, 'one', 'local', 'trial'))
  const second = db.transaction(() => runtime.isolated(actor, 'two', 'local', 'edit'))
  db.transaction(() => {
    assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: 'north' })?.n, 2)
    assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: 'south' })?.n, 0)
    assert.equal(runtime.isolated(actor, 'one', 'local', 'trial'), first)
    runtime.releaseIsolated(actor, first, true)
    runtime.releaseIsolated(actor, first, true)
    assert.equal(existsSync(join(dir, '.mira-isolated-' + first)), false)
    assert.equal(existsSync(join(dir, '.mira-isolated-' + second)), true)
    runtime.releaseIsolated(actor, second, false)
    assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: 'north' })?.n, 0)
  })
})

test('T46 · 续期至保存边界，两证中一证到期即换代，只能核对原分配并按最终拒绝清账', async (t) => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const { db, runtime, budget, actor, first, second } = fixture(t)
  const capacity = () =>
    db.transaction(() => ({
      occupied: new RuntimeStore(db).runtimeOccupied({ tenantId: 'north' })?.n,
      held: budget.balance(actor).heldE8,
      spent: budget.balance(actor).spentE8,
    }))
  await runtime.handle(actor, 'runtime.enqueue', {
    requestId: 'submit',
    suiteId: 'E3',
    expectedRevision: 1,
    sessionId: 's1',
  })
  const grant = (await runtime.handle(first, 'runtime.claim', { requestId: 'claim' })) as RuntimeGrant
  const { ticket, resourceKey } = grant
  const held = { occupied: 1, held: 100, spent: 0 }
  assert.deepEqual(capacity(), held)
  for (let i = 0; i < 35; i++) {
    clock += 30000
    await runtime.handle(first, 'runtime.renew', { ticket, requestId: 'renew-' + i })
  }
  const takeover = { requestId: 'cleanup', resourceKey, expectedRevision: 1, ownerEpoch: 1 }
  await assert.rejects(async () => runtime.handle(second, 'runtime.reclaim', takeover), {
    code: 'STALE_RUNTIME_LEASE',
  })
  clock += 90000
  await assert.rejects(async () => runtime.handle(first, 'runtime.status', { ticket }), {
    code: 'STALE_RUNTIME_LEASE',
  })
  const result = (await runtime.handle(second, 'runtime.reclaim', {
    ...takeover,
    requestId: 'cleanup-again',
  })) as RuntimeGrant
  assert.equal(result.resourceKey, resourceKey)
  assert.equal(result.allocationId, grant.allocationId)
  assert.equal(result.ticket.jobEpoch, 2)
  assert.equal(result.ticket.instanceEpoch, 2)
  await assert.rejects(async () => runtime.handle(first, 'runtime.status', { ticket }), {
    code: 'STALE_RUNTIME_LEASE',
  })
  const observation = {
    ticket: result.ticket,
    requestId: 'refusal',
    outcome: 'unallocated',
    finalRefusal: true,
  }
  await assert.rejects(
    async () =>
      runtime.handle(second, 'runtime.observe', {
        ...observation,
        requestId: 'not-final',
        finalRefusal: false,
      }),
    { code: 'RUNTIME_STATE_CONFLICT' },
  )
  assert.deepEqual(capacity(), held)
  assert.deepEqual(await runtime.handle(second, 'runtime.observe', observation), { state: 'aborted' })
  assert.deepEqual(await runtime.handle(second, 'runtime.observe', observation), { state: 'aborted' })
  assert.deepEqual(capacity(), { occupied: 0, held: 0, spent: 0 })
})

for (const frozen of [false, true])
  test('T36 · 到期接管只能清理' + (frozen ? '冻结后未保存的执行' : '失联后才确认的分配'), async (t) => {
    let clock = Date.now()
    t.mock.method(Date, 'now', () => clock)
    const { db, runtime, actor, budget, first, second } = fixture(t)
    await runtime.handle(actor, 'runtime.enqueue', {
      requestId: 'queue',
      suiteId: 'E3',
      expectedRevision: 1,
      sessionId: 'demo',
    })
    const grant = (await runtime.handle(first, 'runtime.claim', { requestId: 'begin' })) as RuntimeGrant
    const { ticket, mountId, deadline, scope, resourceKey } = grant
    const proof = hash(ticket.runId, mountId, scope, '0', '', String(ticket.writerEpoch))
    const confirmation = { requestId: 'allocated', outcome: 'unique', providerReceipt: 'original' }
    const mount = {
      requestId: 'mount',
      mountId,
      baseVersion: 0,
      proof,
      expiresAt: deadline,
      providerReceipt: 'original',
    }
    if (frozen) {
      await runtime.handle(first, 'runtime.observe', { ...confirmation, ticket })
      await runtime.handle(first, 'runtime.mount', { ...mount, ticket })
      const prompt = (await runtime.handle(first, 'runtime.context', { ticket })) as Json
      const answer = (await runtime.handle(first, 'runtime.generate', {
        requestId: 'turn',
        digest: prompt.digest,
        ticket,
      })) as Json
      await runtime.handle(first, 'runtime.freeze', {
        requestId: 'freeze',
        answerDigest: answer.digest,
        ticket,
      })
    }
    clock += 90000
    const recovered = (await runtime.handle(second, 'runtime.reclaim', {
      requestId: 'takeover',
      resourceKey,
      ownerEpoch: 1,
      expectedRevision: frozen ? 3 : 1,
    })) as RuntimeGrant
    const next = recovered.ticket
    await assert.rejects(async () => runtime.handle(first, 'runtime.status', { ticket }), {
      code: 'STALE_RUNTIME_LEASE',
    })
    if (!frozen) {
      const result = await runtime.handle(second, 'runtime.observe', { ...confirmation, ticket: next })
      assert.deepEqual(result, { state: 'releasing' })
    }
    for (const [op, payload] of [
      ['mount', mount],
      ['renew', { requestId: 'renew' }],
      ['context', {}],
    ] as const)
      await assert.rejects(
        async () => runtime.handle(second, 'runtime.' + op, { ...payload, ticket: next }),
        { code: 'STALE_RUNTIME_LEASE' },
      )
    const close = {
      requestId: 'close',
      ticket: next,
      providerReceipt: 'original',
      stop: true,
      detached: true,
      cleaned: true,
      terminated: true,
    }
    assert.deepEqual(await runtime.handle(second, 'runtime.release', close), { state: 'aborted' })
    assert.deepEqual(await runtime.handle(second, 'runtime.release', close), { state: 'aborted' })
    db.transaction(() => {
      assert.equal(new RuntimeStore(db).runtimeOccupied({ tenantId: 'north' })?.n, 0)
      assert.equal(budget.balance(actor).heldE8, 0)
      assert.equal(budget.balance(actor).spentE8, 60)
    })
  })
