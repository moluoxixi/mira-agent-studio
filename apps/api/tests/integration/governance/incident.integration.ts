import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { incidentApi, incidentTodos, tickIncident } from '../../../src/modules/governance/incident.ts'
import { assertActive } from '../../../src/modules/operations/business-policy.ts'
import { businessApi } from '../../../src/modules/operations/operations.ts'
import { emitEvent } from '../../../src/modules/logs/logs-data.ts'
import { uid } from '../../../src/domain/core.ts'
import type { Action } from '@mira/domain/types'
import type { IncidentDetail } from '@mira/domain/incident'

function setup(t: TestContext) {
  const store = new Store(':memory:', () => [
    { provider: 'local', name: '验收', ready: true, context: 8192, id: 'local' },
  ])
  const owner = store.onboard().user,
    team = store.profile(owner).teams[0].id
  const invite = (role: string) => {
    const member = store.onboard().user
    store.execute(member, { team, op: 'team.join', code: store.execute(owner, { team, op: 'invite', role }) })
    return member
  }
  const reviewer = invite('publisher'),
    member = invite('member')
  const jobs = new Jobs(
    new Runtime(store, async () => {
      throw new Error('演练无需模型')
    }),
  )
  t.after(async () => {
    await jobs.close()
    store.db.close()
  })
  const call = (x: Action, who = owner) => incidentApi(store, who, { team, ...x })
  function change(d: IncidentDetail, op: string, x: Record<string, unknown> = {}, who = owner) {
    return call({ id: d.id, op, rev: d.rev, proof: 'AC-239', ...x }, who).detail!
  }
  const read = (id: string, who = owner) => call({ op: 'detail', id }, who).detail!
  const space = () => store.space(owner, team).team
  const todos = (as: string) => incidentTodos(store, space(), store.space(as, team).me)
  return { store, owner, team, jobs, reviewer, member, call, change, read, space, todos }
}
test('异常处置演练按请求去重，三类去向、副本、复核、恢复和结案可追溯，演练不改变真实授权', (t) => {
  const { store, team, space, call, change, todos, owner } = setup(t)
  const nonce = uid()
  let item = call({ op: 'drill', nonce }).detail!
  assert.equal(item.id, call({ op: 'drill', nonce }).detail?.id)
  assert.deepEqual(item.totals, { delivered: 1, blocked: 1, unknown: 1 })
  assert.equal(item.pending, 1)
  assert.equal(todos(owner).length, 1)
  item = change(item, 'claim')
  const scope = { kind: 'staff', key: 'drill-staff' }
  item = change(item, 'pause', scope)
  assert.equal(item.paused, 1)
  assert.equal(space().business?.stops.length || 0, 0)
  assert.throws(() => change(item, 'restore', scope), /复核/)
  assert.throws(() => change(item, 'submit', { finding: 'fixed' }), /去向/)
  const unknown = item.destinations.find((f) => f.route === 'unknown')!.id
  item = change(item, 'resolve', { fact: unknown, route: 'blocked' })
  const copy = item.destinations.find((f) => f.copy === 'pending')!.id
  item = change(item, 'copy', { fact: copy, state: 'contacted' })
  assert.equal(item.pending, 1)
  item = change(item, 'copy', { fact: copy, state: 'confirmed' })
  item = change(item, 'submit', { finding: 'fixed' })
  item = change(item, 'review', { approve: true })
  assert.throws(() => change(item, 'close'), /通知/)
  item = change(item, 'restore', scope)
  item = change(item, 'notify', { notice: 'protection' })
  item = change(item, 'close')
  assert.equal(item.stage, 'closed')
  assert.equal(todos(owner).length, 0)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM incidentHolds WHERE team=?').get(team)?.n, 0)
  assert.equal(call({ op: 'list' }).items.length, 1)
})
test('重复外发只告警一次，限制一个工号不影响同助手其他工号，复核后方可恢复', async (t) => {
  const { store, team, space, jobs, call, change, read, todos, reviewer, owner, member } = setup(t)
  const agent = space().agents[0].id
  const hire = (name: string) =>
    (
      jobs.staff.handle(owner, {
        team,
        op: 'profile',
        stamp: store.state(owner, team).staffStamp,
        name,
        title: '采购',
        department: '门店',
        duties: '核对进度',
        manager: owner,
        agents: [agent],
      }) as { id: string }
    ).id
  const first = hire('甲'),
    other = hire('乙')
  for (let i = 0; i < 2; i++)
    emitEvent(store, team, {
      kind: 'audit',
      source: 'egress',
      action: 'send',
      staff: first,
      actor: first,
      call: 'out-1',
      status: 'denied',
      delivery: 'blocked',
      target: 'test-endpoint',
      fields: ['order', '不可见字段'],
    })
  tickIncident(store)
  tickIncident(store)
  const list = call({ op: 'list' }).items
  assert.equal(list.length, 1)
  assert.equal(list[0].totals.blocked, 1)
  let item = read(list[0].id)
  assert.deepEqual(item.rules, ['outbound'])
  assert.ok(!JSON.stringify(item).includes('不可见字段'))
  assert.throws(() => read(item.id, member))
  assert.throws(() => read(item.id, reviewer))
  const old = item
  item = change(item, 'claim')
  assert.throws(() => change(old, 'claim'), /变化/)
  const scope = { kind: 'staff', key: first }
  item = change(item, 'pause', scope)
  assert.throws(() => assertActive(space(), agent, first), /停用/)
  assert.doesNotThrow(() => assertActive(space(), agent, other))
  await assert.rejects(
    businessApi(store, owner, {
      team,
      op: 'resume',
      ...scope,
      reason: '日常恢复',
      rev: space().business?.revision,
    }),
    /异常处置/,
  )
  assert.throws(() => change(item, 'submit', { finding: 'fixed', reviewer: owner }), /另一位/)
  item = change(item, 'submit', { finding: 'fixed', reviewer })
  assert.equal(todos(reviewer).length, 1)
  assert.equal(todos(owner).length, 0)
  assert.throws(() => change(item, 'review', { approve: true }), /复核/)
  assert.equal(change(item, 'review', { approve: true }, reviewer), undefined)
  assert.throws(() => read(item.id, reviewer))
  item = read(item.id)
  item = change(item, 'restore', scope)
  assert.equal(item.stage, 'restored')
  assert.doesNotThrow(() => assertActive(space(), agent, first))
  assert.equal(todos(reviewer).length, 0)
  assert.equal(todos(owner).length, 1)
})
test('规则按时间和人员累计，允许后重置连续拒绝，迟到回执只更新原记录', (t) => {
  const { store, team, call, owner, member, read } = setup(t)
  call({ op: 'settings', rev: 0, minutes: 2, bulk: 3, denials: 2, outbound: 4 })
  assert.throws(() => call({ op: 'settings', rev: 0 }), /规则已变更/)
  for (const status of ['denied', 'done', 'denied'] as const)
    emitEvent(store, team, { actor: owner, kind: 'audit', source: 'access', action: '策略决定', status })
  assert.equal(call({ op: 'list' }).items.length, 0)
  emitEvent(store, team, {
    actor: owner,
    kind: 'audit',
    source: 'access',
    action: '策略决定',
    status: 'denied',
  })
  const id = emitEvent(store, team, {
    actor: member,
    kind: 'audit',
    source: 'export',
    action: '导出日志',
    count: 3,
    status: 'allowed',
    delivery: 'unknown',
  })
  const alerts = call({ op: 'list' }).items
  assert.equal(alerts.length, 2)
  const bulk = alerts.find((a) => a.rules.includes('bulk'))!
  assert.equal(bulk.totals.unknown, 1)
  emitEvent(store, team, {
    actor: member,
    kind: 'audit',
    source: 'export',
    status: 'done',
    delivery: 'confirmed',
    corrects: id,
  })
  const result = read(bulk.id)
  assert.deepEqual(result.totals, { delivered: 1, blocked: 0, unknown: 0 })
  assert.equal(result.pending, 1)
  assert.equal(result.destinations.length, 1)
  assert.equal(result.destinations[0].count, 3)
})
