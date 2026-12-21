import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { AppError, trialHash, uid } from '../../../src/domain/core.ts'
import { newService } from '../../../src/modules/mcp/mcp.ts'
import { application } from '../../../src/bootstrap/http.ts'
import { configureEnvironment } from '../../../src/modules/execution/environments.ts'
import type { Sandboxes } from '@mira/runner/sandbox'
import { businessApi } from '../../../src/modules/operations/operations.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import { checkTool } from '../../../src/modules/operations/business-policy.ts'
import { libraryScope } from '../../../src/modules/knowledge/library-access.ts'
import { ImpactRequired, impactApi } from '../../../src/modules/governance/impact.ts'
import { standardEnvironment } from '@mira/domain/execution'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Service } from '@mira/contracts/mcp'
import type { ImpactInbox, ImpactView } from '@mira/domain/impact'
import type { StaffBoard } from '@mira/domain/staff'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'

const local = () =>
  ['local', 'alt'].map((id) => ({ id, name: id, provider: 'local' as const, ready: true, context: 8192 }))
const denied = (e: unknown) => e instanceof AppError && e.status === 403
function preview(fn: () => unknown) {
  try {
    fn()
  } catch (e) {
    if (e instanceof ImpactRequired) return e.preview
    throw e
  }
  assert.fail('应在实际变更前返回影响清单')
}
async function asyncPreview(fn: () => Promise<unknown>) {
  try {
    await fn()
  } catch (e) {
    if (e instanceof ImpactRequired) return e.preview
    throw e
  }
  assert.fail('应在实际变更前返回影响清单')
}
function setup(t: TestContext, file = ':memory:') {
  const store = new Store(file, local)
  store.telemetry = undefined
  const account = store.onboard(),
    user = account.user,
    team = store.profile(user).teams[1].id
  const runtime = new Runtime(store, async (g) => {
    g.emit('已核实')
    return { text: '已核实', tokens: 3 }
  })
  const jobs = new Jobs(runtime)
  t.after(async () => {
    await jobs.close()
    store.db.close()
  })
  const space = () => store.space(user, team).team
  const act = (x: Action, discovered?: Service) => store.execute(user, { team, ...x }, discovered)
  const view = (x: Action = { op: 'list' }, who = user) => impactApi(store, who, { team, ...x }) as ImpactView
  const notices = (who = user) => impactApi(store, who, { team, op: 'notices' }) as ImpactInbox
  const invite = (role = 'member') => {
    const m = store.onboard().user
    store.execute(m, { op: 'team.join', code: act({ op: 'invite', role }) })
    return m
  }
  const service = newService(
    { id: 'impact-local', name: '模拟服务', type: 'sample', description: '' },
    ['甲', '乙'].map((name) => ({
      id: 'cap-' + name,
      name: '工具' + name,
      kind: 'tool' as const,
      readOnly: true,
      desc: '本地核对',
      schema: { type: 'object' },
    })),
  )
  service.allowed = service.capabilities.map((c) => c.id)
  const initial = space()
  initial.services.push(service)
  store.write(initial)
  const publish = (name: string, config: Partial<AgentConfig>) => {
    const id = act({
      op: 'agent.save',
      config: { ...emptyConfig('local'), name, prompt: '绝不复制的提示正文', ...config },
    })!
    act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '' })
    return id
  }
  const [a, b] = service.allowed.map((cap, i) =>
    publish(i ? '乙助手' : '甲助手', { services: [{ id: service.id, caps: [cap] }] }),
  )
  const staff = (x: Action) =>
    jobs.staff.handle(user, {
      team,
      ...(x.op === 'profile' ? { stamp: store.state(user, team).staffStamp } : {}),
      ...x,
    }) as { id: string }
  const hire = (code: string, agent = a, more: Record<string, unknown> = {}) => {
    const id = staff({
      op: 'profile',
      name: '工号' + code,
      code,
      manager: user,
      agents: [agent],
      title: '核对',
      department: '团队',
      duties: '不复制的岗位要求',
      ...more,
    }).id
    confirmTrialFixture(jobs, user, team, id, agent)
    staff({ op: 'status', staff: id, rev: 1, status: 'active' })
    return id
  }
  const plan = (id: string, agent = a) =>
    staff({
      op: 'plan',
      staff: id,
      title: '不复制的计划标题',
      text: '不复制的办理说明',
      agent,
      hours: 8,
      repeat: 'daily',
      time: '09:00',
      useMemory: false,
    }).id
  const assign = (id: string, lane: 'post' | 'personal', agent = a) =>
    staff({
      op: 'create',
      staff: id,
      lane,
      title: '绝密委托标题',
      text: '绝密委托正文',
      nonce: uid(),
      agent,
      useMemory: false,
      deadline: Date.now() + 600000,
    }).id
  const trial = async (id: string) => {
    await runtime.run(
      user,
      { team, id, mode: 'draft', rev: 1, text: '核实' },
      new AbortController().signal,
      () => {},
    )
    return store.runs(team).find((r) => r.agentId === id && r.v === null)!
  }
  return {
    store,
    team,
    user,
    space,
    act,
    jobs,
    runtime,
    service,
    staff,
    hire,
    assign,
    plan,
    trial,
    invite,
    publish,
    a,
    b,
    view,
    notices,
    account,
  }
}

test('甲乙工具共用服务，原样刷新不打断，定义变化只影响甲的草稿、版本、岗位、计划、试跑、审批和任务', async (t) => {
  const f = setup(t)
  const manager = f.invite(),
    reviewer = f.invite('publisher')
  const aa = f.hire('A', f.a, { manager }),
    bb = f.hire('B', f.b)
  const pa = f.plan(aa),
    pb = f.plan(bb, f.b)
  const trialA = await f.trial(f.a),
    trialB = await f.trial(f.b)
  const review = f.act({
    op: 'agent.review',
    id: f.a,
    rev: 1,
    note: '不复制的申请说明',
    audience: 'team',
    reviewer,
  })
  const caseA = f.assign(aa, 'post'),
    caseB = f.assign(bb, 'post', f.b),
    personal = f.assign(aa, 'personal')
  const job = (id: string) => f.jobs.staff.caseFile(f.team, id).job!
  const ids = [job(caseA), job(caseB), job(personal)]
  const sync = { op: 'service.sync', id: f.service.id, source: f.service.source, impactCheck: true }
  const before = f.space()
  const baseline = f.notices().unread
  for (let i = 0; i < 2; i++) f.act(sync, structuredClone(f.service))
  assert.ok(f.space().services[0].at > before.services[0].at)
  assert.equal(f.notices().unread, baseline)
  assert.equal(f.space().reviews![0].status, 'pending')
  assert.equal(f.jobs.staff.plans(f.team, aa)[0].active, true)
  const next = structuredClone(f.service)
  next.capabilities[0].desc = '本次不同的定义'
  const p = preview(() => f.act(sync, next))
  assert.deepEqual(
    new Set(p.items.map((i) => i.kind)),
    new Set(['version', 'employee', 'plan', 'trial', 'review', 'job']),
  )
  for (const id of [f.a + '/draft', f.a + '/1', aa, pa, trialA.id, review, ids[0]])
    assert.ok(
      p.items.some((i) => i.id === id),
      String(id),
    )
  for (const id of [f.b + '/draft', f.b + '/1', bb, pb, trialB.id, ids[1], ids[2]])
    assert.ok(!p.items.some((i) => i.id === id))
  assert.doesNotMatch(JSON.stringify(p), /绝密|不复制|工具乙|乙助手|schema|description/)
  assert.deepEqual(f.space().services[0].allowed, f.service.allowed)
  assert.equal(f.notices().unread, baseline)
  assert.equal(f.space().reviews![0].status, 'pending')
  assert.equal(f.jobs.staff.plans(f.team, aa)[0].active, true)
  const extra = f.plan(aa)
  const fresh = preview(() => f.act({ ...sync, impactLock: p.lock }, next))
  assert.equal(fresh.changed, true)
  assert.notEqual(fresh.lock, p.lock)
  assert.ok(fresh.items.some((i) => i.id === extra))
  const altered = structuredClone(next)
  altered.capabilities[0].desc = '第三个定义'
  assert.notEqual(preview(() => f.act({ ...sync, impactLock: fresh.lock }, altered)).lock, fresh.lock)
  f.act({ ...sync, impactLock: fresh.lock }, next)
  assert.deepEqual(f.space().services[0].allowed, [f.service.allowed[1]])
  assert.equal(f.space().reviews![0].status, 'expired')
  assert.ok(f.jobs.staff.plans(f.team, aa).every((p) => !p.active && !p.epoch))
  assert.equal(f.jobs.staff.plans(f.team, bb)[0].active, true)
  assert.throws(() => f.jobs.staff.context(f.jobs.staff.job(f.jobs.staff.caseFile(f.team, caseA), ids[0])))
  assert.ok(f.jobs.staff.context(f.jobs.staff.job(f.jobs.staff.caseFile(f.team, caseB), ids[1])))
  assert.deepEqual(f.view().records[0].items, fresh.items)
  assert.deepEqual(f.view().records[0].changes, fresh.changes)
  assert.ok(f.notices(manager).notices[0].items.some((i) => i.id === aa))
  assert.ok(f.notices(reviewer).notices[0].items.some((i) => i.id === review))
  assert.doesNotMatch(JSON.stringify(f.notices(manager)), /绝密|不复制|乙助手/)
  const row = f.notices(manager).notices[0]
  const other = f.notices().unread
  impactApi(f.store, manager, { op: 'read', team: f.team, ids: [row.id] })
  assert.ok(f.notices(manager).notices.find((n) => n.id === row.id)!.seen)
  assert.equal(f.notices().unread, other)
})

test('问题 02 · 连续原样刷新两次后计划只派一件，撤销甲授权不影响乙的在途任务', async (t) => {
  const f = setup(t)
  const reviewer = f.invite('publisher')
  const a = f.hire('A', f.a),
    b = f.hire('B', f.b)
  const plan = f.plan(a)
  const board = () => f.jobs.staff.handle(f.user, { op: 'board', team: f.team, staff: a }) as StaffBoard
  const due = board().plans[0].next
  const trial = await f.trial(f.a)
  assert.equal(trial.status, 'done')
  const review = f.act({ op: 'agent.review', id: f.a, rev: 1, note: '核对', audience: 'team', reviewer })
  const request = () => f.space().reviews!.find((r) => r.id === review)!
  const running = (id: string) => {
    const c = f.jobs.staff.caseFile(f.team, id)
    return f.jobs.staff.context(f.jobs.staff.job(c, c.job!))
  }
  const first = f.assign(a, 'post'),
    second = f.assign(b, 'post', f.b)
  for (let i = 0; i < 2; i++) {
    f.act({ op: 'service.sync', id: f.service.id, source: f.service.source }, structuredClone(f.service))
    const team = f.space()
    assert.equal(trialHash(team, team.agents.find((agent) => agent.id === f.a)!.draft, f.a), trial.hash)
    assert.equal(request().status, 'pending')
    assert.equal(request().proof?.runId, trial.id)
    assert.ok(running(first))
    assert.ok(running(second))
    assert.equal(board().plans[0].active, true)
    assert.equal(board().plans[0].next, due)
  }
  f.jobs.staff.tick(due)
  f.jobs.staff.tick(due)
  const dispatched = board().cases.filter((c) => c.plan === plan)
  assert.equal(dispatched.length, 1)
  assert.ok(running(dispatched[0].id))
  assert.ok(board().plans[0].next > due)
  const service = f.space().services.find((s) => s.id === f.service.id)!
  f.act({
    op: 'service.update',
    id: service.id,
    at: service.at,
    enabled: true,
    allowed: [f.service.allowed[1]],
  })
  assert.equal(request().status, 'expired')
  assert.equal(board().plans[0].active, false)
  assert.throws(() => running(first))
  assert.throws(() => running(dispatched[0].id))
  assert.ok(running(second))
})

test('锁定表单与依赖快照，换模型、停用环境和调整协作子版本授权时需重新核对，纯名称变更免重测', async (t) => {
  const f = setup(t)
  const nested = f.publish('协办主助手', { links: [{ id: f.a, v: 1, brief: '交接要求不复制' }] })
  const disabled = {
    op: 'service.update',
    id: f.service.id,
    at: f.service.at,
    enabled: true,
    allowed: [f.service.allowed[1]],
    impactCheck: true,
  }
  const p = preview(() => f.act(disabled))
  assert.ok(p.items.some((i) => i.id === nested + '/1'))
  assert.ok(!p.items.some((i) => i.id === f.b + '/1'))
  const alternate = {
    op: 'model.update',
    models: ['alt'],
    defaultModel: 'alt',
    impactCheck: true,
    impactLock: p.lock,
  }
  const other = preview(() => f.act(alternate))
  assert.ok(other.changed && other.items.some((i) => i.id === f.b + '/1'))
  assert.deepEqual(f.space().models, ['local'])
  f.act({ ...alternate, impactLock: other.lock })
  assert.deepEqual(f.space().models, ['alt'])
  const update = (x: Action) => configureEnvironment(f.store, {} as Sandboxes, f.user, x, () => {})
  const input = { ...standardEnvironment, op: 'save', team: f.team, enabled: false, impactCheck: true }
  const env = await asyncPreview(() => update(input))
  assert.ok(env.items.some((i) => i.id === nested + '/1'))
  await update({ ...input, impactLock: env.lock })
  assert.equal(f.space().environments![0].enabled, false)
  const n = f.notices().unread
  await update({ ...input, name: '环境改名', revision: 2 })
  assert.equal(f.notices().unread, n)
})

test('外发授权按助手范围预览，重试连接变更不受写入时钟影响，通知不带地址和连接说明', (t) => {
  const f = setup(t)
  const model = f.act({
    op: 'connector.save',
    kind: 'chat',
    name: '测试模型',
    model: 'offline',
    url: 'https://model.example.test/v1',
    description: '内部连接说明',
  })!
  f.act({ op: 'model.update', models: ['local', model], defaultModel: 'local' })
  const a = f.publish('外发甲', { model }),
    b = f.publish('外发乙', { model })
  const rule = {
    team: f.team,
    op: 'save',
    target: model,
    agents: [a],
    fields: ['question'],
    rev: 0,
    until: Date.now() + 600000,
    confirm: true,
    impactCheck: true,
  }
  const change = (x: Action) => egressApi(f.store, f.user, x)
  const p = preview(() => change(rule))
  assert.deepEqual(
    p.items.map((i) => i.id),
    [a + '/draft', a + '/1'],
  )
  change({ ...rule, impactLock: p.lock })
  const at = f.store.registry.get(f.team, model)!.at
  const toggle = { op: 'connector.toggle', id: model, at, impactCheck: true }
  const c = preview(() => f.act(toggle))
  assert.ok(c.items.some((i) => i.id === b + '/1'))
  assert.equal(f.store.registry.get(f.team, model)!.at, at)
  const original = Date.now
  try {
    Date.now = () => at + 20000
    f.act({ ...toggle, impactLock: c.lock })
  } finally {
    Date.now = original
  }
  assert.equal(f.store.registry.list(f.team).find((v) => v.id === model)?.enabled, false)
  assert.deepEqual(f.view().records[0].items, c.items)
  assert.doesNotMatch(JSON.stringify([c, f.notices(), f.view()]), /model\.example|内部连接说明/)
})

test('新文档试算产生的随机 ID 不破坏重试，预览不落原文、不会提交删除', (t) => {
  const f = setup(t)
  const library = f.act({ op: 'kb.create', name: '岗位资料', scope: 'team' })!
  const service = f.space().services.find((s) => s.id === library)!
  f.publish('资料助手', { services: [{ id: library, caps: service.allowed }] })
  const operation = {
    op: 'kb.save',
    id: library,
    content: '绝密正文，不应写入影响清单',
    name: '文档标题也不应复制',
    impactCheck: true,
  }
  const p = preview(() => f.act(operation))
  assert.doesNotMatch(JSON.stringify(p), /绝密正文|文档标题/)
  const count = () =>
    f.store.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE team=? AND service=?').get(f.team, library)
      ?.n
  assert.equal(count(), 0)
  const id = f.act({ ...operation, impactLock: p.lock })!
  assert.equal(count(), 1)
  const remove = { op: 'kb.remove', id: library, doc: id, v: 1, impactCheck: true }
  const del = preview(() => f.act(remove))
  assert.equal(count(), 1)
  f.act({ ...remove, impactLock: del.lock })
  assert.equal(count(), 0)
  assert.doesNotMatch(JSON.stringify(f.view()), /绝密正文|文档标题/)
})

test('岗位档案预览不触发取消，紧急停用无需等待预览且只暂停命中的计划', async (t) => {
  const f = setup(t)
  const staff = f.hire('A', f.a, { tools: [{ service: f.service.id, cap: f.service.allowed[0] }] }),
    other = f.hire('B', f.b)
  f.plan(staff)
  f.plan(other, f.b)
  const c = f.assign(staff, 'post')
  const profile = {
    op: 'profile',
    id: staff,
    name: '新名字',
    code: 'A',
    agents: [f.a],
    manager: f.user,
    department: '团队',
    title: '复核',
    duties: '重新核对',
    rev: 2,
    impactCheck: true,
  }
  const p = preview(() => f.staff(profile))
  assert.deepEqual(preview(() => f.staff({ ...profile, staff: other })).items, p.items)
  const current = f.jobs.staff.caseFile(f.team, c)
  assert.equal(current.status, 'working')
  assert.ok(f.jobs.staff.context(f.jobs.staff.job(current, current.job!)))
  assert.ok(p.items.some((i) => i.id === current.job))
  await businessApi(f.store, f.user, {
    op: 'stop',
    rev: 0,
    team: f.team,
    kind: 'tool',
    key: f.service.id + '/' + f.service.allowed[0],
    reason: '本地紧急验证',
    impactCheck: true,
  })
  assert.equal(f.jobs.staff.plans(f.team, staff)[0].active, false)
  assert.equal(f.jobs.staff.plans(f.team, other)[0].active, true)
  assert.throws(
    () => checkTool(f.space(), f.a, staff, { service: f.service.id, cap: f.service.allowed[0], args: {} }),
    denied,
  )
})

test('按工号追踪直接和继承授权，批量复核有时效，回收只改变勾选人员的业务操作', async (t) => {
  const f = setup(t)
  const now = Date.now(),
    day = 86400000
  const until = now + day * 150
  const op = { service: f.service.id, cap: f.service.allowed[0] }
  const hire = (code: string) => f.hire(code, f.a, { tools: [op], until: now + day * 200 })
  const [a, b, c] = ['A', 'B', 'C'].map(hire)
  const reviewer = f.invite()
  const rule = {
    op: 'rule',
    team: f.team,
    rev: 0,
    service: op.service,
    tool: op.cap,
    enabled: true,
    agents: [f.a],
    people: [a, b, c],
    approvers: [reviewer],
    fields: [],
    results: [],
    kind: 'query',
    until,
    reason: '按工号核对',
    impactCheck: true,
  }
  const previewRule = await asyncPreview(() => businessApi(f.store, f.user, rule))
  await businessApi(f.store, f.user, { ...rule, impactLock: previewRule.lock })
  const only = f.view({ op: 'list', code: 'a' })
  const bOnly = f.view({ op: 'list', code: 'B' })
  assert.throws(
    () => f.view({ op: 'review', ids: [bOnly.grants[0].id], code: 'A', stamp: only.stamp }),
    /无效/,
  )
  assert.ok(only.grants.length && only.grants.every((g) => g.code === 'A'))
  const inherited = only.grants.find((g) => g.kind === 'tool' && !g.direct)!
  const direct = only.grants.filter((g) => g.direct && ['business', 'agent', 'tool'].includes(g.kind))
  assert.ok(inherited.source.includes('甲助手'))
  assert.equal(inherited.until, until)
  assert.deepEqual(new Set(inherited.sourceIds), new Set(direct.map((g) => g.id)))
  assert.throws(() => f.view({ op: 'list' }, reviewer), denied)
  assert.throws(() => f.view({ op: 'list' }, a), denied)
  assert.throws(() => f.view({ op: 'list', team: f.team }, f.store.onboard().user), denied)
  assert.throws(() => f.view({ op: 'list', code: 'wrong' }), /工号/)
  const selected = [inherited.id, direct[0].id]
  const reviewed = f.view({ op: 'review', ids: selected, code: 'A', stamp: only.stamp })
  assert.ok(
    reviewed.grants
      .filter((g) => selected.includes(g.id))
      .every((g) => !g.due && g.reviewed && g.next === g.reviewed + 90 * day),
  )
  assert.ok(reviewed.grants.filter((g) => !selected.includes(g.id)).every((g) => g.due))
  assert.throws(() => f.view({ op: 'revoke', ids: selected, code: 'A', stamp: reviewed.stamp }), /直接授权/)
  assert.throws(() => f.view({ op: 'review', ids: selected, code: 'A', stamp: only.stamp }), /清单/)
  const original = Date.now
  try {
    Date.now = () => now + 91 * day
    const due = f.view({ op: 'list', code: 'A' })
    assert.ok(due.grants.every((g) => g.due))
    assert.ok(due.grants.some((g) => g.flags.includes('长期闲置')))
    assert.ok(f.notices().due >= due.grants.length)
  } finally {
    Date.now = original
  }
  const initial = f.view()
  const ids = initial.grants.filter((r) => r.kind === 'business' && r.code !== 'B').map((r) => r.id)
  const revoke = { op: 'revoke', stamp: initial.stamp, ids }
  assert.equal(ids.length, 2)
  assert.throws(() => f.view({ ...revoke, ids: [ids[0], ids[0]] }), /重复/)
  assert.throws(() => f.view({ ...revoke, ids: [...ids, uid()] }), /无效/)
  for (const id of [a, b, c]) f.plan(id)
  const plan = preview(() => f.view(revoke))
  assert.ok(
    plan.items.some((i) => i.id === a) &&
      plan.items.some((i) => i.id === c) &&
      !plan.items.some((i) => i.id === b),
  )
  assert.deepEqual(f.space().business!.rules[0].people, [a, b, c])
  const result = f.view({ ...revoke, impactLock: plan.lock })
  assert.deepEqual(result.records[0].changes, plan.changes)
  assert.equal(result.records[0].changes.length, 2)
  assert.deepEqual(f.space().business!.rules[0].people, [b])
  assert.ok(f.jobs.staff.plans(f.team, b)[0].active)
  assert.ok([a, c].every((id) => !f.jobs.staff.plans(f.team, id)[0].active))
  const use = (id: string) => checkTool(f.space(), f.a, id, { ...op, args: {} })
  assert.throws(() => use(a), denied)
  assert.throws(() => use(c), denied)
  assert.ok(use(b))
  assert.throws(() => f.view({ ...revoke, impactLock: plan.lock }), /清单/)
  try {
    Date.now = () => until + 1
    assert.throws(() => use(b), denied)
    assert.ok(
      f
        .view({ op: 'list', code: 'B' })
        .grants.find((g) => g.kind === 'business')!
        .flags.includes('已到期'),
    )
  } finally {
    Date.now = original
  }
})

test('团队知识范围回收后不回落为可检索，复核清单没有文档、Skill 正文、工具参数和私人委托', (t) => {
  const f = setup(t)
  const id = f.act({ op: 'kb.create', name: '制度资料', scope: 'team' })!
  f.act({ op: 'kb.save', id, content: '秘密规则原文', name: '秘密资料标题' })
  const skill = f.act({
    op: 'skill.save',
    scope: 'team',
    name: '业务规则',
    slug: 'team-knowledge',
    description: '秘密技能说明',
    content: '秘密技能正文',
  })!
  const s = f.space().services.find((s) => s.id === id)!
  const agent = f.publish('岗位助手', { services: [{ id, caps: s.allowed }], skills: [{ id: skill, v: 1 }] })
  const a = f.hire('A', agent),
    b = f.hire('B', agent)
  f.act({
    op: 'kb.policy',
    id,
    scope: 'team',
    revision: s.policy!.revision,
    at: s.at,
    grants: [
      { id: a, level: 'read' },
      { id: b, level: 'search' },
    ],
  })
  const initial = f.view()
  assert.ok(initial.grants.some((g) => g.kind === 'skill' && !g.direct))
  assert.ok(initial.grants.some((g) => g.kind === 'knowledge' && g.direct && g.code === 'A'))
  assert.doesNotMatch(JSON.stringify(initial), /秘密|绝密|不复制|prompt|contents?|schema|docs|duties|委托/)
  const grant = initial.grants.find((g) => g.kind === 'knowledge' && g.code === 'A' && g.direct)!
  const revoke = { op: 'revoke', ids: [grant.id], stamp: initial.stamp }
  const p = preview(() => f.view(revoke))
  assert.doesNotMatch(JSON.stringify(p), /秘密|绝密|不复制/)
  f.view({ ...revoke, impactLock: p.lock })
  const after = f.space()
  const next = after.services.find((s) => s.id === id)!
  assert.throws(() => libraryScope(after, next, [a]), denied)
  assert.throws(() => libraryScope(after, next, [a], 'read'), denied)
  assert.doesNotThrow(() => libraryScope(after, next, [b]))
  assert.throws(() => libraryScope(after, next, [b], 'read'), denied)
})

test('专属 Skill 未绑定岗位且负责人离开后，管理员可发现两类风险，但不能读取专属内容', (t) => {
  const f = setup(t)
  const editor = f.invite('editor'),
    employee = f.hire('A')
  f.store.execute(editor, {
    op: 'skill.save',
    team: f.team,
    scope: 'restricted',
    employeeIds: [employee],
    name: '保密方法名称',
    slug: 'private-name',
    description: '保密说明',
    content: '保密方法原文',
  })
  const first = f.view()
  const skill = first.grants.find((g) => g.kind === 'skill')!
  assert.ok(skill.flags.includes('超出职责'))
  assert.ok(!skill.flags.includes('无人负责'))
  f.view({ op: 'review', stamp: first.stamp, ids: [skill.id] })
  f.act({ op: 'member.remove', id: editor })
  const next = f.view({ op: 'list', code: 'A' })
  const missing = next.grants.find((g) => g.id === skill.id)!
  assert.ok(missing.due && missing.flags.includes('无人负责') && missing.flags.includes('超出职责'))
  assert.doesNotMatch(JSON.stringify([first, next, f.notices()]), /保密|private-name/)
})

test('岗位工具回收不重写旧试岗凭证，其他工号继续办理，旧清单不能覆盖新选择', (t) => {
  const f = setup(t)
  const tool = { service: f.service.id, cap: f.service.allowed[0] }
  const a = f.hire('A', f.a, { tools: [tool] }),
    b = f.hire('B', f.a, { tools: [tool] })
  const before = f.space().employees!.find((e) => e.id === b)!
  const view = f.view()
  const ids = view.grants.filter((g) => g.direct && g.kind === 'tool' && g.code === 'A').map((g) => g.id)
  const revoke = { op: 'revoke', stamp: view.stamp, ids }
  const p = preview(() => f.view(revoke))
  f.view({ ...revoke, impactLock: p.lock })
  const changed = f.space().employees!.find((e) => e.id === a)!
  assert.deepEqual(changed.tools, [])
  assert.equal(changed.status, 'trial')
  assert.equal(changed.trial, undefined)
  assert.deepEqual(
    f.space().employees!.find((e) => e.id === b),
    before,
  )
  assert.ok(f.assign(b, 'post'))
  assert.throws(() => f.view({ ...revoke, impactLock: p.lock }), /清单/)
})

test('真实 HTTP 服务强制预览且拒绝绕过，确认后清单、通知、复核结论可重开数据库读取', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-impact-test-'))
  const file = join(dir, 'impact.sqlite')
  const store = new Store(file, local)
  store.telemetry = undefined
  const session = store.onboard(),
    user = session.user,
    team = store.profile(user).teams[0].id
  const server = await application(store, { generate: async () => ({ text: '已核实', tokens: 1 }) })
  let closed = false
  async function close() {
    await server.dispose()
    store.db.close()
    closed = true
  }
  t.after(async () => {
    if (!closed) await close()
    rmSync(dir, { recursive: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  async function call(path: string, x: Action) {
    const r = await fetch(base + '/api/' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Cookie: 'mira_session=' + session.token,
        'X-Mira-User': user,
      },
      body: JSON.stringify({ team, ...x }),
    })
    return { status: r.status, body: await r.json() }
  }
  const profile = await call('staff', {
    op: 'profile',
    code: 'M01',
    name: '模拟岗',
    agents: [store.space(user, team).team.agents[0].id],
    manager: user,
    stamp: store.state(user, team).staffStamp,
    title: '业务办理',
    department: '采购',
    duties: '确认到货',
  })
  assert.equal(profile.status, 200)
  const view = (await call('impact', { op: 'list' })).body as ImpactView
  const reviewed = await call('impact', { op: 'review', stamp: view.stamp, ids: [view.grants[0].id] })
  assert.equal(reviewed.status, 200)
  const s = store.space(user, team).team.services[1]
  const op = { op: 'service.update', id: s.id, at: s.at, enabled: false, allowed: [], impactCheck: false }
  const blocked = await call('action', op)
  assert.equal(blocked.status, 409)
  assert.ok(blocked.body.impactPreview.items.length)
  assert.ok(store.space(user, team).team.services[1].enabled)
  assert.equal((await call('action', { ...op, impactLock: 'bad' })).status, 409)
  const ok = await call('action', { ...op, impactLock: blocked.body.impactPreview.lock })
  assert.equal(ok.status, 200)
  const before = (await call('impact', { op: 'notices' })).body as ImpactInbox
  assert.ok(before.unread)
  await close()
  const reopened = new Store(file, local)
  try {
    const after = impactApi(reopened, user, { op: 'list', team }) as ImpactView
    assert.deepEqual(impactApi(reopened, user, { op: 'notices', team }), before)
    assert.ok(after.grants.find((g) => g.id === view.grants[0].id)?.reviewed)
    assert.deepEqual(after.records[0].items, blocked.body.impactPreview.items)
    assert.equal(reopened.space(user, team).team.services[1].enabled, false)
  } finally {
    reopened.db.close()
  }
})

test('紧急停用共用助手的工具时，只有获该工具授权的工号暂停，另一工号可继续建计划', async (t) => {
  const f = setup(t)
  const cap = f.service.allowed[0]
  const a = f.hire('A', f.a, { tools: [{ service: f.service.id, cap }] }),
    b = f.hire('B')
  const pa = f.plan(a),
    pb = f.plan(b)
  const rev = f.jobs.staff.plans(f.team, a)[0].rev
  const ja = f.assign(a, 'post'),
    jb = f.assign(b, 'post')
  const post = (id: string) => f.jobs.staff.caseFile(f.team, id)
  const operation = {
    team: f.team,
    kind: 'tool',
    key: f.service.id + '/' + cap,
    reason: '限定停用',
    impactCheck: true,
  }
  await businessApi(f.store, f.user, { ...operation, op: 'stop', rev: 0 })
  const impacted = new Set(f.view().records[0].items.map((i) => i.id))
  for (const id of [a, pa, post(ja).job]) assert.ok(impacted.has(id!))
  for (const id of [b, pb, post(jb).job]) assert.ok(!impacted.has(id!))
  assert.throws(() => f.plan(a), /紧急停用/)
  assert.ok(f.plan(b))
  const active = (id: string) => f.jobs.staff.plans(f.team, id).every((p) => p.active)
  assert.ok(!active(a) && active(b))
  assert.equal(f.jobs.staff.plans(f.team, a)[0].rev, rev + 1)
  assert.throws(() => f.jobs.staff.context(f.jobs.staff.job(post(ja), post(ja).job!)), /紧急停用/)
  assert.ok(f.jobs.staff.context(f.jobs.staff.job(post(jb), post(jb).job!)))
  const resume = { ...operation, op: 'resume', rev: 1 }
  const p = await asyncPreview(() => businessApi(f.store, f.user, resume))
  await businessApi(f.store, f.user, { ...resume, impactLock: p.lock })
  assert.ok(!active(a) && active(b))
})

test('授权角色变更后重查通知资格，成员移除预览不泄漏或提前清理个人委托', (t) => {
  const f = setup(t)
  const person = f.invite('publisher')
  const staff = f.hire('A', f.a, { dispatchers: [person] })
  const review = f.act({
    op: 'agent.review',
    id: f.a,
    rev: 1,
    note: '内部',
    audience: 'team',
    reviewer: person,
  })
  const id = (
    f.jobs.staff.handle(person, {
      team: f.team,
      op: 'create',
      staff,
      agent: f.a,
      lane: 'personal',
      title: '私人委托',
      text: '敏感交办',
      nonce: uid(),
      deadline: Date.now() + 600000,
      useMemory: false,
    }) as { id: string }
  ).id
  const job = f.jobs.staff.caseFile(f.team, id).job!
  const request = { op: 'member.remove', id: person, impactCheck: true }
  const p = preview(() => f.act(request))
  assert.ok(p.items.some((i) => i.id === review))
  assert.ok(!JSON.stringify(p).includes(job) && !JSON.stringify(p).includes(id))
  assert.doesNotMatch(JSON.stringify(p), /私人|敏感交办/)
  const exists = () => f.store.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(job)
  assert.ok(exists())
  f.act({ ...request, impactLock: p.lock })
  assert.throws(() => f.notices(person), denied)
  assert.equal(exists(), undefined)
  f.store.execute(person, { team: f.team, op: 'team.join', code: f.act({ op: 'invite', role: 'member' }) })
  assert.equal(f.notices(person).notices.length, 0)
})

test('共同授权的知识库和专属 Skill 按工号收回，保留其他岗位原试岗依据与在途权限，最后一人撤销不扩大范围', (t) => {
  const f = setup(t)
  const initial = (code: string) => ({
    op: 'profile',
    name: '岗位' + code,
    code,
    manager: f.user,
    department: '测试',
    title: '核验',
    duties: '核对',
    agents: [f.a],
  })
  const [a, b, c] = ['A', 'B', 'C'].map((code) => f.staff(initial(code)).id)
  const library = f.act({ op: 'kb.create', name: '核对资料', scope: 'selected' })!
  const lib = f.space().services.find((s) => s.id === library)!
  f.act({
    op: 'kb.policy',
    id: library,
    scope: 'selected',
    at: lib.at,
    revision: 0,
    grants: [{ id: f.user, level: 'read' }, ...[a, b, c].map((id) => ({ id, level: 'search' }))],
  })
  const skill = f.act({
    op: 'skill.save',
    scope: 'restricted',
    name: '核对方法',
    slug: 'scope-check',
    employeeIds: [a, b],
    description: '内部说明',
    content: '仅岗位可用',
  })!
  const agent = f.publish('核对助手', {
    services: [{ id: library, caps: lib.allowed }],
    skills: [{ id: skill, v: 1 }],
  })
  for (const [i, id] of [a, b, c].entries()) {
    f.staff({ ...initial(['A', 'B', 'C'][i]), id, rev: 1, agents: [agent] })
    confirmTrialFixture(f.jobs, f.user, f.team, id, agent)
    f.staff({ op: 'status', staff: id, rev: 2, status: 'active' })
    f.plan(id, agent)
  }
  const grantB = f.space().employees!.find((e) => e.id === b)!.trial
  const post = f.jobs.staff.caseFile(f.team, f.assign(b, 'post', agent))
  const job = f.jobs.staff.job(post, post.job!)
  const inspect = () => f.jobs.staff.context(job)
  const use = () =>
    f.runtime.resolve(
      b,
      { team: f.team, id: agent, mode: 'live', rev: 1, text: '核实' },
      { staff: inspect() },
    )
  const original = use()
  assert.ok(original.deps.skills.some((s) => s.id === skill))
  function remove(code: string, kinds: string[]) {
    const view = f.view({ op: 'list', code })
    const selected = view.grants.filter((r) => r.direct && kinds.includes(r.kind)).map((r) => r.id)
    assert.equal(selected.length, kinds.length)
    const op = { op: 'revoke', code, ids: selected, stamp: view.stamp }
    const p = preview(() => f.view(op))
    assert.ok(!p.items.some((i) => i.id === c))
    if (code === 'A') assert.ok(!p.items.some((i) => i.id === b || i.id === job.id))
    return f.view({ ...op, impactLock: p.lock })
  }
  remove('A', ['knowledge', 'skill'])
  assert.deepEqual(f.space().employees!.find((e) => e.id === b)!.trial, grantB)
  assert.equal(use().scope, original.scope)
  assert.ok(use().deps.skills.some((s) => s.id === skill))
  assert.ok(f.jobs.staff.plans(f.team, b)[0].active)
  assert.ok(f.assign(b, 'post', agent))
  assert.throws(() => f.assign(a, 'post', agent))
  assert.ok(f.assign(c, 'post', agent))
  remove('B', ['skill'])
  assert.ok(f.assign(c, 'post', agent))
  assert.ok(
    !f.runtime.resolve(f.user, { team: f.team, id: agent, mode: 'live', rev: 1, text: '核实' }).deps.skills
      .length,
  )
  assert.ok(!f.view().grants.some((g) => g.kind === 'skill'))
  assert.ok(f.jobs.staff.plans(f.team, c)[0].active)
  const changed = f.space()
  changed.modelStamps = { local: 123 }
  f.store.write(changed)
  assert.throws(() => f.assign(c, 'post', agent), /授权|版本/)
})
