import assert from 'node:assert/strict'
import { test } from 'node:test'
import { db03Fixture } from './db03-fixture.mjs'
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
import { allow, candidate, journey, readyRelease } from './db03-journey.mjs'
import {
  businessPermissions,
  connectionsPath as c,
  modelDraft,
  modelsPath as m,
  modelServer,
  prepareModel,
  probe,
} from './db03-model-helper.mjs'

test('T04 | model impact counts open bindings before the first chat, jobs and pending candidates without exposing private work', async (t) => {
  const { f, provider } = await journey(t, {
    capabilities: ['jobs', 'staff'],
    setup: (fixture) => allow(fixture, 'reader', 'models', 'impact'),
  })
  const target = { id: 'basic', version: 1 }
  const { basisId } = await readyRelease(f)
  await candidate(f, { agentId: 'another', draftId: 'pending' })
  const calls = provider.calls.length
  const before = await f.ok(m + 'impact', target)
  assert.equal(before.dependencies.releases, 1)
  assert.equal(before.dependencies.deployments, 1)
  assert.equal(before.dependencies.candidates, 1)
  assert.equal(before.dependencies.jobs, 0)
  assert.equal(before.dependencies.plans, 0)
  assert.equal(before.dependencies.pilots, 0)
  assert.equal(before.dependencies.pending, 0)
  assert.equal(before.dependencies.heldE8, 0)
  assert.equal(
    before.items.some((row) => row.purpose === 'chat'),
    false,
  )
  const { jobId } = await f.ok('/api/jobs', {
    agentId: 'clerk',
    basisId,
    submissionId: 'ask',
    text: '应保持私密的问题',
  })
  const result = await f.ok(m + 'impact', target)
  assert.equal(result.dependencies.jobs, 1)
  assert.equal(result.dependencies.waiting, 0)
  assert.ok(!JSON.stringify(result).includes(jobId))
  assert.ok(!JSON.stringify(result).includes('应保持私密'))
  const limited = await f.ok(m + 'impact', target, 'reader')
  assert.equal(limited.dependencies.jobs, 1)
  assert.equal(Object.hasOwn(limited.dependencies, 'candidates'), false)
  assert.equal(Object.hasOwn(limited.dependencies, 'heldE8'), false)
  assert.ok(!JSON.stringify(limited).includes(jobId))
  await f.reject(403, 'FORBIDDEN', m + 'impact', target, 'reviewer')
  await f.ok(m + 'draft', { ...modelDraft, requestId: 'v2', expectedRevision: 1 })
  const other = await f.ok(m + 'impact', { ...target, version: 2 })
  assert.ok(Object.values(other.dependencies).every((count) => count === 0))
  assert.equal(provider.calls.length, calls)
})

test('T31 | an apparently divisible model maximum cannot authorize a different unit price or unit', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['model'] })
  businessPermissions(f)
  const { calls } = await modelServer(t, f)
  const price = {
    purpose: 'model.probe',
    revision: 1,
    unit: 'token',
    rateE8: 2,
    source: 'local',
    currency: 'CNY',
    validFrom: 0,
    validUntil: Date.now() + 600000,
  }
  f.config.tenants[0].prices = [price]
  await f.start()
  await prepareModel(f, { publish: false })
  const reject = async () => {
    await f.reject(503, 'PRICE_UNAVAILABLE', m + 'probe', probe)
    assert.equal(calls.length, 0)
    const balance = await f.ok('/api/v1/budget/balance')
    assert.equal(balance.spentE8 + balance.heldE8, 0)
  }
  await reject()
  await f.stop()
  price.unit = 'request'
  price.rateE8 = 1
  await f.start()
  await reject()
  await f.stop()
  price.unit = 'token'
  await f.start()
  assert.equal((await f.ok(m + 'probe', probe)).state, 'verified')
  assert.equal(calls.length, 1)
  assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, 10)
})

test('T04/T21 | offline checks do not send, bounded generation on pinned versions, default and rotation', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['model'] })
  businessPermissions(f)
  const { calls } = await modelServer(t, f)
  await f.start()
  await f.reject(403, 'FORBIDDEN', c + 'register', { id: 'x', requestId: 'bad' }, 'reader')
  await f.reject(400, 'INVALID_REQUEST', c + 'register', {
    id: 'x',
    requestId: 'bad',
    ref: 'provider-a',
    expectedRevision: 0,
    url: 'unknown',
  })
  await prepareModel(f, { publish: false })
  assert.equal((await f.ok(m + 'check', { id: 'basic', version: 1 })).state, 'draft')
  await f.reject(409, 'PROBE_REQUIRED', m + 'publish', { ...probe, runId: 'untrusted' })
  assert.equal(calls.length, 0)
  const first = await f.ok(m + 'probe', probe)
  assert.equal(first.state, 'verified')
  assert.deepEqual(await f.ok(m + 'probe', probe), first)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].valid, true)
  assert.equal(calls[0].request.max_tokens, 16)
  assert.equal(calls[0].request.tools, undefined)
  assert.equal(calls[0].request.messages.length, 1)
  assert.equal(calls[0].request.model, modelDraft.model)
  assert.ok(calls[0].origin)
  assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, 10)
  await f.ok(m + 'publish', { ...probe, runId: first.runId })
  await f.reject(409, 'MODEL_INACTIVE', m + 'setDefault', { ...probe, settingsRevision: 1 })
  await f.ok(m + 'enable', probe)
  await f.ok(m + 'setDefault', { ...probe, settingsRevision: 1 })
  const rotated = await f.ok(c + 'rotate', {
    id: 'inference',
    ref: 'provider-b',
    requestId: 'rotated',
    expectedRevision: 1,
  })
  assert.equal(rotated.revision, 2)
  const visible = await f.ok(m + 'list')
  assert.equal(visible.items[0].connectionRevision, 1)
  assert.equal(visible.defaultModel.id, 'basic')
  assert.ok(!JSON.stringify(visible).includes(f.env.MODEL_LOCAL_FIXTURE))
  await f.ok(m + 'draft', { ...modelDraft, requestId: 'new', expectedRevision: 1, connectionRevision: 2 })
  await f.reject(409, 'PROBE_REQUIRED', m + 'publish', {
    ...probe,
    requestId: 'new',
    expectedRevision: 2,
    runId: first.runId,
  })
  await f.ok(m + 'disable', probe)
  assert.equal((await f.ok(m + 'list')).defaultModel, null)
  await f.stop()
  await f.start()
  assert.equal((await f.ok(m + 'list')).items.length, 2)
  assert.equal(calls.length, 1)
})

for (const [name, response, outcome] of [
  ['empty', '', 'failed'],
  ['lost', null, 'unknown'],
  ['no budget', 'OK', 'blocked'],
]) {
  test('T21 | ' + name + ' cannot establish proof or trigger a second delivery', async (t) => {
    const f = await db03Fixture(t, { capabilities: ['model'] })
    businessPermissions(f)
    if (outcome === 'blocked') f.config.tenants[0].budgetE8 = 0
    const { calls } = await modelServer(t, f, { kind: 'openai', response })
    await f.start()
    await prepareModel(f, { publish: false })
    if (outcome === 'blocked') {
      await f.reject(429, 'BUDGET_EXCEEDED', m + 'probe', probe)
      assert.equal(calls.length, 0)
      return
    }
    const result = await f.ok(m + 'probe', probe)
    assert.equal(result.state, outcome)
    await f.stop()
    await f.start()
    assert.deepEqual(await f.ok(m + 'probe', probe), result)
    assert.equal(calls.length, 1)
    assert.equal((await f.ok('/api/v1/budget/balance')).heldE8 > 0, outcome === 'unknown')
    const impact = await f.ok(m + 'impact', { id: 'basic', version: 1 })
    assert.deepEqual(impact.dependencies, {
      pending: outcome === 'unknown' ? 1 : 0,
      heldE8: outcome === 'unknown' ? 8192 : 0,
    })
  })
}

test('T21 | revocation during generation settles once and suppresses proof', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['model'] })
  businessPermissions(f)
  const { calls, state } = await modelServer(t, f)
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  state.pause = () => {
    entered.resolve()
    return resume.promise
  }
  await f.start()
  await prepareModel(f, { publish: false })
  const pending = f.ok(m + 'probe', probe)
  try {
    await Promise.race([
      entered.promise,
      pending.then(() => assert.fail('probe returned before provider receipt')),
    ])
    const [open] = (await f.ok('/api/v1/budget/ledger')).items
    assert.equal(open.state, 'sent')
    assert.equal(open.revision, undefined)
    await f.reject(409, 'BUDGET_CONFLICT', '/api/v1/budget/correct', {
      requestId: 'still-sending',
      origin: open.origin,
      priceRevision: open.priceRevision,
      quantity: 1,
      actualE8: 1,
      expectedRevision: 0,
      receipt: 'not-yet',
    })
    await f.ok(c + 'revoke', {
      id: 'inference',
      requestId: 'stop',
      version: 1,
      target: 'sales',
      purpose: 'probe',
      expectedRevision: 1,
    })
  } finally {
    resume.resolve()
  }
  const result = await pending
  assert.equal(result.state, 'rejected')
  assert.equal(calls.length, 1)
  assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, 10)
  await f.reject(409, 'PROBE_REQUIRED', m + 'publish', { ...probe, runId: result.runId })
})

test('T31 | a late supplier bill consumes only the original hold and cannot establish model proof', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['model'] })
  businessPermissions(f)
  allow(f, 'reader', 'budget', 'ledger')
  const { calls, target } = await modelServer(t, f, { kind: 'openai', response: null })
  target.unitE8 = 2
  f.config.tenants[0].prices = [
    {
      purpose: 'model.probe',
      revision: 1,
      unit: 'token',
      rateE8: 2,
      source: 'contract',
      currency: 'CNY',
      validFrom: 0,
      validUntil: Date.now() + 600000,
    },
  ]
  await f.start()
  await prepareModel(f, { publish: false })
  const proof = await f.ok(m + 'probe', probe)
  const b = '/api/v1/budget/'
  const [masked] = (await f.ok(b + 'ledger', {}, 'reader')).items
  assert.equal(masked.state, 'sent')
  for (const key of ['origin', 'unitE8', 'revision', 'receipt']) assert.ok(!(key in masked))
  const [charge] = (await f.ok(b + 'ledger')).items
  assert.equal(charge.revision, 0)
  assert.equal(charge.unit, 'token')
  assert.equal(charge.unitE8, 2)
  const bill = {
    requestId: 'late',
    origin: charge.origin,
    receipt: 'provider-late-1',
    expectedRevision: 0,
    priceRevision: charge.priceRevision,
    quantity: 7,
    actualE8: 14,
  }
  for (const change of [{ receipt: 'original' }, { priceRevision: 2 }, { quantity: 8 }, { actualE8: 15 }])
    await f.reject(409, 'BUDGET_CONFLICT', b + 'correct', { ...bill, ...change })
  await f.reject(400, 'INVALID_REQUEST', b + 'correct', { ...bill, previousReceipt: 'original' })
  assert.equal((await f.ok(b + 'balance')).heldE8, 16384)
  await f.stop()
  f.sql(
    (db) =>
      db.prepare("UPDATE m_model_delivery SET state='sent',finished_ms=NULL WHERE origin=?").run(bill.origin),
    false,
  )
  await f.start()
  assert.equal((await f.ok(b + 'ledger')).items[0].revision, 0)
  for (let repeat = 0; repeat < 2; repeat++)
    assert.deepEqual(await f.ok(b + 'correct', bill), { revision: 1, deltaE8: 14 })
  await f.reject(409, 'BUDGET_CONFLICT', b + 'correct', { ...bill, requestId: 'dup' })
  assert.equal((await f.ok(b + 'ledger')).items[0].receipt, bill.receipt)
  assert.equal((await f.ok(b + 'balance')).heldE8, 0)
  assert.equal((await f.ok(b + 'balance')).spentE8, 14)
  const fix = {
    requestId: 'fix',
    origin: charge.origin,
    expectedRevision: 1,
    receipt: 'amended',
    actualE8: 18000,
  }
  await f.reject(409, 'BUDGET_CONFLICT', b + 'correct', fix)
  assert.deepEqual(await f.ok(b + 'correct', { ...fix, previousReceipt: bill.receipt }), {
    revision: 2,
    deltaE8: 17986,
  })
  assert.ok((await f.ok(b + 'alerts')).items.some((a) => a.kind === 'overrun'))
  await f.stop()
  await f.start()
  assert.equal((await f.ok(b + 'balance')).spentE8, 18000)
  assert.deepEqual(
    f.sql((db) =>
      db
        .prepare("SELECT unit,quantity FROM m_usage_metric WHERE origin_key=? AND metric='usage'")
        .all(bill.origin)
        .map((r) => ({ ...r })),
    ),
    [{ unit: 'token', quantity: 7 }],
  )
  assert.deepEqual((await f.ok(m + 'impact', { id: 'basic', version: 1 })).dependencies, {
    pending: 0,
    heldE8: 0,
  })
  assert.deepEqual(await f.ok(m + 'probe', probe), proof)
  assert.equal(proof.state, 'unknown')
  assert.equal(calls.length, 1)
})

// Run separately from the deterministic protocol suite, only with the pinned local weights installed.
if (process.env.MIRA_TEST_DB03_QWEN === '1')
  test('T21 | Qwen3.5-2B local inference, one metered probe and a pinned enterprise default', async (t) => {
    const { getLlama, LlamaChatSession, QwenChatWrapper } = await import('node-llama-cpp')
    const { resolve } = await import('node:path')
    const { createHash } = await import('node:crypto')
    const llama = await getLlama({ build: 'never' })
    const model = await llama.loadModel({
      modelPath: resolve('.data/models/qwen-local.gguf'),
    })
    let context, session
    t.after(async () => {
      session?.dispose()
      await context?.dispose()
      await model.dispose()
    })
    context = await model.createContext({
      contextSize: modelDraft.contextLimit,
    })
    const sequence = context.getSequence()
    session = new LlamaChatSession({
      contextSequence: sequence,
      chatWrapper: new QwenChatWrapper({
        variation: '3.5',
        thoughts: 'discourage',
      }),
    })
    const f = await db03Fixture(t, { capabilities: ['model'] })
    businessPermissions(f)
    const { calls, state, target } = await modelServer(t, f)
    target.timeoutMs = 12000
    state.pause = async () => {
      const { request } = calls.at(-1)
      assert.equal(request.max_tokens, 16)
      assert.equal(request.model, modelDraft.model)
      assert.equal(request.messages.length, 1)
      const prompt = request.messages[0].content
      assert.equal(prompt, 'Reply with the single word OK.')
      state.response = await session.prompt(prompt, {
        temperature: 0,
        seed: 42,
        budgets: { thoughtTokens: 0 },
        maxTokens: request.max_tokens,
        signal: AbortSignal.timeout(11000),
      })
      const { usedInputTokens: input, usedOutputTokens: output } = sequence.tokenMeter
      state.usage = {
        prompt_tokens: input,
        completion_tokens: output,
        total_tokens: input + output,
      }
    }
    await f.start()
    await prepareModel(f, { publish: false })
    const first = await f.ok(m + 'probe', probe)
    assert.equal(first.state, 'verified')
    assert.deepEqual(await f.ok(m + 'probe', probe), first)
    assert.equal(calls.length, 1)
    assert.ok(calls[0].valid && calls[0].origin)
    assert.equal(state.response.trim(), 'OK')
    assert.ok(state.usage.prompt_tokens > 0 && state.usage.completion_tokens > 0)
    await f.ok(m + 'publish', { ...probe, runId: first.runId })
    await f.ok(m + 'enable', probe)
    await f.ok(m + 'setDefault', { ...probe, settingsRevision: 1 })
    await f.start()
    const selected = (await f.ok(m + 'list')).defaultModel
    assert.deepEqual(selected, { id: probe.id, version: 1 })
    const balance = await f.ok('/api/v1/budget/balance')
    assert.deepEqual([balance.heldE8, balance.spentE8], [0, state.usage.total_tokens * target.unitE8])
    assert.equal(calls.length, 1)
    t.diagnostic(
      'QWEN-LOCAL ' +
        JSON.stringify({
          backend: f.backend,
          model: 'Qwen3.5-2B',
          selected,
          requests: calls.length,
          originSha256: createHash('sha256').update(calls[0].origin).digest('hex'),
          usage: state.usage,
          spentE8: balance.spentE8,
          heldE8: balance.heldE8,
        }),
    )
  })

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
