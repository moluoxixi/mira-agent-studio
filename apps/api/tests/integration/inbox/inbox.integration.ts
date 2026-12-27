import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { AppError, uid } from '../../../src/domain/core.ts'
import { inboxApi, inboxCount, initInbox, tickInbox } from '../../../src/modules/inbox/inbox.ts'
import {
  handoverGaps,
  isPending,
  type Handover,
  type InboxBoard,
  type InboxItem,
  type InboxDestination,
} from '@mira/domain/inbox'
import { emptyConfig, type Action } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import { billingTodos } from '../../../src/modules/billing/billing.ts'
import { billingApi } from '../../../src/modules/billing/billing-api.ts'
import { emitEvent, logGap, logRecovered } from '../../../src/modules/logs/logs-data.ts'
import { policyDocApi } from '../../../src/modules/knowledge/policy-doc.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
function setup(t: TestContext) {
  const store = new Store(':memory:', () => [
    { id: 'local', provider: 'local', name: '本机测试', ready: true, context: 8192 },
  ])
  t.after(() => store.db.close())
  const owner = store.onboard().user
  const team = store.profile(owner).teams[1].id
  const act = (x: Action, user = owner) => store.execute(user, { team, ...x }) as string
  const invite = (role: Role = 'member') => {
    const user = store.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, user)
    return user
  }
  const call = (user: string, x: Action) => inboxApi(store, user, { team, ...x })
  const board = (user = owner) => {
    const b = call(user, { op: 'list' }) as InboxBoard
    const counts = {
      pending: b.items.filter(isPending).length,
      unread: b.items.filter((i) => i.unread).length,
      overdue: b.items.filter((i) => i.status === 'overdue').length,
    }
    assert.deepEqual(inboxCount(store, user, team), counts)
    assert.deepEqual([b.pending, b.unread, b.overdue], [counts.pending, counts.unread, counts.overdue])
    assert.equal(new Set(b.items.map((i) => i.id)).size, b.items.length)
    return b
  }
  const item = (user: string, category: InboxItem['category']) => {
    const i = board(user).items.find((i) => i.category === category)
    assert.ok(i, category)
    return i
  }
  const open = (user: string, id: string) => (call(user, { op: 'open', id }) as InboxDestination).path
  return { store, owner, team, act, invite, call, board, item, open }
}

test('角色入口与渠道授权独立于工作台查询，屏蔽跨团队、冒名和非站内投递', (t) => {
  const { store, team, owner, board, invite, call } = setup(t)
  const member = invite(),
    author = invite('editor')
  const other = store.profile(member).teams.find((t) => t.role === 'owner')!.id
  store.state = () => {
    throw new Error('首页不应调用工作台聚合')
  }
  const employee = board(member)
  assert.deepEqual(employee.roles, ['员工'])
  assert.deepEqual(
    employee.links.map((l) => l.path),
    ['tasks', 'business'],
  )
  assert.ok(employee.unbound && employee.guide)
  assert.deepEqual(employee.assistants, [])
  assert.ok(board(author).links.some((l) => l.path === 'reviews'))
  assert.ok(!board(author).links.some((l) => l.path === 'team'))
  const admin = board(owner)
  assert.ok(admin.roles.includes('平台管理员'))
  for (const route of [
    'platform',
    'team',
    'usage/budget',
    'business/rules',
    'business/outbound',
    'business/pause',
  ])
    assert.ok(
      admin.links.some((l) => l.path === route),
      route,
    )
  const local = call(member, { team: other, op: 'list' }) as InboxBoard
  assert.ok(local.roles.includes('团队管理员') && !local.roles.includes('平台管理员'))
  assert.ok(local.assistants.some((a) => a.sample))
  assert.throws(() => call(owner, { op: 'count', team: other }))
  for (const patch of [
    { channel: 'email' },
    { recipient: owner },
    { user: owner },
    { url: '/' },
    { target: 'business' },
    { path: 'team' },
  ])
    assert.throws(() => call(member, { op: 'list', ...patch }), denied)
  assert.throws(() => call(member, { op: 'notify', team }))
  call(member, { op: 'guide.hide' })
  assert.equal(board(member).guide, false)
  assert.equal(board(owner).guide, true)
})

test('空白团队从交接表原行到补件、办结、导出及删除，无需模型，重启后保留依据和已读', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-inbox-'))
  const file = join(dir, 'inbox.sqlite')
  let store: Store | undefined
  try {
    store = new Store(file, () => [])
    initInbox(store.db)
    const user = store.onboard().user,
      team = store.profile(user).teams[1].id
    const call = (x: Action) => inboxApi(store!, user, { team, ...x })
    const create = {
      op: 'handover.create',
      nonce: uid(),
      file: {
        name: '临时标记.csv',
        text: '\ufeff事项,负责人,时间,备注\r\n"门店,盘点",小林,周一,忽略的内容\r\n"清点\n换货",待定,另行安排,另一列\r\n',
      },
    }
    const first = call(create) as Handover
    assert.equal((call(create) as Handover).id, first.id)
    assert.throws(() => call({ ...create, file: { ...create.file, text: '事项\n另一张表' } }), /内容已变化/)
    assert.deepEqual(handoverGaps(first), [
      { index: 1, field: 'owner' },
      { index: 1, field: 'time' },
    ])
    assert.equal(first.rows[0].original.task, '门店,盘点')
    assert.equal(first.rows[1].line, 3)
    assert.equal(first.rows[1].original.task, '清点\n换货')
    assert.doesNotMatch(JSON.stringify(first), /忽略的内容|另一列/)
    const { id, rev } = first
    const initial = call({ op: 'list' }) as InboxBoard
    assert.equal(initial.items.length, 1)
    assert.doesNotMatch(JSON.stringify(initial), /临时标记|清点|小林/)
    const handle = initial.items[0].id
    assert.equal((call({ op: 'open', id: handle }) as InboxDestination).path, 'home/handover/' + id)
    assert.throws(() => call({ op: 'handover.complete', id, rev }), /缺项/)
    assert.throws(() => call({ op: 'handover.export', id, rev }), /确认/)
    assert.throws(
      () => call({ op: 'handover.save', id, rev, edits: [{ index: 0, field: 'owner', value: '覆盖' }] }),
      /覆盖/,
    )
    const saved = call({
      op: 'handover.save',
      id,
      rev,
      edits: [{ index: 1, field: 'owner', value: '小周' }],
    }) as Handover
    assert.equal(saved.rev, rev + 1)
    assert.deepEqual(call(create), saved)
    assert.deepEqual(call({ op: 'handover.verify', id }), { rev: saved.rev })
    assert.throws(() => call({ op: 'handover.delete', id, rev }), /已更新/)
    store.db.close()
    store = undefined
    store = new Store(file, () => [])
    assert.deepEqual(call({ op: 'count' }), { unread: 0, pending: 1, overdue: 0 })
    assert.deepEqual(call({ op: 'handover.get', id }), saved)
    const done = call({
      op: 'handover.complete',
      id,
      rev: saved.rev,
      edits: [{ index: 1, field: 'time', value: '周三' }],
    }) as Handover
    assert.equal(done.rows[1].original.owner, '待定')
    assert.deepEqual(done.rows[1].added, { owner: '小周', time: '周三' })
    assert.deepEqual(call({ op: 'handover.export', id, rev: done.rev }), done)
    const exports = store.db
      .prepare("SELECT body FROM logEvents WHERE team=? AND json_extract(body,'$.source')='inbox'")
      .all(team)
    assert.equal(exports.length, 1)
    const audit = JSON.parse(String(exports[0].body))
    assert.deepEqual([audit.code, audit.count, audit.delivery], ['EXPORT', 2, 'unknown'])
    assert.doesNotMatch(JSON.stringify(audit), /临时标记|清点|换货|小林|小周/)
    assert.ok(!JSON.stringify(audit).includes(id))
    assert.throws(() => call({ op: 'handover.save', id, rev: done.rev }), /不能改写/)
    const b = call({ op: 'list' }) as InboxBoard
    assert.equal(b.guide, false)
    assert.equal(b.items[0].status, 'done')
    assert.deepEqual(call({ op: 'count' }), { unread: 0, pending: 0, overdue: 0 })
    assert.throws(() => call({ op: 'open', id: handle }), denied)
    assert.equal((call({ op: 'open', id: b.items[0].id }) as InboxDestination).path, 'home/handover/' + id)
    call({ op: 'handover.delete', id, rev: done.rev })
    assert.throws(() => call({ op: 'handover.get', id }), denied)
    assert.equal(store.db.prepare("SELECT 1 FROM inboxReceipts WHERE event!='guide'").get(), undefined)
    assert.equal((call({ op: 'list' }) as InboxBoard).items.length, 0)
    assert.equal(store.db.prepare('SELECT 1 FROM jobs').get(), undefined)
  } finally {
    store?.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('仅本人当前成员身份可操作，已读按可见快照处理，过期清理不依赖刷新', (t) => {
  const { store, act, call, owner, invite, board, open } = setup(t)
  const member = invite()
  const add = () => call(member, { op: 'handover.create', nonce: uid(), sample: true }) as Handover
  const sheet = add(),
    entry = board(member).items[0]
  assert.ok(sheet.sample)
  assert.deepEqual(board(owner).items, [])
  for (const op of ['get', 'save', 'export', 'delete', 'complete'])
    assert.throws(() => call(owner, { op: 'handover.' + op, id: sheet.id, rev: sheet.rev }), denied)
  assert.throws(() => open(owner, entry.id), denied)
  const second = add()
  assert.throws(() => call(member, { op: 'readAll', ids: [entry.id, 'invalid'] }), denied)
  assert.equal(board(member).unread, 2)
  call(member, { op: 'readAll', ids: [entry.id] })
  assert.equal(board(member).unread, 1)
  assert.equal(board(member).pending, 2)
  act({ op: 'member.update', id: member, role: 'editor' })
  assert.equal(board(member).items.length, 0)
  assert.throws(() => open(member, entry.id), denied)
  assert.throws(() => call(member, { op: 'handover.get', id: sheet.id }), denied)
  act({ op: 'member.update', id: member, role: 'member' })
  assert.equal(board(member).items.length, 0)
  assert.equal(tickInbox(store, Math.max(sheet.expires, second.expires)), true)
  assert.equal(tickInbox(store, second.expires), false)
  assert.equal(store.db.prepare('SELECT 1 FROM inboxHandovers').get(), undefined)
  assert.equal(store.db.prepare('SELECT 1 FROM inboxReceipts').get(), undefined)
})

test('多表空列独立，拒绝错位、未闭合引号、重复字段、凭据及非法文件', (t) => {
  const { call, owner } = setup(t)
  const upload = (text: string, name = '交接.csv') =>
    call(owner, { op: 'handover.create', nonce: uid(), file: { name, text } }) as Handover
  const h = upload(
    '【工作表 · 东】\n事项\t负责人\t时间\n盘点\t小林\t周六\n【工作表 · 西】\n事项\t负责人\t时间\n\n\n对账\t\t周二',
    '门店.xlsx',
  )
  assert.equal(h.rows[1].sheet, 2)
  assert.equal(h.rows[1].line, 4)
  assert.equal(h.rows[1].original.owner, '')
  assert.deepEqual(handoverGaps(h), [{ index: 1, field: 'owner' }])
  for (const text of [
    '事项,负责人\n"未闭合,小林',
    '事项,负责人,责任人\na,b,c',
    '事项\na,b',
    '无关\n一',
    '事项\nBearer ' + 'x'.repeat(20),
  ])
    assert.throws(() => upload(text))
  assert.throws(() => upload('事项\n盘点', '核验.pdf'))
  assert.throws(() => upload('事项\n密码：不可上传'), /凭据/)
  assert.throws(() => upload('【工作表 · 东】\n事项\n【缺少公式计算结果】', '核验.xlsx'), /公式/)
  assert.throws(() =>
    call(owner, {
      op: 'handover.create',
      nonce: uid(),
      file: { name: '核验.csv', text: '事项\n盘点', origin: { library: '无授权' } },
    }),
  )
})

test('发布申请按人和轮次投递，超时转交后旧链接关闭，办结与申请人通知同步', (t) => {
  const { owner, store, team, invite, act, call, board, item, open } = setup(t)
  const a = invite('publisher'),
    b = invite('publisher')
  const id = act({
    op: 'agent.save',
    config: { ...emptyConfig('local'), name: '发布核验', prompt: '核对订单' },
  })
  act({ op: 'policy.update', review: true, reviewHours: 1 })
  const review = act({ op: 'agent.review', id, rev: 1, audience: 'team', note: '核对', reviewer: a })
  const entry = item(a, 'approval')
  assert.ok(entry.due && entry.owner && entry.action)
  assert.equal(open(a, entry.id), 'reviews/' + review)
  assert.equal(board(a).pending, 1)
  assert.equal(board(a).unread, 0)
  assert.equal(board(b).pending, 0)
  store.reviewDeadlines(entry.due + 1)
  assert.equal(board(a).items.length, 0)
  assert.throws(() => open(a, entry.id), denied)
  const next = item(b, 'approval')
  assert.equal(next.unread, true)
  assert.equal(board(b).pending, 1)
  act({ op: 'review.decide', id: review, status: 'rejected', reason: '先补充试跑' }, b)
  assert.throws(() => open(b, next.id), denied)
  assert.equal(board(b).pending, 0)
  assert.equal(item(b, 'approval').status, 'done')
  const result = item(owner, 'approval')
  assert.equal(result.status, 'notice')
  call(owner, { op: 'read', id: result.id })
  assert.equal(item(owner, 'approval').unread, false)
  assert.equal(store.space(owner, team).team.reviews![0].status, 'rejected')
})

test('COST-05 采集异常去重，原页确认与恢复同步，不另造预算状态', (t) => {
  const { owner, store, team, invite, board, item, open } = setup(t)
  const member = invite()
  logGap(store, team, 'collector', 2)
  logGap(store, team, 'collector', 3)
  const i = item(owner, 'billing')
  assert.equal(board(owner).pending, 1)
  assert.deepEqual(board(member).items, [])
  const [source] = billingTodos(store, store.space(owner, team).team, owner)
  assert.equal(open(owner, i.id), source.path)
  billingApi(store, owner, { team, op: 'alert.ack', id: source.id, reason: '已安排补收' })
  assert.equal(board(owner).pending, 0)
  assert.equal(item(owner, 'billing').status, 'done')
  assert.throws(() => open(owner, i.id), denied)
  logRecovered(store, team, 'collector')
  assert.match(item(owner, 'billing').title, /已恢复/)
})

test('临时提额仅提醒有权审批人，办结后申请人能从原页查阅', (t) => {
  const { owner, store, team, invite, board, item, open } = setup(t)
  const member = invite(),
    other = invite()
  const billing = (user: string, x: Action) =>
    billingApi(store, user, { team, reason: '预算原因示记', ...x }) as { id: string }
  const limit = billing(owner, {
    op: 'limit.save',
    scope: 'member',
    target: member,
    period: 'month',
    cost: 10,
  }).id
  const until = Date.now() + 60000
  const { id } = billing(member, { op: 'grant.request', limit, amount: 3, metric: 'cost', until })
  const grant = item(owner, 'billing')
  assert.equal(grant.due, until)
  assert.equal(open(owner, grant.id), 'usage/grants/' + id)
  assert.equal(board(member).pending, 0)
  assert.equal(board(other).items.length, 0)
  assert.throws(() => open(member, grant.id), denied)
  assert.throws(() => billing(other, { op: 'grant.decide', id, approve: true }), denied)
  billing(owner, { op: 'grant.decide', id, approve: true })
  assert.throws(() => open(owner, grant.id), denied)
  for (const user of [member, owner]) {
    const closed = item(user, 'billing')
    assert.equal(closed.status, 'done')
    assert.doesNotMatch(JSON.stringify(closed), /预算原因示记/)
    assert.equal(open(user, closed.id), 'usage/grants/' + id)
  }
  assert.equal(board(other).items.length, 0)
})

test('重复日志事件仅提醒规则责任人，移交后不再催办原责任人', (t) => {
  const { owner, store, team, invite, board, item, open } = setup(t)
  const one = invite(),
    two = invite()
  const configure = (user: string, id?: string) =>
    (
      billingApi(store, owner, {
        team,
        id,
        op: 'rule.save',
        scope: 'team',
        signal: 'offline',
        thresholds: [1],
        logSource: 'queue',
        window: 5,
        owner: user,
        restrict: false,
        reason: '复核运营告警',
      }) as { id: string }
    ).id
  const rule = configure(one)
  for (let i = 0; i < 2; i++)
    emitEvent(store, team, { kind: 'system', status: 'unavailable', source: 'queue', id: 'queue-repeat' })
  const first = item(one, 'billing')
  assert.equal(board(one).pending, 1)
  assert.equal(board(owner).pending, 0)
  assert.equal(board(two).pending, 0)
  configure(two, rule)
  assert.equal(board(one).pending, 0)
  assert.throws(() => open(one, first.id), denied)
  assert.equal(board(two).pending, 1)
  assert.equal(item(two, 'billing').unread, true)
})

test('制度待审直达获授权文档，撤权后旧链接和计数一起失效', (t) => {
  const { owner, store, team, act, invite, board, item, open } = setup(t)
  const approver = invite('editor'),
    reader = invite()
  const id = act({
    op: 'kb.create',
    formal: true,
    name: '内部制度示记',
    scope: 'team',
    reason: 'missing',
    record: '批准-017',
  })
  const doc = act({ id, op: 'kb.save', name: '住宿标准示记', content: '上海住宿报销需要提供凭证。' })
  const lib = store.space(owner, team).team.services.find((s) => s.id === id)!
  policyDocApi(store, owner, {
    team,
    id,
    op: 'submit',
    doc,
    v: lib.documents![0].v,
    revision: lib.policy!.revision,
    at: lib.at,
    topic: '住宿',
    scope: '上海',
    part: 1,
    sentence: 1,
    owner,
    approver,
    from: Date.now() - 1000,
    until: Date.now() + 86400000,
  })
  const i = item(approver, 'knowledge')
  assert.equal(i.status, 'overdue')
  assert.equal(board(approver).overdue, 1)
  assert.doesNotMatch(JSON.stringify(i), /内部制度示记|住宿标准示记|上海/)
  assert.ok(open(approver, i.id).startsWith('knowledge/' + id + '/review/'))
  assert.ok(!board(reader).items.some((i) => i.category === 'knowledge'))
  const current = store.space(owner, team).team.services.find((s) => s.id === id)!
  act({
    op: 'kb.policy',
    id,
    scope: 'selected',
    grants: [{ id: owner, level: 'read' }],
    at: current.at,
    revision: current.policy!.revision,
  })
  assert.throws(() => open(approver, i.id), denied)
  assert.equal(board(approver).pending, 0)
})
