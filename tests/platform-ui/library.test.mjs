import assert from 'node:assert/strict'
import test from 'node:test'
import { enterpriseClient } from '../../apps/web/src/utils/request/enterprise.ts'
import {
  retrieve,
  products,
  canManage,
  sameBinding,
} from '../../apps/web/src/modules/resources/knowledge/enterprise.ts'

test('原工作台的请求只携带当前用户与团队，换团队、撤权或卸载后丢弃迟到结果', async () => {
  for (const change of ['team', 'role', 'user', 'scope', 'logout', 'close']) {
    let state = {
      me: { id: 'u' },
      role: 'owner',
      team: { id: 'w' },
      enterprise: { enabled: true, scope: 's' },
    }
    const stop = Promise.withResolvers()
    const client = enterpriseClient(
      () => state,
      async (path, params, identity, signal) => {
        assert.equal(path, 'enterprise')
        assert.equal(identity, 'u')
        assert.deepEqual(params, { team: 'w', scope: 's', route: 'knowledge/status', body: {} })
        assert.equal(signal.aborted, false)
        return stop.promise
      },
    )
    const result = client.request('knowledge/status')
    if (change === 'close') client.close()
    if (change === 'team') state.team.id = 'foreign'
    if (change === 'role') state.role = 'member'
    if (change === 'user') state.me.id = 'other'
    if (change === 'scope') state.enterprise.scope = 'next'
    if (change === 'logout') state = undefined
    stop.resolve({ items: ['protected'] })
    await assert.rejects(result)
    await assert.rejects(client.request('knowledge/status'))
  }
})

test('只展示本次授权复核的引用，任何一条失效均不交付旧片段', async () => {
  const status = { state: 'ready', provider: 'ragflow', revision: 2, bindingId: 'original', canBrowse: true }
  assert.deepEqual(Object.keys(products), ['ragflow', 'dify', 'fastgpt'])
  assert.equal(canManage({ admin: true }, status), true)
  assert.equal(canManage({ admin: false }, status), false)
  assert.equal(canManage({ admin: true }, { ...status, canManage: false }), false)
  for (const change of [
    { revision: 3 },
    { canBrowse: undefined },
    { canSearch: false },
    { title: 'new' },
    { bindingId: 'other' },
    { canManage: false },
    { state: 'offline' },
  ])
    assert.equal(sameBinding(status, { ...status, ...change }), false)
  const ctl = new AbortController()
  const fn = async (route, input, signal) => {
    assert.equal(signal, ctl.signal)
    if (route === 'knowledge/search') {
      assert.deepEqual(input, { query: '请假', expectedRevision: 2 })
      return {
        items: [
          { citationId: '1', text: 'old' },
          { citationId: '2', text: 'old' },
        ],
      }
    }
    assert.equal(route, 'knowledge/citation')
    return { citationId: input.citationId, text: 'verified' }
  }
  const items = await retrieve(fn, status, '  请假 ', ctl.signal)
  assert.deepEqual(
    items.map((x) => x.text),
    ['verified', 'verified'],
  )
  await assert.rejects(
    retrieve(
      async (...args) => {
        if (args[1].citationId === '2') throw Error('revoked')
        return fn(...args)
      },
      status,
      '请假',
      ctl.signal,
    ),
    /revoked/,
  )
})

test('工作台离线显示恢复提示，保持服务端权限错误，不自动重放提交', async () => {
  const state = {
    me: { id: 'u' },
    role: 'owner',
    team: { id: 'w' },
    enterprise: { enabled: true, scope: 's' },
  }
  const denied = Object.assign(new Error('无权限'), { status: 403 })
  let attempts = 0
  const client = enterpriseClient(
    () => state,
    async () => {
      if (++attempts === 1) throw TypeError('Failed to fetch')
      throw denied
    },
  )
  await assert.rejects(client.request('knowledge/bind'), { status: 503, message: /连接中断/ })
  assert.equal(attempts, 1)
  await assert.rejects(client.request('knowledge/status'), (err) => err === denied)
  client.close()
})
