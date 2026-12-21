import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogRows } from '../../../src/modules/catalog/catalog.ts'
import { importSkill } from '@mira/domain/skill'
import { liveOf, last } from '@mira/domain/types'
import { denied, fixture } from '../../helpers/workspace.ts'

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

test('平台单库启用后广场不再分发原文，已上架或待审核的历史材料只留来源团队的操作记录', (t) => {
  const { db, act, user, team, other, invite } = fixture(t)
  const publisher = invite('publisher')
  const member = invite('member')
  const id = act({ op: 'kb.create', name: '在册资料', scope: 'team' })
  const source = act({ op: 'kb.save', id, name: '旧价目表', content: '旧报价 73891' })
  const payload = { kind: 'knowledge', source, version: 1, audience: 'public', description: '内部报价' }
  assert.throws(() => act({ op: 'catalog.submit', ...payload }), /知识库中直接授权/)
  const rows = (who: string, where: string) => {
    const selected = db.space(who, where)
    return catalogRows(db, selected.team, selected.me)
  }
  for (const status of ['pending', 'approved']) {
    const old = {
      ...payload,
      id: 'old-' + status,
      family: 'family',
      status,
      user,
      team,
      at: Date.now(),
      teamName: '来源团队',
      by: '原管理员',
      revision: 1,
      name: '旧价目表',
      body: '旧报价 73891',
      note: '旧审核意见',
      files: [{ name: '附件', text: '内部报价' }],
      targets: [other],
    }
    db.db.prepare('INSERT INTO catalog VALUES(?,?,?,?)').run(old.id, team, status, JSON.stringify(old))
    assert.throws(() => act({ op: 'catalog.install', id: old.id, library: id }), denied)
    assert.throws(() => act({ op: 'catalog.install', id: old.id, library: id }, user, other), denied)
    if (status === 'pending')
      assert.throws(
        () => act({ op: 'catalog.decide', id: old.id, status: 'approved' }, publisher),
        /知识库中直接授权/,
      )
  }
  assert.equal(rows(member, team).length, 0)
  assert.equal(rows(user, other).length, 0)
  for (const person of [publisher, user]) {
    const traces = rows(person, team)
    assert.equal(traces.length, 2)
    assert.ok(traces.every((r) => r.historyOnly && !r.source && !r.body && !r.targets.length))
    assert.doesNotMatch(JSON.stringify(traces), /旧价目表|73891|旧审核意见|内部报价|附件/)
  }
  assert.equal(db.db.prepare('SELECT count(*) as n FROM catalog').get()?.n, 2)
})

test('查询型角色通过资源广场复用时保留查询前提，接收团队自行绑定并授权', (t) => {
  const { base, user, other, act, state, invite } = fixture(t)
  const publisher = invite('publisher')
  const agent = base.agents.find((a) => a.draft.requireLookup)!
  const request = act({
    op: 'catalog.submit',
    kind: 'agent',
    source: agent.id,
    version: agent.live,
    audience: 'public',
  })
  act({ op: 'catalog.decide', id: request, status: 'approved' }, publisher)
  const draft = act({ op: 'catalog.install', id: request }, user, other)
  const config = state(user, other).team.agents.find((a) => a.id === draft)!.draft
  assert.equal(config.requireLookup, true)
  assert.deepEqual(config.services, [])
  assert.equal(config.library, undefined)
  assert.throws(
    () => act({ op: 'agent.publish', id: draft, rev: 1, audience: 'team', note: '' }, user, other),
    /只读 MCP/,
  )
})
