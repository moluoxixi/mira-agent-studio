import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyConfig } from '@mira/domain/types'
import { library } from '../../../src/modules/knowledge/knowledge.ts'
import { libraryAudience, platformLibraryState } from '../../../src/modules/knowledge/platform-library.ts'
import { fixture, denied } from '../../helpers/workspace.ts'

test('一套部署只能建立一个权威库，草稿、历史服务字段和伪造绑定不能额外接库', (t) => {
  const { db, user, team, other, act, invite, create, state } = fixture(t)
  const person = invite('member')
  const theirs = db.profile(person).teams[0].id
  assert.throws(() => act({ op: 'kb.create', name: '越权' }, person, theirs), denied)
  const id = act({ op: 'kb.create', name: '公司资料' })
  assert.equal(state().libraryPlatform?.home, team)
  assert.throws(() => act({ op: 'kb.create', name: '另一个' }, user, other), /只使用一个知识库/)
  assert.throws(
    () => db.execute(user, { op: 'service.add', team: other }, library('外部库', '', { id: 'rag' })),
    /只使用一个知识库/,
  )
  const s = state().team.services.find((s) => s.id === id)!
  const b = { id, caps: s.allowed }
  assert.throws(() => create({ services: [b], library: b }), /最多绑定一个/)
  assert.throws(() => create({ library: [b] as never }), /最多绑定一个/)
  assert.throws(
    () =>
      create({ library: { id: state().team.services[1].id, caps: [state().team.services[1].allowed[0]] } }),
    /有效的知识库/,
  )
  assert.throws(() => create({ delivery: 'unknown' as never }), /回复方式/)
  assert.equal(
    state(user, other).team.services.some((s) => s.id === id),
    false,
  )
  assert.equal(state(person).libraryPlatform?.home, undefined)
})

test('跨团队共享按人员和文档限定，读取原件、Agent、撤权、重新入组和接收团队写入使用同一来源', async (t) => {
  const { db, user, other, team, act, chat, state } = fixture(t)
  const member = db.onboard().user
  const join = () =>
    act({ op: 'team.join', code: act({ op: 'invite', role: 'editor' }, user, other) }, member)
  join()
  const id = act({ op: 'kb.create', name: '门店培训' })
  const first = act({ op: 'kb.save', id, name: '公报', content: '交接单上有橘子 27 箱。' })
  const second = act({ op: 'kb.save', id, name: '内部账目', content: '交接单上有橘子九十一箱。' })
  const master = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const shared = () => db.space(member, other).team
  const sync = (members: string[], level = 'read') =>
    act({
      op: 'kb.shares',
      id,
      at: master().at,
      revision: master().policy!.revision,
      shares: members.length ? [{ team: other, level, members, docs: [first] }] : [],
    })
  sync([member])
  assert.deepEqual(
    state(member, other)
      .team.services.find((s) => s.id === id)
      ?.documents?.map((d) => d.id),
    [first],
  )
  assert.ok(!state(user, other).team.services.some((s) => s.id === id))
  assert.throws(() => act({ op: 'kb.save', id, name: '越权', content: '不应保存' }, user, other), denied)
  const read = (doc: string) =>
    db.knowledge.read(shared(), db.space(member, other).me, { op: 'read', id, doc })
  assert.equal(read(first).content, '交接单上有橘子 27 箱。')
  assert.throws(() => read(second), denied)
  const hits = db.knowledge.search(shared(), id, '交接单上有多少橘子', [member])
  assert.deepEqual(
    hits.map((h) => h.origin?.doc),
    [first],
  )
  const agent = act(
    {
      op: 'agent.save',
      config: {
        ...emptyConfig('local'),
        name: '交接员',
        prompt: '请直接引用门店培训',
        library: { id, caps: master().allowed },
      },
    },
    member,
    other,
  )
  assert.equal(
    JSON.parse(String(db.db.prepare('SELECT body FROM spaces WHERE id=?').get(other)?.body)).services.length,
    0,
  )
  const run = () =>
    chat(
      {
        id: agent,
        team: other,
        rev: shared().agents.find((a) => a.id === agent)!.rev,
        mode: 'draft',
        text: '交接单有几箱橘子',
      },
      member,
    )
  const events = await run()
  assert.ok(events.some((e) => e.type === 'context' && e.evidence[0].text.includes('27')))
  // Match protected data and its id without confusing timestamps or random ids for the quantity.
  const stream = JSON.stringify(events)
  assert.doesNotMatch(stream, /九十一|内部账目/)
  assert.ok(!stream.includes(second))
  assert.ok(
    libraryAudience(db, db.space(user, team).team, user, id).teams.find((g) => g.team === other)?.agents
      .length,
  )
  sync([member], 'search')
  assert.throws(() => read(first), denied)
  sync([])
  await assert.rejects(run(), /知识库/)
  sync([member])
  act({ op: 'member.remove', id: member }, user, other)
  join()
  assert.ok(!state(member, other).team.services.some((s) => s.id === id))
  await assert.rejects(run(), /知识库/)
})

test('不能做文档隔离的外部来源只能逐人确认整库范围，不能假装按文件授权', (t) => {
  const { db, act, user, team, invite } = fixture(t)
  const person = invite('member')
  const s = library('数据集', '', { id: 'unavailable' })
  s.enabled = true
  s.allowed = [s.capabilities[0].id]
  db.execute(user, { team, op: 'service.add' }, s)
  assert.throws(
    () => act({ op: 'catalog.submit', kind: 'mcp', source: s.id, version: s.at, audience: 'public' }),
    /可重新发现的 MCP 服务/,
  )
  const change = (extra: object) =>
    act({
      op: 'kb.policy',
      id: s.id,
      at: s.at,
      revision: 0,
      scope: 'selected',
      grants: [
        { id: user, level: 'read' },
        { id: person, level: 'search' },
      ],
      ...extra,
    })
  assert.throws(() => change({ scope: 'team' }), /整库/)
  assert.throws(() => change({ grants: [{ id: person, level: 'search', docs: ['doc'] }] }), /整库/)
  assert.throws(() => change({}), /确认/)
  change({ wholeConfirmed: true })
  assert.equal(
    db.space(user, team).team.services.find((k) => k.id === s.id)?.policy?.wholeConfirmed?.by,
    user,
  )
})

test('旧库冲突在管理员选择前暂停，选定后保留被封存的原件且不重定向旧 Agent', (t) => {
  const { act, user, db, other, team, create, publish, send } = fixture(t)
  const id = act({ op: 'kb.create', name: '门店' })
  const s = db.space(user, team).team.services.find((s) => s.id === id)!
  const agent = create({ services: [{ id, caps: s.allowed }] })
  publish(agent)
  const otherSpace = db.space(user, other).team
  const old = library('旧库', '')
  otherSpace.services.push(old)
  db.write(otherSpace)
  const view = platformLibraryState(db, user, otherSpace)
  assert.equal(view.state, 'conflict')
  assert.throws(() => send({ agent }), /知识库|授权/)
  const roots = view.choices!.map(({ team, id }) => ({ team, id }))
  act({ op: 'kb.resolveConflict', id: old.id, roots, confirmed: true }, user, other)
  assert.ok(db.space(user, team).team.services.find((s) => s.id === id)?.policy?.retired)
  assert.throws(() => send({ agent }), /知识库|授权/)
  assert.equal(db.state(user, other).libraryPlatform?.state, 'active')
})
