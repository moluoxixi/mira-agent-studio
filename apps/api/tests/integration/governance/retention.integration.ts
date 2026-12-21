import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { AppError, fingerprint, uid } from '../../../src/domain/core.ts'
import { privateScope } from '../../../src/modules/staff/staff-policy.ts'
import { checkNewRequest, getOperation, businessView } from '../../../src/modules/operations/operations.ts'
import {
  initRetention,
  retentionApi,
  tickRetention,
  eraseConversation,
  memberDeparted,
} from '../../../src/modules/retention/retention.ts'
import {
  defaultRetention,
  type RetentionKind,
  type RetentionPolicy,
  type RetentionPreview,
} from '@mira/domain/retention'
import type { Action, Run } from '@mira/domain/types'
import type { Role } from '@mira/contracts/identity'
import type { WorkItem } from '@mira/domain/web'
import type { TaskStep } from '@mira/domain/execution'
import type { OperationRecord } from '@mira/domain/business'
import type { Generate } from '../../../src/modules/models/models.ts'
import type { CaseFile } from '../../../src/modules/staff/staff-data.ts'
import type { ReviewMemory } from '@mira/domain/policy-doc'
import { logKinds } from '@mira/domain/logs'
import { defaultPlan } from '@mira/domain/recovery'

const day = 86400000,
  old = Date.now() - 40 * day
const marker = '虚构私人标记甲'
const step = (fields: Partial<TaskStep>): TaskStep => ({
  id: uid(),
  kind: 'agent',
  status: 'pending',
  at: old,
  updated: old,
  label: marker,
  name: marker,
  route: marker,
  args: { message: marker },
  binding: marker,
  detail: marker,
  result: [{ name: marker, text: marker }],
  ...fields,
})
const denied = (e: unknown) => e instanceof AppError && e.status === 403
const models = () => [
  { id: 'local', name: '模拟模型', provider: 'local' as const, context: 8192, ready: true },
]
function isolate(t: TestContext) {
  const env = process.env
  process.env = {}
  t.after(() => {
    process.env = env
  })
}
function fixture(
  t: TestContext,
  generate: Generate = async (g) => {
    g.emit(marker)
    return { tokens: 4, text: marker }
  },
) {
  isolate(t)
  const store = new Store(':memory:', models)
  const db = store.db
  const owner = store.onboard().user
  const [team, other] = store.profile(owner).teams.map((t) => t.id)
  const agent = store.space(owner, team).team.agents[0].id
  const jobs = new Jobs(new Runtime(store, generate))
  t.after(async () => {
    await jobs.close()
    db.close()
  })
  const act = (x: Action, user = owner) => store.execute(user, { team, ...x }) as string
  const joinTeam = (user: string, role: Role = 'member') =>
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, user)
  const member = (role: Role = 'member') => {
    const id = store.onboard().user
    joinTeam(id, role)
    return id
  }
  const api = (x: Action, user = owner) => retentionApi(store, user, { team, ...x })
  const policy = (kind: RetentionKind, overrides: Partial<RetentionPolicy> = {}) => ({
    ...defaultRetention(kind),
    days: 30,
    ...overrides,
  })
  const preview = (policy: RetentionPolicy) => api({ op: 'preview', policy }).preview!
  const apply = (policy: RetentionPolicy, p: RetentionPreview = preview(policy), op = 'apply') =>
    api({ op, policy, at: p.at, token: p.token, confirmed: true })
  const row = (table: string, id: string) =>
    db.prepare('SELECT * FROM ' + table + ' WHERE team=? AND id=?').get(team, id)
  const job = (id: string) => JSON.parse(String(row('jobs', id)?.body)) as WorkItem
  function seed(fields: Partial<WorkItem> = {}, pinned = false) {
    const j: WorkItem = {
      team,
      agent,
      owner,
      by: '模拟成员',
      session: uid(),
      id: uid(),
      v: 1,
      icon: 0,
      name: '模拟助手',
      text: '原始问题',
      created: old,
      updated: old,
      due: old,
      status: 'done',
      attempt: 1,
      answer: marker,
      files: [],
      skills: [],
      history: [],
      sources: [],
      origins: [],
      ...fields,
    }
    const conversation = {
      id: j.session,
      team: j.team,
      owner: j.owner,
      agent: j.agent,
      access: fingerprint([owner, store.space(owner, team).me.access, 'owner']),
      icon: 0,
      created: j.created,
      updated: j.updated,
      v: 1,
      status: j.status,
      name: j.name,
      title: j.text,
      pinned,
      count: 1,
    }
    db.prepare('INSERT INTO conversations VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING').run(
      j.session,
      j.team,
      j.owner,
      j.agent,
      'scope',
      j.updated,
      JSON.stringify(conversation),
    )
    db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?)').run(
      j.id,
      j.team,
      j.owner,
      j.session,
      j.status,
      j.due,
      j.updated,
      JSON.stringify(j),
    )
    return j
  }
  function run(j: WorkItem, extra: Partial<Run> = {}) {
    const r: Run = {
      id: j.runId || uid(),
      at: j.created,
      job: j.id,
      user: j.owner,
      agentId: j.agent,
      by: j.by,
      agent: j.name,
      v: 1,
      rev: 1,
      model: '模拟',
      skills: [],
      mcp: [],
      ms: 17,
      tokens: 5,
      status: 'done',
      verification: { status: 'unknown', at: old, details: [marker] },
      ...extra,
    }
    store.saveRun(j.team, r)
    return r
  }
  function operation(j: WorkItem, state: OperationRecord['state'] = 'unknown', id = uid()) {
    const r: OperationRecord = {
      id,
      team: j.team,
      job: j.id,
      at: old,
      updated: old,
      owner: j.owner,
      actor: j.owner,
      actorScope: fingerprint([
        j.owner,
        store.space(j.owner, team).me.access,
        store.space(j.owner, team).me.role,
      ]),
      agent: j.agent,
      service: 'service',
      tool: 'purchase',
      definition: 'v1',
      version: 1,
      approval: 'proof-453',
      approver: 'approver',
      request: 'nonce-' + j.id,
      argsHash: 'hash',
      receipt: 'PO-1000',
      evidence: 'EV-100',
      amount: 124,
      run: j.runId!,
      state,
    }
    db.prepare('INSERT INTO operations VALUES(?,?,?,?,?,?)').run(
      id,
      team,
      j.id,
      old,
      r.request,
      JSON.stringify(r),
    )
    return r
  }
  const quality = (kind: string, id: string, value: unknown, updated = old) =>
    db
      .prepare('INSERT INTO quality VALUES(?,?,?,?,?,NULL,?)')
      .run(team, kind, id, agent, updated, JSON.stringify(value))
  function memory(scope: string, fields: Partial<ReviewMemory> = {}, employee = 'staff') {
    const m: ReviewMemory = {
      id: uid(),
      lane: scope === 'post' ? 'post' : 'personal',
      text: marker,
      pinned: false,
      rev: 1,
      by: '同名',
      updated: old,
      ...fields,
    }
    db.prepare('INSERT INTO staffMemories VALUES(?,?,?,?,?)').run(
      m.id,
      team,
      employee,
      scope,
      JSON.stringify(m),
    )
    return m
  }
  function staffCase(scope: string, by: string, fields: Partial<CaseFile> = {}, employee = 'staff') {
    const c: CaseFile = {
      id: uid(),
      scope,
      team,
      staff: employee,
      lane: scope === 'post' ? 'post' : 'personal',
      title: marker,
      instruction: marker,
      agent,
      nonce: uid(),
      created: old,
      updated: old,
      rev: 1,
      deadline: old,
      status: 'closed',
      events: [],
      ...fields,
    }
    const j = seed({
      owner: employee,
      via: 'staff',
      assignment: { caseId: c.id, lane: c.lane, by, access: scope, rev: 1, memories: [] },
    })
    c.events.push({ by: '同名', action: '提交', job: j.id, at: old, note: marker })
    c.job = j.id
    db.prepare('INSERT INTO staffCases VALUES(?,?,?,?,?,NULL,?,?)').run(
      c.id,
      team,
      employee,
      scope,
      c.nonce,
      old,
      JSON.stringify(c),
    )
    return { c, j }
  }
  const ledger = () => Number(db.prepare('SELECT count(*) AS n FROM recoveryErasures').get()?.n)
  return {
    store,
    db,
    team,
    other,
    owner,
    jobs,
    agent,
    act,
    joinTeam,
    member,
    api,
    policy,
    preview,
    apply,
    row,
    job,
    seed,
    run,
    operation,
    quality,
    memory,
    staffCase,
    ledger,
  }
}

test('仅当前团队的真人管理员可预览和设置，未配置时不启动清理，不接受客户端伪造或过期范围', (t) => {
  const f = fixture(t)
  initRetention(f.db)
  const publisher = f.member('publisher'),
    member = f.member()
  const target = f.seed()
  assert.equal(tickRetention(f.store, Date.now() + 500 * day), false)
  assert.ok(f.row('jobs', target.id))
  const p = f.policy('chat')
  for (const user of [member, publisher, f.store.onboard().user]) {
    for (const op of ['list', 'preview', 'save', 'apply'])
      assert.throws(() => f.api({ op, policy: p, role: 'owner' }, user), denied)
  }
  assert.equal(f.api({ op: 'list' }).policies.length, 7)
  for (const days of [0, -1, 1.5, '10', 3651])
    assert.throws(() => f.api({ op: 'preview', policy: { ...p, days } }))
  assert.throws(() => f.api({ op: 'preview', policy: { ...p, kind: '__proto__' } }))
  assert.throws(() =>
    f.api({ op: 'preview', policy: { ...p, hold: { reason: marker, until: Date.now() + day } } }),
  )
  const before = f.preview(p)
  assert.equal(before.count, 1)
  assert.doesNotMatch(
    JSON.stringify(before),
    new RegExp([target.id, target.session, f.owner, marker].join('|')),
  )
  assert.throws(() => f.apply({ ...p, days: 2 }, before), /重新预览/)
  assert.throws(() => f.apply(p, { ...before, at: Date.now() - 11 * 60000 }), /超过/)
  assert.throws(() => f.api({ op: 'apply', policy: p, at: before.at, token: before.token }), /确认/)
  f.db.prepare("UPDATE jobs SET body=json_set(body,'$.answer','同数量的新内容') WHERE id=?").run(target.id)
  assert.throws(() => f.apply(p, before), /重新预览/)
  const result = f.apply(p, f.preview(p), 'save')
  assert.equal(result.policies[0].revision, 1)
  assert.ok(f.row('jobs', target.id))
  assert.throws(() => f.apply(p, before), /策略已变化/)
  assert.equal(f.ledger(), 0)
})

test('面板只读当前团队的日志期限与部署备份期限，不暴露恢复配置或读取其他团队策略', (t) => {
  const f = fixture(t)
  const kind = Object.keys(logKinds)[0]
  const log = f.db.prepare('INSERT INTO logPolicies VALUES(?,?,?,?)')
  log.run(f.team, kind, 0, JSON.stringify({ kind, days: 45 }))
  log.run(f.other, kind, 0, JSON.stringify({ kind, days: 5 }))
  const plan = { ...defaultPlan('sqlite'), keepDays: 12 }
  f.db
    .prepare('INSERT OR REPLACE INTO recoverySettings VALUES(?,?)')
    .run('policy', JSON.stringify({ mode: 'sqlite', plan, other: marker }))
  const v = f.api({ op: 'list' })
  assert.deepEqual(v.logDays, [45, 90])
  assert.equal(v.backupDays, 12)
  assert.equal(v.secureDelete, true)
  assert.equal(v.central, false)
  assert.doesNotMatch(JSON.stringify(v), new RegExp(marker))
  assert.equal(f.ledger(), 0)
})

test('删除对话同时清除实际聊天、提取文字、文稿与评测副本，其他报告、计量和独立核对继续有效', async (t) => {
  const f = fixture(t)
  const user = f.member()
  const sent = f.jobs.start(user, {
    op: 'send',
    team: f.team,
    agent: f.agent,
    v: 1,
    text: marker,
    files: [{ name: '附件.txt', text: marker }],
  })
  f.jobs.pump()
  for (let i = 0; i < 200 && ['queued', 'running'].includes(f.job(sent.id).status); i++) await wait(5)
  const j = f.job(sent.id)
  assert.equal(j.status, 'done', j.error)
  assert.ok(j.runId)
  assert.equal(f.jobs.list(user, { team: f.team, op: 'list', search: marker }).conversations.length, 1)
  const child = f.run(j, { id: uid(), parent: j.runId, error: marker })
  const op = f.operation(j)
  const another = f.seed({ text: '其他独立会话', answer: '其他结果' })
  const sub = f.run(another, { verification: undefined })
  f.quality('grant', j.runId, { question: marker, answer: marker, run: j.runId })
  f.quality('assessment', j.runId, { history: [{ reason: marker }] })
  f.quality('notice', uid(), { run: j.runId, text: marker, user })
  const merged = uid()
  f.quality('case', merged, {
    id: merged,
    rev: 1,
    history: [{ reason: marker }],
    reports: [
      { user, run: j.runId, suggestion: marker },
      { user: f.owner, run: sub.id, suggestion: '独立反馈' },
    ],
  })
  const count = f.ledger()
  assert.throws(() => eraseConversation(f.store, f.team, f.owner, j.session), denied)
  assert.throws(() => eraseConversation(f.store, f.other, f.owner, j.session), denied)
  f.jobs.update(user, { op: 'delete', team: f.team, session: j.session })
  assert.equal(f.row('conversations', j.session), undefined)
  assert.equal(f.row('jobs', j.id), undefined)
  assert.throws(() => f.jobs.artifact(user, { op: 'artifact', team: f.team, id: j.id, index: 0 }))
  assert.equal(f.jobs.list(user, { team: f.team, op: 'list', search: marker }).conversations.length, 0)
  assert.equal(f.ledger(), count + 1)
  const saved = JSON.stringify(f.db.prepare('SELECT body FROM quality WHERE team=?').all(f.team))
  assert.doesNotMatch(saved, new RegExp(marker))
  assert.match(saved, /独立反馈/)
  assert.ok(f.row('jobs', another.id))
  assert.equal(JSON.parse(String(f.row('runs', child.id)?.body)).tokens, 5)
  assert.doesNotMatch(JSON.stringify(f.row('runs', child.id)), new RegExp(marker))
  assert.ok(f.row('runs', j.runId))
  assert.equal(getOperation(f.store, f.team, op.id).approval, op.approval)
  assert.equal(businessView(f.store, user, f.team).receipts[0].state, 'unknown')
  assert.equal(businessView(f.store, f.member(), f.team).receipts.length, 0)
  assert.throws(() => checkNewRequest(f.store, f.team, op.request), /重复/)
  for (const table of ['audit', 'logEvents', 'recoveryErasures'])
    assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM ' + table).all()), new RegExp(marker))
})

test('按团队与类别处理到期内容，保护置顶、在途、暂停、远端取消和无独立依据的未知结果', (t) => {
  const f = fixture(t)
  const p = f.policy('chat')
  const eligible = f.seed(),
    pinned = f.seed({}, true),
    young = f.seed({ updated: Date.now() })
  const another = f.seed({ team: f.other })
  const busy = ['running', 'scheduled', 'queued', 'approval', 'paused'].map((status) =>
    f.seed({ status: status as WorkItem['status'] }),
  )
  const paused = f.seed({ status: 'error', progress: { steps: [step({ remoteId: 'remote' })] } })
  const business = f.seed({
    status: 'error',
    progress: { steps: [step({ kind: 'operation', status: 'uncertain' })] },
  })
  const mixed = f.seed()
  f.seed({ session: mixed.session, status: 'approval' })
  const preview = f.preview(p)
  assert.equal(preview.count, 1)
  assert.equal(preview.held.pinned, 1)
  assert.equal(preview.held.active, busy.length + 2)
  for (const item of [...busy, paused, business, mixed])
    assert.throws(() => eraseConversation(f.store, f.team, f.owner, item.session), /未完成/)
  assert.equal(f.preview(f.policy('business')).held.active, 1)
  f.store.atomic(() => f.apply(p, preview))
  assert.equal(f.row('jobs', eligible.id), undefined)
  assert.ok(f.row('jobs', young.id))
  assert.ok(f.row('jobs', pinned.id))
  for (const j of [...busy, paused, business, mixed]) assert.ok(f.row('jobs', j.id))
  assert.ok(f.db.prepare('SELECT 1 FROM jobs WHERE team=? AND id=?').get(f.other, another.id))
  f.apply({ ...p, revision: 1, keepPinned: false })
  assert.equal(f.row('jobs', pinned.id), undefined)
  assert.equal(f.ledger(), 2)
})

test('附件到期清除跟进答复、知识引用和混合文稿，保留早先独立消息、其他文件及未到期的用户问题', (t) => {
  const f = fixture(t)
  const first = f.seed({ answer: '独立消息' })
  const attached = f.seed({
    session: first.session,
    files: [{ name: marker + '.csv', text: marker }],
    runId: uid(),
    evidence: [{ name: marker, text: marker }],
    suggestion: marker,
    history: [{ at: old, text: marker }],
    artifacts: [{ name: marker, text: marker }],
  })
  const r = f.run(attached)
  f.quality('grant', r.id, { answer: marker })
  const follow = f.seed({
    session: first.session,
    text: '新问题',
    updated: Date.now(),
    files: [{ name: '新.txt', text: '单独上传' }],
    progress: { steps: [], memory: marker, feedback: [marker] },
    collaborators: [{ name: '报告', text: marker }],
  })
  const unrelated = f.seed({ files: [{ name: '独立.txt', text: '仍在保留期' }], updated: Date.now() })
  const p = f.policy('attachment')
  const preview = f.preview(p)
  assert.equal(preview.count, 1)
  assert.equal(preview.copies.replies, 2)
  f.apply(p, preview)
  assert.deepEqual(f.job(attached.id).files, [])
  assert.equal(f.job(follow.id).files[0].text, '单独上传')
  assert.equal(f.job(follow.id).text, '新问题')
  assert.equal(f.job(follow.id).withheld, true)
  assert.doesNotMatch(
    JSON.stringify([f.job(attached.id), f.job(follow.id), f.row('runs', r.id)]),
    new RegExp(marker),
  )
  assert.equal(f.row('quality', r.id), undefined)
  assert.equal(f.job(first.id).answer, '独立消息')
  assert.equal(f.job(unrelated.id).files[0].text, '仍在保留期')
  assert.equal(f.preview({ ...p, revision: 1 }).count, 0)
})

test('清除附件不会重置原资料时钟、改变业务分类，失败轮次不污染后续独立答复', (t) => {
  const f = fixture(t)
  const files = [{ name: marker, text: marker }]
  const chat = f.seed({ files })
  const business = f.seed({
    files,
    status: 'rejected',
    operation: { service: 'service', cap: 'purchase', args: { name: marker } },
  })
  const failed = f.seed({ status: 'error', files })
  const fresh = f.seed({ session: failed.session, updated: Date.now(), answer: '新答复' })
  f.apply(f.policy('attachment'))
  assert.ok(f.job(chat.id).updated > old)
  assert.equal(f.job(fresh.id).answer, '新答复')
  assert.equal(f.preview(f.policy('chat')).count, 1)
  assert.equal(f.preview(f.policy('business')).count, 1)
  f.apply(f.policy('chat'))
  assert.equal(f.row('jobs', chat.id), undefined)
  assert.ok(f.row('jobs', business.id))
  assert.equal(f.job(business.id).operation, undefined)
  f.apply(f.policy('business'))
  assert.equal(f.row('jobs', business.id), undefined)
})

test('知识到期只清历史版和可追溯副本，最新 FTS、活跃事项和其他资料不受影响，手工撤下也清引用', (t) => {
  const f = fixture(t)
  const library = f.act({ op: 'kb.create', name: '模拟知识库' })
  const save = (name: string, doc?: string, v?: number) =>
    f.act({ op: 'kb.save', id: library, doc, v, name, content: v ? '黄桃果酱新版本' : marker })
  const doc = save('水果制度')
  save('水果制度', doc, 1)
  const protectedDoc = save('在途资料')
  save('在途资料', protectedDoc, 1)
  const origin = { library, doc, version: 1 }
  const copy = f.seed({ origins: [origin], evidence: [{ name: '旧文', text: marker, origin }] })
  const live = f.seed({ origins: [{ ...origin, version: 2 }], answer: '新版本有效' })
  const waiting = f.seed({ origins: [{ library, doc: protectedDoc, version: 1 }], status: 'approval' })
  const memory = f.memory('post', { origins: [origin] })
  const entry = uid()
  f.db
    .prepare('INSERT INTO catalog VALUES (?,?,?,?)')
    .run(
      entry,
      f.team,
      'approved',
      JSON.stringify({ kind: 'knowledge', source: doc, version: 1, body: marker }),
    )
  f.db.prepare("UPDATE documents SET meta=json_set(meta,'$.at',?) WHERE team=?").run(old, f.team)
  f.db
    .prepare('INSERT INTO passages VALUES(?,?,?,?,?,?,?)')
    .run(f.team, library, doc, '水果制度 v1', 1, marker, '旧文')
  const p = f.policy('knowledge')
  const preview = f.preview(p)
  assert.equal(preview.count, 1)
  assert.equal(preview.held.protected, 2)
  assert.equal(preview.held.active, 1)
  assert.equal(preview.copies.indexes, 1)
  assert.equal(preview.copies.catalog, 1)
  f.apply(p, preview)
  const versions = (id: string) =>
    f.db
      .prepare('SELECT v FROM documents WHERE team=? AND service=? AND doc=? ORDER BY v')
      .all(f.team, library, id)
      .map((x) => x.v)
  assert.deepEqual(versions(doc), [2])
  assert.deepEqual(versions(protectedDoc), [1, 2])
  assert.equal(f.job(waiting.id).status, 'approval')
  assert.equal(f.row('staffMemories', memory.id), undefined)
  assert.equal(f.row('catalog', entry), undefined)
  assert.doesNotMatch(JSON.stringify(f.job(copy.id)), new RegExp(marker))
  assert.equal(f.job(live.id).answer, '新版本有效')
  assert.doesNotMatch(
    JSON.stringify(f.db.prepare('SELECT * FROM passages WHERE team=? AND doc=?').all(f.team, doc)),
    new RegExp(marker),
  )
  assert.ok(
    f.store.knowledge
      .search(f.store.space(f.owner, f.team).team, library, '黄桃果酱', [f.owner])
      .some((r) => r.origin?.doc === doc),
  )
  const count = f.ledger()
  f.act({ op: 'kb.remove', id: library, doc, v: 2 })
  assert.equal(f.job(live.id).withheld, true)
  assert.equal(versions(doc).length, 0)
  assert.ok(f.ledger() > count)
})

test('知识撤下后延后清理不会误删同会话新增的独立答复', (t) => {
  const f = fixture(t)
  const library = f.act({ op: 'kb.create', name: '待撤下的资料库' })
  const doc = f.act({ op: 'kb.save', id: library, name: '待撤下的资料', content: marker })
  const j = f.seed({ status: 'running', origins: [{ library, doc, version: 1 }] })
  const settled = f.seed({ origins: j.origins })
  const memory = f.memory('post', { origins: j.origins })
  f.act({ op: 'kb.remove', id: library, doc, v: 1 })
  assert.ok(f.db.prepare('SELECT 1 FROM retentionPending').get())
  assert.equal(f.job(j.id).status, 'running')
  assert.equal(f.job(settled.id).withheld, true)
  assert.equal(f.row('staffMemories', memory.id), undefined)
  assert.throws(() => f.jobs.read(f.owner, f.team, j.id))
  f.db.prepare("UPDATE jobs SET status='done', body=json_set(body,'$.status','done') WHERE id=?").run(j.id)
  const fresh = f.seed({ session: j.session, updated: Date.now(), answer: '撤下后独立答复' })
  assert.ok(tickRetention(f.store, Date.now() + 60000))
  assert.equal(f.job(j.id).withheld, true)
  assert.doesNotMatch(JSON.stringify(f.job(j.id)), new RegExp(marker))
  assert.equal(f.job(fresh.id).answer, '撤下后独立答复')
  assert.equal(f.db.prepare('SELECT 1 FROM retentionPending').get(), undefined)
})

test('已结回执按结案时间清敏感字段，未结操作、独立账单、审批依据、原单关系与防重复记录仍可查', (t) => {
  const f = fixture(t)
  const make = (state: OperationRecord['state']) => {
    const j = f.seed({
      runId: uid(),
      operation: { service: 'service', cap: 'purchase', args: { name: marker } },
    })
    f.run(j)
    return f.operation(j, state)
  }
  const closed = make('done')
  const linked = f.seed({
    session: f.job(closed.job).session,
    answer: 'PO-1000',
    artifacts: [{ name: '清单', text: 'PO-1000' }],
  })
  const active = make('done')
  f.seed({ session: f.job(active.job).session, status: 'approval' })
  const open = ['unknown', 'accepted', 'sending'].map((v) => make(v as OperationRecord['state']))
  const recent = make('denied')
  f.db
    .prepare("UPDATE operations SET body=json_set(body,'$.updated',?) WHERE id=?")
    .run(Date.now(), recent.id)
  f.db
    .prepare("UPDATE operations SET body=json_set(body,'$.previous',?) WHERE id=?")
    .run('old-operation', closed.id)
  f.db.prepare('INSERT INTO billingEntries VALUES(?,?,?,?,?)').run(f.team, 'audit', 'independent', old, '{}')
  const p = f.policy('receipt'),
    preview = f.preview(p)
  assert.equal(preview.count, 1)
  assert.equal(preview.held.reconciliation, 3)
  assert.equal(preview.held.active, 1)
  assert.equal(preview.copies.replies, 2)
  f.apply(p, preview)
  assert.doesNotMatch(JSON.stringify([f.job(closed.job), f.job(linked.id)]), /PO-1000|虚构私人标记甲/)
  assert.equal(f.job(closed.job).text, '原始问题')
  assert.equal(f.job(active.job).answer, marker)
  const saved = getOperation(f.store, f.team, closed.id)
  assert.equal(saved.receipt, undefined)
  assert.equal(saved.amount, undefined)
  assert.equal(saved.evidence, undefined)
  assert.equal(saved.previous, 'old-operation')
  assert.equal(saved.approval, closed.approval)
  assert.throws(() => checkNewRequest(f.store, f.team, closed.request), /重复/)
  assert.equal(f.preview({ ...p, revision: 1 }).count, 0)
  assert.ok(f.row('billingEntries', 'independent'))
  for (const item of [...open, recent, active])
    assert.equal(getOperation(f.store, f.team, item.id).receipt, item.receipt)
  f.apply(f.policy('business'))
  for (const r of open) {
    assert.equal(f.row('jobs', r.job), undefined)
    assert.ok(f.row('runs', r.run))
    assert.equal(getOperation(f.store, f.team, r.id).state, r.state)
  }
})

test('岗位业务清理保留防重复编号和隔离回收凭证，协办链、未结事项与新任务暂缓', (t) => {
  const f = fixture(t)
  const archived = f.staffCase('post', f.owner, {
    requestHash: 'event-request',
    event: { id: 'event-id', source: 'source', reference: marker },
    conclusion: marker,
  })
  const run = f.run(archived.j, {
    staffCase: archived.c.id,
    isolation: { state: 'cleanup-pending', receipt: 'lease-1' },
  })
  const pending = f.staffCase('post', f.owner, { status: 'working' })
  const child = uid()
  const parent = f.staffCase('post', f.owner, { child })
  const delegated = f.staffCase('post', f.owner, { id: child, parent: parent.c.id })
  const fresh = f.staffCase('post', f.owner, { updated: Date.now() })
  const policy = f.policy('business')
  const preview = f.preview(policy)
  assert.equal(preview.count, 1)
  assert.equal(preview.held.protected, 2)
  assert.equal(preview.held.active, 1)
  f.apply(policy, preview)
  const record = f.row('staffCases', archived.c.id)!
  const shell = JSON.parse(String(record.body))
  assert.equal(shell.nonce, archived.c.nonce)
  assert.equal(shell.requestHash, 'event-request')
  assert.equal(record.alarm, null)
  assert.equal(shell.retentionErased, true)
  assert.doesNotMatch(JSON.stringify(record), new RegExp(marker))
  assert.equal(f.row('jobs', archived.j.id), undefined)
  assert.deepEqual(
    f.store.pendingCleanup().map((row) => [row.id, row.isolation?.receipt]),
    [[run.id, 'lease-1']],
  )
  for (const kept of [pending, parent, delegated, fresh]) {
    assert.ok(f.row('jobs', kept.j.id))
    assert.ok(f.row('staffCases', kept.c.id))
  }
  assert.equal(f.preview({ ...policy, revision: 1 }).count, 0)
})

test('成员离开只处理其账户、工号下私人委托和记忆，停用接收计划与旧批准，重新加入不恢复', (t) => {
  const f = fixture(t)
  const a = f.member(),
    b = f.member()
  const prior = f.store.space(a, f.team).me,
    scope = privateScope(prior),
    other = privateScope(f.store.space(b, f.team).me)
  const mine = f.staffCase(scope, a),
    theirs = f.staffCase(other, b)
  const archived = f.staffCase('sealed:previous:' + scope, a)
  const post = f.staffCase('post', a, {
    recipients: [
      { id: a, level: 'progress' },
      { id: b, level: 'progress' },
    ],
  })
  const mineMem = f.memory(scope),
    archivedMem = f.memory('sealed:previous:' + scope)
  const otherMem = f.memory(other),
    postMem = f.memory('post', { confirmedBy: a })
  const personal = f.seed({ owner: a, status: 'approval', runId: uid() })
  const queued = f.seed({
    owner: b,
    status: 'scheduled',
    approvedBy: a,
    needsApproval: true,
    approvalSeal: { by: a, at: old, proof: 'old' },
  })
  const unrelated = f.seed({ owner: b, status: 'scheduled', approvedBy: f.owner })
  const plan = uid()
  f.db.prepare('INSERT INTO staffPlans VALUES(?,?,?,?,?)').run(
    plan,
    f.team,
    'staff',
    Date.now(),
    JSON.stringify({
      id: plan,
      by: a,
      active: true,
      rev: 1,
      epoch: 'epoch',
      eventKey: 'sample',
      recipients: [{ id: a }],
    }),
  )
  f.db
    .prepare('INSERT INTO inboxHandovers VALUES(?,?,?,?,?,?,?,?)')
    .run('sheet', f.team, a, scope, uid(), old, Date.now() + day, JSON.stringify({ name: marker }))
  f.quality('notice', uid(), { recipient: a, text: marker })
  f.quality('grant', uid(), { reviewer: a, question: marker })
  const count = f.ledger()
  assert.throws(() => memberDeparted(f.store, f.team, a), /离开/)
  f.act({ op: 'member.remove', id: a })
  for (const j of [mine.j, archived.j, personal]) {
    assert.equal(f.row('jobs', j.id), undefined)
    assert.equal(f.row('conversations', j.session), undefined)
  }
  for (const c of [mine.c, archived.c]) assert.equal(f.row('staffCases', c.id), undefined)
  for (const m of [mineMem, archivedMem]) assert.equal(f.row('staffMemories', m.id), undefined)
  for (const m of [otherMem, postMem]) assert.ok(f.row('staffMemories', m.id))
  for (const item of [theirs, post]) assert.ok(f.row('jobs', item.j.id))
  assert.deepEqual(JSON.parse(String(f.row('staffCases', post.c.id)?.body)).recipients, [
    { id: b, level: 'progress' },
  ])
  assert.equal(f.row('staffPlans', plan)?.due, null)
  assert.equal(JSON.parse(String(f.row('staffPlans', plan)?.body)).active, false)
  assert.equal(JSON.parse(String(f.row('staffPlans', plan)?.body)).eventKey, undefined)
  assert.equal(f.job(queued.id).approvedBy, undefined)
  assert.equal(f.job(queued.id).approvalSeal, undefined)
  assert.equal(f.job(unrelated.id).approvedBy, f.owner)
  assert.equal(f.row('inboxHandovers', 'sheet'), undefined)
  assert.doesNotMatch(
    JSON.stringify(f.db.prepare('SELECT body FROM quality WHERE team=?').all(f.team)),
    new RegExp(marker),
  )
  assert.ok(f.ledger() > count)
  f.joinTeam(a)
  assert.notEqual(scope, privateScope(f.store.space(a, f.team).me))
  assert.equal(f.jobs.list(a, { op: 'list', team: f.team }).conversations.length, 0)
  assert.throws(() => f.jobs.read(a, f.team, personal.id))
})

test('离开时远端取消未确认，只留不可访问的核对编号和审批依据，撤去请求及回答', (t) => {
  const f = fixture(t),
    owner = f.member()
  const pending = step({ remoteId: 'remote-1', peerId: 'peer', approvedBy: f.owner, proof: 'proof-1' })
  const j = f.seed({
    owner,
    status: 'cancelled',
    text: marker,
    files: [{ name: marker, text: marker }],
    progress: { steps: [pending, step({ status: 'done' })], memory: marker },
  })
  f.act({ op: 'member.remove', id: owner })
  const receipt = f.job(j.id)
  assert.equal(receipt.progress?.steps.length, 1)
  assert.equal(receipt.progress?.steps[0].remoteId, 'remote-1')
  assert.equal(receipt.progress?.steps[0].proof, 'proof-1')
  assert.doesNotMatch(JSON.stringify([receipt, f.row('conversations', j.session)]), new RegExp(marker))
  f.joinTeam(owner)
  assert.equal(f.jobs.list(owner, { op: 'list', team: f.team }).conversations.length, 0)
  assert.throws(() => f.jobs.read(owner, f.team, j.id))
})

test('移除正在生成中的委托人，迟到结果不能交付，延后清理只命中旧会话', async (t) => {
  let unblock!: () => void
  const barrier = new Promise<void>((resolve) => {
    unblock = resolve
  })
  let began = false
  const f = fixture(t, async (g) => {
    began = true
    await barrier
    g.emit(marker)
    return { text: marker, tokens: 1 }
  })
  const user = f.member()
  const j = f.jobs.start(user, {
    op: 'send',
    team: f.team,
    agent: f.agent,
    v: 1,
    text: '需要收尾的任务',
    files: [{ name: '标记.txt', text: marker }],
  })
  f.jobs.pump()
  try {
    for (let i = 0; i < 150 && !began; i++) await wait(5)
    assert.ok(began)
    assert.throws(() => eraseConversation(f.store, f.team, user, j.session), /未完成/)
    f.act({ op: 'member.remove', id: user })
    assert.throws(() => f.jobs.list(user, { op: 'list', team: f.team }), denied)
    assert.doesNotMatch(
      JSON.stringify(f.db.prepare('SELECT * FROM retentionPending').all()),
      new RegExp(marker),
    )
    assert.ok(tickRetention(f.store, Date.now() + 60000))
    assert.ok(f.row('jobs', j.id))
    f.joinTeam(user)
  } finally {
    unblock()
  }
  for (let i = 0; i < 150 && f.job(j.id).status === 'running'; i++) await wait(5)
  assert.notEqual(f.job(j.id).status, 'done')
  assert.equal(f.job(j.id).answer, '')
  const fresh = f.jobs.start(user, { op: 'send', team: f.team, agent: f.agent, v: 1, text: '重新加入后创建' })
  assert.ok(tickRetention(f.store, Date.now() + 120000))
  assert.equal(f.row('jobs', j.id), undefined)
  assert.equal(f.row('conversations', j.session), undefined)
  assert.ok(f.row('jobs', fresh.id))
  assert.equal(f.db.prepare('SELECT 1 FROM retentionPending').get(), undefined)
})

test('记忆的来源链跨多次委托传递，到期后混合摘要不再可见，其他工号、在途依赖和置顶记忆不变', (t) => {
  const f = fixture(t)
  const root = f.memory('post')
  const a = f.staffCase('post', f.owner)
  const link = (j: WorkItem, m: ReviewMemory) => {
    j.assignment!.memories = [{ id: m.id, rev: m.rev }]
    f.db.prepare('UPDATE jobs SET body=? WHERE id=?').run(JSON.stringify(j), j.id)
  }
  link(a.j, root)
  const mid = f.memory('post', { sourceJob: a.j.id, updated: Date.now() })
  const b = f.staffCase('post', f.owner)
  link(b.j, mid)
  const live = f.memory('post'),
    pinned = f.memory('post', { pinned: true })
  const c = f.staffCase('post', f.owner, { status: 'working' })
  link(c.j, live)
  const other = f.memory('post', { updated: Date.now() }, 'staff2')
  const p = f.policy('memory'),
    preview = f.preview(p)
  assert.equal(preview.count, 1)
  assert.equal(preview.held.pinned, 1)
  assert.equal(preview.held.active, 1)
  f.apply(p, preview)
  for (const m of [root, mid]) assert.equal(f.row('staffMemories', m.id), undefined)
  for (const m of [live, pinned, other]) assert.ok(f.row('staffMemories', m.id))
  assert.equal(f.job(a.j.id).withheld, true)
  assert.equal(f.job(b.j.id).withheld, true)
  assert.equal(f.job(c.j.id).answer, marker)
})

test('已结束的评测样本清理后保留发布判定，活动批次、争议和独立题库不变', (t) => {
  const f = fixture(t)
  const j = f.seed()
  const batch = uid()
  const r = f.run(j, {
    job: undefined,
    v: null,
    qualityBatch: batch,
    qualityKind: 'trial',
    checkStamp: 'version1',
    checkResult: { misses: [marker], hits: [], actual: marker },
    passed: false,
  })
  f.quality('batch', batch, { results: [{ runId: r.id, actual: marker, question: marker }] })
  const trial = uid()
  f.run(j, { job: undefined, v: null, qualityBatch: trial, qualityKind: 'trial', status: 'running' })
  f.quality('batch', trial, { results: [] })
  const held = uid(),
    feedback = uid()
  f.quality('grant', held, { run: held, question: '复核中' })
  f.quality('case', feedback, { status: 'open', reports: [{ run: held }] })
  f.quality('policy', uid(), { owner: f.owner })
  const oldAssessment = uid()
  f.quality('assessment', oldAssessment, { rounds: [], history: [{ evidence: marker }] })
  const checks = f.store.space(f.owner, f.team).team.agents[0].checks
  const p = f.policy('sample'),
    preview = f.preview(p)
  assert.equal(preview.count, 2)
  assert.equal(preview.held.active, 3)
  f.apply(p, preview)
  assert.equal(f.row('quality', batch), undefined)
  assert.equal(f.row('quality', oldAssessment), undefined)
  for (const id of [trial, held, feedback]) assert.ok(f.row('quality', id))
  const proof = JSON.parse(String(f.row('runs', r.id)?.body))
  assert.equal(proof.passed, false)
  assert.equal(proof.checkStamp, 'version1')
  assert.doesNotMatch(JSON.stringify(proof), new RegExp(marker))
  assert.equal(f.job(j.id).answer, marker)
  assert.deepEqual(f.store.space(f.owner, f.team).team.agents[0].checks, checks)
})

test('策略、例外与清理回执跨重启生效，到期前不运行，同一时点不重复执行', (t) => {
  isolate(t)
  const folder = mkdtempSync(join(tmpdir(), 'mira-retention-'))
  t.diagnostic('专属临时目录，测试结束即清理 ' + folder)
  const path = join(folder, 'retention.sqlite')
  let store: Store | undefined
  t.after(() => {
    store?.db.close()
    assert.ok(readdirSync(folder).every((name) => /^retention\.sqlite(?:-wal|-shm)?$/.test(name)))
    rmSync(folder, { recursive: true, force: true })
    assert.equal(existsSync(folder), false)
  })
  store = new Store(path, models)
  const owner = store.onboard().user,
    team = store.profile(owner).teams[0].id
  const now = Date.now()
  const hold = { reason: 'audit' as const, until: now + 3 * day }
  const policy = { ...defaultRetention('memory'), days: 2, automatic: true, hold }
  const api = (x: Action) => retentionApi(store!, owner, { team, ...x })
  const settings = () => api({ op: 'list' }).policies.find((p) => p.kind === 'memory')!
  store.db
    .prepare('INSERT INTO staffMemories VALUES(?,?,?,?,?)')
    .run(
      'private',
      team,
      'staff',
      'post',
      JSON.stringify({ id: 'private', updated: old, text: marker, lane: 'post' }),
    )
  const exists = () => store!.db.prepare("SELECT 1 FROM staffMemories WHERE id='private'").get()
  const preview = api({ op: 'preview', policy }).preview!
  assert.equal(preview.held.exception, 1)
  assert.throws(
    () => api({ op: 'apply', policy, confirmed: true, at: preview.at, token: preview.token }),
    /没有可以处理/,
  )
  api({ op: 'save', policy, confirmed: true, at: preview.at, token: preview.token })
  assert.equal(settings().due, hold.until)
  store.db.close()
  store = new Store(path, models)
  assert.deepEqual(settings().hold, hold)
  assert.equal(tickRetention(store, hold.until - 1), false)
  assert.ok(exists())
  assert.equal(tickRetention(store, hold.until), true)
  assert.equal(exists(), undefined)
  assert.equal(tickRetention(store, hold.until), false)
  store.db.close()
  store = new Store(path, models)
  assert.equal(settings().last?.count, 1)
  assert.equal(settings().hold, undefined)
  assert.equal(settings().revision, 2)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM recoveryErasures').get()?.n, 1)
  assert.doesNotMatch(
    JSON.stringify(store.db.prepare('SELECT * FROM recoveryErasures').all()),
    /private|虚构私人标记甲/,
  )
})

test('登记删除失败时回滚所有正文与策略，自动任务隔离失败并按期重试', (t) => {
  const f = fixture(t),
    p = f.policy('chat', { automatic: true })
  const j = f.seed(),
    r = f.run(j)
  f.quality('grant', r.id, { run: r.id, question: marker })
  const preview = f.preview(p)
  f.db.exec(
    "CREATE TEMP TRIGGER guard_failed BEFORE INSERT ON recoveryErasures BEGIN SELECT raise(ABORT,'mock-guard'); END",
  )
  assert.throws(() => f.apply(p, preview), /mock-guard/)
  assert.equal(f.job(j.id).answer, marker)
  assert.ok(f.row('conversations', j.session))
  assert.ok(f.row('quality', r.id))
  assert.equal(f.api({ op: 'list' }).policies[0].revision, 0)
  assert.equal(f.ledger(), 0)
  const enabled = f.apply(p, preview, 'save').policies[0]
  const at = enabled.due!
  assert.equal(tickRetention(f.store, at), true)
  const failure = f.api({ op: 'list' }).policies[0]
  assert.equal(failure.failed, at)
  assert.equal(failure.due, at + 3600000)
  assert.ok(f.row('jobs', j.id))
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM audit').all()), /mock-guard|虚构私人标记甲/)
  f.db.exec('DROP TRIGGER guard_failed')
  assert.ok(f.store.atomic(() => tickRetention(f.store, failure.due)))
  assert.equal(f.ledger(), 1)
  assert.equal(f.api({ op: 'list' }).policies[0].failed, undefined)
  assert.equal(f.row('jobs', j.id), undefined)
})
