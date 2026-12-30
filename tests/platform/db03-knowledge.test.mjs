import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hit, outbound, products } from './fixture.mjs'
import { db03Fixture } from './db03-fixture.mjs'
import { bindSource, knowledgeSource } from './db03-knowledge-helper.mjs'
import { businessPermissions, connectionsPath } from './db03-model-helper.mjs'
import { allow, baseConfig, journey, readyRelease, route } from './db03-journey.mjs'

const prefix = '/api/v1/knowledge/'

async function verifyChange(f, operation, input) {
  const path = prefix + operation
  const lookup = { ...input, lookupOnly: true }
  await f.reject(409, 'DELIVERY_UNKNOWN', path, lookup)
  const receipt = await f.ok(path, input)
  assert.deepEqual(await f.ok(path, lookup), receipt)
  await f.reject(409, 'SUBMISSION_CONFLICT', path, {
    ...lookup,
    expectedRevision: input.expectedRevision + 1,
  })
  return lookup
}

test('T31/T05 | a billed knowledge request requires the exact registered per-request price before contacting the source', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['model', 'knowledge'] })
  businessPermissions(f)
  const service = await knowledgeSource(t, f, 'ragflow')
  const price = {
    purpose: 'knowledge.probe',
    revision: 1,
    unit: 'request',
    rateE8: 1,
    source: 'local',
    currency: 'CNY',
    validFrom: 0,
    validUntil: Date.now() + 600000,
  }
  f.config.tenants[0].prices = [price]
  await f.start()
  await f.ok(connectionsPath + 'register', {
    requestId: 'register',
    expectedRevision: 0,
    id: 'guide',
    ref: 'guide',
  })
  await f.ok(connectionsPath + 'grant', {
    requestId: 'grant',
    id: 'guide',
    version: 1,
    expectedRevision: 0,
    target: 'sales',
    purpose: 'knowledge',
    expiresMs: Date.now() + 600000,
  })
  const input = { requestId: 'probe', expectedRevision: 0, sourceId: 'guide' }
  await f.reject(503, 'PRICE_UNAVAILABLE', prefix + 'probe', input)
  assert.equal(service.requests.length, 0)
  assert.equal((await f.ok('/api/v1/budget/balance')).heldE8, 0)
  await f.stop()
  price.rateE8 = 3
  await f.start()
  const receipt = await f.ok(prefix + 'probe', input)
  assert.equal(receipt.provider, 'ragflow')
  assert.deepEqual(await f.ok(prefix + 'probe', input), receipt)
  assert.equal(service.requests.length, 1)
  assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, 3)
  await verifyChange(f, 'bind', { ...input, requestId: 'bind', confirmation: receipt.confirmation })
  await f.reject(409, 'REVISION_CONFLICT', prefix + 'probe', { ...input, lookupOnly: true })
  assert.equal(service.requests.length, 1)
})

async function assistantScope(t) {
  let service
  const { f } = await journey(t, {
    capabilities: ['jobs', 'knowledge'],
    async setup(f) {
      service = await knowledgeSource(t, f, 'ragflow')
      allow(f, 'reviewer', 'knowledge', 'search citation')
    },
  })
  await bindSource(f, service, 'ragflow')
  const enabled = await readyRelease(f, {
    fields: ['text', 'knowledge'],
    config: { ...baseConfig, knowledgeRevision: 1 },
  })
  const read = { basisId: enabled.basisId, requestId: 'chat-search', expectedRevision: 1, query: '本期流程' }
  return { f, service, enabled, read }
}

test('T05/BA20 | chat search checks the chosen assistant, fields and source revision before each paid retrieval', async (t) => {
  const { f, service, enabled, read } = await assistantScope(t)
  const disabled = await readyRelease(f, {
    agentId: 'other',
    draftId: 'other',
    fields: ['text', 'knowledge'],
    key: 'other',
  })
  const restricted = await route(f, enabled.version, { key: 'textonly', fields: ['text'] })
  const paths = (await f.ok('/api/v1/agents/available')).items
  assert.deepEqual(paths.find((x) => x.basisId === disabled.basisId).fields, ['text'])
  const balance = await f.ok('/api/v1/budget/balance')
  for (const other of [disabled, restricted])
    await f.reject(403, 'FORBIDDEN', prefix + 'search', { ...read, basisId: other.basisId })
  assert.deepEqual(await f.ok('/api/v1/budget/balance'), balance)
  assert.equal(service.requests.length, 1)
  const result = await f.ok(prefix + 'search', read)
  const { citationId } = result.items[0]
  assert.deepEqual(result.items, [{ citationId }])
  const checked = await f.ok(prefix + 'citation', { citationId, basisId: enabled.basisId })
  assert.equal(checked.citationId, citationId)
  assert.equal(checked.text, '只读片段')
  await f.reject(403, 'FORBIDDEN', prefix + 'citation', {
    citationIds: [citationId],
    basisId: disabled.basisId,
  })
  await f.reject(403, 'FORBIDDEN', prefix + 'citation', { citationId, basisId: disabled.basisId })
  await f.start()
  assert.deepEqual(await f.ok(prefix + 'search', read), result)
  const lookup = { requestId: read.requestId, lookupOnly: true }
  await f.reject(404, 'NOT_VISIBLE', prefix + 'search', lookup)
  await f.reject(404, 'NOT_VISIBLE', prefix + 'search', { ...lookup, basisId: disabled.basisId })
  assert.deepEqual(await f.ok(prefix + 'search', { ...lookup, basisId: enabled.basisId }), result)
  assert.equal(service.requests.length, 2)
  const repair = { sourceId: 'guide', expectedRevision: 1 }
  const proof = await f.ok(prefix + 'probe', { ...repair, requestId: 'reprobe' })
  await f.ok(prefix + 'repair', { ...repair, requestId: 'repair', confirmation: proof.confirmation })
  await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'search', {
    ...read,
    requestId: 'stale-agent',
    expectedRevision: 2,
  })
  await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'search', read)
  await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'search', { ...lookup, basisId: enabled.basisId })
  assert.equal(service.requests.length, 3)
  const standalone = await f.ok(prefix + 'search', {
    query: read.query,
    expectedRevision: 2,
    requestId: 'library',
  })
  assert.equal(standalone.items.length, 1)
  assert.equal(service.requests.length, 4)
})

test('T05/BA20 | withdrawal during a chat search charges once and closes the old citation without a second request', async (t) => {
  const { f, service, enabled, read } = await assistantScope(t)
  const {
    items: [citation],
  } = await f.ok(prefix + 'search', read)
  const known = { citationId: citation.citationId }
  const before = await f.ok('/api/v1/budget/balance')
  const barrier = Promise.withResolvers(),
    resume = Promise.withResolvers()
  service.setProvider(async () => {
    barrier.resolve()
    await resume.promise
    return { response: hit('ragflow', 'dataset') }
  })
  const next = { ...read, requestId: 'late' }
  const pending = f.call(prefix + 'search', next)
  try {
    await Promise.race([barrier.promise, pending.then(() => assert.fail('request was not dispatched'))])
    await f.ok('/api/v1/grants/revoke', {
      basisId: enabled.basisId,
      requestId: 'close',
      expectedRevision: enabled.revision,
    })
  } finally {
    resume.resolve()
  }
  const response = await pending
  assert.ok([403, 404, 409].includes(response.status))
  assert.deepEqual(Object.keys(response.body), ['code'])
  assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, before.spentE8 + 3)
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_citation').get().n),
    1,
  )
  await f.start()
  assert.deepEqual(await f.call(prefix + 'search', next), response)
  assert.deepEqual(await f.call(prefix + 'citation', known), response)
  assert.deepEqual(await f.call(prefix + 'citation', { citationIds: [known.citationId] }), response)
  assert.equal(service.requests.length, 3)
})

async function setup(t, kind) {
  const f = await db03Fixture(t, { capabilities: ['model', 'knowledge'] })
  businessPermissions(f)
  const service = await knowledgeSource(t, f, kind)
  allow(f, 'admin', 'knowledge', 'issue withdraw')
  await f.start()
  await bindSource(f, service, kind)
  return { f, service }
}

test('T05 | four search references stay ordered and batch verification fails closed across owners and spaces', async (t) => {
  const { f, service } = await setup(t, 'ragflow')
  const reply = hit('ragflow', 'dataset')
  const [chunk] = reply.data.chunks
  reply.data.chunks = ['z', 'b', 'c', 'a'].map((id) => ({ ...chunk, id, content: '段落' + id }))
  service.setProvider(() => ({ response: reply }))
  const search = prefix + 'search'
  const citation = prefix + 'citation'
  const request = { requestId: 'four', expectedRevision: 1, query: '流程' }
  const receipt = await f.ok(search, request, 'reader')
  const citationIds = receipt.items.map((item) => item.citationId)
  assert.equal(new Set(citationIds).size, 4)
  assert.deepEqual(receipt, { items: citationIds.map((citationId) => ({ citationId })) })
  const queried = await f.ok(search, { requestId: 'four', lookupOnly: true }, 'reader')
  assert.deepEqual(queried, receipt)
  assert.equal(service.requests.length, 2)
  const { items } = await f.ok(citation, { citationIds }, 'reader')
  assert.deepEqual(
    items.map((item) => item.text),
    reply.data.chunks.map((item) => item.content),
  )
  assert.deepEqual(
    (await f.ok(citation, { citationIds: citationIds.toReversed() }, 'reader')).items,
    items.toReversed(),
  )
  assert.equal(service.requests.length, 2)
  const foreign = (await f.ok(search, request)).items[0].citationId
  await f.reject(404, 'NOT_VISIBLE', citation, { citationIds: [citationIds[0], foreign] }, 'reader')
  await f.reject(404, 'NOT_VISIBLE', citation, { citationIds }, 'reader', 'store')
  for (const invalid of [[], [foreign, foreign], [...citationIds, foreign], [null]]) {
    await f.reject(400, 'INVALID_REQUEST', citation, { citationIds: invalid }, 'reader')
  }
  await f.reject(400, 'INVALID_REQUEST', citation, { citationId: citationIds[0], citationIds }, 'reader')
  await verifyChange(f, 'disable', { requestId: 'stop', expectedRevision: 1 })
  await f.reject(409, 'RECONFIRM_REQUIRED', citation, { citationIds }, 'reader')
  assert.equal(service.requests.length, 3)
})

test('T05 | looking up a knowledge probe never starts one or retries an unknown delivery', async (t) => {
  const { f, service } = await setup(t, 'ragflow')
  const probe = prefix + 'probe'
  const input = { requestId: 'test-again', sourceId: 'guide', expectedRevision: 1 }
  const lookup = { ...input, lookupOnly: true }
  const before = await f.ok('/api/v1/budget/balance')
  await f.reject(409, 'DELIVERY_UNKNOWN', probe, lookup)
  await f.reject(400, 'INVALID_REQUEST', probe, { ...input, lookupOnly: false })
  assert.equal(service.requests.length, 1)
  assert.deepEqual(await f.ok('/api/v1/budget/balance'), before)
  const proof = await f.ok(probe, input)
  assert.deepEqual(await f.ok(probe, lookup), proof)
  await f.reject(409, 'SUBMISSION_CONFLICT', probe, { ...lookup, sourceId: 'other' })
  service.setProvider(() => ({ status: 503 }))
  const lost = { ...input, requestId: 'lost' }
  await f.reject(409, 'DELIVERY_UNKNOWN', probe, lost)
  const budget = await f.ok('/api/v1/budget/balance')
  await f.start()
  await f.reject(409, 'DELIVERY_UNKNOWN', probe, { ...lost, lookupOnly: true })
  assert.deepEqual(await f.ok('/api/v1/budget/balance'), budget)
  assert.equal(service.requests.length, 3)
})

test('T05 | lost search response reopens by original ID only, scoped to the actor, space and purpose', async (t) => {
  const { f, service } = await setup(t, 'ragflow')
  const request = { requestId: 'reopen', expectedRevision: 1, query: '检索后未收到响应' }
  const check = { requestId: request.requestId, lookupOnly: true }
  const path = prefix + 'search'
  await f.reject(404, 'NOT_VISIBLE', path, check, 'reader')
  for (const mixed of [
    { ...check, query: '禁止重发' },
    { ...request, lookupOnly: true },
    { ...request, lookupOnly: false },
  ])
    await f.reject(400, 'INVALID_REQUEST', path, mixed, 'reader')
  assert.equal(service.requests.length, 1)
  const barrier = Promise.withResolvers()
  const resume = Promise.withResolvers()
  service.setProvider(async () => {
    barrier.resolve()
    await resume.promise
    return { response: hit('ragflow', 'dataset') }
  })
  const pending = f.ok(path, request, 'reader')
  try {
    await Promise.race([barrier.promise, pending.then(() => assert.fail('request was not dispatched'))])
    await f.reject(409, 'DELIVERY_UNKNOWN', path, check, 'reader')
    const active = (await f.ok('/api/v1/budget/ledger')).items.find(
      (row) => row.purpose === 'knowledge.search',
    )
    assert.equal(active.state, 'sent')
    assert.equal(active.revision, undefined)
    await f.reject(409, 'BUDGET_CONFLICT', '/api/v1/budget/correct', {
      origin: active.origin,
      requestId: 'early',
      receipt: 'still-running',
      priceRevision: active.priceRevision,
      expectedRevision: 0,
      quantity: 1,
      actualE8: 3,
    })
  } finally {
    resume.resolve()
  }
  const expected = await pending
  const balance = await f.ok('/api/v1/budget/balance')
  assert.equal(balance.spentE8, 6)
  f.config.tenants[1].members.find((actor) => actor.actor === 'reader').permissions.push('knowledge.search')
  await f.start()
  await f.reject(404, 'NOT_VISIBLE', path, check)
  await f.reject(404, 'NOT_VISIBLE', path, check, 'southReader')
  await f.reject(404, 'NOT_VISIBLE', path, check, 'reader', 'store')
  await f.reject(404, 'NOT_VISIBLE', path, { ...check, basisId: 'other' }, 'reader')
  await f.reject(409, 'SUBMISSION_CONFLICT', path, { ...request, query: '另一个问题' }, 'reader')
  assert.deepEqual(await f.ok(path, check, 'reader'), expected)
  assert.deepEqual(await f.ok('/api/v1/budget/balance'), balance)
  assert.equal(service.requests.length, 2)
  await f.ok(prefix + 'disable', { requestId: 'stop', expectedRevision: 1 })
  await f.reject(409, 'RECONFIRM_REQUIRED', path, check, 'reader')
  assert.equal(service.requests.length, 2)
})

for (const kind of products) {
  test(
    'T05 | ' + kind + ' source lock, single charged read, citation reauthorization and repair',
    async (t) => {
      const { f, service } = await setup(t, kind)
      const request = { requestId: 'search', expectedRevision: 1, query: '流程' }
      const read = () => f.ok(prefix + 'search', request, 'reader')
      const result = await read()
      const [path, body] = outbound(kind, 'dataset', request.query)
      assert.deepEqual(service.requests.at(-1), {
        method: 'POST',
        path,
        body,
        auth: 'Bearer ' + f.env.KNOWLEDGE_TEST_KEY,
      })
      assert.equal(result.items.length, 1)
      assert.deepEqual(await read(), result)
      const citation = { citationId: result.items[0].citationId }
      assert.equal((await f.ok(prefix + 'citation', citation, 'reader')).text, '只读片段')
      await f.reject(404, 'NOT_VISIBLE', prefix + 'citation', citation)
      await f.reject(
        403,
        'FORBIDDEN',
        prefix + 'search',
        { ...request, requestId: 'store' },
        'reader',
        'store',
      )
      assert.equal(service.requests.length, 2)
      assert.equal((await f.ok('/api/v1/budget/balance')).spentE8, 6)
      if (kind === 'fastgpt') {
        await f.reject(409, 'BROWSE_UNAVAILABLE', prefix + 'documents', {
          requestId: 'page',
          expectedRevision: 1,
          page: 1,
        })
        assert.equal(service.requests.length, 2)
      }
      const disabled = await verifyChange(f, 'disable', { requestId: 'stop', expectedRevision: 1 })
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'citation', citation, 'reader')
      await f.reject(409, 'SOURCE_MISMATCH', prefix + 'probe', {
        requestId: 'other',
        sourceId: 'other',
        expectedRevision: 2,
      })
      const repair = { sourceId: 'guide', expectedRevision: 2 }
      const probe = await f.ok(prefix + 'probe', { ...repair, requestId: 'probe-again' })
      await verifyChange(f, 'repair', { ...repair, confirmation: probe.confirmation, requestId: 'repair' })
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'disable', disabled)
      assert.equal((await f.ok(prefix + 'status')).revision, 3)
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'search', request, 'reader')
      assert.equal(service.requests.length, 3)
    },
  )
}

test('T05 | no use of wrong-dataset result and no retry after a lost provider reply', async (t) => {
  const { f, service } = await setup(t, 'ragflow')
  const r = { expectedRevision: 1, query: '领取', requestId: 'unknown' }
  service.setProvider(() => ({ status: 503 }))
  await f.reject(409, 'DELIVERY_UNKNOWN', prefix + 'search', r)
  await f.stop()
  await f.start()
  await f.reject(409, 'DELIVERY_UNKNOWN', prefix + 'search', r)
  await f.reject(409, 'DELIVERY_UNKNOWN', prefix + 'search', { requestId: r.requestId, lookupOnly: true })
  assert.equal(service.requests.length, 2)
  service.setProvider(() => ({ response: hit('ragflow', 'other') }))
  await f.reject(409, 'SOURCE_MISMATCH', prefix + 'search', { ...r, requestId: 'out-of-scope' })
  assert.equal(
    f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_citation').get().n),
    0,
  )
})

for (const [state, code] of [
  ['unknown', 'DELIVERY_UNKNOWN'],
  ['mismatch', 'SOURCE_MISMATCH'],
]) {
  test(
    'T05/T31 | ' +
      state +
      ' provider statement settles only the original request and never releases a result',
    async (t) => {
      const f = await db03Fixture(t, { capabilities: ['model', 'knowledge'] })
      businessPermissions(f)
      allow(f, 'reader', 'budget', 'ledger')
      const service = await knowledgeSource(t, f, 'ragflow')
      const tenant = f.config.tenants[0]
      if (state === 'unknown') {
        tenant.targets[0].timeoutMs = 1500
        tenant.prices = ['knowledge.probe', 'knowledge.search'].map((purpose) => ({
          purpose,
          revision: 4,
          unit: 'request',
          rateE8: 3,
          source: 'local',
          currency: 'CNY',
          validFrom: 0,
          validUntil: Date.now() + 600000,
        }))
      }
      await f.start()
      await bindSource(f, service, 'ragflow')
      const stalled = Promise.withResolvers()
      service.setProvider(async () => {
        if (state === 'unknown') await stalled.promise
        return { response: hit('ragflow', state === 'unknown' ? 'dataset' : 'other') }
      })
      const input = { requestId: 'statement', expectedRevision: 1, query: '只计量原检索' }
      const search = prefix + 'search'
      try {
        await f.reject(409, code, search, input, 'reader')
      } finally {
        stalled.resolve()
      }
      await f.start()
      const balance = () => f.ok('/api/v1/budget/balance')
      const line = async (actor = 'admin') =>
        (await f.ok('/api/v1/budget/ledger', {}, actor)).items.find(
          (row) => row.purpose === 'knowledge.search',
        )
      const before = await balance()
      assert.equal(before.heldE8, 3)
      assert.equal(before.spentE8, 3)
      const { origin, revision, unit, unitE8, priceRevision, state: status } = await line()
      assert.ok(origin)
      assert.equal(status, 'sent')
      assert.equal(revision, 0)
      assert.equal(unit, 'request')
      assert.equal(unitE8, 3)
      assert.equal(priceRevision, state === 'unknown' ? 4 : 1)
      assert.equal(Object.hasOwn(await line('reader'), 'origin'), false)
      const path = '/api/v1/budget/correct'
      const claim = {
        requestId: 'accept',
        origin,
        receipt: 'provider-one',
        expectedRevision: 0,
        priceRevision,
        quantity: 1,
        actualE8: unitE8,
      }
      await f.reject(403, 'FORBIDDEN', path, claim, 'reader')
      await f.reject(404, 'NOT_VISIBLE', path, claim, 'southAdmin')
      for (const change of [
        { quantity: 7, actualE8: unitE8 * 7 },
        { priceRevision: priceRevision + 1 },
        { actualE8: unitE8 + 1 },
      ])
        await f.reject(409, 'BUDGET_CONFLICT', path, { ...claim, ...change })
      assert.deepEqual(await balance(), before)
      const receipt = await f.ok(path, claim)
      assert.deepEqual(receipt, { revision: 1, deltaE8: unitE8 })
      await f.start()
      assert.deepEqual(await f.ok(path, claim), receipt)
      await f.reject(409, 'BUDGET_CONFLICT', path, {
        ...claim,
        requestId: 'duplicate',
        receipt: 'provider-two',
      })
      const after = await balance()
      assert.equal(after.heldE8, 0)
      assert.equal(after.spentE8, 6)
      const settled = await line()
      assert.equal(settled.origin, origin)
      assert.equal(settled.state, 'settled')
      assert.equal(settled.revision, 1)
      assert.equal(settled.actualE8, unitE8)
      assert.equal(settled.receipt, claim.receipt)
      assert.equal(Object.hasOwn(await line('reader'), 'receipt'), false)
      const usage = f.sql((db) =>
        db
          .prepare(
            `SELECT u.quantity, u.unit, s.payer, i.operator
          FROM m_usage_metric u JOIN m_settlement_item s USING(tenant_id,origin_key,report_rev)
          JOIN m_invoice_line i USING(tenant_id,origin_key,report_rev)
          WHERE u.tenant_id=? AND u.origin_key=? AND u.metric='usage'`,
          )
          .all('north', origin),
      )
      assert.deepEqual(
        usage.map((row) => ({ ...row })),
        [{ quantity: 1, unit: 'request', payer: 'reader', operator: 'admin' }],
      )
      await f.reject(409, code, search, { requestId: input.requestId, lookupOnly: true }, 'reader')
      await f.reject(409, code, search, input, 'reader')
      assert.deepEqual(await balance(), after)
      assert.equal(service.requests.length, 2)
      assert.equal(
        f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_citation').get().n),
        0,
      )
    },
  )
}

for (const kind of ['ragflow', 'dify']) {
  test(
    'T05 | ' + kind + ' rechecks document page before each newly charged chunk and cuts late responses',
    async (t) => {
      const { f, service } = await setup(t, kind)
      let available = true
      service.setProvider(({ path }) => {
        const chunks = path.includes('/doc-1/')
        const doc = {
          id: 'doc-1',
          name: '手册',
          dataset_id: 'dataset',
          status: available ? '1' : '0',
          chunk_count: 1,
          enabled: available,
          indexing_status: 'completed',
        }
        const part = {
          id: 'section-1',
          content: '步骤',
          enabled: true,
          status: 'completed',
          available: true,
          dataset_id: 'dataset',
          document_id: doc.id,
        }
        return {
          response:
            kind === 'dify'
              ? { page: 1, total: 1, data: chunks ? [part] : [doc] }
              : { code: 0, data: { total: 1, ...(chunks ? { doc, chunks: [part] } : { docs: [doc] }) } },
        }
      })
      const page = { requestId: 'page', expectedRevision: 1, page: 1 }
      const request = { ...page, requestId: 'chunk', documentPage: 1, documentId: 'doc-1' }
      const lookup = { ...request, lookupOnly: true }
      const before = await f.ok('/api/v1/budget/balance')
      await f.reject(409, 'DELIVERY_UNKNOWN', prefix + 'documents', { ...page, lookupOnly: true })
      await f.reject(409, 'DELIVERY_UNKNOWN', prefix + 'chunks', lookup)
      await f.reject(400, 'INVALID_REQUEST', prefix + 'chunks', { ...request, lookupOnly: false })
      assert.equal(service.requests.length, 1)
      assert.deepEqual(await f.ok('/api/v1/budget/balance'), before)
      const first = await f.ok(prefix + 'documents', page)
      assert.equal(first.items[0].ready, true)
      const policy = {
        expectedRevision: 1,
        documentId: 'doc-1',
        documentVersion: first.items[0].documentVersion,
      }
      const issued = await verifyChange(f, 'issue', { ...policy, requestId: 'issue' })
      const withdrawn = await verifyChange(f, 'withdraw', { ...policy, requestId: 'withdraw' })
      const content = await f.ok(prefix + 'chunks', request)
      assert.equal(content.items[0].text, '步骤')
      const charged = await f.ok('/api/v1/budget/balance')
      assert.deepEqual(await f.ok(prefix + 'documents', { ...page, lookupOnly: true }), first)
      assert.deepEqual(await f.ok(prefix + 'chunks', lookup), content)
      await f.reject(409, 'SUBMISSION_CONFLICT', prefix + 'chunks', { ...lookup, page: 2 })
      await f.reject(409, 'SUBMISSION_CONFLICT', prefix + 'chunks', { ...lookup, documentPage: 2 })
      assert.deepEqual(await f.ok('/api/v1/budget/balance'), charged)
      assert.equal(service.requests.length, 4)
      available = false
      await f.reject(404, 'NOT_VISIBLE', prefix + 'chunks', { ...request, requestId: 'next' })
      assert.equal(service.requests.length, 5)
      const barrier = Promise.withResolvers()
      const resume = Promise.withResolvers()
      service.setProvider(async () => {
        barrier.resolve()
        await resume.promise
        return { response: hit(kind, 'dataset') }
      })
      const pending = f.call(
        prefix + 'search',
        { expectedRevision: 1, requestId: 'late', query: '流程' },
        'reader',
      )
      try {
        await Promise.race([barrier.promise, pending.then(() => assert.fail('aborted before sending'))])
        await f.ok(prefix + 'disable', { requestId: 'cut', expectedRevision: 1 })
      } finally {
        resume.resolve()
      }
      assert.deepEqual(await pending, { status: 409, body: { code: 'RECONFIRM_REQUIRED' } })
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'chunks', lookup)
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'documents', { ...page, lookupOnly: true })
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'issue', issued)
      await f.reject(409, 'RECONFIRM_REQUIRED', prefix + 'withdraw', withdrawn)
      assert.equal(service.requests.length, 6)
      assert.equal(
        f.sql((db) => db.prepare('SELECT count(*) AS n FROM m_citation').get().n),
        0,
      )
    },
  )
}

test('T60 | 知识能力只披露当前可搜索的绑定版，撤回后旧版阻断，无文档与外呼', async (t) => {
  const f = await db03Fixture(t, { capabilities: ['model', 'knowledge', 'capabilities'] })
  businessPermissions(f)
  const service = await knowledgeSource(t, f, 'ragflow')
  for (const actor of ['admin', 'reader']) allow(f, actor, 'capabilities', 'describe')
  await f.start()
  await bindSource(f, service, 'ragflow')
  const { bindingId, revision } = await f.ok(prefix + 'status')
  const ref = { kind: 'knowledge', id: bindingId, version: revision }
  const describe = '/api/v1/capabilities/describe'
  const info = await f.ok(describe, ref, 'reader')
  assert.equal(info.definition.title, '企业资料')
  assert.equal(info.access.path, 'knowledge')
  assert.doesNotMatch(JSON.stringify(info), /dataset|namespace|guide|document|chunk|provider|url|ragflow/)
  await f.reject(404, 'NOT_VISIBLE', describe, ref, 'reader', 'store')
  await f.reject(404, 'NOT_VISIBLE', describe, { ...ref, id: 'guide' }, 'reader')
  await f.ok(prefix + 'disable', { requestId: 'stop', expectedRevision: revision })
  await f.reject(404, 'NOT_VISIBLE', describe, ref, 'reader')
  assert.deepEqual(
    f.sql((db) =>
      db
        .prepare('SELECT state FROM m_capability_event ORDER BY sequence')
        .all()
        .map((r) => r.state),
    ),
    ['active', 'revoked'],
  )
  assert.equal(service.requests.length, 1)
})
