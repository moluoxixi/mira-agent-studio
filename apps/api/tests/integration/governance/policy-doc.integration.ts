import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { AppError, uid } from '../../../src/domain/core.ts'
import {
  policyDocApi,
  policyTodos,
  assertPolicyCurrent,
  verifyPolicyAnswer,
} from '../../../src/modules/knowledge/policy-doc.ts'
import {
  sourcesAvailable,
  jobSourcesCurrent,
  jobSourcesVisible,
} from '../../../src/modules/knowledge/library-access.ts'
import { searchLibrary } from '../../../src/modules/knowledge/knowledge.ts'
import { switchIndex } from '../../../src/modules/knowledge/knowledge-index.ts'
import type { Action } from '@mira/domain/types'
import type { PolicyBoard, PolicyVerification } from '@mira/domain/policy-doc'
import type { Excerpt } from '@mira/contracts/knowledge'
import type { WorkItem } from '@mira/domain/web'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
const day = 86400000
function open(file = ':memory:') {
  return new Store(file, () => [
    { id: 'local', name: '本地测试', provider: 'local', ready: true, context: 8192 },
  ])
}
function setup(t: TestContext, file?: string) {
  const db = open(file)
  t.after(() => {
    if (!file) db.db.close()
  })
  const user = db.onboard().user
  const [team, target] = db.profile(user).teams.map((t) => t.id)
  const act = (x: Action, as = user, space = team) => db.execute(as, { team: space, ...x }) as string
  const joinTeam = (id: string, space = team, role = 'member') =>
    act({ op: 'team.join', code: act({ op: 'invite', role }, user, space) }, id, space)
  const approver = db.onboard().user
  joinTeam(approver, team, 'editor')
  const reader = db.onboard().user
  joinTeam(reader)
  const id = act({
    op: 'kb.create',
    formal: true,
    name: '正式业务依据',
    scope: 'team',
    reason: 'missing',
    record: '本地批准-017',
  })
  const raw = (space = team) => db.space(user, space).team
  const lib = (library = id, space = team) => raw(space).services.find((s) => s.id === library)!
  const call = (x: Action, as = user, space = team) => policyDocApi(db, as, { team: space, id, ...x }) as any
  const board = (as = user) => call({ op: 'board' }, as) as PolicyBoard
  const save = (name: string, content: string, doc?: string) =>
    act({ id, op: 'kb.save', name, content, doc, v: lib().documents?.find((d) => d.id === doc)?.v })
  const stamped = (doc: string) => ({
    doc,
    v: lib().documents!.find((d) => d.id === doc)!.v,
    revision: lib().policy!.revision,
    at: lib().at,
  })
  const submit = (doc: string, extra: Record<string, unknown> = {}) =>
    call({
      op: 'submit',
      ...stamped(doc),
      topic: '住宿',
      scope: '上海',
      part: 1,
      sentence: 1,
      owner: user,
      approver,
      from: Date.now() - 1000,
      until: Date.now() + day,
      ...extra,
    })
  const decide = (doc: string, op = 'approve', as = approver) =>
    call(
      {
        op,
        ...stamped(doc),
        submitted: board()
          .policies.find((p) => p.doc === doc)!
          .editions.at(-1)!.submitted,
        confirmed: true,
        reason: '请校对',
      },
      as,
    )
  const verify = (question: string, answer: string, as = reader) =>
    call({ op: 'verify', question, answer }, as) as PolicyVerification
  const search = (q: string, as = reader) => db.knowledge.search(raw(), id, q, [as])
  return {
    db,
    user,
    team,
    target,
    approver,
    reader,
    id,
    act,
    joinTeam,
    raw,
    lib,
    call,
    board,
    save,
    stamped,
    submit,
    decide,
    verify,
    search,
  }
}

test('制度审批绑定真实版本、原句和人员，未生效或过期绝不降级到旧制度', (t) => {
  const real = Date.now
  let now = real()
  Date.now = () => now
  t.after(() => {
    Date.now = real
  })
  const f = setup(t)
  const doc = f.save('住宿费', '上海住宿上限每日500元。')
  const q = '上海住宿每日上限是多少？'
  assert.deepEqual(f.search(q), [])
  assert.throws(() => f.submit(doc, { scope: '杭州' }), /原句/)
  assert.throws(() => f.submit(doc, { approver: f.user }), denied)
  f.submit(doc)
  assert.equal(policyTodos(f.db, f.approver, f.team).filter((t) => t.id.includes('/approval/')).length, 1)
  assert.throws(() => f.decide(doc, 'approve', f.user), denied)
  assert.throws(() => f.decide(doc, 'approve', f.reader), denied)
  assert.equal(f.verify(q, '500元').status, 'unknown')
  f.decide(doc)
  const original = f.search(q)[0].origin!
  assert.equal(original.version, 1)
  assert.equal(f.verify(q, '500元').status, 'verified')
  assert.equal(f.verify(q, '上海住宿上限每日600元').status, 'error')
  assert.equal(f.verify(q, '北京住宿上限每日500元').status, 'error')
  assert.equal(f.verify(q, '上海住宿上限每月500元').status, 'error')
  assert.equal(f.verify(q, '我推测大概500元').status, 'unknown')
  assert.equal(f.verify('上海住宿每日上限，住3晚合计多少？', '共计1500元').findings[0].kind, 'calculation')
  assert.equal(f.verify('上海住宿每日上限，住3晚合计多少？', '共计1200元').status, 'error')
  const before = now
  now += 1000
  f.save('住宿费', '上海住宿上限每日300元。', doc)
  f.submit(doc, { from: now + 10000, until: now + 20000 })
  assert.equal(f.search(q)[0].origin!.version, 1)
  f.decide(doc)
  assert.equal(f.search(q)[0].origin!.version, 1)
  now += 11000
  assert.equal(f.search(q)[0].origin!.version, 2)
  assert.equal((f.call({ op: 'asOf', question: q, time: before }).hits as Excerpt[])[0].origin?.version, 1)
  assert.equal(sourcesAvailable(f.raw(), [original], [f.reader], 'history'), true)
  assert.equal(sourcesAvailable(f.raw(), [original], [f.reader]), false)
  assert.throws(() => assertPolicyCurrent(f.db, f.raw(), [f.reader], [original]), denied)
  const late = verifyPolicyAnswer(f.db, f.raw(), [f.reader], q, '500元', [original])!
  assert.equal(late.status, 'unknown')
  assert.equal(late.findings[0].citations.length, 0)
  assert.equal(f.verify(q, '300元').status, 'verified')
  now += 10000
  assert.deepEqual(f.search(q), [])
  assert.equal(f.verify(q, '500元').status, 'unknown')
  assert.ok(f.board().issues.some((i) => i.reason === 'expired'))
})

test('发现冲突、缺项重复归并和负责人处理，撤权后原文、片段及复核编号均不可复用', (t) => {
  const f = setup(t)
  const q = '上海住宿每天的上限是多少？'
  const doc = f.save('地区制度', '说明。上海住宿上限每日500元。')
  f.submit(doc, { sentence: 2 })
  f.decide(doc)
  const result = f.verify(q, '每日500元')
  const citation = result.findings[0].citations[0]
  assert.equal(citation.scope, '上海')
  assert.equal(citation.version, 1)
  assert.equal(citation.sentence, 2)
  assert.equal(f.call({ op: 'passage', doc, v: 1, part: 1 }).lines[1], '上海住宿上限每日500元')
  const other = f.save('补充通知', '上海住宿上限每日600元。')
  f.submit(other)
  f.decide(other)
  assert.equal(f.verify(q, '上海住宿上限每日500元').status, 'unknown')
  assert.throws(
    () =>
      assertPolicyCurrent(f.db, f.raw(), [f.reader], [], { operation: true, libraries: [f.id], question: q }),
    /冲突/,
  )
  const secret = '仅委托人知道的虚构标识'
  for (let i = 0; i < 2; i++) assert.equal(f.verify(secret + '的标准', '没有答案').status, 'unknown')
  const board = f.board()
  assert.doesNotMatch(JSON.stringify(board), new RegExp(secret))
  assert.ok(board.issues.some((i) => i.reason === 'conflict'))
  const issue = board.issues.find((i) => i.reason === 'missing')!
  assert.equal(issue.count, 2)
  assert.equal(f.board(f.reader).issues.length, 0)
  const resolve = { op: 'resolve', issue: issue.id, count: 2, result: '已转交制度起草人' }
  assert.throws(() => f.call(resolve, f.reader))
  f.call(resolve)
  assert.equal(f.board().issues.find((i) => i.id === issue.id)?.result, resolve.result)
  assert.throws(() => f.call(resolve), /已处理/)
  assert.ok(!policyTodos(f.db, f.user, f.team).some((t) => t.id.includes(issue.id)))
  const raw = f.raw()
  const reader = f.db.space(f.reader, f.team).me
  f.act({
    op: 'kb.policy',
    id: f.id,
    scope: 'selected',
    grants: [{ id: f.user, level: 'read' }],
    at: f.lib().at,
    revision: f.lib().policy!.revision,
  })
  assert.throws(() => f.db.knowledge.read(f.raw(), reader, { op: 'read', id: f.id, doc, v: 1 }), denied)
  assert.throws(() => f.call({ op: 'passage', doc, v: 1, part: 1 }, f.reader), denied)
  assert.throws(() => f.search(q), denied)
  assert.throws(() => f.call({ op: 'verify', question: q, answer: '500元' }, f.reader), denied)
  const revoked = verifyPolicyAnswer(f.db, raw, [f.reader], q, '500元', [citation])!
  assert.doesNotMatch(JSON.stringify(revoked), /500元|地区制度|上海/)
})

test('跨团队只读必须双账号联验，权限在两端取交集，无副本且原库撤权即停', async (t) => {
  const f = setup(t)
  f.joinTeam(f.reader, f.target)
  const doc = f.save('住宿原始条款', '上海住宿上限每日500元。')
  f.submit(doc)
  f.decide(doc)
  const grants = (reader: boolean) =>
    f.act({
      op: 'kb.policy',
      id: f.id,
      at: f.lib().at,
      revision: f.lib().policy!.revision,
      scope: 'selected',
      grants: [
        { id: f.user, level: 'read' },
        { id: f.approver, level: 'read', docs: [doc] },
        ...(reader ? [{ id: f.reader, level: 'search', docs: [doc] }] : []),
      ],
    })
  grants(true)
  const link = f.call({
    op: 'offer',
    recipient: f.target,
    docs: [doc],
    confirmed: true,
    record: '联验单-108',
    availability: 9990,
    charge: '免计费',
    revokeSeconds: 10,
    concurrency: 5,
    until: Date.now() + day,
  }).id
  const target = (x: Action, as = f.user) => f.call({ ...x, link }, as, f.target)
  const info = () => (target({ op: 'board', id: undefined }) as PolicyBoard).links.find((i) => i.id === link)!
  const id = target({ op: 'accept', name: '原库只读', rev: info().rev, confirmed: true }).service
  const s = () => f.lib(id, f.target)
  const update = (scope: string) =>
    f.act(
      {
        op: 'kb.policy',
        id,
        scope,
        at: s().at,
        revision: s().policy!.revision,
        grants: [
          { id: f.user, level: 'read' },
          { id: f.reader, level: 'read' },
        ],
      },
      f.user,
      f.target,
    )
  assert.throws(() => update('team'), denied)
  update('selected')
  const query = '上海住宿每日上限'
  const search = (as = f.user) =>
    searchLibrary(
      f.db,
      f.raw(f.target),
      s(),
      f.db.identity(as, f.target),
      [as],
      query,
      AbortSignal.timeout(5000),
      true,
    )
  await assert.rejects(search(), denied)
  assert.equal(info().state, 'pending')
  const confirm = () => target({ op: 'confirmLink', rev: info().rev, confirmed: true })
  target({ op: 'probe', rev: info().rev, user: f.reader, decision: 'denied' })
  assert.throws(confirm, /不同权限/)
  target({ op: 'probe', rev: info().rev }, f.reader)
  assert.equal(info().pair, true)
  confirm()
  const hit = (await search(f.reader))[0]
  assert.equal(hit.origin?.doc, doc)
  assert.equal(hit.origin?.link, link)
  assert.equal(hit.origin?.version, 1)
  assert.match(hit.text, /500元/)
  assert.equal(
    f.db.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE team=? AND service=?').get(f.target, id)?.n,
    0,
  )
  const read = (as = f.user) =>
    f.db.knowledge.read(f.raw(f.target), f.db.space(as, f.target).me, { op: 'read', id, doc, v: 1 })
  assert.match(read().content, /500元/)
  assert.throws(() => read(f.reader), denied)
  assert.throws(
    () => f.act({ op: 'kb.save', id, name: '恶意覆盖', content: '篡改' }, f.user, f.target),
    denied,
  )
  await assert.rejects(
    switchIndex(
      f.db,
      f.user,
      {
        team: f.target,
        op: 'switch',
        id,
        at: s().at,
        revision: s().policy!.revision,
        backend: 'local',
        indexAt: 0,
        confirmed: true,
      },
      () => {},
    ),
    denied,
  )
  const prior = f.raw(f.target)
  f.save('住宿原始条款', '上海住宿上限每日400元。', doc)
  f.submit(doc)
  f.decide(doc)
  const latest = (await search(f.reader))[0].origin!
  assert.equal(latest.version, 2)
  // Simulate an incomplete restoration of the upstream repository, keeping
  // the rest of the mock workspace intact for the revocation checks below.
  for (const v of [1, 2]) {
    const saved = f.db.db
      .prepare('SELECT body, meta FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
      .get(f.team, f.id, doc, v)!
    try {
      f.db.db
        .prepare('DELETE FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
        .run(f.team, f.id, doc, v)
      assert.equal(sourcesAvailable(prior, [hit.origin!], [f.reader], 'history'), false)
      assert.equal(info().state, v === 1 ? 'active' : 'paused')
      if (v === 2) {
        assert.equal(sourcesAvailable(prior, [latest], [f.reader]), false)
        await assert.rejects(search(f.reader), denied)
      }
    } finally {
      f.db.db
        .prepare('INSERT INTO documents VALUES(?,?,?,?,?,?)')
        .run(f.team, f.id, doc, v, saved.body, saved.meta)
    }
  }
  grants(false)
  assert.equal(sourcesAvailable(prior, [hit.origin!], [f.reader], 'history'), false)
  await assert.rejects(search(f.reader), denied)
  assert.equal((await search())[0].origin?.version, 2)
  f.call({ op: 'revokeLink', link, rev: info().rev })
  assert.equal(info().state, 'revoked')
  await assert.rejects(search(), denied)
  assert.throws(() => read(), denied)
  assert.equal(sourcesAvailable(prior, [hit.origin!], [f.user]), false)
})

test('多项结论逐条核验，同额不同条件不能合并为相同依据', (t) => {
  const f = setup(t)
  assert.throws(
    () =>
      assertPolicyCurrent(f.db, f.raw(), [f.reader], [], {
        operation: true,
        question: '请按现行制度和审批门槛直接放行',
      }),
    /未有获准/,
  )
  const add = (name: string, content: string, scope: string) => {
    const doc = f.save(name, content)
    f.submit(doc, { scope })
    f.decide(doc)
  }
  add('甲地区', '上海住宿上限每日500元。', '上海')
  add('乙地区', '北京住宿上限每日600元。', '北京')
  const q = '上海和北京住宿每日上限'
  const a = '上海住宿上限每日500元。北京住宿上限每日600元。'
  const result = f.verify(q, a)
  assert.equal(result.status, 'verified')
  assert.equal(result.findings.length, 2)
  assert.equal(f.verify(q, a + '餐费均可直接报销。').status, 'unknown')
  assert.equal(f.verify('上海住宿每人每日上限', '500元').status, 'unknown')
  add('甲地区通告', '上海住宿上限每日500元，仅限特殊职级。', '上海')
  assert.equal(f.verify('上海住宿每日上限', '500元').status, 'unknown')
  assert.throws(
    () =>
      assertPolicyCurrent(f.db, f.raw(), [f.reader], [], {
        operation: true,
        question: q,
        libraries: [f.id],
      }),
    /冲突/,
  )
})

test('QA-03 · 同时询问两个地区时不能漏掉缺失和到期的依据，明确错误优先显示', (t) => {
  const f = setup(t)
  const q = '上海和北京住宿每日上限'
  const first = f.save('甲地区', '上海住宿上限每日500元。')
  f.submit(first)
  f.decide(first)
  const answer = '上海住宿上限每日500元。'
  const partial = f.verify(q, answer)
  assert.equal(partial.status, 'unknown')
  assert.ok(partial.findings.some((item) => item.status === 'verified'))
  assert.ok(partial.findings.some((item) => item.status === 'unknown' && !item.citations.length))
  const second = f.save('乙地区', '北京住宿上限每日600元。')
  f.submit(second, { scope: '北京' })
  f.decide(second)
  f.call({
    ...f.stamped(second),
    op: 'retire',
    submitted: f.board().policies.find((p) => p.doc === second)!.editions[0].submitted,
    confirmed: true,
    reason: '暂缓执行',
  })
  const expired = f.verify(q, answer + '北京住宿每日600元。')
  assert.equal(expired.status, 'unknown')
  assert.ok(expired.findings.some((item) => item.status === 'verified'))
  assert.ok(expired.findings.some((item) => item.status === 'unknown' && !item.citations.length))
  const wrong = f.verify(q, '上海住宿每日600元。北京住宿每日600元。')
  assert.equal(wrong.status, 'error')
  assert.ok(wrong.findings.some((item) => item.status === 'unknown'))
  assert.ok(f.board().issues.some((i) => i.doc === second && i.reason === 'expired'))
  assert.throws(
    () =>
      assertPolicyCurrent(f.db, f.raw(), [f.reader], [], { libraries: [f.id], operation: true, question: q }),
    /制度/,
  )
  assert.equal(f.verify('上海住宿每日上限', answer).status, 'verified')
})

test('换版后隔离旧岗位记忆、在途任务和个人委托，按原句重新确认并留存版本', async (t) => {
  const f = setup(t)
  const jobs = new Jobs(
    new Runtime(f.db, async () => {
      throw Error('测试不应调用模型')
    }),
  )
  t.after(async () => {
    await jobs.close()
  })
  const staffCall = (x: Action, as = f.user) => jobs.staff.handle(as, { team: f.team, ...x }) as any
  const agent = f.raw().agents[0].id
  const staff = staffCall({
    op: 'profile',
    stamp: f.db.state(f.user, f.team).staffStamp,
    manager: f.user,
    name: '虚构采购员',
    department: '采购',
    title: '专员',
    duties: '核验',
    agents: [agent],
    dispatchers: [f.reader, f.approver],
  }).id
  confirmTrialFixture(jobs, f.user, f.team, staff, agent)
  staffCall({ op: 'status', staff, rev: 1, status: 'active' })
  const doc = f.save('审批规则', '采购超过5000元须审批。')
  const approve = () => {
    f.submit(doc, { topic: '采购', scope: '全团队' })
    f.decide(doc)
  }
  approve()
  const q = '采购4000元'
  const hits = f.search(q)
  const refs = hits.map((h) => h.origin!)
  assert.doesNotThrow(() =>
    assertPolicyCurrent(f.db, f.raw(), [staff], refs, { operation: true, question: q }),
  )
  const task = () =>
    staffCall({
      op: 'create',
      staff,
      lane: 'post',
      title: '采购核验',
      agent,
      text: q,
      nonce: uid(),
      deadline: Date.now() + day,
    }).id
  const file = (id: string) => jobs.staff.caseFile(f.team, id)
  const job = (id: string) => jobs.staff.job(file(id), file(id).job!)
  const first = task()
  const j = job(first)
  j.origins = refs
  j.evidence = hits
  j.status = 'done'
  j.answer = '采购超过5000元须审批。'
  f.db.db.prepare('UPDATE jobs SET status=?,body=? WHERE id=?').run(j.status, JSON.stringify(j), j.id)
  jobs.staff.changed(j)
  const memory = staffCall({
    op: 'remember',
    staff,
    lane: 'post',
    fromJob: j.id,
    fromCase: first,
    text: j.answer,
    pinned: true,
  }).id
  const second = task()
  const pending = job(second)
  assert.equal(pending.assignment?.memories[0].id, memory)
  assert.match(jobs.staff.context(pending).notes.facts.join(''), /5000/)
  staffCall({ op: 'remember', staff, lane: 'personal', text: '密封的甲个人标识' }, f.reader)
  staffCall({ op: 'remember', staff, lane: 'personal', text: '密封的乙个人标识' }, f.approver)
  assert.doesNotMatch(JSON.stringify(f.board()), /密封的/)
  assert.doesNotMatch(JSON.stringify(f.board(f.reader)), /密封的乙|5000元/)
  assert.throws(
    () => staffCall({ op: 'remember', staff, lane: 'post', text: '冒用个人委托' }, f.reader),
    denied,
  )
  f.save('审批规则', '采购超过3000元须审批。', doc)
  approve()
  assert.equal(jobSourcesVisible(f.raw(), j), true)
  assert.equal(jobSourcesCurrent(f.raw(), j), false)
  assert.throws(() => jobs.staff.context(pending), /记忆|变化/)
  assert.throws(
    () => assertPolicyCurrent(f.db, f.raw(), [staff], refs, { operation: true, question: q }),
    /换版/,
  )
  assert.throws(
    () =>
      assertPolicyCurrent(
        f.db,
        f.raw(),
        [staff],
        f.search(q).map((h) => h.origin!),
        { operation: true, question: q },
      ),
    /审批门槛/,
  )
  const board = f.board()
  assert.ok(board.tasks.some((t) => t.id === pending.id))
  const row = board.memories.find((m) => m.id === memory)!
  assert.match(row.reason, /换版/)
  assert.equal(row.replacements[0].version, 2)
  const review = {
    op: 'reviewMemory',
    id: memory,
    staff,
    lane: 'post',
    rev: row.rev,
    replacements: row.replacements,
    confirmed: true,
    text: '采购超过3000元须审批。',
  }
  assert.throws(() => f.call({ ...review, text: j.answer }), /现行条款/)
  assert.throws(() => f.call({ ...review, text: review.text + '旧额度仍可直接放行。' }), /现行条款/)
  assert.throws(() => f.call({ ...review, replacements: row.origins }), /来源已变化/)
  assert.throws(() => f.call(review, f.reader), denied)
  f.call(review)
  const confirmed = f.board().memories.find((m) => m.id === memory)!
  assert.equal(confirmed.confirmedBy, f.user)
  assert.equal(confirmed.previousOrigins?.[0].version, 1)
  assert.equal(confirmed.origins[0].version, 2)
  assert.equal(confirmed.reason, '')
  assert.throws(() => f.call(review), /更新/)
  assert.throws(() => jobs.staff.context(pending), /记忆|变化/)
  assert.equal(staffCall({ op: 'board', staff }).memories[0].text, review.text)
  const conflict = f.save('采购补充条款', '采购超过4500元须审批。')
  f.submit(conflict, { topic: '采购', scope: '全团队' })
  f.decide(conflict)
  assert.equal(staffCall({ op: 'board', staff }).memories.length, 0)
  const held = f.board().memories.find((m) => m.id === memory)!
  assert.match(held.reason, /冲突/)
  assert.equal(held.canConfirm, false)
  assert.throws(() => f.call({ ...review, rev: held.rev, replacements: held.replacements }), denied)
  f.act({
    op: 'kb.policy',
    id: f.id,
    scope: 'selected',
    at: f.lib().at,
    revision: f.lib().policy!.revision,
    grants: [{ id: f.user, level: 'read' }],
  })
  assert.equal(f.board().memories.length, 0)
  assert.equal(jobSourcesVisible(f.raw(), j), false)
})

test('关闭再打开独立数据库后仍保留已核版本、问题计数与待办', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'mira-policy-doc-'))
  t.diagnostic('本次测试专属目录 ' + directory)
  const file = join(directory, 'policy.sqlite')
  const f = setup(t, file)
  let db = f.db
  try {
    const doc = f.save('住宿费', '上海住宿上限每日500元。')
    f.submit(doc)
    f.decide(doc)
    for (let i = 0; i < 2; i++) f.verify('无对应条款', '不清楚')
    db.db.close()
    db = open(file)
    db.knowledge.rebuild()
    assert.equal(
      db.knowledge.search(db.space(f.user, f.team).team, f.id, '上海住宿', [f.user])[0].origin?.version,
      1,
    )
    const board = policyDocApi(db, f.user, { op: 'board', team: f.team, id: f.id }) as PolicyBoard
    assert.equal(board.issues[0].count, 2)
    assert.equal(board.todos.length, 1)
  } finally {
    if (db.db.isOpen) db.db.close()
    assert.ok(readdirSync(directory).every((file) => /^policy\.sqlite(?:-wal|-shm)?$/.test(file)))
    rmSync(directory, { recursive: true })
  }
})

test('本地运行按实际检索证据核验，资源撤权覆盖历史、复用和衍生引文', async (t) => {
  const f = setup(t)
  const doc = f.save('本地差旅制度', '上海住宿上限每日500元。')
  f.submit(doc)
  f.decide(doc)
  const agent = f.act({
    op: 'agent.save',
    config: {
      name: '差旅核对',
      icon: 0,
      description: '',
      starter: '',
      prompt: '按现行制度作答',
      model: 'local',
      skills: [],
      services: [{ id: f.id, caps: f.lib().allowed }],
    },
  })
  f.act({ op: 'agent.publish', id: agent, rev: 1, note: '', audience: 'team' })
  const runtime = new Runtime(f.db, async (g) => {
    assert.match(g.system, /上海住宿上限每日500元/)
    return { text: '上海住宿上限每日600元。', tokens: 5 }
  })
  const events: any[] = []
  await runtime.run(
    f.reader,
    { team: f.team, id: agent, rev: 1, mode: 'live', text: '上海住宿每日上限是多少？' },
    AbortSignal.timeout(3000),
    (e) => events.push(e),
  )
  assert.equal(events.at(-1)?.type, 'done', events.at(-1)?.message)
  const check = events.at(-1)?.policyVerification as PolicyVerification
  assert.equal(check.status, 'error')
  const origin = events.find((e) => e.type === 'context').origins[0]
  assert.equal(check.findings[0].citations[0].doc, origin.doc)
  const item = {
    team: f.team,
    agent,
    v: 1,
    owner: f.reader,
    origins: [origin],
    policyVerification: check,
    resourceStamp: '已失效的资源授权',
  } as WorkItem
  assert.equal(jobSourcesVisible(f.raw(), item), false)
  assert.equal(jobSourcesCurrent(f.raw(), item), false)
  delete item.resourceStamp
  assert.equal(jobSourcesVisible(f.raw(), item), true)
  item.origins = []
  assert.equal(jobSourcesVisible(f.raw(), item), true)
  f.act({
    op: 'kb.policy',
    id: f.id,
    at: f.lib().at,
    revision: f.lib().policy!.revision,
    scope: 'selected',
    grants: [{ id: f.user, level: 'read' }],
  })
  assert.equal(jobSourcesVisible(f.raw(), item), false)
})

test('独立审批、撤回、冲突解消与历史窗口，核验不得偷用草稿或缺失的引用', (t) => {
  const f = setup(t)
  const doc = f.save('上海标准', '上海住宿上限每日500元。')
  const other = f.save('上海补充通知', '上海住宿上限每日600元。')
  const q = '上海住宿每日上限'
  f.submit(doc)
  const old = {
    op: 'approve',
    ...f.stamped(doc),
    submitted: f.board().policies.find((p) => p.doc === doc)!.editions[0].submitted,
    confirmed: true,
  }
  f.decide(doc, 'reject')
  f.submit(doc)
  assert.throws(() => f.call(old, f.approver), /已更新/)
  f.decide(doc)
  f.submit(other)
  f.decide(other)
  const conflict = f.verify(q, '每日500元')
  assert.equal(conflict.status, 'unknown')
  const rule = f.board().policies.find((p) => p.doc === other)!
  const retire = {
    ...f.stamped(other),
    op: 'retire',
    submitted: rule.editions[0].submitted,
    confirmed: true,
    reason: '与主制度冲突，撤销补充规则',
  }
  assert.throws(() => f.call(retire, f.reader), denied)
  f.call(retire, f.approver)
  assert.equal(f.verify(q, '每日500元').status, 'verified')
  assert.doesNotMatch(JSON.stringify(f.search(q)), /600元/)
  assert.equal(f.call({ op: 'passage', doc: other, v: 1, part: 1 }).meta.status, '已过期')
  assert.equal(verifyPolicyAnswer(f.db, f.raw(), [f.reader], q, '每日500元', [], [f.id])?.status, 'unknown')
  const forged = { ...f.search(q)[0].origin!, part: '12' }
  assert.equal(verifyPolicyAnswer(f.db, f.raw(), [f.reader], q, '每日500元', [forged])?.status, 'unknown')
  f.save('上海标准', '上海住宿上限每日800元，仅限特殊职级。', doc)
  f.submit(doc)
  assert.throws(() => f.call({ op: 'passage', doc, v: 2, part: 1 }, f.reader), denied)
  f.decide(doc)
  assert.equal(f.verify(q, '每日800元').status, 'unknown')
  assert.equal(f.verify(q, '上海住宿上限每日800元，仅限特殊职级。').status, 'verified')
})

test('复核期限到达时记忆停用，重新确认不复活已派单的旧修订，个人复核互不可见', async (t) => {
  const f = setup(t)
  const jobs = new Jobs(
    new Runtime(f.db, async () => {
      throw Error('不应访问模型')
    }),
  )
  t.after(async () => {
    await jobs.close()
  })
  const call = (x: Action, as = f.user) => jobs.staff.handle(as, { team: f.team, ...x }) as any
  const agent = f.raw().agents[0].id
  const staff = call({
    op: 'profile',
    stamp: f.db.state(f.user, f.team).staffStamp,
    manager: f.user,
    name: '本地记录员',
    department: '运营',
    title: '值班员',
    duties: '登记',
    agents: [agent],
    dispatchers: [f.reader, f.approver],
  }).id
  confirmTrialFixture(jobs, f.user, f.team, staff, agent)
  call({ op: 'status', staff, rev: 1, status: 'active' })
  const real = Date.now
  let now = real()
  Date.now = () => now
  t.after(() => {
    Date.now = real
  })
  const secret = '仅供甲核对的测试记录'
  const id = call(
    { op: 'remember', staff, lane: 'personal', reviewBy: now + 5000, text: secret },
    f.reader,
  ).id
  const task = call(
    {
      op: 'create',
      staff,
      lane: 'personal',
      title: '个人记录',
      agent,
      text: '核对',
      nonce: uid(),
      deadline: now + day,
    },
    f.reader,
  ).id
  const c = jobs.staff.caseFile(f.team, task)
  const j = jobs.staff.job(c, c.job!)
  assert.ok(jobs.staff.context(j).notes.facts.includes(secret))
  const derived = '摘录自甲的测试记录'
  const second = call(
    {
      op: 'create',
      staff,
      lane: 'personal',
      title: '核对个人记录',
      agent,
      text: '核对',
      nonce: uid(),
      deadline: now + day,
    },
    f.reader,
  ).id
  const source = jobs.staff.caseFile(f.team, second)
  const completed = jobs.staff.job(source, source.job!)
  assert.ok(completed.assignment?.memories.some((m) => m.id === id && m.rev === 1))
  completed.status = 'done'
  completed.answer = derived
  completed.origins = []
  f.db.db
    .prepare('UPDATE jobs SET status=?,body=? WHERE id=?')
    .run(completed.status, JSON.stringify(completed), completed.id)
  jobs.staff.changed(completed)
  call(
    { op: 'remember', staff, lane: 'personal', fromJob: completed.id, fromCase: second, text: derived },
    f.reader,
  )
  assert.ok(f.board(f.reader).memories.some((m) => m.text === derived))
  now += 5000
  assert.throws(() => jobs.staff.context(j), /记忆/)
  const mine = f.board(f.reader)
  assert.equal(mine.memories[0].reason, '已到复核期限')
  assert.doesNotMatch(JSON.stringify(mine), new RegExp(derived))
  assert.equal(call({ op: 'board', staff }, f.reader).memories.length, 0)
  assert.equal(f.board(f.approver).memories.length, 0)
  assert.equal(f.board().memories.length, 0)
  assert.doesNotMatch(JSON.stringify(mine.todos), new RegExp(secret))
  f.call(
    {
      op: 'reviewMemory',
      staff,
      lane: 'personal',
      id,
      rev: 1,
      replacements: [],
      confirmed: true,
      text: secret,
      reviewBy: now + day,
    },
    f.reader,
  )
  assert.equal(f.board(f.reader).memories[0].rev, 2)
  assert.doesNotMatch(JSON.stringify(f.board(f.reader)), new RegExp(derived))
  assert.throws(() => jobs.staff.context(j), /记忆/)
})

test('本机 HTTP 按会话身份鉴权，禁止代批、越权定位和撤权后的原文导出', async (t) => {
  const { application } = await import('../../../src/bootstrap/http.ts')
  const f = setup(t)
  const doc = f.save('受控制度', '上海住宿上限每日500元。')
  f.submit(doc)
  const server = await application(f.db, {
    generate: async () => {
      throw Error('不调用模型')
    },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const base = 'http://127.0.0.1:' + addr.port
    const request = (x: Action, as?: string, endpoint = 'policyDoc') =>
      fetch(base + '/api/' + endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: base,
          ...(as ? { Cookie: 'mira_session=' + f.db.issue(as).token, 'X-Mira-User': as } : {}),
        },
        body: JSON.stringify({ team: f.team, id: f.id, ...x }),
      })
    assert.equal((await request({ op: 'board' })).status, 401)
    const r = await request({ op: 'board' }, f.approver)
    assert.equal(r.status, 200)
    const board = (await r.json()) as PolicyBoard
    const approve = {
      op: 'approve',
      ...f.stamped(doc),
      submitted: board.policies[0].editions[0].submitted,
      confirmed: true,
      user: f.approver,
    }
    assert.equal((await request(approve, f.reader)).status, 403)
    assert.equal((await request(approve, f.approver)).status, 200)
    const verified = await request({ op: 'verify', question: '上海住宿每日上限', answer: '500元' }, f.reader)
    assert.equal(verified.status, 200)
    assert.equal((await verified.json()).status, 'verified')
    const read = { op: 'passage', doc, v: 1, part: 1 }
    assert.equal((await request(read, f.reader)).status, 403)
    const preview = await request(read, f.approver)
    assert.equal(preview.status, 200)
    assert.match((await preview.json()).quote, /500元/)
    const access = await (await request({ op: 'access' }, f.approver)).json()
    f.act({
      op: 'kb.policy',
      id: f.id,
      at: f.lib().at,
      revision: f.lib().policy!.revision,
      scope: 'selected',
      grants: [{ id: f.user, level: 'read' }],
    })
    assert.notEqual((await (await request({ op: 'access' }, f.approver)).json()).epoch, access.epoch)
    for (const res of [
      await request(read, f.approver),
      await request({ ...read, op: 'read' }, f.approver, 'knowledge'),
    ]) {
      assert.equal(res.status, 403)
      assert.doesNotMatch(await res.text(), /上海|500元|受控制度/)
    }
  } finally {
    await server.dispose()
  }
})
