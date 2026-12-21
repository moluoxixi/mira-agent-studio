import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../../helpers/workspace.ts'
import { businessApi, businessView } from '../../../src/modules/operations/operations.ts'
import { previewTool } from '../../../src/modules/authoring/test-arguments.ts'
import { blankSpec, newField } from '@mira/domain/tool-spec'
import { digest } from '../../../src/domain/core.ts'

test('托管写工具先预览再审批，按执行身份映射请求，回执对应操作，丢失或不匹配时禁止再次写入', async (t) => {
  const previous = process.env,
    original = globalThis.fetch
  t.after(() => {
    process.env = previous
    globalThis.fetch = original
  })
  const target = 'https://erp.example.test/restock'
  process.env = {
    MIRA_BROKER_ROUTES: JSON.stringify({ supply: target }),
    MIRA_BROKER_URL: 'https://identity.example.test/exchange',
    MIRA_BROKER_KEY: 'test-only',
    MIRA_BROKER_ALLOW_LOCAL: '1',
  }
  const { db, team, user, act, jobs, create, publish, finish, received } = fixture(t)
  const actor = db.onboard()
  act({ op: 'team.join', code: act({ op: 'invite', role: 'member' }) }, actor.user)
  const source = act({
    op: 'connector.save',
    kind: 'business',
    method: 'POST',
    name: '补货申请',
    url: target,
    target: 'supply',
    sensitive: true,
  })
  const sourceAt = db.registry.get(team, source)!.at
  const spec = {
    ...blankSpec(),
    name: 'request_stock',
    method: 'POST',
    description: '创建补货申请',
    path: '/restock',
    errors: '回执不明时人工核对',
    evidence: '补货说明 v1',
    inputs: [
      { ...newField(), name: 'store', field: 'shop' },
      { ...newField(), name: 'count', field: 'quantity', type: 'integer' },
    ],
    outputs: ['operationId', 'status', 'receipt'].map((name) => ({ ...newField(), name, field: name })),
  }
  const definition = { op: 'service.define', spec, source, sourceAt, confirmed: true }
  assert.throws(() => act({ ...definition, spec: { ...spec, outputs: spec.outputs.slice(1) } }), /必须/)
  const id = act(definition)
  const current = () => db.space(user, team).team.services.find((s) => s.id === id)!
  const tool = current().capabilities[0].id
  assert.ok(!current().capabilities[0].readOnly)
  act({ op: 'service.update', id, at: current().at, enabled: true, allowed: [tool], approval: true })
  const contract = current().capabilities[0].definition!
  const server = act({
    op: 'service.compose',
    name: '补货服务',
    description: '根据门店提交补货',
    tools: [{ service: id, cap: tool, definition: contract }],
  })
  const agent = create({
    services: [{ id, caps: [tool], via: [{ id: tool, server, definition: contract }] }],
  })
  publish(agent)
  const args = { store: '西', count: 10 }
  const send = (nonce: string) =>
    jobs.start(
      actor.user,
      {
        team,
        op: 'send',
        nonce,
        agent,
        v: 1,
        text: '补货申请',
        operation: { service: id, cap: tool, args },
        confirmed: true,
      },
      undefined,
      digest(actor.token),
    )
  const writes: string[] = [],
    actors: string[] = []
  let outcome = 'ok'
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    const body = await req.json()
    if (req.url === process.env.MIRA_BROKER_URL) {
      actors.push(body.actor)
      return Response.json({
        audience: 'supply',
        access_token: 'synthetic',
        expires_in: 45,
        allowed: true,
        binding: body.binding,
        actor: body.actor,
        resource: body.resource,
      })
    }
    assert.equal(req.url, target)
    assert.equal(req.headers.get('Authorization'), 'Bearer synthetic')
    assert.equal(req.method, 'POST')
    assert.ok(body.operationId)
    assert.equal(req.headers.get('Idempotency-Key'), body.operationId)
    assert.deepEqual(body, { shop: '西', quantity: 10, operationId: body.operationId })
    writes.push(body.operationId)
    if (outcome === 'lost') throw Error('未收到响应')
    return Response.json({
      operationId: outcome === 'ok' ? body.operationId : 'other',
      status: 'done',
      receipt: 'RQ-73',
      ignored: '内部进价',
    })
  }
  const preview = await previewTool(
    db,
    user,
    { op: 'validate', team, id, at: current().at, cap: tool, args },
    AbortSignal.timeout(3000),
    () => true,
  )
  assert.deepEqual(JSON.parse(preview.result).parameters, { shop: '西', quantity: 10 })
  assert.equal(preview.mode, 'preview')
  assert.throws(() => send('unapproved'), /权限|授权/)
  const rule = {
    op: 'rule',
    rev: 0,
    team,
    service: id,
    tool,
    kind: 'write',
    enabled: true,
    until: Date.now() + 86400000,
    agents: [agent],
    people: [actor.user],
    approvers: [user],
    fields: ['store', 'count'],
    results: ['status', 'receipt'],
    quantityField: 'count',
    quantityLimit: 15,
    dayLimit: 5,
    reason: '受控联验',
  }
  await businessApi(db, user, rule)
  const receipts = () => businessView(db, actor.user, team).receipts
  const run = async (nonce: string) => {
    const job = send(nonce)
    assert.equal(send(nonce).id, job.id)
    assert.equal((await finish(job.id, actor.user)).status, 'approval')
    const { proof } = jobs.inspect(user, { op: 'inspect', team, id: job.id })
    jobs.update(user, { op: 'approve', id: job.id, team, proof })
    return finish(job.id, actor.user)
  }
  assert.deepEqual([writes, actors], [[], []])
  const done = await run('first')
  assert.equal(done.status, 'done', done.error)
  assert.equal(receipts()[0].state, 'done')
  assert.equal(receipts()[0].id, writes[0])
  assert.equal(receipts()[0].receipt, 'RQ-73')
  assert.deepEqual(actors, [actor.user])
  assert.doesNotMatch(JSON.stringify([received, done, receipts()]), /内部进价|synthetic/)
  for (const mode of ['mismatch', 'lost']) {
    outcome = mode
    const failed = await run(mode)
    assert.equal(failed.status, 'error')
    assert.equal(receipts()[0].state, 'unknown')
    assert.equal(send(mode).id, failed.id)
    assert.equal((await finish(failed.id, actor.user)).status, 'error')
  }
  assert.equal(writes.length, 3)
  assert.equal(new Set(writes).size, 3)
})
