import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from '../server/store.ts'
import { Jobs } from '../server/jobs.ts'
import { Runtime } from '../server/runtime.ts'
import { AppError, uid } from '../server/core.ts'
import { nextShift } from '../server/staff-data.ts'
import { pauseRestored } from '../server/backup.ts'
import type { Generate } from '../server/models.ts'
import type { Action } from '../shared/types.ts'
import type { CaseDetail, StaffBoard } from '../shared/staff.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
function setup(t: TestContext, model?: Generate) {
  const db = new Store(':memory:', () => [
    { id: 'local', name: 'test', provider: 'local', ready: true, context: 8192 },
  ])
  const user = db.onboard().user
  const team = db.profile(user).teams[0].id
  const space = db.state(user, team).team
  const agent = space.agents[0].id
  const prompts: string[] = []
  const runtime = new Runtime(
    db,
    model ||
      (async (g) => {
        prompts.push(g.system)
        const text = '完成草案 ' + g.text
        g.emit(text)
        return { text, tokens: 3 }
      }),
  )
  const jobs = new Jobs(runtime)
  t.after(async () => {
    await jobs.close()
    db.db.close()
  })
  const call = (x: Action, as = user) =>
    jobs.staff.handle(as, {
      team,
      ...(x.op === 'profile' ? { stamp: db.state(as, team).staffStamp } : {}),
      ...x,
    })
  const act = (x: Action, as = user) => (call(x, as) as { id: string }).id
  const board = (staff?: string, as = user) => call({ op: 'board', staff }, as) as StaffBoard
  const invite = (role = 'member') => {
    const u = db.onboard().user
    db.execute(u, { team, op: 'team.join', code: db.execute(user, { team, op: 'invite', role }) })
    return u
  }
  const profile = {
    op: 'profile',
    name: '小采',
    title: '采购跟单',
    department: '采购组',
    duties: '核查订单，交给主管',
    manager: user,
    agents: [agent],
  }
  const hire = (fields: Record<string, unknown> = {}) => {
    const staff = act({ ...profile, ...fields })
    act({ op: 'status', staff, rev: 1, status: 'active' })
    return staff
  }
  const task = (staff: string, x: Record<string, unknown> = {}): Action => ({
    op: 'create',
    staff,
    agent,
    lane: 'post',
    title: '甲的订单',
    text: '检查 123',
    nonce: uid(),
    deadline: Date.now() + 86400000,
    ...x,
  })
  const get = (staff: string, id: string, as = user) => call({ op: 'detail', id, staff }, as) as CaseDetail
  const update = (c: CaseDetail, x: Action, as = user) =>
    act({ staff: c.staff, id: c.id, rev: c.rev, ...x }, as)
  const run = async (staff: string, id: string, as = user) => {
    jobs.pump()
    for (let i = 0; i < 200; i++) {
      await delay(5)
      const c = get(staff, id, as)
      if (c.status !== 'working') return c
    }
    throw Error('执行超时')
  }
  return {
    db,
    jobs,
    runtime,
    team,
    user,
    agent,
    invite,
    space,
    prompts,
    profile,
    call,
    act,
    board,
    hire,
    task,
    get,
    update,
    run,
  }
}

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

test('岗位与个人委托的记忆、结果、附件不互通，使用同一 Agent 的两名员工也隔离', async (t) => {
  const f = setup(t),
    a = f.invite(),
    b = f.invite(),
    u = f.invite()
  const staff = f.hire({ dispatchers: [a, b] }),
    second = f.hire({ name: '小财' })
  const remember = (text: string, lane: string, as: string) =>
    f.act({ op: 'remember', staff, text, lane }, as)
  remember('内部报价', 'post', f.user)
  const aNote = remember('甲的偏好', 'personal', a)
  remember('乙的偏好', 'personal', b)
  assert.throws(() => remember('写入岗位', 'post', b), denied)
  assert.equal(f.board(undefined, u).roster.length, 0)
  assert.equal(f.board(staff, a).roster[0].profile, undefined)
  assert.deepEqual(
    f.board(staff, b).memories.map((m) => m.text),
    ['乙的偏好'],
  )
  assert.throws(() => f.act({ op: 'forget', lane: 'personal', staff, id: aNote, rev: 1 }, b))
  assert.throws(() => f.act(f.task(staff), a), denied)
  const first = f.act(
    f.task(staff, { lane: 'personal', text: '甲的私密问题', files: [{ name: '甲.txt', text: '甲附件' }] }),
    a,
  )
  const result = await f.run(staff, first, a)
  assert.equal(result.status, 'review')
  assert.equal(result.outputs[0].answer, '完成草案 甲的私密问题')
  assert.deepEqual(result.outputs[0].memoryReferences, ['甲的偏好'])
  assert.ok(
    f.prompts[0].includes('甲的偏好') &&
      !f.prompts[0].includes('乙的偏好') &&
      !f.prompts[0].includes('内部报价'),
  )
  assert.throws(() => f.get(staff, first, b), denied)
  assert.throws(() => f.get(staff, first), denied)
  assert.equal(f.board(staff).cases.length, 0)
  for (const id of [f.user, a, b]) {
    assert.equal(f.jobs.list(id, { op: 'list', team: f.team }).conversations.length, 0)
    assert.throws(() => f.jobs.read(id, f.team, result.job!), denied)
  }
  await f.run(staff, f.act(f.task(staff)))
  assert.ok(f.prompts[1].includes('内部报价') && !f.prompts[1].includes('甲的偏好'))
  await f.run(second, f.act(f.task(second)))
  assert.ok(!f.prompts[2].includes('内部报价') && !f.prompts[2].includes('甲的偏好'))
  const logs = f.db.state(f.user, f.team)
  assert.equal(logs.runs[0].user, second)
  assert.ok(!JSON.stringify(logs.audits).includes('偏好'))
  assert.ok(!JSON.stringify(logs).includes('甲的私密问题'))
})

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

test('撤回记忆、停用、到期与人工接管能阻止未完成工作，恢复上岗不重放', async (t) => {
  const f = setup(t),
    staff = f.hire()
  const m = f.act({ op: 'remember', staff, lane: 'post', text: '应删除的值' })
  const first = f.act(f.task(staff))
  f.act({ op: 'forget', lane: 'post', staff, id: m, rev: 1 })
  assert.equal((await f.run(staff, first)).status, 'failed')
  const second = f.act(f.task(staff, { due: Date.now() + 30000 }))
  f.update(f.get(staff, second), { op: 'take' })
  assert.equal(f.get(staff, second).outputs[0].status, 'cancelled')
  const third = f.act(f.task(staff))
  f.act({ op: 'status', staff, rev: 2, status: 'paused' })
  assert.equal(f.get(staff, third).status, 'human')
  assert.throws(() => f.act(f.task(staff)), denied)
  f.act({ op: 'status', staff, rev: 3, status: 'active' })
  f.jobs.pump()
  assert.equal(f.prompts.length, 0)
  const until = Date.now() + 30000
  f.act({ ...f.profile, id: staff, rev: 4, until })
  const last = f.act(f.task(staff))
  f.jobs.staff.tick(until + 1)
  assert.equal(f.board(staff).roster[0].status, 'paused')
  assert.equal(f.get(staff, last).status, 'human')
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

test('每轮可停用记忆，选用明细只显示当前可见的原版本，改写或删除后不展示旧文', async (t) => {
  const f = setup(t),
    staff = f.hire()
  const memo = (text: string, pinned = false) => f.act({ op: 'remember', staff, lane: 'post', text, pinned })
  const id = memo('交接确认人阿青', true)
  const related = memo('订单 123 专属复核流程')
  for (const note of ['常规事项一', '常规事项二', '常规事项三', '常规事项四', '常规事项五']) memo(note)
  const first = await f.run(staff, f.act(f.task(staff)))
  const selected = first.outputs[0].memoryReferences!
  assert.equal(selected.length, 5)
  assert.deepEqual(selected.slice(0, 2), ['交接确认人阿青', '订单 123 专属复核流程'])
  assert.ok(f.prompts[0].includes('交接确认人阿青') && f.prompts[0].includes('专属复核流程'))
  const change = { op: 'remember', staff, lane: 'post', id, rev: 1, text: '交接确认人已更换' }
  f.act(change)
  f.act({ op: 'forget', staff, lane: 'post', id: related, rev: 1 })
  const after = f.get(staff, first.id)
  assert.deepEqual(after.outputs[0].memoryReferences!.slice(0, 2), [null, null])
  assert.doesNotMatch(JSON.stringify(after), /阿青|已更换|专属复核流程/)
  f.update(after, { op: 'run', agent: f.agent, text: '只看本轮', useMemory: false })
  const second = await f.run(staff, first.id)
  assert.deepEqual(second.outputs[1].memoryReferences, [])
  assert.equal(second.outputs[1].useMemory, false)
  assert.doesNotMatch(f.prompts[1], /交接确认人|常规事项|复核流程/)
  const action = f.task(staff, { useMemory: false })
  f.act(action)
  assert.throws(() => f.act({ ...action, useMemory: true }), /重复提交/)
  assert.throws(() => f.act(f.task(staff, { useMemory: 'false' })), /长期记忆/)
  f.act({ op: 'status', staff, rev: 2, status: 'paused' })
  const hidden = f.get(staff, first.id).outputs[0]
  assert.equal(hidden.hidden, true)
  assert.equal(hidden.memoryReferences, undefined)
})

test('计划按北京时间计算，错过的多次触发只补一项，备份恢复不重放计划', async (t) => {
  const f = setup(t),
    staff = f.hire()
  const friday = Date.parse('2025-01-03T17:01:00+08:00')
  assert.equal(
    nextShift({ repeat: 'weekdays', day: 1, time: '17:00' }, friday),
    Date.parse('2025-01-06T17:00:00+08:00'),
  )
  assert.equal(
    nextShift({ repeat: 'weekly', day: 0, time: '09:00' }, friday),
    Date.parse('2025-01-05T09:00:00+08:00'),
  )
  f.act({ op: 'remember', staff, lane: 'post', text: '计划中不带入的记忆' })
  const id = f.act({
    op: 'plan',
    useMemory: false,
    staff,
    title: '值班',
    text: '检查进度',
    agent: f.agent,
    repeat: 'daily',
    time: '09:00',
    hours: 8,
  })
  const plan = f.board(staff).plans[0]
  assert.equal(plan.id, id)
  const now = plan.next + 86400000 * 3
  f.jobs.staff.tick(now)
  f.jobs.staff.tick(now)
  const board = f.board(staff)
  assert.equal(board.cases.length, 1)
  assert.ok(board.plans[0].next > now)
  assert.equal(board.cases[0].plan, id)
  assert.equal(board.plans[0].useMemory, false)
  const output = f.get(staff, board.cases[0].id).outputs[0]
  assert.equal(output.useMemory, false)
  assert.deepEqual(output.memoryReferences, [])
  pauseRestored(f.db.db)
  assert.equal(f.board(staff).plans[0].active, false)
  assert.equal(f.board(staff).cases[0].status, 'failed')
  f.jobs.staff.tick(now + 86400000)
  assert.equal(f.board(staff).cases.length, 1)
})

test('新版本不能沿用旧岗位授权，移除派单人后不继续执行，重新加入后私有历史保持隔离', (t) => {
  const f = setup(t),
    u = f.invite()
  const staff = f.hire({ dispatchers: [u] })
  f.act({ op: 'remember', staff, lane: 'personal', text: '离开前记录' }, u)
  f.act(f.task(staff, { lane: 'personal', due: Date.now() + 300000 }), u)
  f.db.execute(f.user, { team: f.team, op: 'member.remove', id: u })
  f.jobs.pump()
  assert.equal(f.db.db.prepare('SELECT status FROM jobs').get()?.status, 'error')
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
  assert.throws(() => f.act(f.task(staff, { agent: primary.id, lane: 'personal' }), u), denied)
  assert.equal(f.board(staff, u).roster[0].abilities.length, 0)
  assert.equal(f.board(staff).roster[0].abilities[0].ready, true)
  saved.agents[0].revoked = [staff]
  f.db.write(saved)
  assert.equal(f.board(staff).roster[0].abilities[0].ready, false)
  assert.throws(() => f.act(f.task(staff, { agent: primary.id })), denied)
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
  f.update(latest, { op: 'close', note: '主管确认' })
})

test('自愿审批与强制审批均需第二人，数字员工额度独立扣减且记忆变动使远期派单失效', async (t) => {
  const f = setup(t),
    publisher = f.invite('publisher'),
    staff = f.hire(),
    other = f.hire({ name: '另一位' })
  f.db.execute(f.user, {
    team: f.team,
    op: 'quota.save',
    scope: 'member',
    id: staff,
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
  const f = setup(t),
    agent = f.space.agents[4].id,
    s = f.space.services[1]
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
  assert.throws(() => f.update(standalone, { ...action, previous: standalone.job }), /已封存/)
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
  f.act({ ...config, manager: replacement, rev: 3 })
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

test('本地 SQLite 冷启动恢复待办和记忆，服务中断的任务停在人工核对，不重复执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-staff-restart-'))
  const file = join(dir, 'restart.sqlite')
  const open = () =>
    new Store(file, () => [{ id: 'local', name: 'test', provider: 'local', context: 8192, ready: true }])
  let db = open()
  let started!: () => void
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  let jobs = new Jobs(
    new Runtime(db, async (g) => {
      started()
      await new Promise<void>((resolve) =>
        g.signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      return { text: '已停止', tokens: 1 }
    }),
  )
  t.after(async () => {
    await jobs.close()
    if (db.db.isOpen) db.db.close()
    rmSync(dir, { recursive: true })
  })
  const { user } = db.onboard()
  const state = db.state(user)
  const team = state.team.id,
    agent = state.team.agents[0].id
  const call = (x: Action) => jobs.staff.handle(user, { ...x, team })
  const { id: staff } = call({
    op: 'profile',
    stamp: state.staffStamp,
    name: '小勤',
    department: '运营',
    title: '交接',
    duties: '核对',
    manager: user,
    agents: [agent],
  }) as { id: string }
  call({ op: 'remember', staff, lane: 'post', text: '交接要点' })
  const request = {
    op: 'create',
    lane: 'post',
    staff,
    title: '待核对订单',
    text: '核对第一项',
    agent,
    nonce: 'same',
    deadline: Date.now() + 600000,
  }
  const { id } = call(request) as { id: string }
  const next = { ...request, text: '核对第二项', nonce: 'pending', approval: true }
  const { id: pending } = call(next) as { id: string }
  jobs.pump()
  await ready
  await jobs.close()
  db.db.close()
  db = open()
  let calls = 0
  jobs = new Jobs(
    new Runtime(db, async () => {
      calls++
      return { text: '异常重放', tokens: 2 }
    }),
  )
  jobs.startWorker()
  const detail = call({ op: 'detail', staff, id }) as CaseDetail
  assert.equal(detail.status, 'failed')
  assert.equal(detail.outputs[0].status, 'paused')
  assert.deepEqual(call(request), { id })
  assert.deepEqual(call(next), { id: pending })
  const board = call({ op: 'board', staff }) as StaffBoard
  assert.equal(board.memories[0].text, '交接要点')
  assert.equal(board.cases.length, 2)
  assert.equal(board.cases.find((c) => c.id === pending)?.jobStatus, 'approval')
  assert.equal(db.runs(team).length, 1)
  assert.equal(calls, 0)
})

test('岗位与个人委托按文档取交集，撤权后事项输出、经验和上轮结果不可复用', async (t) => {
  const contexts: string[] = []
  const { user, team, db, invite, hire, act, task, run, get, board, update } = setup(t, async (g) => {
    contexts.push(g.system)
    return { text: '核验编号 41008', tokens: 5 }
  })
  const u = invite()
  const exec = (x: Action) => db.execute(user, { ...x, team }) as string
  const id = exec({ op: 'kb.create', scope: 'team', name: '合同资料' })
  const common = exec({ op: 'kb.save', id, name: '共同', content: '合同 41008' })
  const post = exec({ op: 'kb.save', id, name: '岗位底价', content: '合同 51111' })
  const personal = exec({ op: 'kb.save', id, name: '个人', content: '合同 62222' })
  const library = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const agent = exec({
    op: 'agent.save',
    config: {
      name: '合同审核',
      prompt: '只读',
      icon: 0,
      model: 'local',
      description: '',
      starter: '',
      skills: [],
      services: [{ id, caps: library().allowed }],
    },
  })
  exec({ op: 'agent.publish', id: agent, note: '', rev: 1, audience: 'team' })
  const staff = hire({ agents: [agent], dispatchers: [u] })
  const grants = (docs: string[]) =>
    exec({
      op: 'kb.policy',
      id,
      scope: 'selected',
      at: library().at,
      revision: library().policy?.revision || 0,
      grants: [
        { id: user, level: 'read' },
        { id: staff, level: 'search', docs: [common, post] },
        { id: u, level: 'search', docs },
      ],
    })
  grants([common, personal])
  const c = act(task(staff, { lane: 'personal', agent, text: '合同' }), u)
  const done = await run(staff, c, u)
  assert.equal(done.status, 'review', JSON.stringify(done.outputs))
  assert.match(contexts[0], /41008/)
  assert.doesNotMatch(contexts[0], /51111|62222/)
  act(
    {
      op: 'remember',
      staff,
      staffRev: board(staff, u).roster.find((x) => x.id === staff)!.rev,
      lane: 'personal',
      text: '核验编号 41008',
      fromCase: c,
      fromJob: done.job,
    },
    u,
  )
  assert.equal(board(staff, u).memories.length, 1)
  const p = act(task(staff, { agent, text: '合同' }))
  await run(staff, p)
  assert.match(contexts[1], /51111/)
  assert.doesNotMatch(contexts[1], /62222/)
  grants([personal])
  const hidden = get(staff, c, u)
  assert.equal(hidden.outputs[0].hidden, true)
  assert.doesNotMatch(JSON.stringify(hidden), /41008/)
  assert.equal(board(staff, u).memories.length, 0)
  assert.throws(() => update(hidden, { op: 'run', agent, text: '合同', previous: done.job }, u), denied)
})

test('业务事件凭据绑定规则和岗位，HTTP 重试去重，停用和轮换即时生效', async (t) => {
  const { application } = await import('../server/http.ts')
  const { db, team, user, agent, hire, call, invite, board, get } = setup(t)
  const staff = hire()
  const source = {
    op: 'plan',
    staff,
    agent,
    repeat: 'event',
    title: '到货核对',
    text: '核实这一笔交接',
    source: '仓储接收系统',
    hours: 8,
  }
  const manager = invite()
  assert.throws(() => call(source, manager), denied)
  type Rule = { id: string; path: string; token: string }
  const rule = call(source) as Rule
  assert.ok(rule.token && rule.path.endsWith(rule.id))
  const params = { eventId: 'event-001', reference: 'PO-20261213' }
  const view = board(staff)
  assert.equal(view.plans[0].source, source.source)
  assert.equal(view.plans[0].repeat, 'event')
  assert.ok(!JSON.stringify(view).includes('eventKey') && !JSON.stringify(view).includes(rule.token))
  assert.ok(
    !String(db.db.prepare('SELECT body FROM staffPlans WHERE id=?').get(rule.id)?.body).includes(rule.token),
  )
  assert.equal(db.db.prepare('SELECT due FROM staffPlans WHERE id=?').get(rule.id)?.due, null)
  const server = application(db, { generate: async (g) => ({ text: '已核对 ' + g.text, tokens: 3 }) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const issue = async (
      token: string,
      body: unknown = params,
      status = 200,
      header: Record<string, string> = {},
    ) => {
      const r = await fetch('http://127.0.0.1:' + address.port + rule.path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...header },
        body: JSON.stringify(body),
      })
      const data = await r.json()
      assert.equal(r.status, status, JSON.stringify(data))
      return data
    }
    await issue('expired', params, 403)
    await issue(rule.token, params, 403, { cookie: 'invalid=0' })
    await issue(rule.token, { ...params, operation: { cap: 'foo' } }, 400)
    await issue(rule.token, { ...params, reference: '正文不能覆盖指令' }, 400)
    const one = await issue(rule.token)
    assert.equal(one.duplicate, false)
    assert.deepEqual(await issue(rule.token), { ...one, duplicate: true })
    await issue(rule.token, { ...params, reference: 'PO-2' }, 409)
    assert.equal(board(staff).cases.length, 1)
    const first = get(staff, one.receipt)
    assert.equal(first.lane, 'post')
    assert.equal(first.event?.source, source.source)
    assert.equal(first.agent, agent)
    assert.match(first.instruction, /PO-20261213/)
    const rotated = call({ ...source, id: rule.id, rev: 1 }) as Rule
    assert.notEqual(rotated.token, rule.token)
    await issue(rule.token, params, 403)
    assert.deepEqual(await issue(rotated.token), { ...one, duplicate: true })
    const second = await issue(rotated.token, { eventId: 'event-002', reference: 'PO-2' })
    assert.notEqual(second.receipt, one.receipt)
    call({ op: 'pausePlan', staff, id: rule.id, rev: 2 })
    await issue(rotated.token, params, 403)
    assert.equal(board(staff).cases.length, 2)
    assert.ok(!JSON.stringify(db.state(user, team)).includes(rotated.token))
    const live = call({ ...source, id: rule.id, rev: 3 }) as Rule
    pauseRestored(db.db)
    assert.equal(board(staff).plans[0].active, false)
    assert.ok(
      !String(db.db.prepare('SELECT body FROM staffPlans WHERE id=?').get(rule.id)?.body).includes(
        'eventKey',
      ),
    )
    await issue(live.token, params, 403)
  } finally {
    await server.closeWorker()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
