import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Lab } from './engine.ts'
import { launch } from './web.ts'
import { contextForge } from './forge.ts'
import { emptyConfig } from '../../shared/types.ts'

test(
  'ContextForge 发现真实 MCP 服务并发布虚拟服务，Web 团队按能力授权并核对库存',
  { timeout: 360000 },
  async (t) => {
    const lab = new Lab(t)
    const { url, access, upstream, key, admin } = await contextForge(lab, t)
    const web = await launch(lab)
    const { act, call: send, grant, job } = web.api(web.team)
    const src = await act({ op: 'connector.save', kind: 'mcp', name: '商品网关', url, key: access })
    const cap = await grant(src)
    assert.equal(cap.caps.length, 1)
    const config = {
      ...emptyConfig('local'),
      name: '商品核对',
      prompt: '回复查询到的货号和库存数量，保留数字。',
      services: [cap],
    }
    const id = await act({ op: 'agent.save', config })
    await act({ op: 'agent.publish', id, rev: 1, audience: 'team', note: '首次发布' })
    const req = {
      op: 'send',
      agent: id,
      v: 1,
      text: '查询 C58 的库存。',
      operation: { service: cap.id, cap: cap.caps[0], args: { code: 'C58' } },
    }
    await send('jobs', req, 400)
    assert.equal(upstream.calls.length, 0)
    const item = await job(await send('jobs', { ...req, confirmed: true }))
    assert.equal(item.status, 'done', item.error)
    assert.ok(item.answer.includes('61'))
    assert.deepEqual(upstream.calls, [{ subject: 'sample', code: 'C58', allowed: true }])
    assert.ok(![key, admin, access].some((value) => JSON.stringify(item).includes(value)))
    assert.ok(web.db.runs(web.team)[0].isolation?.harnessCompleted)
  },
)
