import test from 'node:test'
import assert from 'node:assert/strict'
import { uid } from '../../../src/domain/core.ts'
import { confirmEmployeeTrial } from '../../../../../tests/helpers/employee-trial.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import { denied, setup } from '../../helpers/employees.ts'

test('试岗也走双人审批，数字员工和普通成员不计入两位有资格的发布人', async (t) => {
  const f = setup(t)
  const staff = f.act(f.profile)
  const policy = () => f.db.execute(f.user, { team: f.team, op: 'policy.update', approveTasks: true })
  assert.throws(policy, /发布人|审核人/)
  f.invite()
  assert.throws(policy, /发布人|审核人/)
  const publisher = f.invite('publisher')
  policy()
  let approvals = 0
  await confirmEmployeeTrial(
    f.call,
    staff,
    f.agent,
    (item) => {
      if (item.jobStatus === 'approval') {
        const action = { team: f.team, op: 'approve', id: item.job }
        assert.throws(() => f.jobs.update(f.user, action), denied)
        f.jobs.update(publisher, action)
        approvals++
      }
      f.jobs.pump()
    },
    5000,
  )
  assert.equal(approvals, 1)
  assert.equal(f.prompts.length, 1)
  assert.equal(f.board(staff).activationReason, '')
  f.act({ op: 'status', staff, rev: 1, status: 'active' })
})

test('试岗助手按指定的实际时限轮询，超时不自动确认', async () => {
  const actions: string[] = []
  await assert.rejects(
    confirmEmployeeTrial(
      (x) => {
        actions.push(x.op)
        return x.op === 'create' ? { id: 'case' } : { status: 'working' }
      },
      'staff',
      'agent',
      undefined,
      40,
    ),
    /试岗超时/,
  )
  assert.deepEqual(actions.slice(0, 2), ['create', 'detail'])
  assert.ok(!actions.includes('confirmTrial'))
})

test('SEC-02/05 · 模拟模型未获岗位授权时试岗零调用，通过试岗也不扩大个人资料外发范围', async (t) => {
  // Only the provider classification changes. Runtime.generate remains the in-memory stub.
  const f = setup(t, undefined, false, true),
    client = f.invite()
  const staff = f.act({ ...f.profile, dispatchers: [client] })
  const trial = () => confirmEmployeeTrial(f.call, staff, f.agent, () => f.jobs.pump())
  await assert.rejects(trial, /试岗外发被拒/)
  assert.equal(f.prompts.length, 0)
  assert.throws(() => f.act({ op: 'status', staff, status: 'active', rev: 1 }), denied)
  const authorize = (rev: number, personal: boolean) =>
    egressApi(f.db, f.user, {
      op: 'save',
      team: f.team,
      rev,
      target: 'local',
      agents: [f.agent],
      confirm: true,
      fields: ['question', 'staff', 'skills', 'knowledge', ...(personal ? ['personal'] : [])],
      until: Date.now() + 60000,
    })
  authorize(0, false)
  await trial()
  f.act({ op: 'status', staff, status: 'active', rev: 1 })
  assert.equal(f.prompts.length, 1)
  const send = () => f.act(f.task(staff, { lane: 'personal', text: '虚构的委托材料' }), client)
  assert.equal((await f.run(staff, send(), client)).status, 'failed')
  assert.equal(f.prompts.length, 1)
  authorize(1, true)
  assert.equal((await f.run(staff, send(), client)).status, 'review')
  assert.equal(f.prompts.length, 2)
  const queued = send()
  egressApi(f.db, f.user, { op: 'disable', team: f.team, rev: 2, target: 'local' })
  assert.equal((await f.run(staff, queued, client)).status, 'failed')
  assert.equal(f.prompts.length, 2)
})

test('问题 11 · 试岗必须是同工号的真实交付，核验前不能上岗、用工具或启用计划', async (t) => {
  const f = setup(t),
    supervisor = f.invite(),
    outsider = f.invite()
  const staff = f.act({ ...f.profile, manager: supervisor, dispatchers: [outsider] })
  const other = f.act({ ...f.profile, name: '小财' })
  const start = { op: 'status', staff, status: 'active', rev: 1 }
  const plan = {
    op: 'plan',
    staff,
    agent: f.agent,
    title: '核查',
    text: '办理',
    repeat: 'daily',
    time: '08:30',
    hours: 4,
  }
  assert.throws(() => f.act({ ...start, trial: { by: f.user } }), /试岗/)
  assert.throws(() => f.act(plan), denied)
  assert.throws(() => f.act(f.task(staff, { lane: 'personal' })), denied)
  assert.throws(
    () => f.act(f.task(staff, { operation: { service: 'mock', cap: 'check', args: {} } })),
    /试岗/,
  )
  assert.match(f.board(staff).activationReason!, /试岗/)
  const id = f.act(f.task(staff), supervisor)
  const pending = f.get(staff, id, supervisor)
  assert.equal(f.board(staff, supervisor).pendingTrial, undefined)
  assert.throws(() =>
    f.update(pending, { op: 'confirmTrial', job: pending.job, note: '还没运行' }, supervisor),
  )
  const c = await f.run(staff, id, supervisor)
  assert.equal(f.board(staff, supervisor).pendingTrial, id)
  assert.ok(c.outputs[0].answer)
  assert.throws(() => f.act(start), denied)
  const confirmation = { op: 'confirmTrial', job: c.job, note: '交付要求已满足' }
  assert.throws(() => f.update(c, { ...confirmation, staff: other }), denied)
  assert.throws(() => f.update(c, { ...confirmation, job: uid() }), /交付物/)
  assert.throws(() => f.update(c, confirmation, outsider), denied)
  assert.throws(() => f.act({ ...start, staff: other, caseId: id, job: c.job }), denied)
  f.update(c, confirmation, supervisor)
  assert.throws(() => f.update(c, confirmation, supervisor), /已更新/)
  const receipt = f.get(staff, id).confirmation!
  assert.equal(receipt.by, supervisor)
  assert.equal(receipt.staff, staff)
  assert.equal(receipt.job, c.job)
  assert.equal(receipt.v, 1)
  assert.ok(receipt.at >= c.created)
  assert.throws(() => f.act(start, supervisor), denied)
  assert.throws(() => f.act(plan), denied)
  assert.equal(f.board(staff).activationReason, '')
  assert.equal(f.board(staff).pendingTrial, undefined)
  f.act(start)
  assert.ok(f.act(plan))
  assert.equal(f.board(staff).cases.length, 0)
  assert.equal(f.board(staff).trials?.length, 1)
  assert.equal(f.board(staff, outsider).trials?.length, 0)
  f.act({ ...f.profile, id: staff, rev: 2, manager: supervisor, duties: '改为复核另一类事项' })
  assert.equal(f.board(staff).roster.find((e) => e.id === staff)?.status, 'trial')
  assert.equal(f.board(staff).plans[0].active, false)
  assert.throws(() => f.act({ ...start, rev: 3 }), /试岗/)
  assert.throws(() => f.update(f.get(staff, id), confirmation))
  await confirmEmployeeTrial(f.call, staff, f.agent, () => f.jobs.pump())
  f.act({ ...start, rev: 3 })
  assert.equal(f.board(staff).plans[0].active, false)
})
