import { stockBinding } from '../platform/db03-tool-samples.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { backends, workspace } from './workbench.mjs'
import { browser, random } from './support.mjs'
import { candidate } from '../platform/db03-journey.mjs'

for (const backend of backends)
  test(backend + ' 发布复核、网关管理与仓储业务审批分别核权，复核重放不触发执行', async (t) => {
    const password = random()
    const { s, post, b, base, login, f } = await workspace(t, backend, {
      tools: [stockBinding('stock_lookup')],
      accounts: [
        {
          id: 'reviewer',
          name: '发布复核员',
          password,
          clients: ['workbench'],
          actions: ['app.enter', 'agents.decide'],
        },
      ],
    })
    const { reviewId, digest } = await candidate(f, { agentId: 'other', draftId: 'another' })
    const decision = { requestId: random(), reviewId, digest, expectedRevision: 1, decision: 'approved' }
    assert.equal((await b.go(await login())).status, 303)
    assert.equal((await post('v1/agents/decide', decision)).status, 403)
    const reviewer = browser()
    const api = (path, body = {}) => reviewer.go(base + '/api/' + path, body, {}, true)
    const callback = await reviewer.login((await api('oidc')).data.url, 'reviewer', password)
    assert.equal((await reviewer.go(callback.href)).status, 303)
    assert.equal((await api('v1/enterprise/policy', { op: 'probe', requestId: random() })).status, 403)
    assert.equal((await api('v1/enterprise/catalog')).status, 403)
    const first = await api('v1/agents/decide', decision)
    assert.equal(first.status, 200, JSON.stringify(first.data))
    assert.deepEqual((await api('v1/agents/decide', decision)).data, first.data)
    assert.equal(
      (
        await api('v1/agents/publish', {
          reviewId,
          digest,
          expectedRevision: first.data.revision,
          requestId: random(),
        })
      ).status,
      403,
    )
    assert.equal(s.count('dispatch'), 0)
    assert.equal(s.count('applications'), 0)
  })

import { orderFlow, outboundForm } from './onboarding.mjs'
test('T58 中性写工具必须绑定两名独立审批人、最终数量、当前范围与路由', async (t) => {
  const { s, order, ok, vote, invoke, service } = await orderFlow(t, { backend: 'hono' })
  const tool = service.tools[0]
  assert.equal(tool.action, 'stock.submit')
  assert.equal(tool.title, '查看库存')
  assert.equal(tool.annotations.readOnlyHint, false)
  assert.equal(tool.policy.reviews, 2)
  const disguised = await ok('verifyTools', { ...outboundForm({ effect: 'read' }), expectedRevision: 1 })
  assert.equal(disguised.state, 'blocked')
  assert.equal((await vote('admin', 0)).status, 403)
  assert.equal((await invoke()).status, 403)
  const requestId = random()
  const accepted = await vote('reader', 0, order, 'approved', requestId)
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  assert.deepEqual(await vote('reader', 0, order, 'approved', requestId), accepted)
  assert.equal((await vote('reader', 1)).status, 403)
  assert.equal((await invoke()).status, 403)
  assert.equal((await vote('reviewer', 1, { ...order, args: { ...order.args, quantity: 2 } })).status, 409)
  assert.equal((await vote('reviewer', 1)).body.votes, 2)
  for (const change of [
    { scope: 'other' },
    { routeRevision: 9 },
    { grantRevision: 2 },
    { routeDigest: random() },
    { fields: ['sku'] },
    { policy: { ...order.registration.policy, effect: 'read', reviews: 1 } },
    { forbidden: ['stock.submit'] },
  ]) {
    assert.ok((await invoke({ registration: { ...order.registration, ...change } })).status >= 400)
  }
  assert.equal((await invoke({ args: { ...order.args, quantity: 2 } })).status, 409)
  assert.equal((await invoke({ intentRef: random() })).status, 409)
  assert.equal((await invoke({ intentExpires: 1 })).status, 403)
  assert.equal(s.count('dispatch'), 0)
  assert.equal(s.count('applications'), 0)
})
