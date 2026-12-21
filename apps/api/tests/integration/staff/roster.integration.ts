import test from 'node:test'
import assert from 'node:assert/strict'
import { caseGroup } from '@mira/domain/staff'
import type { StaffHandover } from '@mira/contracts/staff'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'
import { denied, setup } from '../../helpers/employees.ts'

test('员工名册和首页按相同授权汇总，待处理、办理中和已结束互斥', async (t) => {
  const f = setup(t),
    member = f.invite(),
    other = f.invite()
  const first = f.hire({ dispatchers: [member, other] })
  const next = f.hire({ name: '小财' })
  const personal = f.act(f.task(first, { lane: 'personal' }), member)
  await f.run(first, personal, member)
  await f.run(first, f.act(f.task(first)))
  f.act(f.task(next, { due: Date.now() + 300000 }))
  for (const [who, open, pending] of [
    [f.user, 2, 1],
    [member, 1, 1],
    [other, 0, 0],
  ] as const) {
    const board = f.board(first, who)
    assert.equal(
      board.roster.reduce((n, e) => n + e.open, 0),
      open,
    )
    assert.equal(
      board.roster.reduce((n, e) => n + e.attention, 0),
      pending,
    )
    assert.equal(f.db.state(who, f.team).badge?.staff, pending)
    assert.equal(board.cases.filter((c) => caseGroup(c) === '待处理').length, pending)
  }
  assert.equal(caseGroup({ status: 'working' }), '办理中')
  assert.equal(caseGroup({ status: 'working', escalated: 5 }), '待处理')
  assert.equal(caseGroup({ status: 'waiting' }), '办理中')
  assert.equal(caseGroup({ status: 'closed', escalated: 5 }), '已结束')
  assert.equal(caseGroup({ status: 'cancelled' }), '已结束')
})

test('工号、成员目录、主管移交、非交互身份及管理员边界', async (t) => {
  const f = setup(t),
    u = f.invite(),
    staff = f.hire({ manager: u })
  assert.ok(f.db.state(f.user, f.team).team.members.some((m) => m.id === staff && m.digital))
  assert.equal(f.db.state(f.user, f.team).team.employees, undefined)
  assert.throws(() => f.db.account(staff))
  assert.throws(() => f.db.issue(staff))
  assert.throws(
    () => f.db.execute(f.user, { team: f.team, op: 'member.update', id: staff, role: 'publisher' }),
    denied,
  )
  assert.throws(() => f.db.execute(f.user, { team: f.team, op: 'member.remove', id: u }), /主管/)
  assert.throws(() => f.act({ ...f.profile, name: '另一个' }, u), denied)
  assert.throws(() => f.act({ ...f.profile, manager: staff, name: '小财' }))
  assert.throws(() => f.act({ ...f.profile, name: '小财', code: 'AI-0001' }), /工号/)
  assert.throws(() => f.act({ ...f.profile, id: staff, rev: 1 }), /已更新/)
  assert.throws(
    () => f.jobs.start(staff, { team: f.team, op: 'send', agent: f.agent, v: 1, text: '伪造人类调用' }),
    denied,
  )
  await assert.rejects(
    f.runtime.run(
      staff,
      { team: f.team, id: f.agent, mode: 'live', rev: 1, text: '伪造岗位' },
      new AbortController().signal,
      () => {},
    ),
    denied,
  )
  f.act({ ...f.profile, id: staff, rev: 2 })
  f.db.execute(f.user, { team: f.team, op: 'member.remove', id: u })
  assert.throws(() => f.board(staff, u), denied)
  assert.throws(() => f.call({ op: 'detail', team: f.db.profile(f.user).teams[1].id, staff, id: 'missing' }))
})

test('个人委托可以核对隔离和回收状态，事项详情不展示沙箱底座', async (t) => {
  const f = setup(t)
  const who = f.invite()
  const staff = f.hire({ dispatchers: [who] })
  const id = f.act(f.task(staff, { lane: 'personal' }), who)
  const done = await f.run(staff, id, who)
  assert.equal(done.status, 'review')
  const run = f.db.runs(f.team).find((r) => r.id === done.outputs[0].runId)!
  const status = {
    state: 'released',
    engine: 'codex',
    policyChecked: true,
    harnessCompleted: true,
    rounds: 2,
  } as const
  f.db.saveRun(f.team, { ...run, isolation: { ...status, provider: 'docker' } })
  const result = f.get(staff, id, who).outputs[0].isolation!
  assert.ok(!('provider' in result))
  assert.deepEqual(result, { ...status, environment: undefined })
  assert.equal(f.db.runs(f.team)[0].isolation?.provider, 'docker')
})

test('新版本不能沿用旧岗位授权，移除派单人后不继续执行，重新加入后私有历史保持隔离', (t) => {
  const f = setup(t),
    u = f.invite()
  const staff = f.hire({ dispatchers: [u] })
  f.act({ op: 'remember', staff, lane: 'personal', text: '离开前记录' }, u)
  f.act(f.task(staff, { lane: 'personal', due: Date.now() + 300000 }), u)
  const scheduled = f.db.db
    .prepare("SELECT id FROM jobs WHERE status='scheduled' AND json_extract(body,'$.assignment.by')=?")
    .get(u)
  assert.ok(scheduled)
  f.db.execute(f.user, { team: f.team, op: 'member.remove', id: u })
  f.jobs.pump()
  assert.equal(
    f.db.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(scheduled.id),
    undefined,
    '离岗清理尚未执行的私人工作',
  )
  assert.equal(f.db.db.prepare("SELECT 1 FROM staffMemories WHERE body LIKE '%离开前记录%'").get(), undefined)
  f.db.execute(u, {
    team: f.team,
    op: 'team.join',
    code: f.db.execute(f.user, { team: f.team, op: 'invite', role: 'member' }),
  })
  assert.throws(() => f.board(staff, u), denied)
  f.act({ ...f.profile, dispatchers: [u], id: staff, rev: 2 })
  assert.equal(f.board(staff, u).memories.length, 0)
  assert.equal(f.board(staff, u).cases.length, 0)
  const { team } = f.db.space(f.user, f.team)
  const a = team.agents[0]
  a.releases.push({ ...a.releases[0], v: 2 })
  a.live = 2
  f.db.write(team)
  assert.throws(() => f.act(f.task(staff)), /版本/)
  assert.equal(f.board(staff).roster[0].abilities[0].ready, false)
})

test('自动工号跳过自定义编号，试岗转正仍可复核原结果，停用后按原范围人工收尾', async (t) => {
  const f = setup(t),
    member = f.invite()
  f.hire({ name: '先到岗位', code: 'ai-0002' })
  const staff = f.act({ ...f.profile, dispatchers: [member] })
  assert.equal(f.board(staff).roster.find((e) => e.id === staff)?.code, 'AI-0001')
  assert.equal(f.board(undefined, member).roster.length, 0)
  assert.throws(() => f.act(f.task(staff, { lane: 'personal' }), member), denied)
  const trial = await f.run(staff, f.act(f.task(staff)))
  assert.match(trial.outputs[0].answer!, /完成草案/)
  f.update(trial, { op: 'confirmTrial', job: trial.job, note: '确认交付' })
  f.act({ op: 'status', staff, rev: 1, status: 'active' })
  assert.equal(f.get(staff, trial.id).outputs[0].answer, trial.outputs[0].answer)
  assert.throws(() => f.act(f.task(staff, { staffRev: 1 })), /岗位已变动/)
  const personal = f.act(f.task(staff, { lane: 'personal', due: Date.now() + 30000 }), member)
  f.act({ op: 'status', staff, rev: 2, status: 'paused' })
  assert.equal(f.get(staff, trial.id).outputs[0].hidden, true)
  assert.throws(() => f.get(staff, trial.id, member), denied)
  assert.throws(() => f.get(staff, personal), denied)
  const c = f.get(staff, personal, member)
  assert.equal(c.status, 'human')
  assert.throws(() => f.update(c, { op: 'run', agent: f.agent, text: '试图继续派发' }, member), denied)
  f.update(c, { op: 'close', note: '已人工核对' }, member)
  assert.equal(f.get(staff, personal, member).status, 'closed')
  f.act({ op: 'status', staff, rev: 3, status: 'active' })
  assert.equal(f.get(staff, trial.id).outputs[0].hidden, true)
})

test('授权表单过期须重新确认，撤销下级 Agent 权限后旧结果和后续任务受限', async (t) => {
  const f = setup(t),
    u = f.invite()
  const oldStamp = f.db.state(f.user, f.team).staffStamp
  const { team } = f.db.space(f.user, f.team)
  const [child, primary] = team.agents
  primary.releases[0].config.links = [{ id: child.id, v: 1, brief: '复核' }]
  f.db.write(team)
  assert.throws(() => f.act({ ...f.profile, agents: [primary.id], stamp: oldStamp }), /重新核对/)
  const staff = f.hire({ agents: [primary.id], dispatchers: [u] })
  const c = await f.run(staff, f.act(f.task(staff, { agent: primary.id, lane: 'personal' }), u), u)
  assert.ok(c.outputs[0].answer)
  const saved = f.db.space(f.user, f.team).team
  Object.assign(saved.agents[0].releases[0], { audience: 'selected', members: [staff] })
  f.db.write(saved)
  assert.equal(f.get(staff, c.id, u).outputs[0].hidden, true)
  assert.throws(() => f.update(c, { op: 'close', note: '旧结果不能作为验收依据' }, u), denied)
  assert.equal(f.get(staff, c.id, u).status, 'review')
  assert.throws(() => f.act(f.task(staff, { agent: primary.id, lane: 'personal' }), u), denied)
  assert.equal(f.board(staff, u).roster[0].abilities.length, 0)
  assert.equal(f.board(staff).roster[0].abilities[0].ready, true)
  saved.agents[0].revoked = [staff]
  f.db.write(saved)
  assert.equal(f.board(staff).roster[0].abilities[0].ready, false)
  assert.throws(() => f.act(f.task(staff, { agent: primary.id })), denied)
})

test('数字员工专属 Agent 可供主管按岗位办理，转岗后新主管只继承岗位工作', async (t) => {
  const f = setup(t),
    manager = f.invite(),
    replacement = f.invite()
  const staff = f.act({ ...f.profile, agents: [], manager })
  const { team } = f.db.space(f.user, f.team)
  const a = team.agents[4],
    s = team.services[1]
  Object.assign(a.releases[0], { audience: 'selected', members: [staff] })
  f.db.write(team)
  const tool = { service: s.id, cap: s.allowed[0], field: 'code', values: ['A01'] }
  const config = { ...f.profile, id: staff, rev: 1, manager, agents: [a.id], tools: [tool] }
  f.act(config)
  confirmTrialFixture(f.jobs, f.user, f.team, staff, a.id)
  f.act({ op: 'status', staff, rev: 2, status: 'active' })
  assert.ok(!f.db.state(manager, f.team).team.agents.some((x) => x.id === a.id))
  const assigned = f.board(staff, manager).roster[0].abilities[0]
  assert.equal(assigned.personal, false)
  assert.equal(assigned.ready, true)
  assert.equal(assigned.tools[0].cap.name, 'lookup_product')
  assert.equal(assigned.tools[0].limit, 'code 仅限 A01')
  assert.equal(Object.hasOwn(assigned.tools[0].service, 'source'), false)
  assert.throws(() => f.act(f.task(staff, { agent: a.id, lane: 'personal' }), manager), denied)
  f.act({ op: 'remember', staff, lane: 'post', text: '公开的岗位流程' }, manager)
  f.act({ op: 'remember', staff, lane: 'personal', text: '主管本人的偏好' }, manager)
  const id = f.act(
    f.task(staff, {
      agent: a.id,
      operation: { service: s.id, cap: s.allowed[0], args: { code: 'A01' } },
      confirmed: true,
    }),
    manager,
  )
  const c = await f.run(staff, id, manager)
  assert.equal(c.status, 'review')
  f.update(c, { op: 'take' }, manager)
  const handover = f.call({ op: 'handoverPreview', staff, manager: replacement }) as StaffHandover
  f.act({
    op: 'handover',
    id: staff,
    manager: replacement,
    rev: 3,
    stamp: handover.stamp,
    cases: [id],
    memories: handover.memories.map((m) => m.id),
  })
  assert.throws(() => f.get(staff, id, manager), denied)
  const inherited = f.get(staff, id, replacement)
  assert.equal(inherited.takenBy, replacement)
  assert.equal(inherited.outputs[0].hidden, true)
  assert.match(inherited.events.at(-1)!.action, /已移交/)
  assert.deepEqual(
    f.board(staff, replacement).memories.map((x) => x.text),
    ['公开的岗位流程'],
  )
})
