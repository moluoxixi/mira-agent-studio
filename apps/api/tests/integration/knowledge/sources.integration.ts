import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchLibrary } from '../../../src/modules/knowledge/knowledge.ts'
import { egressApi } from '../../../src/modules/connections/egress.ts'
import { allowDestination } from '../../../../../tests/fixtures/allow-destination.ts'
import { fixture, denied } from '../../helpers/workspace.ts'
import { libraryGrant, providerProfile } from '@mira/domain/knowledge'
import type { Action } from '@mira/domain/types'

test('查询型外部库不推断资料权限，接入人未授权、撤权和连接变更都在发出查询前终止', async (t) => {
  const { db, user, team, act, state, invite } = fixture(t)
  const reader = invite('member'),
    stranger = invite('editor')
  const connection: Action = {
    op: 'connector.save',
    kind: 'knowledge-api',
    name: '制度服务',
    url: 'https://kb.example.test/v1/search',
    key: 'test-only-key',
  }
  const source = act(connection)
  assert.equal(state().sources.find((k) => k.id === source)?.type, 'external')
  const id = act({ op: 'kb.attach', source, confirmed: true })
  await allowDestination((x) => egressApi(db, user, { team, ...x }), source, 'search')
  const service = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const right = (who: string) => libraryGrant(service(), db.space(who, team).me).level
  assert.equal(right(user), 'none')
  assert.equal(providerProfile(service()).browse, false)
  assert.throws(
    () =>
      act({
        op: 'kb.policy',
        scope: 'selected',
        id,
        at: service().at,
        revision: service().policy!.revision,
        grants: [{ id: user, level: 'read' }],
        wholeConfirmed: true,
      }),
    /整库检索/,
  )
  assert.equal(right(user), 'none')
  assert.equal(right(stranger), 'none')
  const access = (ids: string[], wholeConfirmed = true) =>
    act({
      op: 'kb.policy',
      scope: 'selected',
      id,
      at: service().at,
      revision: service().policy!.revision,
      grants: ids.map((id) => ({ id, level: 'search' })),
      wholeConfirmed,
    })
  const ask = (actor: string) =>
    searchLibrary(
      db,
      db.space(actor, team).team,
      service(),
      db.identity(actor, team),
      [actor],
      '纸袋每月限额',
      AbortSignal.timeout(2000),
      true,
    )
  const initial = globalThis.fetch
  t.after(() => {
    globalThis.fetch = initial
  })
  let calls = 0
  let revoke = false
  globalThis.fetch = async (input, init) => {
    calls++
    const req = new Request(input, init)
    assert.equal(req.url, connection.url)
    assert.equal(req.method, 'POST')
    assert.deepEqual(await req.json(), { version: 1, query: '纸袋每月限额', limit: 4 })
    if (revoke) access([])
    return Response.json({
      version: 1,
      items: [{ documentId: 'd1', chunkId: 'part-2', title: '纸袋政策', text: '每月 186 个', score: 0.9 }],
    })
  }
  assert.throws(() => access([user], false), /确认/)
  await assert.rejects(ask(user), denied)
  await assert.rejects(ask(reader), denied)
  access([reader])
  await assert.rejects(ask(stranger), denied)
  await assert.rejects(ask(user), denied)
  assert.equal(calls, 0)
  const result = await ask(reader)
  assert.equal(result[0].text, '每月 186 个')
  assert.equal(result[0].origin?.doc, 'd1')
  assert.equal(result[0].origin?.external, source + '@' + service().at)
  assert.equal(right(reader), 'search')
  revoke = true
  await assert.rejects(ask(reader), denied)
  await assert.rejects(ask(reader), denied)
  assert.equal(calls, 2)
  access([reader])
  act({ ...connection, id: source, at: db.registry.get(team, source)!.at, key: 'changed-test-key' })
  assert.equal(right(reader), 'none')
  await assert.rejects(ask(reader), denied)
  assert.equal(calls, 2)
})

test('目录、标签、停用、回收站、换版和批量操作按文档授权及版本生效', (t) => {
  const { db, user, team, act, state, invite } = fixture(t)
  const who = invite('member')
  const id = act({ op: 'kb.create', name: '全员制度' })
  const master = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const visible = () => state(who).team.services.find((s) => s.id === id)!
  const folder = (name: string, parent?: string) =>
    act({ op: 'kb.folder', id, at: master().at, name, parent })
  const top = folder('门店'),
    sub = folder('交接', top),
    other = folder('财务')
  assert.throws(
    () => act({ op: 'kb.folder', id, at: master().at, name: '门店', folder: top, parent: sub }),
    /自身/,
  )
  const item = act({ op: 'kb.save', id, folder: sub, name: '交接.md', content: '纸袋每月 186 个' })
  const privateItem = act({
    op: 'kb.save',
    id,
    folder: other,
    name: '利润.xlsx',
    content: '纸袋收益 7125 元',
  })
  const edit = (action: string, options: object = {}, docs = [item]) =>
    act({
      op: 'kb.documents',
      id,
      at: master().at,
      action,
      docs: docs.map((id) => ({ id, v: 1 })),
      ...options,
    })
  const hits = () => db.knowledge.search(db.space(who, team).team, id, '纸袋', [who])
  act({
    op: 'kb.policy',
    id,
    at: master().at,
    scope: 'selected',
    revision: 0,
    grants: [
      { id: user, level: 'read' },
      { id: who, level: 'read', docs: [item] },
    ],
  })
  assert.deepEqual(
    visible().folders?.map((d) => d.id),
    [top, sub],
  )
  assert.equal(visible().documents?.length, 1)
  assert.equal(hits().length, 1)
  edit('tags', { tags: ['门店', '月度'] })
  assert.deepEqual(visible().documents?.[0].tags, ['门店', '月度'])
  assert.throws(() => edit('archive'), /确认/)
  assert.throws(() => edit('move', { folder: top }, [item, item]), /重复/)
  assert.throws(() => edit('move', { folder: top }, [item, 'lost']))
  assert.equal(visible().documents![0].folder, sub)
  edit('disable', { confirmed: true })
  assert.equal(hits().length, 0)
  edit('move', { folder: top }, [item, privateItem])
  assert.deepEqual(
    visible().folders?.map((d) => d.id),
    [top],
  )
  edit('archive', { confirmed: true })
  assert.equal(visible().documents?.length, 0)
  assert.equal(hits().length, 0)
  edit('restore')
  assert.equal(hits().length, 0)
  edit('enable')
  edit('rebuild')
  assert.equal(hits()[0].origin?.doc, item)
  act({ op: 'kb.save', id, doc: item, v: 1, name: '交接.md', content: '纸袋每月 73 个' })
  assert.throws(() => edit('disable', { confirmed: true }), /换版/)
  assert.equal(visible().documents?.[0].folder, top)
  assert.equal(hits()[0].origin?.version, 2)
  assert.doesNotMatch(JSON.stringify(hits()), /7125|186/)
  const read = (v: number) =>
    db.knowledge.read(db.space(who, team).team, db.space(who, team).me, { op: 'read', id, doc: item, v })
  assert.equal(read(1).parts?.[0], '纸袋每月 186 个')
  assert.equal(read(2).parts?.[0], '纸袋每月 73 个')
})
