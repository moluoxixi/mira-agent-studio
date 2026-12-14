import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { Store } from '../server/store.ts'
import { Runtime } from '../server/runtime.ts'
import { Jobs } from '../server/jobs.ts'
import { metrics } from '../server/usage.ts'
import { catalogRows } from '../server/catalog.ts'
import { rpc, card, messageRequest } from '../server/a2a.ts'
import { AgentCard, Task, TaskState } from '@a2a-js/sdk'
import { AppError } from '../server/core.ts'
import { importSkill } from '../shared/skill.ts'
import {
  type Action,
  type AgentConfig,
  type ChatRequest,
  type Role,
  emptyConfig,
  liveOf,
  last,
} from '../shared/types.ts'
import { type Generate } from '../server/models.ts'
import { itemRevision } from '../shared/web.ts'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
async function until<T>(read: () => T, done: (v: T) => boolean) {
  for (let i = 0; i < 200; i++) {
    const v = read()
    if (done(v)) return v
    await wait(5)
  }
  throw new Error('wait timed out')
}
function fixture(t: TestContext, model?: Generate) {
  const db = new Store(':memory:', () => [
    {
      id: 'local',
      name: 'demo',
      provider: 'local',
      ready: true,
      context: 8192,
      inputPrice: 1,
      outputPrice: 2,
    },
  ])
  const user = db.onboard().user,
    teams = db.profile(user).teams
  const team = teams[0].id,
    other = teams[1].id
  const received: Parameters<Generate>[0][] = []
  const rt = new Runtime(
    db,
    model ||
      (async (g) => {
        received.push(g)
        const text = '已处理 ' + g.text.slice(0, 260)
        g.emit(text)
        g.usage?.(8, 5)
        return { text, tokens: 13 }
      }),
  )
  const jobs = new Jobs(rt)
  t.after(async () => {
    await jobs.close()
    db.db.close()
  })
  const state = (as = user, space = team) => db.state(as, space)
  const base = state().team,
    a = base.agents[0]
  const act = (x: Action, as = user, space = team) => db.execute(as, { ...x, team: space }) as string
  const invite = (role: Role) => {
    const id = db.onboard().user
    act({ op: 'team.join', code: act({ op: 'invite', role }) }, id)
    return id
  }
  const chat = (x: Partial<ChatRequest> = {}, as = user) => {
    const events: any[] = []
    return rt
      .run(
        as,
        { team, id: a.id, mode: 'live', text: '你好', rev: 1, ...x },
        new AbortController().signal,
        (e) => events.push(e),
      )
      .then(() => events)
  }
  const create = (cfg: Partial<AgentConfig> = {}, author = user) => {
    return act(
      { op: 'agent.save', config: { ...emptyConfig('local'), name: '测试角色', prompt: '只读整理', ...cfg } },
      author,
    )
  }
  const publish = (id: string, rev = 1, audience = 'team') =>
    act({ op: 'agent.publish', id, rev, note: '', members: [], audience })
  const send = (extra: Record<string, unknown> = {}, who = user) =>
    jobs.start(who, { team, op: 'send', agent: a.id, v: 1, text: '交接内容', ...extra })
  const finish = async (id: string, who = user) => {
    jobs.pump()
    return await until(
      () => jobs.read(who, team, id),
      (j) => !['queued', 'running'].includes(j.status),
    )
  }
  return {
    db,
    rt,
    jobs,
    user,
    teams,
    team,
    other,
    act,
    invite,
    state,
    base,
    a,
    chat,
    create,
    publish,
    received,
    send,
    finish,
  }
}

test('对话与附件仅对本人可见，幂等提交、连续追问、重命名、置顶和删除', async (t) => {
  const { jobs, team, user, invite, send, received, finish, state } = fixture(t)
  const publisher = invite('publisher'),
    reader = invite('member')
  const j = send(
    { text: '私人问题', files: [{ name: '记录.txt', text: '交接附件原文' }], nonce: '同一次发送' },
    reader,
  )
  assert.deepEqual(send({ text: '私人问题', nonce: '同一次发送' }, reader), j)
  assert.throws(() => jobs.read(publisher, team, j.id), denied)
  const result = await finish(j.id, reader)
  assert.equal(result.status, 'done')
  assert.match(received[0].system, /交接附件原文/)
  assert.deepEqual(result.sources, ['记录.txt'])
  assert.doesNotMatch(JSON.stringify(state(user)), /私人问题|交接附件原文/)
  assert.doesNotMatch(
    JSON.stringify(jobs.list(publisher, { team, op: 'list', session: j.session })),
    /私人问题|记录.txt|交接附件原文/,
  )
  assert.throws(() => send({ session: j.session }, publisher), denied)
  assert.throws(() => jobs.update(publisher, { op: 'rename', team, session: j.session, title: 'a' }), denied)
  jobs.update(reader, { op: 'rename', team, session: j.session, title: '我的记录' })
  jobs.update(reader, { op: 'pin', team, session: j.session })
  const next = send({ session: j.session, text: '请再短一点' }, reader)
  await finish(next.id, reader)
  assert.deepEqual(
    received[1].history.map((m) => m.text),
    ['私人问题', result.answer],
  )
  const list = jobs.list(reader, { team, op: 'list', session: j.session })
  assert.equal(list.conversations[0].title, '我的记录')
  assert.equal(list.conversations[0].pinned, true)
  assert.equal(list.items.length, 2)
  jobs.update(reader, { op: 'delete', session: j.session, team })
  assert.equal(jobs.list(reader, { team, op: 'list' }).conversations.length, 0)
  assert.throws(() => jobs.read(reader, team, j.id))
  assert.ok(state().runs.length === 2)
})
test('定时任务到点执行，支持调整、取消和重试，旧版本不能重放', async (t) => {
  const { team, user, send, finish, jobs, a, act } = fixture(t)
  const job = send({ due: Date.now() + 86400000 })
  jobs.pump()
  assert.equal(jobs.read(user, team, job.id).status, 'scheduled')
  assert.throws(() => jobs.update(user, { op: 'delete', team, session: job.session }), /未完成/)
  jobs.update(user, { op: 'reschedule', team, id: job.id, due: Date.now() + 30 })
  await wait(35)
  assert.equal((await finish(job.id)).status, 'done')
  const b = send({ due: Date.now() + 50000 })
  jobs.update(user, { op: 'cancel', team, id: b.id })
  assert.equal(jobs.read(user, team, b.id).status, 'cancelled')
  jobs.update(user, { op: 'retry', team, id: b.id })
  const retry = await finish(b.id)
  assert.equal(retry.status, 'done')
  assert.equal(retry.attempt, 2)
  const old = send()
  act({ op: 'agent.publish', id: a.id, rev: a.rev, note: '新版本', audience: 'team', members: [] })
  assert.equal((await finish(old.id)).status, 'error')
  assert.throws(() => send({ v: 2, session: old.session }), denied)
  assert.throws(() => jobs.update(user, { op: 'retry', team, id: old.id }), /版本/)
})
test('重启恢复中断任务，用户停止正在生成的回答后不被迟到的结果覆盖', async (t) => {
  const { jobs, team, user, send, db } = fixture(t, async (g) => {
    await wait(1000, undefined, { signal: g.signal })
    return { text: '迟到结果', tokens: 1 }
  })
  const a = send()
  jobs.pump()
  assert.equal(jobs.read(user, team, a.id).status, 'running')
  jobs.update(user, { op: 'cancel', team, id: a.id })
  await wait(20)
  assert.equal(jobs.read(user, team, a.id).status, 'cancelled')
  assert.equal(db.runs(team)[0].status, 'cancelled')
  const b = send()
  db.db
    .prepare("UPDATE jobs SET status='running',body=json_set(body,'$.status','running') WHERE id=?")
    .run(b.id)
  jobs.startWorker()
  assert.equal(jobs.read(user, team, b.id).status, 'paused')
  jobs.update(user, { op: 'resume', id: b.id, team })
  jobs.pump()
  await jobs.close()
  assert.equal(jobs.read(user, team, b.id).status, 'paused')
})
test('任务审批不向审批人披露正文，拒绝自批、撤权和借助快速试跑绕开', async (t) => {
  const { team, user, jobs, send, finish, act, invite, chat } = fixture(t)
  const publisher = invite('publisher'),
    member = invite('member')
  act({ op: 'policy.update', approveTasks: true })
  await assert.rejects(chat(), denied)
  const j = send({ text: '未脱敏个人资料', reason: '统计商品数量' })
  assert.equal(jobs.read(user, team, j.id).status, 'approval')
  const approvals = jobs.list(publisher, { op: 'list', team }).approvals
  assert.equal(approvals.length, 1)
  assert.doesNotMatch(JSON.stringify(approvals), /未脱敏个人资料/)
  assert.throws(() => jobs.update(user, { op: 'approve', team, id: j.id }), denied)
  assert.throws(() => jobs.update(member, { op: 'approve', team, id: j.id }), denied)
  jobs.update(publisher, { op: 'reject', team, id: j.id, reason: '请补充说明' })
  assert.equal(jobs.read(user, team, j.id).status, 'rejected')
  jobs.update(user, { op: 'retry', id: j.id, team })
  jobs.update(publisher, { op: 'approve', team, id: j.id })
  assert.equal((await finish(j.id)).status, 'done')
  const b = send({}, member)
  jobs.update(user, { op: 'approve', team, id: b.id })
  act({ op: 'member.remove', id: member })
  jobs.pump()
  assert.throws(() => jobs.read(member, team, b.id), denied)
  assert.equal(jobs.list(user, { op: 'list', team }).approvals.length, 0)
})
test('受控 MCP 需要确认并独立审批，无法通过重试重复执行', async (t) => {
  const { team, act, base, invite, jobs, user, send, finish, chat } = fixture(t)
  const member = invite('member'),
    s = base.services[1],
    a = base.agents[4]
  act({ op: 'service.update', id: s.id, at: s.at, enabled: true, allowed: s.allowed, approval: true })
  const operation = { service: s.id, cap: s.allowed[0], args: { code: 'A01' } }
  await assert.rejects(chat({ id: a.id, operation }, member), denied)
  assert.throws(() => send({ agent: a.id, operation }, member), /确认/)
  const b = send({ agent: a.id, operation, confirmed: true }, member)
  assert.equal(jobs.read(member, team, b.id).status, 'approval')
  const review = jobs.inspect(user, { op: 'inspect', team, id: b.id })
  assert.deepEqual(review.arguments, { code: 'A01' })
  assert.throws(() => jobs.inspect(member, { op: 'inspect', team, id: b.id }), denied)
  assert.throws(() => jobs.update(user, { op: 'approve', team, id: b.id, proof: 'stale' }), /确认本次操作/)
  jobs.update(user, { op: 'approve', id: b.id, team, proof: review.proof })
  assert.equal((await finish(b.id, member)).status, 'done')
  const c = send({ agent: a.id, operation, confirmed: true }, member)
  jobs.update(member, { op: 'cancel', id: c.id, team })
  assert.throws(() => jobs.update(member, { op: 'retry', id: c.id, team }), /防止重复操作/)
})

test('知识库按团队检索，更新和恢复保留版本、撤销旧会话、删除清除索引', async (t) => {
  const { db, user, team, other, invite, act, state, create, publish, chat, received } = fixture(t)
  const member = invite('member'),
    editor = invite('editor')
  const id = act({ op: 'kb.create', scope: 'team', name: '内部制度' })
  const doc = act({
    op: 'kb.save',
    id,
    name: '门店手册',
    content: '交接记录必须注明复核人，生鲜冷藏柜检查标准以第十条为准。',
  })
  act({ op: 'kb.save', id, name: '价格表', content: '补货牛奶编码 ABC123，陈列区位 A11。' })
  const info = () => db.space(user, team)
  const service = info().team.services.find((s) => s.id === id)!
  const search = (q: string) => db.knowledge.search(info().team, id, q, [user])
  assert.match(search('交接记录要求')[0].text, /复核人/)
  assert.match(search('ABC123')[0].text, /A11/)
  assert.equal(search('安全帽要求').length, 0)
  assert.throws(() => db.knowledge.search(db.space(user, other).team, id, '牛奶'), /知识库不存在/)
  assert.throws(() => act({ op: 'kb.save', id, name: '新内容', content: 'xx' }, editor), denied)
  assert.throws(
    () => db.knowledge.read(info().team, db.space(member, team).me, { op: 'read', id, doc }),
    denied,
  )
  const agent = create({ services: [{ id, caps: service.allowed }] })
  publish(agent)
  const first = await chat({ id: agent, text: '交接记录要求' }, member)
  assert.equal(first.at(-1).type, 'done')
  assert.match(received[0].system, /复核人/)
  assert.match(received[0].system, /门店手册 v1/)
  assert.doesNotMatch(received[0].system, /ABC123/)
  assert.doesNotMatch(JSON.stringify(state(member).team), /门店手册|必须注明复核人|ABC123/)
  act({ op: 'kb.save', id, doc, v: 1, name: '门店手册', content: '交接记录需签字。' })
  await assert.rejects(chat({ id: agent, text: '交接记录要求', thread: first.at(-1).thread }, member), denied)
  assert.match(search('交接记录要求')[0].name, /v2/)
  const v1 = db.knowledge.read(info().team, info().me, { op: 'read', id, doc, v: 1 })
  assert.equal(v1.versions.length, 2)
  assert.match(v1.content, /复核人/)
  act({ op: 'kb.remove', id, doc, v: 2 })
  assert.equal(search('交接记录要求').length, 0)
  assert.throws(() => db.knowledge.read(info().team, info().me, { op: 'read', id, doc }))
})
test('角色提示词和附录支持版本固定、个人隔离和文本格式校验', async (t) => {
  const { act, state, invite, chat, create, publish, received } = fixture(t)
  const editor = invite('editor')
  const p = act({ op: 'prompt.save', name: '私人', body: '自己可见' })
  assert.doesNotMatch(JSON.stringify(state(editor)), /自己可见/)
  assert.throws(() => act({ op: 'prompt.delete', id: p, v: 1 }, editor), denied)
  act({ op: 'prompt.save', name: '共享', body: '团队可见', scope: 'team', id: p, v: 1 })
  assert.equal(state(editor).team.prompts![0].versions.length, 2)
  const file = '---\nname: test-skill\ndescription: |\n  第一行\n  第二行\n---\n示例步骤'
  assert.equal(importSkill(file).description, '第一行\n第二行')
  assert.throws(() => importSkill('---\nname: test\ndescription: !custom demo\n---\nbody'))
  const x = {
    op: 'skill.save',
    name: '范例',
    slug: 'demo',
    scope: 'team',
    content: '请参照附录',
    description: '步骤',
  }
  assert.throws(() => act({ ...x, files: [{ name: 'scripts/example.js', text: '内容' }] }), /文本资料/)
  const id = act({ ...x, files: [{ name: 'references/example.md', text: '保留原文用词' }] })
  act({ ...x, id, v: 1, files: [] })
  const a = create({ skills: [{ id, v: 1 }] })
  publish(a)
  await chat({ id: a })
  assert.match(received[0].system, /保留原文用词/)
})

test('发布审核锁定范围和草稿，双人上线、改动失效和撤回按版本执行', async (t) => {
  const { state, user, invite, create, act, publish } = fixture(t)
  const editor = invite('editor'),
    publisher = invite('publisher')
  const id = create({}, editor)
  const apply = {
    op: 'agent.review',
    reviewer: publisher,
    id,
    rev: 1,
    note: '新角色',
    audience: 'selected',
    members: [user],
  }
  act({ op: 'policy.update', review: true })
  assert.throws(() => publish(id), denied)
  const request = act(apply, editor)
  assert.throws(() => act(apply, editor), /待审核/)
  assert.throws(() => act({ op: 'review.decide', id: request, status: 'approved' }, editor), denied)
  act({ op: 'review.decide', id: request, status: 'approved', audience: 'team' }, publisher)
  const a = state().team.agents.find((a) => a.id === id)!
  assert.equal(liveOf(a)?.audience, 'selected')
  assert.deepEqual(liveOf(a)?.members, [user])
  const next = act({ ...apply, reviewer: user, rev: a.rev }, publisher)
  assert.throws(() => act({ op: 'review.decide', id: next, status: 'approved' }, publisher), denied)
  act({ op: 'agent.save', id, rev: a.rev, config: { ...a.draft, name: '新稿' } }, editor)
  assert.equal(state().team.reviews![0].status, 'expired')
  const withdraw = act({ ...apply, rev: a.rev + 1 }, editor)
  act({ op: 'review.decide', id: withdraw, status: 'withdrawn' }, editor)
  const rollback = act({ ...apply, rev: a.rev + 1 }, editor)
  act({ op: 'review.decide', id: rollback, status: 'rejected', reason: '调整角色' }, publisher)
  assert.equal(state().team.reviews![0].reason, '调整角色')
  assert.equal(state().team.agents.find((a) => a.id === id)?.live, 1)
})
test('启用试跑门槛后线上调用和失效试跑均不构成证据', async (t) => {
  const { create, publish, act, chat } = fixture(t)
  const id = create()
  act({ op: 'policy.update', tests: true })
  assert.throws(() => publish(id), /成功试跑/)
  await chat({ id, mode: 'draft' })
  publish(id)
  act({ op: 'agent.save', id, rev: 1, config: { ...emptyConfig('local'), name: '新', prompt: '新提示' } })
  await chat({ id })
  assert.throws(() => publish(id, 2), /成功试跑/)
  await chat({ id, mode: 'draft', rev: 2 })
  publish(id, 2)
})
test('团队 Skill 收窄为专属后，历史共享正文及附件不再可见或可安装', (t) => {
  const { db, user, team, other, a, act, invite } = fixture(t)
  const publisher = invite('publisher')
  const draft = {
    op: 'skill.save',
    scope: 'team',
    name: '采购检查',
    slug: 'check-purchase',
    description: '采购核验',
    content: '本地样例',
    files: [{ name: 'references/test.txt', text: '旧版附件' }],
  }
  const source = act(draft)
  const submit = { op: 'catalog.submit', kind: 'skill', source, version: 1, audience: 'public' }
  const id = act(submit)
  act({ op: 'catalog.decide', id, status: 'approved' }, publisher)
  const listed = (space: string, who = user) => {
    const { team: current, me } = db.space(who, space)
    return catalogRows(db, current, me).some((item) => item.id === id)
  }
  assert.ok(listed(other))
  act({ ...draft, id: source, v: 1, scope: 'restricted', agentIds: [a.id], confirmAccess: true })
  assert.ok(!listed(other) && !listed(team) && !listed(team, publisher))
  assert.throws(() => act({ op: 'catalog.install', id }, user, other), denied)
  assert.throws(() => act({ ...submit, version: 2 }), /共享/)
  act({ ...draft, id: source, v: 2, confirmAccess: true })
  assert.ok(!listed(other))
  assert.throws(() => act({ op: 'catalog.install', id }, user, other), denied)
  assert.ok(act({ ...submit, version: 3 }))
})
test('共享贡献仅审批后可见，按指定团队安装无凭据的独立副本', (t) => {
  const { db, user, team, other, act, invite, base, state } = fixture(t)
  const unrelated = act({ op: 'team.create', name: '其他团队' })
  const editor = invite('editor'),
    publisher = invite('publisher'),
    member = invite('member')
  const list = (space = other) => {
    const { team: t, me } = db.space(user, space)
    return catalogRows(db, t, me)
  }
  const skill = base.skills[0]
  const request = act(
    {
      op: 'catalog.submit',
      kind: 'skill',
      source: skill.id,
      version: 1,
      audience: 'selected',
      targets: [other],
      note: '内部审核说明',
    },
    editor,
  )
  assert.equal(list().length, 0)
  assert.throws(() => act({ op: 'catalog.decide', id: request, status: 'approved' }, member), denied)
  act({ op: 'catalog.decide', id: request, status: 'approved' }, publisher)
  assert.equal(list().length, 1)
  assert.equal(list(unrelated).length, 0)
  assert.doesNotMatch(JSON.stringify(list()), /内部审核说明/)
  assert.throws(() => act({ op: 'catalog.install', id: request }, user, unrelated), denied)
  const local = act({ op: 'catalog.install', id: request, scope: 'team' }, user, other)
  const copy = state(user, other).team.skills.find((s) => s.id === local)!
  assert.notEqual(copy.id, skill.id)
  assert.equal(last(copy.versions).content, last(skill.versions).content)
  const a = base.agents[1]
  const template = act(
    { op: 'catalog.submit', kind: 'agent', source: a.id, version: a.live, audience: 'public' },
    user,
    team,
  )
  act({ op: 'catalog.decide', id: template, status: 'approved' }, publisher)
  const newId = act({ op: 'catalog.install', id: template }, user, other)
  const draft = state(user, other).team.agents.find((a) => a.id === newId)!
  assert.equal(draft.live, null)
  assert.equal(draft.draft.prompt, liveOf(a)?.config.prompt)
  assert.deepEqual(draft.draft.services, [])
  assert.deepEqual(draft.draft.skills, [])
  act({ op: 'catalog.decide', id: request, status: 'removed' }, publisher)
  assert.equal(list().length, 1)
  assert.equal(state(user, other).team.skills[0].id, local)
})
test('A2A 委派继承发起者权限，关联独立运行记录，限制传递的上下文与循环依赖', async (t) => {
  const { team, user, db, invite, create, publish, act, send, finish, state, received } = fixture(t)
  const reader = invite('member')
  const child = create({ name: '专员' })
  publish(child)
  const link = { id: child, v: 1, brief: '分工核实' }
  const parent = create({ name: '汇总', links: [link] })
  publish(parent)
  const item = send(
    { agent: parent, text: '本轮问题', files: [{ name: '事项.md', text: '仅给主助手的资料' }] },
    reader,
  )
  const answer = await finish(item.id, reader)
  assert.equal(answer.status, 'done')
  assert.equal(received.length, 2)
  assert.match(received[0].text, /分工核实/)
  assert.doesNotMatch(received[0].system, /仅给主助手/)
  assert.match(received[1].system, /仅给主助手/)
  assert.match(received[1].system, /协作 · 专员/)
  const runs = state().runs
  assert.equal(state(reader).runs.filter((r) => r.job === item.id).length, 2, '提交人可以查看自己的协作链')
  assert.equal(runs.length, 2)
  assert.ok(runs.every((r) => r.user === reader && r.trace === answer.runId && r.job === item.id))
  assert.equal(runs.find((r) => r.agentId === child)?.parent, answer.runId)
  const { team: t1, me } = db.space(user, team)
  const agent = t1.agents.find((a) => a.id === parent)!
  assert.throws(
    () =>
      act({
        op: 'agent.save',
        id: parent,
        rev: agent.rev,
        config: { ...agent.draft, links: [{ ...link, id: parent }] },
      }),
    /循环/,
  )
  assert.equal(AgentCard.fromJSON(card(t1, me, parent, 'http://localhost')).version, '1.0.0')
  publish(child, 1, 'private')
  assert.throws(() => send({ agent: parent }, reader), denied)
  assert.throws(() => send({ agent: parent }, user), /版本/)
})
test('A2A 1.0 协议的发送、去重、读取、列表与取消遵守调用身份', async (t) => {
  const { db, team, user, invite, jobs, a, finish } = fixture(t)
  const reader = invite('member')
  const call = async (method: string, params: unknown, who = user) => {
    const { team: space, me } = db.space(who, team)
    return (await rpc(
      jobs,
      space,
      me,
      a.id,
      { jsonrpc: '2.0', method, id: '1', params },
      AbortSignal.timeout(1000),
    )) as any
  }
  const request = messageRequest('会话消息', undefined, true)
  const j = await call('SendMessage', request)
  const id = j.result.task.id
  assert.equal((await call('SendMessage', request)).result.task.id, id)
  assert.equal((await call('GetTask', { id }, reader)).error.code, -32001)
  assert.equal((await call('ListTasks', {})).result.tasks.length, 1)
  await finish(id)
  const completed = Task.fromJSON((await call('GetTask', { id })).result)
  assert.equal(completed.status?.state, TaskState.TASK_STATE_COMPLETED)
  assert.match(JSON.stringify(completed.artifacts), /已处理/)
  const b = await call('SendMessage', messageRequest('下一条', completed.contextId, true))
  const stopped = await call('CancelTask', { id: b.result.task.id })
  assert.equal(Task.fromJSON(stopped.result).status?.state, TaskState.TASK_STATE_CANCELED)
  assert.equal((await call('Unsupported', {})).error.code, -32601)
})

test('团队、成员、模型和 Agent 限制及统计按范围生效', async (t) => {
  const { db, team, user, invite, act, chat, a, base } = fixture(t)
  const reader = invite('member')
  const limits = { op: 'quota.save', calls: 0, tokens: 0, cost: 0, rpm: 0, concurrent: 0 }
  act({ ...limits, scope: 'member', id: reader, calls: 1 })
  act({ ...limits, scope: 'agent', id: a.id, rpm: 2 })
  await chat({}, reader)
  await assert.rejects(chat({}, reader), /成员今日/)
  await chat()
  await assert.rejects(chat(), /请求过快/)
  act({ ...limits, scope: 'model', id: 'local', tokens: 8192 })
  await assert.rejects(chat({ id: base.agents[1].id }), /Token/)
  act({ op: 'quota.remove', scope: 'model', id: 'local' })
  act({ ...limits, scope: 'team', cost: 0.001 })
  await assert.rejects(chat({ id: base.agents[1].id }), /费用/)
  const report = (as: string) => {
    const { team: space, me } = db.space(as, team)
    return metrics(db, space, me, { op: 'stats', days: 7 })
  }
  assert.equal(report(user).totals.calls, 2)
  assert.equal(report(user).totals.tokens, 26)
  assert.equal(report(user).totals.cost, 0.000036)
  assert.equal(report(user).days.length, 7)
  assert.equal(report(reader).totals.calls, 1)
  assert.equal(report(reader).quotas.length, 1)
  assert.throws(() => act({ ...limits, scope: 'team', tokens: 10000 }, reader), denied)
})

test('平台账号给独立团队设置上限和连接，不能读取团队配置及会话', async (t) => {
  const { db, user, invite, chat, team, state } = fixture(t)
  const owner = invite('member')
  const independent = db.profile(owner).teams.find((t) => t.role === 'owner')!.id
  const platform = (op: string, x: any = {}, actor = user) =>
    db.platform(actor, { op, team: independent, ...x }) as any
  assert.throws(() => platform('list', {}, owner), denied)
  assert.throws(() => platform('connector.save', {}, owner), denied)
  assert.throws(() => db.state(user, independent), denied)
  const list = platform('list')
  assert.ok(list.teams.some((s: any) => s.id === independent))
  assert.doesNotMatch(JSON.stringify(list), /复核人|prompt|questions|token|access|memberships/)
  const extra = platform('connector.save', {
    name: '对话模型',
    kind: 'chat',
    url: 'https://models.example.test/v1',
    model: 'tiny',
    key: 'fake-key',
  })
  const granted = db.state(owner, independent)
  assert.ok(granted.providers.some((m) => m.id === extra.result))
  assert.ok(!granted.team.models.includes(extra.result))
  assert.doesNotMatch(JSON.stringify([granted, platform('connections')]), /fake-key/)
  assert.throws(
    () => db.execute(owner, { team: independent, op: 'connector.remove', id: extra.result }),
    denied,
  )
  assert.doesNotThrow(() => platform('ceiling', { team, ceiling: 1, previous: 0 }))
  assert.throws(() => platform('ceiling', { team, ceiling: 2, previous: 0 }), /上限已变化/)
  db.execute(user, { team, op: 'team.update', budget: 8000, name: state().team.name })
  await chat()
  await assert.rejects(chat(), /平台分配.*上限/)
  platform('ceiling', { team, ceiling: 0, previous: 1 })
  await chat()
  assert.equal(state().today, 2)
})

test('同一账号离开再加入不会自动恢复指定成员授权，管理员移交会撤销待用邀请', async (t) => {
  const { user, invite, chat, team, state, act, a, db } = fixture(t)
  const reader = invite('member'),
    publisher = invite('publisher')
  act({
    op: 'agent.publish',
    id: a.id,
    rev: a.rev,
    audience: 'selected',
    members: [reader],
    note: '限制名单',
  })
  await chat({ rev: 2 }, reader)
  act({ op: 'member.remove', id: reader })
  act({ op: 'team.join', code: act({ op: 'invite', role: 'member' }) }, reader)
  await assert.rejects(chat({ rev: 2 }, reader), denied)
  assert.ok(!state(reader).team.agents.some((x) => x.id === a.id))
  const invitation = act({ op: 'invite', role: 'member' })
  assert.throws(() => act({ op: 'team.transfer', id: reader }), /发布人/)
  act({ op: 'team.transfer', id: publisher })
  assert.equal(db.space(publisher, team).me.role, 'owner')
  assert.equal(db.space(user, team).me.role, 'publisher')
  assert.throws(() => act({ op: 'invite', role: 'member' }), denied)
  assert.throws(() => act({ op: 'team.join', code: invitation }, db.onboard().user), denied)
})

test('申请审批和定时任务绑定当前权限，更改时间需要重新审核', async (t) => {
  const { team, user, send, jobs, act, invite, a } = fixture(t)
  const reviewer = invite('publisher')
  act({ op: 'policy.update', approveTasks: true })
  const j = send({ due: Date.now() + 100000 })
  const decision = { op: 'approve', team, id: j.id }
  jobs.update(reviewer, decision)
  jobs.update(user, { op: 'reschedule', team, id: j.id, due: Date.now() + 200000 })
  const pending = jobs.read(user, team, j.id)
  assert.equal(pending.status, 'approval')
  assert.equal(pending.approvedBy, undefined)
  act({ op: 'agent.offline', id: a.id, rev: a.rev })
  jobs.pump()
  assert.equal(jobs.list(reviewer, { team, op: 'list' }).approvals.length, 0)
  assert.throws(
    () => jobs.update(user, { op: 'reschedule', team, id: j.id, due: Date.now() + 300000 }),
    denied,
  )
})

test('长时间无输出时撤权也会停止运行中的模型请求', async (t) => {
  let interrupted = false
  const { invite, act, send, jobs, db, team } = fixture(t, async (g) => {
    g.signal.addEventListener('abort', () => {
      interrupted = true
    })
    await wait(5000, undefined, { signal: g.signal })
    return { text: '不应产生回答', tokens: 1 }
  })
  const who = invite('member')
  send({}, who)
  jobs.pump()
  await wait(15)
  act({ op: 'member.remove', id: who })
  await until(
    () => interrupted,
    (v) => v,
  )
  await until(
    () => db.runs(team)[0],
    (r) => r.status !== 'running',
  )
  assert.equal(db.runs(team)[0].status, 'error')
})

test('MCP 操作输入在审批前按服务的 JSON Schema 校验', (t) => {
  const { base, send } = fixture(t)
  const s = base.services[1]
  const submit = (args: unknown) =>
    send({ agent: base.agents[4].id, operation: { service: s.id, cap: s.allowed[0], args }, confirmed: true })
  assert.throws(() => submit({ code: 'A01', extra: '无关数据' }), /定义不匹配/)
  assert.throws(() => submit({ code: 1 }), /定义不匹配/)
  assert.throws(() => submit({}), /定义不匹配/)
  assert.ok(submit({ code: 'A02' }).id)
})

test('搜索历史可以命中回答，只返回当前账号有权查看的私有记录', async (t) => {
  const { team, jobs, invite, user, send, finish } = fixture(t)
  const second = invite('publisher')
  const j = send({ text: '晚班交接' })
  await finish(j.id)
  const find = (as: string) => jobs.list(as, { op: 'list', team, search: '已处理' }).conversations
  assert.match(find(user)[0].match!, /已处理 晚班交接/)
  assert.ok(!find(second).length)
})

test('运行和审计能跨页查找，超过 300 次后旧试跑仍可用于发布与评价', async (t) => {
  const { records } = await import('../server/records.ts')
  const { team, db, user, invite, act, chat, state, create, publish } = fixture(t)
  const reader = invite('member')
  const id = create()
  await chat({ id, mode: 'draft', rev: 1 })
  const seed = db.runs(team)[0]
  db.atomic(() => {
    for (let i = 1; i <= 360; i++) {
      db.saveRun(team, {
        ...seed,
        id: 'repeat-' + i,
        at: seed.at + i,
        v: 1,
        agent: '分页样本',
        trace: '测试记录',
        user: i % 2 ? reader : user,
      })
      db.audit(team, { at: seed.at + i, by: '维护人', action: '修改配置', target: '样本', detail: String(i) })
    }
  })
  const list = (who: string, x: any) => records(db, who, { op: 'runs', team, ...x })
  const page = list(user, { size: 200 })
  assert.equal(page.total, 361)
  const page2 = list(user, { size: 200, anchor: page.anchor, offset: 200 })
  assert.equal(page2.items.length, 161)
  assert.equal(list(reader, { q: '分页样本' }).total, 180)
  assert.equal(list(user, { q: '测试记录' }).total, 360)
  assert.doesNotMatch(JSON.stringify(page2.items), /checkStamp|"hash"/)
  assert.equal(list(user, { op: 'changes', q: '修改配置' }).total, 360)
  assert.throws(() => list(reader, { op: 'changes' }), denied)
  assert.ok(state().runs.some((r) => r.id === seed.id && r.currentDraft))
  act({ op: 'rating', id: seed.id, rating: 'good' })
  act({ op: 'policy.update', tests: true })
  publish(id)
  assert.equal(liveOf(state().team.agents.find((a) => a.id === id)!)?.runId, seed.id)
})

test('长附件按本轮问题匹配，保留表头和实际节选，原文不进入团队知识库', async (t) => {
  const { db, send, received, finish, team, state } = fixture(t)
  const items = Array.from({ length: 2000 }, (_, i) =>
    i === 416 ? 'B8395\t杏仁饼\t37' : 'A' + i + '\t测试行\t18',
  )
  const sheet = '【工作表 · 商品】\n商品编码\t名称\t库存\n' + items.join('\n')
  const j = send({ text: '商品B8395的库存是多少？', files: [{ name: '库存.xlsx', text: sheet }] })
  const item = await finish(j.id)
  assert.equal(item.status, 'done')
  assert.match(received[0].system, /杏仁饼/)
  assert.match(received[0].system, /商品编码/)
  assert.doesNotMatch(received[0].system, /A1999/)
  assert.match(item.evidence?.[0].text || '', /B8395\t杏仁饼\t37/)
  assert.equal(item.files[0].text, sheet)
  assert.doesNotMatch(JSON.stringify(state()), /杏仁饼/)
  assert.equal(db.db.prepare('select count(*) as n from passages where team=?').get(team)?.n, 0)
  const long = '首段\n' + '普通段落。'.repeat(1200) + '中段' + '普通段落。'.repeat(1200) + '末段'
  const j2 = send({ text: '总结内容', files: [{ name: '长说明.txt', text: long }] })
  const summary = await finish(j2.id)
  assert.match(received[1].system, /首段.*中段.*末段/)
  assert.ok(summary.evidence?.[0].text && summary.evidence[0].text.length <= 3600)
})
test('中文和货号相邻时知识检索仍能定位货号', (t) => {
  const { act, db, state, user } = fixture(t)
  const id = act({ op: 'kb.create', name: '库位' })
  act({ op: 'kb.save', id, name: '商品位置', content: '商品G6172位于华南库。' })
  assert.match(db.knowledge.search(state().team, id, '查G6172在哪里', [user])[0].text, /华南库/)
})

test('草稿内协作可满足上线测试，浏览器不能伪造协作试跑来执行需审批的任务', async (t) => {
  const { act, create, publish, chat, invite, state, send, jobs, team, user } = fixture(t)
  const editor = invite('editor')
  const child = create({ name: '资料员' })
  publish(child)
  const parent = create({ links: [{ id: child, v: 1, brief: '只读检查' }] })
  invite('publisher')
  act({ op: 'policy.update', approveTasks: true, tests: true })
  const result = await chat({ id: parent, mode: 'draft' }, editor)
  assert.equal(result.at(-1)?.type, 'done')
  assert.ok(state().runs.some((r) => r.agentId === child && r.steps?.[0].label === '草稿协作试跑'))
  publish(parent)
  await assert.rejects(
    chat({ id: child, mode: 'live', draftTrial: true, parent: 'fake' } as Partial<ChatRequest>, editor),
    denied,
  )
  await assert.rejects(chat({ id: parent, mode: 'live' }, editor), denied)
  const work = send({ agent: parent })
  assert.equal(jobs.read(user, team, work.id).status, 'approval')
})

test('工作台轮询只回传改变的消息，评价、删除和撤权同步生效', async (t) => {
  const { invite, send, finish, jobs, team, act, state, db } = fixture(t)
  const user = invite('member')
  const stamp = state(user).stamp
  assert.equal(db.sync(user, team, stamp).changed, false)
  const first = send({ files: [{ name: '大文件.txt', text: '文档'.repeat(2000) }] }, user)
  const item = await finish(first.id, user)
  const query = { op: 'list', team, session: first.session, known: { [item.id]: itemRevision(item) } }
  const current = jobs.list(user, query)
  assert.deepEqual(current.order, [first.id])
  assert.deepEqual(current.items, [])
  assert.doesNotMatch(JSON.stringify(current), /大文件|文档/)
  act({ op: 'rating', id: item.runId, rating: 'good' }, user)
  const rated = jobs.list(user, query).items[0]
  assert.equal(rated.rating, 'good')
  const next = send({ text: '继续', session: first.session, approval: true }, user)
  assert.equal(db.sync(user, team, stamp).changed, true)
  const update = jobs.list(user, { ...query, known: { [item.id]: itemRevision(rated) } })
  assert.deepEqual(update.order, [first.id, next.id])
  assert.equal(update.items.length, 1)
  jobs.update(user, { op: 'cancel', team, id: next.id })
  jobs.update(user, { op: 'delete', team, session: first.session })
  assert.deepEqual(jobs.list(user, query).order, [])
  act({ op: 'member.remove', id: user })
  assert.throws(() => db.sync(user, team, stamp), denied)
  assert.throws(() => jobs.list(user, query), denied)
})

test('定时、审批、重试和新任务共用账号的同时待办上限，重复提交不重复占用', (t) => {
  const { team, user, jobs, send, invite } = fixture(t)
  assert.throws(() => send({ approval: true }), /审批资格|审批人/)
  invite('publisher')
  const old = send()
  jobs.update(user, { op: 'cancel', team, id: old.id })
  const reserved = send({ nonce: 'retry-request', approval: true })
  const remaining = Array.from({ length: 49 }, () => send({ due: Date.now() + 60000 }))
  assert.deepEqual(send({ nonce: 'retry-request', approval: true }), reserved)
  assert.throws(() => send(), /50 项/)
  assert.throws(() => jobs.update(user, { op: 'retry', team, id: old.id }), /50 项/)
  jobs.update(user, { op: 'cancel', team, id: remaining[0].id })
  jobs.update(user, { op: 'retry', team, id: old.id })
  assert.equal(jobs.read(user, team, old.id).attempt, 2)
})

test('A2A 断线后可以重新订阅，提交人的其他客户端不能读写该对话，结束后可单独取结果', async (t) => {
  const { db, team, user, jobs, a, finish } = fixture(t)
  const { team: space, me } = db.space(user, team)
  let active = true
  const frames: any[] = []
  const send = async (method: string, params: unknown, caller?: string, stream = frames) => {
    return (await rpc(
      jobs,
      space,
      me,
      a.id,
      { jsonrpc: '2.0', id: 4, method, params },
      AbortSignal.timeout(5000),
      undefined,
      {
        caller,
        valid: () => {
          if (!active) throw new AppError('已失效', 403)
        },
        send: async (f) => {
          stream.push((f as any).result)
        },
      },
    )) as any
  }
  const request = messageRequest('请核实编号', undefined, true)
  const first = (await send('SendMessage', request, 'alpha')).result.task
  const key = { id: first.id }
  const other = (await send('SendMessage', request, 'beta')).result.task
  assert.notEqual(first.id, other.id)
  for (const caller of ['beta', undefined]) {
    for (const method of ['GetTask', 'CancelTask', 'SubscribeToTask'])
      assert.equal((await send(method, key, caller)).error.code, -32001)
    assert.ok(!(await send('ListTasks', {}, caller)).result.tasks.some((r: any) => r.id === first.id))
    assert.equal(
      (await send('SendMessage', messageRequest('继续', first.contextId, true), caller)).error.code,
      -32001,
    )
  }
  const cancelled = await send('CancelTask', { id: other.id }, 'beta')
  assert.equal(cancelled.result.status.state, 'TASK_STATE_CANCELED')
  assert.equal((await send('CancelTask', { id: other.id }, 'beta')).error.code, -32002)
  const reading = send('SubscribeToTask', key, 'alpha')
  await wait(25)
  await finish(first.id)
  await reading
  assert.equal(frames[0].task.id, first.id)
  assert.equal(frames.at(-1).statusUpdate.status.state, 'TASK_STATE_COMPLETED')
  const chunks = frames.filter((f) => f.artifactUpdate)
  assert.ok(chunks.at(-1).artifactUpdate.lastChunk)
  assert.ok(JSON.stringify(chunks).includes('请核实编号'))
  assert.equal((await send('SubscribeToTask', key, 'alpha')).error.code, -32004)
  assert.ok((await send('GetTask', key, 'alpha')).result.artifacts[0])
  const expiry = (await send('SendMessage', messageRequest('不可再执行', undefined, true), 'alpha')).result
    .task
  active = false
  jobs.pump()
  assert.equal(jobs.read(user, team, expiry.id).status, 'error')
  assert.equal(db.runs(team).length, 1)
})
test('A2A 流式请求在授权撤销后中止转发并停止执行', async (t) => {
  let authorized = true
  const { db, team, user, jobs, a } = fixture(t, async (g) => {
    authorized = false
    await wait(3000, undefined, { signal: g.signal })
    return { text: '不应发送的回答', tokens: 15 }
  })
  const { team: space, me } = db.space(user, team)
  const frames: any[] = []
  const request = rpc(
    jobs,
    space,
    me,
    a.id,
    { jsonrpc: '2.0', id: 1, method: 'SendStreamingMessage', params: messageRequest('准备检查') },
    AbortSignal.timeout(5000),
    undefined,
    {
      caller: 'alpha',
      valid: () => {
        if (!authorized) throw new AppError('授权失效', 403)
      },
      send: async (msg) => {
        frames.push(msg)
      },
    },
  )
  await wait(10)
  jobs.pump()
  const end = (await request) as any
  assert.equal(end.error.code, -32001)
  const id = frames[0].result.task.id
  const result = await until(
    () => jobs.read(user, team, id),
    (item) => item.status === 'error',
  )
  assert.match(result.error!, /授权失效/)
  assert.ok(!JSON.stringify(frames).includes('不应发送的回答'))
})

test('逐库授权与文档过滤同时约束检索、原文、代理、旧引用、历史搜索和轮询缓存', async (t) => {
  const { user, db, invite, state, act, team, jobs, send, finish, create, publish, received } = fixture(
    t,
    async (g) => {
      assert.match(g.system, /原文红杉/)
      assert.doesNotMatch(g.system, /蓝鲸/)
      return { text: '合同原文红杉', tokens: 4 }
    },
  )
  const member = invite('member'),
    other = invite('editor')
  const id = act({ op: 'kb.create', name: '采购合同' })
  const doc = act({ op: 'kb.save', id, name: '允许的合同', content: '价格核对 原文红杉' })
  const secret = act({ op: 'kb.save', id, name: '另一份合同', content: '价格核对 蓝鲸' })
  const info = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const restrict = (level: string, docs = [doc]) =>
    act({
      op: 'kb.policy',
      id,
      at: info().at,
      revision: info().policy?.revision || 0,
      scope: 'selected',
      grants: [
        { id: user, level: 'read' },
        { id: member, level, docs },
      ],
    })
  restrict('read')
  assert.equal(
    state(other).team.services.some((s) => s.id === id),
    false,
  )
  assert.deepEqual(
    state(member)
      .team.services.find((s) => s.id === id)
      ?.documents?.map((s) => s.id),
    [doc],
  )
  const { team: raw, me } = db.space(member, team)
  assert.throws(() => db.knowledge.read(raw, me, { op: 'read', id, doc: secret }), denied)
  assert.throws(() => db.knowledge.search(raw, id, '价格核对'), denied)
  assert.match(db.knowledge.read(raw, me, { op: 'read', id, doc }).content, /红杉/)
  const a = create({ services: [{ id, caps: info().allowed }] })
  publish(a)
  const j = send({ text: '价格核对', agent: a }, member)
  const first = await finish(j.id, member)
  assert.equal(first.status, 'done', first.error)
  assert.equal(first.evidence?.[0]?.origin?.doc, doc)
  const before = jobs.list(member, { op: 'list', session: j.session, team })
  assert.match(JSON.stringify(before), /红杉/)
  assert.doesNotMatch(JSON.stringify(before), /蓝鲸/)
  const known = { [first.id]: itemRevision(before.items[0]) }
  restrict('search', [secret])
  assert.throws(
    () => db.knowledge.read(db.space(member, team).team, me, { op: 'read', id, doc: secret }),
    denied,
  )
  assert.throws(() => jobs.read(member, team, j.id), denied)
  const after = jobs.list(member, { op: 'list', session: j.session, team, known, search: '红杉' })
  assert.equal(after.items[0].withheld, true)
  assert.equal(after.jobs.find((item) => item.id === j.id)?.withheld, true)
  assert.doesNotMatch(JSON.stringify(after), /红杉/)
  assert.equal(after.conversations.find((c) => c.id === j.session)?.match, undefined)
  assert.throws(() => send({ agent: a, session: j.session }, member), denied)
  restrict('discover')
  assert.throws(() => send({ agent: a }, member), denied)
  assert.throws(() => act({ op: 'kb.policy', id }, member), denied)
  assert.equal(received.length, 0)
})

test('新库仅创建人可访问，绑定 Agent 不扩权，移除成员后原文档授权作废', async (t) => {
  const { act, invite, user, db, team, state, create, publish, chat, send, finish, jobs } = fixture(t)
  const person = invite('editor')
  const id = act({ op: 'kb.create', name: '限定资料' })
  const doc = act({ op: 'kb.save', id, name: '制度', content: '交接核对编号是 XF870。' })
  const raw = () => db.space(user, team).team
  const kb = () => raw().services.find((s) => s.id === id)!
  const agent = create({ services: [{ id, caps: kb().allowed }] })
  publish(agent)
  assert.equal(kb().policy?.scope, 'selected')
  assert.ok(!state(person).team.services.some((s) => s.id === id))
  assert.throws(() => db.knowledge.search(raw(), id, '核对编号', [person]), denied)
  assert.throws(() => send({ agent }, person), denied)
  await assert.rejects(chat({ id: agent }, person), denied)
  const parent = create({ links: [{ id: agent, v: 1, brief: '核对' }] })
  assert.throws(() => publish(parent), /上级 Agent 未授权/)
  act({
    op: 'kb.policy',
    id,
    at: kb().at,
    revision: 0,
    scope: 'selected',
    grants: [
      { id: user, level: 'read' },
      { id: person, level: 'search', docs: [doc] },
    ],
  })
  const { searchLibrary } = await import('../server/knowledge.ts')
  const direct = await searchLibrary(
    db,
    raw(),
    kb(),
    db.identity(person, team),
    [person],
    '交接核对编号',
    AbortSignal.timeout(1000),
    true,
  )
  assert.match(direct[0].text, /XF870/)
  const job = await finish(send({ agent, text: '交接核对编号' }, person).id, person)
  assert.equal(job.status, 'done', job.error)
  assert.equal(direct[0].text, job.evidence?.[0].text)
  assert.throws(() => db.knowledge.read(raw(), db.space(person, team).me, { op: 'read', id, doc }), denied)
  act({ op: 'member.remove', id: person })
  act({ op: 'team.join', code: act({ op: 'invite', role: 'editor' }) }, person)
  assert.ok(!kb().policy?.grants.some((g) => g.id === person))
  assert.throws(() => jobs.read(person, team, job.id), denied)
  assert.throws(() => send({ agent }, person), denied)
})
test('没有隔离执行器时禁止自主、流程和 Codex，管理员关闭环境后不能改用默认环境', async (t) => {
  const { db, team, user, create, publish, chat, received } = fixture(t)
  const { standardEnvironment } = await import('../shared/execution.ts')
  const space = db.space(user, team).team
  space.environments = [standardEnvironment, { ...standardEnvironment, id: 'restricted', engine: 'codex' }]
  db.write(space)
  for (const cfg of [{ execution: 'auto' }, { execution: 'flow' }, { environment: 'restricted' }] as const) {
    const id = create(cfg)
    publish(id)
    await assert.rejects(chat({ id }), /独立沙箱/)
    if ('environment' in cfg) {
      const t = db.space(user, team).team
      t.environments![1].enabled = false
      db.write(t)
      await assert.rejects(chat({ id }), /运行环境已停用/)
    }
  }
  assert.equal(received.length, 0)
  assert.equal(db.today(team), 0)
})

test('升级保留旧库的 Agent 检索和普通历史，不额外授予直查，也不重放无法定位来源的回答', async (t) => {
  const { db, team, user, jobs, invite, act, create, publish, send, finish, received } = fixture(t)
  const member = invite('member')
  const id = act({ op: 'kb.create', name: '旧库' })
  act({ op: 'kb.save', id, name: '交接要求', content: '旧库交接编号 LEGACY751' })
  const raw = db.space(user, team).team
  const lib = raw.services.find((s) => s.id === id)!
  delete lib.policy
  db.write(raw)
  const agent = create({ services: [{ id, caps: lib.allowed }] })
  publish(agent)
  const { searchLibrary } = await import('../server/knowledge.ts')
  await assert.rejects(
    searchLibrary(
      db,
      raw,
      lib,
      db.identity(member, team),
      [member],
      '交接编号',
      AbortSignal.timeout(1000),
      true,
    ),
    denied,
  )
  const old = await finish(send({ agent, text: '交接编号' }, member).id, member)
  assert.match(old.evidence![0].text, /LEGACY751/)
  const plain = await finish(send({ text: '普通对话' }, member).id, member)
  // Simulate records saved before structured provenance was available.
  db.db
    .prepare(
      "UPDATE jobs SET body=json_remove(body,'$.origins','$.progress','$.environments') WHERE id IN (?,?)",
    )
    .run(old.id, plain.id)
  assert.equal(jobs.read(member, team, plain.id).answer, plain.answer)
  assert.throws(() => jobs.read(member, team, old.id), denied)
  const view = jobs.list(member, { team, op: 'list', session: old.session })
  assert.ok(view.items[0].withheld)
  assert.doesNotMatch(JSON.stringify(view), /LEGACY751/)
  const follow = await finish(send({ agent, session: old.session, text: '继续' }, member).id, member)
  assert.equal(follow.status, 'done', follow.error)
  assert.deepEqual(received.at(-1)!.history, [])
  const fresh = await finish(send({ agent, text: '交接编号' }, member).id, member)
  assert.equal(fresh.evidence?.[0].origin?.library, id)
})
