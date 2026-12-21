import test from 'node:test'
import assert from 'node:assert/strict'
import type { Action } from '@mira/domain/types'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'
import { denied, setup } from '../../helpers/employees.ts'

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
