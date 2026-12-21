import test from 'node:test'
import assert from 'node:assert/strict'
import { itemRevision } from '@mira/domain/web'
import { denied, fixture } from '../../helpers/workspace.ts'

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

test('输出字段不能单独命中无关资料，缺少检索依据时停止，不生成回答或引用', async (t) => {
  const { act, db, state, user, create, publish, chat, received } = fixture(t)
  const id = act({ op: 'kb.create', name: '门店规范' })
  const document = act({
    op: 'kb.save',
    id,
    name: '冷柜盘点交接',
    content: '交接时先清点冷柜，记录数量和单位。冰淇淋的复核人为当班主管。',
  })
  const service = state().team.services.find((s) => s.id === id)!
  const agent = create({ library: { id, caps: service.allowed }, requireLookup: true })
  publish(agent)
  for (const suffix of [
    '返回金额和单位',
    '请只给出具体金额与货币单位',
    '输出数量及计量单位',
    '显示数字并保留单位',
  ]) {
    const text = '请说明长柄雨伞的租借押金，' + suffix + '。'
    const events = await chat({ id: agent, text })
    assert.equal(events.at(-1).type, 'error')
    assert.match(events.at(-1).message, /知识库没有命中/)
    assert.ok(!events.some((e) => ['text', 'context', 'done'].includes(e.type)))
  }
  assert.equal(received.length, 0)
  const original = '冷柜盘点交接，返回数量和单位。'
  assert.equal((await chat({ id: agent, text: original })).at(-1).type, 'done')
  assert.equal(received[0].text, original)
  assert.equal(db.knowledge.search(state().team, id, '数量和单位', [user])[0].origin?.doc, document)
})
test('中文和货号相邻时知识检索仍能定位货号', (t) => {
  const { act, db, state, user } = fixture(t)
  const id = act({ op: 'kb.create', name: '库位' })
  act({ op: 'kb.save', id, name: '商品位置', content: '商品G6172位于华南库。' })
  assert.match(db.knowledge.search(state().team, id, '查G6172在哪里', [user])[0].text, /华南库/)
})

test('具体问题舍弃只有重复双字的片段，简短、跨主题和独立货号仍然可检索', (t) => {
  const { act, db, state, user } = fixture(t)
  const id = act({ op: 'kb.create', name: '门店运营' })
  const ice = act({ op: 'kb.save', id, name: '冷柜', content: '冰淇淋盘点的复核人为当班主管。批次 G6172。' })
  const dry = act({ op: 'kb.save', id, name: '采购', content: '笋干到货后需复核数量。' })
  const code = act({ op: 'kb.save', id, name: '台账', content: 'G6172 在华东库。' })
  const docs = (q: string) =>
    new Set(db.knowledge.search(state().team, id, q, [user]).map((v) => v.origin?.doc))
  assert.deepEqual(docs('冰淇淋复核人'), new Set([ice]))
  assert.deepEqual(docs('复核'), new Set([ice, dry]))
  assert.deepEqual(docs('冰淇淋复核人和笋干'), new Set([ice, dry]))
  assert.deepEqual(docs('冰淇淋复核人 G6172'), new Set([ice, code]))
})

test('本地全文检索剥离独立的格式要求，保留问题里的单位、表格等业务术语', (t) => {
  const { act, db, state, user } = fixture(t)
  const id = act({ op: 'kb.create', name: '门店制度' })
  const policy = act({ op: 'kb.save', id, name: '门店', content: '青松门店笋干的补货线为 73 包。' })
  const units = act({ op: 'kb.save', id, name: '盘点表格', content: '冰淇淋的计量单位是盒。' })
  const docs = (q: string) =>
    new Set(db.knowledge.search(state().team, id, q, [user]).map((v) => v.origin?.doc))
  assert.deepEqual(
    docs('青松门店笋干的补货线，保留单位。不要把两个商品混为一谈，不用建议。'),
    new Set([policy]),
  )
  assert.deepEqual(docs('用表格回答，青松门店的补货线是多少？只回答数字和单位。'), new Set([policy]))
  assert.deepEqual(docs('计量单位是什么？'), new Set([units]))
  assert.deepEqual(docs('列出青松门店的补货线和冰淇淋的计量单位。'), new Set([policy, units]))
  assert.deepEqual(docs('保留单位'), new Set([units]))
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
  const { searchLibrary } = await import('../../../src/modules/knowledge/knowledge.ts')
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
  const { searchLibrary } = await import('../../../src/modules/knowledge/knowledge.ts')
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
