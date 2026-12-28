import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Secrets } from '../../../apps/api-hono/src/modules/core/config.ts'
import { digest, sha256 } from '../../../apps/api-hono/src/modules/core/public.ts'
import { db03Fixture } from '../db03-fixture.mjs'
import { allow, workflow } from '../db03-journey.mjs'
import { key } from '../fixture.mjs'
import { clock, family, hex, seed, token } from './corpus.mjs'

const tenant = 'north'
const client = 'workbench'
const epoch = (space) => token([seed, 'stream', space])

export function visible(row, actor, space) {
  return row.space === space && row.state === 'published' && row.readers.includes(actor)
}

export function toolRef(row, side = 0) {
  const service = row.service
  const tool = service.tools[side]
  return {
    kind: 'tool',
    id: tool.name,
    version: tool.toolVersion,
    serviceId: service.serviceId,
    serviceVersion: service.version,
  }
}

// G is a bounded, loopback-only contract substitute. Its capacity is intentionally
// independent of the deployed onboarding quota. The installed backend still checks
// identity, live membership, active digest, version and the exact service path.
async function directory(t, f, families, onLookup) {
  const byId = new Map(families.map((row) => [row.service.serviceId, row]))
  const streams = new Map()
  const requests = { reads: 0, denied: 0, events: 0 }
  const gatewayKey = token(key())
  const authorization = 'Basic ' + Buffer.from(client + ':' + gatewayKey).toString('base64')
  function deliver(row) {
    const { space, state } = row
    if (!streams.has(space)) streams.set(space, [])
    const events = streams.get(space)
    const { serviceId, version, tools, digest } = row.service
    events.push({
      tenant,
      installation: client,
      space,
      eventId: token([seed, serviceId, version, state]),
      sourceEpoch: epoch(space),
      sequence: events.length + 1,
      serviceId,
      version,
      digest,
      state,
      occurredAt: clock,
      tools: tools.map(({ name, title, toolVersion, definitionDigest }) => ({
        name,
        title,
        toolVersion,
        definitionDigest,
      })),
    })
  }
  families.forEach(deliver)
  const describe = (row) => {
    const address = gateway + '/api/mcp/t/north/' + row.service.serviceId + '/v' + row.service.version
    return {
      ...row.service,
      canBind: true,
      canUse: true,
      state: 'published',
      address,
      instructions: row.title,
      connection: { type: 'streamable-http', url: address },
      tools: row.service.tools.map((tool) => ({
        ...tool,
        inputSchema: { type: 'object', required: ['store'] },
        outputSchema: { type: 'object', required: tool.fields.map((field) => field.name) },
      })),
    }
  }
  const server = createServer(async (request, response) => {
    const send = (status, body = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    if (
      request.url !== '/gateway/v1/onboarding' ||
      request.method !== 'POST' ||
      request.headers.authorization !== authorization
    )
      return send(403)
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const { actor, space, session, input } = body
      if (
        body.tenant !== tenant ||
        !['admin', 'reader', 'reviewer'].includes(actor) ||
        !['sales', 'store'].includes(space) ||
        !session ||
        !(body.identityEpoch > 0 && body.membershipEpoch > 0)
      )
        return send(403)
      if (body.op === 'events') {
        requests.events++
        const events = streams.get(space) ?? []
        if (
          !Number.isInteger(input.after) ||
          input.after < 0 ||
          input.after > events.length ||
          (input.sourceEpoch !== epoch(space) && (input.after !== 0 || input.sourceEpoch))
        )
          return send(409)
        return send(200, {
          sourceEpoch: epoch(space),
          events: events.slice(input.after, input.after + 50),
          more: input.after + 50 < events.length,
        })
      }
      if (body.op === 'lookup') {
        const refs = input.references
        if (
          !Array.isArray(refs) ||
          refs.length < 1 ||
          refs.length > 100 ||
          new Set(refs.map((entry) => entry.serviceId + ':' + entry.version)).size !== refs.length
        )
          return send(400)
        requests.reads++
        if (onLookup) await onLookup()
        const items = []
        for (const ref of refs) {
          const row = byId.get(ref.serviceId)
          if (row && visible(row, actor, space) && ref.version === row.service.version)
            items.push(describe(row))
        }
        return send(200, { items })
      }
      if (body.op !== 'readResult') return send(403)
      requests.reads++
      const row = byId.get(input.serviceId)
      if (!row || !visible(row, actor, space) || input.version !== row.service.version) {
        requests.denied++
        return send(404)
      }
      return send(200, describe(row))
    } catch {
      return send(400)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const gateway = 'http://127.0.0.1:' + server.address().port
  f.env.MIRA_DB03_GATEWAY_CONFIG = join(f.dir, 'enterprise.json')
  writeFileSync(
    f.env.MIRA_DB03_GATEWAY_CONFIG,
    JSON.stringify({
      tenant,
      clientId: client,
      gateway,
      gatewayKey,
      callbackKey: token(key()),
    }),
    { mode: 0o600 },
  )
  return {
    streams,
    requests,
    retire(row) {
      assert.equal(row.state, 'published')
      row.state = 'retired'
      deliver(row)
    },
    installation: hex('gateway', f.config.installationId, gateway, client),
  }
}

// Only the stopped, freshly created test installation is populated. No index row
// is inserted here. Normal startup and delta processing own every search artifact.
function installFacts(f, families, gateway) {
  assert.ok(f.config.rehearsal && f.database === join(f.dir, 'db03.sqlite'))
  const secrets = new Secrets(f.env.MIRA_TEST_DATA_KEY)
  const counters = new Map()
  function next(key) {
    const sequence = 1 + (counters.get(key) ?? 0)
    counters.set(key, sequence)
    return sequence
  }
  const records = new Map()
  f.sql((db) => {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA cache_size=-65536')
    assert.equal(db.prepare('SELECT COUNT(*) n FROM m_capability').get().n, 0)
    const existing = db.prepare(
      'SELECT space_id,MAX(sequence) n FROM m_catalog_change WHERE tenant_id=? GROUP BY space_id',
    )
    for (const row of existing.all(tenant)) counters.set('terms:' + row.space_id, row.n)
    const content = db.prepare(
      'INSERT INTO m_tenant_content(tenant_id,content_id,purpose,digest,payload,created_ms) VALUES(?,?,?,?,?,?)',
    )
    const draft = db.prepare(
      'INSERT INTO m_skill_draft(tenant_id,space_id,asset_id,revision,author,title,content_id,digest,state,created_ms,published_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    )
    const skill = db.prepare(
      'INSERT INTO m_skill_version(tenant_id,space_id,asset_id,revision,content_id,slug,digest,published_ms) VALUES(?,?,?,?,?,?,?,?)',
    )
    const receipt = db.prepare(
      'INSERT INTO m_skill_receipt(tenant_id,receipt_id,space_id,actor,content_id,digest,received_ms) VALUES(?,?,?,?,?,?,?)',
    )
    const fact = db.prepare(
      'INSERT INTO m_capability(tenant_id,capability_id,source_installation,source_epoch,source_space,kind,resource_id,version,scope_id,target_space,reference_id,reference_version,delivery_mode,title,digest,state,revision,changed_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    const event = db.prepare(
      'INSERT INTO m_capability_event(tenant_id,source_installation,source_epoch,source_space,sequence,event_id,capability_id,revision,kind,state,occurred_ms,digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    const delivery = db.prepare(
      'INSERT INTO m_capability_delivery(tenant_id,source_installation,source_space,source_epoch,sequence,event_id,digest) VALUES(?,?,?,?,?,?,?)',
    )
    const description = db.prepare(
      'INSERT INTO m_catalog_description(tenant_id,space_id,capability_id,source_digest,source_revision,revision,title,state,proposer,reason,proposed_ms,reviewer,decision_reason,decided_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    const publication = db.prepare(
      'INSERT INTO m_catalog_change(tenant_id,space_id,sequence,kind,capability_id,revision,changed_ms) VALUES(?,?,?,?,?,?,?)',
    )
    const insert = (row, kind, id, version, title, sum) => {
      const { space, service } = row
      const remote = kind !== 'skill'
      const installation = remote ? gateway.installation : f.config.installationId
      const sourceEpoch = remote ? epoch(space) : '1'
      const reference = remote ? service.serviceId : id
      const referenceVersion = remote ? service.version : version
      const mode = remote ? 'gateway' : 'local'
      const scope = hex(mode, space, reference, referenceVersion)
      const capability = hex('capability', installation, tenant, space, kind, id, version, scope)
      const state = remote && row.state === 'retired' ? 'revoked' : 'active'
      const sequence = next(installation + ':' + space)
      const eventId = hex('capability-event', capability, 1)
      fact.run(
        tenant,
        capability,
        installation,
        sourceEpoch,
        space,
        kind,
        id,
        version,
        scope,
        space,
        reference,
        referenceVersion,
        mode,
        kind === 'service' ? id : title,
        sum,
        state,
        1,
        clock,
      )
      event.run(
        tenant,
        installation,
        sourceEpoch,
        space,
        sequence,
        eventId,
        capability,
        1,
        kind,
        state,
        clock,
        hex(eventId, state, sum),
      )
      if (remote && state === 'active') {
        description.run(
          tenant,
          space,
          capability,
          sum,
          1,
          2,
          title,
          'approved',
          'fixture-author',
          '合成来源登记',
          clock,
          'fixture-reviewer',
          '合成来源核对',
          clock,
        )
        publication.run(tenant, space, next('terms:' + space), 'description', capability, 2, clock)
      }
      records.set(capability, { id, kind, version, title, row })
    }
    // Coalesce 50 event pages per fixture transaction. The installed reader
    // still consumes 100 original events at a time, in source sequence.
    for (let offset = 0; offset < families.length; offset += 1000) {
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const row of families.slice(offset, offset + 1000)) {
          const { space, service } = row
          const record = gateway.streams.get(space)[next('delivered:' + space) - 1]
          assert.equal(record.serviceId, service.serviceId)
          delivery.run(
            tenant,
            gateway.installation,
            space,
            record.sourceEpoch,
            record.sequence,
            record.eventId,
            digest(record),
          )
          insert(row, 'service', service.serviceId, service.version, row.title, service.digest)
          for (const tool of service.tools)
            insert(row, 'tool', tool.name, tool.toolVersion, tool.title, tool.definitionDigest)
          for (const { id, title, data } of row.skills) {
            const bytes = Buffer.from(JSON.stringify(data))
            const sum = digest(data)
            const payload = secrets.seal(hex('content', tenant, 'skill', id), bytes)
            content.run(tenant, id, 'skill', sha256(bytes), payload, clock)
            draft.run(tenant, space, id, 1, 'admin', title, id, sum, 'published', clock, clock)
            skill.run(tenant, space, id, 1, id, id, sum, clock)
            receipt.run(tenant, id, space, 'admin', id, sum, clock)
            insert(row, 'skill', id, 1, title, sum)
          }
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    const count = db
      .prepare(
        'SELECT COUNT(*) n FROM (SELECT DISTINCT source_installation,kind,resource_id,version FROM m_capability)',
      )
      .get().n
    assert.equal(count, families.length * 5)
    assert.equal(records.size, count)
  }, false)
  return records
}

export async function independentCatalog(t, size, backend, options = {}) {
  assert.ok(Number.isInteger(size) && size > 0 && size <= 100000 && size % 5 === 0)
  const families = Array.from({ length: size / 5 }, (_, index) => family(index, options.partition))
  const f = await db03Fixture(t, {
    backend,
    onMetric: options.onMetric,
    capabilities: [...workflow, 'enterprise', 'onboarding', 'capabilities', 'catalogops', 'catalog'],
  })
  if (options.onMetric) f.env.MIRA_CATALOG_METRICS = '1'
  for (const actor of ['admin', 'reader', 'reviewer']) {
    allow(f, actor, 'capabilities', 'describe search')
    allow(f, actor, 'onboarding', 'readResult')
    allow(f, actor, 'enterprise', 'read')
    allow(f, actor, 'skills', 'read list')
    allow(f, actor, 'agents', 'save')
    allow(f, actor, 'catalog', 'resolve')
  }
  allow(f, 'admin', 'capabilities', 'terms aliases repair')
  for (const person of ['admin', 'reader']) allow(f, person, 'capabilities', 'reviewDescription')
  const gateway = await directory(t, f, families, options.onLookup)
  await f.start()
  for (const [scope, term, definition] of [
    ['enterprise', '即时', '实时'],
    ['enterprise', '可售', '扣除预留'],
    ['space', '可售', '包括已确认到货'],
  ]) {
    await f.ok('/api/v1/capabilities/terms', {
      action: 'save',
      scope,
      term,
      definition,
      expectedRevision: 0,
      requestId: hex(scope, term),
      reason: '合成评测词表',
    })
  }
  await f.stop()
  const started = performance.now()
  const records = installFacts(f, families, gateway)
  const loadMs = performance.now() - started
  const opened = performance.now()
  await f.start()
  return {
    f,
    families,
    records,
    requests: gateway.requests,
    retire: gateway.retire,
    loadMs,
    openMs: performance.now() - opened,
  }
}
