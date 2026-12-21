import test from 'node:test'
import assert from 'node:assert/strict'
import { type StaffDelivery } from '@mira/domain/staff'
import type { StaffHandover, StaffPerformance } from '@mira/contracts/staff'
import { manage as manageBilling } from '../../../src/modules/billing/billing-admin.ts'
import { denied, setup } from '../../helpers/employees.ts'

test('产品 11 · 10 件验收，8 件首次通过，2 件返工后通过。费用归原事项，个人与岗位分账', async (t) => {
  const f = setup(
    t,
    async (g) => {
      g.usage?.(20, 5)
      return { text: '已核对', tokens: 25 }
    },
    true,
  )
  const u = f.invite(),
    staff = f.hire({ dispatchers: [u] })
  const stats = (lane = 'post', as = f.user) =>
    f.call({ op: 'performance', staff, lane }, as) as StaffPerformance
  assert.equal(stats().total, 0)
  for (let i = 0; i < 10; i++) {
    const id = f.act(f.task(staff, { title: '事项' + i }))
    let c = await f.run(staff, id)
    if (i >= 8) {
      f.update(c, { op: 'run', text: '补做后再次交付', agent: f.agent })
      c = await f.run(staff, id)
    }
    f.update(c, { op: 'close', note: '人工验收通过' })
  }
  const id = f.act(f.task(staff, { lane: 'personal', title: '私人标题甲' }), u)
  f.update(await f.run(staff, id, u), { op: 'close', note: '本人核验' }, u)
  const work = stats()
  assert.equal(work.total, 10)
  assert.equal(work.completed, 10)
  assert.equal(work.reviewed, 10)
  assert.equal(work.firstPassed, 8)
  assert.equal(work.firstPassRate, 80)
  assert.equal(work.passRate, 100)
  assert.equal(work.takeoverRate, 0)
  assert.equal(work.cost, 3.6)
  assert.equal(work.unitCost, 0.36)
  assert.equal(work.items.filter((i) => i.cost === 0.6).length, 2)
  assert.equal(work.unpriced, false)
  assert.equal('savedMinutes' in work, false)
  assert.equal(stats('personal').total, 0)
  assert.equal(stats('personal', u).cost, 0.3)
  assert.equal(stats('personal', u).total, 1)
  assert.doesNotMatch(JSON.stringify(work), /私人标题甲/)
  assert.throws(() => stats('post', u), denied)
  const { team, me } = f.db.space(f.user, f.team)
  manageBilling(f.db, team, me, {
    op: 'baseline.save',
    id: staff,
    minutes: 30,
    hourly: 60,
    reviewMinutes: 5,
    sample: 20,
    from: Date.now() - 86400000,
    to: Date.now() - 1000,
    reason: '人工计时基线',
  })
  assert.equal(stats().savedMinutes, 250)
  assert.equal('savedMinutes' in stats('personal', u), false)
  const manual = f.act(f.task(staff, { due: Date.now() + 30000 }))
  f.jobs.staff.tick(f.get(staff, manual).deadline + 1)
  f.update(f.get(staff, manual), { op: 'take' })
  f.update(f.get(staff, manual), { op: 'close', note: '人工另行处理' })
  assert.equal(stats().overdue, 1)
  assert.equal(stats().takeovers, 1)
  assert.equal(stats().takeoverRate, 9.09)
  assert.equal(stats().passRate, 90.91)
})

test('SEC-02 · 进度与结论不带岗位明细、原文、文件和操作，额外接收人不能接管和导出', async (t) => {
  const f = setup(t, async () => ({ text: '底价标记 4512', tokens: 2 }))
  const reader = f.invite(),
    judge = f.invite(),
    supervisor = f.invite(),
    unrelated = f.invite()
  const staff = f.hire({ dispatchers: [reader], manager: supervisor })
  const recipients = [
    { id: reader, level: 'progress' },
    { id: judge, level: 'conclusion' },
  ]
  const req = f.task(staff, {
    title: '保密订单',
    text: '敏感工作说明',
    files: [{ name: '绝密.txt', text: '机密文件' }],
    recipients,
  })
  assert.throws(() => f.act({ ...req, lane: 'personal' }), denied)
  assert.throws(() => f.act({ ...req, recipients: [{ id: judge, level: 'detail' }] }), /进度或结论/)
  assert.throws(() => f.act({ ...req, recipients: [{ id: staff, level: 'progress' }] }))
  assert.throws(() => f.act(req, supervisor), denied)
  const id = f.act(req)
  const j = f.jobs.staff.job(f.jobs.staff.caseFile(f.team, id), f.get(staff, id).job!)
  const authority = f.jobs.staff.context(j).authority
  assert.equal(authority.employeeId, staff)
  assert.equal(authority.caseId, id)
  assert.equal(authority.jobId, j.id)
  assert.equal(authority.lane, 'post')
  assert.equal(authority.until, req.deadline)
  assert.deepEqual(
    authority.recipients.filter((r) => r.level !== 'detail'),
    recipients,
  )
  const delivery = (as: string) => f.call({ op: 'delivery', id, staff }, as) as StaffDelivery
  assert.equal(delivery(reader).status, 'working')
  const c = await f.run(staff, id)
  assert.equal(c.outputs[0].answer, '底价标记 4512')
  f.update(c, { op: 'close', note: '核验原始底价 4512' })
  const closed = f.get(staff, id)
  assert.throws(() => f.update(closed, { op: 'deliver', recipients, conclusion: '底价 4512' }), /结论/)
  assert.throws(
    () =>
      f.update(
        closed,
        { op: 'deliver', recipients: [...recipients, { id: unrelated, level: 'progress' }] },
        supervisor,
      ),
    denied,
  )
  f.update(closed, { op: 'deliver', recipients, conclusion: '核对通过' }, supervisor)
  assert.equal(delivery(reader).conclusion, undefined)
  assert.equal(delivery(judge).conclusion, '核对通过')
  assert.equal(f.board(undefined, judge).roster.length, 0)
  for (const who of [reader, judge]) {
    const view = f.board(undefined, who)
    assert.equal(view.deliveries?.length, 1)
    assert.doesNotMatch(
      JSON.stringify([delivery(who), view]),
      /4512|绝密|保密订单|敏感工作说明|机密文件|核验原始|access|proof/,
    )
    assert.throws(() => f.get(staff, id, who), denied)
    assert.throws(() => f.update(closed, { op: 'take' }, who), denied)
    assert.throws(() => f.call({ op: 'performance', staff, lane: 'post', export: true }, who), denied)
    assert.throws(() => f.jobs.artifact(who, { op: 'artifact', team: f.team, id: j.id, index: 0 }), denied)
  }
  assert.throws(() => delivery(unrelated), denied)
  f.db.execute(f.user, { op: 'member.remove', team: f.team, id: judge })
  f.db.execute(judge, {
    op: 'team.join',
    team: f.team,
    code: f.db.execute(f.user, { op: 'invite', team: f.team, role: 'member' }),
  })
  assert.throws(() => delivery(judge), denied)
  f.update(f.get(staff, id), { op: 'deliver', recipients: [] })
  assert.throws(() => delivery(reader), denied)
  assert.equal(f.board(undefined, reader).deliveries?.length, 0)
})

test('SEC-02/03 · 换主管只移交清单中的岗位事项、计划和岗位记忆，变更后的预览必须重做', async (t) => {
  const f = setup(t),
    old = f.invite(),
    next = f.invite(),
    client = f.invite()
  const staff = f.hire({ manager: old, dispatchers: [client] })
  const assigned = await f.run(staff, f.act(f.task(staff, { title: '获准接手' }), old), old)
  const other = await f.run(staff, f.act(f.task(staff, { title: '未授权事项乙' }), old), old)
  const personal = await f.run(
    staff,
    f.act(f.task(staff, { lane: 'personal', title: '私人标题', text: '私人正文' }), client),
    client,
  )
  const memo = f.act({ op: 'remember', staff, lane: 'post', text: '获准记忆' }, old)
  f.act(
    {
      op: 'remember',
      staff,
      lane: 'post',
      text: '跟随原交付物一起封存',
      fromCase: assigned.id,
      fromJob: assigned.job,
    },
    old,
  )
  f.act({ op: 'remember', staff, lane: 'post', text: '隐藏的岗位记忆' }, old)
  f.act({ op: 'remember', staff, lane: 'personal', text: '原主管的私人习惯' }, old)
  const plan = f.act(
    {
      op: 'plan',
      staff,
      agent: f.agent,
      title: '原主管计划',
      text: '核对进度',
      repeat: 'daily',
      time: '09:00',
      hours: 6,
    },
    old,
  )
  f.act(
    {
      op: 'plan',
      staff,
      agent: f.agent,
      title: '不交接的计划',
      text: '只限管理员',
      repeat: 'daily',
      time: '10:00',
      hours: 6,
    },
    old,
  )
  const preview = () => f.call({ op: 'handoverPreview', staff, manager: next }) as StaffHandover
  const before = preview()
  assert.doesNotMatch(JSON.stringify(before), /私人标题|私人正文|私人习惯|跟随原交付物一起封存/)
  const handover = {
    op: 'handover',
    id: staff,
    manager: next,
    rev: 2,
    cases: [assigned.id],
    memories: [memo],
    plans: [plan],
    stamp: before.stamp,
  }
  assert.throws(() => f.act(handover, old), denied)
  assert.throws(() => f.act({ ...handover, cases: [personal.id] }), denied)
  f.update(assigned, { op: 'note', note: '新进展' }, old)
  assert.throws(() => f.act(handover), /范围已变化/)
  assert.ok(f.get(staff, assigned.id, old))
  f.act({ ...handover, stamp: preview().stamp })
  assert.throws(() => f.get(staff, assigned.id, old), denied)
  assert.throws(() => f.get(staff, other.id, next), denied)
  assert.throws(() => f.get(staff, personal.id, next), denied)
  assert.throws(() => f.get(staff, personal.id, f.user), denied)
  const view = f.board(staff, next)
  assert.doesNotMatch(JSON.stringify(view), /私人|未授权事项乙|隐藏的岗位记忆|不交接的计划/)
  assert.deepEqual(
    view.cases.map((v) => v.id),
    [assigned.id],
  )
  assert.equal(view.roster[0].open, 1)
  assert.equal(view.roster[0].attention, 1)
  assert.equal(f.db.state(next, f.team).badge?.staff, 1)
  assert.deepEqual(
    view.plans.map((v) => [v.id, v.active]),
    [[plan, false]],
  )
  assert.deepEqual(
    view.memories.map((v) => v.text),
    ['获准记忆'],
  )
  assert.equal(f.get(staff, assigned.id, next).outputs[0].hidden, true)
  assert.throws(
    () =>
      f.update(
        f.get(staff, assigned.id, next),
        { op: 'run', agent: f.agent, text: '沿用', previous: assigned.job },
        next,
      ),
    /已封存/,
  )
  f.update(f.get(staff, assigned.id, next), { op: 'run', agent: f.agent, text: '按新授权复核' }, next)
  assert.equal((await f.run(staff, assigned.id, next)).outputs.at(-1)?.answer, '完成草案 按新授权复核')
  assert.equal((f.call({ op: 'performance', staff, lane: 'post' }, next) as StaffPerformance).total, 1)
  assert.throws(
    () =>
      f.act(
        {
          op: 'remember',
          staff,
          lane: 'post',
          fromCase: personal.id,
          fromJob: personal.job,
          text: '转换私人材料',
        },
        next,
      ),
    denied,
  )
})
