import { businessApi } from '../server/operations.ts'
import { gatewayApi } from '../server/gateway.ts'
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
import type {
  CaseDetail,
  StaffBoard,
  StaffDelivery,
  StaffHandover,
  StaffPerformance,
} from '../shared/staff.ts'
import { confirmEmployeeTrial, confirmTrialFixture } from './employee-trial.test.ts'
import { manage as manageBilling } from '../server/billing-admin.ts'
import { egressApi } from '../server/egress.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
function setup(t: TestContext, model?: Generate, priced = false, simulateExternal = false) {
  const db = new Store(':memory:', () => [
    {
      id: 'local',
      name: 'test',
      provider: simulateExternal ? 'chat' : 'local',
      ready: true,
      context: 8192,
      ...(priced ? { inputPrice: 10000, outputPrice: 20000 } : {}),
    },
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
    confirmTrialFixture(jobs, user, team, staff, (fields.agents as string[] | undefined)?.[0] || agent)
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
  assert.equal(after.outputs[0].hidden, true)
  assert.equal(after.outputs[0].answer, undefined)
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

test('同一助手的两个工号分别执行日计划，紧急停用即时撤回一方，解除后不自动补办', async (t) => {
  const f = setup(t)
  const a = f.hire({ name: '白班', code: 'M-02' }),
    b = f.hire({ name: '晚班', code: 'M-03' })
  const schedule = (staff: string) =>
    f.act({
      op: 'plan',
      staff,
      useMemory: false,
      title: '值班',
      text: '核对库存',
      agent: f.agent,
      repeat: 'daily',
      time: '09:00',
      hours: 8,
    })
  schedule(a)
  schedule(b)
  const due = f.board(a).plans[0].next
  const stop = { team: f.team, kind: 'staff', key: a, reason: '授权复查' }
  await businessApi(f.db, f.user, { ...stop, op: 'stop', rev: 0 })
  assert.throws(() => schedule(a), /紧急停用/)
  assert.equal(f.board(a).plans[0].active, false)
  assert.equal(f.board(b).plans[0].active, true)
  await businessApi(f.db, f.user, { ...stop, op: 'resume', rev: 1 })
  f.jobs.staff.tick(due + 1)
  f.jobs.staff.tick(due + 2)
  assert.equal(f.board(a).cases.length, 0)
  assert.equal(f.board(b).cases.length, 1)
  assert.equal(f.board(a).plans[0].active, false)
})

async function linkedPlans(t: TestContext) {
  const env = process.env
  process.env = { PATH: env.PATH }
  t.after(() => {
    process.env = env
  })
  const f = setup(t)
  const manager = f.invite(),
    editor = f.invite('editor')
  const staff = f.hire({ manager, code: 'LOCAL-01' })
  const other = f.hire({ name: '小林', code: 'B01' })
  const team = f.team
  const binding = {
    id: 'morning',
    client: 'stock-app',
    label: '库存早班',
    origin: 'fixture-tenant',
    audience: 'internal',
    transport: 'direct',
    service: 'inventory',
    purpose: 'position',
    subject: 'B01',
    employee: 'B01',
    task: 'enterprise-task',
    rule: 'enterprise-rule',
    miraStaff: staff,
    site: 'site-a',
    recipient: 'B01',
    receiver: 'self',
    caps: ['lookup_stock'],
  }
  const config = {
    team,
    tenant: binding.origin,
    origin: 'https://gateway.example.test',
    issuer: 'https://issuer.example.test',
    introspect: 'https://issuer.example.test/verify',
    exchange: 'https://issuer.example.test/exchange',
    secretEnv: 'MIRA_GATEWAY_SECRET_PLAN',
    targets: { inventory: 'https://stock.example.test/inventory' },
    bindings: [
      binding,
      { ...binding, id: 'night', rule: 'overnight-rule', label: '库存晚班' },
      { ...binding, id: 'independent', miraStaff: undefined, label: '独立业务' },
    ],
  }
  process.env.MIRA_GATEWAY_MODE = 'trusted'
  process.env.MIRA_GATEWAY_TRUST = JSON.stringify([config])
  process.env.MIRA_GATEWAY_SECRET_PLAN = 'fixture-test-only'
  const api = (x: Action, user = f.user) => gatewayApi(f.db, user, { team, ...x })
  await api({ op: 'configure', enabled: true, department: '采购', owner: f.user })
  async function grant(id: string, expires: number, replaces?: string) {
    const app = (await api({ op: 'list' })).space.apps[0]?.id
    const g = (
      await api(
        {
          op: 'apply',
          name: '库存系统',
          app,
          binding: id,
          requested: binding.caps,
          expires,
          replaces,
        },
        editor,
      )
    ).space.grants.at(-1)!
    await api({ op: 'review', id: g.id, approve: true, approved: binding.caps })
    return g.id
  }
  const options = (id = staff, user = f.user) =>
    f.board(id, user).roster.find((e) => e.id === id)?.planGrants || []
  const plan = {
    op: 'plan',
    staff,
    agent: f.agent,
    title: '早班核对',
    text: '核对库存',
    repeat: 'daily',
    time: '09:00',
    hours: 8,
  }
  const event = { ...plan, repeat: 'event', source: '库存系统' }
  const send = (key: { id: string; token: string }, eventId: string) =>
    f.jobs.staff.event(team, staff, key.id, 'Bearer ' + key.token, { eventId, reference: 'PO-001' })
  return { f, staff, other, manager, grant, options, plan, event, send, api }
}

test('SEC-07 · 授权到期停止关联日程、事件和待批事项，独立日程不受影响，续期后须重新确认', async (t) => {
  const { f, staff, other, manager, grant, options, plan, event, send } = await linkedPlans(t)
  const clock = Date.now
  let now = Math.floor(clock() / 86400000) * 86400000 // 08:00 Beijing, before the first shift.
  Date.now = () => now
  t.after(() => {
    Date.now = clock
  })
  const expires = now + 60000
  const first = await grant('morning', expires)
  await grant('independent', now + 86400000)
  assert.equal(options().length, 1)
  assert.deepEqual(options(other), []) // The other local employee's code matches the remote code by chance.
  assert.deepEqual(options(staff, manager), [])
  const gatewayGrant = options()[0].approval
  assert.throws(() => f.act({ ...plan, gatewayGrant, staff: other }), denied)
  assert.throws(() => f.act({ ...plan, gatewayGrant }, manager), denied)
  const linked = f.act({ ...plan, gatewayGrant })
  const independent = f.act({ ...plan, title: '独立日程' })
  const key = f.call({ ...event, gatewayGrant }) as { id: string; token: string }
  const planned = (id: string) => f.board(staff).plans.find((p) => p.id === id)!
  const audit = f.db.db.prepare('SELECT body FROM audit WHERE team=?').all(f.team)
  assert.ok(audit.some((row) => String(row.body).includes(linked + ' · 申请 ' + first)))
  const reviewer = f.invite('publisher')
  f.db.execute(f.user, { op: 'policy.update', team: f.team, approveTasks: true })
  const incoming = send(key, 'early')
  const c = f.get(staff, incoming.receipt)
  const j = f.jobs.staff.job(f.jobs.staff.caseFile(f.team, c.id), c.job!)
  assert.equal(j.status, 'approval')
  const { authority } = f.jobs.staff.context(j)
  assert.equal(authority.until, expires)
  assert.equal(authority.code, 'LOCAL-01')
  assert.equal(authority.rule, key.id)
  assert.doesNotMatch(JSON.stringify(authority), /enterprise-rule|stock-app|fixture-test-only|"B01"/)
  now = expires
  assert.throws(() => send(key, 'early'), denied)
  assert.throws(() => send(key, 'late'), denied)
  assert.throws(() => f.jobs.staff.context(j), denied)
  f.jobs.staff.tick(now)
  assert.equal(f.get(staff, c.id).status, 'human')
  assert.equal(planned(linked).active, false)
  assert.equal(planned(key.id).active, false)
  assert.match(planned(key.id).error!, /关联应用授权/)
  assert.equal(planned(independent).active, true)
  assert.equal(f.jobs.staff.plans(f.team, staff).find((p) => p.id === key.id)?.eventKey, undefined)
  await grant('morning', now + 3 * 86400000, first)
  now = planned(independent).next + 1
  f.jobs.staff.tick(now)
  assert.deepEqual(
    f
      .board(staff)
      .cases.map((v) => v.plan)
      .sort(),
    [independent, key.id].sort(),
  )
  assert.equal(planned(linked).active, false)
  const resume = { ...event, id: key.id, rev: planned(key.id).rev }
  assert.throws(() => f.call(resume), denied)
  assert.throws(() => f.call({ ...resume, gatewayGrant }), denied)
  const renewed = f.call({ ...resume, gatewayGrant: options()[0].approval }) as typeof key
  assert.throws(() => send(key, 'stale'), denied)
  assert.throws(() => f.jobs.staff.context(j), denied)
  assert.throws(() => f.jobs.update(reviewer, { op: 'approve', id: j.id, team: f.team }))
  assert.equal(send(renewed, 'new').duplicate, false)
  assert.equal(f.prompts.length, 0)
})

test('SEC-07 · 入口关闭再开放及部署映射失效均不会恢复旧计划，不影响普通计划', async (t) => {
  const { f, staff, grant, options, plan, api } = await linkedPlans(t)
  await grant('morning', Date.now() + 86400000)
  const configure = (enabled: boolean) => api({ op: 'configure', enabled, department: '采购', owner: f.user })
  const original = options()[0].approval
  const id = f.act({ ...plan, gatewayGrant: original })
  const regular = f.act(plan)
  const status = (key: string) => f.board(staff).plans.find((p) => p.id === key)!
  await configure(false)
  await configure(true)
  f.jobs.staff.tick()
  assert.equal(status(id).active, false)
  assert.equal(status(regular).active, true)
  const update = { ...plan, id, rev: status(id).rev }
  assert.throws(() => f.act({ ...update, gatewayGrant: original }), denied)
  f.act({ ...update, gatewayGrant: options()[0].approval })
  assert.equal(status(id).active, true)
  const trust = process.env.MIRA_GATEWAY_TRUST!
  process.env.MIRA_GATEWAY_TRUST = '[]'
  f.jobs.staff.tick()
  assert.equal(status(id).active, false)
  assert.equal(status(regular).active, true)
  process.env.MIRA_GATEWAY_TRUST = trust
  f.jobs.staff.tick()
  assert.equal(status(id).active, false)
})

test('SEC-07 · 重启复核撤回的应用授权，同工号另一规则继续派单，版本变化后暂停', async (t) => {
  const { f, staff, grant, options, plan, api } = await linkedPlans(t)
  const expires = Date.now() + 7 * 86400000
  const morning = await grant('morning', expires)
  const night = await grant('night', expires)
  const [a, b] = options()
  const early = f.act({ ...plan, gatewayGrant: a.approval })
  const late = f.act({ ...plan, gatewayGrant: b.approval })
  assert.throws(() => f.act({ ...plan, id: early, rev: 1, gatewayGrant: b.approval }), denied)
  await f.jobs.close()
  await api({ op: 'batch', action: 'revoke', ids: [morning] })
  const restarted = new Jobs(f.runtime)
  t.after(() => restarted.close())
  const next = f.board(staff).plans[0].next
  restarted.staff.tick(next)
  restarted.staff.tick(next)
  const board = f.board(staff)
  assert.deepEqual(
    board.cases.map((c) => c.plan),
    [late],
  )
  assert.equal(board.plans.find((p) => p.id === early)?.active, false)
  assert.equal(board.plans.find((p) => p.id === late)?.active, true)
  const c = board.cases[0]
  const j = restarted.staff.job(restarted.staff.caseFile(f.team, c.id), c.job!)
  assert.equal(restarted.staff.context(j).authority.rule, late)
  await api({ op: 'publish', retire: expires })
  await api({ op: 'migrate', id: night })
  assert.throws(() => restarted.staff.context(j), denied)
  restarted.staff.tick(next + 1)
  assert.equal(
    f.board(staff).plans.some((p) => p.active),
    false,
  )
  assert.equal(f.get(staff, c.id).status, 'human')
  assert.equal(f.prompts.length, 0)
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
  assert.equal(f.board(staff).roster[0].status, 'trial')
  assert.throws(() => f.update(standalone, { ...action, previous: standalone.job }), /已封存|岗位状态已变化/)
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

test('本地 SQLite 冷启动恢复待办和记忆，服务中断的任务停在人工核对，不重复执行', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-staff-restart-'))
  t.diagnostic('本用例隔离目录 ' + dir)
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
    t.diagnostic('已清理 ' + dir)
  })
  const { user } = db.onboard()
  const team = db.state(user).team.id
  const publisher = db.onboard().user
  db.execute(publisher, {
    op: 'team.join',
    team,
    code: db.execute(user, { op: 'invite', team, role: 'publisher' }),
  })
  const state = db.state(user)
  const agent = state.team.agents[0].id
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
  assert.equal(board.trials?.length, 2)
  assert.equal(board.trials?.find((c) => c.id === pending)?.jobStatus, 'approval')
  assert.equal(db.runs(team).length, 1)
  assert.equal(calls, 0)
})

test('岗位与个人委托按文档取交集，撤权后事项输出、经验和上轮结果不可复用', async (t) => {
  const contexts: string[] = []
  const { user, team, db, invite, profile, jobs, act, task, run, get, board, update } = setup(
    t,
    async (g) => {
      contexts.push(g.system)
      return { text: '核验编号 41008', tokens: 5 }
    },
  )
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
  const staff = act({ ...profile, agents: [], dispatchers: [u] })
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
  act({ ...profile, id: staff, rev: 1, agents: [agent], dispatchers: [u] })
  confirmTrialFixture(jobs, user, team, staff, agent)
  act({ op: 'status', staff, rev: 2, status: 'active' })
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

test('SEC-05 · 到期撤销待审批委托和旧入口，不能续办、追问、移作记忆；其他授权仍执行', async (t) => {
  const f = setup(t),
    user = f.invite(),
    publisher = f.invite('publisher'),
    staff = f.hire({ dispatchers: [user] })
  const until = Date.now() + 60000
  const input = f.task(staff, {
    lane: 'personal',
    text: '私人数据标记',
    delegatedUntil: until,
    approval: true,
  })
  assert.throws(() => f.act({ ...input, delegatedUntil: Date.now() - 1 }, user))
  assert.throws(() => f.act({ ...input, due: until + 1 }, user), denied)
  assert.throws(() => f.act({ ...input, authority: { by: f.user, employeeId: staff } }, user), denied)
  const id = f.act(input, user)
  const c = f.get(staff, id, user)
  assert.throws(
    () => f.update(c, { op: 'run', lane: 'post', agent: f.agent, text: '切换为岗位工作' }, user),
    /不可转换/,
  )
  const job = f.jobs.staff.job(f.jobs.staff.caseFile(f.team, id), c.job!)
  const ctx = f.jobs.staff.context(job)
  assert.equal(ctx.delegated, user)
  assert.equal(ctx.authority.by, user)
  assert.equal(ctx.authority.employeeId, staff)
  assert.deepEqual(ctx.authority.recipients, [{ id: user, level: 'detail' }])
  assert.equal(ctx.authority.until, until)
  assert.equal(ctx.authority.lane, 'personal')
  assert.doesNotMatch(JSON.stringify(ctx.authority), /私人数据标记/)
  assert.equal(c.jobStatus, 'approval')
  f.jobs.staff.tick(until + 1)
  assert.equal(f.jobs.staff.job(f.jobs.staff.caseFile(f.team, id), c.job!).status, 'cancelled')
  assert.throws(() => f.jobs.staff.context(job), denied)
  assert.throws(() => f.jobs.update(publisher, { team: f.team, op: 'approve', id: c.job }))
  assert.throws(() => f.get(staff, id, user), denied)
  assert.throws(() => f.update(c, { op: 'run', text: '继续', agent: f.agent }, user), denied)
  assert.throws(
    () =>
      f.act(
        { op: 'remember', lane: 'personal', staff, text: '不能保存', fromCase: id, fromJob: c.job },
        user,
      ),
    denied,
  )
  assert.equal(f.board(staff, user).cases.length, 0)
  const other = await f.run(staff, f.act(f.task(staff)))
  assert.equal(other.status, 'review')
  assert.equal(f.prompts.length, 1)
  assert.doesNotMatch(f.prompts[0], /私人数据标记/)
})

test('SEC-05 · 个人授权撤回再授予、离岗恢复都不恢复历史或批准，私人结果无法跨工号保存', async (t) => {
  const f = setup(t),
    client = f.invite(),
    staff = f.hire({ dispatchers: [client] })
  const second = f.hire({ name: '小陆', dispatchers: [client] })
  f.act({ op: 'remember', staff, lane: 'personal', text: '私人历史甲' }, client)
  const id = f.act(f.task(staff, { lane: 'personal', text: '私人历史乙' }), client)
  const result = await f.run(staff, id, client)
  const remember = {
    op: 'remember',
    staff: second,
    lane: 'personal',
    text: '来自别处',
    fromCase: id,
    fromJob: result.job,
  }
  assert.throws(() => f.act(remember, client), denied)
  f.act({ ...f.profile, id: staff, rev: 2, dispatchers: [] })
  f.act({ ...f.profile, id: staff, rev: 3, dispatchers: [client] })
  assert.throws(() => f.get(staff, id, client), denied)
  const clean = f.board(staff, client)
  assert.equal(clean.memories.length, 0)
  assert.equal(clean.cases.length, 0)
  const later = f.act(f.task(staff, { lane: 'personal', title: '私人历史丙', approval: true }), client)
  const job = f.get(staff, later, client).job!
  f.act({ op: 'status', staff, rev: 4, status: 'paused' })
  assert.doesNotMatch(JSON.stringify(f.get(staff, later, client)), /私人历史丙/)
  f.act({ op: 'status', staff, rev: 5, status: 'active' })
  assert.throws(() => f.get(staff, later, client), denied)
  assert.equal(f.jobs.staff.job(f.jobs.staff.caseFile(f.team, later), job).status, 'cancelled')
  assert.equal(f.board(staff, client).cases.length, 0)
  assert.throws(() => f.jobs.update(f.user, { op: 'approve', id: job, team: f.team }))
})

test('SEC-05 · 计划触发和在途执行都核对规则，修改失败不撤销原单，暂停后旧批准不能续办', async (t) => {
  const f = setup(t),
    supervisor = f.invite(),
    recipient = f.invite(),
    publisher = f.invite('publisher')
  const staff = f.hire({ manager: supervisor, dispatchers: [recipient] })
  f.db.execute(f.user, { op: 'policy.update', team: f.team, approveTasks: true })
  const config = {
    op: 'plan',
    staff,
    agent: f.agent,
    title: '晨检',
    text: '核查记录',
    repeat: 'daily',
    time: '08:30',
    hours: 4,
    recipients: [{ id: recipient, level: 'progress' }],
  }
  const plan = f.act(config, supervisor)
  const next = f.board(staff).plans[0].next
  f.jobs.staff.tick(next + 1)
  f.jobs.staff.tick(next + 1)
  const board = f.board(staff)
  assert.equal(board.cases.length, 1)
  const c = f.get(staff, board.cases[0].id)
  assert.equal(c.jobStatus, 'approval')
  const job = f.jobs.staff.job(f.jobs.staff.caseFile(f.team, c.id), c.job!)
  assert.equal(f.jobs.staff.context(job).authority.rule, plan)
  assert.equal(f.board(undefined, recipient).deliveries?.[0].status, 'working')
  assert.throws(() => f.act({ ...config, id: plan, rev: 2, hours: -2 }, supervisor))
  assert.equal(f.get(staff, c.id).jobStatus, 'approval')
  f.act({ op: 'pausePlan', id: plan, staff, rev: 2 }, supervisor)
  assert.equal(f.get(staff, c.id).status, 'human')
  assert.throws(() => f.jobs.staff.context(job), denied)
  assert.throws(() => f.jobs.update(publisher, { op: 'approve', id: c.job, team: f.team }))
  f.act({ ...config, id: plan, rev: 3 }, supervisor)
  assert.throws(
    () =>
      f.update(
        f.get(staff, c.id, supervisor),
        { op: 'run', agent: f.agent, text: '尝试沿用旧规则' },
        supervisor,
      ),
    denied,
  )
  f.db.execute(f.user, { op: 'member.remove', team: f.team, id: recipient })
  f.jobs.staff.tick(f.board(staff).plans[0].next + 1)
  assert.equal(f.board(staff).plans[0].active, false)
  assert.equal(f.board(staff).cases.length, 1)
  assert.equal(f.prompts.length, 0)
})

test('SEC-05 · 生成中撤销个人委托，迟到内容不进入任务、记忆、交付或恢复后的历史', async (t) => {
  let begin!: () => void, finish!: () => void
  const started = new Promise<void>((resolve) => {
    begin = resolve
  })
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const f = setup(t, async (g) => {
    begin()
    await pending
    g.emit('模拟迟到内容')
    return { text: '模拟迟到内容', tokens: 4 }
  })
  const client = f.invite(),
    staff = f.hire({ dispatchers: [client] })
  const id = f.act(f.task(staff, { lane: 'personal', title: '个人交办标记' }), client)
  f.jobs.pump()
  await started
  const c = f.get(staff, id, client)
  const original = f.jobs.staff.job(f.jobs.staff.caseFile(f.team, id), c.job!)
  try {
    f.act({ op: 'status', staff, rev: 2, status: 'paused' })
    assert.throws(() => f.jobs.staff.context(original), denied)
    assert.doesNotMatch(JSON.stringify(f.get(staff, id, client)), /个人交办标记/)
  } finally {
    finish()
  }
  await f.jobs.close()
  const j = f.jobs.staff.job(f.jobs.staff.caseFile(f.team, id), c.job!)
  assert.equal(j.status, 'cancelled')
  assert.doesNotMatch(JSON.stringify(j), /模拟迟到内容/)
  assert.equal(f.board(staff, client).memories.length, 0)
  f.act({ op: 'status', staff, rev: 3, status: 'active' })
  assert.throws(() => f.get(staff, id, client), denied)
  assert.throws(
    () =>
      f.act(
        { op: 'remember', staff, lane: 'personal', fromCase: id, fromJob: c.job, text: '迟到内容' },
        client,
      ),
    denied,
  )
  assert.doesNotMatch(JSON.stringify(f.board(staff, client)), /个人交办标记|模拟迟到内容/)
})

test('试岗确认与交接授权跨 SQLite 冷启动保留，草稿修订不改变已发布岗位能力', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-employee-handover-'))
  t.diagnostic('本用例隔离目录 ' + dir)
  const file = join(dir, 'staff.sqlite')
  const open = () =>
    new Store(file, () => [{ id: 'local', name: '测试模型', provider: 'local', ready: true, context: 8192 }])
  const worker = (db: Store) =>
    new Jobs(new Runtime(db, async (g) => ({ text: '已完成本工号的核验 ' + g.text, tokens: 5 })))
  let db = open(),
    jobs = worker(db)
  const restart = async () => {
    await jobs.close()
    db.db.close()
    db = open()
    jobs = worker(db)
  }
  try {
    const { user } = db.onboard()
    const state = db.state(user),
      team = state.team.id,
      a = state.team.agents[0]
    const next = db.onboard().user
    db.execute(next, {
      team,
      op: 'team.join',
      code: db.execute(user, { team, op: 'invite', role: 'member' }),
    })
    const call = (x: Action, who = user) => jobs.staff.handle(who, { ...x, team })
    const { id: staff } = call({
      op: 'profile',
      stamp: state.staffStamp,
      name: '测试岗位',
      title: '复核员',
      department: '测试组',
      manager: user,
      duties: '核对交接事项',
      agents: [a.id],
    }) as { id: string }
    const trial = await confirmEmployeeTrial(call, staff, a.id, () => jobs.pump())
    const review = () => call({ op: 'detail', staff, id: trial }) as CaseDetail
    const original = review().confirmation
    assert.ok(original && review().outputs[0].answer)
    await restart()
    assert.deepEqual(review().confirmation, original)
    db.execute(user, {
      team,
      op: 'agent.save',
      id: a.id,
      rev: a.rev,
      config: { ...a.draft, prompt: '修订草稿不改变上线版本' },
    })
    call({ op: 'status', staff, rev: 1, status: 'active' })
    const dispatch = (title: string) =>
      (
        call({
          op: 'create',
          staff,
          lane: 'post',
          agent: a.id,
          nonce: uid(),
          title,
          text: '待交接',
          deadline: Date.now() + 180000,
          due: Date.now() + 60000,
        }) as { id: string }
      ).id
    const shown = dispatch('批准移交'),
      hidden = dispatch('保留给管理员')
    const preview = call({ op: 'handoverPreview', staff, manager: next }) as StaffHandover
    call({ op: 'handover', id: staff, rev: 2, manager: next, stamp: preview.stamp, cases: [shown] })
    await restart()
    const board = call({ op: 'board', staff }, next) as StaffBoard
    assert.deepEqual(
      board.cases.map((c) => c.id),
      [shown],
    )
    assert.equal(board.cases[0].status, 'human')
    assert.equal(board.cases[0].takenBy, next)
    assert.throws(() => call({ op: 'detail', staff, id: hidden }, next), denied)
    assert.equal((call({ op: 'board', staff }) as StaffBoard).roster[0].profile?.trial?.proof, original.proof)
    assert.equal(db.db.prepare("SELECT count(*) AS n FROM jobs WHERE status='scheduled'").get()?.n, 0)
  } finally {
    await jobs.close()
    if (db.db.isOpen) db.db.close()
    rmSync(dir, { recursive: true })
    t.diagnostic('已清理 ' + dir)
  }
})
