import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Lab, until } from './engine.ts'
import { knowledge } from './ragflow.ts'
import { launch } from './web.ts'
import { emptyConfig } from '../../shared/types.ts'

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
    const service = await grant(source)
    const question = '南区门店牛奶库存低于多少瓶时需要补货？'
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
    t.diagnostic('本机 Qwen3-Embedding 已生成 ' + rag.embedding.count() + ' 条向量')
  },
)
