import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { AppError, uid } from '../../../src/domain/core.ts'
import { exportPolicyApi, trialExportApi } from '../../../src/modules/governance/export-policy.ts'
import { Store } from '../../../src/infrastructure/storage/store.ts'
import { Runtime } from '../../../src/modules/runtime/runtime.ts'
import type { Action } from '@mira/domain/types'

const denied = (e: unknown) => e instanceof AppError && e.status === 403
function setup(t: TestContext) {
  const env = process.env
  process.env = {}
  const store = new Store(':memory:', () => [
    { id: 'local', name: '模拟', provider: 'local', ready: true, context: 8192 },
  ])
  t.after(() => {
    store.db.close()
    process.env = env
  })
  let seq = 0
  const runtime = new Runtime(store, async (g) => {
    const text = '模拟试用回答' + ++seq
    g.emit(text)
    return { text, tokens: 3 }
  })
  const owner = store.onboard().user,
    login = uid()
  const [team, other] = store.profile(owner).teams.map((t) => t.id)
  const agents = store.space(owner, team).team.agents
  const peer = store.onboard().user
  store.execute(peer, {
    op: 'team.join',
    team,
    code: store.execute(owner, { team, op: 'invite', role: 'editor' }),
  })
  async function send(agent: string, mode: 'draft' | 'live', thread?: string) {
    const service = store.space(owner, team).team.services.find((s) => s.source === 'product')!
    let run = '',
      key = '',
      answer = ''
    await runtime.run(
      owner,
      {
        team,
        id: agent,
        mode,
        rev: 1,
        thread,
        text: '虚构问题',
        ...(agent === agents[4].id
          ? { operation: { service: service.id, cap: service.allowed[0], args: { code: 'A02' } } }
          : {}),
      },
      new AbortController().signal,
      (event) => {
        if (event.type === 'start') run = String(event.id)
        if (event.type === 'done') {
          key = String(event.thread)
          answer = String(event.text)
        }
      },
      undefined,
      { login },
    )
    assert.ok(run && key && answer)
    return { thread: key, run, answer }
  }
  const policy = (x: Action) => exportPolicyApi(store, owner, { team, ...x })
  const copy = (x: { thread: string; run: string }, who = owner, session = login) =>
    trialExportApi(runtime, who, session, {
      team,
      op: 'copyTrial',
      ...x,
      answer: '伪造正文',
      mode: 'live',
      agent: agents[0].id,
    })
  const status = (thread: string) =>
    trialExportApi(runtime, owner, login, { team, op: 'trialStatus', thread })
  return { store, owner, peer, team, other, agents, send, copy, policy, status }
}

test('SEC-01 · 试用与草稿复制绑定原登录、团队、会话和运行，只返回服务器保存的那一条回答', async (t) => {
  const { owner, peer, other, agents, send, copy, status } = setup(t)
  const draft = await send(agents[0].id, 'draft')
  const live = await send(agents[0].id, 'live')
  const next = await send(agents[0].id, 'draft', draft.thread)
  assert.deepEqual(status(draft.thread), { denied: '', runs: [draft.run, next.run] })
  for (const item of [draft, live, next]) {
    assert.deepEqual(copy(item), { answer: item.answer })
    assert.throws(() => copy(item, owner, uid()), denied)
    assert.throws(() => copy(item, peer), denied)
    const foreign = { ...item, team: other }
    assert.throws(() => copy(foreign), denied)
  }
  assert.throws(() => copy({ ...draft, run: live.run }), denied)
  assert.throws(() => copy({ ...live, run: uid() }), denied)
})

test('SEC-01/05 · 试用与草稿按当前授权和原始来源复核，只读和收回即时生效，审计无正文', async (t) => {
  const { store, owner, team, agents, send, copy, policy, status } = setup(t)
  const plain = await send(agents[0].id, 'live')
  const agent = agents[4].id
  const draft = await send(agent, 'draft')
  const live = await send(agent, 'live')
  for (const item of [draft, live]) {
    assert.match(status(item.thread).denied || '', /授权/)
    assert.throws(() => copy(item), denied)
  }
  const grant = {
    op: 'save',
    person: owner,
    agent,
    kinds: ['answer'],
    until: Date.now() + 600000,
    reason: '模拟授权',
  }
  const rule = policy({ ...grant, rev: 0 }).rules[0]
  for (const item of [draft, live]) assert.deepEqual(copy(item), { answer: item.answer })
  policy({ op: 'readOnly', rev: 1, readOnly: true, reason: '暂停' })
  for (const item of [draft, live, plain]) assert.throws(() => copy(item), /只读/)
  policy({ op: 'readOnly', rev: 2, readOnly: false, reason: '恢复' })
  policy({ op: 'revoke', rev: 3, id: rule.id, reason: '撤销' })
  assert.throws(() => copy(draft), denied)
  assert.throws(() => copy(live), denied)
  policy({ ...grant, rev: 4 })
  const current = store.space(owner, team).team
  current.services[1].allowed = []
  store.write(current)
  assert.throws(() => copy(draft), denied)
  assert.throws(() => copy(live), denied)
  assert.deepEqual(copy(plain), { answer: plain.answer })
  const audit = JSON.stringify(
    store.db.prepare("SELECT body FROM logEvents WHERE json_extract(body,'$.source')='export'").all(),
  )
  assert.match(audit, /allowed/)
  assert.match(audit, /denied/)
  assert.doesNotMatch(audit, /模拟试用回答|伪造正文|虚构问题/)
})

test('SEC-05 · 试用复制遵守原有六轮和空闲半小时的历史限制，复制不会延长留存', async (t) => {
  const { agents, send, copy, status } = setup(t)
  const agent = agents[0].id
  const first = await send(agent, 'live')
  const turns: (typeof first)[] = []
  for (let i = 0; i < 6; i++) turns.push(await send(agent, 'live', first.thread))
  assert.throws(() => copy(first), denied)
  assert.deepEqual(
    status(first.thread).runs,
    turns.map((t) => t.run),
  )
  const real = Date.now,
    time = Date.now()
  t.after(() => {
    Date.now = real
  })
  Date.now = () => time + 29 * 60000
  for (const turn of turns) assert.deepEqual(copy(turn), { answer: turn.answer })
  Date.now = () => time + 30 * 60000 + 1
  assert.throws(() => copy(turns[0]), denied)
  assert.throws(() => status(first.thread), denied)
})
