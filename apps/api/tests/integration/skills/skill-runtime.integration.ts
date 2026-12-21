import { egressApi } from '../../../src/modules/connections/egress.ts'
import { options } from '@mira/domain/egress'
import { confirmEmployeeTrial } from '../../../../../tests/helpers/employee-trial.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError, uid } from '../../../src/domain/core.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import type { CaseDetail } from '@mira/domain/staff'
import type { Lane } from '@mira/contracts/staff'
import { emptyConfig, type Action, type Agent } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Skill } from '@mira/contracts/skills'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
type Pin = AgentConfig['skills'][number]

function fixture(t: TestContext, concurrent = false) {
  const db = new Store(':memory:', () => [
    { id: 'local', name: 'test', provider: concurrent ? 'chat' : 'local', ready: true, context: 8192 },
  ])
  db.telemetry = undefined
  const { user } = db.onboard()
  const space = db.state(user).team
  const team = space.id
  if (concurrent)
    egressApi(db, user, {
      op: 'save',
      team,
      target: 'local',
      rev: 0,
      all: true,
      fields: options.model,
      confirm: true,
      until: Date.now() + 3600000,
    })
  const [main, other] = space.agents.filter((a) => a.live)
  const inputs: string[][] = []
  const runtime = new Runtime(db, async ({ system, text, history, emit }) => {
    const input = JSON.stringify({ system, text, history })
    inputs.push((input.match(/(?:正文|说明|文件|附录)_[a-z]+\d+/g) || []).sort())
    emit('已核对')
    return { text: '已核对', tokens: 3 }
  })
  const jobs = new Jobs(runtime)
  t.after(async () => {
    await jobs.close()
    db.db.close()
  })
  // 每次模型调用单独核对，连同附件路径一起检查，避免子助手或额外调用漏检。
  function expectInputs(...calls: string[][]) {
    assert.deepEqual(
      inputs.splice(0),
      calls.map((keys) => keys.flatMap((key) => ['正文_' + key, '文件_' + key, '附录_' + key]).sort()),
    )
  }
  const act = (x: Action) => db.execute(user, { ...x, team }) as string
  function skill(slug: string, access: Pick<Skill, 'agentIds' | 'employeeIds'>, previous?: Pin) {
    const v = (previous?.v || 0) + 1
    const key = slug + v
    const id = act({
      op: 'skill.save',
      name: slug,
      slug,
      scope: 'restricted',
      ...access,
      ...(previous && { ...previous, confirmAccess: true }),
      description: '说明_' + key,
      content: '正文_' + key,
      files: [{ name: 'references/文件_' + key + '.md', text: '附录_' + key }],
    })
    return { id, v }
  }
  function publish(a: Agent, skills: Pin[], extra: Partial<AgentConfig> = {}) {
    const { id, rev } = a
    const config = { ...emptyConfig('local'), name: a.draft.name, prompt: '核对订单', skills, ...extra }
    act({ op: 'agent.save', id, rev, config })
    act({ op: 'agent.publish', id, rev: rev + 1, audience: 'team', note: '' })
    return { id, v: a.releases.length + 1 }
  }
  const staffAction = (x: Action) => (jobs.staff.handle(user, { ...x, team }) as { id: string }).id
  function employee(name: string, agents = [main.id]) {
    const profile = {
      op: 'profile',
      name,
      agents,
      manager: user,
      title: '采购',
      department: '采购组',
      duties: '核价',
    }
    const id = staffAction({ ...profile, stamp: db.state(user, team).staffStamp })
    // 先取得数字成员 ID，再把岗位固定到包含专属 Skill 的发布版本。
    async function activate() {
      staffAction({ ...profile, id, rev: 1, stamp: db.state(user, team).staffStamp })
      await confirmEmployeeTrial(
        (x) => jobs.staff.handle(user, { team, ...x }),
        id,
        agents[0],
        () => jobs.pump(),
      )
      inputs.length = 0
      staffAction({ op: 'status', staff: id, rev: 2, status: 'active' })
    }
    return { id, activate }
  }
  function submit(staff: string, agent = main.id, lane: Lane = 'post', extra: Record<string, unknown> = {}) {
    return staffAction({
      op: 'create',
      staff,
      agent,
      lane,
      title: '订单核价',
      text: '核对订单',
      nonce: uid(),
      deadline: Date.now() + 60000,
      ...extra,
    })
  }
  async function finish(staff: string, id: string) {
    jobs.pump()
    for (let i = 0; i < 200; i++) {
      const c = jobs.staff.handle(user, { op: 'detail', team, staff, id }) as CaseDetail
      if (c.status !== 'working') return c
      await delay(5)
    }
    throw Error('岗位事项执行超时')
  }
  async function run(staff: string, agent = main.id, lane: Lane = 'post') {
    const c = await finish(staff, submit(staff, agent, lane))
    assert.equal(c.status, 'review', JSON.stringify(c.outputs))
    assert.equal(c.outputs[0].answer, '已核对')
  }
  return {
    user,
    team,
    space,
    main,
    other,
    runtime,
    jobs,
    act,
    skill,
    publish,
    employee,
    submit,
    finish,
    run,
    expectInputs,
  }
}

test('共用 Agent 按工号取交集，个人委托排除岗位专属 Skill', async (t) => {
  const { main, employee, skill, publish, run, expectInputs } = fixture(t)
  const buyer = employee('小采')
  const finance = employee('小财')
  publish(main, [
    skill('buyer', { employeeIds: [buyer.id] }),
    skill('finance', { employeeIds: [finance.id] }),
    skill('quote', { agentIds: [main.id], employeeIds: [buyer.id] }),
    skill('common', { agentIds: [main.id] }),
  ])
  await buyer.activate()
  await finance.activate()
  await run(buyer.id)
  expectInputs(['buyer1', 'quote1', 'common1'])
  await run(finance.id)
  expectInputs(['finance1', 'common1'])
  await run(buyer.id, main.id, 'personal')
  expectInputs(['common1'])
})

test('同工号并发办理岗位和个人委托，后发先完成时技能、附件和结果不互通', async (t) => {
  const { main, employee, skill, publish, runtime, submit, finish, act } = fixture(t, true)
  const buyer = employee('小采')
  publish(main, [skill('buyer', { employeeIds: [buyer.id] })])
  await buyer.activate()
  act({
    op: 'quota.save',
    scope: 'member',
    id: buyer.id,
    concurrent: 2,
    calls: 0,
    tokens: 0,
    cost: 0,
    rpm: 0,
  })
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const arrived = new Promise<void>((resolve) => {
    started = resolve
  })
  const inputs: string[] = []
  runtime.generate = async (g) => {
    const post = g.text.includes('订单甲')
    inputs.push(JSON.stringify([g.text, g.system, g.history]))
    if (post) {
      started()
      await gate
    }
    const text = post ? '岗位回执' : '个人回执'
    g.emit(text)
    return { text, tokens: 4 }
  }
  const first = finish(buyer.id, submit(buyer.id, main.id, 'post', { text: '核对订单甲' }))
  try {
    await Promise.race([arrived, first])
    assert.equal(inputs.length, 1)
    const second = await finish(buyer.id, submit(buyer.id, main.id, 'personal', { text: '核对订单乙' }))
    assert.equal(second.outputs[0]?.answer, '个人回执')
  } finally {
    release()
  }
  assert.equal((await first).outputs[0]?.answer, '岗位回执')
  assert.equal(inputs.length, 2)
  assert.match(inputs[0], /正文_buyer1/)
  assert.doesNotMatch(inputs[0], /订单乙|个人回执/)
  assert.doesNotMatch(inputs[1], /buyer1|订单甲|岗位回执/)
})

test('直接调用和草稿试跑不能从请求伪造岗位，数字成员不能跳过工作事项', async (t) => {
  const { main, employee, skill, publish, user, team, jobs, runtime, expectInputs } = fixture(t)
  const buyer = employee('小采')
  const { id, v } = publish(main, [skill('quote', { agentIds: [main.id], employeeIds: [buyer.id] })])
  await buyer.activate()
  const forged = {
    staff: buyer.id,
    employeeId: buyer.id,
    lane: 'post',
    assignment: { by: user, lane: 'post', caseId: uid() },
  }
  const request = { team, id, rev: v, mode: 'live' as const, text: '核价', ...forged }
  const signal = new AbortController().signal
  assert.throws(() => jobs.start(buyer.id, { op: 'send', agent: id, v, ...request }), denied)
  await assert.rejects(
    runtime.run(buyer.id, request, signal, () => {}),
    denied,
  )
  expectInputs()
  await runtime.run(user, request, signal, () => {})
  await runtime.run(user, { ...request, mode: 'draft', rev: main.rev + 1 }, signal, () => {})
  expectInputs([], [])
})

test('同一工号换助手仍须授权，撤销甲阻止排队任务，乙保留固定版本', async (t) => {
  const { main, other, employee, skill, publish, submit, finish, run, expectInputs } = fixture(t)
  const buyer = employee('小采', [main.id, other.id])
  const pin = skill('quote', { agentIds: [main.id, other.id], employeeIds: [buyer.id] })
  publish(main, [pin])
  publish(other, [pin])
  await buyer.activate()
  await run(buyer.id, main.id)
  await run(buyer.id, other.id)
  expectInputs(['quote1'], ['quote1'])
  const queued = submit(buyer.id, main.id)
  skill('quote', { agentIds: [other.id], employeeIds: [buyer.id] }, pin)
  assert.equal((await finish(buyer.id, queued)).status, 'failed')
  assert.throws(() => submit(buyer.id, main.id), denied)
  expectInputs()
  await run(buyer.id, other.id)
  expectInputs(['quote1'])
})

test('子助手不得引入上级未获准的专属方法，也不能借用未绑定到自己的工号', async (t) => {
  const { main, other, employee, skill, publish, run, expectInputs } = fixture(t)
  const buyer = employee('小采')
  const finance = employee('小财', [other.id])
  const shared = skill('post', { employeeIds: [buyer.id, finance.id] })
  const childOnly = skill('audit', { agentIds: [other.id] })
  const child = publish(other, [shared, childOnly])
  publish(main, [shared], { links: [{ ...child, brief: '复核金额' }] })
  await buyer.activate()
  await finance.activate()
  await run(finance.id, other.id)
  expectInputs(['post1', 'audit1'])
  await run(buyer.id)
  expectInputs([], ['post1'])
})

test('同一工号绑定主、子助手时，子助手只加载双方固定在同一版本的岗位 Skill', async (t) => {
  const { main, other, employee, skill, publish, run, expectInputs } = fixture(t)
  const buyer = employee('小采', [main.id, other.id])
  const access = { agentIds: [main.id, other.id], employeeIds: [buyer.id] }
  const quote = skill('quote', access)
  const audit = skill('audit', access)
  const updated = skill('audit', access, audit)
  const child = publish(other, [quote, updated])
  publish(main, [quote, audit], { links: [{ ...child, brief: '复核金额' }] })
  await buyer.activate()
  await run(buyer.id, other.id)
  expectInputs(['quote1', 'audit2'])
  await run(buyer.id)
  expectInputs(['quote1'], ['quote1', 'audit1'])
  await run(buyer.id, main.id, 'personal')
  expectInputs([], [])
})

test('新增版本不替换已发布助手的正文和附件，停用对旧版立即生效', async (t) => {
  const { main, employee, skill, publish, run, submit, act, expectInputs } = fixture(t)
  const buyer = employee('小采')
  const access = { agentIds: [main.id], employeeIds: [buyer.id] }
  const pin = skill('quote', access)
  publish(main, [pin])
  await buyer.activate()
  const latest = skill('quote', access, pin)
  await run(buyer.id)
  expectInputs(['quote1'])
  act({ op: 'skill.toggle', ...latest })
  assert.throws(() => submit(buyer.id), /停用/)
  expectInputs()
})

test('岗位 Skill 不授予 Agent 绑定的 MCP 操作权限', async (t) => {
  const { main, space, employee, skill, publish, run, submit, expectInputs } = fixture(t)
  const buyer = employee('小采')
  const service = space.services[1]
  const operation = { service: service.id, cap: service.allowed[0], args: { code: 'A01' } }
  publish(main, [skill('quote', { employeeIds: [buyer.id] })], {
    services: [{ id: service.id, caps: [operation.cap] }],
  })
  await buyer.activate()
  await run(buyer.id)
  expectInputs(['quote1'])
  assert.throws(() => submit(buyer.id, main.id, 'post', { operation, confirmed: true }), denied)
  expectInputs()
})
