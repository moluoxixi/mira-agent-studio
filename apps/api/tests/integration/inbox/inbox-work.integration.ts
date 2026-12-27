import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { fingerprint, uid } from '../../../src/domain/core.ts'
import { inboxApi, inboxCount } from '../../../src/modules/inbox/inbox.ts'
import { businessApi } from '../../../src/modules/operations/operations.ts'
import { assignReviewer } from '../../../src/modules/job-review/public.ts'
import { put } from '../../../src/modules/quality/quality-data.ts'
import { notifications } from '../../../src/modules/quality/quality-cases.ts'
import { gatewayApi } from '../../../src/modules/gateway/gateway.ts'
import { impactApi } from '../../../src/modules/governance/impact.ts'
import type { ImpactInbox, ImpactView } from '@mira/domain/impact'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'
import { isPending, type InboxBoard, type InboxDestination, type InboxItem } from '@mira/domain/inbox'
import type { Action } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import type { StaffHandover } from '@mira/contracts/staff'
import type { WorkItem } from '@mira/domain/web'
import type { OperationRecord } from '@mira/domain/business'

function setup(t: TestContext) {
  const store = new Store(':memory:', () => [
    { id: 'local', name: '本机测试', provider: 'local', context: 8192, ready: true },
  ])
  const owner = store.onboard().user
  const team = store.profile(owner).teams[0].id
  const agent = store.space(owner, team).team.agents[0].id
  const jobs = new Jobs(
    new Runtime(store, async () => {
      throw Error('不可调用模型')
    }),
  )
  t.after(async () => {
    await jobs.close()
    store.db.close()
  })
  const act = (x: Action, user = owner) => store.execute(user, { team, ...x }) as string
  const invite = (role: Role = 'member') => {
    const user = store.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, user)
    return user
  }
  const member = invite()
  const list = (user: string) => {
    const b = inboxApi(store, user, { team, op: 'list' }) as InboxBoard
    assert.deepEqual(inboxCount(store, user, team), {
      pending: b.items.filter(isPending).length,
      unread: b.items.filter((i) => i.unread).length,
      overdue: b.items.filter((i) => i.status === 'overdue').length,
    })
    return b
  }
  const get = (user: string, category: InboxItem['category']) =>
    list(user).items.filter((i) => i.category === category)
  const open = (user: string, id: string) =>
    (inboxApi(store, user, { team, op: 'open', id }) as InboxDestination).path
  const start = (approval = false) =>
    jobs.start(member, { op: 'send', team, agent, v: 1, approval, text: '委托正文示记', nonce: uid() })
  const raw = (id: string) =>
    JSON.parse(String(store.db.prepare('SELECT body FROM jobs WHERE id=?').get(id)?.body)) as WorkItem
  const persist = (job: WorkItem) => {
    store.db
      .prepare('UPDATE jobs SET status=?,body=? WHERE id=? AND team=?')
      .run(job.status, JSON.stringify(job), job.id, team)
    if (job.assignment) jobs.staff.changed(job)
  }
  const staffCall = (x: Action, user = owner) => jobs.staff.handle(user, { team, ...x })
  const staffAct = (x: Action, user?: string) => (staffCall(x, user) as { id: string }).id
  const hire = (manager: string) => {
    const staff = staffAct({
      op: 'profile',
      stamp: store.state(owner, team).staffStamp,
      name: '小采',
      title: '核验员',
      department: '门店',
      duties: '核对交接记录',
      manager,
      agents: [agent],
      dispatchers: [member],
    })
    confirmTrialFixture(jobs, owner, team, staff, agent)
    staffAct({ op: 'status', staff, rev: 1, status: 'active' })
    return staff
  }
  const assign = (
    staff: string,
    user: string,
    lane: 'personal' | 'post',
    recipients?: { id: string; level: string }[],
  ) => {
    const id = staffAct(
      {
        op: 'create',
        lane,
        staff,
        agent,
        recipients,
        title: '委托标题示记',
        text: '委托正文示记',
        nonce: uid(),
        deadline: Date.now() + 600000,
        useMemory: false,
      },
      user,
    )
    const c = jobs.staff.caseFile(team, id)
    const j = jobs.staff.job(c, c.job!)
    jobs.staff.context(j)
    j.status = 'done'
    j.answer = '交付结论示记'
    j.origins = []
    persist(j)
    return id
  }
  return {
    store,
    team,
    agent,
    owner,
    jobs,
    act,
    invite,
    member,
    list,
    get,
    open,
    start,
    raw,
    persist,
    staffCall,
    staffAct,
    hire,
    assign,
  }
}

test('任务审批仅当前处理人收到，驳回、重试、补件和完成替换原状态，来源失效关闭详情', (t) => {
  const { team, agent, owner, jobs, invite, member, list, get, open, start, raw, persist } = setup(t)
  const alternate = invite('publisher')
  const { id, session } = start(true)
  assert.equal(raw(id).assignedReviewer, owner)
  assert.equal(get(alternate, 'approval').length, 0)
  assert.equal(list(member).pending, 0)
  const [approval] = get(owner, 'approval')
  assert.ok(approval.due)
  assert.doesNotMatch(JSON.stringify(approval), /委托正文示记/)
  assert.equal(open(owner, approval.id), 'tasks/review/' + id)
  assert.equal(list(owner).unread, 0)
  jobs.update(owner, { team, id, op: 'reject', reason: '需要补充说明' })
  assert.throws(() => open(owner, approval.id))
  assert.equal(list(owner).pending, 0)
  const [rejected] = get(member, 'failure')
  assert.equal(open(member, rejected.id), 'tasks/item/' + id)
  jobs.update(member, { team, id, op: 'retry' })
  assert.equal(get(member, 'failure').length, 0)
  assert.equal(list(owner).unread, 1)
  assert.throws(() => jobs.update(owner, { team, id, op: 'approve' }), { code: 'RECONFIRM_REQUIRED' })
  const [current] = jobs.list(owner, { team, op: 'list' }).approvals
  jobs.update(owner, {
    team,
    id,
    op: 'approve',
    commandId: 'after-retry',
    approvalRequestId: current.approvalRequestId,
    expectedRevision: current.updated,
  })
  assert.equal(get(owner, 'approval').length, 0)
  const j = raw(id)
  assert.equal(j.status, 'queued')
  j.status = 'paused'
  j.pauseReason = 'input'
  persist(j)
  const [input] = get(member, 'input')
  assert.equal(open(member, input.id), 'chat/' + agent + '/' + team + '/' + session)
  assert.throws(() => open(owner, input.id))
  j.status = 'done'
  delete j.pauseReason
  persist(j)
  assert.equal(get(member, 'task')[0].status, 'done')
  assert.equal(list(member).pending, 0)
  assert.throws(() => open(member, input.id))
  const handle = get(member, 'task')[0].id
  j.evidence = [
    { name: '失效依据', text: '材料示记', origin: { library: '未授权来源', doc: '已撤销依据', version: 1 } },
  ]
  persist(j)
  assert.equal(get(member, 'task').length, 0)
  assert.throws(() => open(member, handle))
})

test('任务审批到期仅催办新处理人，旧提醒不能转交、审批或读取新一轮', (t) => {
  const { store, team, owner, member, invite, get, open, start, raw, persist, jobs } = setup(t)
  const alternate = invite('publisher')
  const { id } = start(true),
    request = raw(id)
  const [prior] = get(owner, 'approval')
  assert.equal(open(owner, prior.id), 'tasks/review/' + id)
  const [first] = jobs.list(owner, { team, op: 'list' }).approvals
  const expired = {
    team,
    id,
    op: 'approve',
    commandId: 'expired',
    approvalRequestId: first.approvalRequestId,
    expectedRevision: first.updated,
  }
  request.deadline = Date.now() - 1
  persist(request)
  assert.throws(() => jobs.update(owner, expired), { code: 'RECONFIRM_REQUIRED' })
  assert.equal(assignReviewer(store.space(owner, team).team, request), true)
  assert.equal(request.assignedReviewer, alternate)
  persist(request)
  assert.equal(get(owner, 'approval').length, 0)
  assert.throws(() => open(owner, prior.id))
  assert.throws(() => jobs.update(owner, { op: 'approve', team, id }))
  assert.throws(() => jobs.update(owner, expired), { status: 403 })
  const [next] = get(alternate, 'approval')
  assert.ok(next.unread)
  assert.match(next.title, /超时/)
  assert.equal(get(member, 'task')[0].due, request.deadline)
  assert.equal(open(alternate, next.id), 'tasks/review/' + id)
  const [current] = jobs.list(alternate, { team, op: 'list' }).approvals
  assert.notEqual(current.approvalRequestId, first.approvalRequestId)
  assert.throws(() => jobs.update(alternate, expired), { code: 'RECONFIRM_REQUIRED' })
  jobs.update(alternate, {
    op: 'approve',
    team,
    id,
    commandId: 'after-transfer',
    approvalRequestId: current.approvalRequestId,
    expectedRevision: current.updated,
  })
  assert.equal(get(alternate, 'approval').length, 0)
  assert.equal(get(member, 'task')[0].status, 'progress')
})

test('到期升级只产生一个超时待办，重复扫描不重发，人工验收后停止提醒', (t) => {
  const { owner, invite, hire, assign, get, open, team, jobs, staffAct } = setup(t)
  const manager = invite(),
    staff = hire(manager)
  const id = assign(staff, manager, 'post')
  const [first] = get(manager, 'delivery').filter(isPending)
  assert.ok(first.due)
  open(manager, first.id)
  jobs.staff.tick(first.due + 1)
  const [late] = get(manager, 'delivery').filter(isPending)
  assert.equal(late.status, 'overdue')
  assert.ok(late.unread)
  assert.throws(() => open(manager, first.id))
  assert.equal(get(owner, 'delivery').filter(isPending).length, 0)
  open(manager, late.id)
  jobs.staff.tick(first.due + 2)
  assert.deepEqual(
    get(manager, 'delivery')
      .filter(isPending)
      .map((i) => [i.id, i.unread]),
    [[late.id, false]],
  )
  staffAct({ op: 'close', staff, id, rev: jobs.staff.caseFile(team, id).rev, note: '已人工复核' }, manager)
  assert.equal(get(manager, 'delivery').filter(isPending).length, 0)
  assert.throws(() => open(manager, late.id))
})

test('个人委托的进度、交付和超时不进入主管或管理员的计数，撤权后旧链接不可重放', (t) => {
  const { owner, member, invite, hire, list, assign, get, open, team, jobs, act } = setup(t)
  const manager = invite(),
    staff = hire(manager)
  assert.ok(list(manager).roles.includes('主管'))
  assert.throws(() => list(staff))
  const before = [list(owner), list(manager)].map((b) => b.items)
  const id = assign(staff, member, 'personal')
  assert.deepEqual(
    [list(owner), list(manager)].map((b) => b.items),
    before,
  )
  const [pending] = get(member, 'delivery')
  assert.equal(pending.action, '验收交付')
  assert.equal(open(member, pending.id), 'staff/' + staff + '/' + team + '/case/' + id)
  assert.doesNotMatch(JSON.stringify(pending), /委托标题示记|委托正文示记|交付结论示记/)
  assert.throws(() => open(manager, pending.id))
  assert.throws(() => open(owner, pending.id))
  assert.equal(jobs.staff.caseFile(team, id).status, 'review')
  act({ op: 'member.update', id: member, role: 'editor' })
  assert.equal(list(member).pending, 0)
  assert.throws(() => open(member, pending.id))
})

test('主管待验收、岗位交接、暂停计划与原页办结按本次授权同步', (t) => {
  const { owner, invite, hire, list, assign, get, open, team, jobs, staffAct, staffCall, agent } = setup(t)
  const previous = invite(),
    next = invite(),
    staff = hire(previous)
  const id = assign(staff, previous, 'post')
  const [pending] = get(previous, 'delivery').filter(isPending)
  assert.ok(pending)
  assert.equal(open(previous, pending.id), 'staff/' + staff + '/' + team + '/case/' + id)
  assert.equal(get(owner, 'delivery').filter(isPending).length, 0)
  const plan = staffAct(
    {
      op: 'plan',
      staff,
      agent,
      repeat: 'daily',
      time: '09:00',
      hours: 6,
      title: '核对清单',
      text: '检查门店',
      useMemory: false,
    },
    previous,
  )
  staffAct({ op: 'pausePlan', staff, id: plan, rev: 1 }, previous)
  const [paused] = get(previous, 'plan')
  assert.equal(open(previous, paused.id), 'staff/' + staff + '/' + team + '/plan/' + plan)
  const preview = staffCall({ op: 'handoverPreview', staff, manager: next }) as StaffHandover
  staffAct({
    op: 'handover',
    id: staff,
    rev: 2,
    manager: next,
    stamp: preview.stamp,
    cases: [id],
    plans: [plan],
  })
  assert.throws(() => open(previous, pending.id))
  assert.throws(() => open(previous, paused.id))
  assert.equal(get(previous, 'plan').length, 0)
  assert.equal(get(next, 'plan').length, 1)
  const c = jobs.staff.caseFile(team, id)
  const task = list(next).items.find((i) => isPending(i) && i.category !== 'plan' && i.category !== 'access')
  assert.ok(task)
  assert.equal(open(next, task.id), 'staff/' + staff + '/' + team + '/case/' + id)
  assert.match(task.action, /重新核对/)
  staffAct({ op: 'take', staff, id, rev: c.rev }, next)
  staffAct({ op: 'close', staff, id, rev: jobs.staff.caseFile(team, id).rev, note: '已核对清单' }, next)
  assert.throws(() => open(next, task.id))
  assert.ok(get(next, 'delivery').some((i) => i.status === 'done'))
})

test('业务回执与任务异常只提醒一次，从原页完成人工核对，正文和凭证不进入通知', async (t) => {
  const { store, team, agent, member, owner, get, open, start, raw, persist, invite } = setup(t)
  const other = invite()
  const { id } = start()
  const job = raw(id)
  job.status = 'error'
  persist(job)
  const { me, team: space } = store.space(member, team)
  const service = space.services.find((s) => s.type === 'sample')!
  const r: OperationRecord = {
    id: uid(),
    job: id,
    team,
    agent,
    service: service.id,
    tool: service.capabilities[0].id,
    at: Date.now(),
    updated: Date.now(),
    owner: member,
    actor: member,
    actorScope: fingerprint([me.id, me.access, me.role]),
    run: uid(),
    state: 'unknown',
    definition: uid(),
    version: 1,
    argsHash: uid(),
    request: uid(),
    evidence: '凭证示记',
  }
  store.db
    .prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)')
    .run(r.id, team, id, r.at, r.request, JSON.stringify(r))
  assert.deepEqual(get(member, 'failure'), [])
  assert.deepEqual(get(other, 'receipt'), [])
  const [entry] = get(owner, 'receipt')
  assert.ok(entry && isPending(entry))
  assert.doesNotMatch(JSON.stringify(entry), /凭证示记|委托正文示记/)
  assert.equal(open(owner, entry.id), 'business/receipts/' + r.id)
  await businessApi(store, owner, {
    team,
    op: 'check',
    id: r.id,
    state: 'done',
    receipt: '单据示记',
    evidence: '复核示记',
  })
  assert.throws(() => open(owner, entry.id))
  for (const user of [owner, member]) {
    const [closed] = get(user, 'receipt')
    assert.equal(closed.status, 'done')
    assert.doesNotMatch(JSON.stringify(closed), /单据示记|复核示记/)
  }
  assert.deepEqual(get(member, 'failure'), [])
})

test('质量通知与原模块双向同步已读，非接收人不可读取', (t) => {
  const { store, team, agent, owner, member, get, open } = setup(t)
  const send = () => {
    const id = uid()
    put(store, team, 'notice', id, agent, {
      id,
      agent,
      recipient: owner,
      at: Date.now(),
      text: '待核验内容示记',
    })
    return id
  }
  const id = send(),
    ctx = { store, ...store.space(owner, team) }
  const [i] = get(owner, 'quality')
  assert.ok(i.unread)
  assert.doesNotMatch(JSON.stringify(i), /待核验内容示记/)
  assert.equal(get(member, 'quality').length, 0)
  assert.throws(() => open(member, i.id))
  assert.equal(open(owner, i.id), 'quality/feedback/' + id)
  assert.equal(notifications(ctx).find((n) => n.id === id)?.read, true)
  const next = send()
  assert.equal(get(owner, 'quality').filter((v) => v.unread).length, 1)
  notifications(ctx, next)
  assert.equal(get(owner, 'quality').filter((v) => v.unread).length, 0)
})

test('应用接入审批、授权到期与撤销遵循网关当前状态，不签发令牌', async (t) => {
  const { store, team, owner, member, invite, get, open } = setup(t)
  const editor = invite('editor'),
    reviewer = invite('publisher')
  const call = (user: string, x: Action) => gatewayApi(store, user, { team, ...x })
  await call(owner, {
    op: 'configure',
    enabled: true,
    enterprise: 'east',
    department: '采购',
    owner,
    reviewers: [reviewer],
    approvers: [reviewer],
  })
  const submitted = await call(editor, {
    op: 'apply',
    name: '待核验应用',
    service: 'inventory',
    principal: 'lin',
    audience: 'named',
    origin: 'west',
    transport: 'direct',
    receiver: 'self',
    expires: Date.now() + 3 * 86400000,
    requested: ['lookup_stock'],
  })
  const id = submitted.space.grants.at(-1)!.id
  assert.equal(get(member, 'approval').length, 0)
  const [approval] = get(reviewer, 'approval')
  assert.equal(open(reviewer, approval.id), 'gateway/grants/' + id)
  await call(reviewer, {
    op: 'review',
    id,
    approve: true,
    approved: ['lookup_stock'],
    listed: ['lookup_stock'],
  })
  assert.throws(() => open(reviewer, approval.id))
  const [expiring] = get(editor, 'access')
  assert.match(expiring.title, /即将到期/)
  assert.equal(open(editor, expiring.id), 'gateway/grants/' + id)
  await call(owner, { op: 'batch', action: 'revoke', ids: [id] })
  assert.equal(get(editor, 'access').length, 0)
  assert.throws(() => open(editor, expiring.id))
})

test('进度接收人仅看到状态，内部备注不触发催办，解除接收授权立刻失效', (t) => {
  const { owner, member, invite, hire, assign, get, open, team, jobs, staffAct, staffCall } = setup(t)
  const manager = invite(),
    judge = invite(),
    other = invite(),
    staff = hire(manager)
  const recipients = [
    { id: member, level: 'progress' },
    { id: judge, level: 'conclusion' },
  ]
  const id = assign(staff, owner, 'post', recipients)
  const update = (x: Action) => staffAct({ staff, id, rev: jobs.staff.caseFile(team, id).rev, ...x })
  const [i] = get(member, 'delivery')
  assert.equal(i.status, 'notice')
  assert.equal(open(member, i.id), 'staff//' + team + '/delivery/' + id)
  assert.throws(() => staffCall({ op: 'detail', staff, id }, member))
  assert.equal(get(other, 'delivery').length, 0)
  update({ op: 'note', note: '内部备注示记' })
  const [same] = get(member, 'delivery')
  assert.equal(same.id, i.id)
  assert.equal(same.unread, false)
  update({ op: 'close', note: '内部核对依据示记' })
  update({ op: 'deliver', recipients, conclusion: '核对通过' })
  const [delivery] = get(member, 'delivery')
  assert.equal(delivery.unread, true)
  assert.doesNotMatch(JSON.stringify([delivery, get(judge, 'delivery')]), /示记|核对通过/)
  assert.throws(() => open(member, i.id))
  assert.throws(() => open(judge, delivery.id))
  update({ op: 'deliver', recipients: [] })
  assert.equal(get(member, 'delivery').length, 0)
  assert.throws(() => open(member, delivery.id))
})

test('权限复核从原页办结，交接通知按新责任人投递，原权限页与首页共用已读', (t) => {
  const { store, owner, team, invite, hire, staffCall, staffAct, get, open } = setup(t)
  const previous = invite(),
    next = invite(),
    staff = hire(previous)
  const inventory = impactApi(store, owner, { team, op: 'list' }) as ImpactView
  const due = inventory.grants.filter((g) => g.due)
  assert.ok(due.length)
  const entry = get(owner, 'access').find((i) => isPending(i) && i.title.includes('岗位授权待复核'))!
  assert.equal(open(owner, entry.id), 'business/impact')
  impactApi(store, owner, { team, op: 'review', stamp: inventory.stamp, ids: due.map((g) => g.id) })
  assert.ok(!get(owner, 'access').some((i) => isPending(i) && i.title.includes('岗位授权待复核')))
  assert.throws(() => open(owner, entry.id))
  const preview = staffCall({ op: 'handoverPreview', staff, manager: next }) as StaffHandover
  staffAct({ op: 'handover', id: staff, rev: 2, manager: next, stamp: preview.stamp })
  const notices = (user: string) => impactApi(store, user, { team, op: 'notices' }) as ImpactInbox
  assert.ok(notices(next).unread)
  assert.equal(get(previous, 'access').filter((i) => i.status === 'notice').length, 0)
  const nextNotice = get(next, 'access').find((i) => i.status === 'notice')!
  assert.equal(open(next, nextNotice.id), 'staff/' + staff + '/' + team)
  assert.equal(notices(next).unread, 0)
  const noticesForOwner = notices(owner)
  assert.ok(noticesForOwner.unread)
  impactApi(store, owner, { team, op: 'read', ids: noticesForOwner.notices.map((n) => n.id) })
  assert.ok(!get(owner, 'access').some((i) => i.status === 'notice' && i.unread))
})
