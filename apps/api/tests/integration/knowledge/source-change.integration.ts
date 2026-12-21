import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, denied } from '../../helpers/workspace.ts'
import { reviewSource } from '../../../src/modules/knowledge/source-change.ts'
import { isLibrary } from '@mira/domain/knowledge'
import { libraryScope, sourcesAvailable } from '../../../src/modules/knowledge/library-access.ts'

test('更换来源须核对平台、当前引用和连接版本，旧发布、旧授权与旧会话不能跟随跳转，恢复时保留原件', async (t) => {
  const { db, user, team, other, act, state, create, invite, publish, send, finish } = fixture(t)
  const person = invite('editor')
  const id = act({ op: 'kb.create', name: '原库' })
  const first = act({ op: 'kb.save', id, name: '交接', content: '西区交接数量为 47 件。' })
  const home = () => db.space(user, team).team
  const current = () => state().team.services.filter(isLibrary)
  const service = () => current()[0]
  const review = () => reviewSource(db, home(), user, service().id)
  const share = () =>
    act({
      op: 'kb.shares',
      id,
      at: service().at,
      revision: service().policy!.revision,
      shares: [{ team: other, level: 'read', members: [user] }],
    })
  const before = state(user, other).stamp
  share()
  assert.ok(db.sync(user, other, before).changed)
  const shared = () => state(user, other).team.services.filter(isLibrary)
  assert.equal(shared()[0].documents?.length, 1)
  const source = act({
    op: 'connector.save',
    kind: 'knowledge-api',
    name: '只读搜索',
    url: 'https://kb.example.test/search',
  })
  const sourceAt = db.registry.get(team, source)!.at
  const command = {
    op: 'kb.replace',
    id,
    mode: 'external',
    confirmed: true,
    stamp: review().stamp,
    source,
    sourceAt,
  }
  const agent = create({ library: { id, caps: service().allowed } })
  publish(agent)
  const task = await finish(send({ agent, text: '西区交接数量是多少' }).id)
  assert.equal(task.status, 'done', task.error)
  const origin = { library: id, doc: first, version: 1, part: '1' }
  assert.ok(sourcesAvailable(home(), [origin], [user], 'history'))
  assert.throws(() => act(command), /重新核对/)
  assert.equal(current().length, 1)
  const approved = { ...command, stamp: review().stamp }
  assert.equal(review().affected.find((s) => s.team === team)?.agents.length, 1)
  assert.throws(() => act(approved, person), denied)
  assert.throws(() => act({ ...approved, confirmed: false }), /重新核对/)
  assert.throws(() => act({ ...approved, sourceAt: sourceAt + 1 }), /来源/)
  assert.equal(service().id, id)
  const external = act(approved)
  assert.notEqual(external, id)
  assert.equal(service().knowledgeAccess, 'none')
  assert.equal(shared().length, 0)
  assert.equal(sourcesAvailable(home(), [origin], [user], 'history'), false)
  assert.throws(() => send({ agent, text: '请继续' }))
  assert.throws(() => db.knowledge.read(home(), db.space(user, team).me, { op: 'read', id, doc: first }))
  assert.throws(() => act({ op: 'kb.save', id, name: '不应写入', content: '原库已封存' }))
  assert.throws(() => act({ op: 'kb.create', name: '冲突' }))
  assert.equal(review().archives[0]?.count, 1)
  const restore = act({
    op: 'kb.replace',
    id: external,
    stamp: review().stamp,
    confirmed: true,
    mode: 'restore',
    archive: id,
  })
  assert.equal(restore, id)
  assert.equal(current().length, 1)
  assert.equal(service().knowledgeAccess, 'none')
  assert.equal(shared().length, 0)
  assert.throws(() => libraryScope(home(), service(), [user]))
  act({
    op: 'kb.policy',
    id,
    at: service().at,
    revision: service().policy!.revision,
    scope: 'selected',
    grants: [{ id: user, level: 'read' }],
  })
  assert.equal(
    db.knowledge.read(home(), db.space(user, team).me, { op: 'read', id, doc: first }).content,
    '西区交接数量为 47 件。',
  )
  assert.throws(() => send({ agent, text: '继续使用旧发布' }))
  const newlyBound = create({ library: { id, caps: service().allowed } })
  publish(newlyBound)
  assert.equal((await finish(send({ agent: newlyBound, text: '西区交接数量是多少' }).id)).status, 'done')
  const empty = act({
    op: 'kb.replace',
    mode: 'empty',
    id,
    confirmed: true,
    name: '全新资料',
    stamp: review().stamp,
  })
  assert.equal(service().id, empty)
  assert.deepEqual(service().documents, [])
  assert.equal(current().length, 1)
})
