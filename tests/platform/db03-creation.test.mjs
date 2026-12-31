import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  accept,
  advice,
  authoring,
  begin,
  creation,
  creationFixture,
  creationGrant,
  deliver,
  prepare,
} from './db03-creation.mjs'

test('T64 | creation binds each decision to its own batch and base draft without sending a private draft', async (t) => {
  const { f, provider, read } = await creationFixture(t)
  const { creationId } = begin
  assert.deepEqual(await f.ok(creation + 'start', begin), { creationId, revision: 1, draft: begin.draft })
  await f.reject(409, 'SUBMISSION_CONFLICT', creation + 'start', { ...begin, goal: '换一个任务' })
  for (const [actor, space] of [['reader'], ['admin', 'store'], ['southAdmin']])
    await f.reject(404, 'NOT_VISIBLE', creation + 'read', { creationId }, actor, space)
  const reserved = await f.ok(creation + 'generate', prepare)
  assert.deepEqual(await f.ok(creation + 'generate', prepare), reserved)
  assert.equal(provider.calls.length, 1)
  const sent = await f.ok(creation + 'generate', deliver)
  assert.equal(sent.origin, reserved.origin)
  assert.equal(provider.calls.at(-1).origin, sent.origin)
  assert.equal(provider.calls.length, 2)
  assert.deepEqual(await f.ok(creation + 'generate', deliver), sent)
  assert.equal(provider.calls.length, 2)
  assert.equal(provider.calls.at(-1).request.tools, undefined)
  assert.deepEqual((await read()).suggestions, advice)
  await f.reject(400, 'INVALID_REQUEST', creation + 'accept', { ...accept, title: '不可信' })
  await f.reject(400, 'INVALID_REQUEST', creation + 'accept', { ...accept, rejected: ['title'] })
  await f.reject(409, 'REVISION_CONFLICT', creation + 'accept', { ...accept, batch: 1 })
  const simultaneous = await Promise.all([
    f.call(creation + 'accept', accept),
    f.call(creation + 'accept', { ...accept, requestId: 'other' }),
  ])
  assert.deepEqual(simultaneous.map((r) => r.status).sort(), [200, 409])
  const title = simultaneous.find((r) => r.status === 200).body
  const original = simultaneous[0].status === 200 ? accept : { ...accept, requestId: 'other' }
  assert.deepEqual(title.draft, { ...authoring, revision: 1 })
  assert.deepEqual((await read()).suggestions, { prompt: advice.prompt })
  const saved = await f.ok('/api/v1/agents/draft', authoring)
  const manual = { title: advice.title, config: { ...saved.config, prompt: '手工保留的私稿内容' } }
  await f.ok('/api/action', {
    ...manual,
    ...authoring,
    action: 'agent.save',
    requestId: 'manual',
    expectedRevision: 1,
  })
  await f.start()
  assert.deepEqual(await f.ok(creation + 'accept', original), title)
  await f.reject(409, 'SUBMISSION_CONFLICT', creation + 'accept', { ...original, accepted: ['prompt'] })
  assert.equal((await read()).state, 'changed')
  assert.equal((await read()).suggestions, undefined)
  await f.reject(409, 'REVISION_CONFLICT', creation + 'accept', {
    ...accept,
    requestId: 'stale',
    accepted: ['prompt'],
    draftRevision: 1,
    expectedRevision: 4,
  })
  const revise = {
    requestId: 'revise',
    creationId,
    goal: begin.goal,
    forbidden: begin.forbidden,
    expectedRevision: 4,
  }
  await f.reject(409, 'REVISION_CONFLICT', creation + 'revise', { ...revise, draftRevision: 1 })
  await f.ok(creation + 'revise', { ...revise, draftRevision: 2 })
  await f.ok(creation + 'generate', { ...prepare, requestId: 'again', expectedRevision: 5 })
  await f.ok(creation + 'generate', { ...deliver, requestId: 'deliver2', expectedRevision: 6, batch: 6 })
  const latest = await read()
  assert.equal(latest.state, 'completed')
  assert.deepEqual(latest.confirmed.sort(), ['prompt', 'title'])
  assert.equal(latest.suggestions, undefined)
  assert.equal(provider.calls.length, 3)
  assert.ok(!JSON.stringify(provider.calls).includes(manual.config.prompt))
  assert.deepEqual(await f.ok('/api/v1/agents/draft', authoring), { ...manual, revision: 2 })
  await f.ok('/api/action', {
    ...authoring,
    action: 'agent.delete',
    requestId: 'archive',
    expectedRevision: 2,
  })
  await f.reject(404, 'NOT_VISIBLE', creation + 'accept', original)
  await f.reject(404, 'NOT_VISIBLE', creation + 'read', { creationId })
})

test('T64 | grant changes, private drafts, arbitrary fields and malformed suggestions cannot authorize a write', async (t) => {
  const { f, provider, read, grantCreation } = await creationFixture(t, { grant: false })
  await f.reject(400, 'INVALID_REQUEST', creation + 'start', { ...begin, goal: 'Bearer abcdefghijklmnop' })
  await f.reject(400, 'INVALID_REQUEST', creation + 'start', {
    ...begin,
    draft: { ...begin.draft, config: {} },
  })
  await f.ok('/api/action', {
    ...authoring,
    action: 'agent.save',
    expectedRevision: 0,
    requestId: 'draft',
    title: '人工原稿',
    config: { tools: [] },
  })
  const input = { ...begin, draft: { ...authoring, revision: 1 } }
  await f.reject(403, 'FORBIDDEN', creation + 'start', input, 'reader')
  await f.ok(creation + 'start', input)
  await f.reject(403, 'FORBIDDEN', creation + 'generate', prepare)
  assert.equal(provider.calls.length, 1)
  await grantCreation()
  await f.ok(creation + 'generate', prepare)
  await f.ok(creation + 'generate', deliver)
  const first = await f.ok(creation + 'accept', { ...accept, draftRevision: 1, accepted: ['prompt'] })
  assert.equal(first.draft.revision, 2)
  const rejected = await f.ok(creation + 'accept', {
    ...accept,
    requestId: 'discard',
    draftRevision: 2,
    expectedRevision: 4,
    accepted: [],
    rejected: ['title'],
  })
  assert.equal(rejected.draft.revision, 2)
  assert.equal((await read()).state, 'completed')
  await f.start()
  assert.deepEqual(await f.ok('/api/v1/agents/draft', authoring), {
    title: '人工原稿',
    config: {
      tools: [],
      prompt: advice.prompt,
      brief: {
        source: { creationId: begin.creationId, batch: 2 },
        instructions: '',
        questions: [],
        schedule: 'manual',
        forbidden: begin.forbidden,
        restrictions: ['stock.submit', 'stock.cancel', 'procurement.fulfill'],
      },
    },
    revision: 2,
  })
  for (const [number, data] of [
    { ...advice, tools: ['unapproved'] },
    { title: 'Bearer abcdefghijklmnop' },
    { title: '一项安全建议' },
  ].entries()) {
    const revision = 5 + number * 2
    provider.state.response = JSON.stringify(data)
    await f.ok(creation + 'generate', {
      ...prepare,
      requestId: 'prepare-' + number,
      expectedRevision: revision,
    })
    await f.ok(creation + 'generate', {
      ...deliver,
      requestId: 'send-' + number,
      expectedRevision: revision + 1,
      batch: revision + 1,
    })
    if (number === 2) break
    assert.equal((await read()).state, 'failed')
    assert.equal((await read()).suggestions, undefined)
  }
  assert.deepEqual((await read()).suggestions, { title: '一项安全建议' })
  await f.ok('/api/v1/connections/revoke', {
    ...creationGrant,
    expectedRevision: 1,
    requestId: 'revoke-creation',
  })
  assert.equal((await read()).suggestions, undefined)
  await f.reject(403, 'FORBIDDEN', creation + 'accept', {
    ...accept,
    requestId: 'lost',
    expectedRevision: 11,
    batch: 10,
    draftRevision: 2,
  })
  assert.equal((await f.ok('/api/v1/agents/draft', authoring)).revision, 2)
})

test('T64 | shared progress enforces target rights, membership lifetime and fresh authorization before send', async (t) => {
  const { f, provider, read } = await creationFixture(t)
  const skill = {
    kind: 'skill',
    creationId: 'skill',
    requestId: 'skill',
    goal: '校验日期',
    forbidden: '禁止执行',
  }
  await f.reject(403, 'FORBIDDEN', creation + 'start', skill, 'reader')
  await f.reject(503, 'CAPABILITY_UNAVAILABLE', creation + 'start', { ...skill, kind: 'mcp' })
  await f.ok(creation + 'start', skill)
  await f.reject(503, 'CAPABILITY_UNAVAILABLE', creation + 'generate', { ...prepare, creationId: 'skill' })
  await f.ok(creation + 'revise', {
    creationId: 'skill',
    requestId: 'revise',
    expectedRevision: 1,
    goal: '校验工作日',
    forbidden: skill.forbidden,
  })
  assert.equal((await read('skill')).goal, '校验工作日')
  await f.ok(creation + 'cancel', { creationId: 'skill', requestId: 'close', expectedRevision: 2 })
  await f.reject(409, 'REVISION_CONFLICT', creation + 'revise', {
    creationId: 'skill',
    requestId: 'late',
    expectedRevision: 3,
    goal: '过期',
    forbidden: '',
  })
  const { creationId } = begin
  await f.ok(creation + 'start', begin, 'reader')
  const member = { spaceId: 'sales', actor: 'reader' }
  await f.ok('/api/v1/spaces/remove', { ...member, expectedRevision: 1, requestId: 'remove' })
  await f.ok('/api/v1/spaces/add', { ...member, expectedRevision: 2, requestId: 'rejoin' })
  await f.reject(404, 'NOT_VISIBLE', creation + 'read', { creationId }, 'reader', 'sales')
  await f.reject(409, 'SUBMISSION_CONFLICT', creation + 'start', begin, 'reader', 'sales')
  await f.ok(creation + 'start', begin)
  await f.ok(creation + 'generate', prepare)
  await f.ok('/api/v1/connections/revoke', { ...creationGrant, expectedRevision: 1, requestId: 'lost' })
  await f.reject(403, 'FORBIDDEN', creation + 'generate', deliver)
  await f.ok(creation + 'cancel', { creationId, requestId: 'stop', expectedRevision: 2 })
  assert.equal((await read()).call.billing, 'released')
  assert.equal(provider.calls.length, 1)
})
