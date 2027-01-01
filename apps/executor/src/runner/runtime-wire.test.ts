import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rehearsalFast } from './controller.ts'
import { digest, uid } from '@mira/server/guards'
import { grantSignature } from '@mira/server/runtime-grant'
import { checkGrant, checkReclaim, runtimeWindow } from './runtime-wire.ts'
import type { RuntimeGrant } from '@mira/contracts/execution'

function grant(allocationId = uid()) {
  const ticket = {
    instanceEpoch: 1,
    instanceId: uid(),
    instanceLease: uid(),
    jobEpoch: 1,
    jobId: uid(),
    jobLease: uid(),
    ownerEpoch: 1,
    runId: uid(),
    writerEpoch: 1,
  }
  const data = {
    allocationId,
    candidateId: uid(),
    deadline: 1200000,
    engine: 'codex',
    idleDestroySeconds: 0,
    instanceExpiresAt: 90000,
    jobExpiresAt: 120000,
    mountId: uid(),
    provider: 'fast',
    resourceKey: uid(),
    reuse: false,
    revision: 1,
    saveReserveSeconds: 60,
    scope: digest('scope'),
    state: 'creating',
    suiteId: 'E3',
    synthetic: true,
    ticket,
    timeoutSeconds: 1200,
    workspaceId: uid(),
  }
  const signature = createHmac('sha256', digest('node key')).update(JSON.stringify(data)).digest('hex')
  return { ...data, signature } as RuntimeGrant
}

test('Fast rehearsal only hands off a verified local guest within the work window', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mira-fast-reserve-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const plan = grant('mira-fast-reserve')
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const opening = rehearsalFast(plan, () => root)
  now = plan.deadline - plan.saveReserveSeconds * 1000
  assert.equal(await opening, 'unallocated')
  assert.deepEqual(readdirSync(root), [])

  now = 0
  const ready = rehearsalFast(grant('mira-fast-ready'), () => root)
  now = plan.deadline - plan.saveReserveSeconds * 1000 - 1
  const resource = await ready
  assert.ok(resource !== 'unallocated')
  assert.equal(resource.root, root)
  assert.equal(await resource.stop(), true)
  assert.ok(!existsSync(root))
})

test('Fast rehearsal keeps missing allocation evidence and invalid clocks pending', async (t) => {
  const plan = grant('mira-fast-reserve')
  const pending = { status: 409, message: '资源待核对' }
  let now = 10
  t.mock.method(Date, 'now', () => now)
  const missing = rehearsalFast(plan, () => {
    throw Error('no reservation')
  })
  now = plan.deadline - plan.saveReserveSeconds * 1000
  await assert.rejects(missing, pending)
  now = 0
  const tooLong = rehearsalFast({ ...plan, deadline: plan.deadline + 1 }, () => 'unconfirmed')
  now = plan.deadline - plan.saveReserveSeconds * 1000 + 1
  await assert.rejects(tooLong, pending)
  for (const invalid of [NaN, Infinity, 9]) {
    now = 10
    const badClock = rehearsalFast(plan, () => 'unconfirmed')
    now = invalid
    await assert.rejects(badClock, pending)
  }
})

test('SA17/18 · dual lease remains valid through minute 20 only when both grants are renewed', () => {
  let now = 0
  const plan = grant()
  checkGrant(plan, 'node key', now)
  const clock = runtimeWindow(plan, () => now)
  for (now = 30000; now < 1200000; now += 30000) {
    clock.update({
      jobExpiresAt: Math.min(now + 120000, plan.deadline),
      instanceExpiresAt: Math.min(now + 90000, plan.deadline),
    })
    assert.equal(clock.permitted(true), true)
    assert.equal(clock.permitted(false), now < 1140000)
  }
  assert.equal(clock.permitted(true), false)
  assert.throws(() => clock.update({ jobExpiresAt: now + 1000, instanceExpiresAt: now + 1000 }))
  now = 90000
  const stale = runtimeWindow(plan, () => now)
  assert.equal(stale.permitted(true), false)
  assert.throws(() => stale.update({ jobExpiresAt: 110000, instanceExpiresAt: 90000 }))
  assert.throws(() => checkGrant({ ...plan, suiteId: 'E4' }, 'node key', 0))
  assert.throws(() => checkGrant({ ...plan, ticket: { ...plan.ticket, instanceEpoch: 2 } }, 'node key', 0))
  assert.throws(() => checkGrant(plan, 'other node key', 0))
  assert.throws(() => checkGrant(plan, 'node key', 90000))
})

test('T46 · independent grants match the node protocol and reject malformed workload keys', () => {
  const { signature, ...body } = grant()
  const reordered = {
    ...body,
    ticket: Object.fromEntries(Object.entries(body.ticket).reverse()) as typeof body.ticket,
  }
  assert.equal(grantSignature(reordered, digest('node key')), signature)
  assert.notEqual(grantSignature({ ...body, deadline: 1200010 }, digest('node key')), signature)
  assert.throws(() => grantSignature(body, ''))
})

test('T17 · generation uses the signed work window, bounded by changed cloud expiry and save reserve', () => {
  let now = 0
  const plan = grant()
  const clock = runtimeWindow(plan, () => now)
  assert.equal(clock.remaining(), 1140000)
  clock.limit(600000)
  assert.equal(clock.remaining(), 540000)
  assert.throws(() => clock.limit(601000))
  now = 90000
  assert.throws(() => clock.remaining())
  const renewed = runtimeWindow(plan, () => now)
  now = 0
  renewed.limit(600000)
  for (now = 60000; now <= 540000; now += 60000) {
    renewed.update({
      jobExpiresAt: Math.min(now + 120000, 600000),
      instanceExpiresAt: Math.min(now + 90000, 600000),
    })
    if (now < 540000) assert.equal(renewed.remaining(), 540000 - now)
    else {
      assert.throws(() => renewed.remaining())
      assert.equal(renewed.permitted(true), true)
    }
  }
})

test('T36 · an expired task can transfer cleanup rights, never admission for a new execution', () => {
  const { signature: _, ...body } = grant()
  const request = { requestId: uid(), resourceKey: body.resourceKey, ownerEpoch: 1, expectedRevision: 2 }
  const actor = 'replacement node'
  const recovery = {
    ...body,
    provider: 'aliyun' as const,
    suiteId: 'E1' as const,
    state: 'pending' as const,
    ticket: { ...body.ticket, jobEpoch: 2, instanceEpoch: 2 },
    deadline: 100,
    jobExpiresAt: 121000,
    instanceExpiresAt: 91000,
  }
  const plan = { ...recovery, signature: grantSignature(recovery, digest(actor)) }
  checkReclaim(plan, request, actor, 1000)
  assert.throws(() => checkReclaim(plan, request, actor, 91000))
  assert.throws(() => checkReclaim(plan, request, 'old node', 1000))
  assert.throws(() => checkReclaim(plan, { ...request, ownerEpoch: 2 }, actor, 1000))
  assert.throws(() => checkReclaim(plan, { ...request, resourceKey: uid() }, actor, 1000))
  assert.throws(() => checkGrant(plan as unknown as RuntimeGrant, actor, 0))
  const crossed = { ...recovery, ticket: { ...recovery.ticket, jobEpoch: 1 } }
  assert.throws(() =>
    checkReclaim({ ...crossed, signature: grantSignature(crossed, digest(actor)) }, request, actor, 1000),
  )
  const regular = { ...body, ticket: recovery.ticket }
  assert.throws(() => checkGrant({ ...regular, signature: grantSignature(regular, digest(actor)) }, actor, 0))
})
