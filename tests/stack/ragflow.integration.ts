import { allowDestination } from '../fixtures/allow-destination.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Lab, until } from './engine.ts'
import { knowledge } from './ragflow.ts'
import { launch } from './web.ts'
import { emptyConfig } from '@mira/domain/types'

test(
  'RAGFlow 写入两套制度，真实向量检索、按数据集授权、引用原文与隔离生成',
  { timeout: 490000 },
  async (t) => {
    const lab = new Lab(t)
    const rag = await knowledge(lab)
    const rule = '南区门店牛奶库存低于 47 瓶时需要补货。值班店长负责复核。'
    const tag = await rag.create('南区门店补货制度', rule)
    await rag.create('北区门店补货制度', '北区门店牛奶库存低于 96 瓶时需要补货。')
    await until('资料入索引', async () => rag.embedding.count() >= 2, 30000)
    const n = rag.embedding.count()
    t.diagnostic('录入时的向量调用 ' + n + ' · ' + rag.embedding.names.join(','))
    const web = await launch(lab)
    const { act, call, grant, job } = web.api(web.team)
    const source = await act({
      op: 'connector.save',
      kind: 'ragflow',
      name: '南区制度库',
      url: rag.url,
      key: rag.key,
      datasets: [tag],
    })
    await allowDestination((x) => call('egress', x), source, 'search')
    const service = await grant(source)
    const question = '南区门店牛奶库存低于多少瓶时需要补货？'
    await call('knowledge', { op: 'search', id: service.id, question }, 403)
    await act({
      op: 'kb.policy',
      id: service.id,
      scope: 'selected',
      at: web.db.space(web.admin.user, web.team).team.services.find((k) => k.id === service.id)!.at,
      revision: 0,
      wholeConfirmed: true,
      grants: [{ id: web.admin.user, level: 'read' }],
    })
    const raw = await until(
      '索引可查询',
      async () => {
        const result = await fetch(rag.url + '/api/v1/retrieval', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + rag.key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataset_ids: [tag], question, page: 1, page_size: 4, highlight: false }),
        })
        const data = (await result.json()).data
        return data?.chunks?.length ? data : undefined
      },
      45000,
    )
    assert.ok(raw.chunks.every((c: any) => c.dataset_id === tag))
    assert.ok(raw.chunks[0].document_keyword.includes('南区门店补货制度'))
    const params = {
      id: service.id,
      at: web.db.space(web.admin.user, web.team).team.services.find((k) => k.id === service.id)!.at,
      revision: 1,
    }
    const list = await call('knowledge', { op: 'remoteList', ...params })
    assert.equal(list.length, 1)
    assert.equal(list[0].state, 'ready')
    const preview = await call('knowledge', { op: 'remoteDocument', ...params, doc: list[0].id })
    assert.equal(preview.parts[0].content, rule)
    const evidence = await until(
      '检索补货制度',
      async () => {
        const data = await call('knowledge', { op: 'search', id: service.id, question })
        return data.length ? data : undefined
      },
      30000,
    )
    assert.ok(
      rag.embedding.count() > n && rag.embedding.count() >= 3,
      '实际向量数量 ' + rag.embedding.count() + ' · ' + rag.embedding.names.join(','),
    )
    assert.ok(JSON.stringify(evidence).includes('47'))
    assert.ok(!JSON.stringify(evidence).includes('96 瓶'))
    const config = {
      ...emptyConfig('local'),
      name: '制度核对员',
      prompt: '请引用已检索的原文并给出来源。',
      services: [service],
    }
    const id = await act({ op: 'agent.save', config })
    await act({ op: 'agent.publish', id, rev: 1, note: '门店试用', audience: 'team' })
    const answer = await job(await call('jobs', { op: 'send', agent: id, v: 1, text: question }))
    assert.equal(answer.status, 'done', answer.error)
    assert.match(answer.answer, /47/)
    assert.doesNotMatch(answer.answer, /96|北区/)
    assert.ok(answer.evidence?.some((e) => e.name.includes('南区门店补货制度') && e.text.includes(rule)))
    assert.ok(!JSON.stringify(answer).includes(rag.key))
    assert.equal(web.db.runs(web.team)[0].isolation?.state, 'released')
    // Switch the deployed Agent, without touching the binding or copying production data.
    const change = async (backend: string) => {
      const s = web.db.space(web.admin.user, web.team).team.services.find((b) => b.id === service.id)!
      await call(
        'knowledge',
        {
          op: 'switch',
          id: s.id,
          backend,
          source,
          at: s.at,
          revision: s.policy!.revision,
          indexAt: s.index?.at || 0,
          confirmed: true,
          importEmpty: true,
        },
        200,
        'retry-admission',
      )
      const current = web.db.space(web.admin.user, web.team).team
      assert.equal(current.services.find((b) => b.id === s.id)?.index?.active, backend === 'ragflow')
      assert.equal(current.agents.find((a) => a.id === id)?.releases[0].config.services[0].id, s.id)
      const result = await call('knowledge', { op: 'search', id: s.id, question })
      assert.match(JSON.stringify(result), /47/)
      assert.doesNotMatch(JSON.stringify(result), /96 瓶/)
      const rerun = await job(await call('jobs', { op: 'send', agent: id, v: 1, text: question }))
      assert.equal(rerun.status, 'done', rerun.error)
      assert.match(rerun.answer, /47/)
      assert.equal(rerun.evidence?.[0].origin?.doc, result[0].origin.doc)
      assert.equal(rerun.evidence?.[0].origin?.version, result[0].origin.version)
      return result[0].origin
    }
    const local = await change('local')
    const remote = await change('ragflow')
    assert.equal(local.doc, remote.doc)
    assert.equal(local.version, remote.version)
    const current = () =>
      web.db.space(web.admin.user, web.team).team.services.find((b) => b.id === service.id)!
    const member = web.db.onboard()
    const reader = web.api(web.team, member)
    await reader.act({ op: 'team.join', code: await act({ op: 'invite', role: 'member' }) })
    const denied = () => reader.call('knowledge', { op: 'search', id: service.id, question }, 403)
    await denied()
    const access = async (grant: boolean) =>
      act({
        op: 'kb.policy',
        id: service.id,
        at: current().at,
        revision: current().policy!.revision,
        scope: 'selected',
        grants: [
          { id: web.admin.user, level: 'read' },
          ...(grant ? [{ id: member.user, level: 'search', docs: [local.doc] }] : []),
        ],
      })
    await access(true)
    const read = await reader.call('knowledge', { op: 'search', id: service.id, question })
    assert.equal(read[0].origin.doc, local.doc)
    await reader.call('knowledge', { op: 'read', id: service.id, doc: local.doc }, 403)
    const historic = await reader.job(
      await reader.call('jobs', { op: 'send', agent: id, v: 1, text: question }),
    )
    assert.equal(historic.status, 'done', historic.error)
    assert.match(historic.answer, /47/)
    await access(false)
    await denied()
    const old = await reader.call('jobs', { op: 'list', session: historic.session, search: '47' })
    assert.equal(old.items[0].withheld, true)
    assert.equal(old.items[0].evidence.length, 0)
    assert.equal(old.items[0].answer, '')
    await reader.call('jobs', { op: 'send', agent: id, v: 1, text: question }, 403)
    await call('action', { op: 'kb.create', name: '禁止建立第二个知识库' }, 409)
    const localId = service.id
    const localDoc = local.doc
    const target = current
    const switchLocal = (backend: string, expected = 200) =>
      call(
        'knowledge',
        {
          op: 'switch',
          id: localId,
          at: target().at,
          revision: target().policy!.revision,
          indexAt: target().index?.at || 0,
          backend,
          source,
          confirmed: true,
        },
        expected,
      )
    await switchLocal('local')
    await switchLocal('ragflow')
    assert.equal((await call('knowledge', { op: 'search', id: localId, question }))[0].origin.doc, localDoc)
    await switchLocal('local')
    await act({
      op: 'kb.save',
      id: localId,
      doc: localDoc,
      v: 1,
      name: '门店复核',
      content: '新制度要求库存低于 29 瓶补货。',
    })
    await switchLocal('ragflow', 400)
    assert.equal(target().index?.active, false)
    assert.match((await call('knowledge', { op: 'search', id: localId, question }))[0].text, /29/)
    assert.match((await call('knowledge', { op: 'read', id: localId, doc: localDoc, v: 1 })).content, /47/)
    const copySource = await act({
      op: 'connector.save',
      kind: 'ragflow',
      name: '专用索引',
      url: rag.url,
      key: rag.key,
      datasets: [await rag.empty('Mira 专用')],
      allowIndexing: true,
    })
    await allowDestination((x) => call('egress', x), copySource, 'search')
    const copy = () => current().copies?.find((c) => c.doc === localDoc && c.v === 2)
    const stageArgs = (op: string) => ({
      op,
      id: localId,
      doc: localDoc,
      v: 2,
      source: copySource,
      sourceAt: web.db.registry.get(web.team, copySource)!.at,
      at: current().at,
      revision: current().policy!.revision,
      confirmed: true,
      copy: copy()?.id,
      copyAt: copy()?.at,
    })
    await call('knowledge', { ...stageArgs('stage'), confirmed: false }, 400)
    const next = await call('knowledge', stageArgs('stage'))
    assert.equal(next.state, 'parsing', next.reason)
    await call('knowledge', stageArgs('stage'), 400)
    const inspect = () => call('knowledge', stageArgs('inspectIndex'))
    const ready = await until(
      '原生解析索引完成',
      async () => {
        const row = await inspect()
        if (row.state === 'failed' || row.state === 'uncertain') throw Error(row.reason)
        return row.state === 'ready' ? row : undefined
      },
      150000,
      1800,
    )
    assert.ok(ready.chunks >= 1)
    assert.equal(current().index?.active, false)
    await call('knowledge', {
      op: 'switch',
      source: copySource,
      id: localId,
      at: current().at,
      revision: current().policy!.revision,
      indexAt: current().index?.at,
      backend: 'ragflow',
      confirmed: true,
    })
    await call('knowledge', stageArgs('unstage'), 400)
    await until(
      '验证原生解析后只返回当前版本',
      async () => {
        const rows = await call('knowledge', {
          op: 'search',
          id: localId,
          question: '新制度要求库存低于多少瓶补货？',
        })
        if (!rows.length) return false
        assert.equal(rows[0].origin.version, 2)
        assert.match(rows[0].text, /29/)
        assert.doesNotMatch(JSON.stringify(rows), /47 瓶|96 瓶/)
        return true
      },
      45000,
      1500,
    )
    await switchLocal('local')
    await call('knowledge', stageArgs('unstage'))
    assert.equal(copy(), undefined)
    t.diagnostic('通过 Mira 上传、原生解析、回读比对、切换到 v2、阻止重复发送及在用删除、确认回退后清理副本')
    t.diagnostic('本地与 RAGFlow 双向切换、已发布 Agent 重跑、撤权及索引版本不一致时保持原库均通过')
    t.diagnostic('本机 Qwen3-Embedding 已生成 ' + rag.embedding.count() + ' 条向量')
  },
)
