import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, denied } from '../../helpers/workspace.ts'
import { indexCopy } from '../../../src/modules/knowledge/index-copies.ts'
import { switchIndex } from '../../../src/modules/knowledge/knowledge-index.ts'
import { searchLibrary } from '../../../src/modules/knowledge/knowledge.ts'

test('索引回执中断后按副本核对，片段未到齐、内容不符和禁用文件均不会进入正在使用的索引', async (t) => {
  const { db, user, team, act, invite } = fixture(t)
  const other = invite('editor')
  const source = act({
    op: 'connector.save',
    kind: 'ragflow',
    url: 'https://data.example.test',
    key: 'test-key',
    name: '专用索引',
    datasets: ['d1'],
    allowIndexing: true,
  })
  assert.throws(() => act({ op: 'kb.attach', confirmed: true, source }), /专用索引/)
  const id = act({ op: 'kb.create', name: '门店资料' })
  const body = '纸袋每月上限 186 个'
  const doc = act({ op: 'kb.save', id, name: '门店.md', content: body })
  const service = () => db.space(user, team).team.services.find((k) => k.id === id)!
  const copy = () => service().copies?.[0]
  const sourceAt = db.registry.get(team, source)!.at
  const args = (op: string) => ({
    op,
    team,
    id,
    doc,
    v: 1,
    source,
    sourceAt,
    at: service().at,
    revision: 0,
    confirmed: true,
    copy: copy()?.id,
    copyAt: copy()?.at,
  })
  const run = (op: string, as = user) => indexCopy(db, as, args(op), AbortSignal.timeout(3000), () => {})
  const send = () =>
    switchIndex(
      db,
      user,
      { ...args('switch'), indexAt: service().index?.at || 0, backend: 'ragflow' },
      () => {},
    )
  let name = '',
    total = 0
  const initial = globalThis.fetch
  t.after(() => {
    globalThis.fetch = initial
  })
  let parts: object[] = []
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    if (req.method === 'POST') {
      total++
      const file = (await req.formData()).get('file') as File
      name = file.name
      assert.equal(await file.text(), body)
      throw Error('connection lost after upload')
    }
    assert.equal(req.method, 'GET')
    if (req.url.includes('/chunks?'))
      return Response.json({ code: 0, data: { chunks: parts, total: parts.length } })
    const docs = name ? [{ id: 'remote', name, dataset_id: 'd1', run: 'DONE', chunk_count: 1 }] : []
    return Response.json({ code: 0, data: { docs, total: docs.length } })
  }
  await assert.rejects(run('stage', other), denied)
  assert.equal(total, 0)
  assert.equal((await run('stage'))?.state, 'uncertain')
  assert.match(name, /^mira_.+_v1.txt$/)
  await assert.rejects(run('stage'), /重复上传/)
  assert.equal(total, 1)
  assert.equal((await run('inspectIndex'))?.state, 'parsing')
  await assert.rejects(send(), /请先为全部/)
  parts = [{ id: 'row-1', content: '另一份无关的文档' }]
  assert.equal((await run('inspectIndex'))?.state, 'failed')
  assert.equal(!!service().index?.active, false)
  parts = [{ id: 'row-1', content: body }]
  assert.equal((await run('inspectIndex'))?.state, 'ready')
  assert.equal(total, 1)
  await send()
  assert.equal(service().index?.active, true)
  assert.equal(service().index?.documents[0].remote, 'remote')
  await assert.rejects(run('unstage'), /正在使用/)
  act({
    op: 'kb.documents',
    id,
    at: service().at,
    action: 'disable',
    confirmed: true,
    docs: [{ id: doc, v: 1 }],
  })
  const result = await searchLibrary(
    db,
    db.space(user, team).team,
    service(),
    db.identity(user, team),
    [user],
    '纸袋',
    AbortSignal.timeout(500),
  )
  assert.deepEqual(result, [])
  assert.equal(total, 1)
})
