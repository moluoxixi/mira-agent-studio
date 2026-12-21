import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { AppError, uid } from '../../../src/domain/core.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Jobs } from '../../../src/modules/jobs/jobs.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import { exportPolicyApi } from '../../../src/modules/governance/export-policy.ts'
import type { ExportKind } from '@mira/domain/export-policy'
import type { Action } from '@mira/domain/types'
import type { CaseDetail } from '@mira/domain/staff'
import { itemRevision, type WorkItem } from '@mira/domain/web'
import { confirmTrialFixture } from '../../../../../tests/helpers/employee-trial.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
const original = { name: '附件.txt', text: '虚构上传资料甲' }
const draft = { name: '文稿.md', text: '虚构文稿内容乙' }
const answer = '虚构结论丙'

function setup(t: TestContext) {
  const env = process.env
  process.env = {}
  const store = new Store(':memory:', () => [
    { id: 'local', name: '模拟', provider: 'local', ready: true, context: 8192 },
  ])
  const jobs = new Jobs(
    new Runtime(store, async () => {
      throw Error('此用例不调用模型')
    }),
  )
  t.after(async () => {
    await jobs.close()
    store.db.close()
    process.env = env
  })
  const admin = store.onboard().user,
    person = store.onboard().user
  const team = store.profile(admin).teams[0].id
  store.execute(person, {
    team,
    op: 'team.join',
    code: store.execute(admin, { team, op: 'invite', role: 'member' }),
  })
  const agents = store.space(admin, team).team.agents
  const api = (x: Action) => exportPolicyApi(store, admin, { team, ...x })
  const grant = (agent: string, kinds: ExportKind[], who = person) =>
    api({
      op: 'save',
      rev: api({ op: 'list' }).revision,
      person: who,
      agent,
      kinds,
      until: Date.now() + 600000,
      reason: '虚构核验用途',
    })
  // Simulate the worker's completed result. All user entry points, including
  // the staff capability and delivery checks, run against the stored object.
  function finish(j: WorkItem) {
    assert.equal(j.status, 'queued')
    j.status = 'done'
    j.answer = answer
    j.progress = {
      steps: [
        {
          kind: 'file',
          status: 'done',
          id: 'file',
          label: '生成内部文稿',
          name: 'F1',
          route: 'main',
          binding: 'document',
          args: draft,
          result: [draft],
          at: j.created,
          updated: j.created,
        },
      ],
    }
    store.db
      .prepare('UPDATE jobs SET status=?,body=? WHERE id=? AND team=?')
      .run(j.status, JSON.stringify(j), j.id, team)
    if (j.assignment) jobs.staff.changed(j)
  }
  return { jobs, store, admin, person, team, agents, api, grant, finish }
}

test('SEC-05 · 普通附件和文稿默认可取，离开后重入仅能取新对话，旧下载请求保持关闭', (t) => {
  const { jobs, store, admin, person, team, agents, grant, finish } = setup(t)
  const agent = agents[0].id
  const send = () => {
    const { id } = jobs.start(person, { op: 'send', team, agent, v: 1, text: '虚构材料', files: [original] })
    finish(jobs.read(person, team, id))
    return (kind: ExportKind) => jobs.exportContent(person, { op: 'export', team, id, kind, index: 0 })
  }
  const old = send()
  assert.deepEqual(old('attachment'), original)
  assert.deepEqual(old('artifact'), draft)
  store.execute(admin, { team, op: 'member.remove', id: person })
  assert.throws(() => old('attachment'), denied)
  store.execute(person, {
    team,
    op: 'team.join',
    code: store.execute(admin, { team, op: 'invite', role: 'member' }),
  })
  grant(agent, ['answer', 'attachment', 'artifact'])
  assert.throws(() => old('attachment'), denied)
  assert.throws(() => old('answer'), denied)
  // Retention may already have removed this record by the time the user rejoins.
  assert.throws(
    () => old('artifact'),
    (e) => e instanceof AppError && [403, 404].includes(e.status),
  )
  const current = send()
  assert.deepEqual(current('attachment'), original)
  assert.deepEqual(current('artifact'), draft)
})

test('SEC-01/05 · 旧下载请求实时复核授权和正文，附件只返回本人上传的内容', (t) => {
  const { jobs, store, admin, person, team, agents, api, grant, finish } = setup(t)
  const agent = agents[4].id
  const { id } = jobs.start(person, {
    op: 'send',
    team,
    agent,
    v: 1,
    text: '模拟业务工具',
    files: [original],
  })
  const j = jobs.read(person, team, id)
  finish(j)
  const session = j.session
  const list = (known?: Record<string, string>) =>
    jobs.list(person, { op: 'list', team, session, known }).items
  const read = (kind: ExportKind | 'session', as = person) =>
    jobs.exportContent(as, { op: 'export', team, id, index: 0, kind, session, copy: true })
  const initial = list()[0]
  assert.equal(initial.answer, answer)
  assert.equal(initial.artifacts?.[0].text, '')
  assert.match(initial.answerDenied || '', /授权/)
  assert.match(initial.artifactDenied || '', /授权/)
  assert.equal(initial.attachmentDenied, undefined)
  assert.deepEqual(read('attachment'), original)
  assert.throws(() => read('session'), denied)
  assert.throws(() => read('answer'), denied)
  assert.throws(() => read('artifact'), denied)
  const before = { [id]: itemRevision(initial) }
  assert.deepEqual(list(before), [])
  const view = grant(agent, ['answer'])
  const allowed = list(before)[0]
  assert.equal(allowed.answerDenied, undefined)
  assert.equal((read('answer') as { answer: string }).answer, answer)
  assert.doesNotMatch(JSON.stringify(read('session')), /虚构上传资料甲|虚构文稿内容乙/)
  assert.throws(() => read('artifact'), denied)
  api({ op: 'revoke', id: view.rules[0].id, rev: view.revision, reason: '已完成交接' })
  assert.match(list({ [id]: itemRevision(allowed) })[0].answerDenied || '', /授权/)
  assert.throws(() => read('answer'), denied)
  assert.throws(() => read('session'), denied)
  grant(agent, ['answer', 'attachment', 'artifact'], admin)
  for (const kind of ['attachment', 'answer', 'artifact', 'session'] as const)
    assert.throws(() => read(kind, admin), denied)
  const current = grant(agent, ['answer', 'attachment', 'artifact'])
  assert.deepEqual(read('artifact'), draft)
  api({ op: 'readOnly', rev: current.revision, readOnly: true, reason: '停用检查' })
  assert.throws(() => read('attachment'), denied)
  assert.throws(() => read('artifact'), denied)
  api({ op: 'readOnly', rev: current.revision + 1, readOnly: false, reason: '恢复检查' })
  assert.deepEqual(read('attachment'), original)
  const { team: latest } = store.space(admin, team)
  latest.services[1].allowed = []
  store.write(latest)
  for (const kind of ['attachment', 'answer', 'artifact', 'session'] as const)
    assert.throws(() => read(kind), denied)
  assert.equal(list()[0].withheld, true)
})

test('SEC-01/05 · 数字员工文稿需交付权和文稿授权，管理员无权提取私人事项，旧文稿入口随撤权关闭', (t) => {
  const { jobs, store, admin, person, team, agents, api, grant, finish } = setup(t)
  const agent = agents[0].id
  const call = (x: Action, as = admin) => jobs.staff.handle(as, { team, ...x })
  const { id: staff } = call({
    op: 'profile',
    stamp: store.state(admin, team).staffStamp,
    name: '模拟小采',
    title: '模拟核对',
    department: '采购组',
    duties: '核对模拟输入',
    manager: admin,
    agents: [agent],
    dispatchers: [person],
  }) as { id: string }
  confirmTrialFixture(jobs, admin, team, staff, agent)
  call({ op: 'status', staff, rev: 1, status: 'active' })
  const { id } = call(
    {
      op: 'create',
      staff,
      agent,
      lane: 'personal',
      title: '个人委托',
      text: '模拟材料',
      files: [original],
      nonce: uid(),
      deadline: Date.now() + 3600000,
    },
    person,
  ) as { id: string }
  const c = jobs.staff.caseFile(team, id)
  const j = jobs.staff.job(c, c.job!)
  finish(j)
  const output = () => (call({ op: 'detail', id, staff }, person) as CaseDetail).outputs[0]
  const read = (as = person) => jobs.artifact(as, { op: 'artifact', team, id: j.id, index: 0 })
  assert.equal(output().answer, answer)
  assert.match(output().artifactDenied || '', /授权/)
  assert.equal(output().artifacts?.[0].text, '')
  assert.throws(() => read(), denied)
  grant(agent, ['artifact'], admin)
  assert.throws(() => read(admin), denied)
  grant(agent, ['answer'])
  assert.throws(() => read(), denied)
  const view = grant(agent, ['artifact'])
  assert.equal(output().artifactDenied, undefined)
  assert.deepEqual(read(), draft)
  assert.throws(() => jobs.artifact(person, { op: 'artifact', team, id: j.id, index: 1 }))
  api({
    op: 'revoke',
    rev: view.revision,
    id: view.rules.find((r) => r.person === person)!.id,
    reason: '完成核对',
  })
  assert.throws(() => read(), denied)
  assert.match(output().artifactDenied || '', /授权/)
})
