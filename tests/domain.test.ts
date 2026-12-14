import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../server/store.ts'
import { Runtime } from '../server/runtime.ts'
import { AppError, digest } from '../server/core.ts'
import { localText, type Generate } from '../server/models.ts'
import { discover } from '../server/mcp.ts'
import { liveOf, last, emptyConfig, type ChatRequest, type Role, type Action } from '../shared/types.ts'
import { exportSkill, importSkill } from '../shared/skill.ts'

const denied = (error: any) => error instanceof AppError && error.status === 403
const fixture = (t: TestContext, model?: Generate) => {
  const db = new Store(':memory:', () => [
    { id: 'local', name: 'fake-model', provider: 'local', ready: true, context: 8192 },
  ])
  t.after(() => {
    db.db.close()
  })
  const { user } = db.onboard()
  const base = db.state(user).team,
    team = base.id
  const [a, b] = base.agents
  const state = (id = user) => db.state(id, team)
  const act = (input: Action, id = user) => db.execute(id, { team, ...input })!
  const runs: Parameters<Generate>[0][] = []
  const runtime = new Runtime(
    db,
    model ||
      (async (g) => {
        runs.push(g)
        g.emit('测试输出')
        return { tokens: 4, text: '测试输出' }
      }),
  )
  const ask = async (payload: Partial<ChatRequest> = {}, who = user) => {
    const result: any = { events: [] }
    await runtime.run(
      who,
      { team, id: a.id, text: '测试输入', mode: 'live', rev: 1, ...payload },
      new AbortController().signal,
      (e) => {
        result.events.push(e.type)
        Object.assign(result, e)
      },
    )
    return result
  }
  function invite(role: Role) {
    const id = db.onboard().user
    const code = act({ op: 'invite', role })
    db.execute(id, { op: 'team.join', code })
    return id
  }
  return { db, user, team, base, a, b, state, act, ask, runs, runtime, invite }
}

test('空白团队能以纯提示词发布、使用和下架，未授予外部能力', async (t) => {
  const { act, db, user, ask, runs } = fixture(t)
  const team = act({ op: 'team.create', name: '空白团队' })
  assert.equal(db.state(user, team).team.services.length, 0)
  const config = { ...emptyConfig('local'), name: '整理', prompt: '按时间排序' }
  const id = act({ op: 'agent.save', team, config })
  act({ op: 'agent.publish', team, id, rev: 1, note: '', audience: 'team' })
  const { thread } = await ask({ team, id })
  assert.equal(runs.length, 1)
  assert.ok(runs[0].system.includes('按时间排序'))
  assert.doesNotMatch(runs[0].system, /本次授权资料|技能「/)
  act({ op: 'agent.offline', team, id, rev: 1 })
  await assert.rejects(ask({ team, id, thread }), denied)
  assert.equal(runs.length, 1)
})
test('草稿与线上配置隔离，过期写入被拒，回滚留存历史', async (t) => {
  const { act, a, ask, runs, state } = fixture(t)
  act({ op: 'agent.save', id: a.id, rev: 1, config: { ...a.draft, prompt: '改版提示词' } })
  assert.throws(() => act({ op: 'agent.save', id: a.id, rev: 1, config: a.draft }), /更新/)
  await ask()
  await ask({ mode: 'draft', rev: 2 })
  assert.ok(!runs[0].system.includes('改版提示词') && runs[1].system.includes('改版提示词'))
  act({ op: 'agent.publish', id: a.id, rev: 2, note: '二版', audience: 'team' })
  assert.ok(liveOf(state().team.agents[0])?.runId)
  act({ op: 'agent.rollback', id: a.id, v: 1, rev: 2, note: '恢复', audience: 'private' })
  const next = state().team.agents[0]
  assert.equal(next.live, 3)
  assert.equal(next.releases[1].config.prompt, '改版提示词')
  assert.equal(next.draft.prompt, '改版提示词')
  assert.equal(next.rev, 2)
  assert.deepEqual(liveOf(next)?.config, a.draft)
  assert.equal(liveOf(next)?.audience, 'private')
  assert.equal(state().audits[0].action, '回滚版本')
  act({ op: 'agent.restoreDraft', id: a.id, v: 1, rev: 2 })
  const restored = state().team.agents[0]
  assert.equal(restored.rev, 3)
  assert.equal(restored.live, 3)
  assert.deepEqual(restored.draft, a.draft)
})
test('团队、成员与角色边界，撤权作用于旧会话', async (t) => {
  const { act, a, ask, db, team, invite, state, runs } = fixture(t)
  const editor = invite('editor'),
    reader = invite('member'),
    outsider = db.onboard().user
  assert.throws(() => db.state(outsider, team), denied)
  assert.throws(() => act({ op: 'agent.save', id: a.id, rev: 1, config: a.draft }, outsider), denied)
  assert.throws(() => act({ op: 'agent.save', id: a.id, rev: 1, config: a.draft }, reader), denied)
  assert.throws(
    () => act({ op: 'agent.publish', id: a.id, rev: 1, note: '', audience: 'team' }, editor),
    denied,
  )
  assert.throws(() => act({ op: 'invite', role: 'editor' }, editor), denied)
  assert.throws(() => act({ op: 'team.update', name: '越权' }, editor), denied)
  assert.ok(!JSON.stringify(state(reader)).includes(a.draft.prompt))
  assert.equal(state(reader).team.skills.length, 0)
  await assert.rejects(ask({ mode: 'draft' }, reader), denied)
  const { thread } = await ask({}, reader)
  await assert.rejects(ask({ thread }, editor), denied)
  assert.equal(state(editor).runs.length, 0)
  act({ op: 'member.remove', id: reader })
  await assert.rejects(ask({ thread }, reader), denied)
  await assert.rejects(ask({}, reader), denied)
  assert.equal(runs.length, 1)
})
test('指定成员可用，其他人拿到旧地址也不能运行', async (t) => {
  const { act, a, invite, state, ask } = fixture(t)
  const first = invite('member'),
    other = invite('member')
  act({ op: 'agent.publish', id: a.id, rev: 1, note: '', audience: 'selected', members: [first] })
  assert.ok(state(first).team.agents.some((x) => x.id === a.id))
  assert.ok(!state(other).team.agents.some((x) => x.id === a.id))
  await ask({ rev: 2 }, first)
  await assert.rejects(ask({ rev: 2 }, other), denied)
})
test('身份恢复、登录失败、会话注销与一次性邀请码', async (t) => {
  const { act, db, user, team } = fixture(t)
  const profile = { op: 'profile', name: '阿澜', login: 'example-user', password: 'test-only-password' }
  await db.editAccount(user, profile)
  await assert.rejects(db.login({ ...profile, password: 'different-test-password' }), denied)
  const logged = await db.login(profile)
  assert.equal(db.session(logged.token), user)
  db.logout(logged.token)
  assert.equal(db.session(logged.token), undefined)
  const code = act({ op: 'invite', role: 'member' })
  assert.equal(db.execute(db.onboard().user, { op: 'team.join', code }), team)
  assert.throws(() => db.execute(db.onboard().user, { op: 'team.join', code }), denied)
  const revoked = act({ op: 'invite', role: 'publisher' })
  act({ op: 'invites.cancel' })
  assert.throws(() => db.execute(db.onboard().user, { op: 'team.join', code: revoked }), denied)
})
test('Skill 正文、附件和旧版中的凭据不会写入新版本或进入模型', async (t) => {
  const { act, a, db, team, user, ask, runs } = fixture(t)
  const draft = {
    op: 'skill.save',
    name: '定价',
    description: '报价',
    slug: 'price',
    scope: 'restricted',
    agentIds: [a.id],
    content: '检查价格',
  }
  const marker = 'eyJhbGciOiJub25lIn0.eyJ0ZXN0IjoxfQ.fake-signature'
  assert.throws(() => act({ ...draft, content: marker }), /凭据/)
  assert.throws(
    () => act({ ...draft, files: [{ name: 'references/test.txt', text: 'Bearer mock-access-token' }] }),
    /凭据/,
  )
  const space = db.space(user, team).team
  const link = a.draft.skills[0]
  space.skills.find((s) => s.id === link.id)!.versions[0].content = marker
  db.write(space)
  await assert.rejects(ask(), /凭据/)
  assert.equal(runs.length, 0)
  assert.ok(!db.state(user, team).team.skills.some((s) => s.slug === draft.slug))
})
test('撤回一个 Agent 的使用权后，另一个已发布 Agent 的固定版本和原会话不受影响', async (t) => {
  const { act, a, b, ask, runs } = fixture(t)
  const method = {
    op: 'skill.save',
    scope: 'restricted',
    name: '核价',
    slug: 'quote',
    description: '报价',
    content: '使用旧版报价方法',
    agentIds: [a.id, b.id],
  }
  const id = act(method)
  for (const agent of [a, b]) {
    act({ op: 'agent.save', id: agent.id, rev: agent.rev, config: { ...a.draft, skills: [{ id, v: 1 }] } })
    act({ op: 'agent.publish', id: agent.id, rev: agent.rev + 1, audience: 'team', note: '' })
  }
  const first = await ask({ rev: 2 })
  const second = await ask({ id: b.id, rev: 2 })
  act({ ...method, id, v: 1, content: '新版报价方法', agentIds: [b.id], confirmAccess: true })
  await assert.rejects(ask({ rev: 2, thread: first.thread }), denied)
  await assert.rejects(ask({ mode: 'draft', rev: 2 }), denied)
  await ask({ id: b.id, rev: 2, thread: second.thread })
  assert.equal(runs.length, 3)
  assert.match(runs[2].system, /旧版报价方法/)
  assert.doesNotMatch(runs[2].system, /新版报价方法/)
})
test('同账号的两个登录不能沿用对方的即时会话，原登录可以继续', async (t) => {
  const { db, runtime, user, team, a, runs } = fixture(t)
  const first = digest(db.issue(user).token)
  const second = digest(db.issue(user).token)
  async function send(login: string, thread?: string) {
    let next: string | undefined
    await runtime.run(
      user,
      { team, id: a.id, text: '会话测试', mode: 'live', rev: 1, thread },
      new AbortController().signal,
      (event) => {
        if (event.type === 'done') next = String(event.thread)
      },
      undefined,
      { login },
    )
    return next
  }
  const thread = await send(first)
  assert.ok(thread)
  await assert.rejects(send(second, thread), denied)
  assert.equal(await send(first, thread), thread)
  assert.equal(runs.length, 2)
})
test('文字 Skill 版本固定、禁用与回滚校验', async (t) => {
  const { act, a, base, ask, runs } = fixture(t)
  const s = base.skills[0]
  act({ op: 'skill.save', ...s, v: 1, description: '新说明', content: '只填写需补充' })
  await ask()
  assert.match(runs[0].system, /待确认/)
  assert.doesNotMatch(runs[0].system, /只填写需补充/)
  act({ op: 'agent.save', id: a.id, rev: 1, config: { ...a.draft, skills: [{ id: s.id, v: 2 }] } })
  act({ op: 'agent.publish', id: a.id, rev: 2, audience: 'team', note: '' })
  await ask({ rev: 2 })
  assert.match(runs[1].system, /只填写需补充/)
  act({ op: 'skill.toggle', id: s.id, v: 2 })
  await assert.rejects(ask({ rev: 2 }), /停用/)
  assert.throws(
    () => act({ op: 'agent.rollback', id: a.id, v: 1, rev: 2, audience: 'team', note: '' }),
    /停用/,
  )
})
test('个人技能不能发布，团队编辑者也不可读取其他成员的个人技能原文', async (t) => {
  const { act, invite, state, a } = fixture(t)
  const editor = invite('editor')
  const id = act({
    op: 'skill.save',
    name: '私用',
    description: '测试',
    content: '不公开的个人内容',
    scope: 'personal',
    slug: 'private-skill',
  })
  act({ op: 'agent.save', id: a.id, rev: 1, config: { ...a.draft, skills: [{ id, v: 1 }] } })
  assert.throws(
    () => act({ op: 'agent.publish', id: a.id, rev: 2, audience: 'team', note: '' }),
    /个人 Skill/,
  )
  assert.ok(!JSON.stringify(state(editor)).includes('不公开的个人内容'))
  assert.throws(() => act({ op: 'skill.toggle', id, v: 1 }, editor), denied)
})
test('实际 SDK 发现只读资料，撤销后拒绝旧会话、试跑和回滚', async (t) => {
  const { team, act, b, base, ask, runs } = fixture(t)
  const s = base.services[0]
  const mcp = await discover(team, s.source)
  assert.equal(mcp.capabilities.length, 1)
  assert.equal(mcp.capabilities[0].kind, 'resource')
  assert.equal(mcp.allowed.length, 0)
  assert.equal(mcp.capabilities[0].id, s.allowed[0])
  const { thread } = await ask({ id: b.id })
  assert.match(runs[0].system, /门店交接规范 v1.2/)
  act({ op: 'service.update', id: s.id, at: s.at, enabled: true, allowed: [] })
  await assert.rejects(ask({ id: b.id, thread }), denied)
  await assert.rejects(ask({ id: b.id, mode: 'draft' }), denied)
  act({ op: 'agent.offline', id: b.id, rev: 1 })
  assert.throws(
    () => act({ op: 'agent.rollback', id: b.id, v: 1, rev: 1, note: '', audience: 'team' }),
    denied,
  )
  assert.equal(runs.length, 1)
})
test('MCP 操作需要明确选择；未授权助手不能调用；未知商品与接口失败区分', async (t) => {
  const { team, base, ask, runs } = fixture(t)
  const s = base.services[1],
    id = base.agents[4].id
  const found = await discover(team, s.source)
  assert.equal(found.capabilities[0].id, s.allowed[0])
  const operation = { service: s.id, cap: s.allowed[0], args: { code: 'A01' } }
  await assert.rejects(ask({ operation }), denied)
  await ask({ id })
  assert.ok(!runs[0].system.includes('示例商品库 /'))
  await ask({ id, operation })
  assert.match(runs[1].system, /纯牛奶/)
  await ask({ id, operation: { ...operation, args: { code: 'XYZ' } } })
  assert.match(runs[2].system, /无此商品/)
  const broken = await ask({ id, operation: { ...operation, args: {} } })
  assert.equal(broken.type, 'error')
  assert.equal(runs.length, 3)
})
test('运行记录脱敏、评价隔离、禁止超过团队额度', async (t) => {
  const { state, act, invite, ask, base } = fixture(t)
  const reader = invite('member')
  act({ op: 'team.update', budget: 1, name: base.name })
  const { events } = await ask({ text: '仅限本轮的内容' })
  assert.deepEqual(events, ['start', 'context', 'text', 'done'])
  const records = state().runs
  assert.ok(!JSON.stringify(records).includes('仅限本轮的内容'))
  assert.ok(!JSON.stringify(records).includes('测试输出'))
  assert.throws(() => act({ op: 'rating', id: records[0].id, rating: 'bad' }, reader), denied)
  act({ op: 'rating', id: records[0].id, rating: 'good' })
  assert.equal(state().runs[0].rating, 'good')
  await assert.rejects(ask(), /上限/)
})
test('中止会话会终止本次运行，释放并发名额', async (t) => {
  const { runtime, user, team, a, ask, state } = fixture(t, async ({ signal }) => {
    return await new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason)),
    )
  })
  const ctl = new AbortController()
  const run = runtime.run(user, { team, id: a.id, text: '测试', mode: 'live', rev: 1 }, ctl.signal, () => {})
  await assert.rejects(ask(), /已有运行/)
  ctl.abort()
  await run
  assert.equal(state().runs[0].status, 'cancelled')
})
test('SKILL.md 文本导入导出，拒绝无效结构', (t) => {
  const { base } = fixture(t)
  const s = base.skills[0],
    v = last(s.versions)
  const parsed = importSkill(exportSkill(s, v))
  assert.equal(parsed.content, v.content)
  assert.equal(parsed.slug, s.slug)
  assert.throws(() => importSkill('不是技能文件'))
  assert.throws(() => importSkill('---\nname: Bad Name\ndescription: text\n---\nhello'))
})
test('时间断词只处理中文短称呼和相邻时间词，保留结构化消息', () => {
  assert.equal(localText('整理时间', '小张今晚开会'), '小张 今晚 开会')
  assert.equal(
    localText('整理时间', '小林周二补货，老周下周五下午盘点'),
    '小林 周二 补货，老周 下周五下午 盘点',
  )
  assert.equal(localText('整理时间', '「小张今晚开会」'), '「小张今晚开会」')
  assert.equal(localText('逐字转写', '小张今晚开会'), '小张今晚开会')
})

test('自建资料经 MCP 只读访问，更新会清除旧试跑标记并拒绝旧会话', async (t) => {
  const { a, act, ask, state, invite, runs } = fixture(t)
  const member = invite('member'),
    editor = invite('editor')
  const request = {
    op: 'service.document',
    name: '退货说明',
    description: '试用说明',
    content: '退货请保留凭证。',
  }
  assert.throws(() => act(request, editor), denied)
  const id = act(request)
  const s = state().team.services.find((s) => s.id === id)!
  assert.ok(s.document?.version === 1 && s.allowed.length === 1)
  assert.equal(s.capabilities[0].kind, 'resource')
  assert.throws(() => act(request), /同名/)
  const config = { ...a.draft, services: [{ id, caps: s.allowed }] }
  act({ op: 'agent.save', id: a.id, config, rev: 1 })
  const trial = await ask({ rev: 2, mode: 'draft' })
  assert.equal(trial.type, 'done')
  assert.ok(state().runs.find((r) => r.id === trial.id)?.currentDraft)
  act({ op: 'agent.publish', id: a.id, rev: 2, audience: 'team', note: '' })
  const initial = await ask({ rev: 2 }, member)
  assert.equal(initial.type, 'done')
  assert.match(runs[1].system, /退货请保留凭证/)
  assert.doesNotMatch(JSON.stringify(state(member)), /退货请保留凭证/)
  const update = {
    op: 'service.update',
    id,
    at: s.at,
    allowed: s.allowed,
    enabled: true,
    content: '退货请联系售后。',
  }
  act(update)
  assert.throws(() => act(update), /已更新/)
  assert.ok(!state().runs.find((r) => r.id === trial.id)?.currentDraft)
  await assert.rejects(ask({ rev: 2, thread: initial.thread }, member), denied)
  await ask({ rev: 2 }, member)
  assert.match(runs[2].system, /退货说明 v2/)
  assert.match(runs[2].system, /联系售后/)
  assert.doesNotMatch(runs[2].system, /保留凭证/)
  act({ ...update, at: state().team.services[0].at, allowed: [] })
  await assert.rejects(ask({ rev: 2 }, member), denied)
})
test('线上运行不能被当作成功试跑', async (t) => {
  const { a, act, ask, state } = fixture(t)
  await ask()
  act({ op: 'agent.publish', id: a.id, rev: 1, audience: 'team', note: '' })
  assert.equal(liveOf(state().team.agents[0])?.runId, undefined)
})

test('多人共享本机模型按顺序运行，等待时可取消，轮到时重新鉴权', async (t) => {
  let done!: () => void
  const first = new Promise<void>((resolve) => {
    done = resolve
  })
  const calls: string[] = []
  const { invite, act, team, a, runtime, user, state } = fixture(t, async (g) => {
    calls.push(g.text)
    if (g.text === '第一条') await first
    g.emit(g.text)
    return { tokens: 2, text: g.text }
  })
  const cancelled = invite('member'),
    revoked = invite('member'),
    last = invite('member')
  function run(who: string, text: string) {
    const events: any[] = []
    const ctl = new AbortController()
    const completed = runtime.run(who, { team, id: a.id, text, mode: 'live', rev: 1 }, ctl.signal, (e) =>
      events.push(e),
    )
    return { events, ctl, completed }
  }
  const r1 = run(user, '第一条')
  const r2 = run(cancelled, '取消测试')
  const r3 = run(revoked, '取消权限')
  const r4 = run(last, '最后一条')
  await Promise.resolve()
  assert.deepEqual(calls, ['第一条'])
  assert.equal(r4.events.at(-1).ahead, 3)
  r2.ctl.abort()
  await r2.completed
  assert.equal(r4.events.at(-1).ahead, 2)
  act({ op: 'member.remove', id: revoked })
  done()
  await Promise.all([r1.completed, r3.completed, r4.completed])
  assert.deepEqual(calls, ['第一条', '最后一条'])
  assert.equal(r3.events.at(-1).type, 'error')
  assert.equal(r4.events.at(-1).text, '最后一条')
  assert.ok(!JSON.stringify(r4.events).includes('第一条'))
  assert.deepEqual(
    state()
      .runs.map((r) => r.status)
      .sort(),
    ['cancelled', 'done', 'done', 'error'],
  )
})
test('移除后重新邀请同一位成员，原会话仍不可复用', async (t) => {
  const { act, ask, db, invite } = fixture(t)
  const user = invite('member')
  const { thread } = await ask({}, user)
  act({ op: 'member.remove', id: user })
  const code = act({ op: 'invite', role: 'member' })
  db.execute(user, { op: 'team.join', code })
  await assert.rejects(ask({ thread }, user), denied)
  assert.equal((await ask({}, user)).type, 'done')
})

test('测试集在服务端按已保存的问题判定，试题与答案隔离，发布后保留当时结果', async (t) => {
  const { act, a, state, ask, runs, invite } = fixture(t)
  const viewer = invite('member')
  const initial = await ask({ mode: 'draft', checkRev: 0, checkId: a.checks![0].id })
  assert.equal(initial.type, 'done')
  assert.equal(runs.pop()?.text, a.draft.starter)
  const checks = [
    { id: 'one', question: '独立测试用例内容', include: ['测试输出'], exclude: ['不应出现'] },
    { id: 'two', question: '第二次测试', include: ['缺失的词'], exclude: [] },
  ]
  const save = { op: 'agent.checks', id: a.id, rev: 1, checkRev: 0, checks }
  assert.throws(() => act(save, viewer), denied)
  assert.throws(() => act({ ...save, checks: [{ ...checks[0], include: [], exclude: [] }] }), /检查词/)
  assert.throws(
    () => act({ ...save, checks: [{ ...checks[0], include: ['不应出现'] }] }),
    /同一个词|检查词互相冲突/,
  )
  act(save)
  assert.throws(() => act(save), /更新/)
  const req = { mode: 'draft' as const, checkRev: 1, checkId: 'one' }
  await assert.rejects(ask({ ...req, mode: 'live' }), denied)
  await assert.rejects(ask({ ...req, thread: 'invalid' }), denied)
  assert.equal((await ask({ ...req, text: '临时覆盖' })).passed, true)
  assert.equal(runs[0].text, '独立测试用例内容')
  assert.equal((await ask({ ...req, checkId: 'two' })).passed, false)
  assert.deepEqual(runs[1].history, [])
  assert.equal(state().runs.filter((r) => r.currentCheck && r.currentDraft).length, 2)
  assert.ok(!JSON.stringify(state().runs).includes('独立测试用例内容'))
  assert.ok(!JSON.stringify(state(viewer)).includes('独立测试用例内容'))
  act({ op: 'agent.publish', id: a.id, rev: 1, note: '保留验证结果', audience: 'team' })
  const score = { passed: 1, failed: 1, untested: 0 }
  assert.deepEqual(liveOf(state().team.agents[0])?.score, score)
  const beforeEdit = state()
    .runs.filter((r) => r.currentCheck && r.currentDraft)
    .map((r) => r.id)
  act({ ...save, rev: 1, checkRev: 1, checks: [checks[0], { ...checks[1], question: '改动问题' }] })
  await assert.rejects(ask({ ...req, rev: 1 }), /更新/)
  assert.equal(state().runs.filter((r) => r.currentCheck).length, 0, '新题集须重新验证，历史试跑仍保留')
  assert.equal(beforeEdit.length, 2)
  assert.ok(beforeEdit.every((id) => state().runs.some((r) => r.id === id)))
  act({ op: 'agent.save', id: a.id, rev: 1, config: { ...a.draft, prompt: '改动角色' } })
  assert.equal(state().runs.filter((r) => r.currentDraft).length, 0)
  assert.deepEqual(liveOf(state().team.agents[0])?.score, score)
})

test('跨团队保存、成员变更不改变默认团队和其他团队配置', (t) => {
  const { db, user, team, act, a, invite } = fixture(t)
  const before = db.profile(user).teams
  const other = db.state(user, before[1].id)
  act({ op: 'agent.save', id: a.id, rev: a.rev, config: { ...a.draft, name: '新名称' } })
  invite('publisher')
  assert.deepEqual(db.profile(user).teams, before)
  assert.equal(db.state(user).team.id, team)
  assert.deepEqual(db.state(user, before[1].id).team, other.team)
})

test('执行配置保存后忽略对象字段顺序，保留流程与环境的真实变化', async () => {
  const { same, configDiff, emptyConfig } = await import('../shared/types.ts')
  const config = {
    ...emptyConfig('local'),
    name: '采购测试',
    execution: 'flow' as const,
    environment: 'office',
    links: [
      { id: 'f1', v: 1, brief: '法务' },
      { id: 'f2', v: 1, brief: '行政' },
    ],
  }
  const saved = {
    environment: 'office',
    execution: 'flow',
    ...emptyConfig('local'),
    name: config.name,
    links: config.links,
  }
  assert.equal(same(config, saved), true)
  assert.equal(same(config, { ...config, links: config.links.toReversed() }), false)
  assert.deepEqual(
    configDiff(config, { ...config, execution: 'auto', environment: 'review', approve: true }),
    ['执行模式', '运行环境', '运行前审批'],
  )
})
