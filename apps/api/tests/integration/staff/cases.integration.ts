import test from 'node:test'
import assert from 'node:assert/strict'
import { uid } from '../../../src/domain/core.ts'
import type { StaffHandover } from '@mira/contracts/staff'
import { manage as manageBilling } from '../../../src/modules/billing/billing-admin.ts'
import { denied, setup } from '../../helpers/employees.ts'

test('交办去重，定时执行，单据跨轮跟进，人工核验结案与重开', async (t) => {
  const f = setup(t),
    staff = f.hire()
  const req = f.task(staff)
  const id = f.act(req)
  assert.equal(f.act(req), id)
  assert.throws(() => f.act({ ...req, text: '不同输入' }), /重复提交/)
  const c = await f.run(staff, id)
  assert.equal(f.prompts.length, 1)
  assert.equal(c.status, 'review')
  assert.throws(() => f.update(c, { op: 'close', note: '' }))
  const when = Date.now() + 3000
  f.update(c, { op: 'wait', remindAt: when, note: '等供应商' })
  assert.throws(() => f.update(c, { op: 'close', note: '抢先' }), /已更新/)
  assert.equal(f.get(staff, id).status, 'waiting')
  f.jobs.staff.tick(when)
  f.jobs.staff.tick(when + 1)
  const reminded = f.get(staff, id)
  assert.equal(reminded.events.filter((ev) => ev.action.includes('提醒时间')).length, 1)
  f.update(reminded, { op: 'run', agent: f.agent, text: '核对第 2 版' })
  const follow = await f.run(staff, id)
  assert.equal(follow.outputs.length, 2)
  f.update(follow, { op: 'close', note: '回执版本 2，采购员确认' })
  assert.equal(f.board(staff).roster[0].open, 0)
  f.update(f.get(staff, id), { op: 'reopen', note: '发现冲突', deadline: Date.now() + 60000 })
  const resumed = f.get(staff, id)
  assert.equal(resumed.status, 'review')
  f.jobs.staff.tick(resumed.deadline + 1)
  f.jobs.staff.tick(resumed.deadline + 1000)
  assert.equal(f.get(staff, id).events.filter((e) => e.action.includes('超时')).length, 1)
})

test('员工之间协办须接单，仅转交明确填写的内容和回执', async (t) => {
  const f = setup(t),
    u = f.invite()
  const a = f.hire(),
    b = f.hire({ name: '小财', manager: u })
  const c = await f.run(a, f.act(f.task(a, { text: '私密原单' })))
  const offer = {
    op: 'offer',
    target: b,
    title: '请对账',
    text: '可共享的金额',
    deadline: Date.now() + 60000,
  }
  f.update(c, offer)
  const child = f.get(a, c.id).child!
  assert.throws(() => f.get(a, c.id, u), denied)
  assert.ok(!JSON.stringify(f.get(b, child, u)).includes('私密原单'))
  assert.equal(f.get(b, child, u).status, 'offered')
  f.update(f.get(b, child, u), { op: 'accept', agent: f.agent }, u)
  const done = await f.run(b, child, u)
  assert.throws(() => f.update(done, { op: 'close', note: '财务明细' }, u))
  f.update(done, { op: 'close', note: '财务明细', receipt: '已核对' }, u)
  const parent = f.get(a, c.id)
  assert.equal(parent.status, 'review')
  assert.equal(parent.events.at(-1)?.note, '已核对')
  assert.ok(!JSON.stringify(parent).includes('财务明细'))
  f.update(parent, offer)
  f.update(f.get(a, c.id), { op: 'withdraw' })
  assert.equal(f.get(a, c.id).child, undefined)
})

test('岗位操作授权需同时满足版本、明确确认和参数白名单，审批不可借用数字身份自批', async (t) => {
  const f = setup(t),
    pub = f.invite('publisher')
  const agent = f.space.agents[4].id
  const s = f.space.services[1]
  const g = { service: s.id, cap: s.allowed[0] }
  const staff = f.hire({ agents: [agent], tools: [{ ...g, field: 'code', values: ['A01'] }] })
  const operation = { ...g, args: { code: 'A01' } }
  const req = f.task(staff, { agent, operation })
  assert.throws(() => f.act(req), /确认/)
  assert.throws(() => f.act({ ...req, operation: { ...g, args: { code: 'A02' } }, confirmed: true }), denied)
  assert.throws(
    () => f.act({ ...req, operation: { ...g, args: { code: 'A01', b: 2 } }, confirmed: true }),
    /定义不匹配/,
  )
  f.db.execute(f.user, { team: f.team, op: 'policy.update', approveTasks: true })
  const id = f.act({ ...req, confirmed: true })
  const j = f.get(staff, id).job
  assert.equal(f.get(staff, id).jobStatus, 'approval')
  assert.equal(f.jobs.list(pub, { op: 'list', team: f.team }).approvals[0].requestedBy, f.user)
  assert.throws(() => f.jobs.update(f.user, { op: 'approve', team: f.team, id: j }), denied)
  const { proof } = f.jobs.inspect(pub, { op: 'inspect', team: f.team, id: j })
  f.jobs.update(pub, { op: 'approve', team: f.team, id: j, proof })
  const c = await f.run(staff, id)
  assert.equal(c.status, 'review')
  assert.match(f.prompts[0], /纯牛奶/)
  f.db.execute(f.user, { team: f.team, op: 'policy.update', approveTasks: false })
  f.act({ ...f.profile, agents: [agent], id: staff, rev: 2 })
  assert.throws(() => f.act({ ...req, confirmed: true, nonce: uid() }), denied)
  assert.equal(f.get(staff, id).outputs[0].hidden, true)
})

test('运行中的任务被接管后中断推理，迟到的消息不能覆盖人工结案', async (t) => {
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const f = setup(t, async (g) => {
    started()
    await new Promise<void>((resolve) => g.signal.addEventListener('abort', () => resolve(), { once: true }))
    g.emit('迟到的输出')
    return { text: '迟到的输出', tokens: 3 }
  })
  const staff = f.hire(),
    id = f.act(f.task(staff))
  f.jobs.pump()
  await ready
  f.update(f.get(staff, id), { op: 'take' })
  f.update(f.get(staff, id), { op: 'close', note: '已人工办理' })
  await f.jobs.close()
  const c = f.get(staff, id)
  assert.equal(c.status, 'closed')
  assert.equal(c.outputs[0].status, 'cancelled')
  assert.equal(c.outputs[0].answer, undefined)
})

test('未接单先停用自动撤回，接单后可独立办理且不再发送回执', async (t) => {
  const f = setup(t),
    u = f.invite(),
    a = f.hire(),
    b = f.hire({ name: '小核', manager: u })
  const request = { op: 'offer', target: b, title: '请核单', text: '共享部分', deadline: Date.now() + 60000 }
  const parent = await f.run(a, f.act(f.task(a)))
  f.update(parent, request)
  const old = f.get(a, parent.id).child!
  f.act({ op: 'status', staff: a, rev: 2, status: 'paused' })
  assert.equal(f.get(b, old, u).status, 'cancelled')
  assert.equal(f.get(a, parent.id).child, undefined)
  f.act({ op: 'status', staff: a, rev: 3, status: 'active' })
  f.update(f.get(a, parent.id), request)
  const child = f.get(a, parent.id).child!
  f.update(f.get(b, child, u), { op: 'accept', agent: f.agent }, u)
  const awaiting = f.get(a, parent.id)
  assert.ok(awaiting.accepted)
  assert.throws(() => f.update(awaiting, { op: 'take' }), /先撤回协办/)
  f.update(awaiting, { op: 'withdraw' })
  const finished = await f.run(b, child, u)
  assert.equal(finished.parent, undefined)
  f.update(finished, { op: 'close', note: '私密独立记录' }, u)
  const latest = f.get(a, parent.id)
  assert.equal(latest.status, 'review')
  assert.doesNotMatch(JSON.stringify(latest), /私密独立记录/)
  assert.throws(() => f.update(latest, { op: 'close', note: '直接通过已封存结果' }), denied)
  f.update(latest, { op: 'take', note: '旧交付已封存，由主管另行核对' })
  f.update(f.get(a, parent.id), { op: 'close', note: '主管确认' })
})

test('岗位交接终止原协办回传授权，已接单方可独立办结', async (t) => {
  const f = setup(t),
    next = f.invite(),
    other = f.invite()
  const a = f.hire(),
    b = f.hire({ name: '小核', manager: other })
  const parent = await f.run(a, f.act(f.task(a)))
  f.update(parent, {
    op: 'offer',
    target: b,
    title: '请核单',
    text: '仅核对公开部分',
    deadline: Date.now() + 60000,
  })
  const child = f.get(a, parent.id).child!
  f.update(f.get(b, child, other), { op: 'accept', agent: f.agent }, other)
  const preview = f.call({ op: 'handoverPreview', staff: a, manager: next }) as StaffHandover
  f.act({ op: 'handover', id: a, manager: next, rev: 2, cases: [parent.id], stamp: preview.stamp })
  const assigned = f.get(a, parent.id, next)
  assert.equal(assigned.child, undefined)
  assert.equal(assigned.status, 'review')
  const done = await f.run(b, child, other)
  assert.equal(done.parent, undefined)
  assert.equal(done.status, 'review')
  f.update(done, { op: 'close', note: '只给原接单岗的记录', receipt: '不允许再回传的内容' }, other)
  const after = f.get(a, parent.id, next)
  assert.equal(after.rev, assigned.rev)
  assert.doesNotMatch(JSON.stringify(after), /不允许再回传的内容|只给原接单岗的记录/)
})

test('自愿审批与强制审批均需第二人，数字员工额度独立扣减且记忆变动使远期派单失效', async (t) => {
  const f = setup(t),
    publisher = f.invite('publisher'),
    staff = f.hire(),
    other = f.hire({ name: '另一位' })
  const { team, me } = f.db.space(f.user, f.team)
  manageBilling(f.db, team, me, {
    op: 'limit.save',
    scope: 'employee',
    period: 'day',
    target: staff,
    reason: '按独立工号限制每日调用',
    calls: 1,
    tokens: 0,
    rpm: 0,
    cost: 0,
    concurrent: 0,
  })
  const id = f.act(f.task(staff, { approval: true, reason: '请核查' }))
  const job = f.get(staff, id).job
  assert.throws(() => f.jobs.update(f.user, { op: 'approve', id: job, team: f.team }), denied)
  f.jobs.update(publisher, { op: 'approve', id: job, team: f.team })
  assert.equal((await f.run(staff, id)).status, 'review')
  const blocked = await f.run(staff, f.act(f.task(staff)))
  assert.equal(blocked.status, 'failed')
  assert.match(blocked.outputs[0].error!, /上限|额度|配额/)
  assert.equal((await f.run(other, f.act(f.task(other)))).status, 'review')
  const m = f.act({ op: 'remember', staff: other, lane: 'post', text: '原版本' })
  const distant = f.act(f.task(other, { due: Date.now() + 60000 }))
  f.jobs.pump()
  assert.equal(f.get(other, distant).jobStatus, 'scheduled')
  f.act({ op: 'remember', staff: other, lane: 'post', id: m, rev: 1, text: '新版本' })
  f.jobs.pump()
  assert.equal(f.get(other, distant).status, 'failed')
  assert.equal(f.prompts.length, 2)
})

test('继续办理仅可主动引用同一事项同一 Agent 的上轮结果，不重复附件和操作', async (t) => {
  const f = setup(t)
  const s = f.space.services[1]
  // This post edits a prior deliverable without performing a fresh lookup.
  // Give it an ordinary Agent with one optional tool, not the query-only example.
  const agent = String(
    f.db.execute(f.user, {
      op: 'agent.save',
      team: f.team,
      config: {
        ...f.space.agents[0].draft,
        name: '货架记录更正',
        skills: [],
        services: [{ id: s.id, caps: s.allowed }],
      },
    }),
  )
  f.db.execute(f.user, {
    op: 'agent.publish',
    team: f.team,
    id: agent,
    rev: 1,
    note: '允许更正原稿',
    audience: 'team',
  })
  const grant = { service: s.id, cap: s.allowed[0] }
  const staff = f.hire({ agents: [agent, f.agent], tools: [grant] })
  const operation = { ...grant, args: { code: 'A01' } }
  const first = await f.run(
    staff,
    f.act(
      f.task(staff, {
        agent,
        operation,
        confirmed: true,
        text: '货架编号 7743',
        files: [{ name: '交接.txt', text: '只对第一轮提供的附件' }],
      }),
    ),
  )
  const second = await f.run(staff, f.act(f.task(staff, { agent, text: '无关事项' })))
  const action = { op: 'run', agent, text: '更正数字', previous: first.job }
  assert.throws(() => f.update(second, action), /当前事项/)
  assert.throws(() => f.update(first, { ...action, agent: f.agent }), /不一致/)
  f.update(first, action)
  const next = await f.run(staff, first.id)
  assert.equal(next.outputs[1].continued, true)
  assert.equal(next.outputs[1].operation, undefined)
  assert.deepEqual(next.outputs[1].files, [])
  assert.match(f.prompts.at(-1)!, /完成草案 货架编号 7743/)
  assert.doesNotMatch(f.prompts.at(-1)!, /只对第一轮提供的附件|纯牛奶|无关事项/)
  f.update(next, { op: 'run', agent, text: '新一轮' })
  const standalone = await f.run(staff, first.id)
  assert.equal(standalone.outputs[2].continued, false)
  assert.doesNotMatch(f.prompts.at(-1)!, /7743|更正数字/)
  f.act({ ...f.profile, id: staff, rev: 2, agents: [agent] })
  assert.equal(f.board(staff).roster[0].status, 'trial')
  assert.throws(() => f.update(standalone, { ...action, previous: standalone.job }), /已封存|岗位状态已变化/)
})
