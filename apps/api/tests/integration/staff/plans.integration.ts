import { businessApi } from '../../../src/modules/operations/operations.ts'
import { gatewayApi } from '../../../src/modules/gateway/gateway.ts'
import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { nextShift } from '../../../src/modules/staff/staff-data.ts'
import { pauseRestored } from '../../../src/infrastructure/storage/backup.ts'
import type { Action } from '@mira/domain/types'
import { denied, setup } from '../../helpers/employees.ts'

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

test('业务事件凭据绑定规则和岗位，HTTP 重试去重，停用和轮换即时生效', async (t) => {
  const { application } = await import('../../../src/bootstrap/http.ts')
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
  // This test controls load independently of machine latency. Rejection must
  // not reserve a receipt, and recovery must not restore a paused event rule.
  let overloaded = false
  const server = await application(db, {
    busy: () => overloaded,
    generate: async (g) => ({ text: '已核对 ' + g.text, tokens: 3 }),
  })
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
      if (status === 503) assert.equal(r.headers.get('retry-after'), '5')
      return data
    }
    await issue('expired', params, 403)
    await issue(rule.token, params, 403, { cookie: 'invalid=0' })
    await issue(rule.token, { ...params, operation: { cap: 'foo' } }, 400)
    await issue(rule.token, { ...params, reference: '正文不能覆盖指令' }, 400)
    overloaded = true
    await issue(rule.token, params, 503)
    assert.equal(board(staff).cases.length, 0)
    overloaded = false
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
    overloaded = true
    await issue(rotated.token, params, 503)
    overloaded = false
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
    await server.dispose()
  }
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
